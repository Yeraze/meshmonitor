/**
 * Automation Engine singleton + event wiring (#3653, §4).
 *
 * Holds the process-wide AutomationEngineService, lets routes trigger a reload
 * after CRUD, and subscribes the engine to the dataEventEmitter so it fires on
 * live mesh traffic. All event handling is wrapped — an automation error must
 * never disturb the event bus.
 */
import { logger } from '../../../utils/logger.js';
import databaseService from '../../../services/database.js';
import { dataEventEmitter, type DataEvent, type NodeAircraftData, type NodeClockOffsetData, type NodeUpdateData, type NodeDiscoveredData, type MeshCoreNodeChangedData, type NeighborSightingData, type PathHashCollisionData, type MeshCoreNodeEventFacts, type TelemetryEventRow } from '../dataEventEmitter.js';
import type { DbMessage } from '../../../services/database.js';
import type { MeshCoreMessage } from '../../meshcoreManager.js';
import type { ReticulumMessageRow } from '../../../db/repositories/reticulum.js';
import { AutomationEngineService } from './automationEngineService.js';
import { VariableResolver } from './variableResolver.js';
import { getScheduleTimezone } from '../../utils/scheduleTimezone.js';
import { createMeshActionDeps } from './meshActionDeps.js';
import { createMeshNodeDataProvider } from './meshNodeData.js';
import { estimateHomeFromNodeHistory } from './leftHomeFromHistory.js';
import { sourceManagerRegistry } from '../../sourceManagerRegistry.js';
import { isAnyMeshCoreManager } from '../../sourceManagerTypes.js';
import { sweepPathHashCollisions, COLLISION_SWEEP_MS } from '../meshcorePathHashCollisionWatch.js';

let engine: AutomationEngineService | null = null;
let subscribed = false;
/** Last version we raised an `upgrade-available` event for (dedupe across polls). */
let lastUpgradeNotified: string | null = null;

export function getAutomationEngine(): AutomationEngineService | null {
  return engine;
}

/**
 * Raise the `upgrade-available` system event when a newer MeshMonitor release is
 * detected. Called from the version-check route. Deduped by version so repeated
 * polls (the route caches ~5 min) only fire automations once per new version.
 */
export async function notifyUpgradeAvailable(info: {
  latestVersion: string;
  currentVersion: string;
  releaseUrl?: string;
  releaseName?: string;
}): Promise<void> {
  if (!engine) return;
  if (!info.latestVersion || info.latestVersion === lastUpgradeNotified) return;
  lastUpgradeNotified = info.latestVersion;
  try {
    await engine.onSystem('upgrade-available', null, null, undefined, {
      latestVersion: info.latestVersion,
      currentVersion: info.currentVersion,
      releaseUrl: info.releaseUrl,
      releaseName: info.releaseName,
    });
  } catch (e: any) {
    logger.error(`[AutomationEngine] upgrade-available trigger error: ${e?.message}`);
  }
}

/** Reload enabled automations into the engine (called after CRUD). No-op if not started. */
export async function reloadAutomations(): Promise<void> {
  if (engine) await engine.load();
}

/**
 * Initialise the engine with real deps, load automations, and subscribe to the
 * event bus. Safe to call once during server bootstrap (after the database is
 * ready). Idempotent.
 */
export async function startAutomationEngine(): Promise<void> {
  if (engine) return;
  if (!databaseService.automationsRepo || !databaseService.automationVariablesRepo) {
    logger.warn('[AutomationEngine] database not ready; engine not started');
    return;
  }
  const varResolver = new VariableResolver(databaseService.automationVariablesRepo);
  engine = new AutomationEngineService({
    automationsRepo: databaseService.automationsRepo,
    varResolver,
    deps: createMeshActionDeps(),
    data: createMeshNodeDataProvider(),
    defaultTimezone: getScheduleTimezone,
    homeAnchorsRepo: databaseService.automationHomeAnchorsRepo,
    fireStateRepo: databaseService.automationFireStateRepo,
    estimateHomeFromHistory: async (nodeNum, thresholdMeters) => {
      const est = await estimateHomeFromNodeHistory(nodeNum, thresholdMeters);
      return est ? { latitude: est.latitude, longitude: est.longitude } : null;
    },
  });
  await engine.load();
  subscribe();
  // Staleness is packet ABSENCE, so it needs a timer, not an event (#4558 Phase A).
  engine.startStaleTicker();
  // Battery decline is a slow trend derived from telemetry history — polled on a
  // slower timer, no event to react to (#4558 Phase E).
  engine.startBatteryTrendTicker();
  // MeshCore path-hash collisions (#6803): contact updates schedule a check, and
  // this sweep also catches clears when a node ages out of the heard window.
  engine.startPathHashCollisionTicker(
    () => sweepPathHashCollisions(
      sourceManagerRegistry.getAllManagers().filter(isAnyMeshCoreManager).map((m) => m.sourceId),
    ),
    COLLISION_SWEEP_MS,
  );
  logger.info('[AutomationEngine] started');
  // Fire the system-start event so `trigger.system` (event: bootup) automations run.
  engine.onSystem('bootup', null, null).catch((e) => logger.error(`[AutomationEngine] bootup trigger error: ${e?.message}`));
}

function subscribe(): void {
  if (subscribed) return;
  subscribed = true;
  dataEventEmitter.on('data', (event: DataEvent) => {
    handleEvent(event).catch((e) =>
      logger.error(`[AutomationEngine] event handler error: ${e?.message}`),
    );
  });
}

/**
 * An ignored MeshCore message (#5408) is stored and shown collapsed, but it
 * must not trigger automations. Its bus event carries `filtered: 'ignore'`.
 */
export function shouldRouteMeshCoreMessageToAutomations(
  message: Pick<MeshCoreMessage, 'filtered' | 'resynced'>,
): boolean {
  // A reaction row (#5759) is let through; the per-rule opt-in
  // (`includeMeshCoreReactions`) is enforced in meshCoreMessageMatchesFilter.
  // An old room post pulled again by "Clear stored posts & re-sync" (#6579)
  // is not a new message, so it triggers nothing.
  return !message.filtered && message.resynced !== true;
}

async function handleEvent(event: DataEvent): Promise<void> {
  const e = engine;
  if (!e) return;
  await routeEventToEngine(e, event);
}

/** #5595: the MeshCore contact facts of a node event, for the trigger context. */
function meshCoreFacts(d: MeshCoreNodeEventFacts): MeshCoreNodeEventFacts {
  return { advType: d.advType, hops: d.hops, routeHops: d.routeHops, lastHeard: d.lastHeard };
}

/**
 * Map one bus event onto the engine's trigger entry points. Exported so the
 * routing (e.g. #5534's discovered-vs-updated split) is testable without
 * booting the singleton.
 */
export async function routeEventToEngine(e: AutomationEngineService, event: DataEvent): Promise<void> {
  const sourceId = event.sourceId ?? null;

  switch (event.type) {
    case 'message:new':
      await e.onMessage(event.data as DbMessage, sourceId);
      break;

    case 'meshcore:message':
      // MeshCore received messages were previously ignored by the engine (#3833).
      // An ignored message (#5408) is stored and shown collapsed, but must not
      // trigger automations.
      if (!shouldRouteMeshCoreMessageToAutomations(event.data as MeshCoreMessage)) break;
      await e.onMeshCoreMessage(event.data as MeshCoreMessage, sourceId);
      break;

    case 'reticulum:message':
      // Only genuinely inbound LXMF messages reach here — ReticulumManager's
      // self-origin guard skips emitting this event entirely for our own
      // addressed messages (#3960 Phase 2 WP3, mirrors #3914).
      await e.onReticulumMessage(event.data as ReticulumMessageRow, sourceId);
      break;

    case 'node:updated': {
      const { nodeNum, node, packetId, packetHash, discovered } = event.data as NodeUpdateData;
      const changed = Object.keys(node ?? {});
      // #5534: the originating packet's id/hash ride along when the emitter
      // knew them. A packet that also discovered the node already fired
      // trigger.nodeDiscovered (via `node:discovered`), so skip nodeUpdated
      // for it — one packet never fires both.
      if (!discovered) {
        await e.onNode('trigger.nodeUpdated', nodeNum, changed, sourceId, { packetId, packetHash });
      }
      // Hearing a node again is the fast recovery signal for trigger.nodeOnline
      // (#4558 Phase A) — the stale tick catches it as a fallback otherwise.
      await e.checkNodeOnline(nodeNum, sourceId);
      // Geofence + left-home checks only matter when position changed.
      if (changed.includes('latitude') || changed.includes('longitude')) {
        await e.checkGeofences(nodeNum, sourceId);
        await e.checkLeftHome(nodeNum, sourceId);
      }
      break;
    }

    case 'node:discovered': {
      // #5534: a node heard live for the first time on this source. Device
      // NodeDB / contact-list syncs never raise this event.
      const d = event.data as NodeDiscoveredData;
      if (d.nodeNum == null) {
        if (d.publicKey) {
          await e.onMeshCoreNode('trigger.nodeDiscovered', d.publicKey, [], sourceId, { packetHash: d.packetHash }, d.name, meshCoreFacts(d));
        }
      } else {
        await e.onNode('trigger.nodeDiscovered', d.nodeNum, [], sourceId, { packetId: d.packetId });
      }
      break;
    }

    case 'meshcore:node:changed': {
      // #5534: a known MeshCore node changed name/position/type/path.
      const d = event.data as MeshCoreNodeChangedData;
      await e.onMeshCoreNode('trigger.nodeUpdated', d.publicKey, d.changed, sourceId, { packetHash: d.packetHash }, d.name, meshCoreFacts(d));
      break;
    }

    case 'node:rebooted': {
      // Device Health (#4558 Phase B): the telemetry-save seam detected a node's
      // uptime reset. Fire trigger.nodeRebooted. Detection state lives in the DB
      // (the prior uptime row), not here, so this is a pure event forward.
      const data = event.data as { nodeNum: number | null; publicKey?: string | null; previousUptimeSeconds: number; uptimeSeconds: number };
      await e.onNodeRebooted(data.nodeNum, data.publicKey ?? null, data.previousUptimeSeconds, data.uptimeSeconds, sourceId);
      break;
    }

    case 'neighbor:sighting': {
      // Confirmed new neighbour (#6274): the neighbour watch saw a pending
      // neighbour again. Fire trigger.neighborAdded for the rules whose
      // confirmHours this sighting crosses. State lives in the DB ledger.
      await e.onNeighborSighting(event.data as NeighborSightingData, sourceId);
      break;
    }

    case 'meshcore:path_hash_collision': {
      // MeshCore path-hash collision detected / cleared (#6803). The collision
      // watch keeps the seen-state in the DB; the engine matches each rule's width.
      await e.onPathHashCollision(event.data as PathHashCollisionData, sourceId);
      break;
    }

    case 'node:powerChanged': {
      // Device Health (#4558 Phase C): the telemetry-save seam detected a node's
      // batteryLevel cross the firmware powered threshold (> 100). Fire
      // trigger.nodePowerChanged. Detection state lives in the DB (the prior
      // batteryLevel row), not here, so this is a pure event forward.
      const data = event.data as { nodeNum: number | null; publicKey?: string | null; previousPowered: boolean; powered: boolean; batteryLevel: number };
      await e.onNodePowerChanged(data.nodeNum, data.publicKey ?? null, data.previousPowered, data.powered, data.batteryLevel, sourceId);
      break;
    }

    case 'node:clockOffset': {
      // #6273: a passive MeshCore clock sample. Detection history lives in the
      // telemetry table; the engine only applies each rule's threshold.
      const data = event.data as NodeClockOffsetData;
      await e.onClockOffset(data.nodeNum, data.publicKey, data.offsetSeconds, data.previousOffsets, data.sampleSource, sourceId);
      break;
    }
    case 'node:aircraft': {
      // Likely-aircraft classification (#5364/#5365 Phase 1 WP3): the
      // classification-queue seam detected a genuine transition into the
      // flagged state (`previous !== true && current === true`, reason
      // 'position' only). Fire trigger.becameLikelyAircraft. Detection state
      // lives in the DB (the persisted `likelyAircraft` row), not here, so
      // this is a pure event forward.
      const data = event.data as NodeAircraftData;
      await e.onBecameLikelyAircraft(data, sourceId);
      break;
    }

    case 'node:mobility': {
      const data = event.data as {
        nodeNum: number;
        previous: number;
        current: number;
      };
      await e.checkBecameMobile(data.nodeNum, data.previous, data.current, sourceId);
      break;
    }

    case 'telemetry:batch': {
      const batch = event.data as Record<string, TelemetryEventRow[]>;
      for (const [nodeNumStr, readings] of Object.entries(batch)) {
        const nodeNum = Number(nodeNumStr);
        for (const r of readings) {
          await e.onTelemetry(nodeNum, r.telemetryType, r.value, r.unit, sourceId, {
            answersOwnRequest: r.answersOwnRequest === true,
            localStats: r.localStats === true,
            ...(r.meshcorePublicKey
              ? { meshcore: { publicKey: r.meshcorePublicKey, name: r.meshcoreName ?? null, advType: r.meshcoreAdvType ?? null } }
              : {}),
          });
        }
      }
      break;
    }

    case 'meshbeacon:received': {
      const data = event.data as {
        nodeNum: number;
        message: string;
        offerChannelName?: string;
        offerRegion?: number;
        offerPreset?: number;
      };
      await e.onMeshBeacon(
        data.nodeNum,
        data.message ?? '',
        {
          channelName: data.offerChannelName,
          region: data.offerRegion,
          preset: data.offerPreset,
        },
        sourceId,
      );
      break;
    }

    case 'connection:status': {
      const data = event.data as { connected: boolean; nodeNum?: number; reason?: string };
      await e.onSystem(
        data.connected ? 'source-connected' : 'source-disconnected',
        sourceId,
        data.nodeNum ?? null,
        data.reason,
      );
      break;
    }

    default:
      break; // other event types are not automation triggers in Phase 1a
  }
}
