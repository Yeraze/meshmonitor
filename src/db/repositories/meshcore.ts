/**
 * MeshCore Repository
 *
 * Handles MeshCore node and message database operations.
 * Supports SQLite, PostgreSQL, and MySQL through Drizzle ORM.
 */
import { eq, ne, asc, desc, sql, isNull, isNotNull, and, or, lt, gt, gte, inArray, type SQL } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase, ALL_SOURCES, type SourceScope } from './base.js';
import { DatabaseType } from '../types.js';
import { likeContains } from './likeSearch.js';
import { shouldDiscardPosition } from '../../utils/nullIsland.js';
import { sanitizeMeshCoreName } from '../../utils/meshcoreName.js';
import { applyMeshCoreNodeNameSanitizer } from '../../utils/nodeNameSanitizerRuntime.js';
import { getDiscardInvalidPositions } from '../../utils/positionIngestConfig.js';
import { isFutureDriftedMeshCoreTimeMs } from '../../utils/meshcoreTimestamp.js';
import { resolveFirstHeard } from '../../utils/firstHeard.js';
import { NodeNameHistoryRepository, isMeshCoreRename } from './nodeNameHistory.js';
import { logger } from '../../utils/logger.js';
import { TranslationsRepository } from './translations.js';
import { parseMeshCoreObserverReport, type MeshCoreObserverReport } from '../../utils/meshcoreObserverReport.js';

/**
 * meshcore_nodes columns where an incoming `null` in upsertNode means "clear
 * this column" (e.g. CMD_RESET_PATH) rather than "not observed this update".
 * Every other column preserves its stored value on a null/undefined incoming —
 * see upsertNode's merge guard (#3504).
 */
const CLEARABLE_VIA_NULL = new Set<string>(['outPath', 'pathLen', 'advertSignatureVerified']);

/**
 * The #5842 location-override columns. Only the dedicated override methods
 * write them; `upsertNode` strips them from its input.
 */
const OVERRIDE_KEYS = [
  'positionOverrideEnabled',
  'latitudeOverride',
  'longitudeOverride',
  'altitudeOverride',
  'positionOverrideIsPrivate',
  // #6523: the Timezone Override has its own writer too.
  'timezoneOverride',
] as const;

/**
 * The #6281 security-scanner columns (migration 227). Only
 * `setNodeSecurityFlags` / `clearNodeSecurityFlags` write them; `upsertNode`
 * strips them so a contact sync can never touch them.
 */
const SECURITY_FLAG_KEYS = [
  'isExcessivePackets',
  'packetRatePerHour',
  'advertRatePerHour',
  'packetRateLastChecked',
  'isTimeOffsetIssue',
  'timeOffsetSeconds',
  'timeOffsetSource',
  'timeOffsetCheckedAt',
] as const;

export type MeshCoreNeighborWatchState = 'baseline' | 'pending' | 'confirmed';

/** One neighbour-watch ledger row (#6274). Times are epoch ms. */
export interface MeshCoreNeighborWatchRow {
  neighborPublicKey: string;
  state: MeshCoreNeighborWatchState;
  firstSeenAt: number;
  lastHeardAt: number;
  lastSnr: number | null;
  sightings: number;
}

/** One stored path-hash collision group (#6803). `memberKeys` are lower case and sorted. */
export interface MeshCorePathHashCollisionRow {
  width: number;
  hash: string;
  memberKeys: string[];
}

/** The collision seen-state of one source (#6803). */
export interface MeshCorePathHashCollisionState {
  /** False until the source's first evaluation wrote the baseline marker. */
  baselined: boolean;
  rows: MeshCorePathHashCollisionRow[];
}

/** One scanner write for a node (#6281). Times are epoch ms; the offset is seconds. */
export interface MeshCoreSecurityFlagsUpdate {
  publicKey: string;
  isExcessivePackets?: boolean;
  packetRatePerHour?: number | null;
  advertRatePerHour?: number | null;
  packetRateLastChecked?: number | null;
  isTimeOffsetIssue?: boolean;
  timeOffsetSeconds?: number | null;
  timeOffsetSource?: 'advert' | 'message' | null;
  timeOffsetCheckedAt?: number | null;
}

/** A direct message's sender clock, for the clock-offset scan (#6281). */
export interface MeshCoreDmSenderTime {
  /** Sender key as stored: a full key or a prefix. */
  fromPublicKey: string;
  /** Wire sender timestamp, epoch seconds. */
  senderTimestamp: number;
  /** MeshMonitor receipt time, epoch ms. */
  receivedAtMs: number;
}

/** A MeshCore contact's location override (#5842). */
export interface MeshCorePositionOverride {
  publicKey: string;
  enabled: boolean;
  latitude?: number;
  longitude?: number;
  altitude?: number;
  isPrivate: boolean;
}

function toOverride(row: {
  publicKey: string;
  positionOverrideEnabled?: boolean | number | null;
  latitudeOverride?: number | null;
  longitudeOverride?: number | null;
  altitudeOverride?: number | null;
  positionOverrideIsPrivate?: boolean | number | null;
}): MeshCorePositionOverride {
  return {
    publicKey: row.publicKey,
    enabled: !!row.positionOverrideEnabled,
    latitude: row.latitudeOverride ?? undefined,
    longitude: row.longitudeOverride ?? undefined,
    altitude: row.altitudeOverride ?? undefined,
    isPrivate: !!row.positionOverrideIsPrivate,
  };
}

/**
 * MeshCore node data for database operations
 */
export interface DbMeshCoreNode {
  publicKey: string;
  name?: string | null;
  advType?: number | null;
  txPower?: number | null;
  maxTxPower?: number | null;
  radioFreq?: number | null;
  radioBw?: number | null;
  radioSf?: number | null;
  radioCr?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  altitude?: number | null;
  /**
   * Which ingest path last wrote latitude/longitude — 'contact' (static
   * advert-cached position) or 'telemetry' (Cayenne-LPP GNSS fix). Lets
   * `upsertNode` give an established telemetry fix precedence over the
   * static contact position (migration 111, issue #3908). NULL/undefined
   * means unknown (pre-migration row, or a caller not touching position).
   */
  positionSource?: 'contact' | 'telemetry' | null;
  /**
   * #5578 (migration 194): did the latest ADVERT heard from this node carry a
   * position? `false` is a real observation and is written by `upsertNode`
   * (only null/undefined means "not observed"); the stored coordinates stay.
   * NULL = unknown.
   */
  lastAdvertHadPosition?: boolean | null;
  /**
   * #5909 (migration 215): did the signature on the latest ADVERT this source
   * ingested verify? Written only by meshcore_mqtt ingest, and only checked
   * while `meshcoreCrossSourceHopResolution` is on (otherwise written `false`,
   * so a stale `true` never outlives an unchecked advert). NULL = never
   * checked. Gates which MQTT nodes may name a hop on another source.
   */
  advertSignatureVerified?: boolean | null;
  /**
   * #5842 (migration 206): MeshMonitor-only location override, parallel to
   * the Meshtastic `nodes.positionOverride*` columns. Written only by
   * `setNodePositionOverride` / `clearNodePositionOverride`; `upsertNode`
   * drops these keys so advert ingest can never touch them. Read sides apply
   * them through `src/server/utils/meshcorePositionOverride.ts`.
   */
  /** #6281 (migration 227): scanner-owned security flags. `upsertNode` never writes them. */
  isExcessivePackets?: boolean | null;
  packetRatePerHour?: number | null;
  advertRatePerHour?: number | null;
  /** ms */
  packetRateLastChecked?: number | null;
  isTimeOffsetIssue?: boolean | null;
  /** receipt minus sender time, seconds; positive = the node is behind */
  timeOffsetSeconds?: number | null;
  timeOffsetSource?: string | null;
  /** ms */
  timeOffsetCheckedAt?: number | null;
  /** ms; set once a repeater's neighbour table has had its first evaluation (#6274) */
  neighborWatchBaselinedAt?: number | null;
  positionOverrideEnabled?: boolean | null;
  latitudeOverride?: number | null;
  longitudeOverride?: number | null;
  altitudeOverride?: number | null;
  positionOverrideIsPrivate?: boolean | null;
  /** #6523 (migration 247): IANA Timezone Override; null = automatic. `upsertNode` never writes it. */
  timezoneOverride?: string | null;
  batteryMv?: number | null;
  uptimeSecs?: number | null;
  rssi?: number | null;
  snr?: number | null;
  lastHeard?: number | null;
  /** #5390: earliest reception on this source, epoch MILLISECONDS (like lastHeard). Set once. */
  firstHeard?: number | null;
  hasAdminAccess?: boolean | null;
  lastAdminCheck?: number | null;
  isLocalNode?: boolean | null;
  /**
   * Favorite flag (migration 094). This column is the local favourite that
   * pins the node to the top of the list; for a connected Companion source
   * `MeshCoreManager.setNodeFavorite` also syncs the firmware favourite bit
   * (ContactInfo.flags 0x01) so the contact is protected from eviction (#4838).
   */
  isFavorite?: boolean | null;
  /** Owning source id; required on writes since slice 1 (migration 056). */
  sourceId?: string | null;
  /**
   * Per-node remote-telemetry retrieval config (migration 060). Controls
   * whether the MeshCoreRemoteTelemetryScheduler periodically issues
   * `req_telemetry_sync` against this node and at what cadence.
   */
  telemetryEnabled?: boolean | null;
  telemetryIntervalMinutes?: number | null;
  lastTelemetryRequestAt?: number | null;
  /**
   * Retry-burst / cooldown state (migration 220, #6033). Persisted so a
   * settings save or a process restart never re-arms a cooldown or resets
   * the miss count. `lastTelemetrySuccessAt` = last poll that returned rows;
   * `telemetryMissCount` = consecutive empty/timeout count; `telemetryCooldownUntil`
   * (epoch ms) blocks eligibility until it passes. NULL = none.
   */
  lastTelemetrySuccessAt?: number | null;
  telemetryMissCount?: number | null;
  telemetryCooldownUntil?: number | null;
  /**
   * Per-node neighbours-retrieval config (migration 153, #4618). Controls
   * whether the MeshCoreNeighboursScheduler periodically requests this
   * node's neighbour table and at what cadence — independent of the
   * telemetry-retrieval trio above so the two schedulers never reset each
   * other's timers.
   */
  neighborsEnabled?: boolean | null;
  neighborsIntervalMinutes?: number | null;
  lastNeighborsRequestAt?: number | null;
  /**
   * Per-node time-sync config (migration 156, #4916). Controls whether the
   * MeshCoreTimeSyncScheduler periodically pushes the server's wall clock to
   * this repeater's RTC and at what cadence — independent of both trios above
   * so none of the three schedulers resets another's timer.
   */
  timeSyncEnabled?: boolean | null;
  timeSyncIntervalMinutes?: number | null;
  lastTimeSyncAt?: number | null;
  /**
   * #5553 (migration 191): when the LOCAL repeater's `neighbors` table last
   * listed this node (epoch ms). Only that poll writes it; a node learned from
   * a RAW advert alone stays null, so it is not taken for a zero-hop neighbour.
   */
  repeaterNeighborAt?: number | null;
  /**
   * MeshCore per-contact forwarding route (migration 068). `outPath` is a
   * comma-separated hex chain of hop hashes ("a3,7f,02"); `pathLen` is the
   * hop count. Both null means the firmware's OUT_PATH_UNKNOWN (0xFF)
   * sentinel is set and the next send will flood.
   */
  outPath?: string | null;
  pathLen?: number | null;
  /**
   * Encrypted MeshCore admin password (migration 070). JSON envelope:
   * `{v, kid, iv, ct, tag}`. NULL means "no saved credential". Managed
   * exclusively by `MeshCoreCredentialStore`; callers outside that service
   * should not read or write this directly.
   */
  adminCredential?: string | null;
  /**
   * Our companion's public key when a blank-password (ACL) login to this node
   * was confirmed as admin (migration 270, #6939). NULL = not confirmed.
   */
  aclLoginSelfKey?: string | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * MeshCore message data for database operations
 */
export interface DbMeshCoreMessage {
  id: string;
  fromPublicKey: string;
  /** Display name parsed from channel message body ("Name: text"); null for DMs. */
  fromName?: string | null;
  toPublicKey?: string | null;
  text: string;
  timestamp: number;
  rssi?: number | null;
  snr?: number | null;
  messageType?: string | null;
  delivered?: boolean | null;
  deliveredAt?: number | null;
  /** Owning source id; required on writes since slice 1 (migration 056). */
  sourceId?: string | null;
  /** Hop count + relay-hash route path for received messages (#3742). */
  hopCount?: number | null;
  routePath?: string | null;
  /**
   * Scope/region the message was sent with (#3742 Phase 2). scopeCode is the
   * packet's transport_code_1 (0 = unscoped, null = no scope info); scopeName is
   * the region name resolved against known scopes at receive time.
   */
  scopeCode?: number | null;
  scopeName?: string | null;
  /**
   * Wire sender_timestamp (epoch SECONDS) of this message, any direction.
   * (#5512) A user resend of our own channel send reuses it; (#5759) received
   * rows and own DMs carry it too. Null for rows written before, and room posts.
   */
  senderTimestamp?: number | null;
  /** Allowlisted sender name a raw override send used (#6282, migration 231). */
  senderNameOverride?: string | null;
  /** MC1 reaction hash of this message (#5759, migration 203). Ordinary rows only. */
  mc1Hash?: string | null;
  /** Set = this row is a reaction and `text` is the emoji (#5759). */
  reactionEmoji?: string | null;
  reactionFormat?: string | null;
  reactionTargetHash?: string | null;
  reactionTargetSender?: string | null;
  /** Id of the target row on the same source; null = unmatched. */
  reactionTargetId?: string | null;
  reactionRawText?: string | null;
  /**
   * Decrypt provenance (#5551, migration 191). Set only when this source
   * decrypted the channel message with a key held by another source. Reads
   * gate the row on the viewer's access to that key — see
   * `server/utils/meshcoreKeyAccess.ts`. `keyFingerprint` is hex
   * SHA-256(secret)[0..8]; the secret itself is never copied here.
   */
  keySourceId?: string | null;
  keyChannelIdx?: number | null;
  keyFingerprint?: string | null;
  /** Name of a channel this source no longer holds (#7003); null on other rows. */
  keyChannelName?: string | null;
  /** CoreScope observer count of our own send, as JSON (#7015); `parseMeshCoreObserverReport` reads it. */
  observerReport?: string | null;
  createdAt: number;
}

/**
 * MeshCore OTA packet-log row. One per packet observed via the companion
 * `LogRxData` (0x88) push. See `src/db/schema/meshcorePacketLog.ts`.
 */
/**
 * One MeshCore source plus what a caller may read on it (#5517): channel
 * indices (or every channel) and whether direct messages are included.
 */
export interface MeshCoreMessageScope {
  sourceId: string;
  channels: number[] | 'all';
  includeDms: boolean;
  /** Keyed-message gate (#5551); omitted = no gate. See {@link MeshCoreKeyAccessFilter}. */
  keyAccess?: MeshCoreKeyAccessFilter;
}

/**
 * Which cross-source-decrypted ("keyed") channel messages a reader may see
 * (#5551). `'all'` = every row. A list = rows with NO key provenance plus
 * keyed rows whose `keyFingerprint` is in the list (empty list = unkeyed rows
 * only). Built by `server/utils/meshcoreKeyAccess.ts`.
 */
export type MeshCoreKeyAccessFilter = 'all' | string[];

export interface DbMeshCorePacket {
  id?: number;
  /** Owning source id; required on writes. */
  sourceId: string;
  /** Server capture time (ms). */
  timestamp: number;
  payloadType: number;
  payloadTypeName?: string | null;
  routeType?: number | null;
  routeTypeName?: string | null;
  pathLenRaw?: number | null;
  hopCount?: number | null;
  /** Comma-separated lowercase hex relay-hash chain ("a3,7f,02"), or null. */
  pathHops?: string | null;
  snr?: number | null;
  rssi?: number | null;
  payloadSize?: number | null;
  rawHex?: string | null;
  /**
   * 64-hex key of the observer that heard this copy (#5040 Phase 2). NULL when
   * our own radio heard it, which is every row from a device-backed source.
   * A `meshcore_mqtt` source writes one row per observer that heard the frame.
   */
  observerId?: string | null;
  /** First-byte sender hash, derived at insert (#6262). Null for GRP_*, ACK, etc. */
  srcHash?: string | null;
  /** Full sender key when the packet carries it (ADVERT / ANON_REQ). */
  senderPubKey?: string | null;
  /** Advert name (ADVERT only). */
  advertName?: string | null;
  createdAt: number;
}

/**
 * One deduplicated MeshCore packet — a group of observer receptions (#5040
 * Phase 2).
 *
 * A `meshcore_mqtt` source stores one row per observer that heard a frame, so
 * the raw table is a reception log. This is the collapsed view: one entry per
 * distinct frame, carrying how many observers heard it and the best signal any
 * of them reported.
 *
 * Frames are identified by `rawHex` — the decoder already treats the raw bytes
 * as the sole source of truth, and MeshCore has no packet id on the wire to
 * group by the way Meshtastic does.
 */
export interface MeshCoreGroupedPacket {
  rawHex: string | null;
  timestamp: number;
  payloadType: number;
  payloadTypeName: string | null;
  routeType: number | null;
  routeTypeName: string | null;
  pathLenRaw: number | null;
  hopCount: number | null;
  pathHops: string | null;
  payloadSize: number | null;
  /** Best (highest) SNR any observer reported for this frame. */
  bestSnr: number | null;
  /** Best (highest, i.e. least negative) RSSI any observer reported. */
  bestRssi: number | null;
  /** Distinct observers that heard it. 0 for a locally-heard frame (observerId NULL). */
  observerCount: number;
  /** Total rows in the group — receptions, not distinct observers. */
  receptionCount: number;
  /** MIN(timestamp) over this group's receptions. Not `meshcore_nodes.firstHeard` (#5390). */
  firstHeard: number;
  lastHeard: number;
}

/**
 * MeshCore position-history row (#3852). One per distinct GPS fix observed for
 * a node (from contact adverts or the Cayenne-LPP telemetry poll). Backs the
 * MeshCore map's movement-trail overlay. See
 * `src/db/schema/meshcorePositionHistory.ts`.
 */
export interface DbMeshCorePositionHistory {
  id?: number;
  /** Owning source id; required on writes. */
  sourceId: string;
  /** 64-char hex public key of the node this fix belongs to. */
  publicKey: string;
  latitude: number;
  longitude: number;
  altitude?: number | null;
  /** Fix time (ms epoch). */
  timestamp: number;
  createdAt: number;
}

/**
 * MeshCore "heard repeater" row (#3700). One per (outgoing channel message,
 * repeater relay-hash) inferred by self-echo correlation. See
 * `src/db/schema/meshcoreHeardRepeaters.ts`.
 */
export interface DbMeshCoreHeardRepeater {
  id?: number;
  /** Owning source id; required on writes. */
  sourceId: string;
  /** meshcore_messages.id of the outgoing channel message that was relayed. */
  messageId: string;
  /** Lowercase hex relay-hash of the repeater that re-flooded the packet. */
  repeaterHash: string;
  /** Resolved repeater contact name (best-effort; null when unknown). */
  repeaterName?: string | null;
  /** Best (max) SNR observed for this repeater across echoes. */
  snr?: number | null;
  /**
   * Fewest hops from the sender seen for this repeater across echoes: its
   * index in a copy's relay chain (#6000). Null on rows from before migration
   * 218.
   */
  hops?: number | null;
  /** When the echo was heard (Unix ms). */
  heardAt: number;
  createdAt: number;
}

/** Max of two nullable numbers; null only when both are null. */
function maxNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** Min of two nullable numbers; null only when both are null. */
function minNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/**
 * Filters accepted by the MeshCore packet-log query/count methods.
 */
export interface MeshCorePacketQuery {
  sourceId?: string;
  offset?: number;
  limit?: number;
  payloadType?: number;
  routeType?: number;
  /** Only return packets with `timestamp >= since` (ms). */
  since?: number;
  /**
   * Keyset cursor (paired with `untilId`): return only rows strictly "older"
   * than `(untilTs, untilId)` in the table's `timestamp DESC, id DESC` order —
   * `timestamp < untilTs OR (timestamp = untilTs AND id < untilId)`. Mirrors the
   * Meshtastic packet-log cursor so both logs can share one unified keyset page.
   */
  untilTs?: number;
  untilId?: number;
  /**
   * Free-text search (#6262): advert name, payload type name, raw hex (hex
   * terms of 2+ chars) and sender key prefix. Channel plaintext is NOT searched.
   */
  search?: string;
  /** Sender hash (lowercase hex): `srcHash = h OR senderPubKey LIKE 'h%'`. */
  srcHash?: string;
  /** Sender public key, prefix match. */
  senderPubKey?: string;
  /** Relay hash appearing anywhere in the path chain. */
  pathHash?: string;
}

/** Distribution of the packet log under the same filters as the list (#6262). */
export interface MeshCorePacketDistribution {
  byPayloadType: { payloadType: number; payloadTypeName: string | null; count: number }[];
  byRouteType: { routeType: number | null; routeTypeName: string | null; count: number }[];
  topSenders: { senderPubKey: string; advertName: string | null; count: number }[];
  total: number;
}

/**
 * Repository for MeshCore operations
 */
/**
 * Why a scheduled room sync failed.
 *
 *  - `rejected` — the room server answered and refused the password
 *    (companion push code 0x86, PUSH_CODE_LOGIN_FAIL). Deterministic: the
 *    same password will be refused every time, so retrying only burns airtime.
 *  - `no_reply` — nothing came back before the timeout. Ambiguous: a lossy
 *    LoRa link drops login round-trips routinely, so this backs off rather
 *    than concluding the password is wrong.
 */
export type RoomSyncFailureReason = 'rejected' | 'no_reply';

export interface RoomSyncConfigRow {
  enabled: boolean;
  intervalMinutes: number;
  /** Consecutive failed syncs; reset to 0 by any success. */
  failureCount: number;
  lastError: RoomSyncFailureReason | null;
  /** Last "Clear stored posts & re-sync" (epoch ms), or null (#6579). */
  lastClearAt: number | null;
}

export class MeshCoreRepository extends BaseRepository {
  private translationsRepo: TranslationsRepository | null = null;

  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private getTranslationsRepo(): TranslationsRepository {
    if (!this.translationsRepo) this.translationsRepo = new TranslationsRepository(this.db, this.dbType);
    return this.translationsRepo;
  }

  /**
   * Drop `message_translations` links whose message was just deleted (#6261)
   * and recount the cache's `messageRefCount`. Called at the end of every
   * `meshcore_messages` delete path. Best-effort, like
   * `MessagesRepository.sweepTranslationLinks`: a failure is logged, never
   * thrown; the hourly translation-cache prune sweeps the same orphans, and
   * the stored-translation read path only serves links whose message still
   * exists and is visible.
   */
  private async sweepTranslationLinks(scope: SourceScope | undefined): Promise<void> {
    try {
      await this.getTranslationsRepo().removeOrphanedLinks(scope || ALL_SOURCES);
    } catch (err) {
      logger.warn('Failed to sweep message translation links after MeshCore message delete:', err);
    }
  }

  // ============ Node Operations ============

  /**
   * Normalize node rows for callers, scrubbing the name down to printable
   * text. Rows written before the ingest guard in meshcoreManager (or by a
   * corrupt serial frame it could not catch) may hold binary junk; a null
   * name makes the UI fall back to the public key instead.
   */
  private toNodeRows(result: unknown[]): DbMeshCoreNode[] {
    const rows = this.normalizeBigInts(result) as unknown as DbMeshCoreNode[];
    for (const row of rows) {
      if (row.name != null) row.name = sanitizeMeshCoreName(row.name);
    }
    return rows;
  }

  /**
   * Get all MeshCore nodes
   */
  async getAllNodes(): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .orderBy(desc(meshcoreNodes.lastHeard));
    return this.toNodeRows(result);
  }

  /**
   * Get all MeshCore nodes for a single source. This is the per-source-scoped
   * read the node list / dashboard map should use — the manager merges these
   * durable rows with its live in-memory contacts so the UI reflects every
   * known node even when the in-memory contact map is transiently empty
   * (e.g. right after a reconnect).
   */
  async getNodesBySource(sourceId: string): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(eq(meshcoreNodes.sourceId, sourceId))
      .orderBy(desc(meshcoreNodes.lastHeard));
    return this.toNodeRows(result);
  }

  /** Rows in `meshcore_nodes` for one source. */
  async countNodesBySource(sourceId: string): Promise<number> {
    if (!sourceId) return 0;
    const { meshcoreNodes } = this.tables;
    const r = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(meshcoreNodes)
      .where(eq(meshcoreNodes.sourceId, sourceId));
    return Number(r[0]?.count ?? 0);
  }

  /** Nodes of one source heard at or after `sinceMs` (`lastHeard` is ms). */
  async countActiveNodesBySource(sourceId: string, sinceMs: number): Promise<number> {
    if (!sourceId) return 0;
    const { meshcoreNodes } = this.tables;
    const r = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.sourceId, sourceId), gte(meshcoreNodes.lastHeard, sinceMs)));
    return Number(r[0]?.count ?? 0);
  }

  /**
   * Nodes of one source heard at or after `sinceMs`, most recent first, at
   * most `limit`. Same row shape as `getNodesBySource`.
   */
  async getNodesHeardSince(sourceId: string, sinceMs: number, limit: number): Promise<DbMeshCoreNode[]> {
    if (!sourceId || limit <= 0) return [];
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.sourceId, sourceId), gte(meshcoreNodes.lastHeard, sinceMs)))
      .orderBy(desc(meshcoreNodes.lastHeard), desc(meshcoreNodes.publicKey))
      .limit(limit);
    return this.toNodeRows(result);
  }

  /**
   * Each listed source's own local node public key (lowercased), read from
   * the persisted `isLocalNode` row (#3884), so it works while a source is
   * disconnected. Sources with no local row (an Observer/MQTT source, a
   * companion that never connected) are absent from the map. Cross-source
   * correlation (#5559) uses this to recognise one of our own MeshCore
   * radios as the origin or relay of a packet another source heard.
   */
  async getLocalNodePublicKeysBySource(sourceIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (sourceIds.length === 0) return out;
    const { meshcoreNodes } = this.tables;
    const rows = await this.db
      .select({ sourceId: meshcoreNodes.sourceId, publicKey: meshcoreNodes.publicKey })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.isLocalNode, true), inArray(meshcoreNodes.sourceId, sourceIds)));
    for (const r of rows as Array<{ sourceId: string | null; publicKey: string | null }>) {
      if (!r.sourceId || !r.publicKey) continue;
      if (!out.has(r.sourceId)) out.set(r.sourceId, r.publicKey.toLowerCase());
    }
    return out;
  }

  /**
   * Get a specific node by public key, ignoring source ownership.
   * Prefer `getNodeByPublicKeyAndSource` for write paths — this variant
   * exists for cross-source read paths that legitimately don't care which
   * source owns the row.
   */
  async getNodeByPublicKey(publicKey: string): Promise<DbMeshCoreNode | null> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(eq(meshcoreNodes.publicKey, publicKey))
      .limit(1);
    return result[0] ? this.toNodeRows([result[0]])[0] : null;
  }

  /**
   * Get a node scoped by both publicKey and sourceId. Required for any
   * write path: looking up by publicKey alone would let one source's
   * upsert clobber another source's row when both happen to advertise
   * the same key.
   */
  async getNodeByPublicKeyAndSource(
    publicKey: string,
    sourceId: string,
  ): Promise<DbMeshCoreNode | null> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)))
      .limit(1);
    return result[0] ? this.toNodeRows([result[0]])[0] : null;
  }

  /**
   * Nodes whose public key starts with `prefix` (case-insensitive), from ANY
   * source. Cross-source by design (#5500): a Repeater's `neighbors` CLI
   * reports only an 8-hex key prefix, and the full key (plus name/position)
   * is identity data some other source may already hold. The caller decides
   * what an ambiguous result means; this only returns candidates.
   *
   * `prefix` must be 2–64 hex chars, otherwise nothing matches — so a hex
   * prefix can never smuggle a LIKE wildcard in.
   */
  async findNodesByPublicKeyPrefix(prefix: string, limit: number = 20): Promise<DbMeshCoreNode[]> {
    const needle = prefix.toLowerCase();
    if (!/^[0-9a-f]{2,64}$/.test(needle)) return [];
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(sql`lower(${meshcoreNodes.publicKey}) like ${`${needle}%`}`)
      .limit(Math.max(1, Math.min(limit, 200)));
    return this.toNodeRows(result);
  }

  /**
   * Get the local node
   */
  async getLocalNode(): Promise<DbMeshCoreNode | null> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(eq(meshcoreNodes.isLocalNode, true))
      .limit(1);
    return result[0] ? this.toNodeRows([result[0]])[0] : null;
  }

  /**
   * Upsert a MeshCore node (insert or update). `sourceId` is required so
   * every row in `meshcore_nodes` is stamped with its owning source —
   * non-negotiable since the multi-source MeshCore refactor (slice 1).
   */
  private nameHistoryRepo: NodeNameHistoryRepository | null = null;

  /** Remove rename history alongside nodes (#5862). Best-effort, like the write. */
  private async dropNameHistory(op: (repo: NodeNameHistoryRepository) => Promise<void>): Promise<void> {
    try {
      this.nameHistoryRepo ??= new NodeNameHistoryRepository(this.db, this.dbType);
      await op(this.nameHistoryRepo);
    } catch (error) {
      logger.warn('Failed to remove node name history:', error);
    }
  }

  async upsertNode(
    node: Partial<DbMeshCoreNode> & { publicKey: string },
    sourceId: string,
  ): Promise<{ inserted: boolean }> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.upsertNode requires a sourceId');
    }
    const now = this.now();
    const { meshcoreNodes } = this.tables;
    const existing = await this.getNodeByPublicKeyAndSource(node.publicKey, sourceId);

    // Never persist a bogus coordinate. MeshCore adverts/info syncs sometimes
    // carry out-of-range junk (e.g. lat 1853, lng -1598) or a Null Island
    // default; this is the single write choke point for every ingest path
    // (contact sync, path/info, telemetry), so dropping it here keeps garbage
    // out of the DB regardless of caller. Undefined (not null) means "not
    // observed" so the merge PRESERVES any valid stored fix rather than
    // clobbering it on a transient bad report (#3763 follow-up).
    // The (0,0) discard honors the global `discardInvalidPositions` setting;
    // out-of-range junk (e.g. lat 1853 from advert corruption) is always dropped.
    // Store only printable names. A name with nothing printable left counts as
    // "not observed" so the merge below keeps the stored name.
    if (typeof node.name === 'string') {
      const clean = sanitizeMeshCoreName(node.name);
      if (clean === null) {
        const { name: _name, ...rest } = node;
        node = rest as typeof node;
      } else if (clean !== node.name) {
        node = { ...node, name: clean };
      }
    }

    // #6382: opt-in node-name anti-spam. Every MeshCore name write (companion
    // contacts and adverts, repeater syncs, MeshCore MQTT) lands here. A no-op
    // when the feature is off or for this source's own node.
    node = applyMeshCoreNodeNameSanitizer(node, sourceId, existing?.isLocalNode === true);

    // #5842: the location override has its own writer. An ingest caller that
    // spreads a stored row back in must not rewrite (or clear) it here.
    if (OVERRIDE_KEYS.some((k) => k in node)) {
      const stripped = { ...node } as Record<string, unknown>;
      for (const k of OVERRIDE_KEYS) delete stripped[k];
      node = stripped as typeof node;
    }

    // #6274: the neighbour watch marker has its own writer too.
    if ('neighborWatchBaselinedAt' in node) {
      const stripped = { ...node } as Record<string, unknown>;
      delete stripped.neighborWatchBaselinedAt;
      node = stripped as typeof node;
    }

    // #6281: the scanner flags have their own writers too.
    if (SECURITY_FLAG_KEYS.some((k) => k in node)) {
      const stripped = { ...node } as Record<string, unknown>;
      for (const k of SECURITY_FLAG_KEYS) delete stripped[k];
      node = stripped as typeof node;
    }

    if (shouldDiscardPosition(node.latitude ?? null, node.longitude ?? null, undefined, getDiscardInvalidPositions())) {
      const { latitude: _blat, longitude: _blon, ...rest } = node;
      node = rest as typeof node;
    }

    // A telemetry-derived GNSS fix (Cayenne-LPP poll) always wins over the
    // static contact/advert position once one has been recorded — otherwise
    // the far more frequent advert-driven writes (persistContact fires on
    // every contact event, not just position changes) repeatedly clobber it
    // (#3908). Drop the incoming latitude/longitude/altitude/positionSource
    // so the merge below preserves the stored telemetry fix untouched; only
    // an incoming write explicitly tagged 'telemetry' may replace it.
    let effectiveNode = node;
    if (
      existing?.positionSource === 'telemetry' &&
      node.positionSource !== 'telemetry' &&
      (node.latitude !== undefined || node.longitude !== undefined || node.altitude !== undefined)
    ) {
      const { latitude: _lat, longitude: _lon, altitude: _alt, positionSource: _src, ...rest } = node;
      effectiveNode = rest as typeof node;
    }

    // Record a position-history point whenever this update carries a valid GPS
    // fix that differs from the stored position (or is this node's first fix).
    // This is the single choke point both ingest paths pass through — contact
    // adverts (persistContact) and the Cayenne-LPP telemetry poll — so the
    // movement trail (#3852) captures every distinct fix without each call
    // site having to remember to log it. Stationary re-reports (identical
    // lat/lon) are deduped here so the trail doesn't accumulate noise.
    await this.recordPositionHistoryIfMoved(effectiveNode, existing ?? null, sourceId, now);

    if (existing) {
      // Merge, don't clobber (#3504). Callers (persistContact, the telemetry
      // config route) pass `field: value ?? null` for fields they didn't
      // observe this time. A bare `.set({ ...node })` would write those nulls
      // over a previously-stored name/position/etc. Drop null/undefined incoming
      // fields so drizzle only updates columns the caller actually provided a
      // value for; the stored value is preserved otherwise. (`false`/`0`/`''`
      // are kept — only null/undefined means "not observed".)
      //
      // Exception: outPath/pathLen are explicitly clearable via null — a null
      // there means the route was reset (CMD_RESET_PATH), not "unobserved"
      // (see CLEARABLE_VIA_NULL at module scope).
      const updateSet: Record<string, unknown> = { sourceId, updatedAt: now };
      for (const [k, v] of Object.entries(effectiveNode)) {
        if (v !== null && v !== undefined) {
          updateSet[k] = v;
        } else if (v === null && CLEARABLE_VIA_NULL.has(k)) {
          updateSet[k] = null;
        }
        // else: preserve the existing stored value (don't write the field)
      }

      // `lastHeard` only ever moves FORWARD (#5131 follow-up).
      //
      // Writers disagree about what "last heard" means and they run in no
      // particular order. `persistContact()` passes the firmware's own
      // `contact.lastSeen`, which the device refreshes only on an ADVERT; the
      // telemetry and neighbours paths pass the wall clock at the moment a
      // node actually answered us. Without this guard the next contact sync
      // after a telemetry round-trip rewrites `lastHeard` back to the last
      // advert — hours ago for a node that adverts twice a day — and the
      // inactive-node notifier fires on a node we demonstrably just spoke to.
      // That is exactly the bug #5132 tried to fix: it added the forward
      // stamp, but nothing stopped the next sync from undoing it.
      //
      // A lower incoming value is therefore never news: it is a staler
      // observer's opinion, not evidence the node went away. Drop it and keep
      // what we have. (Null/undefined was already dropped by the merge above.)
      //
      // Except when the stored value is itself implausible (#5339): a drifted
      // sender RTC wrote year 2087 here before ingest checked it, and "only
      // forward" would then freeze that value until 2087. Any real
      // observation replaces it.
      // #5390: `firstHeard` is stamped once and never overwritten. Resolve
      // it before the forward-only guard below drops a stale lastHeard: an
      // older reading is still evidence of an earlier reception.
      delete updateSet.firstHeard;
      const firstHeard = resolveFirstHeard(existing.firstHeard, existing.lastHeard, effectiveNode.lastHeard, 'ms', now);
      if (firstHeard !== undefined) updateSet.firstHeard = firstHeard;

      if (
        typeof updateSet.lastHeard === 'number' &&
        typeof existing.lastHeard === 'number' &&
        updateSet.lastHeard <= existing.lastHeard &&
        !isFutureDriftedMeshCoreTimeMs(Number(existing.lastHeard), now)
      ) {
        delete updateSet.lastHeard;
      }
      await this.db
        .update(meshcoreNodes)
        .set(updateSet)
        .where(and(eq(meshcoreNodes.publicKey, node.publicKey), eq(meshcoreNodes.sourceId, sourceId)));

      // #5862: log a rename for Node Details.
      if (typeof updateSet.name === 'string' && isMeshCoreRename(existing.name, updateSet.name)) {
        try {
          this.nameHistoryRepo ??= new NodeNameHistoryRepository(this.db, this.dbType);
          await this.nameHistoryRepo.record({
            sourceId,
            protocol: 'meshcore',
            nodeKey: node.publicKey,
            oldLongName: existing.name ?? null,
            newLongName: updateSet.name,
            oldShortName: null,
            newShortName: null,
            changedAt: now,
          });
        } catch (error) {
          logger.warn(`Failed to record name history for MeshCore node ${node.publicKey.slice(0, 12)} on ${sourceId}:`, error);
        }
      }
    } else {
      await this.db
        .insert(meshcoreNodes)
        .values({
          ...node,
          // #5390: first reception, epoch ms; null until a plausible lastHeard.
          firstHeard: resolveFirstHeard(null, null, node.lastHeard, 'ms', now) ?? null,
          sourceId,
          createdAt: now,
          updatedAt: now,
        });
      return { inserted: true };
    }
    return { inserted: false };
  }

  /**
   * One page of MeshCore node names across every source, ordered by
   * (sourceId, publicKey), for the node-name anti-spam re-scan (#6382).
   */
  async listNodeNamesPage(
    after: { sourceId: string; publicKey: string } | null,
    limit: number,
  ): Promise<Array<{ publicKey: string; sourceId: string; name: string | null; isLocalNode: boolean }>> {
    const { meshcoreNodes } = this.tables;
    const where = after
      ? or(
          gt(meshcoreNodes.sourceId, after.sourceId),
          and(eq(meshcoreNodes.sourceId, after.sourceId), gt(meshcoreNodes.publicKey, after.publicKey)),
        )
      : undefined;
    const rows = await this.db
      .select({
        publicKey: meshcoreNodes.publicKey,
        sourceId: meshcoreNodes.sourceId,
        name: meshcoreNodes.name,
        isLocalNode: meshcoreNodes.isLocalNode,
      })
      .from(meshcoreNodes)
      .where(where)
      .orderBy(asc(meshcoreNodes.sourceId), asc(meshcoreNodes.publicKey))
      .limit(limit);
    return rows.map((r: { publicKey: string; sourceId: string | null; name: string | null; isLocalNode: unknown }) => ({
      publicKey: r.publicKey,
      sourceId: r.sourceId ?? '',
      name: r.name ?? null,
      isLocalNode: r.isLocalNode === true || r.isLocalNode === 1,
    }));
  }

  /** Overwrite one row's name (#6382 re-scan). Records no rename history. */
  async setNodeName(publicKey: string, sourceId: string, name: string): Promise<void> {
    if (!sourceId) throw new Error('MeshCoreRepository.setNodeName requires a sourceId');
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ name, updatedAt: this.now() })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Earliest `createdAt` (epoch ms) among one source's node rows, or null when it
   * has none. The new-node alert gate uses it to tell a long-running source from
   * a brand-new one (#6306).
   */
  async getEarliestNodeCreatedAt(sourceId: string): Promise<number | null> {
    const { meshcoreNodes } = this.tables;
    const rows = await this.db
      .select({ createdAt: meshcoreNodes.createdAt })
      .from(meshcoreNodes)
      .where(eq(meshcoreNodes.sourceId, sourceId))
      .orderBy(asc(meshcoreNodes.createdAt))
      .limit(1);
    const v = rows[0]?.createdAt;
    return v === null || v === undefined ? null : Number(v);
  }

  /**
   * Record that we received something from a node, over any path.
   *
   * "Heard" means evidence the node is alive and reachable on this source:
   * an advert, a direct message, a telemetry or neighbours response, an
   * observer relaying a packet it overheard. It does NOT mean we merely hold
   * a stale contact record for it, and it is not a place to stamp a local
   * edit — renaming a contact or resetting its route tells us nothing about
   * whether the node is still on the air.
   *
   * `heardAtMs` is milliseconds (MeshCore's `lastHeard` unit; the Meshtastic
   * `nodes.lastHeard` is SECONDS — do not cross the two). Pass the moment the
   * evidence arrived. `upsertNode` drops the write if it would move
   * `lastHeard` backwards, so a late or replayed sample cannot rewind a
   * fresher one and call sites need no ordering discipline of their own.
   *
   * This is what the inactive-node notifier reads, so a new receive path that
   * forgets to call this makes MeshMonitor claim a live node is gone (#5131).
   */
  async markHeard(sourceId: string, publicKey: string, heardAtMs: number): Promise<void> {
    if (!Number.isFinite(heardAtMs) || heardAtMs <= 0) return;
    await this.upsertNode({ publicKey, lastHeard: heardAtMs }, sourceId);
  }

  /**
   * Set the per-node remote-telemetry retrieval config for a
   * (sourceId, publicKey) row. Inserts a stub row if one doesn't yet
   * exist — MeshCoreManager doesn't currently persist every observed
   * contact, so the user may toggle telemetry on a node that has only
   * been seen in-memory. Idempotent on the (publicKey, sourceId) pair.
   *
   * Caller is responsible for validating `intervalMinutes` (>0, sane
   * ceiling). Passing `undefined` for either field leaves the existing
   * value intact (on update) or applies the column default (on insert).
   */
  async setNodeTelemetryConfig(
    sourceId: string,
    publicKey: string,
    cfg: { enabled?: boolean; intervalMinutes?: number },
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setNodeTelemetryConfig requires a sourceId');
    }
    const now = this.now();
    const { meshcoreNodes } = this.tables;
    const existing = await this.getNodeByPublicKeyAndSource(publicKey, sourceId);

    if (existing) {
      const patch: Record<string, unknown> = { updatedAt: now };
      if (cfg.enabled !== undefined) patch.telemetryEnabled = cfg.enabled;
      if (cfg.intervalMinutes !== undefined) patch.telemetryIntervalMinutes = cfg.intervalMinutes;
      await this.db
        .update(meshcoreNodes)
        .set(patch)
        .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
      return;
    }

    const seed: Record<string, unknown> = {
      publicKey,
      sourceId,
      createdAt: now,
      updatedAt: now,
    };
    if (cfg.enabled !== undefined) seed.telemetryEnabled = cfg.enabled;
    if (cfg.intervalMinutes !== undefined) seed.telemetryIntervalMinutes = cfg.intervalMinutes;
    await this.db.insert(meshcoreNodes).values(seed);
  }

  /**
   * Persist the per-node neighbours-retrieval config (migration 153, #4618).
   * Direct mirror of `setNodeTelemetryConfig` — inserts a stub row when the
   * node has only been seen in-memory, idempotent on (publicKey, sourceId).
   * Passing `undefined` for either field leaves the existing value intact
   * (on update) or applies the column default (on insert). Caller validates
   * `intervalMinutes`.
   */
  async setNodeNeighborsConfig(
    sourceId: string,
    publicKey: string,
    cfg: { enabled?: boolean; intervalMinutes?: number },
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setNodeNeighborsConfig requires a sourceId');
    }
    const now = this.now();
    const { meshcoreNodes } = this.tables;
    const existing = await this.getNodeByPublicKeyAndSource(publicKey, sourceId);

    if (existing) {
      const patch: Record<string, unknown> = { updatedAt: now };
      if (cfg.enabled !== undefined) patch.neighborsEnabled = cfg.enabled;
      if (cfg.intervalMinutes !== undefined) patch.neighborsIntervalMinutes = cfg.intervalMinutes;
      await this.db
        .update(meshcoreNodes)
        .set(patch)
        .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
      return;
    }

    const seed: Record<string, unknown> = {
      publicKey,
      sourceId,
      createdAt: now,
      updatedAt: now,
    };
    if (cfg.enabled !== undefined) seed.neighborsEnabled = cfg.enabled;
    if (cfg.intervalMinutes !== undefined) seed.neighborsIntervalMinutes = cfg.intervalMinutes;
    await this.db.insert(meshcoreNodes).values(seed);
  }

  /**
   * Persist the per-node time-sync config (migration 156, #4916). Direct
   * mirror of `setNodeNeighborsConfig` — inserts a stub row when the node has
   * only been seen in-memory, idempotent on (publicKey, sourceId). Passing
   * `undefined` for either field leaves the existing value intact (on update)
   * or applies the column default (on insert). Caller validates
   * `intervalMinutes` against the scheduler's 1h floor.
   */
  async setNodeTimeSyncConfig(
    sourceId: string,
    publicKey: string,
    cfg: { enabled?: boolean; intervalMinutes?: number },
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setNodeTimeSyncConfig requires a sourceId');
    }
    const now = this.now();
    const { meshcoreNodes } = this.tables;
    const existing = await this.getNodeByPublicKeyAndSource(publicKey, sourceId);

    if (existing) {
      const patch: Record<string, unknown> = { updatedAt: now };
      if (cfg.enabled !== undefined) patch.timeSyncEnabled = cfg.enabled;
      if (cfg.intervalMinutes !== undefined) patch.timeSyncIntervalMinutes = cfg.intervalMinutes;
      await this.db
        .update(meshcoreNodes)
        .set(patch)
        .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
      return;
    }

    const seed: Record<string, unknown> = {
      publicKey,
      sourceId,
      createdAt: now,
      updatedAt: now,
    };
    if (cfg.enabled !== undefined) seed.timeSyncEnabled = cfg.enabled;
    if (cfg.intervalMinutes !== undefined) seed.timeSyncIntervalMinutes = cfg.intervalMinutes;
    await this.db.insert(meshcoreNodes).values(seed);
  }

  /**
   * The location override for one (sourceId, publicKey) node (#5842), or
   * null when the node has no row on that source.
   */
  async getNodePositionOverride(
    sourceId: string,
    publicKey: string,
  ): Promise<MeshCorePositionOverride | null> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getNodePositionOverride requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const rows = await this.db
      .select({
        publicKey: meshcoreNodes.publicKey,
        positionOverrideEnabled: meshcoreNodes.positionOverrideEnabled,
        latitudeOverride: meshcoreNodes.latitudeOverride,
        longitudeOverride: meshcoreNodes.longitudeOverride,
        altitudeOverride: meshcoreNodes.altitudeOverride,
        positionOverrideIsPrivate: meshcoreNodes.positionOverrideIsPrivate,
      })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), this.withSourceScope(meshcoreNodes, sourceId)))
      .limit(1);
    return rows[0] ? toOverride(rows[0]) : null;
  }

  /**
   * Every ENABLED location override on one source (#5842), keyed by
   * lowercased public key. Read sides call this once per request and apply
   * the result to the rows they serve.
   */
  async getPositionOverridesBySource(sourceId: string): Promise<Map<string, MeshCorePositionOverride>> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getPositionOverridesBySource requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const rows = await this.db
      .select({
        publicKey: meshcoreNodes.publicKey,
        positionOverrideEnabled: meshcoreNodes.positionOverrideEnabled,
        latitudeOverride: meshcoreNodes.latitudeOverride,
        longitudeOverride: meshcoreNodes.longitudeOverride,
        altitudeOverride: meshcoreNodes.altitudeOverride,
        positionOverrideIsPrivate: meshcoreNodes.positionOverrideIsPrivate,
      })
      .from(meshcoreNodes)
      .where(and(this.withSourceScope(meshcoreNodes, sourceId), eq(meshcoreNodes.positionOverrideEnabled, true)));
    const out = new Map<string, MeshCorePositionOverride>();
    for (const r of this.normalizeBigInts(rows) as typeof rows) {
      const ov = toOverride(r);
      if (ov.enabled && ov.latitude != null && ov.longitude != null) out.set(ov.publicKey.toLowerCase(), ov);
    }
    return out;
  }

  /**
   * Set (or, with `enabled: false`, disable) the location override for a
   * (sourceId, publicKey) node (#5842). MeshMonitor-only: nothing goes to the
   * radio. The advert `latitude`/`longitude` are never touched.
   *
   * Inserts a stub row when the node has only been seen in-memory, like
   * `setNodeFavorite`.
   */
  async setNodePositionOverride(
    sourceId: string,
    publicKey: string,
    override: { enabled: boolean; latitude?: number | null; longitude?: number | null; altitude?: number | null; isPrivate?: boolean | null },
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setNodePositionOverride requires a sourceId');
    }
    const now = this.now();
    const { meshcoreNodes } = this.tables;
    const values = override.enabled
      ? {
          positionOverrideEnabled: true,
          latitudeOverride: override.latitude ?? null,
          longitudeOverride: override.longitude ?? null,
          altitudeOverride: override.altitude ?? null,
          positionOverrideIsPrivate: override.isPrivate === true,
        }
      : {
          positionOverrideEnabled: false,
          latitudeOverride: null,
          longitudeOverride: null,
          altitudeOverride: null,
          positionOverrideIsPrivate: false,
        };
    const existing = await this.getNodeByPublicKeyAndSource(publicKey, sourceId);
    if (existing) {
      await this.db
        .update(meshcoreNodes)
        .set({ ...values, updatedAt: now })
        .where(and(eq(meshcoreNodes.publicKey, publicKey), this.withSourceScope(meshcoreNodes, sourceId)));
      return;
    }
    await this.db.insert(meshcoreNodes).values({
      publicKey,
      sourceId,
      ...values,
      createdAt: now,
      updatedAt: now,
    });
  }

  /**
   * Set or clear (`null`) the per-node Timezone Override (#6523) for one
   * (sourceId, publicKey) node. MeshMonitor-only. Updates an existing row
   * only; returns false when the node has no row on this source.
   */
  async setNodeTimezoneOverride(sourceId: string, publicKey: string, timeZone: string | null): Promise<boolean> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setNodeTimezoneOverride requires a sourceId');
    }
    const existing = await this.getNodeByPublicKeyAndSource(publicKey, sourceId);
    if (!existing) return false;
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ timezoneOverride: timeZone, updatedAt: this.now() })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), this.withSourceScope(meshcoreNodes, sourceId)));
    return true;
  }

  /**
   * Write the scanner's security flags for a batch of nodes of one source
   * (#6281). Updates existing rows only (a flag on a node we do not hold is
   * meaningless), scoped by `sourceId`.
   */
  async setNodeSecurityFlags(sourceId: string, rows: MeshCoreSecurityFlagsUpdate[]): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setNodeSecurityFlags requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    for (const row of rows) {
      const set: Record<string, unknown> = {};
      for (const k of SECURITY_FLAG_KEYS) {
        const v = (row as unknown as Record<string, unknown>)[k];
        if (v !== undefined) set[k] = v;
      }
      if (Object.keys(set).length === 0) continue;
      set.updatedAt = now;
      await this.db
        .update(meshcoreNodes)
        .set(set)
        .where(and(eq(meshcoreNodes.publicKey, row.publicKey), this.withSourceScope(meshcoreNodes, sourceId)));
    }
  }

  /** Nodes of one source with an excessive-packets or clock-offset flag set (#6281). */
  async getSecurityFlaggedNodes(sourceId: string): Promise<DbMeshCoreNode[]> {
    if (!sourceId) return [];
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(
        and(
          eq(meshcoreNodes.sourceId, sourceId),
          or(eq(meshcoreNodes.isExcessivePackets, true), eq(meshcoreNodes.isTimeOffsetIssue, true)),
        ),
      )
      .orderBy(desc(meshcoreNodes.packetRatePerHour), desc(meshcoreNodes.publicKey));
    return this.toNodeRows(result);
  }

  /**
   * Clear the spam and/or clock-offset flags of one node (#6281). `which`
   * defaults to both. Returns true when the node exists on this source.
   */
  async clearNodeSecurityFlags(
    sourceId: string,
    publicKey: string,
    which: 'spam' | 'timeOffset' | 'both' = 'both',
  ): Promise<boolean> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.clearNodeSecurityFlags requires a sourceId');
    }
    const existing = await this.getNodeByPublicKeyAndSource(publicKey, sourceId);
    if (!existing) return false;
    const { meshcoreNodes } = this.tables;
    const set: Record<string, unknown> = { updatedAt: this.now() };
    if (which !== 'timeOffset') {
      set.isExcessivePackets = false;
      set.packetRatePerHour = null;
      set.advertRatePerHour = null;
      set.packetRateLastChecked = null;
    }
    if (which !== 'spam') {
      set.isTimeOffsetIssue = false;
      set.timeOffsetSeconds = null;
      set.timeOffsetSource = null;
      set.timeOffsetCheckedAt = null;
    }
    await this.db
      .update(meshcoreNodes)
      .set(set)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), this.withSourceScope(meshcoreNodes, sourceId)));
    return true;
  }

  /**
   * Sender clocks of direct messages received since `sinceMs`, newest first,
   * at most `limit` (#6281). Excludes room posts (they replay on login),
   * channel traffic, and rows without a wire sender time. The caller keeps the
   * newest row per sender and drops its own key.
   */
  async getLatestDmSenderTimes(sourceId: string, sinceMs: number, limit: number): Promise<MeshCoreDmSenderTime[]> {
    if (!sourceId || limit <= 0) return [];
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select({
        fromPublicKey: meshcoreMessages.fromPublicKey,
        senderTimestamp: meshcoreMessages.senderTimestamp,
        createdAt: meshcoreMessages.createdAt,
      })
      .from(meshcoreMessages)
      .where(
        and(
          eq(meshcoreMessages.sourceId, sourceId),
          this.directMessageClause(),
          or(isNull(meshcoreMessages.messageType), ne(meshcoreMessages.messageType, 'room_post')),
          isNotNull(meshcoreMessages.senderTimestamp),
          isNull(meshcoreMessages.reactionEmoji),
          gte(meshcoreMessages.createdAt, sinceMs),
        ),
      )
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit);
    const out: MeshCoreDmSenderTime[] = [];
    for (const r of this.normalizeBigInts(rows) as unknown as Array<{
      fromPublicKey: string;
      senderTimestamp: number | null;
      createdAt: number;
    }>) {
      if (typeof r.senderTimestamp !== 'number') continue;
      out.push({ fromPublicKey: r.fromPublicKey, senderTimestamp: r.senderTimestamp, receivedAtMs: r.createdAt });
    }
    return out;
  }

  /** Clear the location override for a (sourceId, publicKey) node (#5842). */
  async clearNodePositionOverride(sourceId: string, publicKey: string): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.clearNodePositionOverride requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({
        positionOverrideEnabled: false,
        latitudeOverride: null,
        longitudeOverride: null,
        altitudeOverride: null,
        positionOverrideIsPrivate: false,
        updatedAt: this.now(),
      })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), this.withSourceScope(meshcoreNodes, sourceId)));
  }

  /**
   * Set the local favorite flag for a (sourceId, publicKey) node
   * (migration 094). This repository method only writes local state; syncing
   * the firmware favourite bit to the device (#4838) is handled separately by
   * `MeshCoreManager.setNodeFavorite`.
   *
   * Inserts a stub row if one doesn't yet exist, because the user may
   * favorite a node that has only been seen in-memory (the same situation
   * `setNodeTelemetryConfig` handles). Idempotent on the (publicKey,
   * sourceId) pair.
   */
  async setNodeFavorite(
    sourceId: string,
    publicKey: string,
    isFavorite: boolean,
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setNodeFavorite requires a sourceId');
    }
    const now = this.now();
    const { meshcoreNodes } = this.tables;
    const existing = await this.getNodeByPublicKeyAndSource(publicKey, sourceId);

    if (existing) {
      await this.db
        .update(meshcoreNodes)
        .set({ isFavorite, updatedAt: now })
        .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
      return;
    }

    await this.db.insert(meshcoreNodes).values({
      publicKey,
      sourceId,
      isFavorite,
      createdAt: now,
      updatedAt: now,
    });
  }

  /**
   * Mark a node as having just had a telemetry request sent. Stamps
   * `lastTelemetryRequestAt` to `now` so the scheduler will wait at
   * least `telemetryIntervalMinutes` before picking it again.
   */
  async markTelemetryRequested(
    sourceId: string,
    publicKey: string,
    when: number = this.now(),
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.markTelemetryRequested requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ lastTelemetryRequestAt: when, updatedAt: when })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Record a SUCCESSFUL scheduled telemetry poll (#6033). Stamps
   * `lastTelemetrySuccessAt`, clears the consecutive-miss counter, and
   * lifts any active cooldown — a single good response returns the node to
   * the normal interval. Persisted (not an in-memory field) so a restart or
   * a settings save cannot un-reset it.
   */
  async markTelemetrySuccess(
    sourceId: string,
    publicKey: string,
    when: number = this.now(),
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.markTelemetrySuccess requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({
        lastTelemetrySuccessAt: when,
        telemetryMissCount: 0,
        telemetryCooldownUntil: null,
        updatedAt: when,
      })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Persist the retry-burst / cooldown state after an empty/timeout poll
   * (#6033). The scheduler computes the new `missCount` and, once the attempt
   * cap is hit, the `cooldownUntil` (epoch ms) — this method only writes them.
   * Writing explicit values (rather than a SQL increment) keeps the statement
   * dialect-agnostic and the arithmetic unit-testable in the scheduler.
   */
  async setTelemetryRetryState(
    sourceId: string,
    publicKey: string,
    state: { missCount: number; cooldownUntil: number | null },
    when: number = this.now(),
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setTelemetryRetryState requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({
        telemetryMissCount: state.missCount,
        telemetryCooldownUntil: state.cooldownUntil,
        updatedAt: when,
      })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Mark a node as having just had a neighbours request sent. Stamps
   * `lastNeighborsRequestAt` so the scheduler waits at least
   * `neighborsIntervalMinutes` before picking it again. Separate from
   * `markTelemetryRequested` so a neighbours poll never resets the
   * telemetry cadence (#4618).
   */
  async markNeighborsRequested(
    sourceId: string,
    publicKey: string,
    when: number = this.now(),
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.markNeighborsRequested requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ lastNeighborsRequestAt: when, updatedAt: when })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Mark a node as having just had a time-sync push attempted. Stamps
   * `lastTimeSyncAt` so the scheduler waits at least
   * `timeSyncIntervalMinutes` before picking it again.
   *
   * Stamped in the DATABASE, not on the scheduler instance, and stamped
   * BEFORE the send rather than after it succeeds. Both are deliberate: an
   * in-memory stamp would be wiped by a restart (re-triggering a sync burst
   * across the mesh), and stamping only on success would let a repeater that
   * is offline or rejecting the push be retried every single tick.
   *
   * Separate from `markNeighborsRequested` / `markTelemetryRequested` so a
   * time-sync never resets either of those cadences (#4916).
   */
  async markTimeSyncRequested(
    sourceId: string,
    publicKey: string,
    when: number = this.now(),
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.markTimeSyncRequested requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ lastTimeSyncAt: when, updatedAt: when })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Write (or clear) the encrypted admin-credential blob for a node.
   * Pass `envelope = null` to clear. UPDATE-only — does not insert a stub
   * row, because saving a credential for a node we've never seen is
   * nonsensical (the user must have logged in first, which means the
   * contact was already in our table).
   */
  async setAdminCredential(
    sourceId: string,
    publicKey: string,
    envelope: string | null,
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setAdminCredential requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    await this.db
      .update(meshcoreNodes)
      .set({ adminCredential: envelope, updatedAt: now })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Read the raw encrypted admin-credential blob for a node. Returns null
   * when there is no row OR when the column is null. The caller (the
   * credential store) decrypts and validates.
   */
  async getAdminCredential(sourceId: string, publicKey: string): Promise<string | null> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getAdminCredential requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({ adminCredential: meshcoreNodes.adminCredential })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)))
      .limit(1);
    return (result[0]?.adminCredential as string | null) ?? null;
  }

  /**
   * Remember (or, with null, forget) that a blank-password login to this node
   * gave `selfPublicKey` admin through the node's ACL (#6939). No secret.
   * UPDATE-only, like `setAdminCredential`.
   */
  async setAclLoginSelfKey(sourceId: string, publicKey: string, selfPublicKey: string | null): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setAclLoginSelfKey requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ aclLoginSelfKey: selfPublicKey?.toLowerCase() ?? null, updatedAt: this.now() })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /** The companion key confirmed by `setAclLoginSelfKey`, or null. */
  async getAclLoginSelfKey(sourceId: string, publicKey: string): Promise<string | null> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getAclLoginSelfKey requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({ aclLoginSelfKey: meshcoreNodes.aclLoginSelfKey })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)))
      .limit(1);
    return (result[0]?.aclLoginSelfKey as string | null) ?? null;
  }

  // ---- Room credential (same envelope format as adminCredential) ----

  async setRoomCredential(
    sourceId: string,
    publicKey: string,
    envelope: string | null,
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setRoomCredential requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    await this.db
      .update(meshcoreNodes)
      .set({ roomCredential: envelope, updatedAt: now })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  async getRoomCredential(sourceId: string, publicKey: string): Promise<string | null> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getRoomCredential requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({ roomCredential: meshcoreNodes.roomCredential })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)))
      .limit(1);
    return (result[0]?.roomCredential as string | null) ?? null;
  }

  async listRoomCredentials(): Promise<
    Array<{ sourceId: string; publicKey: string; name: string | null; roomCredential: string }>
  > {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({
        sourceId: meshcoreNodes.sourceId,
        publicKey: meshcoreNodes.publicKey,
        name: meshcoreNodes.name,
        roomCredential: meshcoreNodes.roomCredential,
      })
      .from(meshcoreNodes);
    const rows = this.normalizeBigInts(result) as unknown as Array<{
      sourceId: string;
      publicKey: string;
      name: string | null;
      roomCredential: string | null;
    }>;
    return rows
      .filter((r) => r.roomCredential != null)
      .map((r) => ({
        sourceId: r.sourceId,
        publicKey: r.publicKey,
        name: r.name,
        roomCredential: r.roomCredential as string,
      }));
  }

  // ---- Room sync config ----

  async getRoomSyncConfig(
    sourceId: string,
    publicKey: string,
  ): Promise<RoomSyncConfigRow | null> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({
        roomSyncEnabled: meshcoreNodes.roomSyncEnabled,
        roomSyncIntervalMinutes: meshcoreNodes.roomSyncIntervalMinutes,
        roomSyncFailureCount: meshcoreNodes.roomSyncFailureCount,
        roomSyncLastError: meshcoreNodes.roomSyncLastError,
        lastRoomClearAt: meshcoreNodes.lastRoomClearAt,
      })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
    const rows = this.normalizeBigInts(result) as unknown as Array<{
      roomSyncEnabled: boolean | number | null;
      roomSyncIntervalMinutes: number | null;
      roomSyncFailureCount: number | null;
      roomSyncLastError: string | null;
      lastRoomClearAt: number | null;
    }>;
    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      enabled: row.roomSyncEnabled === true || row.roomSyncEnabled === 1,
      intervalMinutes: row.roomSyncIntervalMinutes ?? 60,
      failureCount: row.roomSyncFailureCount ?? 0,
      lastError: (row.roomSyncLastError as RoomSyncFailureReason | null) ?? null,
      lastClearAt: row.lastRoomClearAt ?? null,
    };
  }

  /**
   * Last "Clear stored posts & re-sync" on this room from this source (#6579),
   * epoch ms, or null. Read from the database on every check so the cooldown
   * survives a restart and cannot be re-armed by a settings save.
   */
  async getRoomClearAt(sourceId: string, publicKey: string): Promise<number | null> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getRoomClearAt requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({ lastRoomClearAt: meshcoreNodes.lastRoomClearAt })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)))
      .limit(1);
    const rows = this.normalizeBigInts(result) as unknown as Array<{ lastRoomClearAt: number | null }>;
    return rows[0]?.lastRoomClearAt ?? null;
  }

  /** Stamp a "Clear stored posts & re-sync" on this room (#6579). Update-only. */
  async recordRoomClear(sourceId: string, publicKey: string, at: number = this.now()): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.recordRoomClear requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ lastRoomClearAt: at, updatedAt: this.now() })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Record one failed scheduled room sync.
   *
   * Also advances `lastRoomSyncAt`, which is the whole point: the scheduler
   * used to stamp that column only on success, so a room with a stale saved
   * password stayed permanently overdue and was retried on every 60s tick
   * instead of once per configured interval. Treating a failed attempt as an
   * attempt is what turns ~180 login floods an hour back into the cadence the
   * user actually asked for.
   *
   * `disable` switches auto-sync off for the row — passed once the caller has
   * decided the credential is never going to work.
   */
  async recordRoomSyncFailure(
    sourceId: string,
    publicKey: string,
    reason: RoomSyncFailureReason,
    options: { disable?: boolean } = {},
  ): Promise<number> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.recordRoomSyncFailure requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();

    const existing = await this.db
      .select({ roomSyncFailureCount: meshcoreNodes.roomSyncFailureCount })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)))
      .limit(1);
    const rows = this.normalizeBigInts(existing) as unknown as Array<{
      roomSyncFailureCount: number | null;
    }>;
    const nextCount = (rows[0]?.roomSyncFailureCount ?? 0) + 1;

    await this.db
      .update(meshcoreNodes)
      .set({
        roomSyncFailureCount: nextCount,
        roomSyncLastError: reason,
        lastRoomSyncAt: now,
        ...(options.disable ? { roomSyncEnabled: false } : {}),
        updatedAt: now,
      })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));

    return nextCount;
  }

  /**
   * Clear the failure counter — on a successful sync, and whenever the user
   * saves a new password or forgets the old one, so a fresh attempt is never
   * judged by the previous credential's record.
   */
  async clearRoomSyncFailure(
    sourceId: string,
    publicKey: string,
    options: { reenable?: boolean } = {},
  ): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.clearRoomSyncFailure requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    await this.db
      .update(meshcoreNodes)
      .set({
        roomSyncFailureCount: 0,
        roomSyncLastError: null,
        // A login after the scheduler gave up switches auto-sync back on (#6673).
        ...(options.reenable ? { roomSyncEnabled: true } : {}),
        updatedAt: now,
      })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  async setRoomSyncConfig(
    sourceId: string,
    publicKey: string,
    config: { roomSyncEnabled?: boolean; roomSyncIntervalMinutes?: number },
  ): Promise<void> {
    // Update-only, so a missing sourceId would quietly match nothing and the
    // caller would believe it had saved the config. Fail loudly instead, like
    // the other room methods here.
    if (!sourceId) {
      throw new Error('MeshCoreRepository.setRoomSyncConfig requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    await this.db
      .update(meshcoreNodes)
      .set({ ...config, updatedAt: now })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  async updateLastRoomSyncAt(sourceId: string, publicKey: string): Promise<void> {
    // Update-only, like setRoomSyncConfig: without this a missing sourceId
    // matches nothing and the caller believes the sync was recorded.
    if (!sourceId) {
      throw new Error('MeshCoreRepository.updateLastRoomSyncAt requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    await this.db
      .update(meshcoreNodes)
      .set({ lastRoomSyncAt: now, updatedAt: now })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Stamp a SUCCESSFUL login to a room server from this source (#6408). A
   * non-NULL value means "joined": the room's ACL holds this source's
   * companion key, so a later blank-password login gets back in. Stores no
   * secret. Unlike `lastRoomSyncAt`, failed attempts never write it.
   */
  async recordRoomLoginOk(sourceId: string, publicKey: string): Promise<void> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.recordRoomLoginOk requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    await this.db
      .update(meshcoreNodes)
      .set({ lastRoomLoginOkAt: now, updatedAt: now })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  async updateLastRoomPostAt(sourceId: string, publicKey: string, timestamp: number): Promise<void> {
    const { meshcoreNodes } = this.tables;
    const now = this.now();
    await this.db
      .update(meshcoreNodes)
      .set({ lastRoomPostAt: timestamp, updatedAt: now })
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /**
   * Return every row that has a saved admin credential, across all
   * sources. Used by the startup banner to detect SESSION_SECRET rotation
   * — the credential store inspects each envelope's `kid` and reports
   * mismatches up to the UI.
   */
  async listAdminCredentials(): Promise<
    Array<{ sourceId: string; publicKey: string; name: string | null; adminCredential: string }>
  > {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({
        sourceId: meshcoreNodes.sourceId,
        publicKey: meshcoreNodes.publicKey,
        name: meshcoreNodes.name,
        adminCredential: meshcoreNodes.adminCredential,
      })
      .from(meshcoreNodes);
    const rows = this.normalizeBigInts(result) as unknown as Array<{
      sourceId: string;
      publicKey: string;
      name: string | null;
      adminCredential: string | null;
    }>;
    return rows
      .filter((r) => r.adminCredential != null)
      .map((r) => ({
        sourceId: r.sourceId,
        publicKey: r.publicKey,
        name: r.name,
        adminCredential: r.adminCredential as string,
      }));
  }

  /**
   * Return every node in a source that currently has telemetry retrieval
   * enabled. The scheduler decides per-node eligibility (interval vs
   * `lastTelemetryRequestAt`) in memory so it can stay engine-portable
   * without needing per-backend time math in the query.
   */
  async getTelemetryEnabledNodes(sourceId: string): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.sourceId, sourceId), eq(meshcoreNodes.telemetryEnabled, true)));
    return this.toNodeRows(result);
  }

  /**
   * Return every node in a source that currently has neighbours retrieval
   * enabled. Like `getTelemetryEnabledNodes`, per-node eligibility (interval
   * vs `lastNeighborsRequestAt`) is decided in memory by the scheduler so
   * the query stays engine-portable (#4618).
   */
  async getNeighborsEnabledNodes(sourceId: string): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.sourceId, sourceId), eq(meshcoreNodes.neighborsEnabled, true)));
    return this.toNodeRows(result);
  }

  /**
   * Return every node in a source that currently has time-sync enabled. Like
   * `getNeighborsEnabledNodes`, per-node eligibility (interval vs
   * `lastTimeSyncAt`) is decided in memory by the scheduler so the query
   * stays engine-portable (#4916).
   *
   * Note this does NOT filter on `adminCredential` — a node can be enabled
   * before its password is saved. The scheduler checks for a usable
   * credential at send time via `ensureSavedLogin`, which is the only place
   * that can tell a rotated or unreadable credential from a missing one.
   */
  async getTimeSyncEnabledNodes(sourceId: string): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.sourceId, sourceId), eq(meshcoreNodes.timeSyncEnabled, true)));
    return this.toNodeRows(result);
  }

  /**
   * Return every node in a source whose last-reported battery voltage is below
   * `thresholdMv`. MeshCore devices report battery as a voltage (millivolts)
   * rather than a 0-100 percentage, so this is the MeshCore analogue of the
   * Meshtastic `getLowBatteryMonitoredNodes` percentage query. Nodes with a
   * null or non-positive batteryMv (no telemetry yet / externally powered) are
   * excluded so they never trigger a spurious alert.
   *
   * See https://github.com/Yeraze/meshmonitor/issues/3331
   */
  async getLowVoltageNodes(sourceId: string, thresholdMv: number): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(
        eq(meshcoreNodes.sourceId, sourceId),
        gte(meshcoreNodes.batteryMv, 1),
        lt(meshcoreNodes.batteryMv, thresholdMv),
      ));
    return this.toNodeRows(result);
  }

  /**
   * Return every node in a source whose `lastHeard` is older than `cutoffMs`.
   * This is the MeshCore analogue of the Meshtastic
   * `nodes.getInactiveMonitoredNodes` query used by the inactive-node
   * notification service. NOTE: MeshCore `lastHeard` is stored in
   * **milliseconds** (it is set from `Date.now()` via contact.lastSeen),
   * unlike the Meshtastic `nodes.lastHeard` which is in seconds — so callers
   * must pass a millisecond cutoff. Nodes that have never been heard
   * (lastHeard null) are excluded so they can't trigger a spurious alert.
   *
   * See https://github.com/Yeraze/meshmonitor/issues/3331
   */
  /**
   * Was a MeshCore node whose public key starts with `publicKeyPrefix` heard
   * at or after `sinceMs` on ANY of `sourceIds`? The inactive-node alert asks
   * this across the sources a user can read before it calls a node inactive
   * (#5729). The public key is the node's identity on every source.
   */
  async heardOnAnySourceByKeyPrefix(publicKeyPrefix: string, sourceIds: string[], sinceMs: number): Promise<boolean> {
    if (sourceIds.length === 0 || !publicKeyPrefix) return false;
    try {
      const { meshcoreNodes } = this.tables;
      const rows = await this.db
        .select({ publicKey: meshcoreNodes.publicKey })
        .from(meshcoreNodes)
        .where(and(
          inArray(meshcoreNodes.sourceId, sourceIds),
          isNotNull(meshcoreNodes.lastHeard),
          gte(meshcoreNodes.lastHeard, sinceMs),
          likeContains([sql`${meshcoreNodes.publicKey}`], publicKeyPrefix, this.isPostgres(), 'prefix'),
        ))
        .limit(1);
      return rows.length > 0;
    } catch {
      // Fail toward "heard": a failed read must not raise a false alert.
      return true;
    }
  }

  async getInactiveMeshcoreNodes(sourceId: string, cutoffMs: number): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(
        eq(meshcoreNodes.sourceId, sourceId),
        isNotNull(meshcoreNodes.lastHeard),
        lt(meshcoreNodes.lastHeard, cutoffMs),
      ));
    return this.toNodeRows(result);
  }

  /**
   * P7a (#6254): contacts not heard since `cutoffMs` (epoch ms), for the
   * Security tab's dead-contact list. Unlike {@link getInactiveMeshcoreNodes}
   * (which the inactive-node notifier relies on) this can include never-heard
   * rows (`lastHeard` null) and takes the cutoff in ms. Local-key, ignored and
   * favourite exclusions are the caller's job (they need live manager state).
   * Ordered by lastHeard ascending (where NULLs fall is backend-dependent).
   */
  async getDeadNodes(
    sourceId: string,
    cutoffMs: number,
    opts: { includeNeverHeard?: boolean } = {},
  ): Promise<DbMeshCoreNode[]> {
    if (!sourceId) return [];
    const { meshcoreNodes } = this.tables;
    const stale = lt(meshcoreNodes.lastHeard, cutoffMs);
    const cond = opts.includeNeverHeard ? or(isNull(meshcoreNodes.lastHeard), stale)! : and(isNotNull(meshcoreNodes.lastHeard), stale)!;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.sourceId, sourceId), cond))
      .orderBy(meshcoreNodes.lastHeard, meshcoreNodes.publicKey);
    return this.toNodeRows(result);
  }

  async getRoomSyncEnabledNodes(sourceId: string): Promise<DbMeshCoreNode[]> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreNodes)
      .where(and(
        eq(meshcoreNodes.sourceId, sourceId),
        eq(meshcoreNodes.roomSyncEnabled, true),
      ));
    return this.toNodeRows(result);
  }

  /**
   * Delete a node row scoped by (sourceId, publicKey). Required since the
   * composite-PK migration: the same publicKey can exist under multiple
   * sources, so a publicKey-only delete would wipe rows from every source.
   */
  async deleteNode(publicKey: string, sourceId: string): Promise<boolean> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.deleteNode requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    // Report whether a row was actually removed. Returning `true`
    // unconditionally (the old behavior) made a no-op delete — e.g. a
    // publicKey that doesn't match any stored row — look successful, so the
    // UI reported "removed" while the orphan stayed (#3878).
    const result = await this.db
      .delete(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, publicKey), eq(meshcoreNodes.sourceId, sourceId)));
    // #5862: the node's rename history on this source goes with it.
    await this.dropNameHistory(h => h.deleteForNode('meshcore', publicKey, sourceId));
    // #6274: the node's own neighbour ledger goes with it.
    await this.deleteNeighborWatchForReporter(sourceId, publicKey);
    return this.getAffectedRows(result) > 0;
  }

  /**
   * WHERE clause for "not a favourite" node on a source (#6041). A favourite
   * is the device-starred contact (`isFavorite = true`, synced to the radio's
   * flags & 0x01 by `MeshCoreManager.setNodeFavorite`). Everything else — a row
   * explicitly non-favourite, or one that predates the column and reads NULL —
   * is a non-favourite, so the purge keeps only the explicit `true` rows.
   */
  private nonFavoriteForSource(sourceId: string): SQL {
    const { meshcoreNodes } = this.tables;
    return and(
      eq(meshcoreNodes.sourceId, sourceId),
      or(eq(meshcoreNodes.isFavorite, false), isNull(meshcoreNodes.isFavorite)),
    ) as SQL;
  }

  /**
   * Count the non-favourite nodes for a source (#6041). Feeds the purge
   * confirm dialog's "will delete N" preview before the user commits.
   */
  async countNonFavoriteNodes(sourceId: string): Promise<number> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.countNonFavoriteNodes requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const result = await this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(meshcoreNodes)
      .where(this.nonFavoriteForSource(sourceId));
    return Number(result[0]?.count ?? 0);
  }

  /**
   * Delete every non-favourite node for a source, keeping the device-starred
   * favourites (#6041). Scoped by `sourceId`, so another source's rows are
   * untouched. Mirrors `deleteNode`'s cascade: each removed node's rename
   * history goes with it (#5862), while a favourite's history is kept because
   * only non-favourite keys are dropped. Returns the count of node rows removed.
   */
  async deleteNonFavoriteNodes(sourceId: string): Promise<number> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.deleteNonFavoriteNodes requires a sourceId');
    }
    const { meshcoreNodes } = this.tables;
    const where = this.nonFavoriteForSource(sourceId);
    // Capture the keys first so each one's rename history can go with it, the
    // same cascade the single-node deleteNode runs.
    const rows = await this.db
      .select({ publicKey: meshcoreNodes.publicKey })
      .from(meshcoreNodes)
      .where(where);
    if (rows.length === 0) return 0;
    await this.db.delete(meshcoreNodes).where(where);
    for (const row of rows) {
      await this.dropNameHistory(h => h.deleteForNode('meshcore', row.publicKey as string, sourceId));
    }
    // #6274: a purge re-baselines. Every neighbour heard again is "new", so the
    // ledger goes and the surviving favourites lose their baselined marker.
    await this.deleteNeighborWatchForSource(sourceId);
    // #6803: the purge would otherwise read as every collision clearing at once.
    // Drop the seen-state (and its baseline marker) so the next run re-baselines.
    await this.deletePathHashCollisionsForSource(sourceId);
    await this.db
      .update(meshcoreNodes)
      .set({ neighborWatchBaselinedAt: null })
      .where(eq(meshcoreNodes.sourceId, sourceId));
    return rows.length;
  }

  /**
   * Get node count
   */
  async getNodeCount(): Promise<number> {
    const { meshcoreNodes } = this.tables;
    const result = await this.db.select({ count: sql<number>`COUNT(*)` }).from(meshcoreNodes);
    return Number(result[0]?.count ?? 0);
  }

  /**
   * Delete all nodes
   */
  async deleteAllNodes(): Promise<number> {
    const count = await this.getNodeCount();
    const { meshcoreNodes } = this.tables;
    await this.db.delete(meshcoreNodes);
    await this.dropNameHistory(h => h.deleteAllForProtocol('meshcore'));
    // #6274: no node left, so no neighbour ledger either (all sources).
    await this.db.delete(this.tables.meshcoreNeighborWatch);
    // #6803: nor collision seen-state; the next evaluation re-baselines silently.
    await this.db.delete(this.tables.meshcorePathHashCollisions);
    return count;
  }

  // ============ Message Operations ============

  /**
   * Get recent messages, optionally scoped to a source. Newest first by
   * server arrival time (`createdAt`), the clock DMs and channel messages
   * order by (#5973): a sender whose clock runs fast must not crowd newer
   * messages out of the window.
   */
  async getRecentMessages(
    limit: number = 50,
    sourceId?: string,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const whereClause: SQL | undefined = this.withKeyAccess(
      sourceId ? eq(meshcoreMessages.sourceId, sourceId) : undefined,
      keyAccess,
    );
    const result = await this.db
      .select()
      .from(meshcoreMessages)
      .where(whereClause)
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit);
    return this.normalizeBigInts(result) as unknown as DbMeshCoreMessage[];
  }

  /**
   * One page of a source's channel traffic, every channel at once and no
   * direct messages or room posts, newest first by server arrival time
   * (#5361, the unified "All Channels" view). `before` is a `createdAt`
   * cursor, so a caller can page back past the newest `limit` rows.
   */
  async getRecentChannelMessages(
    limit: number,
    sourceId: string,
    before?: number,
  ): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const conditions: SQL[] = [
      eq(meshcoreMessages.sourceId, sourceId),
      sql`NOT (${this.directMessageClause()})`,
    ];
    if (before !== undefined) conditions.push(lt(meshcoreMessages.createdAt, before));
    const result = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(...conditions))
      .orderBy(desc(meshcoreMessages.createdAt))
      .limit(limit);
    return this.normalizeBigInts(result) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Keyed channels present on a source (#5551): one entry per (channel key,
   * fingerprint) among rows that carry decrypt provenance, with the latest
   * provenance seen. Feeds the synthesized channel list of a source that has
   * no channel slots of its own (a repeater decrypting with sibling keys).
   */
  async getKeyedChannelSummaries(sourceId: string): Promise<Array<{
    channelKey: string;
    keyFingerprint: string;
    keySourceId: string | null;
    keyChannelIdx: number | null;
    /** Set when the channel was removed from a slot on this source (#7004). */
    keyChannelName: string | null;
  }>> {
    if (!sourceId) return [];
    const { meshcoreMessages } = this.tables;
    const channelKey = sql<string>`CASE WHEN ${meshcoreMessages.toPublicKey} LIKE 'channel-%' THEN ${meshcoreMessages.toPublicKey} ELSE ${meshcoreMessages.fromPublicKey} END`;
    const rows = await this.db
      .select({
        // A message we sent holds the channel key on the recipient side.
        channelKey: channelKey,
        keyFingerprint: meshcoreMessages.keyFingerprint,
        keySourceId: sql<string | null>`MAX(${meshcoreMessages.keySourceId})`,
        keyChannelIdx: sql<number | null>`MAX(${meshcoreMessages.keyChannelIdx})`,
        keyChannelName: sql<string | null>`MAX(${meshcoreMessages.keyChannelName})`,
      })
      .from(meshcoreMessages)
      .where(and(eq(meshcoreMessages.sourceId, sourceId), isNotNull(meshcoreMessages.keyFingerprint)))
      .groupBy(channelKey, meshcoreMessages.keyFingerprint);
    return rows.map((r: { channelKey: string; keyFingerprint: string | null; keySourceId: string | null; keyChannelIdx: number | null; keyChannelName: string | null }) => ({
      channelKey: r.channelKey,
      keyFingerprint: r.keyFingerprint as string,
      keySourceId: r.keySourceId ?? null,
      keyChannelIdx: r.keyChannelIdx == null ? null : Number(r.keyChannelIdx),
      keyChannelName: r.keyChannelName ?? null,
    }));
  }

  /**
   * Get messages for a specific conversation (to/from a public key)
   */
  async getMessagesForConversation(publicKey: string, limit: number = 50): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreMessages)
      .where(
        sql`${meshcoreMessages.fromPublicKey} = ${publicKey} OR ${meshcoreMessages.toPublicKey} = ${publicKey}`
      )
      .orderBy(desc(meshcoreMessages.timestamp))
      .limit(limit);
    return this.normalizeBigInts(result) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Get messages for a specific MeshCore channel index, scoped to a source.
   *
   * Channel traffic is index-keyed on the wire, so the manager synthesises
   * `fromPublicKey = 'channel-${idx}'` on receive and `toPublicKey =
   * 'channel-${idx}'` on local send. For channel 0 only, pre-phase-2 outbound
   * rows were stored with a null recipient and a real-pubkey sender, so we also
   * include any broadcast row (no recipient) whose sender isn't a synthesised
   * `channel-N` key — mirroring the client-side filter in MeshCoreChannelsView.
   *
   * Unlike {@link getRecentMessages} (a single global tail slice shared by every
   * channel and DM), this returns each channel's own backlog independently, so a
   * busy channel can't evict another channel's history from the visible window.
   *
   * `offset` paginates further into the channel's history (newest-first, so
   * offset 0 is the most recent page) for infinite-scroll load-older support.
   *
   * Ordered by server arrival time (`createdAt`), not the sender's clock, so
   * page boundaries match the receipt-time order the client draws (#5973).
   */
  async getChannelMessages(
    channelIdx: number,
    limit: number = 100,
    sourceId?: string,
    offset: number = 0,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreMessages)
      .where(this.withKeyAccess(this.channelWhereClause(channelIdx, sourceId), keyAccess))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit)
      .offset(offset);
    return this.normalizeBigInts(result) as unknown as DbMeshCoreMessage[];
  }

  /**
   * One channel's messages that arrived at or after `sinceMs` (server arrival
   * time), oldest first, for an AI channel summary (#6566). Keeps the newest
   * `limit` rows when there are more. Reaction rows are left out.
   */
  async getChannelMessagesSince(
    channelIdx: number,
    sourceId: string,
    sinceMs: number,
    limit: number,
  ): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(
        this.channelWhereClause(channelIdx, sourceId),
        gte(meshcoreMessages.createdAt, sinceMs),
        isNull(meshcoreMessages.reactionEmoji),
      ))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit);
    return (this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[]).reverse();
  }

  /**
   * One page of a single DM conversation's history (#6186), scoped to a source.
   *
   * Unlike {@link getRecentMessages} (one global tail slice shared by every
   * channel and DM), this returns the peer's own backlog, so a busy channel
   * can't evict a DM thread from the visible window — the bug this fixes.
   *
   * Rows match the peer on either endpoint, prefix-aware (inbound DMs store a
   * sender *prefix*; outbound rows and contacts use the full key). Newest-first
   * by server arrival time (`createdAt`, #5973) — the same clock the DM view
   * draws by — with `offset` paging further back for load-older support.
   */
  async getConversationMessages(
    publicKey: string,
    limit: number = 100,
    sourceId?: string,
    offset: number = 0,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreMessages)
      .where(this.withKeyAccess(this.conversationWhereClause(publicKey, sourceId), keyAccess))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit)
      .offset(offset);
    return this.normalizeBigInts(result) as unknown as DbMeshCoreMessage[];
  }

  /**
   * One page of a single room server's posts (#6186), scoped to a source.
   *
   * Room posts are ordered by SENDER time (`timestamp`), NOT receipt time: a
   * room replays its whole backlog at login, so receipt time collapses to the
   * login moment and would mis-sort (#5973 / #6148). `offset` pages further
   * back for load-older support.
   */
  async getRoomMessages(
    roomPublicKey: string,
    limit: number = 100,
    sourceId?: string,
    offset: number = 0,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreMessages)
      .where(this.withKeyAccess(this.roomWhereClause(roomPublicKey, sourceId), keyAccess))
      .orderBy(desc(meshcoreMessages.timestamp), desc(meshcoreMessages.id))
      .limit(limit)
      .offset(offset);
    return this.normalizeBigInts(result) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Distinct DM conversation endpoints for a source (#6186), each with the
   * latest message time (`MAX(createdAt)`), so the DM thread list can be built
   * from the DB rather than the shared 100-message window. Reactions are
   * excluded (they target an existing message and never start a thread); room
   * posts and channel pseudo-keys are excluded via {@link directMessageClause}.
   * The caller resolves which endpoint is the peer (it alone knows the local
   * node's key).
   */
  async getDmConversationEndpoints(
    sourceId: string,
  ): Promise<Array<{ fromPublicKey: string; toPublicKey: string; lastMessageAt: number }>> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getDmConversationEndpoints requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select({
        fromPublicKey: meshcoreMessages.fromPublicKey,
        toPublicKey: meshcoreMessages.toPublicKey,
        lastMessageAt: sql<number>`MAX(${meshcoreMessages.createdAt})`,
      })
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        this.directMessageClause(),
        this.notRoomPostClause(),
        isNull(meshcoreMessages.reactionEmoji),
      ))
      .groupBy(meshcoreMessages.fromPublicKey, meshcoreMessages.toPublicKey);
    return rows.map((r: { fromPublicKey: string; toPublicKey: string | null; lastMessageAt: number | null }) => ({
      fromPublicKey: r.fromPublicKey,
      toPublicKey: r.toPublicKey as string,
      lastMessageAt: Number(r.lastMessageAt ?? 0),
    }));
  }

  /**
   * Per-room post count and latest post time (SENDER time, #5973) for a source
   * (#6186), grouped by the stored recipient key. The caller maps each stored
   * key to its room prefix-aware (rooms can be keyed by prefix or full key),
   * just like {@link roomWhereClause}. Lets the room list show accurate counts
   * and ordering without the shared 100-message window. `latestReceivedAt` is
   * MeshMonitor receipt time (`createdAt`, ms), the room unread clock (#6261).
   */
  async getRoomStats(
    sourceId: string,
  ): Promise<Array<{ roomPublicKey: string; count: number; latest: number; latestReceivedAt: number }>> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getRoomStats requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select({
        roomPublicKey: meshcoreMessages.toPublicKey,
        count: sql<number>`COUNT(*)`,
        latest: sql<number>`MAX(${meshcoreMessages.timestamp})`,
        latestReceivedAt: sql<number>`MAX(${meshcoreMessages.createdAt})`,
      })
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        eq(meshcoreMessages.messageType, 'room_post'),
        isNotNull(meshcoreMessages.toPublicKey),
        isNull(meshcoreMessages.reactionEmoji),
      ))
      .groupBy(meshcoreMessages.toPublicKey);
    return rows.map((r: { roomPublicKey: string | null; count: number | null; latest: number | null; latestReceivedAt: number | null }) => ({
      roomPublicKey: r.roomPublicKey as string,
      count: Number(r.count ?? 0),
      latest: Number(r.latest ?? 0),
      latestReceivedAt: Number(r.latestReceivedAt ?? 0),
    }));
  }

  /**
   * Total message count per channel index for a source, e.g. for the channel
   * list's "N messages" badge. Returns a map keyed by channel index; indices
   * with no messages are omitted. Uses the same channel-scoping rules as
   * {@link getChannelMessages}.
   */
  async getChannelMessageCounts(
    channelIndices: number[],
    sourceId?: string,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<Record<number, number>> {
    const { meshcoreMessages } = this.tables;
    const entries = await Promise.all(
      channelIndices.map(async (idx) => {
        const result = await this.db
          .select({ count: sql<number>`COUNT(*)` })
          .from(meshcoreMessages)
          .where(and(
            this.withKeyAccess(this.channelWhereClause(idx, sourceId), keyAccess),
            isNull(meshcoreMessages.reactionEmoji),
          ));
        return [idx, Number(result[0]?.count ?? 0)] as const;
      }),
    );
    const counts: Record<number, number> = {};
    for (const [idx, count] of entries) counts[idx] = count;
    return counts;
  }

  /**
   * Latest (max) message timestamp per channel index for a source, used by the
   * channel list to flag channels that have messages newer than the operator's
   * last-read marker (#3703 unread indicator). Returns a map keyed by channel
   * index; indices with no messages are omitted. Uses the same channel-scoping
   * rules as {@link getChannelMessages}.
   */
  async getChannelLatestTimestamps(
    channelIndices: number[],
    sourceId?: string,
    keyAccess?: MeshCoreKeyAccessFilter,
  ): Promise<Record<number, number>> {
    const { meshcoreMessages } = this.tables;
    const entries = await Promise.all(
      channelIndices.map(async (idx) => {
        const result = await this.db
          // Receipt time (#5973): the clock the channel view marks read with.
          .select({ latest: sql<number>`MAX(${meshcoreMessages.createdAt})` })
          .from(meshcoreMessages)
          .where(and(
            this.withKeyAccess(this.channelWhereClause(idx, sourceId), keyAccess),
            isNull(meshcoreMessages.reactionEmoji),
          ));
        const latest = result[0]?.latest;
        return [idx, latest == null ? null : Number(latest)] as const;
      }),
    );
    const latestTimestamps: Record<number, number> = {};
    for (const [idx, latest] of entries) {
      if (latest != null) latestTimestamps[idx] = latest;
    }
    return latestTimestamps;
  }

  /**
   * Build the WHERE clause that matches a single MeshCore channel index,
   * optionally scoped to a source. Shared by the per-channel message and count
   * queries so they stay in lockstep (incl. the channel-0 legacy null-recipient
   * rule that mirrors the client-side filter in MeshCoreChannelsView).
   */
  /**
   * AND a keyed-message gate (#5551) onto `base`. `undefined`/`'all'` leave it
   * unchanged. Otherwise a row passes when it carries no key provenance, or its
   * fingerprint is one the reader holds.
   */
  private withKeyAccess(base: SQL | undefined, keyAccess?: MeshCoreKeyAccessFilter): SQL | undefined {
    if (keyAccess === undefined || keyAccess === 'all') return base;
    const { meshcoreMessages } = this.tables;
    const gate = keyAccess.length === 0
      ? isNull(meshcoreMessages.keyFingerprint)
      : (or(isNull(meshcoreMessages.keyFingerprint), inArray(meshcoreMessages.keyFingerprint, keyAccess)) as SQL);
    return base ? (and(base, gate) as SQL) : gate;
  }

  private channelWhereClause(channelIdx: number, sourceId?: string): SQL | undefined {
    const { meshcoreMessages } = this.tables;
    const key = `channel-${channelIdx}`;
    const channelMatch =
      channelIdx === 0
        ? or(
            eq(meshcoreMessages.fromPublicKey, key),
            eq(meshcoreMessages.toPublicKey, key),
            and(
              isNull(meshcoreMessages.toPublicKey),
              sql`${meshcoreMessages.fromPublicKey} NOT LIKE 'channel-%'`,
            ),
          )
        : or(
            eq(meshcoreMessages.fromPublicKey, key),
            eq(meshcoreMessages.toPublicKey, key),
          );
    return sourceId
      ? and(eq(meshcoreMessages.sourceId, sourceId), channelMatch)
      : channelMatch;
  }

  /**
   * True for a direct message row: a real recipient key, and neither end a
   * synthesised `channel-N` key. Everything else is channel traffic, including
   * the legacy channel-0 rows with a null recipient (see channelWhereClause).
   */
  private directMessageClause(): SQL {
    const { meshcoreMessages } = this.tables;
    return and(
      isNotNull(meshcoreMessages.toPublicKey),
      sql`${meshcoreMessages.toPublicKey} NOT LIKE 'channel-%'`,
      sql`${meshcoreMessages.fromPublicKey} NOT LIKE 'channel-%'`,
    ) as SQL;
  }

  /**
   * True when a stored column holds the same MeshCore peer as `peerKey` —
   * prefix-aware in both directions, since inbound DMs store a sender *prefix*
   * (typically 12 hex chars) while outbound rows and contacts use the full
   * 64-hex key. Mirrors `MeshCoreManager.keysMatch` and the frontend.
   *
   * Direction 1 uses LIKE with a JS-built literal pattern; direction 2 uses
   * SUBSTR/LENGTH. Deliberately NOT string concatenation (`||` is logical-OR in
   * MySQL, so `LIKE col || '%'` would be wrong there), and deliberately no
   * integer bind parameter inside SUBSTR (its length arg is the column
   * expression `length(col)`, avoiding a param-type mismatch on PostgreSQL).
   * LIKE/SUBSTR/LENGTH behave identically across SQLite, PostgreSQL and MySQL
   * for these lowercase ASCII-hex keys (no `%`/`_` metacharacters appear).
   */
  private prefixAwareKeyMatch(col: SQL, peerKey: string): SQL {
    return or(
      // col starts with peerKey (equal, or the stored key is longer).
      sql`${col} LIKE ${peerKey + '%'}`,
      // peerKey starts with col (the stored key is a shorter prefix).
      sql`${col} = substr(${peerKey}, 1, length(${col}))`,
    ) as SQL;
  }

  /** `messageType` that is anything but a room post (incl. legacy null rows). */
  private notRoomPostClause(): SQL {
    const { meshcoreMessages } = this.tables;
    return or(
      isNull(meshcoreMessages.messageType),
      ne(meshcoreMessages.messageType, 'room_post'),
    ) as SQL;
  }

  /**
   * WHERE clause for one DM conversation with `publicKey` (#6186): a real DM
   * (see {@link directMessageClause}, excludes channel pseudo-keys and null
   * recipients), never a room post, where the peer appears on either endpoint,
   * prefix-aware. Optionally source-scoped.
   */
  private conversationWhereClause(publicKey: string, sourceId?: string): SQL | undefined {
    const { meshcoreMessages } = this.tables;
    const from = sql`${meshcoreMessages.fromPublicKey}`;
    const to = sql`${meshcoreMessages.toPublicKey}`;
    const peer = or(
      this.prefixAwareKeyMatch(from, publicKey),
      this.prefixAwareKeyMatch(to, publicKey),
    ) as SQL;
    const base = and(this.directMessageClause(), this.notRoomPostClause(), peer) as SQL;
    return sourceId
      ? (and(eq(meshcoreMessages.sourceId, sourceId), base) as SQL)
      : base;
  }

  /**
   * WHERE clause for one room's posts (#6186): `messageType = 'room_post'` with
   * a present recipient whose key prefix-matches `roomPublicKey` on either
   * direction. Mirrors the frontend `buildRoomFilter`. Optionally source-scoped.
   */
  private roomWhereClause(roomPublicKey: string, sourceId?: string): SQL | undefined {
    const { meshcoreMessages } = this.tables;
    const to = sql`${meshcoreMessages.toPublicKey}`;
    const match = and(
      eq(meshcoreMessages.messageType, 'room_post'),
      isNotNull(meshcoreMessages.toPublicKey),
      this.prefixAwareKeyMatch(to, roomPublicKey),
    ) as SQL;
    return sourceId
      ? (and(eq(meshcoreMessages.sourceId, sourceId), match) as SQL)
      : match;
  }

  /**
   * WHERE fragment for one source's readable MeshCore traffic, or `null` when
   * the scope can match nothing. Callers MUST treat `null` as zero rows.
   */
  private meshcoreScopeCondition(scope: MeshCoreMessageScope): SQL | null {
    const { meshcoreMessages } = this.tables;
    if (!scope.sourceId) return null;
    const bySource = this.withKeyAccess(eq(meshcoreMessages.sourceId, scope.sourceId), scope.keyAccess) as SQL;
    if (scope.channels === 'all') {
      return scope.includeDms
        ? bySource
        : (and(bySource, sql`NOT (${this.directMessageClause()})`) as SQL);
    }
    const parts: SQL[] = [];
    for (const idx of scope.channels) {
      const clause = this.channelWhereClause(idx);
      if (clause) parts.push(clause);
    }
    if (scope.includeDms) parts.push(this.directMessageClause());
    if (parts.length === 0) return null;
    return and(bySource, parts.length === 1 ? parts[0] : or(...parts)) as SQL;
  }

  /**
   * OR of every scope's readable-traffic fragment (scope + key-access gate),
   * or `null` when no scope can match anything (callers return zero rows).
   * Shared by `searchMessages` and `listMessages` so both apply the identical
   * visibility rules.
   */
  meshcoreScopesCondition(scopes: MeshCoreMessageScope[]): SQL | null {
    const parts = scopes
      .map((sc) => this.meshcoreScopeCondition(sc))
      .filter((c): c is SQL => c !== null);
    if (parts.length === 0) return null;
    return parts.length === 1 ? parts[0] : (or(...parts) as SQL);
  }

  /**
   * One message by id, only when it falls inside the caller's `scopes` (the
   * same scope + key-access gate as `listMessages`). Null when it does not
   * exist, belongs to another source, or the viewer may not read it: the three
   * cases are indistinguishable by design.
   */
  async getReadableMessageById(id: string, scopes: MeshCoreMessageScope[]): Promise<DbMeshCoreMessage | null> {
    const { meshcoreMessages } = this.tables;
    const scopeWhere = this.meshcoreScopesCondition(scopes);
    if (!scopeWhere) return null;
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(scopeWhere, eq(meshcoreMessages.id, id), isNull(meshcoreMessages.reactionEmoji)))
      .limit(1);
    if (rows.length === 0) return null;
    return this.normalizeBigInts(rows)[0] as unknown as DbMeshCoreMessage;
  }

  /**
   * Search stored MeshCore messages (#5517). Replaces the old in-memory scan of
   * connected managers' rings, which missed disconnected sources and anything
   * older than the last 1000 messages. Same paging contract as the Meshtastic
   * `searchMessages`: dates are epoch ms; an empty `scopes` returns nothing.
   */
  async searchMessages(options: {
    query: string;
    caseSensitive?: boolean;
    scopes: MeshCoreMessageScope[];
    fromPublicKey?: string;
    startDate?: number;
    endDate?: number;
    limit?: number;
    offset?: number;
  }): Promise<{ messages: DbMeshCoreMessage[]; total: number }> {
    const { meshcoreMessages } = this.tables;
    const scopeWhere = this.meshcoreScopesCondition(options.scopes);
    if (!scopeWhere) return { messages: [], total: 0 };

    const conditions: SQL[] = [
      scopeWhere,
      this.textContains(meshcoreMessages.text, options.query, options.caseSensitive ?? false),
      isNull(meshcoreMessages.reactionEmoji),
    ];
    if (options.fromPublicKey) conditions.push(eq(meshcoreMessages.fromPublicKey, options.fromPublicKey));
    if (options.startDate !== undefined) conditions.push(gte(meshcoreMessages.timestamp, options.startDate));
    if (options.endDate !== undefined) conditions.push(sql`${meshcoreMessages.timestamp} <= ${options.endDate}`);
    const where = and(...conditions);

    const countResult = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(meshcoreMessages)
      .where(where);
    const total = Number(countResult[0]?.count ?? 0);
    const limit = options.limit ?? 50;
    if (limit <= 0) return { messages: [], total };

    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(where)
      .orderBy(desc(meshcoreMessages.timestamp), desc(meshcoreMessages.id))
      .limit(limit)
      .offset(options.offset ?? 0);
    return { messages: this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[], total };
  }

  /**
   * Newest-first page of stored MeshCore messages inside the caller's
   * `scopes` (same scope + key-access gate as `searchMessages`), for the v1
   * API and metrics. `since` (ms) and the order both use server arrival time
   * (`createdAt`, #5973). Reactions are not messages and are excluded.
   * `channelIdx` narrows to one channel; `fromPublicKey` / `toPublicKey` match
   * exactly. An empty or unmatchable `scopes` returns nothing.
   */
  async listMessages(options: {
    scopes: MeshCoreMessageScope[];
    since?: number;
    limit?: number;
    offset?: number;
    channelIdx?: number;
    fromPublicKey?: string;
    toPublicKey?: string;
    /** Only direct messages and room posts (no channel traffic): the v1 `channel=-1` view. */
    directOnly?: boolean;
  }): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const scopeWhere = this.meshcoreScopesCondition(options.scopes);
    if (!scopeWhere) return [];
    const limit = options.limit ?? 50;
    if (limit <= 0) return [];
    const conditions: SQL[] = [scopeWhere, isNull(meshcoreMessages.reactionEmoji)];
    if (options.since !== undefined) conditions.push(gte(meshcoreMessages.createdAt, options.since));
    if (options.channelIdx !== undefined) {
      const c = this.channelWhereClause(options.channelIdx);
      if (!c) return [];
      conditions.push(c);
    }
    if (options.directOnly) conditions.push(this.directMessageClause());
    if (options.fromPublicKey) conditions.push(eq(meshcoreMessages.fromPublicKey, options.fromPublicKey));
    if (options.toPublicKey) conditions.push(eq(meshcoreMessages.toPublicKey, options.toPublicKey));
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(...conditions))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit)
      .offset(options.offset ?? 0);
    return this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Count of one source's messages received at or after `sinceMs` (server
   * arrival time). Reactions excluded. Unscoped by viewer access: callers
   * gate on `messages:read` for the source.
   */
  async countMessagesSince(sourceId: string, sinceMs: number): Promise<number> {
    if (!sourceId) return 0;
    const { meshcoreMessages } = this.tables;
    const r = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        gte(meshcoreMessages.createdAt, sinceMs),
        isNull(meshcoreMessages.reactionEmoji),
      ));
    return Number(r[0]?.count ?? 0);
  }

  /**
   * Virtual Node replay backlog (#6868): one source's messages stored after
   * the keyset cursor `(afterCreatedAt, afterId)`, ordered by server arrival
   * time then id. When more than `limit` rows qualify, the NEWEST `limit` are
   * kept; the result is returned oldest-first, the order the app pulls them.
   * Room posts and CLI replies are left out (a room server re-sends its own
   * posts on login; CLI replies belong to the console that asked).
   */
  async getMessagesForVnReplay(
    sourceId: string,
    afterCreatedAt: number,
    afterId: string,
    limit: number,
  ): Promise<DbMeshCoreMessage[]> {
    if (!sourceId || limit <= 0) return [];
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        // A keyed row has no slot on the radio, and the frame's one-byte slot
        // would name some other channel (#7003).
        isNull(meshcoreMessages.keyFingerprint),
        or(
          gt(meshcoreMessages.createdAt, afterCreatedAt),
          and(eq(meshcoreMessages.createdAt, afterCreatedAt), gt(meshcoreMessages.id, afterId)),
        ),
        or(
          isNull(meshcoreMessages.messageType),
          sql`${meshcoreMessages.messageType} NOT IN ('room_post', 'cli_reply')`,
        ),
      ))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit);
    return (this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[]).reverse();
  }

  /**
   * One page of a filtered MeshCore message export for ONE source (#5517).
   * Oldest-first by timestamp then id, keyset-paged by `after`. Filters match
   * the Meshtastic `getMessagesForExport`; `sender` matches the sender's
   * public key (prefix) or, for channel messages, its display name.
   */
  async getMessagesForExport(options: {
    sourceId: string;
    channels: number[] | 'all';
    includeDms: boolean;
    keyAccess?: MeshCoreKeyAccessFilter;
    includeTerms?: string[];
    excludeTerms?: string[];
    startMs?: number;
    endMs?: number;
    sender?: string;
    /** Reaction rows are left out unless this is true (#5759). */
    includeReactions?: boolean;
    after?: { time: number; id: string };
    limit?: number;
  }): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    if (!options.sourceId) throw new Error('getMessagesForExport requires a sourceId');
    const scoped = this.meshcoreScopeCondition({
      sourceId: options.sourceId,
      channels: options.channels,
      includeDms: options.includeDms,
      keyAccess: options.keyAccess,
    });
    if (!scoped) return [];
    const limit = Math.max(1, Math.min(options.limit ?? 1000, 5000));

    const conditions: SQL[] = [scoped, ne(meshcoreMessages.text, '')];
    if (options.includeReactions !== true) conditions.push(isNull(meshcoreMessages.reactionEmoji));
    const include = (options.includeTerms ?? []).map((t) => t.trim()).filter(Boolean);
    if (include.length > 0) {
      const matches = include.map((t) => this.textContains(meshcoreMessages.text, t));
      conditions.push(matches.length === 1 ? matches[0] : (or(...matches) as SQL));
    }
    for (const term of (options.excludeTerms ?? []).map((t) => t.trim()).filter(Boolean)) {
      conditions.push(sql`NOT (${this.textContains(meshcoreMessages.text, term)})`);
    }
    const sender = options.sender?.trim();
    if (sender) {
      const keyPrefix = `${sender.toLowerCase().replace(/[~%_]/g, (c: string) => `~${c}`)}%`;
      conditions.push(or(
        sql`LOWER(${meshcoreMessages.fromPublicKey}) LIKE ${keyPrefix} ESCAPE '~'`,
        sql`LOWER(${meshcoreMessages.fromName}) = ${sender.toLowerCase()}`,
      ) as SQL);
    }
    if (options.startMs !== undefined) conditions.push(gte(meshcoreMessages.timestamp, options.startMs));
    if (options.endMs !== undefined) conditions.push(sql`${meshcoreMessages.timestamp} <= ${options.endMs}`);
    if (options.after) {
      const { time, id } = options.after;
      conditions.push(sql`(${meshcoreMessages.timestamp} > ${time} OR (${meshcoreMessages.timestamp} = ${time} AND ${meshcoreMessages.id} > ${id}))`);
    }

    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(...conditions))
      .orderBy(meshcoreMessages.timestamp, meshcoreMessages.id)
      .limit(limit);
    return this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Get broadcast messages (no toPublicKey)
   */
  async getBroadcastMessages(limit: number = 50): Promise<DbMeshCoreMessage[]> {
    const { meshcoreMessages } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreMessages)
      .where(isNull(meshcoreMessages.toPublicKey))
      .orderBy(desc(meshcoreMessages.timestamp))
      .limit(limit);
    return this.normalizeBigInts(result) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Insert a message, ignoring a duplicate id.
   *
   * `sourceId` is required so every row in `meshcore_messages` is stamped with
   * its owning source.
   *
   * Returns TRUE only when a row was actually written. That return value is
   * load-bearing (#5040 Phase 4): callers gate their `dataEventEmitter` emit on
   * it, so a message the same source receives twice fires notifications and
   * automations exactly once. Mirrors `MessagesRepository.insertMessage`, which
   * has used this shape since the Meshtastic MQTT path had the same problem.
   *
   * The device path passes a random id and so always inserts, unchanged. The
   * MQTT ingest path passes a CONTENT-derived id, so the same frame relayed by
   * many observers collapses to one row here rather than N.
   */
  async insertMessage(message: DbMeshCoreMessage, sourceId: string): Promise<boolean> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.insertMessage requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const result = await this.insertIgnore(meshcoreMessages, { ...message, sourceId });
    return this.getAffectedRows(result) > 0;
  }

  /**
   * Mark a message as delivered
   */
  async markMessageDelivered(messageId: string): Promise<void> {
    const now = this.now();
    const { meshcoreMessages } = this.tables;
    await this.db
      .update(meshcoreMessages)
      .set({ delivered: true, deliveredAt: now })
      .where(eq(meshcoreMessages.id, messageId));
  }

  /**
   * Store the CoreScope observer count of one of this source's messages (#7015).
   * A lower count than the stored one is ignored: the analyzer may have dropped
   * old observations since. Returns whether the row now holds `report`.
   */
  async saveObserverReport(sourceId: string, messageId: string, report: MeshCoreObserverReport): Promise<boolean> {
    if (!sourceId) throw new Error('MeshCoreRepository.saveObserverReport requires a sourceId');
    const { meshcoreMessages } = this.tables;
    const mine = and(eq(meshcoreMessages.sourceId, sourceId), eq(meshcoreMessages.id, messageId));
    const rows = await this.db.select({ stored: meshcoreMessages.observerReport }).from(meshcoreMessages).where(mine).limit(1);
    if (rows.length === 0) return false;
    if ((parseMeshCoreObserverReport(rows[0].stored)?.count ?? 0) > report.count) return false;
    await this.db.update(meshcoreMessages).set({ observerReport: JSON.stringify(report) }).where(mine);
    return true;
  }

  /**
   * Get message count
   */
  async getMessageCount(): Promise<number> {
    const { meshcoreMessages } = this.tables;
    const result = await this.db.select({ count: sql<number>`COUNT(*)` }).from(meshcoreMessages);
    return Number(result[0]?.count ?? 0);
  }

  /**
   * Fetch messages by id, scoped to ONE source (#6261). Ids that don't exist
   * on that source are absent from the result. The caller applies channel /
   * DM visibility. Chunked so it never exceeds a backend's bind ceiling.
   */
  async getMessagesByIdsInSource(sourceId: string, ids: string[]): Promise<DbMeshCoreMessage[]> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getMessagesByIdsInSource requires a sourceId');
    }
    if (ids.length === 0) return [];
    const { meshcoreMessages } = this.tables;
    const out: DbMeshCoreMessage[] = [];
    const CHUNK = 200;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const rows = await this.db
        .select()
        .from(meshcoreMessages)
        .where(and(
          eq(meshcoreMessages.sourceId, sourceId),
          inArray(meshcoreMessages.id, ids.slice(i, i + CHUNK)),
        ));
      out.push(...(this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[]));
    }
    return out;
  }

  /**
   * Delete messages older than a timestamp
   */
  async deleteMessagesOlderThan(timestamp: number): Promise<number> {
    const { meshcoreMessages } = this.tables;
    const toDelete = await this.db
      .select({ id: meshcoreMessages.id })
      .from(meshcoreMessages)
      .where(lt(meshcoreMessages.timestamp, timestamp));

    if (toDelete.length === 0) return 0;

    await this.db
      .delete(meshcoreMessages)
      .where(lt(meshcoreMessages.timestamp, timestamp));
    await this.sweepTranslationLinks(ALL_SOURCES);
    return toDelete.length;
  }

  /**
   * Delete all messages
   */
  async deleteAllMessages(): Promise<number> {
    const count = await this.getMessageCount();
    const { meshcoreMessages } = this.tables;
    await this.db.delete(meshcoreMessages);
    await this.sweepTranslationLinks(ALL_SOURCES);
    return count;
  }

  // ============ Scoped message deletion (#3981) ============
  //
  // Every method below is REQUIRED to take a sourceId — a MeshCore purge must
  // never leak across sources. Deletion by DM conversation is computed on the
  // manager side (see meshcoreManager.purgeConversation) because inbound DMs
  // store a pubkey *prefix* in fromPublicKey while outbound store the full key,
  // so matching needs the same prefix semantics the frontend uses — the manager
  // resolves the id set and calls deleteMessagesByIds here.

  /**
   * Fetch one message by id, scoped to a source (#5512). Null when the id
   * doesn't exist or belongs to another source.
   */
  async getMessageForSource(id: string, sourceId: string): Promise<DbMeshCoreMessage | null> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getMessageForSource requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(eq(meshcoreMessages.id, id), eq(meshcoreMessages.sourceId, sourceId)))
      .limit(1);
    if (rows.length === 0) return null;
    return (this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[])[0];
  }

  // ============ Reactions (#5759) ============
  //
  // Every method takes a sourceId and throws on an empty one: a reaction
  // resolves to a target on the SAME source only.

  private requireReactionSource(method: string, sourceId: string): void {
    if (!sourceId) {
      throw new Error(`MeshCoreRepository.${method} requires a sourceId`);
    }
  }

  /** Non-reaction rows of a source with this MC1 hash, newest first by createdAt. */
  async findMessagesByMc1Hash(sourceId: string, hash: string, limit = 10): Promise<DbMeshCoreMessage[]> {
    this.requireReactionSource('findMessagesByMc1Hash', sourceId);
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        eq(meshcoreMessages.mc1Hash, hash),
        isNull(meshcoreMessages.reactionEmoji),
      ))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit);
    return this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Newest non-reaction rows of one conversation, for hashing at lookup time.
   * channel: channelWhereClause(idx, sourceId). dm: sourceId + directMessageClause()
   * + messageType <> 'room_post'. With neither `channelIdx` nor `dm`, returns [].
   */
  async getReactionCandidates(sourceId: string, opts: {
    channelIdx?: number;
    dm?: boolean;
    sinceCreatedAt: number;
    limit: number;
    onlyUnhashed?: boolean;
  }): Promise<DbMeshCoreMessage[]> {
    this.requireReactionSource('getReactionCandidates', sourceId);
    const { meshcoreMessages } = this.tables;
    let scope: SQL | undefined;
    if (opts.channelIdx !== undefined) {
      scope = this.channelWhereClause(opts.channelIdx, sourceId);
    } else if (opts.dm) {
      scope = and(
        eq(meshcoreMessages.sourceId, sourceId),
        this.directMessageClause(),
        or(isNull(meshcoreMessages.messageType), ne(meshcoreMessages.messageType, 'room_post')),
      );
    }
    if (!scope || opts.limit <= 0) return [];
    const conditions: SQL[] = [
      scope,
      isNull(meshcoreMessages.reactionEmoji),
      gte(meshcoreMessages.createdAt, opts.sinceCreatedAt),
    ];
    if (opts.onlyUnhashed) conditions.push(isNull(meshcoreMessages.mc1Hash));
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(...conditions))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(opts.limit);
    return this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[];
  }

  /** Reaction rows of a source that point at `targetId`, or (unmatched) carry `targetHash`. */
  async findReactionRows(
    sourceId: string,
    by: { targetId: string } | { targetHash: string },
  ): Promise<DbMeshCoreMessage[]> {
    this.requireReactionSource('findReactionRows', sourceId);
    const { meshcoreMessages } = this.tables;
    const match = 'targetId' in by
      ? eq(meshcoreMessages.reactionTargetId, by.targetId)
      : and(
          isNull(meshcoreMessages.reactionTargetId),
          eq(meshcoreMessages.reactionTargetHash, by.targetHash),
        );
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        isNotNull(meshcoreMessages.reactionEmoji),
        match,
      ))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id));
    return this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[];
  }

  /** Unmatched reaction rows, newest first. Feeds the in-memory pending index. */
  async getUnresolvedReactions(sourceId: string, sinceCreatedAt: number, limit: number): Promise<DbMeshCoreMessage[]> {
    this.requireReactionSource('getUnresolvedReactions', sourceId);
    if (limit <= 0) return [];
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        isNotNull(meshcoreMessages.reactionEmoji),
        isNull(meshcoreMessages.reactionTargetId),
        gte(meshcoreMessages.createdAt, sinceCreatedAt),
      ))
      .orderBy(desc(meshcoreMessages.createdAt), desc(meshcoreMessages.id))
      .limit(limit);
    return this.normalizeBigInts(rows) as unknown as DbMeshCoreMessage[];
  }

  /**
   * Point an unmatched reaction at its target. False (no-op) when the row is
   * not a reaction of this source or is already resolved.
   */
  async setReactionTarget(reactionId: string, sourceId: string, targetId: string): Promise<boolean> {
    this.requireReactionSource('setReactionTarget', sourceId);
    const { meshcoreMessages } = this.tables;
    const condition = and(
      eq(meshcoreMessages.id, reactionId),
      eq(meshcoreMessages.sourceId, sourceId),
      isNotNull(meshcoreMessages.reactionEmoji),
      isNull(meshcoreMessages.reactionTargetId),
    );
    const existing = await this.db
      .select({ id: meshcoreMessages.id })
      .from(meshcoreMessages)
      .where(condition)
      .limit(1);
    if (existing.length === 0) return false;
    await this.db.update(meshcoreMessages).set({ reactionTargetId: targetId }).where(condition);
    return true;
  }

  /** Delete the reactions (on this source) that point at these rows. Returns the deleted ids. */
  async deleteReactionsForTargets(targetIds: string[], sourceId: string): Promise<string[]> {
    this.requireReactionSource('deleteReactionsForTargets', sourceId);
    if (targetIds.length === 0) return [];
    const { meshcoreMessages } = this.tables;
    const deletedIds: string[] = [];
    const CHUNK = 500;
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const condition = and(
        eq(meshcoreMessages.sourceId, sourceId),
        isNotNull(meshcoreMessages.reactionEmoji),
        inArray(meshcoreMessages.reactionTargetId, targetIds.slice(i, i + CHUNK)),
      );
      const present = await this.db
        .select({ id: meshcoreMessages.id })
        .from(meshcoreMessages)
        .where(condition);
      if (present.length === 0) continue;
      await this.db.delete(meshcoreMessages).where(condition);
      for (const r of present) deletedIds.push(r.id as string);
    }
    if (deletedIds.length > 0) await this.sweepTranslationLinks(sourceId);
    return deletedIds;
  }

  /**
   * Delete a single message by id, scoped to a source (#3981). Returns true if
   * a row was removed. The sourceId guard means a client can't delete another
   * source's message even if it guesses the id.
   */
  async deleteMessageForSource(id: string, sourceId: string): Promise<boolean> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.deleteMessageForSource requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const condition = and(eq(meshcoreMessages.id, id), eq(meshcoreMessages.sourceId, sourceId));
    const existing = await this.db
      .select({ id: meshcoreMessages.id })
      .from(meshcoreMessages)
      .where(condition)
      .limit(1);
    if (existing.length === 0) return false;
    await this.db.delete(meshcoreMessages).where(condition);
    await this.sweepTranslationLinks(sourceId);
    return true;
  }

  /**
   * Delete a set of messages by id, scoped to a source (#3981). Chunks the id
   * list so it never exceeds a backend's bind-variable ceiling (SQLite ~999).
   * Returns the number of rows deleted.
   */
  async deleteMessagesByIds(ids: string[], sourceId: string): Promise<number> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.deleteMessagesByIds requires a sourceId');
    }
    if (ids.length === 0) return 0;
    const { meshcoreMessages } = this.tables;
    let deleted = 0;
    const CHUNK = 500;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const batch = ids.slice(i, i + CHUNK);
      const condition = and(
        eq(meshcoreMessages.sourceId, sourceId),
        inArray(meshcoreMessages.id, batch),
      );
      const present = await this.db
        .select({ id: meshcoreMessages.id })
        .from(meshcoreMessages)
        .where(condition);
      if (present.length === 0) continue;
      await this.db.delete(meshcoreMessages).where(condition);
      deleted += present.length;
    }
    if (deleted > 0) await this.sweepTranslationLinks(sourceId);
    return deleted;
  }

  /**
   * Lightweight (id + endpoint keys + type) scan of a source's messages, used
   * by the manager to resolve which rows belong to a DM conversation before a
   * conversation purge (#3981). Only the columns needed for matching are
   * selected so this stays cheap on low-volume MeshCore meshes. Pass
   * `messageType` to narrow the scan in SQL (room purge, #6579).
   */
  async getMessageEndpointsForSource(
    sourceId: string,
    messageType?: string,
  ): Promise<{ id: string; fromPublicKey: string; toPublicKey: string | null; messageType: string | null }[]> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getMessageEndpointsForSource requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select({
        id: meshcoreMessages.id,
        fromPublicKey: meshcoreMessages.fromPublicKey,
        toPublicKey: meshcoreMessages.toPublicKey,
        messageType: meshcoreMessages.messageType,
      })
      .from(meshcoreMessages)
      .where(messageType === undefined
        ? eq(meshcoreMessages.sourceId, sourceId)
        : and(eq(meshcoreMessages.sourceId, sourceId), eq(meshcoreMessages.messageType, messageType)));
    return rows as { id: string; fromPublicKey: string; toPublicKey: string | null; messageType: string | null }[];
  }

  /**
   * Delete every message on a MeshCore channel index, scoped to a source
   * (#3981). Reuses channelWhereClause so it stays in lockstep with the channel
   * read queries (incl. the channel-0 legacy null-recipient rule). Returns the
   * number of rows deleted.
   */
  async deleteChannelMessagesForSource(channelIdx: number, sourceId: string): Promise<number> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.deleteChannelMessagesForSource requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const condition = this.channelWhereClause(channelIdx, sourceId);
    const toDelete = await this.db
      .select({ id: meshcoreMessages.id })
      .from(meshcoreMessages)
      .where(condition);
    if (toDelete.length === 0) return 0;
    await this.db.delete(meshcoreMessages).where(condition);
    await this.sweepTranslationLinks(sourceId);
    return toDelete.length;
  }

  /**
   * Delete every message owned by a source (#3981). Unlike deleteAllMessages
   * (which wipes the whole table across all sources), this is source-scoped so
   * one source's purge never touches another's history. Returns the number of
   * rows deleted.
   */
  async deleteAllMessagesForSource(sourceId: string): Promise<number> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.deleteAllMessagesForSource requires a sourceId');
    }
    const { meshcoreMessages } = this.tables;
    const condition = eq(meshcoreMessages.sourceId, sourceId);
    const toDelete = await this.db
      .select({ id: meshcoreMessages.id })
      .from(meshcoreMessages)
      .where(condition);
    if (toDelete.length === 0) return 0;
    await this.db.delete(meshcoreMessages).where(condition);
    await this.sweepTranslationLinks(sourceId);
    return toDelete.length;
  }

  // ============ Heard-Repeater Methods (#3700) ============

  /**
   * Record (or refresh) a repeater that re-flooded an outgoing channel message
   * (self-echo correlation, #3700). Dedups on (sourceId, messageId,
   * repeaterHash); on a repeat echo we keep the best (max) SNR and fill in a
   * `repeaterName` if one becomes known. Returns the merged record so the caller
   * can broadcast the current heard-by state.
   *
   * `sourceId` is required — every row is per-source scoped.
   */
  async recordHeardRepeater(
    record: {
      sourceId: string;
      messageId: string;
      repeaterHash: string;
      repeaterName?: string | null;
      snr?: number | null;
      hops?: number | null;
      heardAt: number;
    },
  ): Promise<DbMeshCoreHeardRepeater> {
    if (!record.sourceId) {
      throw new Error('MeshCoreRepository.recordHeardRepeater requires a sourceId');
    }
    const { meshcoreHeardRepeaters } = this.tables;
    const now = this.now();

    const existingRows = await this.db
      .select()
      .from(meshcoreHeardRepeaters)
      .where(
        and(
          eq(meshcoreHeardRepeaters.sourceId, record.sourceId),
          eq(meshcoreHeardRepeaters.messageId, record.messageId),
          eq(meshcoreHeardRepeaters.repeaterHash, record.repeaterHash),
        ),
      )
      .limit(1);
    const existing = existingRows[0]
      ? (this.normalizeBigInts(existingRows[0]) as unknown as DbMeshCoreHeardRepeater)
      : undefined;

    if (existing) {
      const mergedSnr = maxNullable(existing.snr ?? null, record.snr ?? null);
      const mergedHops = minNullable(existing.hops ?? null, record.hops ?? null);
      const mergedName = record.repeaterName ?? existing.repeaterName ?? null;
      await this.db
        .update(meshcoreHeardRepeaters)
        .set({ snr: mergedSnr, hops: mergedHops, repeaterName: mergedName, heardAt: record.heardAt })
        .where(
          and(
            eq(meshcoreHeardRepeaters.sourceId, record.sourceId),
            eq(meshcoreHeardRepeaters.messageId, record.messageId),
            eq(meshcoreHeardRepeaters.repeaterHash, record.repeaterHash),
          ),
        );
      return { ...existing, snr: mergedSnr, hops: mergedHops, repeaterName: mergedName, heardAt: record.heardAt };
    }

    await this.db.insert(meshcoreHeardRepeaters).values({
      sourceId: record.sourceId,
      messageId: record.messageId,
      repeaterHash: record.repeaterHash,
      repeaterName: record.repeaterName ?? null,
      snr: record.snr ?? null,
      hops: record.hops ?? null,
      heardAt: record.heardAt,
      createdAt: now,
    });
    return {
      sourceId: record.sourceId,
      messageId: record.messageId,
      repeaterHash: record.repeaterHash,
      repeaterName: record.repeaterName ?? null,
      snr: record.snr ?? null,
      hops: record.hops ?? null,
      heardAt: record.heardAt,
      createdAt: now,
    };
  }

  /**
   * Fetch all heard-repeater rows for a single message (per-source scoped),
   * newest first. Used to broadcast the current heard-by set after each echo.
   */
  async getHeardRepeatersForMessage(
    messageId: string,
    sourceId: string,
  ): Promise<DbMeshCoreHeardRepeater[]> {
    const { meshcoreHeardRepeaters } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreHeardRepeaters)
      .where(
        and(
          eq(meshcoreHeardRepeaters.sourceId, sourceId),
          eq(meshcoreHeardRepeaters.messageId, messageId),
        ),
      )
      .orderBy(desc(meshcoreHeardRepeaters.snr));
    return this.normalizeBigInts(result) as unknown as DbMeshCoreHeardRepeater[];
  }

  /**
   * Fetch heard-repeater rows for many messages at once (per-source scoped),
   * grouped by messageId — used to enrich a channel message list in one query.
   */
  async getHeardRepeatersForMessages(
    messageIds: string[],
    sourceId: string,
  ): Promise<Record<string, DbMeshCoreHeardRepeater[]>> {
    if (messageIds.length === 0) return {};
    const { meshcoreHeardRepeaters } = this.tables;
    const result = await this.db
      .select()
      .from(meshcoreHeardRepeaters)
      .where(
        and(
          eq(meshcoreHeardRepeaters.sourceId, sourceId),
          inArray(meshcoreHeardRepeaters.messageId, messageIds),
        ),
      )
      .orderBy(desc(meshcoreHeardRepeaters.snr));
    const rows = this.normalizeBigInts(result) as unknown as DbMeshCoreHeardRepeater[];
    const grouped: Record<string, DbMeshCoreHeardRepeater[]> = {};
    for (const row of rows) {
      (grouped[row.messageId] ??= []).push(row);
    }
    return grouped;
  }

  // ============ Neighbor Methods ============

  async insertNeighborsBatch(
    sourceId: string,
    publicKey: string,
    neighbors: Array<{ neighborPublicKey: string; snr: number | null; lastHeardSecs: number | null }>,
  ): Promise<void> {
    const { meshcoreNeighbors } = this.tables;
    const nowMs = Date.now();

    await this.db
      .delete(meshcoreNeighbors)
      .where(and(eq(meshcoreNeighbors.sourceId, sourceId), eq(meshcoreNeighbors.publicKey, publicKey)));

    if (neighbors.length === 0) return;

    await this.db.insert(meshcoreNeighbors).values(
      neighbors.map((n) => ({
        sourceId,
        publicKey,
        neighborPublicKey: n.neighborPublicKey,
        snr: n.snr,
        lastHeardSecs: n.lastHeardSecs,
        timestamp: nowMs,
        createdAt: nowMs,
      })),
    );
  }

  /**
   * The stored neighbour set one repeater reported on one source (#5413).
   * Read before a partial neighbour fetch is written, so it can be merged
   * instead of replacing a fuller set.
   */
  async getNeighborsForReporter(
    sourceId: string,
    publicKey: string,
  ): Promise<Array<{ neighborPublicKey: string; snr: number | null; lastHeardSecs: number | null; timestamp: number }>> {
    if (!sourceId) {
      throw new Error('MeshCoreRepository.getNeighborsForReporter requires a sourceId');
    }
    const { meshcoreNeighbors } = this.tables;
    const rows = await this.db
      .select({
        neighborPublicKey: meshcoreNeighbors.neighborPublicKey,
        snr: meshcoreNeighbors.snr,
        lastHeardSecs: meshcoreNeighbors.lastHeardSecs,
        timestamp: meshcoreNeighbors.timestamp,
      })
      .from(meshcoreNeighbors)
      .where(and(eq(meshcoreNeighbors.sourceId, sourceId), eq(meshcoreNeighbors.publicKey, publicKey)));
    return rows.map((r: { neighborPublicKey: string; snr: number | null; lastHeardSecs: number | null; timestamp: number }) => ({
      neighborPublicKey: r.neighborPublicKey,
      snr: r.snr,
      lastHeardSecs: r.lastHeardSecs,
      timestamp: Number(r.timestamp),
    }));
  }

  async getNeighbors(
    sourceIds: string[],
    sinceMs: number = 0,
  ): Promise<Array<{ id: number; sourceId: string; publicKey: string; neighborPublicKey: string; snr: number | null; lastHeardSecs: number | null; timestamp: number; nodeName: string | null; neighborName: string | null }>> {
    const { meshcoreNeighbors, meshcoreNodes } = this.tables;
    if (sourceIds.length === 0) return [];

    const conditions: SQL[] = [
      inArray(meshcoreNeighbors.sourceId, sourceIds),
    ];
    if (sinceMs > 0) {
      conditions.push(gte(meshcoreNeighbors.timestamp, sinceMs));
    }

    const rows = await this.db
      .select({
        id: meshcoreNeighbors.id,
        sourceId: meshcoreNeighbors.sourceId,
        publicKey: meshcoreNeighbors.publicKey,
        neighborPublicKey: meshcoreNeighbors.neighborPublicKey,
        snr: meshcoreNeighbors.snr,
        lastHeardSecs: meshcoreNeighbors.lastHeardSecs,
        timestamp: meshcoreNeighbors.timestamp,
      })
      .from(meshcoreNeighbors)
      .where(and(...conditions))
      .orderBy(desc(meshcoreNeighbors.timestamp));

    if (rows.length === 0) return [];

    const allKeys = new Set<string>();
    for (const r of rows) {
      allKeys.add(r.publicKey);
      allKeys.add(r.neighborPublicKey);
    }

    const nodes = await this.db
      .select({ publicKey: meshcoreNodes.publicKey, name: meshcoreNodes.name })
      .from(meshcoreNodes)
      .where(and(
        inArray(meshcoreNodes.sourceId, sourceIds),
        inArray(meshcoreNodes.publicKey, [...allKeys]),
      ));
    const nameMap = new Map(nodes.map((n: { publicKey: string; name: string | null }) => [n.publicKey, n.name]));

    return rows.map((r: typeof rows[number]) => ({
      ...r,
      nodeName: nameMap.get(r.publicKey) ?? null,
      neighborName: nameMap.get(r.neighborPublicKey) ?? null,
    }));
  }

  async deleteNeighborsForNode(sourceId: string, publicKey: string): Promise<void> {
    const { meshcoreNeighbors } = this.tables;
    await this.db
      .delete(meshcoreNeighbors)
      .where(and(eq(meshcoreNeighbors.sourceId, sourceId), eq(meshcoreNeighbors.publicKey, publicKey)));
    await this.deleteNeighborWatchForReporter(sourceId, publicKey);
  }

  async deleteAllNeighbors(sourceId?: string): Promise<void> {
    const { meshcoreNeighbors, meshcoreNeighborWatch } = this.tables;
    if (sourceId) {
      await this.db.delete(meshcoreNeighbors).where(eq(meshcoreNeighbors.sourceId, sourceId));
      await this.deleteNeighborWatchForSource(sourceId);
    } else {
      await this.db.delete(meshcoreNeighbors);
      await this.db.delete(meshcoreNeighborWatch);
    }
  }

  // ============ Neighbour Watch Methods (#6274) ============

  /** Every ledger row one reporter holds on one source. */
  async getNeighborWatch(sourceId: string, reporterPublicKey: string): Promise<MeshCoreNeighborWatchRow[]> {
    if (!sourceId) throw new Error('MeshCoreRepository.getNeighborWatch requires a sourceId');
    const { meshcoreNeighborWatch: t } = this.tables;
    const rows = await this.db
      .select()
      .from(t)
      .where(and(eq(t.sourceId, sourceId), eq(t.reporterPublicKey, reporterPublicKey)));
    return rows.map((r: Record<string, unknown>) => ({
      neighborPublicKey: r.neighborPublicKey as string,
      state: r.state as MeshCoreNeighborWatchState,
      firstSeenAt: Number(r.firstSeenAt),
      lastHeardAt: Number(r.lastHeardAt),
      lastSnr: r.lastSnr == null ? null : Number(r.lastSnr),
      sightings: Number(r.sightings ?? 0),
    }));
  }

  /**
   * Apply one planned change set for a reporter: upsert the given rows (keyed
   * by the unique index) and delete the listed neighbour keys. Source scoped.
   */
  async applyNeighborWatchChanges(
    sourceId: string,
    reporterPublicKey: string,
    upserts: MeshCoreNeighborWatchRow[],
    deleteKeys: string[],
  ): Promise<void> {
    if (!sourceId) throw new Error('MeshCoreRepository.applyNeighborWatchChanges requires a sourceId');
    const { meshcoreNeighborWatch: t } = this.tables;
    const now = this.now();
    if (deleteKeys.length > 0) {
      await this.db
        .delete(t)
        .where(
          and(eq(t.sourceId, sourceId), eq(t.reporterPublicKey, reporterPublicKey), inArray(t.neighborPublicKey, deleteKeys)),
        );
    }
    for (const u of upserts) {
      const values = {
        sourceId,
        reporterPublicKey,
        neighborPublicKey: u.neighborPublicKey,
        state: u.state,
        firstSeenAt: u.firstSeenAt,
        lastHeardAt: u.lastHeardAt,
        lastSnr: u.lastSnr,
        sightings: u.sightings,
        updatedAt: now,
      };
      const set = {
        state: u.state,
        firstSeenAt: u.firstSeenAt,
        lastHeardAt: u.lastHeardAt,
        lastSnr: u.lastSnr,
        sightings: u.sightings,
        updatedAt: now,
      };
      const target = [t.sourceId, t.reporterPublicKey, t.neighborPublicKey];
      if (this.isMySQL()) {
        await this.db.insert(t).values(values).onDuplicateKeyUpdate({ set });
      } else {
        await this.db.insert(t).values(values).onConflictDoUpdate({ target, set });
      }
    }
  }

  /** Drop ledger rows (any state) of one source not heard since `olderThanMs`. Returns the count. */
  async pruneNeighborWatch(sourceId: string, olderThanMs: number): Promise<number> {
    if (!sourceId) throw new Error('MeshCoreRepository.pruneNeighborWatch requires a sourceId');
    const { meshcoreNeighborWatch: t } = this.tables;
    const stale = await this.db
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.sourceId, sourceId), lt(t.lastHeardAt, olderThanMs)));
    if (stale.length === 0) return 0;
    await this.db.delete(t).where(and(eq(t.sourceId, sourceId), lt(t.lastHeardAt, olderThanMs)));
    return stale.length;
  }

  /** The reporter's baselined marker (null = never evaluated). */
  async getNeighborWatchBaselinedAt(sourceId: string, reporterPublicKey: string): Promise<number | null> {
    if (!sourceId) throw new Error('MeshCoreRepository.getNeighborWatchBaselinedAt requires a sourceId');
    const { meshcoreNodes } = this.tables;
    const rows = await this.db
      .select({ at: meshcoreNodes.neighborWatchBaselinedAt })
      .from(meshcoreNodes)
      .where(and(eq(meshcoreNodes.publicKey, reporterPublicKey), eq(meshcoreNodes.sourceId, sourceId)));
    const v = rows[0]?.at;
    return v == null ? null : Number(v);
  }

  /** Stamp the reporter as baselined. Updates an existing node row only. */
  async setNeighborWatchBaselined(sourceId: string, reporterPublicKey: string, atMs: number): Promise<void> {
    if (!sourceId) throw new Error('MeshCoreRepository.setNeighborWatchBaselined requires a sourceId');
    const { meshcoreNodes } = this.tables;
    await this.db
      .update(meshcoreNodes)
      .set({ neighborWatchBaselinedAt: atMs })
      .where(and(eq(meshcoreNodes.publicKey, reporterPublicKey), eq(meshcoreNodes.sourceId, sourceId)));
  }

  /** Remove one reporter's ledger rows (its node was deleted). */
  async deleteNeighborWatchForReporter(sourceId: string, reporterPublicKey: string): Promise<void> {
    if (!sourceId) throw new Error('MeshCoreRepository.deleteNeighborWatchForReporter requires a sourceId');
    const { meshcoreNeighborWatch: t } = this.tables;
    await this.db.delete(t).where(and(eq(t.sourceId, sourceId), eq(t.reporterPublicKey, reporterPublicKey)));
  }

  /** Remove every ledger row of one source (purge, source delete). */
  async deleteNeighborWatchForSource(sourceId: string): Promise<void> {
    if (!sourceId) throw new Error('MeshCoreRepository.deleteNeighborWatchForSource requires a sourceId');
    const { meshcoreNeighborWatch: t } = this.tables;
    await this.db.delete(t).where(eq(t.sourceId, sourceId));
  }

  // ============ Path-hash Collision Methods (#6803) ============

  /** Marker row: `width = 0`, `hash = ''` means the source has been baselined. */
  private static readonly COLLISION_BASELINE_WIDTH = 0;

  /** The source's stored collision groups and whether it has been baselined. */
  async getPathHashCollisionState(sourceId: string): Promise<MeshCorePathHashCollisionState> {
    if (!sourceId) throw new Error('MeshCoreRepository.getPathHashCollisionState requires a sourceId');
    const { meshcorePathHashCollisions: t } = this.tables;
    const rows = await this.db.select().from(t).where(eq(t.sourceId, sourceId));
    let baselined = false;
    const out: MeshCorePathHashCollisionRow[] = [];
    for (const r of rows as Array<Record<string, unknown>>) {
      const width = Number(r.width);
      if (width === MeshCoreRepository.COLLISION_BASELINE_WIDTH) {
        baselined = true;
        continue;
      }
      const keys = String(r.memberKeys ?? '');
      out.push({ width, hash: String(r.hash), memberKeys: keys ? keys.split(',') : [] });
    }
    return { baselined, rows: out };
  }

  /**
   * Apply one planned change set: upsert groups (keyed by source, width, hash),
   * delete the listed groups, and optionally write the baseline marker.
   * Source scoped.
   */
  async applyPathHashCollisionChanges(
    sourceId: string,
    changes: {
      upserts: MeshCorePathHashCollisionRow[];
      deletes: Array<{ width: number; hash: string }>;
      markBaselined?: boolean;
    },
  ): Promise<void> {
    if (!sourceId) throw new Error('MeshCoreRepository.applyPathHashCollisionChanges requires a sourceId');
    const { meshcorePathHashCollisions: t } = this.tables;
    const now = this.now();
    for (const d of changes.deletes) {
      await this.db
        .delete(t)
        .where(and(eq(t.sourceId, sourceId), eq(t.width, d.width), eq(t.hash, d.hash)));
    }
    const rows = [...changes.upserts];
    if (changes.markBaselined) {
      rows.push({ width: MeshCoreRepository.COLLISION_BASELINE_WIDTH, hash: '', memberKeys: [] });
    }
    for (const u of rows) {
      const memberKeys = u.memberKeys.join(',');
      const values = { sourceId, width: u.width, hash: u.hash, memberKeys, updatedAt: now };
      const set = { memberKeys, updatedAt: now };
      if (this.isMySQL()) {
        await this.db.insert(t).values(values).onDuplicateKeyUpdate({ set });
      } else {
        await this.db.insert(t).values(values).onConflictDoUpdate({ target: [t.sourceId, t.width, t.hash], set });
      }
    }
  }

  /** Remove every collision row of one source, marker included (purge, source delete). */
  async deletePathHashCollisionsForSource(sourceId: string): Promise<void> {
    if (!sourceId) throw new Error('MeshCoreRepository.deletePathHashCollisionsForSource requires a sourceId');
    const { meshcorePathHashCollisions: t } = this.tables;
    await this.db.delete(t).where(eq(t.sourceId, sourceId));
  }

  // ============ Packet-log Methods ============

  /**
   * Build the WHERE clause shared by packet-log query and count.
   */
  private buildPacketConditions(query: MeshCorePacketQuery): SQL[] {
    const { meshcorePacketLog } = this.tables;
    const conditions: SQL[] = [];
    if (query.sourceId) {
      conditions.push(eq(meshcorePacketLog.sourceId, query.sourceId));
    }
    if (typeof query.payloadType === 'number') {
      conditions.push(eq(meshcorePacketLog.payloadType, query.payloadType));
    }
    if (typeof query.routeType === 'number') {
      conditions.push(eq(meshcorePacketLog.routeType, query.routeType));
    }
    if (typeof query.since === 'number') {
      conditions.push(gte(meshcorePacketLog.timestamp, query.since));
    }
    if (typeof query.untilTs === 'number' && typeof query.untilId === 'number') {
      const keyset = or(
        lt(meshcorePacketLog.timestamp, query.untilTs),
        and(eq(meshcorePacketLog.timestamp, query.untilTs), lt(meshcorePacketLog.id, query.untilId))
      );
      if (keyset) conditions.push(keyset);
    }
    const t = meshcorePacketLog;
    const isHex = (v: string) => /^[0-9a-f]+$/i.test(v);
    if (query.srcHash) {
      const h = query.srcHash.toLowerCase();
      const c = or(eq(t.srcHash, h), likeContains([sql`${t.senderPubKey}`], h, this.isPostgres(), 'prefix'));
      if (c) conditions.push(c);
    }
    if (query.senderPubKey) {
      conditions.push(likeContains([sql`${t.senderPubKey}`], query.senderPubKey.toLowerCase(), this.isPostgres(), 'prefix'));
    }
    if (query.pathHash) {
      const h = query.pathHash.toLowerCase();
      const pg = this.isPostgres();
      conditions.push(
        or(
          eq(t.pathHops, h),
          likeContains([sql`${t.pathHops}`], `${h},`, pg, 'prefix'),
          likeContains([sql`${t.pathHops}`], `,${h}`, pg, 'suffix'),
          likeContains([sql`${t.pathHops}`], `,${h},`, pg),
        ) as SQL,
      );
    }
    if (query.search) {
      const q = query.search;
      const pg = this.isPostgres();
      const parts: SQL[] = [likeContains([sql`${t.advertName}`, sql`${t.payloadTypeName}`], q, pg)];
      if (isHex(q)) {
        if (q.length >= 2) parts.push(likeContains([sql`${t.rawHex}`], q, pg));
        parts.push(likeContains([sql`${t.senderPubKey}`], q.toLowerCase(), pg, 'prefix'));
      }
      conditions.push(or(...parts) as SQL);
    }
    return conditions;
  }

  /**
   * Insert an OTA packet-log row. `sourceId` is required so every row is
   * stamped with its owning source.
   */
  async insertPacket(packet: DbMeshCorePacket): Promise<void> {
    if (!packet.sourceId) {
      throw new Error('MeshCoreRepository.insertPacket requires a sourceId');
    }
    const { meshcorePacketLog } = this.tables;
    await this.db.insert(meshcorePacketLog).values(packet);
  }

  /**
   * Query packet-log rows newest-first with optional filters and pagination.
   */
  async getPackets(query: MeshCorePacketQuery = {}): Promise<DbMeshCorePacket[]> {
    const { meshcorePacketLog } = this.tables;
    const conditions = this.buildPacketConditions(query);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const result = await this.db
      .select()
      .from(meshcorePacketLog)
      .where(whereClause)
      .orderBy(desc(meshcorePacketLog.timestamp), desc(meshcorePacketLog.id))
      .limit(query.limit ?? 100)
      .offset(query.offset ?? 0);
    return this.normalizeBigInts(result) as unknown as DbMeshCorePacket[];
  }

  /** One packet-log row by id, scoped to a source (null when it belongs to another source). */
  async getPacketByIdForSource(sourceId: string, id: number): Promise<DbMeshCorePacket | null> {
    if (!sourceId) throw new Error('MeshCoreRepository.getPacketByIdForSource requires a sourceId');
    const { meshcorePacketLog } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcorePacketLog)
      .where(and(eq(meshcorePacketLog.id, id), eq(meshcorePacketLog.sourceId, sourceId)))
      .limit(1);
    if (rows.length === 0) return null;
    return this.normalizeBigInts(rows)[0] as unknown as DbMeshCorePacket;
  }

  /**
   * Query deduplicated packets — one row per distinct frame within a source,
   * collapsing the per-observer receptions a `meshcore_mqtt` source writes
   * (#5040 Phase 2). Newest-first, paginated.
   *
   * Group key mirrors `mqttPacketLog.getGroupedPackets`'s handling of the
   * missing-identity edge: a frame with no `rawHex` cannot be grouped with
   * anything, so it falls back to `-id` — unique, and negative so it can never
   * collide with a real hex value.
   *
   * `observerCount` counts DISTINCT observerId, so a locally-heard frame
   * (observerId NULL) reports 0 rather than 1 — SQL COUNT(DISTINCT) skips
   * NULLs on all three backends. That is the intended reading: nobody
   * *else* heard it, we did.
   */
  async getGroupedPackets(query: MeshCorePacketQuery = {}): Promise<MeshCoreGroupedPacket[]> {
    const t = this.tables.meshcorePacketLog;
    const groupKey = sql`COALESCE(${t.rawHex}, CAST(-${t.id} AS CHAR(24)))`;
    const conditions = this.buildPacketConditions(query);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const rows = await this.db
      .select({
        rawHex: sql<string | null>`MAX(${t.rawHex})`,
        timestamp: sql<number>`MAX(${t.timestamp})`,
        payloadType: sql<number>`MAX(${t.payloadType})`,
        payloadTypeName: sql<string | null>`MAX(${t.payloadTypeName})`,
        routeType: sql<number | null>`MAX(${t.routeType})`,
        routeTypeName: sql<string | null>`MAX(${t.routeTypeName})`,
        pathLenRaw: sql<number | null>`MAX(${t.pathLenRaw})`,
        hopCount: sql<number | null>`MAX(${t.hopCount})`,
        pathHops: sql<string | null>`MAX(${t.pathHops})`,
        payloadSize: sql<number | null>`MAX(${t.payloadSize})`,
        bestSnr: sql<number | null>`MAX(${t.snr})`,
        bestRssi: sql<number | null>`MAX(${t.rssi})`,
        observerCount: sql<number>`COUNT(DISTINCT ${t.observerId})`,
        receptionCount: sql<number>`COUNT(*)`,
        firstHeard: sql<number>`MIN(${t.timestamp})`,
        lastHeard: sql<number>`MAX(${t.timestamp})`,
      })
      .from(t)
      .where(whereClause)
      .groupBy(t.sourceId, groupKey)
      .orderBy(sql`MAX(${t.timestamp}) DESC`)
      .limit(query.limit ?? 100)
      .offset(query.offset ?? 0);
    return this.normalizeBigInts(rows) as unknown as MeshCoreGroupedPacket[];
  }

  /**
   * Count groups matching the same filters as {@link getGroupedPackets}.
   *
   * Uses a subquery over the grouped rows rather than `COUNT(DISTINCT a, b)`,
   * which MySQL does not support — same portability constraint the MQTT
   * grouped count documents.
   */
  async getGroupedPacketCount(query: MeshCorePacketQuery = {}): Promise<number> {
    const t = this.tables.meshcorePacketLog;
    const groupKey = sql`COALESCE(${t.rawHex}, CAST(-${t.id} AS CHAR(24)))`;
    const conditions = this.buildPacketConditions(query);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const grouped = this.db
      .select({ k: sql`1` })
      .from(t)
      .where(whereClause)
      .groupBy(t.sourceId, groupKey)
      .as('grouped');
    const res = await this.db.select({ count: sql<number>`COUNT(*)` }).from(grouped);
    return Number(res[0]?.count ?? 0);
  }

  /**
   * Per-observer reception detail for one frame, oldest-first — the expansion
   * behind a grouped row's `observerCount`.
   */
  async getPacketReceptions(sourceId: string, rawHex: string): Promise<DbMeshCorePacket[]> {
    const t = this.tables.meshcorePacketLog;
    const rows = await this.db
      .select()
      .from(t)
      .where(and(eq(t.sourceId, sourceId), eq(t.rawHex, rawHex)))
      .orderBy(t.timestamp, t.id);
    return this.normalizeBigInts(rows) as unknown as DbMeshCorePacket[];
  }

  /**
   * Count packet-log rows matching the given filters (no pagination).
   */
  async getPacketCount(query: MeshCorePacketQuery = {}): Promise<number> {
    const { meshcorePacketLog } = this.tables;
    const conditions = this.buildPacketConditions(query);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const result = await this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(meshcorePacketLog)
      .where(whereClause);
    return Number(result[0]?.count ?? 0);
  }

  /**
   * Packet-type, route-type and top-sender distribution under the same filters
   * as the list (#6262). Counts receptions (rows), like the flat list.
   * The caller's `untilTs/untilId/offset/limit` are ignored.
   */
  async getPacketDistribution(query: MeshCorePacketQuery = {}, topLimit = 10): Promise<MeshCorePacketDistribution> {
    const t = this.tables.meshcorePacketLog;
    const conditions = this.buildPacketConditions({ ...query, untilTs: undefined, untilId: undefined });
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const [typeRows, routeRows, senderRows] = await Promise.all([
      this.db
        .select({
          payloadType: t.payloadType,
          payloadTypeName: sql<string | null>`MAX(${t.payloadTypeName})`,
          count: sql<number>`COUNT(*)`,
        })
        .from(t)
        .where(where)
        .groupBy(t.payloadType)
        .orderBy(sql`COUNT(*) DESC`),
      this.db
        .select({
          routeType: t.routeType,
          routeTypeName: sql<string | null>`MAX(${t.routeTypeName})`,
          count: sql<number>`COUNT(*)`,
        })
        .from(t)
        .where(where)
        .groupBy(t.routeType)
        .orderBy(sql`COUNT(*) DESC`),
      this.db
        .select({
          senderPubKey: t.senderPubKey,
          advertName: sql<string | null>`MAX(${t.advertName})`,
          count: sql<number>`COUNT(*)`,
        })
        .from(t)
        .where(and(...conditions, eq(t.payloadType, 4), isNotNull(t.senderPubKey)))
        .groupBy(t.senderPubKey)
        .orderBy(sql`COUNT(*) DESC`)
        .limit(topLimit),
    ]);
    const byPayloadType = typeRows.map((r: { payloadType: unknown; payloadTypeName: string | null; count: unknown }) => ({
      payloadType: Number(r.payloadType),
      payloadTypeName: r.payloadTypeName ?? null,
      count: Number(r.count),
    }));
    return {
      byPayloadType,
      byRouteType: routeRows.map((r: { routeType: unknown; routeTypeName: string | null; count: unknown }) => ({
        routeType: r.routeType == null ? null : Number(r.routeType),
        routeTypeName: r.routeTypeName ?? null,
        count: Number(r.count),
      })),
      topSenders: senderRows.map((r: { senderPubKey: unknown; advertName: string | null; count: unknown }) => ({
        senderPubKey: String(r.senderPubKey),
        advertName: r.advertName ?? null,
        count: Number(r.count),
      })),
      total: byPayloadType.reduce((n: number, r: { count: number }) => n + r.count, 0),
    };
  }

  /**
   * Reception counts per payload type for one source since `sinceMs`
   * (rows, so a `meshcore_mqtt` frame heard by N observers counts N).
   * Ordered by count desc, then payload type.
   */
  async getPacketCountsByPayloadTypeSince(
    sourceId: string,
    sinceMs: number,
  ): Promise<Array<{ payloadType: number; payloadTypeName: string | null; count: number }>> {
    if (!sourceId) return [];
    const t = this.tables.meshcorePacketLog;
    const rows = await this.db
      .select({
        payloadType: t.payloadType,
        payloadTypeName: sql<string | null>`MAX(${t.payloadTypeName})`,
        count: sql<number>`COUNT(*)`,
      })
      .from(t)
      .where(and(eq(t.sourceId, sourceId), gte(t.timestamp, sinceMs)))
      .groupBy(t.payloadType)
      .orderBy(sql`COUNT(*) DESC`, t.payloadType);
    return rows.map((r: { payloadType: unknown; payloadTypeName: string | null; count: unknown }) => ({
      payloadType: Number(r.payloadType),
      payloadTypeName: r.payloadTypeName ?? null,
      count: Number(r.count),
    }));
  }

  /**
   * Per-sender packet activity for one source since `since` (ms), grouped on
   * the full sender key when the packet carries one, else on the one-byte
   * `srcHash`. Packets with neither are returned in `unattributed`.
   */
  async getNodeActivity(options: { sourceId: string; since: number }): Promise<{
    senders: Array<{ senderPubKey: string | null; srcHash: string | null; count: number; lastHeard: number }>;
    unattributed: number;
  }> {
    if (!options.sourceId) return { senders: [], unattributed: 0 };
    const t = this.tables.meshcorePacketLog;
    const base = and(eq(t.sourceId, options.sourceId), gte(t.timestamp, options.since));
    const rows = await this.db
      .select({
        senderPubKey: t.senderPubKey,
        srcHash: t.srcHash,
        count: sql<number>`COUNT(*)`,
        lastHeard: sql<number>`MAX(${t.timestamp})`,
      })
      .from(t)
      .where(and(base, or(isNotNull(t.senderPubKey), isNotNull(t.srcHash))))
      .groupBy(t.senderPubKey, t.srcHash)
      .orderBy(sql`COUNT(*) DESC`);
    // One sender may appear under both a full key and a bare hash row set;
    // group on key when present, else hash.
    const merged = new Map<string, { senderPubKey: string | null; srcHash: string | null; count: number; lastHeard: number }>();
    for (const r of rows as Array<{ senderPubKey: string | null; srcHash: string | null; count: unknown; lastHeard: unknown }>) {
      const key = r.senderPubKey ? `k:${r.senderPubKey.toLowerCase()}` : `h:${r.srcHash}`;
      const cur = merged.get(key);
      if (cur) {
        cur.count += Number(r.count);
        cur.lastHeard = Math.max(cur.lastHeard, Number(r.lastHeard));
      } else {
        merged.set(key, {
          senderPubKey: r.senderPubKey ? r.senderPubKey.toLowerCase() : null,
          srcHash: r.senderPubKey ? null : (r.srcHash ?? null),
          count: Number(r.count),
          lastHeard: Number(r.lastHeard),
        });
      }
    }
    const un = await this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(t)
      .where(and(base, isNull(t.senderPubKey), isNull(t.srcHash)));
    return {
      senders: [...merged.values()].sort((a, b) => b.count - a.count),
      unattributed: Number(un[0]?.count ?? 0),
    };
  }

  /** Oldest packet-log timestamp (ms) for one source, or null when empty. */
  async getOldestTimestamp(sourceId: string): Promise<number | null> {
    if (!sourceId) return null;
    const t = this.tables.meshcorePacketLog;
    const r = await this.db
      .select({ ts: sql<number | null>`MIN(${t.timestamp})` })
      .from(t)
      .where(eq(t.sourceId, sourceId));
    const v = r[0]?.ts;
    return v === null || v === undefined ? null : Number(v);
  }

  /**
   * Nodes this source's radio heard DIRECTLY (zero relay hops) since
   * `sinceMs`, from `hopCount = 0` rows with a known sender. Grouped on the
   * full sender key when present, else `srcHash`; strongest-recent signal is
   * the best (max) SNR/RSSI seen. Ordered by last heard desc.
   */
  async getDirectHeardStats(sourceId: string, sinceMs: number): Promise<Array<{
    senderPubKey: string | null;
    srcHash: string | null;
    count: number;
    lastHeard: number;
    bestSnr: number | null;
    bestRssi: number | null;
  }>> {
    if (!sourceId) return [];
    const t = this.tables.meshcorePacketLog;
    const rows = await this.db
      .select({
        senderPubKey: t.senderPubKey,
        srcHash: t.srcHash,
        count: sql<number>`COUNT(*)`,
        lastHeard: sql<number>`MAX(${t.timestamp})`,
        bestSnr: sql<number | null>`MAX(${t.snr})`,
        bestRssi: sql<number | null>`MAX(${t.rssi})`,
      })
      .from(t)
      .where(and(
        eq(t.sourceId, sourceId),
        gte(t.timestamp, sinceMs),
        eq(t.hopCount, 0),
        or(isNotNull(t.senderPubKey), isNotNull(t.srcHash)),
      ))
      .groupBy(t.senderPubKey, t.srcHash);
    const merged = new Map<string, { senderPubKey: string | null; srcHash: string | null; count: number; lastHeard: number; bestSnr: number | null; bestRssi: number | null }>();
    const maxN = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
    for (const r of rows as Array<{ senderPubKey: string | null; srcHash: string | null; count: unknown; lastHeard: unknown; bestSnr: unknown; bestRssi: unknown }>) {
      const key = r.senderPubKey ? `k:${r.senderPubKey.toLowerCase()}` : `h:${r.srcHash}`;
      const snr = r.bestSnr === null || r.bestSnr === undefined ? null : Number(r.bestSnr);
      const rssi = r.bestRssi === null || r.bestRssi === undefined ? null : Number(r.bestRssi);
      const cur = merged.get(key);
      if (cur) {
        cur.count += Number(r.count);
        cur.lastHeard = Math.max(cur.lastHeard, Number(r.lastHeard));
        cur.bestSnr = maxN(cur.bestSnr, snr);
        cur.bestRssi = maxN(cur.bestRssi, rssi);
      } else {
        merged.set(key, {
          senderPubKey: r.senderPubKey ? r.senderPubKey.toLowerCase() : null,
          srcHash: r.senderPubKey ? null : (r.srcHash ?? null),
          count: Number(r.count),
          lastHeard: Number(r.lastHeard),
          bestSnr: snr,
          bestRssi: rssi,
        });
      }
    }
    return [...merged.values()].sort((a, b) => b.lastHeard - a.lastHeard || b.count - a.count);
  }

  /**
   * Delete packets older than a timestamp (ms). Returns rows removed.
   */
  async deletePacketsOlderThan(timestamp: number, sourceId?: string): Promise<number> {
    const { meshcorePacketLog } = this.tables;
    const conditions: SQL[] = [lt(meshcorePacketLog.timestamp, timestamp)];
    if (sourceId) {
      conditions.push(eq(meshcorePacketLog.sourceId, sourceId));
    }
    const before = await this.getPacketCount({ sourceId });
    await this.db.delete(meshcorePacketLog).where(and(...conditions));
    const after = await this.getPacketCount({ sourceId });
    return Math.max(0, before - after);
  }

  /**
   * Trim a source's packet log down to its newest `maxCount` rows.
   * Returns the number of rows removed.
   */
  async trimPacketsToCount(sourceId: string, maxCount: number): Promise<number> {
    if (!sourceId || maxCount <= 0) return 0;
    const { meshcorePacketLog } = this.tables;
    const total = await this.getPacketCount({ sourceId });
    if (total <= maxCount) return 0;

    // Find the cutoff row: keep the newest `maxCount`, delete everything older.
    const survivors = await this.db
      .select({ id: meshcorePacketLog.id, timestamp: meshcorePacketLog.timestamp })
      .from(meshcorePacketLog)
      .where(eq(meshcorePacketLog.sourceId, sourceId))
      .orderBy(desc(meshcorePacketLog.timestamp), desc(meshcorePacketLog.id))
      .limit(maxCount);
    if (survivors.length === 0) return 0;
    const boundary = survivors[survivors.length - 1];
    const oldestKeptId = Number(boundary.id);
    const oldestKeptTs = Number(boundary.timestamp);

    // The delete predicate must mirror the survivor ORDER BY exactly:
    // `timestamp < ts OR (timestamp = ts AND id < id)`. A bare `id < oldestKeptId`
    // silently assumes ids rise with timestamps. They normally do — both write
    // paths stamp Date.now() at insert — but a backwards clock step (NTP) breaks
    // it, and then a row with a HIGH id and an OLD timestamp falls out of the
    // survivor set while escaping the delete, so the log grows past its cap.
    // Measured: with one such row, a trim to 3 left 4.
    //
    // Note the failure is over-RETENTION, not data loss: the reverse case (a low
    // id with a NEW timestamp, which would delete a row that should survive)
    // cannot arise while timestamps are assigned at insert.
    await this.db
      .delete(meshcorePacketLog)
      .where(and(
        eq(meshcorePacketLog.sourceId, sourceId),
        or(
          lt(meshcorePacketLog.timestamp, oldestKeptTs),
          and(eq(meshcorePacketLog.timestamp, oldestKeptTs), lt(meshcorePacketLog.id, oldestKeptId)),
        ),
      ));
    return total - survivors.length;
  }

  /**
   * Distinct source ids currently present in the packet log (for per-source
   * retention trimming).
   */
  async getPacketLogSourceIds(): Promise<string[]> {
    const { meshcorePacketLog } = this.tables;
    const rows = await this.db
      .selectDistinct({ sourceId: meshcorePacketLog.sourceId })
      .from(meshcorePacketLog);
    return rows.map((r: { sourceId: string }) => r.sourceId).filter(Boolean);
  }

  /**
   * Delete all packet-log rows, optionally scoped to one source.
   * Returns the number of rows removed.
   */
  async deleteAllPackets(sourceId?: string): Promise<number> {
    const { meshcorePacketLog } = this.tables;
    const count = await this.getPacketCount({ sourceId });
    if (sourceId) {
      await this.db.delete(meshcorePacketLog).where(eq(meshcorePacketLog.sourceId, sourceId));
    } else {
      await this.db.delete(meshcorePacketLog);
    }
    return count;
  }

  // ============ Position History (#3852) ============

  /**
   * Two coordinates are "the same fix" when they agree within ~1e-6° (≈0.1 m).
   * Below this, the difference is GPS jitter, not movement, so we don't record
   * a new trail point. Above it, the node moved enough to be worth a point.
   */
  private static readonly POSITION_EPSILON = 1e-6;

  /**
   * Insert a position-history point if `node` carries a valid GPS fix that
   * moved relative to `existing`. Best-effort and side-effect-only: a failure
   * here must never break a node upsert, so errors are swallowed (the row that
   * matters — the node's current position — is written by the caller).
   */
  private async recordPositionHistoryIfMoved(
    node: Partial<DbMeshCoreNode> & { publicKey: string },
    existing: DbMeshCoreNode | null,
    sourceId: string,
    now: number,
  ): Promise<void> {
    const lat = node.latitude;
    const lon = node.longitude;
    // Only a complete, finite, non-null-island fix is a real position.
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) {
      return;
    }
    if (lat === 0 && lon === 0) return;

    // Dedup against the stored position: skip when the node hasn't moved.
    if (
      existing &&
      typeof existing.latitude === 'number' &&
      typeof existing.longitude === 'number' &&
      Math.abs(existing.latitude - lat) < MeshCoreRepository.POSITION_EPSILON &&
      Math.abs(existing.longitude - lon) < MeshCoreRepository.POSITION_EPSILON
    ) {
      return;
    }

    try {
      // Prefer the node's reported lastHeard as the fix time; fall back to now.
      const timestamp = typeof node.lastHeard === 'number' && node.lastHeard > 0 ? node.lastHeard : now;
      await this.insertPositionHistory({
        sourceId,
        publicKey: node.publicKey,
        latitude: lat,
        longitude: lon,
        altitude: typeof node.altitude === 'number' ? node.altitude : null,
        timestamp,
        createdAt: now,
      });
    } catch {
      // Never let trail logging break a node upsert.
    }
  }

  /**
   * Insert one position-history row. `sourceId` is required so every row is
   * stamped with its owning source.
   */
  async insertPositionHistory(point: DbMeshCorePositionHistory): Promise<void> {
    if (!point.sourceId) {
      throw new Error('MeshCoreRepository.insertPositionHistory requires a sourceId');
    }
    const { meshcorePositionHistory } = this.tables;
    await this.db.insert(meshcorePositionHistory).values(point);
  }

  /**
   * Position-history points for one node, oldest-first (for trail rendering).
   * `since` (ms) bounds the window; omit for all retained points.
   */
  async getPositionHistory(
    sourceId: string,
    publicKey: string,
    since?: number,
  ): Promise<DbMeshCorePositionHistory[]> {
    const { meshcorePositionHistory } = this.tables;
    const conditions: SQL[] = [
      eq(meshcorePositionHistory.sourceId, sourceId),
      eq(meshcorePositionHistory.publicKey, publicKey),
    ];
    if (typeof since === 'number') {
      conditions.push(gte(meshcorePositionHistory.timestamp, since));
    }
    const result = await this.db
      .select()
      .from(meshcorePositionHistory)
      .where(and(...conditions))
      .orderBy(meshcorePositionHistory.timestamp);
    return this.normalizeBigInts(result) as unknown as DbMeshCorePositionHistory[];
  }

  /**
   * Delete position-history rows older than a timestamp (ms). Returns the
   * number of rows removed. Used by the retention sweep.
   */
  async deletePositionHistoryOlderThan(timestamp: number, sourceId?: string): Promise<number> {
    const { meshcorePositionHistory } = this.tables;
    const conditions: SQL[] = [lt(meshcorePositionHistory.timestamp, timestamp)];
    if (sourceId) {
      conditions.push(eq(meshcorePositionHistory.sourceId, sourceId));
    }
    const result = await this.db.delete(meshcorePositionHistory).where(and(...conditions));
    return this.getAffectedRows(result);
  }

  /**
   * Delete all position-history rows, optionally scoped to one source.
   * Returns the number of rows removed.
   */
  async deleteAllPositionHistory(sourceId?: string): Promise<number> {
    const { meshcorePositionHistory } = this.tables;
    const result = sourceId
      ? await this.db.delete(meshcorePositionHistory).where(eq(meshcorePositionHistory.sourceId, sourceId))
      : await this.db.delete(meshcorePositionHistory);
    return this.getAffectedRows(result);
  }

  // ============ Contact graph samples (#6262 WP2) ============
  // Read-side adapter for the shared Smart Hops / Link Quality / Signal Trend
  // endpoints. Direct messages we received from one contact, per source.

  /**
   * Relay chains this source's radio heard (#6634 path suggester): received
   * messages that carried a route, plus our own radio's packet-log rows with
   * relay hops. Newest first, each list capped at `limit`. Uses `createdAt`
   * (our clock), not the sender's `timestamp`. `sourceId` is required.
   */
  async getHeardRouteSamples(
    sourceId: string,
    sinceMs: number,
    limit: number,
  ): Promise<{
    messages: Array<{ fromPublicKey: string; fromName: string | null; routePath: string; snr: number | null; heardAt: number }>;
    packets: Array<{ senderPubKey: string | null; pathHops: string; snr: number | null; heardAt: number }>;
  }> {
    if (!sourceId) throw new Error('getHeardRouteSamples requires a sourceId');
    const { meshcoreMessages, meshcorePacketLog } = this.tables;
    const msgRows = await this.db
      .select({
        fromPublicKey: meshcoreMessages.fromPublicKey,
        fromName: meshcoreMessages.fromName,
        routePath: meshcoreMessages.routePath,
        snr: meshcoreMessages.snr,
        createdAt: meshcoreMessages.createdAt,
      })
      .from(meshcoreMessages)
      .where(and(
        eq(meshcoreMessages.sourceId, sourceId),
        isNotNull(meshcoreMessages.routePath),
        ne(meshcoreMessages.routePath, ''),
        gte(meshcoreMessages.createdAt, sinceMs),
      ))
      .orderBy(desc(meshcoreMessages.createdAt))
      .limit(limit);
    const pktRows = await this.db
      .select({
        senderPubKey: meshcorePacketLog.senderPubKey,
        pathHops: meshcorePacketLog.pathHops,
        snr: meshcorePacketLog.snr,
        timestamp: meshcorePacketLog.timestamp,
      })
      .from(meshcorePacketLog)
      .where(and(
        eq(meshcorePacketLog.sourceId, sourceId),
        isNull(meshcorePacketLog.observerId),
        isNotNull(meshcorePacketLog.pathHops),
        ne(meshcorePacketLog.pathHops, ''),
        gte(meshcorePacketLog.timestamp, sinceMs),
      ))
      .orderBy(desc(meshcorePacketLog.timestamp))
      .limit(limit);
    return {
      messages: msgRows.map((r: { fromPublicKey: string; fromName: string | null; routePath: string | null; snr: number | null; createdAt: number | bigint }) => ({
        fromPublicKey: String(r.fromPublicKey),
        fromName: r.fromName == null ? null : String(r.fromName),
        routePath: String(r.routePath),
        snr: r.snr == null ? null : Number(r.snr),
        heardAt: Number(r.createdAt),
      })),
      packets: pktRows.map((r: { senderPubKey: string | null; pathHops: string | null; snr: number | null; timestamp: number | bigint }) => ({
        senderPubKey: r.senderPubKey == null ? null : String(r.senderPubKey),
        pathHops: String(r.pathHops),
        snr: r.snr == null ? null : Number(r.snr),
        heardAt: Number(r.timestamp),
      })),
    };
  }

  /**
   * Hop-count samples (ms timestamps, ascending) for messages received from a
   * contact. `sourceId` is required: a read without it would pool sources.
   */
  async getContactHopSamples(
    sourceId: string,
    publicKey: string,
    since: number,
    limit: number = 50000
  ): Promise<Array<{ timestamp: number; value: number }>> {
    if (!sourceId) throw new Error('getContactHopSamples requires a sourceId');
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select({ timestamp: meshcoreMessages.timestamp, hopCount: meshcoreMessages.hopCount })
      .from(meshcoreMessages)
      .where(
        and(
          eq(meshcoreMessages.sourceId, sourceId),
          eq(meshcoreMessages.fromPublicKey, publicKey),
          isNotNull(meshcoreMessages.hopCount),
          isNull(meshcoreMessages.reactionEmoji),
          gte(meshcoreMessages.timestamp, since)
        )
      )
      .orderBy(meshcoreMessages.timestamp)
      .limit(limit);
    return rows.map((r: { timestamp: number | bigint; hopCount: number | null }) => ({
      timestamp: Number(r.timestamp),
      value: Number(r.hopCount),
    }));
  }

  /**
   * Signal samples (Q1: how well we hear this contact) from direct messages we
   * received from it: `snr` and `rssi`, ms timestamps. Most recent first,
   * capped. `sourceId` is required.
   */
  async getContactSignalSamples(
    sourceId: string,
    publicKey: string,
    since: number,
    limit: number = 20000
  ): Promise<Array<{ timestamp: number; snr: number | null; rssi: number | null }>> {
    if (!sourceId) throw new Error('getContactSignalSamples requires a sourceId');
    const { meshcoreMessages } = this.tables;
    const rows = await this.db
      .select({
        timestamp: meshcoreMessages.timestamp,
        snr: meshcoreMessages.snr,
        rssi: meshcoreMessages.rssi,
      })
      .from(meshcoreMessages)
      .where(
        and(
          eq(meshcoreMessages.sourceId, sourceId),
          eq(meshcoreMessages.fromPublicKey, publicKey),
          isNull(meshcoreMessages.reactionEmoji),
          gte(meshcoreMessages.timestamp, since),
          or(isNotNull(meshcoreMessages.snr), isNotNull(meshcoreMessages.rssi))
        )
      )
      .orderBy(desc(meshcoreMessages.timestamp))
      .limit(limit);
    return rows.map((r: { timestamp: number | bigint; snr: number | null; rssi: number | null }) => ({
      timestamp: Number(r.timestamp),
      snr: r.snr === null || r.snr === undefined ? null : Number(r.snr),
      rssi: r.rssi === null || r.rssi === undefined ? null : Number(r.rssi),
    }));
  }
}
