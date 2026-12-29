/**
 * Real NodeDataProvider (#3653) — hydrates the subject node + latest telemetry
 * from the database for condition evaluation. All reads are best-effort: a miss
 * returns null and the condition resolves to false rather than throwing.
 */
import { keyedChannelNameFor } from '../../utils/meshcoreKeyedChannels.js';
import databaseService from '../../../services/database.js';
import { ALL_SOURCES } from '../../../db/repositories/index.js';
import type { NodeDataProvider, NodeFacts, StaleCandidate } from './engineContext.js';
import { sourceProtocol } from './channelUnify.js';
import { getCachedSignFlipContext, correctLatLon } from '../signFlipCorrection.js';
import { sourceManagerRegistry } from '../../sourceManagerRegistry.js';
import { isAnyMeshCoreSourceType } from '../../../utils/nodeTypeCategory.js';
import { isMeshCoreManager, isMeshtasticManager } from '../../sourceManagerTypes.js';
import { CHANNEL_DB_OFFSET } from '../../constants/meshtastic.js';
import { parseHopEmojiOverrides } from '../../../utils/hopEmoji.js';
import { sanitizeReticulumName } from '../../../utils/reticulumName.js';
import { isOwnNodeNum as isOwnedByAnySource, isOwnPublicKey as isOwnedPubkeyByAnySource, isOwnMeshCoreName as isOwnMeshCoreNameAnySource } from '../../utils/ownNodes.js';
import { getRouteLinks, pickRouteHops } from '../meshcoreRouteEvidence.js';
import { parsePathHops } from '../../../utils/meshcorePath.js';

function nodeIdOf(nodeNum: number): string {
  return `!${(nodeNum >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Name of a virtual channel (#5738). A message decrypted with a Channel
 * Database key is stored on channel `CHANNEL_DB_OFFSET + id`, which has no row
 * in the per-source `channels` table. An MQTT source has no channel rows at
 * all, so every one of its channels is named only here.
 *
 * Meshtastic rows only. A MeshCore source resolves a keyed index (#6308) to the
 * name of the key's channel instead; any other MeshCore index is a device slot
 * and has no name here.
 */
async function virtualChannelName(sourceId: string | null, channelIndex: number): Promise<string | null> {
  if (!Number.isInteger(channelIndex) || channelIndex < CHANNEL_DB_OFFSET) return null;
  if (sourceId) {
    const source = await databaseService.sources.getSource(sourceId);
    // A MeshCore index is a device slot, not a Channel Database id; only a
    // keyed index (#6308) has a name, taken from the key that opened it.
    if (source && isAnyMeshCoreSourceType(source.type)) return keyedChannelNameFor(sourceId, channelIndex);
  }
  const entry = await databaseService.channelDatabase.getByIdAsync(channelIndex - CHANNEL_DB_OFFSET);
  if (!entry || (entry.protocol ?? 'meshtastic') !== 'meshtastic') return null;
  const name = (entry.name ?? '').trim();
  return name || null;
}

export function createMeshNodeDataProvider(): NodeDataProvider {
  return {
    async getNode(sourceId, nodeNum) {
      try {
        const n = await databaseService.nodes.getNode(nodeNum, sourceId ?? undefined);
        return n ? (n as unknown as NodeFacts) : null;
      } catch {
        return null;
      }
    },

    // #5363: geofences judge the sign-flip corrected point when correction is
    // on for the source (the same detector and reference the maps use).
    async correctPosition(sourceId, latitude, longitude, precisionBits) {
      const c = correctLatLon(latitude, longitude, await getCachedSignFlipContext(sourceId), precisionBits);
      return { latitude: c.latitude ?? latitude, longitude: c.longitude ?? longitude };
    },

    async getTelemetry(_sourceId, nodeNum, telemetryType) {
      try {
        const t = await databaseService.getLatestTelemetryForTypeAsync(nodeIdOf(nodeNum), telemetryType);
        return t && t.value != null ? Number(t.value) : null;
      } catch {
        return null;
      }
    },

    /**
     * #4722 — current position of a waypoint a geofence is anchored to.
     *
     * An EXPIRED waypoint reads as gone. `expireAt` is epoch *seconds* (null or
     * 0 = never expires, matching `waypoints.listAsync`), and an expired
     * waypoint has already vanished from the map — continuing to fence the spot
     * it used to occupy would fire on a region the user believes no longer
     * exists. Failing closed here is the safer half of that trade.
     */
    async getWaypoint(sourceId, waypointId) {
      try {
        const w = await databaseService.waypoints.getAsync(sourceId, waypointId);
        if (!w || w.latitude == null || w.longitude == null) return null;
        if (w.expireAt != null && w.expireAt !== 0 && w.expireAt < Math.floor(Date.now() / 1000)) return null;
        return { latitude: Number(w.latitude), longitude: Number(w.longitude) };
      } catch {
        return null;
      }
    },

    async getChannelName(sourceId, channelIndex) {
      try {
        const ch = await databaseService.channels.getChannelById(channelIndex, sourceId ?? undefined);
        // A stored row wins, blank name included: '' is the unnamed primary
        // slot and a legitimate filter target (#4507).
        if (ch) return ch.name ?? null;
        return await virtualChannelName(sourceId, channelIndex);
      } catch {
        return null;
      }
    },

    async getMeshCoreMessage(sourceId, messageId) {
      if (!sourceId) return null;
      try {
        const row = await databaseService.meshcore.getMessageForSource(messageId, sourceId);
        return row ? { text: row.text, fromName: row.fromName ?? null } : null;
      } catch {
        return null;
      }
    },

    async getMeshCoreRoutePicks(sourceId, route, contacts, senderKey) {
      if (!sourceId) return undefined;
      try {
        const manager = sourceManagerRegistry.getManager(sourceId);
        return pickRouteHops({
          hops: parsePathHops(route),
          contacts,
          links: await getRouteLinks(sourceId),
          receiverKey: manager && isMeshCoreManager(manager) ? manager.getLocalTelemetryNodeId() : null,
          senderKey,
        });
      } catch {
        return undefined;
      }
    },

    async getMeshCoreContacts(sourceId) {
      if (!sourceId) return [];
      try {
        const manager = sourceManagerRegistry.getManager(sourceId);
        if (manager && isMeshCoreManager(manager)) return await manager.getContactsForView();
        // An MQTT ingest source keeps no contact table; its stored nodes name the relays.
        const rows = await databaseService.meshcore.getNodesBySource(sourceId);
        return rows.map((n) => ({
          publicKey: n.publicKey, name: n.name ?? undefined, advType: n.advType ?? undefined,
          latitude: n.latitude ?? undefined, longitude: n.longitude ?? undefined,
        }));
      } catch {
        return [];
      }
    },

    async isOwnMeshCoreName(name) {
      try {
        return isOwnMeshCoreNameAnySource(name);
      } catch {
        return false;
      }
    },

    async getChannels(sourceId) {
      try {
        // intentional cross-source: omitting sourceId returns channels from all sources
        const chans = await databaseService.channels.getAllChannels(sourceId ?? ALL_SOURCES);
        return chans.map((c) => ({ id: c.id, name: c.name, psk: c.psk ?? null, role: c.role ?? null }));
      } catch {
        return [];
      }
    },

    async getSourceProtocol(sourceId) {
      try {
        if (!sourceId) return null;
        const s = await databaseService.sources.getSource(sourceId);
        return s ? sourceProtocol(s.type) : null;
      } catch {
        return null;
      }
    },

    async getReticulumDisplayName(sourceId, hash) {
      try {
        if (!sourceId || !hash) return null;
        const dest = await databaseService.reticulum.getDestination(sourceId, hash);
        return sanitizeReticulumName(dest?.displayName);
      } catch {
        return null;
      }
    },

    async getHopEmojiOverrides(sourceId) {
      try {
        const s = databaseService.settings;
        return parseHopEmojiOverrides(
          await s.getSettingForSource(sourceId, 'hopEmojiZeroHop'),
          await s.getSettingForSource(sourceId, 'hopEmojiMqtt'),
        );
      } catch {
        return {};
      }
    },

    async getSourceType(sourceId) {
      try {
        if (!sourceId) return null;
        const s = await databaseService.sources.getSource(sourceId);
        return s?.type ?? null;
      } catch {
        return null;
      }
    },

    // Self-identity accessors (#3914) — read the live manager for the source so
    // the engine can drop self-originated events. A miss (source not connected)
    // returns null → no drop.
    async getLocalNodeNum(sourceId) {
      try {
        if (!sourceId) return null;
        const nodeNum = sourceManagerRegistry.getManager(sourceId)?.getLocalNodeInfo()?.nodeNum;
        return nodeNum != null ? Number(nodeNum) : null;
      } catch {
        return null;
      }
    },

    // Cross-source owned-node check (#4593) — the fallback the engine uses when
    // the event's own source has no local identity (an MQTT bridge). Reads the
    // registry live; an empty registry means "nothing is ours" → no drop.
    async isOwnNodeNum(nodeNum) {
      try {
        return isOwnedByAnySource(nodeNum);
      } catch {
        return false;
      }
    },

    // Airtime cutoff for the Engine: the same verdict the legacy timers use.
    // Only a Meshtastic TCP manager measures Channel Utilization; every other
    // source (MeshCore, Reticulum, MQTT, not connected) reads null → fail open.
    async getAirtimeGate(sourceId) {
      try {
        const m = sourceManagerRegistry.getManager(sourceId);
        if (!m || !isMeshtasticManager(m) || typeof m.getAirtimeGateVerdict !== 'function') return null;
        return await m.getAirtimeGateVerdict();
      } catch {
        return null;
      }
    },

    async getSelfPublicKey(sourceId) {
      try {
        if (!sourceId) return null;
        const m = sourceManagerRegistry.getManager(sourceId);
        return (m && isMeshCoreManager(m) ? m.getLocalNode()?.publicKey : null) ?? null;
      } catch {
        return null;
      }
    },

    // Cross-source owned-pubkey check (#4577 P2) — the fallback the engine uses
    // when the event's own MeshCore source has no self key (not yet connected)
    // or a different MeshCore source owns the key (multi-MC-source bridge
    // safety). Reads the registry live; an empty registry means "nothing is
    // ours" → no drop.
    async isOwnPublicKey(pubkey) {
      try {
        return isOwnedPubkeyByAnySource(pubkey);
      } catch {
        return false;
      }
    },

    // #4558 Phase A — enumerate every node across all registered sources with a
    // last-heard time normalized to epoch ms, for the periodic staleness check.
    // Best-effort: one source failing must not abort the rest, and an empty list
    // (or a missing method on an older provider) simply means no staleness fires.
    async listNodesForStaleCheck() {
      const out: StaleCandidate[] = [];
      try {
        for (const m of sourceManagerRegistry.getAllManagers()) {
          const sourceId = m.sourceId;
          try {
            // Ingest observers live in meshcore_nodes too; the else branch
            // below queries the Meshtastic table and finds nothing (#5094).
            if (isAnyMeshCoreSourceType(m.sourceType)) {
              const nodes = await databaseService.meshcore.getNodesBySource(sourceId);
              for (const n of nodes) {
                // MeshCore lastHeard is already epoch milliseconds.
                out.push({ sourceId, nodeNum: null, publicKey: n.publicKey, lastHeardMs: n.lastHeard ?? null });
              }
            } else if (m.sourceType !== 'reticulum') {
              // Meshtastic TCP + MQTT bridge/broker all populate the `nodes` table.
              const nodes = await databaseService.nodes.getAllNodes(sourceId);
              for (const n of nodes) {
                // Meshtastic lastHeard is epoch SECONDS → normalize to ms.
                out.push({
                  sourceId,
                  nodeNum: Number(n.nodeNum),
                  publicKey: null,
                  lastHeardMs: n.lastHeard != null ? n.lastHeard * 1000 : null,
                });
              }
            }
          } catch {
            // skip this source; keep enumerating the others
          }
        }
      } catch {
        return out;
      }
      return out;
    },

    // #4558 Phase E — battery-level (%) history for a Meshtastic node over the
    // trend window. Reads the durable `batteryLevel` telemetry series so the
    // decline is recomputed from the DB each tick (restart-safe). Telemetry
    // timestamps are epoch ms, matching `sinceMs`. batteryLevel-only for this
    // phase: `minDropPercent` is in percentage points, and voltage (volts) would
    // need a different unit — a possible follow-up. Best-effort: a miss returns
    // [] and the node is skipped rather than throwing.
    async getBatteryTrendSamples(sourceId, nodeNum, sinceMs) {
      try {
        // limit large enough to cover a busy node's window; DESC by timestamp.
        const rows = await databaseService.telemetry.getTelemetryByNode(
          nodeIdOf(nodeNum),
          2000,
          sinceMs,
          undefined,
          0,
          'batteryLevel',
          sourceId ?? undefined,
        );
        return rows.map((r) => ({ timestamp: Number(r.timestamp), value: Number(r.value) }));
      } catch {
        return [];
      }
    },

    // #4558 follow-up — battery-VOLTAGE history for a MeshCore node over the trend
    // window. MeshCore reports no battery %, only volts, and is durable ONLY in the
    // generic telemetry table (never a node column), keyed by nodeId = publicKey.
    // A local/companion node writes `mc_battery_volts` (the local poller); a remote
    // repeater/room-server writes `mc_status_battery_volts` (the remote scheduler) —
    // a given pubkey has one or the other, so we read the poller series first and
    // fall back to the status series when it's empty. Timestamps are epoch ms,
    // matching `sinceMs`. Best-effort: a miss returns [] and the node is skipped.
    async getMeshCoreBatteryTrendSamples(sourceId, publicKey, sinceMs) {
      const read = async (telemetryType: string) => {
        const rows = await databaseService.telemetry.getTelemetryByNode(
          publicKey,
          2000,
          sinceMs,
          undefined,
          0,
          telemetryType,
          sourceId ?? undefined,
        );
        return rows.map((r) => ({ timestamp: Number(r.timestamp), value: Number(r.value) }));
      };
      try {
        const volts = await read('mc_battery_volts');
        if (volts.length > 0) return volts;
        return await read('mc_status_battery_volts');
      } catch {
        return [];
      }
    },
  };
}
