/**
 * Shared MQTT-source packet ingestion.
 *
 * Decodes a Meshtastic ServiceEnvelope payload into rows in the
 * nodes/messages/positions/telemetry tables, attributed to the caller's
 * `sourceId`. Used by both MqttBrokerManager (ingesting packets from
 * locally-connected devices) and MqttBridgeManager (ingesting packets
 * pulled down from an upstream broker).
 *
 * Handles NODEINFO_APP, POSITION_APP, TEXT_MESSAGE_APP, TELEMETRY_APP, the
 * traceroute / neighbor / paxcounter / S&F ports, and a gateway's own
 * MAP_REPORT_APP (#6799). Other port numbers are skipped.
 */

import { mqttConsentStamp } from './utils/mqttConsentCapture.js';
import meshtasticProtobufService from './meshtasticProtobufService.js';
import { channelDecryptionService } from './services/channelDecryptionService.js';
import { dataEventEmitter, type TelemetryEventMeta } from './services/dataEventEmitter.js';
import { isAnswerToOwnTelemetryRequest } from './services/ownTelemetryRequests.js';
import { sendMessagePushNotification } from './services/messagePushNotifier.js';
import mqttPacketLogService from './services/mqttPacketLogService.js';
import { autoDeleteByDistanceService } from './services/autoDeleteByDistanceService.js';
import { aircraftAgeOutService } from './services/aircraftAgeOutService.js';
import databaseService from '../services/database.js';
import { isBlankMacAddr } from '../utils/nodeFieldBlanks.js';
import { isMqttNativeEcho } from './services/mqttNative/mqttNativeState.js';
import { decryptPkiDmToMqttNativeIdentity, isPkiDmToMqttNativeIdentity } from './services/mqttNative/mqttNativeReceive.js';

/**
 * Public Meshtastic channels that ship with the default key. Used to
 * bootstrap the channel_database for newly-created MQTT sources so the
 * decryption service can decode their traffic out of the box. Users can
 * still add/remove rows via the UI; this only inserts when no matching
 * name+psk row exists, so manual edits aren't clobbered.
 *
 * Format: `name` + 1-byte shorthand PSK (expanded by `expandShorthandPsk`
 * at cache load time — see channelDecryptionService.refreshChannelCache).
 *   0x01 → LongFast (the Meshtastic public default)
 */
const DEFAULT_MQTT_CHANNELS: ReadonlyArray<{ name: string; psk: string; pskLength: number }> = [
  { name: 'LongFast', psk: 'AQ==', pskLength: 1 },
];

/**
 * Ensure each well-known default-key channel exists in the channel_database
 * so the server-side decryption service can decrypt MQTT-relayed traffic
 * for newly added MQTT sources. Attribution is by sourceId — first MQTT
 * source to bootstrap a channel owns it. Subsequent calls are no-ops when
 * a matching row (by name, case-insensitive) already exists in any scope.
 */
export async function bootstrapMqttChannelDatabase(sourceId: string): Promise<void> {
  try {
    const existing = await databaseService.channelDatabase.getAllAsync();
    const haveName = new Set(existing.map((c) => (c.name ?? '').toLowerCase()));
    for (const ch of DEFAULT_MQTT_CHANNELS) {
      if (haveName.has(ch.name.toLowerCase())) continue;
      await databaseService.channelDatabase.createAsync({
        name: ch.name,
        psk: ch.psk,
        pskLength: ch.pskLength,
        isEnabled: true,
        // Intentionally NOT enforcing name validation. Enforcing it would make
        // this seed a HARD skip for any packet whose channel hash doesn't match
        // hash("LongFast", defaultKey) — which silently drops default-channel
        // traffic on non-LongFast modem presets (the default channel hashes as
        // "MediumSlow", "ShortFast", etc.). Correct attribution among same-key
        // channels (e.g. this seed vs a custom AQ== channel) is instead handled
        // by channelDecryptionService.tryDecrypt(), which PREFERS the
        // hash-matching channel while still falling back, so nothing is ever
        // left undecrypted. See channelDecryptionService hash-aware attribution.
        enforceNameValidation: false,
        description: `Auto-seeded for MQTT decryption (default Meshtastic key)`,
        createdBy: null,
      });
      logger.info(
        `MQTT source ${sourceId} bootstrapped channel_database entry "${ch.name}" with default key`,
      );
    }
    // Pick up the new row(s) on the next decryption attempt.
    await channelDecryptionService.refreshChannelCache();
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    logger.warn(`MQTT source ${sourceId} channel_database bootstrap failed: ${m}`);
  }
}
import type {
  DbNode,
  DbMessage,
  DbTelemetry,
  DbTraceroute,
  DbRouteSegment,
  DbNeighborInfo,
} from '../services/database.js';
import {
  PortNum,
  StoreForwardRequestResponse,
  getStoreForwardRequestResponseName,
  CHANNEL_DB_OFFSET,
  TransportMechanism,
  readIsAutomationBit,
} from './constants/meshtastic.js';
import { calculateDistance } from '../utils/distance.js';
import { buildRoutePositionsSnapshot } from './utils/tracerouteSnapshot.js';
import { isUnfinishedReturnLeg } from '../utils/tracerouteSegments.js';
import { canonicalTelemetryType, canonicalTelemetryUnit } from './utils/telemetryKeys.js';
import { resolveLastHeardSec, resolvePositionObservedAtMs, isLiveReception, isFirmwareReplayPacket } from './utils/replayGuard.js';
import { plausibleRxTime } from './utils/messageTime.js';
import { shouldDiscardPosition } from '../utils/nullIsland.js';
import { getDiscardInvalidPositions } from '../utils/positionIngestConfig.js';
import { logger } from '../utils/logger.js';
/** #4240: unix-seconds stamp for `transportLastMqtt`. Every row written by
 *  this module was, by definition, just heard over MQTT. */
const mqttSeenAt = (): number => Math.floor(Date.now() / 1000);
import {
  nodeNumToId,
  type ServiceEnvelopeShape,
  type PositionShape,
  MqttPacketFilter,
} from './mqttPacketFilter.js';
import { maybeRecordMqttCoverageReception } from './utils/coverageMqtt.js';
import { maybeRecordMqttLink } from './services/crossSourceLinkRecorder.js';
import { buildMqttFlight, emitPacketFlight } from './services/packetFlights.js';
import { isOwnMapReport, parseGatewayNodeNum } from './utils/okToMqtt.js';
import { recordMqttPositionHistory } from './utils/mqttPositionHistory.js';
import { getCachedSignFlipContext, correctLatLon } from './services/signFlipCorrection.js';

/**
 * First-drop-per-node tracker for ignore/geo-ignore noise suppression (see
 * `ingestServiceEnvelope`). Bounded so a source with many rotating/spoofed
 * node numbers can't leak memory; on overflow we simply clear and restart
 * logging at info for the next drop per node — this is a best-effort
 * logging aid, not correctness state.
 */
const droppedOnce = new Set<string>();
const DROPPED_ONCE_MAX = 10_000;
/** true the first time this (source,node) pair is dropped since process start.
 *  Best-effort noise suppression, not correctness state — on overflow the set
 *  is simply cleared and logging restarts. */
export function firstDropForNode(sourceId: string, nodeNum: number): boolean {
  const key = `${sourceId}:${nodeNum}`;
  if (droppedOnce.has(key)) return false;
  if (droppedOnce.size >= DROPPED_ONCE_MAX) droppedOnce.clear();
  droppedOnce.add(key);
  return true;
}
/** Exposed for tests to reset between cases. */
export function __resetFirstDropCacheForTest(): void {
  droppedOnce.clear();
}

/** Read a MeshPacket hop header field, accepting the protobufjs camelCase name
 *  or a bridge's raw snake_case name. Missing / non-numeric → undefined, so an
 *  absent hop_start stays "unknown" downstream rather than becoming 0 (#5366). */
function mqttHopField(packet: unknown, camel: string, snake: string): number | undefined {
  const p = packet as Record<string, unknown>;
  const v = p[camel] ?? p[snake];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * The POSITION payload with its coordinates moved to the sign-flip corrected
 * point when correction is on for `sourceId` and applies (#5363); otherwise the
 * payload itself. Used only as geo-gate input.
 */
async function signFlipCorrectedPosition(
  sourceId: string,
  position: PositionShape & { precisionBits?: number | null; precision_bits?: number | null },
): Promise<PositionShape> {
  const ctx = await getCachedSignFlipContext(sourceId);
  if (!ctx) return position;
  const latI = position.latitudeI ?? position.latitude_i;
  const lngI = position.longitudeI ?? position.longitude_i;
  if (typeof latI !== 'number' || typeof lngI !== 'number') return position;
  const precisionBits = position.precisionBits ?? position.precision_bits ?? undefined;
  const c = correctLatLon(latI / 1e7, lngI / 1e7, ctx, precisionBits);
  if (c.latitude == null || c.longitude == null) return position;
  if (c.latitude === latI / 1e7 && c.longitude === lngI / 1e7) return position;
  return {
    ...position,
    latitudeI: Math.round(c.latitude * 1e7),
    longitudeI: Math.round(c.longitude * 1e7),
    latitude_i: undefined,
    longitude_i: undefined,
  };
}

export interface MqttIngestionInput {
  sourceId: string;
  envelope: ServiceEnvelopeShape;
  /**
   * Geo filter used to classify POSITION_APP payloads after decode. Pass the
   * same MqttPacketFilter instance used for preFilter. `filter.classifyPosition`
   * performs a pure bbox classification ('in' | 'out' | 'unknown' | 'no-geo')
   * against the decoded position — it no longer tracks membership or drop
   * counters; ignore/lift/purge state lives in the `ignored_nodes` table via
   * `databaseService.ignoredNodes` instead.
   */
  filter?: MqttPacketFilter;
  /** Raw MQTT topic this envelope arrived on. Diagnostic; persisted on the packet log (#4114). */
  topic?: string;
  /**
   * This source's OWN gateway node number, used by the self-echo guard so MeshMonitor can
   * never flag itself as a violating gateway (#4114, §2(f.1)). `null`/omitted when the
   * source has no local identity yet — the guard then simply does not apply.
   */
  localGatewayNodeNum?: number | null;
  /**
   * #6800: this source is a lookup-only MQTT bridge. Only
   * {@link LOOKUP_ONLY_PORTNUMS} are stored, and nothing is announced: no
   * event on `dataEventEmitter`, no new-node alert, no live map flight, no
   * cross-source link.
   */
  lookupOnly?: boolean;
  /**
   * #6800 Phase 2B: id of the upstream broker this copy arrived from
   * (`lookupOnlyBrokerId`). A lookup-only NodeInfo with a key records it
   * under this broker in `lookup_only_node_keys`.
   */
  lookupOnlyBroker?: string;
  /**
   * #6800 Phase 2B: another broker already delivered this packet inside the
   * dedupe window. Nothing is stored except this broker's NodeInfo key.
   */
  lookupOnlyDuplicate?: boolean;
}

/**
 * #6800: the only ports a lookup-only source stores — NodeInfo-type reference
 * data. A map report keeps its identity fields only; its position is dropped.
 */
export const LOOKUP_ONLY_PORTNUMS: ReadonlySet<number> = new Set<number>([
  PortNum.NODEINFO_APP,
  PortNum.MAP_REPORT_APP,
]);

export interface MqttIngestionResult {
  ingested: boolean;
  /**
   * `own-echo`: our own MQTT-native publish coming back on the same source (#4305).
   * `lookup-only`: a port a lookup-only source does not store (#6800).
   * `duplicate`: a lookup-only copy another broker already delivered (#6800 Phase 2B).
   */
  reason?: 'no-packet' | 'no-decoded' | 'encrypted' | 'unsupported-portnum' | 'ignored' | 'geo-ignored' | 'distance' | 'decode-error' | 'own-echo' | 'lookup-only' | 'duplicate';
  portnum?: number;
}

/**
 * Insert an MQTT-sourced text message and run the same post-insert hooks every
 * other ingestion path runs (#4593). Before this existed, `mqttIngestion`
 * inserted the row fire-and-forget and stopped there, so for `mqtt_bridge` /
 * `mqtt_broker` sources:
 *   - the Automation Engine never woke up (it only listens on
 *     `dataEventEmitter`'s `data` event), and
 *   - no push/Apprise message alert was ever raised.
 *
 * Mirrors `meshtasticManager.processTextMessageProtobuf`: hooks fire ONLY when
 * the insert actually created a row. `insertMessage` is INSERT-OR-IGNORE keyed
 * on the `${sourceId}_${fromNum}_${packetId}` row id, so a packet redelivered
 * by a second gateway (or a Store & Forward replay of a message we already
 * hold) is a no-op — that dedup is what keeps a duplicate MQTT reception from
 * re-triggering an automation.
 *
 * Self-origin: the emit is NOT suppressed for our own nodes, so the live UI
 * still updates. The loop guard lives where #3914 put it — the Automation
 * Engine drops events whose sender is one of our own nodes, which now also
 * covers identity-less MQTT bridge sources (see utils/ownNodes.ts). The push
 * notifier applies the same check itself.
 */
async function insertAndAnnounceMessage(
  msg: DbMessage,
  sourceId: string,
  text: string,
  isDirectMessage: boolean,
): Promise<boolean> {
  // #5101: every message on this path arrived over MQTT.
  const row = msg.transportMechanism == null ? { ...msg, transportMechanism: TransportMechanism.MQTT } : msg;
  let inserted: boolean;
  try {
    inserted = await databaseService.messages.insertMessage(row, sourceId);
  } catch (err) {
    logger.error('Failed to insert MQTT message:', err);
    return false;
  }
  if (!inserted) return false;

  try {
    dataEventEmitter.emitNewMessage(row, sourceId);
  } catch (err) {
    logger.error('Failed to emit MQTT message event:', err);
  }
  void sendMessagePushNotification({
    message: row,
    messageText: text,
    isDirectMessage,
    sourceId,
    // MQTT sources have no local node of their own; the notifier's
    // cross-source `isOwnNodeNum` check covers self-origin instead.
    localNodeNum: null,
  });
  return true;
}

/**
 * A position judged outside the source's geo boundary. Capture display names
 * before purge so the ignore-list UI shows a real name, then geo-ignore
 * (insert-if-absent) and purge ONCE on the transition. Never clobbers a manual
 * ignore. Shared by POSITION_APP and MAP_REPORT_APP.
 */
async function geoIgnoreAndPurge(sourceId: string, fromNum: number, fromNodeId: string): Promise<void> {
  const existing = await databaseService.nodes.getNode(fromNum, sourceId);
  const inserted = await databaseService.ignoredNodes.addGeoIgnoreAsync(
    fromNum, sourceId, fromNodeId,
    // A node whose first-ever packet is an out-of-bbox POSITION has no
    // stored NodeInfo — fall back to the same stub naming the
    // traceroute path uses so the ignore-list UI never shows a blank.
    existing?.longName ?? `Node ${fromNodeId}`,
    existing?.shortName ?? fromNodeId.slice(-4),
  );
  // A tracked asset (#5354) is still geo-ignored, but never purged: its
  // retained history outlives the bbox. Checked only on the transition.
  if (inserted && (await databaseService.getAssetNodeAsync(fromNum))) {
    logger.info(`Geo-ignored tracked asset ${fromNodeId}@${sourceId}; skipping purge`);
  } else if (inserted) {
    // Fire-and-forget full purge (messages incl. broadcasts, telemetry,
    // traceroutes, neighbors, packet logs, node row). Ingestion must not
    // block the packet loop on a multi-table cascade. The ignore-cache
    // entry is already live (awaited above), so the gate drops the
    // node's subsequent traffic while the purge runs; a write racing
    // the cascade is last-writer-wins on the node row, which the next
    // packet's gate makes moot.
    void databaseService.deleteNodeAsync(fromNum, sourceId).catch((err) =>
      logger.warn(`Geo-purge failed for ${fromNodeId}@${sourceId}: ${err}`));
  }
}

/** #6799: a stored fix older than this yields to a coarser map report. */
export const MAP_REPORT_STALE_FIX_MS = 24 * 60 * 60 * 1000;

/** The stored position fields `shouldApplyMapReportPosition` compares against. */
export interface StoredPositionFields {
  latitude?: number | null;
  longitude?: number | null;
  positionPrecisionBits?: number | null;
  positionTimestamp?: number | null;
}

/**
 * #6799: may a map report's position replace the node's stored one?
 *
 * Map reports carry a deliberately reduced-precision fix, so:
 *  - no stored position → yes;
 *  - stored fix observed after this report → no (a newer POSITION_APP wins);
 *  - a report with no precision → no;
 *  - stored fix more than 24 h older than the report → yes (it is stale);
 *  - otherwise only when the report is at least as precise as the stored fix.
 *    A stored fix with no recorded precision counts as full precision (32), so
 *    an older row of unknown precision is never coarsened. A report with no
 *    precision (0 / missing) never replaces an existing fix.
 */
export function shouldApplyMapReportPosition(
  existing: StoredPositionFields | null | undefined,
  reportPrecisionBits: number | undefined,
  reportObservedAtMs: number,
): boolean {
  if (!existing || existing.latitude == null || existing.longitude == null) return true;
  if (existing.positionTimestamp != null && Number(existing.positionTimestamp) > reportObservedAtMs) return false;
  const storedBits = existing.positionPrecisionBits != null && existing.positionPrecisionBits > 0
    ? existing.positionPrecisionBits
    : 32;
  const reportBits = reportPrecisionBits != null && reportPrecisionBits > 0 ? reportPrecisionBits : 0;
  if (reportBits === 0) return false;
  // A precise fix this old no longer says where a mobile node is, so a newer,
  // coarser map report replaces it.
  if (existing.positionTimestamp != null && reportObservedAtMs - Number(existing.positionTimestamp) > MAP_REPORT_STALE_FIX_MS) return true;
  return reportBits >= storedBits;
}

/** Decoded `meshtastic.MapReport` fields this module reads (camelCase or snake_case). */
type MapReportShape = Record<string, unknown> & {
  longName?: string; long_name?: string;
  shortName?: string; short_name?: string;
  role?: number;
  hwModel?: number; hw_model?: number;
  firmwareVersion?: string; firmware_version?: string;
  latitudeI?: number; latitude_i?: number;
  longitudeI?: number; longitude_i?: number;
  altitude?: number;
  positionPrecision?: number; position_precision?: number;
};

/**
 * #6799: MAP_REPORT_APP — a gateway's own unencrypted report on `<root>/2/map/`.
 * Only a node's OWN report is used (`isOwnMapReport`: sender == publishing
 * gateway); anything else is left as `unsupported-portnum`, as before.
 *
 * Names / role / hwModel / firmware: same merge as NODEINFO_APP (blank or 0
 * keeps the stored value). There are no per-field timestamps for these, and a
 * map report comes from the node itself, so the latest arrival wins exactly as
 * between two NodeInfo packets. A replayed frame (rx_time far in the past)
 * writes no identity fields.
 *
 * Position: see `shouldApplyMapReportPosition`. The geo filter and inline
 * distance auto-delete judge the report's position only when it would be
 * stored, so a coarse report never overrules a precise fix already accepted.
 * The ignore list was already applied by the gate ahead of the switch.
 */
async function ingestMapReport(args: {
  sourceId: string;
  envelope: ServiceEnvelopeShape;
  filter?: MqttPacketFilter;
  payload: unknown;
  fromNum: number;
  fromNodeId: string;
  channelDatabaseId: number | null;
  effectiveChannel: number;
  lastHeardSec: number | undefined;
  nowMs: number;
  portnum: number;
  /** #6800: identity fields only (no position), written without any event. */
  lookupOnly?: boolean;
}): Promise<MqttIngestionResult> {
  const { sourceId, envelope, filter, fromNum, fromNodeId, nowMs, portnum } = args;
  if (!isOwnMapReport(envelope)) return { ingested: false, reason: 'unsupported-portnum', portnum };
  const report = args.payload as MapReportShape | null;
  if (!report || typeof report !== 'object' || report instanceof Uint8Array) {
    return { ingested: false, reason: 'decode-error', portnum };
  }

  const isReplay = args.lastHeardSec === undefined;
  const latI = report.latitudeI ?? report.latitude_i;
  const lngI = report.longitudeI ?? report.longitude_i;
  const lat = typeof latI === 'number' && latI !== 0 ? latI / 1e7 : undefined;
  const lng = typeof lngI === 'number' && lngI !== 0 ? lngI / 1e7 : undefined;
  const rawBits = report.positionPrecision ?? report.position_precision;
  const precisionBits = typeof rawBits === 'number' && rawBits > 0 ? rawBits : undefined;
  const alt = report.altitude;
  const rxTime = envelope.packet?.rxTime;
  const observedAtMs = resolvePositionObservedAtMs(typeof rxTime === 'number' ? rxTime : undefined, nowMs);

  let applyPosition = false;
  // #6800: a lookup-only source stores no positions.
  if (!args.lookupOnly && lat != null && lng != null && !shouldDiscardPosition(lat, lng, precisionBits, getDiscardInvalidPositions())) {
    const existing = await databaseService.nodes.getNode(fromNum, sourceId);
    applyPosition = shouldApplyMapReportPosition(existing as StoredPositionFields | null, precisionBits, observedAtMs);
  }

  if (applyPosition) {
    const geo = filter
      ? filter.classifyPosition(await signFlipCorrectedPosition(sourceId, { latitudeI: latI as number, longitudeI: lngI as number, precisionBits }))
      : 'no-geo';
    if (geo === 'out') {
      await geoIgnoreAndPurge(sourceId, fromNum, fromNodeId);
      return { ingested: false, reason: 'geo-ignored', portnum };
    }
    const outcome = await autoDeleteByDistanceService.applyInlineDistanceCheck(sourceId, fromNum, lat!, lng!, precisionBits);
    if (outcome !== 'kept') return { ingested: false, reason: 'distance', portnum };
  }

  const firmware = report.firmwareVersion ?? report.firmware_version;
  const hwModel = report.hwModel ?? report.hw_model;
  const node: Partial<DbNode> = {
    nodeNum: fromNum,
    nodeId: fromNodeId,
    ...(isReplay ? {} : {
      longName: report.longName ?? report.long_name ?? '',
      shortName: report.shortName ?? report.short_name ?? '',
      hwModel: typeof hwModel === 'number' ? hwModel : undefined,
      role: typeof report.role === 'number' ? report.role : undefined,
      firmwareVersion: typeof firmware === 'string' && firmware !== '' ? firmware : undefined,
    }),
    ...(applyPosition ? {
      latitude: lat,
      longitude: lng,
      altitude: typeof alt === 'number' && alt !== 0 ? alt : undefined,
      positionPrecisionBits: precisionBits,
      positionTimestamp: observedAtMs,
    } : {}),
    viaMqtt: true,
    transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
    // Only a resolved channel_database row. A map report travels on its own
    // topic with no channel of its own, so the raw slot fallback would
    // overwrite the virtual-channel id a NodeInfo/POSITION stamped.
    channel: args.channelDatabaseId !== null ? args.effectiveChannel : undefined,
    lastHeard: args.lastHeardSec,
    sourceId,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
  if (args.lookupOnly) {
    // #6800: as for NODEINFO_APP — repository write, no new-node alert, no event.
    void databaseService.nodes.upsertNode(node, sourceId).catch(err => logger.error('MQTT lookup-only upsertNode failed:', err));
    return { ingested: true, portnum };
  }
  void databaseService.upsertNodeAsync(node).catch(err => logger.error('MQTT upsertNode failed:', err));
  // Live UI update only, same as NODEINFO_APP / POSITION_APP (no automation trigger).
  dataEventEmitter.emitNodeBatchUpdate(fromNum, {
    lastHeard: node.lastHeard,
    ...(applyPosition ? { latitude: node.latitude, longitude: node.longitude, altitude: node.altitude } : {}),
  }, sourceId);
  return { ingested: true, portnum };
}

/**
 * Decode a Meshtastic ServiceEnvelope into rows in the nodes/messages/
 * positions/telemetry tables, attributed to `input.sourceId`. Has ~15
 * early-return paths, one per ingest outcome — see `MqttIngestionResult`.
 *
 * Renamed from the former exported `ingestServiceEnvelope` (body unchanged)
 * so the exported wrapper below can log every outcome from a single return
 * point instead of touching each early return. See
 * docs/internal/dev-notes/MQTT_PACKET_MONITOR_PHASE1_SPEC.md §2.10.
 */
async function ingestServiceEnvelopeInner(input: MqttIngestionInput): Promise<MqttIngestionResult> {
  const { sourceId, envelope, filter } = input;
  const packet = envelope.packet;
  if (!packet) return { ingested: false, reason: 'no-packet' };

  // #4305: a PKI DM addressed to this source's own MQTT-native node (a reply
  // to a DM we sent). Opened with our private key before channel decrypt.
  if (!packet.decoded && isPkiDmToMqttNativeIdentity(sourceId, packet)) {
    const dm = await decryptPkiDmToMqttNativeIdentity(sourceId, packet);
    if (dm) {
      (packet as { decoded?: Record<string, unknown> }).decoded = {
        portnum: dm.portnum,
        payload: dm.payload,
        emoji: dm.emoji,
        replyId: dm.replyId,
        bitfield: dm.bitfield,
      };
    }
  }

  // Server-side channel decryption — mirror the TCP path in
  // `meshtasticManager.processMeshPacket`. Public MQTT brokers republish
  // packets in their on-wire encrypted form (`packet.encrypted` set, no
  // `packet.decoded`). If any PSK in the channel_database matches, we
  // synthesize the `decoded` field and continue with normal ingest.
  if (!packet.decoded && packet.encrypted && packet.encrypted.length > 0 && channelDecryptionService.isEnabled()) {
    const fromNum = typeof packet.from === 'number' ? packet.from >>> 0 : 0;
    const pid = typeof packet.id === 'number' ? packet.id >>> 0 : 0;
    try {
      const r = await channelDecryptionService.tryDecrypt(
        packet.encrypted,
        pid,
        fromNum,
        typeof packet.channel === 'number' ? packet.channel : undefined,
        typeof packet.to === 'number' ? packet.to >>> 0 : undefined,
      );
      if (r.success) {
        // Carry tapback metadata (emoji, replyId) onto the synthesized
        // decoded shape so TEXT_MESSAGE_APP ingest can preserve it —
        // reactions otherwise lose their grouping in the unified view.
        // `channelDatabaseId` rides along too so the channel-resolution
        // step below can pick it up without re-running the cache scan.
        (packet as {
          decoded?: {
            portnum?: number;
            payload?: Uint8Array;
            emoji?: number;
            replyId?: number;
            channelDatabaseId?: number;
            // The originator's ok_to_mqtt bit must survive server-side decrypt —
            // violation detection reads it off the synthesized shape (#4114).
            bitfield?: number;
            // Tells a traceroute reply from a request (see TRACEROUTE_APP below).
            requestId?: number;
          };
        }).decoded = {
          portnum: r.portnum,
          payload: r.payload,
          emoji: r.emoji,
          replyId: r.replyId,
          channelDatabaseId: r.channelDatabaseId,
          bitfield: r.bitfield,
          requestId: r.requestId,
        };
      }
    } catch (err) {
      logger.debug(`MQTT ingest: server decryption error for packet from ${fromNum}: ${err}`);
    }
  }

  const decoded = packet.decoded;
  if (!decoded) return { ingested: false, reason: 'encrypted' };

  const portnum = typeof decoded.portnum === 'number' ? decoded.portnum : undefined;
  if (portnum === undefined) return { ingested: false, reason: 'no-decoded' };
  // #6800: a lookup-only source keeps NodeInfo-type data only. Checked after
  // server-side decrypt, since most MQTT traffic arrives encrypted.
  if (input.lookupOnly && !LOOKUP_ONLY_PORTNUMS.has(portnum)) {
    return { ingested: false, reason: 'lookup-only', portnum };
  }
  // #6800 Phase 2B: a duplicate copy only matters for its broker's NodeInfo key.
  if (input.lookupOnly && input.lookupOnlyDuplicate && portnum !== PortNum.NODEINFO_APP) {
    return { ingested: false, reason: 'duplicate', portnum };
  }

  const fromNum = typeof packet.from === 'number' ? packet.from >>> 0 : null;
  const toNum = typeof packet.to === 'number' ? packet.to >>> 0 : null;
  if (fromNum === null) return { ingested: false, reason: 'no-packet' };
  const fromNodeId = nodeNumToId(fromNum);
  const toNodeId = toNum !== null ? nodeNumToId(toNum) : '!ffffffff';
  const nowMs = Date.now();
  // Replay guard: resolve the lastHeard stamp once for this packet. Returns
  // undefined for a replayed/retained frame (rxTime far in the past), so the
  // node-upsert merges below preserve the node's existing lastHeard instead of
  // resurrecting an offline node. See utils/replayGuard.ts.
  const lastHeardSec = resolveLastHeardSec(packet.rxTime, nowMs);

  let payload: unknown;
  try {
    payload = meshtasticProtobufService.processPayload(portnum, decoded.payload ?? new Uint8Array());
  } catch (err) {
    logger.warn(`MQTT ingest: failed to decode portnum ${portnum}: ${err}`);
    return { ingested: false, reason: 'decode-error', portnum };
  }

  // NOTE: we intentionally do NOT write a slot/hash-keyed row to the `channels`
  // table here. On MQTT `packet.channel` is a per-sender channel *hash* (0-255),
  // not a stable 0-7 slot, so doing so split one logical channel (e.g. LongFast)
  // into many rows keyed by whatever hash each gateway used. The channel instead
  // surfaces by NAME through its channel_database row (resolved just below) — as
  // message rows on `CHANNEL_DB_OFFSET + dbId` and as a virtual channel in
  // /api/unified/channels. See docs/internal/dev-notes/MQTT_CHANNEL_CONSOLIDATION.md.

  // Resolve the channel_database row for this packet so downstream rows are
  // permission-keyed via channel_database_permissions instead of the raw
  // sender slot (which collides across senders on a shared MQTT broker).
  // The encoding is the same `CHANNEL_DB_OFFSET + id` convention nodeEnhancer
  // already enforces, so no schema migration is required. Falls back to the
  // raw slot if nothing resolves (e.g. an unencrypted packet on a broker
  // that strips channelId from its republished topic).
  const channelDatabaseId = await resolveChannelDatabaseIdForMqtt(envelope, packet);
  const rawSlot = typeof packet.channel === 'number' ? packet.channel : 0;
  const effectiveChannel =
    channelDatabaseId !== null ? CHANNEL_DB_OFFSET + channelDatabaseId : rawSlot;

  // Defense-in-depth ignore gate. Ignored senders' non-POSITION traffic never
  // ingests — covers the broker-manager caller (which shares this function and
  // has no handleDownlink pre-gate) and any encrypted packet that decrypted to
  // a non-position payload. POSITION flows through to its case below so the
  // node can reappear (lift) or be re-evaluated. Applies to BOTH reasons
  // (manual + geo).
  if (portnum !== PortNum.POSITION_APP &&
      databaseService.ignoredNodes.isIgnoredCached(fromNum, sourceId)) {
    return { ingested: false, reason: 'ignored', portnum };
  }

  switch (portnum) {
    case PortNum.NODEINFO_APP: {
      const user = payload as Record<string, any>;
      const node: Partial<DbNode> = {
        nodeNum: fromNum,
        nodeId: fromNodeId,
        longName: user.longName ?? user.long_name ?? '',
        shortName: user.shortName ?? user.short_name ?? '',
        hwModel: typeof user.hwModel === 'number' ? user.hwModel : (user.hw_model ?? 0),
        role: typeof user.role === 'number' ? user.role : undefined,
        viaMqtt: true,
        transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
        // Stamp the channel-database-encoded channel so
        // `filterNodesByChannelPermission` can gate map visibility on
        // the Virtual Channel Permissions the #3108 UI directs admins
        // toward. Without this the row's `channel` stays NULL → the
        // filter falls back to `channel_0` (a slot grant the UI hides
        // for MQTT scopes), so non-admins can never see MQTT nodes on
        // the map regardless of what they grant.
        channel: effectiveChannel,
        // #5231: `undefined` when this node reported no usable MAC, so the
        // repository merge keeps whatever another source learned. Two shapes
        // reach here looking like data: protobuf.js hands back an EMPTY buffer
        // for an unset `bytes` field (truthy), and firmware deprecated
        // `macaddr` in 2.1.x so plenty of nodes broadcast six zero bytes. Both
        // hex-encoded to a non-empty string that overwrote a real MAC on every
        // NodeInfo packet, and the enrichment report then re-offered the
        // identical copy forever.
        macaddr: isBlankMacAddr(user.macaddr) ? undefined : bytesToHex(user.macaddr),
        // publicKey is stored base64 across the rest of the codebase
        // (see meshtasticManager.ts:5546 and the security-config save
        // path at 3594). Using bytesToHex here would diverge from those
        // paths and trip the false-positive "key mismatch" warning every
        // time a node first ingested via MQTT later sends NodeInfo over
        // the direct radio link. Cleanup of existing hex rows happens in
        // migration 069.
        //
        // #5231: the emptiness check is load-bearing, not defensive. An unset
        // `public_key` decodes to an empty buffer, which is truthy, and
        // `Buffer.from(empty).toString('base64')` is `''` — while `upsertNode`
        // merges publicKey with `??`, which does not catch `''`. Every keyless
        // NodeInfo packet therefore wiped the key the user had just copied in
        // from another source, which is the field that kept "resurrecting".
        publicKey: pickPublicKeyBase64(user),
        lastHeard: lastHeardSec,
        sourceId,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      if (input.lookupOnly) {
        // #6800 Phase 2B: remember which key this broker reported, duplicate
        // copy or not, so key agreement sees brokers that disagree.
        const brokerKey = node.publicKey;
        const broker = input.lookupOnlyBroker;
        if (broker && brokerKey) {
          void Promise.resolve()
            .then(() => databaseService.lookupOnlyNodeKeys.upsertKey(sourceId, fromNum, broker, brokerKey))
            .catch(err => logger.error('MQTT lookup-only broker key upsert failed:', err));
        }
        if (input.lookupOnlyDuplicate) return { ingested: false, reason: 'duplicate', portnum };
        // #6800: reference data only. The repository write skips the new-node
        // alert in upsertNodeAsync, and no event reaches the live UI,
        // automations or notifications.
        void databaseService.nodes.upsertNode(node, sourceId).catch(err => logger.error('MQTT lookup-only upsertNode failed:', err));
        return { ingested: true, portnum };
      }
      void databaseService.upsertNodeAsync(node).catch(err => logger.error('MQTT upsertNode failed:', err));
      dataEventEmitter.emitNodeBatchUpdate(fromNum, { lastHeard: lastHeardSec }, sourceId);
      return { ingested: true, portnum };
    }

    case PortNum.POSITION_APP: {
      const position = payload as PositionShape & Record<string, any>;
      // #5363: with sign-flip correction on for this source, the geo gate
      // judges the corrected point, so a node that only dropped its minus
      // sign is not geo-ignored as outside the box. Detection skipped (or
      // correction off) = the reported fix, exactly as before. Only the
      // classification input changes; the stored fix stays as reported.
      const geo = filter ? filter.classifyPosition(await signFlipCorrectedPosition(sourceId, position)) : 'no-geo';

      if (geo === 'out') {
        await geoIgnoreAndPurge(sourceId, fromNum, fromNodeId);
        return { ingested: false, reason: 'geo-ignored', portnum };
      }

      if (geo === 'in') {
        // Inside → node reappears. Lift a geo-ignore if one exists (no-op for
        // manual / absent). liftGeoIgnoreAsync is TOCTOU-safe.
        await databaseService.ignoredNodes.liftGeoIgnoreAsync(fromNum, sourceId);
      }

      const latI = position.latitudeI ?? position.latitude_i;
      const lngI = position.longitudeI ?? position.longitude_i;
      const alt = position.altitude;
      const lat = typeof latI === 'number' ? latI / 1e7 : undefined;
      const lng = typeof lngI === 'number' ? lngI / 1e7 : undefined;
      // Reject bogus fixes before they reach the node row — Null Island (0,0),
      // a position-precision-obscured (0,0) that arrives re-centered as
      // (offset, offset), and out-of-range junk (issue #3763). The geo-bbox
      // classifier above does NOT catch these: with no bbox configured ('no-geo')
      // or a bbox spanning the equator/prime meridian, (0,0) sails through. MQTT
      // relays Meshtastic packets, so pass the sender's precision_bits to enable
      // the de-offset. A bogus fix still refreshes lastHeard; undefined lat/lon is
      // preserved by upsertNode's `?? existing` merge, so it never overwrites a
      // previously stored good position with garbage. The (0,0) discard honors the
      // global `discardInvalidPositions` setting; out-of-range junk is always dropped.
      const precisionBits = position.precisionBits ?? position.precision_bits ?? undefined;
      const positionIsBogus = shouldDiscardPosition(lat, lng, precisionBits, getDiscardInvalidPositions());
      if (positionIsBogus) {
        logger.debug(`MQTT: dropping bogus position (${lat}, ${lng}) precisionBits=${precisionBits} from ${fromNodeId}`);
      }

      // Aircraft age-out D3 lift: an aged-out aircraft is DB-ignored, so the
      // gate below would drop its fix before the post-upsert hook could lift
      // the ignore, and it could never come back on an MQTT source. Lift first,
      // on a live, trustworthy fix only. Manual and geo ignores are untouched.
      if (!positionIsBogus && lat != null && lng != null &&
          databaseService.ignoredNodes.isIgnoredCached(fromNum, sourceId)) {
        await aircraftAgeOutService.liftIfLivePosition(sourceId, fromNum, packet.rxTime, nowMs);
      }

      // After any lift attempt, a still-ignored sender must NOT ingest — this
      // catches manual ignores with an in-bounds position, a geo lift that lost
      // the race to a manual upgrade, and coordless ('unknown') positions from
      // an ignored node. A never-ignored node (or one just lifted) passes.
      if (databaseService.ignoredNodes.isIgnoredCached(fromNum, sourceId)) {
        return { ingested: false, reason: 'ignored', portnum };
      }

      // Fail-open ingest ('in' reappearance, 'unknown', or 'no-geo').

      // Inline auto-delete-by-distance (#3900): when this MQTT source has the
      // feature enabled, evaluate the fix as it arrives so a node beyond the
      // configured radius never touches the nodeDB / map — rather than waiting
      // for the next periodic sweep. Only on a trustworthy (non-bogus) fix; a
      // bogus position is not a reliable basis for a distance decision.
      if (!positionIsBogus && lat != null && lng != null) {
        const outcome = await autoDeleteByDistanceService.applyInlineDistanceCheck(sourceId, fromNum, lat, lng, precisionBits);
        if (outcome !== 'kept') {
          return { ingested: false, reason: 'distance', portnum };
        }
      }

      // Coverage Report (#5277 P2, §2.6): record one gateway reception per
      // (packet, path, gateway) for the survey map. Placed here — after the
      // geo/ignore/distance gates and only for a non-bogus fix — so Coverage
      // never shows a node the node table refused (Decision D2). Non-blocking
      // and fully self-contained: never throws into ingest, never emits on
      // dataEventEmitter, and no-ops when the per-source opt-in is off
      // (default). See src/server/utils/coverageMqtt.ts.
      if (!positionIsBogus && lat != null && lng != null) {
        void maybeRecordMqttCoverageReception({
          sourceId,
          envelope,
          fromNum,
          localGatewayNodeNum: input.localGatewayNodeNum,
          lat,
          lng,
          altitude: typeof alt === 'number' ? alt : null,
          precisionBits: precisionBits ?? null,
          channel: effectiveChannel,
          nowMs,
        });
        // Position history (#5364/#5365 Phase 3): store every trustworthy MQTT
        // fix as position telemetry, as the TCP path always has, so Position
        // History and flight trails work for MQTT-heard nodes. Deduped across
        // gateways on the packet id; non-throwing, not awaited.
        const positionTime = position.time;
        void recordMqttPositionHistory({
          sourceId,
          fromNum,
          nodeId: fromNodeId,
          packetId: typeof packet.id === 'number' ? packet.id >>> 0 : 0,
          latitude: lat,
          longitude: lng,
          altitude: typeof alt === 'number' ? alt : undefined,
          precisionBits: precisionBits ?? undefined,
          channel: effectiveChannel,
          positionTimeSec: typeof positionTime === 'number' && positionTime > 0 ? positionTime : undefined,
          nowMs,
        });
      }

      const node: Partial<DbNode> = {
        nodeNum: fromNum,
        nodeId: fromNodeId,
        // Intentionally omit longName/shortName/hwModel: this upsert only
        // refreshes lastHeard. Passing '' / 0 would clobber names previously
        // saved from a NODEINFO_APP packet, because the upsert merge treats
        // an empty string / 0 as a provided value and overwrites. This was the
        // root cause of MQTT nodes appearing nameless after their NodeInfo.
        // See NODEINFO_APP above — `node.channel` must carry the
        // CHANNEL_DB_OFFSET-encoded virtual-channel id for the map
        // filter to honor Virtual Channel Permissions.
        channel: effectiveChannel,
        latitude: positionIsBogus ? undefined : lat,
        longitude: positionIsBogus ? undefined : lng,
        // #5292: persist HOW precise this fix is and WHEN it was observed.
        // Without them an MQTT-fed row could not be compared against another
        // source's row of the same node, so the unified view fell back to
        // "newest lastHeard wins" and flipped between a 13-bit and a 14-bit
        // rendering of one physical spot as unrelated traffic bumped either
        // row. Both are dropped with the coordinates on a bogus fix — a
        // precision or a timestamp describing a position we refused to store
        // would outrank a real fix from another source.
        positionPrecisionBits: positionIsBogus ? undefined : precisionBits,
        // Observation time, not arrival (#5401): a retained or replayed frame
        // keeps its original rx_time rather than posing as the freshest fix.
        positionTimestamp: positionIsBogus
          ? undefined
          : resolvePositionObservedAtMs(typeof packet.rxTime === 'number' ? packet.rxTime : undefined, nowMs),
        // Drop altitude too on a bogus fix — an altitude with no trustworthy
        // horizontal position is not worth persisting.
        altitude: positionIsBogus ? undefined : (typeof alt === 'number' ? alt : undefined),
        viaMqtt: true,
        transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
        lastHeard: lastHeardSec,
        sourceId,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      void databaseService.upsertNodeAsync(node).then(() => {
        // Likely-aircraft classification (#5364/#5365): non-throwing,
        // coalescing queue — see aircraftClassificationService.ts. Only for a
        // trustworthy fix with an altitude to classify.
        const hasAlt = !positionIsBogus && typeof alt === 'number';
        // Phase 2 D3: a LIVE, trustworthy fix lifts an aged-out aircraft's
        // DB-only ignore (retained/replayed frames never count), then queues
        // the classification only when there is an altitude, as before.
        if (!positionIsBogus) {
          aircraftAgeOutService.handlePositionReception(sourceId, fromNum, packet.rxTime, Date.now(), { classify: hasAlt });
        }
      }).catch(err => logger.error('MQTT upsertNode failed:', err));
      // Live UI update, coalesced per source (no automation triggers). Same
      // fields the TCP path sends on a position packet.
      dataEventEmitter.emitNodeBatchUpdate(fromNum, {
        lastHeard: node.lastHeard,
        latitude: node.latitude,
        longitude: node.longitude,
        altitude: node.altitude,
      }, sourceId);
      return { ingested: true, portnum };
    }

    case PortNum.TEXT_MESSAGE_APP: {
      const text = typeof payload === 'string' ? payload : '';
      if (!text) return { ingested: false, reason: 'decode-error', portnum };
      const packetId = typeof packet.id === 'number' ? packet.id >>> 0 : 0;
      // Tapback metadata. `emoji=1` flags reactions; `reply_id` points at
      // the parent packet id. Both live as siblings of `payload` on the
      // decoded Data protobuf. When the bridge published an already-decoded
      // packet they're on `packet.decoded`; when we server-decrypted via
      // channel_database, channelDecryptionService now surfaces them on
      // the synthesized `decoded` object (see `DecryptionResult`).
      // Without these fields the unified view's `isReactionMessage` test
      // fails for MQTT-sourced reactions and they render as full inline
      // messages instead of grouping under the parent — see
      // https://github.com/Yeraze/meshmonitor/issues/3092 follow-up.
      const decodedAny = decoded as Record<string, unknown>;
      const rawEmoji =
        (decodedAny.emoji as number | undefined) ?? undefined;
      const emoji = typeof rawEmoji === 'number' && rawEmoji > 0 ? rawEmoji : undefined;
      const rawReplyId =
        (decodedAny.replyId as number | undefined) ??
        (decodedAny.reply_id as number | undefined);
      const replyId =
        typeof rawReplyId === 'number' && rawReplyId > 0 ? rawReplyId >>> 0 : undefined;
      // A message directed at a specific node (not broadcast / ^all) belongs in
      // the direct-message view, not a channel. Mirror the TCP/radio path
      // (meshtasticManager.processTextMessageProtobuf forces channelIndex = -1 for
      // toNum !== 4294967295, independent of PKI status). Without this, an
      // MQTT-sourced directed message is bucketed into its channel and renders as
      // an ordinary broadcast in both per-source chat and Unified Messages (#4152).
      const isDirectMessage = toNum !== null && toNum !== 0xffffffff;
      const messageChannel = isDirectMessage ? -1 : effectiveChannel;
      const msg: DbMessage = {
        // Row ID uses the TCP convention `${sourceId}_${fromNum}_${packetId}`
        // — underscores, fromNum middle, packetId last — so the unified
        // dedup parser (extractPacketIdFromRowId in unifiedRoutes.ts) can
        // recover the packet ID and collapse TCP/MQTT receptions of the
        // same mesh packet into one entry with a multi-source receptions
        // array. Diverging from this format makes the same packet appear
        // N times in the unified view (one per receiving source).
        id: `${sourceId}_${fromNum}_${packetId || nowMs}`,
        fromNodeNum: fromNum,
        toNodeNum: toNum ?? 0xffffffff,
        fromNodeId,
        toNodeId,
        text,
        channel: messageChannel,
        portnum,
        timestamp: nowMs,
        // Guard against an implausible rxTime: MQTT gateway packets frequently
        // arrive with an unset (0) receive time, and unsynced-RTC nodes report
        // a small nonzero boot-uptime value instead. Either would make the
        // unified view's canonical resolve land on an early-1970 date, so
        // plausibleRxTime (shared with canonicalMessageTime, #4206) filters
        // both out at ingestion rather than only at display time.
        rxTime: plausibleRxTime(typeof packet.rxTime === 'number' ? packet.rxTime * 1000 : undefined) ?? undefined,
        rxSnr: typeof packet.rxSnr === 'number' ? packet.rxSnr : undefined,
        rxRssi: typeof packet.rxRssi === 'number' ? packet.rxRssi : undefined,
        // Hop header fields (#5366). The TCP path stores these on every
        // message row; MQTT ingest dropped them, so every MQTT reception in
        // Unified Messages read as "hop count unknown". Same camel/snake read
        // as meshtasticManager so both paths agree.
        hopStart: mqttHopField(packet, 'hopStart', 'hop_start'),
        hopLimit: mqttHopField(packet, 'hopLimit', 'hop_limit'),
        viaMqtt: true,
        emoji,
        replyId,
        createdAt: nowMs,
        sourcePath: 'mqtt_bridge',
        // Data.bitfield bit 2 (#6449); NULL when the bitfield is absent.
        isAutomation: readIsAutomationBit(decodedAny.bitfield as number | null | undefined) ?? undefined,
      } as DbMessage;
      (msg as any).sourceId = sourceId;
      // Use the repo's per-source insert — the `databaseService.insertMessage`
      // facade drops the sourceId, leaving rows orphaned (`sourceId=NULL`)
      // and invisible to source-scoped queries like /api/unified/messages.
      // Awaited (was fire-and-forget) so the post-insert hooks below only run
      // for a row that was actually created — see insertAndAnnounceMessage.
      await insertAndAnnounceMessage(msg, sourceId, text, isDirectMessage);
      // Refresh lastHeard for the sender.
      void databaseService.upsertNodeAsync({
        nodeNum: fromNum,
        nodeId: fromNodeId,
        // Intentionally omit longName/shortName/hwModel: this upsert only
        // refreshes lastHeard. Passing '' / 0 would clobber names previously
        // saved from a NODEINFO_APP packet, because the upsert merge treats
        // an empty string / 0 as a provided value and overwrites. This was the
        // root cause of MQTT nodes appearing nameless after their NodeInfo.
        lastHeard: lastHeardSec,
        viaMqtt: true,
        transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
        createdAt: nowMs,
        updatedAt: nowMs,
      }, sourceId).catch(err => logger.error('MQTT upsertNode failed:', err));
      dataEventEmitter.emitNodeBatchUpdate(fromNum, { lastHeard: lastHeardSec }, sourceId);
      return { ingested: true, portnum };
    }

    case PortNum.TELEMETRY_APP: {
      const t = payload as Record<string, any>;
      const ts = nowMs;
      const packetId = typeof packet.id === 'number' ? packet.id >>> 0 : undefined;
      // trigger.telemetry feed, same rules as the TCP path: live readings only
      // (a retained/replayed frame must not fire on stale values), and a
      // reading that answers a telemetry request we sent through any source is
      // flagged so telemetry triggers skip it (request → reply loop guard).
      const rxTimeSec = typeof packet.rxTime === 'number' ? packet.rxTime : undefined;
      const telemetryEventMeta: TelemetryEventMeta | undefined =
        isLiveReception(rxTimeSec, nowMs) && !isFirmwareReplayPacket(fromNum, packetId, rxTimeSec ?? null)
          ? { answersOwnRequest: isAnswerToOwnTelemetryRequest(Number((decoded as { requestId?: number | string }).requestId ?? 0)) }
          : undefined;
      const metricsGroups: Array<[string, any]> = [
        ['device', t.deviceMetrics ?? t.device_metrics],
        ['environment', t.environmentMetrics ?? t.environment_metrics],
        ['airQuality', t.airQualityMetrics ?? t.air_quality_metrics],
        ['power', t.powerMetrics ?? t.power_metrics],
        ['health', t.healthMetrics ?? t.health_metrics],
      ];
      let any = false;
      for (const [groupName, metrics] of metricsGroups) {
        if (!metrics || typeof metrics !== 'object') continue;
        for (const [key, val] of Object.entries(metrics)) {
          if (typeof val !== 'number') continue;
          // Normalize to the canonical key serial ingestion uses (issue #3314),
          // so MQTT-sourced environment/device metrics match the UI's expected
          // keys instead of dotted forms like `environment.barometricPressure`.
          const telemetryType = canonicalTelemetryType(groupName, key);
          const tel: DbTelemetry = {
            nodeId: fromNodeId,
            nodeNum: fromNum,
            telemetryType,
            timestamp: ts,
            value: val,
            unit: canonicalTelemetryUnit(telemetryType),
            createdAt: ts,
            packetId,
            packetTimestamp: typeof t.time === 'number' ? t.time * 1000 : undefined,
          };
          void databaseService.insertTelemetryAsync(tel, sourceId)
            .then(() => {
              if (telemetryEventMeta) dataEventEmitter.emitTelemetry(fromNum, tel, sourceId, telemetryEventMeta);
            })
            .catch(err => logger.error('MQTT insertTelemetry failed:', err));
          any = true;
        }
      }
      const node: Partial<DbNode> = {
        nodeNum: fromNum,
        nodeId: fromNodeId,
        // Intentionally omit longName/shortName/hwModel: this upsert only
        // refreshes lastHeard. Passing '' / 0 would clobber names previously
        // saved from a NODEINFO_APP packet, because the upsert merge treats
        // an empty string / 0 as a provided value and overwrites. This was the
        // root cause of MQTT nodes appearing nameless after their NodeInfo.
        lastHeard: lastHeardSec,
        viaMqtt: true,
        transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      const deviceMetrics = t.deviceMetrics ?? t.device_metrics;
      if (deviceMetrics && typeof deviceMetrics === 'object') {
        const batteryLevel = deviceMetrics.batteryLevel ?? deviceMetrics.battery_level;
        const voltage = deviceMetrics.voltage;
        const channelUtilization = deviceMetrics.channelUtilization ?? deviceMetrics.channel_utilization;
        const airUtilTx = deviceMetrics.airUtilTx ?? deviceMetrics.air_util_tx;
        const uptimeSeconds = deviceMetrics.uptimeSeconds ?? deviceMetrics.uptime_seconds;
        if (typeof batteryLevel === 'number' && Number.isFinite(batteryLevel)) {
          node.batteryLevel = batteryLevel;
        }
        if (typeof voltage === 'number' && Number.isFinite(voltage)) {
          node.voltage = voltage;
        }
        if (typeof channelUtilization === 'number' && Number.isFinite(channelUtilization)) {
          node.channelUtilization = channelUtilization;
        }
        if (typeof airUtilTx === 'number' && Number.isFinite(airUtilTx)) {
          node.airUtilTx = airUtilTx;
        }
        // #6675: kept on the row so it outlives the telemetry purge.
        if (typeof uptimeSeconds === 'number' && Number.isFinite(uptimeSeconds)) {
          node.uptimeSeconds = uptimeSeconds;
        }
      }
      void databaseService.upsertNodeAsync(node, sourceId).catch(err => logger.error('MQTT upsertNode failed:', err));
      dataEventEmitter.emitNodeBatchUpdate(fromNum, { lastHeard: lastHeardSec }, sourceId);
      return any ? { ingested: true, portnum } : { ingested: false, reason: 'decode-error', portnum };
    }

    case PortNum.TRACEROUTE_APP: {
      // Only a REPLY (request_id set) is a traceroute result; ingestTraceroute
      // refreshes the two nodes for a request and stores nothing else.
      const requestId = Number((decoded as { requestId?: number | string }).requestId ?? 0);
      const isReply = Number.isFinite(requestId) && requestId !== 0;
      await ingestTraceroute(sourceId, packet, payload as Record<string, any>, fromNum, fromNodeId, toNum, toNodeId, nowMs, effectiveChannel, isReply);
      return { ingested: true, portnum };
    }

    case PortNum.NEIGHBORINFO_APP: {
      const ok = await ingestNeighborInfo(sourceId, payload as Record<string, any>, fromNum, fromNodeId, nowMs, lastHeardSec);
      return ok ? { ingested: true, portnum } : { ingested: false, reason: 'decode-error', portnum };
    }

    case PortNum.PAXCOUNTER_APP: {
      const ok = await ingestPaxcounter(sourceId, packet, payload as Record<string, any>, fromNum, fromNodeId, nowMs);
      return ok ? { ingested: true, portnum } : { ingested: false, reason: 'decode-error', portnum };
    }

    case PortNum.STORE_FORWARD_APP: {
      const ok = await ingestStoreForward(sourceId, packet, payload as Record<string, any>, fromNum, fromNodeId, toNum, toNodeId, nowMs, effectiveChannel);
      return ok ? { ingested: true, portnum } : { ingested: false, reason: 'unsupported-portnum', portnum };
    }

    case PortNum.MAP_REPORT_APP:
      return ingestMapReport({
        sourceId, envelope, filter, payload, fromNum, fromNodeId,
        channelDatabaseId, effectiveChannel, lastHeardSec, nowMs, portnum,
        lookupOnly: input.lookupOnly === true,
      });

    default:
      return { ingested: false, reason: 'unsupported-portnum', portnum };
  }
}

/**
 * Public entry point — thin wrapper around `ingestServiceEnvelopeInner` that
 * logs the outcome to the MQTT Packet Monitor exactly once, from the single
 * return point here, regardless of which early return the inner function
 * took. Fire-and-forget: the packet-log write never delays or can fail the
 * ingest pipeline. Because the log call reads `packet.decoded` *after* the
 * inner run, server-decrypted copies correctly record `decryptedBy:'server'`
 * and their resolved portnum/preview.
 */
/**
 * #5156: record the `ok_to_mqtt` bit of one ingested envelope on the sender's
 * node row. Runs after ingest so the server-side decrypt above has already
 * put the originator's bitfield on `packet.decoded`. UPDATE-only: if the node
 * row is not written yet (fire-and-forget upserts), the next packet records it.
 */
async function recordEnvelopeMqttConsent(input: MqttIngestionInput): Promise<void> {
  const packet = input.envelope.packet;
  if (!packet || typeof packet.from !== 'number') return;
  const stamp = mqttConsentStamp({
    transportMechanism: TransportMechanism.MQTT,
    arrivedViaMqtt: true,
    bitfield: packet.decoded?.bitfield,
    heardSec: resolveLastHeardSec(packet.rxTime, Date.now()),
  });
  if (stamp.mqttOkToMqtt === undefined || stamp.mqttOkToMqttAt === undefined) return;
  await databaseService.nodes.recordMqttConsent(packet.from >>> 0, input.sourceId, stamp.mqttOkToMqtt, stamp.mqttOkToMqttAt);
}

export async function ingestServiceEnvelope(input: MqttIngestionInput): Promise<MqttIngestionResult> {
  // #4305 feedback-loop guard: a packet this same source just published as its
  // MQTT-native identity, coming back from the broker. It is already stored
  // (as a sent message) and must not be stored again or re-enter the event
  // bus. Logged to the packet monitor, nothing else.
  const echoPacket = input.envelope.packet;
  if (echoPacket && isMqttNativeEcho(input.sourceId, echoPacket.from, echoPacket.id)) {
    const echo: MqttIngestionResult = { ingested: false, reason: 'own-echo' };
    void mqttPacketLogService.logEnvelope(input.sourceId, input.envelope, echo, input.topic, input.localGatewayNodeNum);
    return echo;
  }
  const result = await ingestServiceEnvelopeInner(input);
  // #5156: remember the sender's ok_to_mqtt bit on this source, for the opt-in
  // anonymous-viewer filter. Only for packets the node table took; an
  // unreadable bitfield records nothing (unknown consent stays unknown).
  if (input.lookupOnly) {
    // #6800: a lookup-only source feeds no view. No consent record (it only
    // drives the anonymous-viewer filter), no packet log, no "heard here"
    // link, no live map flight.
    return result;
  }
  if (result.ingested) {
    void recordEnvelopeMqttConsent(input).catch(err => logger.debug('MQTT consent record failed:', err));
  }
  void mqttPacketLogService.logEnvelope(
    input.sourceId,
    input.envelope,
    result,
    input.topic,
    input.localGatewayNodeNum,
  );
  // Cross-source "heard here" links (#5561): a gateway on this MQTT source
  // heard one of our own radios over RF. Skipped for packets the node table
  // refused (ignored / geo / distance). Non-blocking; never throws; sends
  // nothing and emits nothing on dataEventEmitter.
  if (
    result.reason !== 'no-packet' &&
    result.reason !== 'ignored' &&
    result.reason !== 'geo-ignored' &&
    result.reason !== 'distance'
  ) {
    void maybeRecordMqttLink({
      sourceId: input.sourceId,
      envelope: input.envelope,
      localGatewayNodeNum: input.localGatewayNodeNum,
    });
  }
  // Live packet traffic on the map (#4835): one flight per gateway reception,
  // skipped for packets the node table refused. Not tied to the MQTT packet
  // log setting, stores nothing, and a no-op while no map watches the source.
  if (
    result.reason !== 'no-packet' &&
    result.reason !== 'ignored' &&
    result.reason !== 'geo-ignored' &&
    result.reason !== 'distance'
  ) {
    emitPacketFlight(input.sourceId, () => {
      const p = input.envelope.packet;
      if (!p) return null;
      const portnum = typeof p.decoded?.portnum === 'number' ? p.decoded.portnum : result.portnum;
      return buildMqttFlight({
        sourceId: input.sourceId,
        fromNum: p.from,
        gatewayNodeNum: parseGatewayNodeNum(input.envelope.gatewayId),
        relayNode: p.relayNode,
        hopStart: p.hopStart,
        hopLimit: p.hopLimit,
        kind: typeof portnum === 'number' ? meshtasticProtobufService.getPortNumName(portnum) : 'ENCRYPTED',
        snr: p.rxSnr,
        rssi: p.rxRssi,
      });
    });
  }
  if (
    (result.reason === 'ignored' || result.reason === 'geo-ignored' || result.reason === 'distance') &&
    typeof input.envelope.packet?.from === 'number'
  ) {
    const fromNum = input.envelope.packet.from >>> 0;
    const nodeId = nodeNumToId(fromNum);
    if (firstDropForNode(input.sourceId, fromNum)) {
      logger.info(`MQTT ${input.sourceId}: dropping ${result.reason} node ${nodeId} (subsequent drops silenced)`);
    } else {
      logger.debug(`MQTT ${input.sourceId}: ${result.reason} drop for node ${nodeId}`);
    }
  }
  return result;
}

/**
 * TRACEROUTE_APP — persist the traceroute record, a hop-count telemetry
 * datum, and any route segments we can compute from known node positions.
 * The record is written in REPLY-PACKET form (`fromNodeNum` answered,
 * `toNodeNum` asked); readers get it requester-first from the repository.
 * Mirrors the TCP path's storage side (skipping presentation-only steps
 * like human-readable route text generation and the autoresponder
 * delivery hook, which don't apply to MQTT-sourced traceroutes).
 */
async function ingestTraceroute(
  sourceId: string,
  packet: any,
  routeDiscovery: Record<string, any>,
  fromNum: number,
  fromNodeId: string,
  toNum: number | null,
  toNodeId: string,
  nowMs: number,
  effectiveChannel: number,
  isReply: boolean,
): Promise<void> {
  const BROADCAST_ADDR = 4294967295;
  // Replay guard (see utils/replayGuard.ts): undefined for a stale replay so the
  // upsert preserves the node's existing lastHeard.
  const lastHeard = resolveLastHeardSec(packet.rxTime, nowMs);
  const isValidRouteNode = (n: number): boolean => n > 3 && n !== 255 && n !== 65535;

  // Refresh sender. Don't clobber an existing name.
  const existingFrom = await databaseService.nodes.getNode(fromNum, sourceId);
  await databaseService.nodes.upsertNode(
    existingFrom
      ? { nodeNum: fromNum, nodeId: fromNodeId, lastHeard, viaMqtt: true, transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt() }
      : {
          nodeNum: fromNum,
          nodeId: fromNodeId,
          longName: `Node ${fromNodeId}`,
          shortName: fromNodeId.slice(-4),
          hwModel: 0,
          viaMqtt: true,
          transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
          lastHeard,
          createdAt: nowMs,
          updatedAt: nowMs,
        },
    sourceId,
  );

  if (toNum !== null && toNum !== BROADCAST_ADDR) {
    const existingTo = await databaseService.nodes.getNode(toNum, sourceId);
    await databaseService.nodes.upsertNode(
      existingTo
        ? { nodeNum: toNum, nodeId: toNodeId, lastHeard, viaMqtt: true, transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt() }
        : {
            nodeNum: toNum,
            nodeId: toNodeId,
            longName: `Node ${toNodeId}`,
            shortName: toNodeId.slice(-4),
            hwModel: 0,
            viaMqtt: true,
            transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
            lastHeard,
            createdAt: nowMs,
            updatedAt: nowMs,
          },
      sourceId,
    );
  }

  // A gateway also uplinks the REQUEST while it is still in flight: `from` is
  // the node that asked and `route` holds only the hops so far. Stored as a
  // run it reads as "the destination answered over this path", which joins
  // the last hop heard to a destination the packet never reached, in the
  // traceroute row, the hop-count datum and the route segments alike. The TCP
  // path skips requests for the same reason (#3622). The two nodes above are
  // still refreshed: the packet does prove the sender is alive.
  //
  // With requests out, every MQTT row is in reply-packet form, which is what
  // `orientTracerouteRow` assumes for a source with no radio of its own.
  if (!isReply) return;

  const rawRoute: number[] = Array.isArray(routeDiscovery.route) ? routeDiscovery.route : [];
  const rawRouteBack: number[] = Array.isArray(routeDiscovery.routeBack) ? routeDiscovery.routeBack : [];
  const rawSnrTowards: number[] = Array.isArray(routeDiscovery.snrTowards) ? routeDiscovery.snrTowards : [];
  const rawSnrBack: number[] = Array.isArray(routeDiscovery.snrBack) ? routeDiscovery.snrBack : [];

  const route: number[] = [];
  const snrTowards: number[] = [];
  rawRoute.forEach((n, i) => {
    if (!isValidRouteNode(n)) return;
    route.push(n);
    if (rawSnrTowards[i] !== undefined) snrTowards.push(rawSnrTowards[i]);
  });
  const routeBack: number[] = [];
  const snrBack: number[] = [];
  rawRouteBack.forEach((n, i) => {
    if (!isValidRouteNode(n)) return;
    routeBack.push(n);
    if (rawSnrBack[i] !== undefined) snrBack.push(rawSnrBack[i]);
  });
  if (rawSnrTowards.length > rawRoute.length) snrTowards.push(rawSnrTowards[rawRoute.length]);
  if (rawSnrBack.length > rawRouteBack.length) snrBack.push(rawSnrBack[rawRouteBack.length]);

  // Stub rows for intermediate hops we haven't seen NodeInfo for. No
  // lastHeard — we haven't directly heard from them, only learned of them
  // via the relay. Matches the TCP path's anti-zombie behavior (issue #2602).
  const intermediates = new Set<number>();
  for (const n of route) intermediates.add(n);
  for (const n of routeBack) intermediates.add(n);
  intermediates.delete(fromNum);
  if (toNum !== null) intermediates.delete(toNum);
  intermediates.delete(BROADCAST_ADDR);
  for (const hop of intermediates) {
    const hopId = nodeNumToId(hop);
    const existing = await databaseService.nodes.getNode(hop, sourceId);
    if (existing) continue;
    await databaseService.nodes.upsertNode(
      {
        nodeNum: hop,
        nodeId: hopId,
        longName: `Node ${hopId}`,
        shortName: hopId.slice(-4),
        hwModel: 0,
        viaMqtt: true,
        transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
        createdAt: nowMs,
        updatedAt: nowMs,
      },
      sourceId,
    );
  }

  // Position snapshot for every hop in the route (mirrors TCP path in
  // meshtasticManager.ts). The dashboard map and TracerouteWidget rely on
  // this to draw lines that survive a hop node going stale / un-positioned
  // after the traceroute was recorded. Uses the effective (override-aware)
  // position so user-pinned coordinates render correctly.
  // One builder for every writer: src/server/utils/tracerouteSnapshot.ts.
  const pathNodes = new Set<number>([fromNum, ...route, ...routeBack]);
  if (toNum !== null && toNum !== BROADCAST_ADDR) pathNodes.add(toNum);
  const routePositions = await buildRoutePositionsSnapshot(
    pathNodes,
    nodeNum => databaseService.nodes.getNode(nodeNum, sourceId),
  );

  const record: DbTraceroute = {
    fromNodeNum: fromNum,
    toNodeNum: toNum ?? 0,
    fromNodeId,
    toNodeId,
    route: JSON.stringify(route),
    routeBack: JSON.stringify(routeBack),
    snrTowards: JSON.stringify(snrTowards),
    snrBack: JSON.stringify(snrBack),
    routePositions,
    // #5101: every row this path writes arrived over MQTT. Without this the
    // column stays NULL, which reads as RF (classifyNodeTransport's fallback).
    transportMechanism: TransportMechanism.MQTT,
    // Originating packet id enables correlating this trace with the same packet
    // heard on another source (e.g. a direct TCP listener) — issue #3623.
    packetId: typeof packet.id === 'number' ? packet.id >>> 0 : null,
    timestamp: nowMs,
    createdAt: nowMs,
  };
  if (effectiveChannel >= 0) (record as any).channel = effectiveChannel;
  await databaseService.insertTracerouteAsync(record, sourceId);

  // Hop count → telemetry, matches TCP's Smart Hops feed.
  const packetId = typeof packet.id === 'number' ? packet.id >>> 0 : undefined;
  const hops = route.length + 1;
  const hopTel: DbTelemetry = {
    nodeId: fromNodeId,
    nodeNum: fromNum,
    telemetryType: 'messageHops',
    timestamp: nowMs,
    value: hops,
    createdAt: nowMs,
    packetId,
    ...({ unit: 'hops' } as any),
  };
  void databaseService.insertTelemetryAsync(hopTel, sourceId).catch(err => logger.error('MQTT insertTelemetry (hops) failed:', err));

  // Route segments — one row per adjacent pair with known positions.
  if (toNum !== null) {
    const fullForward = [toNum, ...route, fromNum];
    await persistRouteSegments(sourceId, fullForward, nowMs);
    if (routeBack.length > 0) {
      // A gateway can uplink the reply mid-flight; the last relay heard then
      // has no link to the requester (#6813).
      const fullReturn = isUnfinishedReturnLeg(routeBack, snrBack)
        ? [fromNum, ...routeBack]
        : [fromNum, ...routeBack, toNum];
      await persistRouteSegments(sourceId, fullReturn, nowMs);
    }
  }
}

async function persistRouteSegments(sourceId: string, fullRoute: number[], timestamp: number): Promise<void> {
  for (let i = 0; i < fullRoute.length - 1; i++) {
    const a = fullRoute[i];
    const b = fullRoute[i + 1];
    if (a === b) continue;
    if (a === 4294967295 || b === 4294967295) continue; // broadcast placeholder
    const n1 = await databaseService.nodes.getNode(a, sourceId);
    const n2 = await databaseService.nodes.getNode(b, sourceId);
    if (!n1?.latitude || !n1?.longitude || !n2?.latitude || !n2?.longitude) continue;
    const distKm = calculateDistance(n1.latitude, n1.longitude, n2.latitude, n2.longitude);
    const seg: DbRouteSegment = {
      fromNodeNum: a,
      toNodeNum: b,
      fromNodeId: nodeNumToId(a),
      toNodeId: nodeNumToId(b),
      distanceKm: distKm,
      isRecordHolder: false,
      // #5101: every MQTT-ingested segment is MQTT — no per-hop sentinel
      // needed, unlike the TCP writer, since this whole path is MQTT.
      transportMechanism: TransportMechanism.MQTT,
      timestamp,
      createdAt: Date.now(),
      ...({
        fromLatitude: n1.latitude,
        fromLongitude: n1.longitude,
        toLatitude: n2.latitude,
        toLongitude: n2.longitude,
      } as any),
    };
    await databaseService.insertRouteSegmentAsync(seg, sourceId);
    // #5101 (finding 2): MQTT sources previously never set a record holder —
    // only the TCP writer did. Mirror it here so MQTT-only sources get
    // per-transport records too.
    await databaseService.updateRecordHolderSegmentAsync(seg, sourceId);
  }
}

/**
 * NEIGHBORINFO_APP — replace the sender's neighbor list with whatever this
 * packet contains, scoped to this source. Mirrors the TCP path's storage.
 *
 * Differs from TCP intentionally: TCP's handler skips packets flagged
 * `viaMqtt` on the wire (an MQTT-gateway-relayed packet picked up over
 * LoRa). That guard exists to avoid polluting the *local* radio's neighbor
 * graph with foreign-mesh data. Here the source IS an MQTT bridge and the
 * neighbor data is exactly what we want to persist — the sourceId scope
 * keeps it cleanly partitioned from TCP-learned neighbors.
 */
async function ingestNeighborInfo(
  sourceId: string,
  neighborInfo: Record<string, any>,
  fromNum: number,
  fromNodeId: string,
  nowMs: number,
  // Replay guard: undefined for a stale replay so the reporter's lastHeard is
  // preserved rather than refreshed. See utils/replayGuard.ts.
  lastHeardSec: number | undefined,
): Promise<boolean> {
  const neighbors = neighborInfo.neighbors;
  if (!Array.isArray(neighbors)) return false;

  const senderNode = await databaseService.nodes.getNode(fromNum, sourceId);
  if (!senderNode) {
    await databaseService.nodes.upsertNode(
      {
        nodeNum: fromNum,
        nodeId: fromNodeId,
        longName: `Node ${fromNodeId}`,
        shortName: fromNodeId.slice(-4),
        hwModel: 0,
        viaMqtt: true,
        transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
        lastHeard: lastHeardSec,
        createdAt: nowMs,
        updatedAt: nowMs,
      },
      sourceId,
    );
  }
  const senderHopsAway = senderNode?.hopsAway ?? 0;

  const valid: Array<{ nodeNum: number; snr: number | null; lastRxTime: number | null }> = [];
  for (const n of neighbors) {
    const num = Number(n.nodeId ?? n.node_id);
    if (!Number.isFinite(num) || num <= 0) continue;
    valid.push({
      nodeNum: num >>> 0,
      snr: n.snr != null ? Number(n.snr) : null,
      lastRxTime: n.lastRxTime != null ? Number(n.lastRxTime) : (n.last_rx_time != null ? Number(n.last_rx_time) : null),
    });
  }
  if (valid.length === 0) return false;

  // Create stubs for unknown neighbors. No lastHeard — only the reporter
  // has heard them. Matches the TCP path (issue #2602 zombie-row fix).
  const existing = await databaseService.nodes.getNodesByNums(valid.map((v) => v.nodeNum));
  for (const v of valid) {
    if (existing.has(v.nodeNum)) continue;
    const id = nodeNumToId(v.nodeNum);
    await databaseService.nodes.upsertNode(
      {
        nodeNum: v.nodeNum,
        nodeId: id,
        longName: `Node ${id}`,
        shortName: id.slice(-4),
        hwModel: 0,
        hopsAway: senderHopsAway + 1,
        viaMqtt: true,
        transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
        createdAt: nowMs,
        updatedAt: nowMs,
      },
      sourceId,
    );
  }

  await databaseService.neighbors.deleteNeighborInfoForNode(fromNum, sourceId);
  const records: DbNeighborInfo[] = valid.map((v) => ({
    nodeNum: fromNum,
    neighborNodeNum: v.nodeNum,
    snr: v.snr,
    lastRxTime: v.lastRxTime,
    timestamp: nowMs,
    createdAt: nowMs,
  } as DbNeighborInfo));
  await databaseService.neighbors.insertNeighborInfoBatch(records, sourceId);
  return true;
}

/**
 * PAXCOUNTER_APP — three telemetry rows (wifi, ble, uptime) plus a
 * lastHeard refresh. Same shape as TCP's processPaxcounterMessageProtobuf.
 */
async function ingestPaxcounter(
  sourceId: string,
  packet: any,
  paxcount: Record<string, any>,
  fromNum: number,
  fromNodeId: string,
  nowMs: number,
): Promise<boolean> {
  const packetId = typeof packet.id === 'number' ? packet.id >>> 0 : undefined;
  let any = false;
  const tryInsert = async (telemetryType: string, value: unknown, unit: string): Promise<void> => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const tel: DbTelemetry = {
      nodeId: fromNodeId,
      nodeNum: fromNum,
      telemetryType,
      timestamp: nowMs,
      value,
      createdAt: nowMs,
      packetId,
      ...({ unit } as any),
    };
    await databaseService.insertTelemetryAsync(tel, sourceId);
    any = true;
  };
  await tryInsert('paxcounterWifi', paxcount.wifi, 'devices');
  await tryInsert('paxcounterBle', paxcount.ble, 'devices');
  await tryInsert('paxcounterUptime', paxcount.uptime, 's');

  // Replay guard (see utils/replayGuard.ts): undefined for a stale replay.
  const lastHeardSec = resolveLastHeardSec(packet.rxTime, nowMs);
  await databaseService.upsertNodeAsync({
    nodeNum: fromNum,
    nodeId: fromNodeId,
    // Omit longName/shortName/hwModel — lastHeard refresh only. Passing '' / 0
    // would clobber names saved from a NODEINFO_APP packet (the merge treats an
    // empty string / 0 as a provided value and overwrites).
    lastHeard: lastHeardSec,
    viaMqtt: true,
    transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
    createdAt: nowMs,
    updatedAt: nowMs,
  }, sourceId);
  return any;
}

/**
 * STORE_FORWARD_APP — replicates the storage-affecting branches of the
 * TCP processStoreForwardMessage handler:
 *   - ROUTER_HEARTBEAT: mark sender as an S&F server
 *   - ROUTER_TEXT_DIRECT / ROUTER_TEXT_BROADCAST: insert as a text message
 *     with viaStoreForward=true, deduping against the original transmission
 * The STATS / HISTORY / PING branches are log-only on TCP and are skipped
 * here (returned as unsupported).
 */
async function ingestStoreForward(
  sourceId: string,
  packet: any,
  decoded: Record<string, any>,
  fromNum: number,
  fromNodeId: string,
  toNum: number | null,
  toNodeId: string,
  nowMs: number,
  effectiveChannel: number,
): Promise<boolean> {
  const rr = decoded.rr ?? decoded.requestResponse ?? decoded.request_response ?? 0;
  const rrName = getStoreForwardRequestResponseName(rr);

  if (
    rr === StoreForwardRequestResponse.ROUTER_TEXT_DIRECT ||
    rr === StoreForwardRequestResponse.ROUTER_TEXT_BROADCAST
  ) {
    const textBytes = decoded.text;
    if (!textBytes || (textBytes.length ?? 0) === 0) {
      logger.debug(`📦 MQTT S&F ${rrName} from ${fromNodeId} — empty text, skipping`);
      return false;
    }
    const text = new TextDecoder('utf-8').decode(
      textBytes instanceof Uint8Array ? textBytes : new Uint8Array(textBytes),
    );
    const packetId = typeof packet.id === 'number' ? packet.id >>> 0 : 0;
    // Match the TEXT_MESSAGE_APP id format above — see the comment there
    // for why the TCP convention `${sourceId}_${fromNum}_${packetId}` is
    // load-bearing for cross-source dedup in the unified view.
    const id = `${sourceId}_${fromNum}_${packetId || nowMs}`;
    // Dedup: if the original transmission already landed in `messages`
    // via the regular TEXT_MESSAGE_APP path, don't double-insert.
    const existing = await databaseService.messages.getMessage(id);
    if (existing) {
      logger.debug(`📦 MQTT S&F replay duplicates existing message ${id}`);
      return false;
    }
    const msg: DbMessage = {
      id,
      fromNodeNum: fromNum,
      toNodeNum: toNum ?? 0xffffffff,
      fromNodeId,
      toNodeId,
      text,
      channel: effectiveChannel,
      portnum: PortNum.TEXT_MESSAGE_APP,
      timestamp: nowMs,
      // See TEXT_MESSAGE_APP case: drop an implausible rxTime (unset gateway
      // time, or an unsynced-RTC node's boot-uptime value) so it doesn't
      // render as an early-1970 date via the unified view's canonical timestamp.
      rxTime: plausibleRxTime(typeof packet.rxTime === 'number' ? packet.rxTime * 1000 : undefined) ?? undefined,
      rxSnr: typeof packet.rxSnr === 'number' ? packet.rxSnr : undefined,
      rxRssi: typeof packet.rxRssi === 'number' ? packet.rxRssi : undefined,
      // hopStart/hopLimit deliberately omitted (#5366): this packet's hop
      // header describes the S&F replay transmission, not the original
      // message's path, so storing it would report a misleading hop count.
      viaMqtt: true,
      createdAt: nowMs,
      sourcePath: 'mqtt_bridge',
    } as DbMessage;
    (msg as any).sourceId = sourceId;
    (msg as any).viaStoreForward = true;
    // Same per-source insert path as the TEXT_MESSAGE_APP case above —
    // the facade drops sourceId; the repo accepts it. Shares the same
    // post-insert hooks (event bus + push alert), so a Store & Forward replay
    // that IS new to us triggers automations exactly like a live message; a
    // replay of a message we already hold is deduped by the row id and fires
    // nothing (the explicit getMessage check above already covers most of it).
    await insertAndAnnounceMessage(
      msg,
      sourceId,
      text,
      // ROUTER_TEXT_DIRECT replays a DM; ROUTER_TEXT_BROADCAST a channel message.
      rr === StoreForwardRequestResponse.ROUTER_TEXT_DIRECT,
    );
    return true;
  }

  if (rr === StoreForwardRequestResponse.ROUTER_HEARTBEAT) {
    // Replay guard (see utils/replayGuard.ts): undefined for a stale replay.
    const lastHeardSec = resolveLastHeardSec(packet.rxTime, nowMs);
    void databaseService.upsertNodeAsync({
      nodeNum: fromNum,
      nodeId: fromNodeId,
      // Omit longName/shortName/hwModel — lastHeard refresh only. Passing '' / 0
      // would clobber names saved from a NODEINFO_APP packet (the merge treats an
      // empty string / 0 as a provided value and overwrites).
      lastHeard: lastHeardSec,
      viaMqtt: true,
      transportMechanism: TransportMechanism.MQTT, transportLastMqtt: mqttSeenAt(),
      sourceId,
      createdAt: nowMs,
      updatedAt: nowMs,
      // isStoreForwardServer is in the schema but not on DbNode (Migration 056-ish).
      ...({ isStoreForwardServer: true } as any),
    } as Partial<DbNode>).catch(err => logger.error('MQTT upsertNode failed:', err));
    return true;
  }

  // STATS / HISTORY / PING / PONG / BUSY / etc. — log-only on TCP, mirrored here.
  logger.debug(`📦 MQTT S&F ${rrName} (rr=${rr}) from ${fromNodeId}`);
  return false;
}

/**
 * Process-lifetime cache mapping `lower(name)::hash` keys to channel_database
 * row IDs. Avoids hitting the DB on every MQTT packet for the same channel
 * identity. The key includes the packet channel hash so two same-name /
 * different-key channels don't collide; lookups for unknown identities still
 * go through findOrCreateByNameAndHash so admin-curated entries are picked up
 * automatically.
 */
const channelNameToDbIdCache = new Map<string, number>();

/**
 * Resolve a channel_database id for an MQTT-ingested packet, in priority order:
 *   1. If server-side decryption already identified the row, trust that.
 *   2. If `envelope.channelId` (the human-readable channel name from the topic /
 *      ServiceEnvelope) is set, look up by name. Auto-register a passive
 *      (isEnabled=false, no PSK) row if no entry exists — this is the seam
 *      that lets channel_database_permissions become the single source of
 *      truth for MQTT channel access without forcing operators to pre-declare
 *      every observed channel.
 *   3. Otherwise return null and the caller falls back to the slot index.
 *
 * Errors are swallowed because the ingest pipeline must not fail just because
 * we couldn't materialize a permission target — the slot-indexed fallback
 * keeps the row visible to anyone with channel_${slot} grants.
 */
async function resolveChannelDatabaseIdForMqtt(
  envelope: ServiceEnvelopeShape,
  packet: NonNullable<ServiceEnvelopeShape['packet']>,
): Promise<number | null> {
  const decoded = packet.decoded as { channelDatabaseId?: number } | undefined;
  if (typeof decoded?.channelDatabaseId === 'number') return decoded.channelDatabaseId;

  const name = envelope.channelId?.trim();
  if (!name) return null;

  // `packet.channel` on MQTT is the Meshtastic 1-byte channel *hash*
  // (xorHash(name) ^ xorHash(psk)), not a stable 0-7 slot. We use it as a
  // second identity dimension so two same-name/different-key undecryptable
  // channels resolve to distinct channel_database rows. Missing/0 ⇒ null
  // (name-only path).
  const rawHash = typeof packet.channel === 'number' ? Number(packet.channel) : null;
  const hash = rawHash != null && Number.isFinite(rawHash) && rawHash > 0 ? rawHash & 0xff : null;

  // Cache key includes the hash so different-key same-name channels don't
  // collide in the cache.
  const cacheKey = `${name.toLowerCase()}::${hash ?? 'null'}`;
  const cached = channelNameToDbIdCache.get(cacheKey);
  if (typeof cached === 'number') return cached;

  try {
    const id = await databaseService.channelDatabase.findOrCreateByNameAndHashAsync(name, hash);
    if (typeof id === 'number') {
      channelNameToDbIdCache.set(cacheKey, id);
      return id;
    }
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    logger.debug(`MQTT ingest: channel_database resolve failed for name="${name}" hash=${hash}: ${m}`);
  }
  return null;
}

/** Exposed for tests to reset between cases. */
export function _resetMqttIngestCachesForTest(): void {
  channelNameToDbIdCache.clear();
}

/**
 * Base64 of a NodeInfo public key, or `undefined` when the node sent none.
 *
 * Handles both field spellings (protobuf.js keeps `public_key` snake_case in
 * some decode shapes — see the camelCase-digit quirk) and, critically, treats
 * a zero-length buffer as "absent" rather than encoding it to `''` (#5231).
 */
function pickPublicKeyBase64(user: Record<string, unknown>): string | undefined {
  const raw = (user.publicKey ?? user.public_key) as Uint8Array | undefined | null;
  if (raw == null || raw.length === 0) return undefined;
  return Buffer.from(raw).toString('base64');
}

function bytesToHex(buf: Uint8Array | ArrayLike<number>): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
