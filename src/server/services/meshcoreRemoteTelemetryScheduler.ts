/**
 * MeshCore Remote-Telemetry Scheduler — periodic `req_telemetry_sync` for
 * each opt-in node across every connected source.
 *
 * Unlike `MeshCoreTelemetryPoller` (which only touches the locally-attached
 * companion), this scheduler PUTS PACKETS ON THE AIR. Throttling is
 * non-negotiable:
 *
 *   - Per-node cadence: `telemetryIntervalMinutes` from `meshcore_nodes`.
 *   - Per-source minimum: `MIN_INTERVAL_BETWEEN_REQUESTS_MS` (60s) between
 *     any two scheduled telemetry requests on the same manager — enforced
 *     via the shared `MeshCoreManager.lastMeshTxAt` primitive so future
 *     scheduled mesh-ops on the same source (auto-traceroute, etc.)
 *     coordinate against the same field without each owning their own
 *     bookkeeping.
 *   - Per-tick budget: at most one request per manager per tick.
 *
 * Tick cadence defaults to 30s (the scheduler can't physically do better
 * than the global minimum, but a shorter tick lets a newly-eligible node
 * get serviced sooner than waiting a full minute). Configurable via
 * `MESHCORE_REMOTE_TELEMETRY_TICK_MS`.
 */
import { logger } from '../../utils/logger.js';
import { dataEventEmitter } from './dataEventEmitter.js';
import type { DbTelemetry } from '../../services/database.js';
import type { DbMeshCoreNode } from '../../db/repositories/meshcore.js';
import type {
  MeshCoreManager,
  MeshCoreStatus,
  MeshCoreTelemetryRecord,
} from '../meshcoreManager.js';
import type { SourceManagerRegistry } from '../sourceManagerRegistry.js';
import { isMeshCoreManager } from '../sourceManagerTypes.js';
import { MC_TELEMETRY_PREFIX, nodeNumFromPubkey } from './meshcoreTelemetryPoller.js';
import { isBogusPosition } from '../../utils/nullIsland.js';
import { detectMeshCoreReboot, detectMeshCorePowerChange } from './meshcoreDeviceHealth.js';

/**
 * `adv_type` values for MeshCore contacts. Matches the `MeshCoreDeviceType`
 * enum (companion=1, repeater=2, room=3) but kept as a local literal-union
 * to avoid importing the enum just for the integer comparison.
 *
 * Repeater and Room Server targets get the path-#1 (`SendStatusReq`)
 * treatment plus a best-effort guest-login before path-#3 (LPP); other
 * advTypes use path #3 only.
 */
const REPEATER_ADV_TYPES = new Set<number>([2, 3]);

/** Cayenne-LPP type id for GPS/GNSS position records (lat/lon/alt object). */
const LPP_GPS_TYPE = 136;

/** Database surface the scheduler depends on (kept thin for testability). */
export interface RemoteTelemetrySchedulerDatabase {
  meshcore: {
    getTelemetryEnabledNodes: (sourceId: string) => Promise<DbMeshCoreNode[]>;
    markTelemetryRequested: (sourceId: string, publicKey: string, when?: number) => Promise<void>;
    // Retry-burst / cooldown persistence (#6033). Optional only so the many
    // minimal test doubles keep compiling; `databaseService.meshcore` always
    // provides them in production.
    markTelemetrySuccess?: (sourceId: string, publicKey: string, when?: number) => Promise<void>;
    setTelemetryRetryState?: (
      sourceId: string,
      publicKey: string,
      state: { missCount: number; cooldownUntil: number | null },
      when?: number,
    ) => Promise<void>;
    upsertNode: (node: Partial<DbMeshCoreNode> & { publicKey: string }, sourceId: string) => Promise<unknown>;
    markHeard: (sourceId: string, publicKey: string, heardAtMs: number) => Promise<void>;
  };
  /**
   * Per-source settings reader (#6033). Optional so existing tests that
   * construct a minimal database keep working — absent → approved defaults.
   */
  settings?: {
    getSettingForSource: (sourceId: string | null | undefined, key: string) => Promise<string | null>;
  };
  telemetry: {
    insertTelemetryBatch: (rows: DbTelemetry[], sourceId?: string) => Promise<number>;
    // Optional: used for reboot detection (#4558 follow-up). Absent → no reboot
    // fires. Minimal return shape so both DbTelemetry flavours satisfy it.
    getLatestTelemetryForType?: (
      nodeId: string,
      telemetryType: string,
      sourceId?: string,
    ) => Promise<{ value: number } | null>;
  };
}

/** Minimum spacing between scheduled telemetry requests on the same source (ms). */
export const MIN_INTERVAL_BETWEEN_REQUESTS_MS = 60_000;

/** Default scheduler tick (ms); always >= 1s, clamped on parse. */
export const DEFAULT_TICK_MS = 30_000;
const MIN_TICK_MS = 1_000;

/** Sanity ceiling on the per-node interval the UI can set, in minutes. */
export const MAX_INTERVAL_MINUTES = 24 * 60;

// Retry-burst / cooldown policy (#6033). Defined in a dependency-free module
// shared with the Meshtastic remote-LocalStats scheduler; re-exported here so
// existing importers (and this file's tests) keep their import site.
export {
  DEFAULT_RETRY_DELAY_SECONDS,
  DEFAULT_RETRY_MAX_ATTEMPTS,
  DEFAULT_RETRY_COOLDOWN_MINUTES,
  RETRY_DELAY_SETTING_KEY,
  RETRY_MAX_ATTEMPTS_SETTING_KEY,
  RETRY_COOLDOWN_SETTING_KEY,
  DEFAULT_RETRY_CONFIG,
  resolveRetryConfig,
} from './telemetryRetryPolicy.js';
import {
  DEFAULT_RETRY_CONFIG,
  resolveRetryConfig,
  nextRetryState,
  RETRY_DELAY_SETTING_KEY,
  RETRY_MAX_ATTEMPTS_SETTING_KEY,
  RETRY_COOLDOWN_SETTING_KEY,
  type TelemetryRetryConfig,
} from './telemetryRetryPolicy.js';
export type { TelemetryRetryConfig } from './telemetryRetryPolicy.js';

export interface MeshCoreRemoteTelemetrySchedulerOptions {
  registry: SourceManagerRegistry;
  database: RemoteTelemetrySchedulerDatabase;
  /** Override the env-derived tick (tests). */
  tickMs?: number;
  /** Override the inter-request minimum (tests). */
  minIntervalMs?: number;
  /** Inject a clock for tests. */
  now?: () => number;
}

export function resolveTickMs(envValue: string | undefined): number {
  if (!envValue) return DEFAULT_TICK_MS;
  const parsed = parseInt(envValue, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TICK_MS;
  return Math.max(parsed, MIN_TICK_MS);
}

/**
 * Map Cayenne-LPP type ids → `telemetry.telemetryType` strings the rest
 * of MeshMonitor already knows how to graph. Anything missing falls
 * back to `mc_lpp_<type>` so the row still lands in the DB rather than
 * being silently dropped.
 *
 * Keeping this map small + explicit beats decoding the python lib's
 * naming on the fly: each entry is something the UI's telemetry
 * formatter already labels.
 */
const LPP_TYPE_NAMES: Record<number, { type: string; unit?: string }> = {
  2: { type: 'analog_input' },
  3: { type: 'analog_output' },
  101: { type: 'illuminance', unit: 'lux' },
  102: { type: 'presence' },
  103: { type: 'temperature', unit: '°C' },
  104: { type: 'humidity', unit: '%' },
  115: { type: 'barometer', unit: 'hPa' },
  116: { type: 'battery_volts', unit: 'V' },
  117: { type: 'current', unit: 'A' },
  118: { type: 'frequency', unit: 'Hz' },
  120: { type: 'percentage', unit: '%' },
  121: { type: 'altitude', unit: 'm' },
  122: { type: 'load', unit: 'kg' },
  125: { type: 'concentration', unit: 'ppm' },
  128: { type: 'power', unit: 'W' },
  130: { type: 'distance', unit: 'm' },
  // LPP energy is u32 in 0.001 kWh steps; parseCayenneLpp divides by 1000, so kWh.
  131: { type: 'energy', unit: 'kWh' },
  133: { type: 'time', unit: 's' },
};

/**
 * Is a node currently inside a retry burst (#6033)? A burst runs while the
 * consecutive-miss count is in `[1, maxAttempts)` and no cooldown is active;
 * during it the eligibility gate is the short `retryDelayMs` instead of the
 * full per-node interval. At `maxAttempts` the scheduler converts the burst
 * into a cooldown and resets the counter, so a stored count never sits at or
 * above the cap.
 */
export function isInRetryBurst(
  node: DbMeshCoreNode,
  now: number,
  retry: TelemetryRetryConfig = DEFAULT_RETRY_CONFIG,
): boolean {
  const cooldownUntil = node.telemetryCooldownUntil ?? 0;
  if (cooldownUntil > now) return false;
  const misses = node.telemetryMissCount ?? 0;
  return misses > 0 && misses < retry.maxAttempts;
}

/**
 * Decide whether a node is currently eligible for a fresh telemetry
 * request. Pure function, exported for the unit test.
 *
 * Retry-aware (#6033): a node in an active cooldown is never eligible; a node
 * in a retry burst is eligible once `retryDelayMs` has passed since the last
 * request (not the full interval); otherwise the normal per-node interval
 * applies. The cooldown and the interval are BOTH required even on the normal
 * path, so airtime never exceeds today's ceiling.
 */
export function isNodeEligible(
  node: DbMeshCoreNode,
  now: number,
  retry: TelemetryRetryConfig = DEFAULT_RETRY_CONFIG,
): boolean {
  if (!node.telemetryEnabled) return false;
  const interval = node.telemetryIntervalMinutes;
  if (interval === null || interval === undefined || interval <= 0) return false;
  const cooldownUntil = node.telemetryCooldownUntil ?? 0;
  if (cooldownUntil > now) return false;
  const last = node.lastTelemetryRequestAt ?? 0;
  const overdueBy = now - last;
  if (isInRetryBurst(node, now, retry)) {
    return overdueBy >= retry.retryDelayMs;
  }
  return overdueBy >= interval * 60_000;
}

/**
 * Pick the target node for this tick, or undefined if none is eligible.
 *
 * Due normal-interval nodes take PRIORITY over retry-burst nodes (#6033) so a
 * flapping multi-hop node can never starve nodes that are simply due. Within
 * the chosen pool the most-overdue node wins, with a stable publicKey
 * tiebreaker so two nodes that came due in the same tick don't ping-pong.
 */
export function pickMostOverdue(
  nodes: DbMeshCoreNode[],
  now: number,
  retry: TelemetryRetryConfig = DEFAULT_RETRY_CONFIG,
): DbMeshCoreNode | undefined {
  const eligible = nodes.filter((n) => isNodeEligible(n, now, retry));
  if (eligible.length === 0) return undefined;
  const normalDue = eligible.filter((n) => !isInRetryBurst(n, now, retry));
  const pool = normalDue.length > 0 ? normalDue : eligible;
  pool.sort((a, b) => {
    const aOver = now - (a.lastTelemetryRequestAt ?? 0);
    const bOver = now - (b.lastTelemetryRequestAt ?? 0);
    if (aOver !== bOver) return bOver - aOver;
    return a.publicKey.localeCompare(b.publicKey);
  });
  return pool[0];
}

/**
 * Convert a Cayenne-LPP record from the bridge into a DbTelemetry row.
 * Multi-component values (gps, accelerometer, colour) explode into one
 * row per axis with a `_<axis>` suffix. Anything we can't reduce to a
 * finite number is dropped — the alternative is poisoning the
 * telemetry table with NaN.
 */
export function recordToTelemetryRows(
  record: MeshCoreTelemetryRecord,
  nodeId: string,
  nodeNum: number,
  timestamp: number,
): DbTelemetry[] {
  if (record.type === null || record.type === undefined) return [];
  const naming = LPP_TYPE_NAMES[record.type] ?? { type: `lpp_${record.type}` };
  // Cayenne-LPP responses can carry several records of the same `type` under
  // different `channel` bytes (e.g. battery on ch1=main, ch2=solar). Encode
  // the channel into the telemetry-type string so each lands as a distinct
  // chart instead of clobbering its peers. See issue #3139.
  const channelSuffix = `_ch${record.channel}`;
  const baseType = `${MC_TELEMETRY_PREFIX}${naming.type}${channelSuffix}`;
  const out: DbTelemetry[] = [];

  // NOTE: we deliberately do NOT write `record.channel` into the row's
  // `channel` column — that column is for the *mesh* channel the packet
  // rode on (used by `maskTelemetryByChannel` for per-channel permission
  // filtering, see src/server/utils/nodeEnhancer.ts). LPP's `channel` is a
  // within-packet sensor-instance discriminator, an entirely different
  // concept. Mixing the two would cause permission filtering to deny
  // access to LPP channel 2/3/4 readings on private mesh channels.
  const pushScalar = (typeName: string, raw: unknown, unit?: string) => {
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(num)) return;
    out.push({
      nodeId,
      nodeNum,
      telemetryType: typeName,
      value: num,
      unit,
      timestamp,
      createdAt: timestamp,
    });
  };

  const value = record.value;
  if (value === null || value === undefined) return [];
  if (typeof value === 'number') {
    pushScalar(baseType, value, naming.unit);
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      pushScalar(`${baseType}_${i}`, value[i], naming.unit);
    }
  } else if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      pushScalar(`${baseType}_${k}`, v, naming.unit);
    }
  } else if (typeof value === 'string') {
    pushScalar(baseType, value, naming.unit);
  }
  return out;
}

/**
 * Map a `MeshCoreStatus` (returned by `SendStatusReq` / `getStatus(pubkey)`)
 * into telemetry rows under the `mc_status_*` namespace. Battery is
 * normalised from mV → V to match the LPP `battery_volts` convention so
 * the UI's existing battery graph picks it up. Counter fields are written
 * raw (no derivation) so a future renderer can do its own deltas.
 *
 * Fields the firmware reports as 0/undefined are still emitted as zero
 * rather than dropped — uptime starting at 0 is meaningful, and a
 * Companion target that doesn't ship these counters simply omits them
 * (the manager's `requestNodeStatus` decoder leaves the field undefined).
 *
 * Exported for the unit test.
 */
export interface StatusFieldDef {
  source: keyof MeshCoreStatus;
  telemetryType: string;
  unit?: string;
  transform?: (v: number) => number;
}

export const STATUS_FIELD_MAP: readonly StatusFieldDef[] = [
  { source: 'batteryMv', telemetryType: 'battery_volts', unit: 'V', transform: (v) => v / 1000 },
  { source: 'uptimeSecs', telemetryType: 'uptime_secs', unit: 's' },
  { source: 'queueLen', telemetryType: 'queue_len' },
  { source: 'noiseFloor', telemetryType: 'noise_floor', unit: 'dB' },
  { source: 'lastRssi', telemetryType: 'last_rssi', unit: 'dBm' },
  { source: 'lastSnr', telemetryType: 'last_snr', unit: 'dB' },
  { source: 'packetsRecv', telemetryType: 'packets_recv' },
  { source: 'packetsSent', telemetryType: 'packets_sent' },
  { source: 'airTimeSecs', telemetryType: 'air_time_secs', unit: 's' },
  { source: 'sentFlood', telemetryType: 'sent_flood' },
  { source: 'sentDirect', telemetryType: 'sent_direct' },
  { source: 'recvFlood', telemetryType: 'recv_flood' },
  { source: 'recvDirect', telemetryType: 'recv_direct' },
  { source: 'errors', telemetryType: 'errors' },
  { source: 'directDups', telemetryType: 'direct_dups' },
  { source: 'floodDups', telemetryType: 'flood_dups' },
  // Added to RepeaterStats by firmware v1.8 / v1.12 respectively; only decoded
  // by meshcore.js from upstream PR #37 onwards (#5125). Absent on older
  // firmware, in which case statusToTelemetryRows skips the row.
  { source: 'rxAirTimeSecs', telemetryType: 'rx_air_time_secs', unit: 's' },
  { source: 'recvErrors', telemetryType: 'recv_errors' },
];

export function statusToTelemetryRows(
  status: MeshCoreStatus,
  nodeId: string,
  nodeNum: number,
  timestamp: number,
): DbTelemetry[] {
  const out: DbTelemetry[] = [];
  for (const def of STATUS_FIELD_MAP) {
    const raw = status[def.source];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const value = def.transform ? def.transform(raw) : raw;
    if (!Number.isFinite(value)) continue;
    out.push({
      nodeId,
      nodeNum,
      telemetryType: `${MC_TELEMETRY_PREFIX}status_${def.telemetryType}`,
      value,
      unit: def.unit,
      timestamp,
      createdAt: timestamp,
    });
  }
  return out;
}

export class MeshCoreRemoteTelemetryScheduler {
  private readonly registry: SourceManagerRegistry;
  private readonly database: RemoteTelemetrySchedulerDatabase;
  private readonly tickMs: number;
  private readonly minIntervalMs: number;
  private readonly nowFn: () => number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(opts: MeshCoreRemoteTelemetrySchedulerOptions) {
    this.registry = opts.registry;
    this.database = opts.database;
    this.tickMs = opts.tickMs ?? resolveTickMs(process.env.MESHCORE_REMOTE_TELEMETRY_TICK_MS);
    this.minIntervalMs = opts.minIntervalMs ?? MIN_INTERVAL_BETWEEN_REQUESTS_MS;
    this.nowFn = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    logger.info(
      `[MeshCoreRemoteTelem] Scheduler starting (tick=${Math.round(this.tickMs / 1000)}s, ` +
        `min-interval=${Math.round(this.minIntervalMs / 1000)}s)`,
    );
    this.timer = setInterval(() => {
      this.tick().catch((err) => logger.error('[MeshCoreRemoteTelem] Unhandled tick error:', err));
    }, this.tickMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * One tick. Visible for tests. Walks every registered manager and
   * issues at most one telemetry request per source, gated by both
   * the in-DB per-node cadence and the per-manager 60s minimum.
   */
  async tick(): Promise<void> {
    if (this.running) {
      logger.debug('[MeshCoreRemoteTelem] Previous tick still running, skipping');
      return;
    }
    this.running = true;
    try {
      const managers = this.registry.getAllManagers().filter(isMeshCoreManager);
      for (const manager of managers) {
        try {
          await this.tickOneManager(manager);
        } catch (err) {
          logger.warn(`[MeshCoreRemoteTelem:${manager.sourceId}] Tick failed:`, err);
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Process a single manager. Visible for tests. */
  async tickOneManager(manager: MeshCoreManager): Promise<void> {
    if (!manager.isConnected()) return;
    // Receive-only (#4547): first statement after the connectivity check,
    // before any guarded send primitive (requestNodeStatus/ensureGuestLogin/
    // requestRemoteTelemetry). requestRemoteTelemetry has no local try/catch
    // and would otherwise rely on tick()'s per-manager catch two layers up —
    // this skip keeps it from ever getting there.
    if (manager.isReceiveOnly()) {
      logger.debug(`[MeshCoreRemoteTelem:${manager.sourceId}] Skipping - receive-only mode`);
      return;
    }

    const now = this.nowFn();
    const sinceLastTx = now - manager.getLastMeshTxAt();
    if (manager.getLastMeshTxAt() > 0 && sinceLastTx < this.minIntervalMs) {
      logger.debug(
        `[MeshCoreRemoteTelem:${manager.sourceId}] Throttled — last mesh tx was ${Math.round(sinceLastTx / 1000)}s ago`,
      );
      return;
    }

    // A manual action is queued for the next slot (#6493): give way.
    if (manager.hasManualMeshReservation()) {
      logger.debug(`[MeshCoreRemoteTelem:${manager.sourceId}] Skipping - manual action waiting for the slot`);
      return;
    }

    const nodes = await this.database.meshcore.getTelemetryEnabledNodes(manager.sourceId);
    if (nodes.length === 0) return;

    const retry = await this.resolveRetryConfig(manager.sourceId);
    let target = pickMostOverdue(nodes, now, retry);
    if (!target) return;
    // #6748: a target with no known path floods, and floods share a daily
    // budget. When it is spent, poll only targets reachable direct.
    if (!manager.hasKnownOutPath(target.publicKey) && (await manager.getAutoFloodBudgetRemaining(now)) <= 0) {
      manager.noteAutoFloodSkip('budget', now);
      logger.debug(`[MeshCoreRemoteTelem:${manager.sourceId}] Daily flood budget spent; skipping targets with no known path`);
      target = pickMostOverdue(nodes.filter((n) => manager.hasKnownOutPath(n.publicKey)), now, retry);
      if (!target) return;
    }

    const isRepeaterLike = typeof target.advType === 'number' && REPEATER_ADV_TYPES.has(target.advType);
    const keyShort = target.publicKey.substring(0, 16);
    logger.debug(
      `[MeshCoreRemoteTelem:${manager.sourceId}] Requesting telemetry from ${keyShort}… (${isRepeaterLike ? 'repeater: status + LPP' : 'companion: LPP'})`,
    );

    // Stamp the request time BEFORE issuing — preserves fair rotation
    // when several nodes share the same overdue-by, so a slow / failing
    // node doesn't starve its peers on subsequent ticks. The manager
    // also bumps its own `lastMeshTxAt` inside `requestRemoteTelemetry`
    // on success; we pre-bump here so the per-source 60s gate applies
    // regardless of which sub-call returns first.
    // Claim the slot atomically BEFORE marking: a reservation may have
    // appeared during the awaits above, and a skipped tick must change
    // neither rotation nor the stored request time (#6493).
    if (!manager.tryClaimMeshTxSlot(now, this.minIntervalMs)) return;
    // #6748: claim every flood packet of this poll up front when it floods
    // (no known path): a repeater sends status + LPP, plus a guest login
    // when no session is open; a companion sends LPP only.
    const floodPackets = 1 + (isRepeaterLike ? 1 : 0) + (isRepeaterLike && !manager.hasGuestSession(target.publicKey) ? 1 : 0);
    if (!(await manager.claimAutomaticFloodSlot(target.publicKey, 'telemetry', floodPackets, now)).allowed) return;
    await this.database.meshcore.markTelemetryRequested(manager.sourceId, target.publicKey, now);

    // For repeater-like targets, request both the status blob and LPP;
    // companions only ship LPP. Throttle/stamp bookkeeping is owned here
    // (above); the actual request → convert → insert is shared with the
    // manual-poll routes via requestTelemetryForNode.
    const result = await this.requestTelemetryForNode(manager, target, {
      includeStatus: isRepeaterLike,
      includeLpp: true,
    });

    // Retry-burst / cooldown accounting (#6033). A poll that wrote rows is a
    // success → reset the counter and lift any cooldown. An empty/timeout
    // result is a miss → bump the counter; once it reaches the attempt cap,
    // convert the burst into a cooldown and reset the counter so the node
    // rejoins the normal interval afterwards. All of this is persisted to the
    // DB, so a settings save or a restart neither re-arms nor clears it.
    try {
      if (result.written > 0) {
        await this.database.meshcore.markTelemetrySuccess?.(manager.sourceId, target.publicKey, now);
      } else {
        const next = nextRetryState({ missCount: target.telemetryMissCount }, 'miss', now, retry);
        await this.database.meshcore.setTelemetryRetryState?.(
          manager.sourceId,
          target.publicKey,
          next,
          now,
        );
        if (next.cooldownUntil !== null) {
          logger.debug(
            `[MeshCoreRemoteTelem:${manager.sourceId}] ${keyShort}… hit the miss cap — cooling down ${Math.round(retry.cooldownMs / 60_000)}min`,
          );
        } else {
          logger.debug(
            `[MeshCoreRemoteTelem:${manager.sourceId}] ${keyShort}… miss ${next.missCount}/${retry.maxAttempts} — retry eligible in ${Math.round(retry.retryDelayMs / 1000)}s`,
          );
        }
      }
    } catch (err) {
      logger.warn(
        `[MeshCoreRemoteTelem:${manager.sourceId}] Failed to persist retry state for ${keyShort}…:`,
        err,
      );
    }
  }

  /**
   * Read the per-source retry policy (#6033), defaulting to the approved
   * 90s / 5 / 30m. Read with the PER-SOURCE key via `getSettingForSource`
   * (#5080) — the bare key would hand a job a null and silently use defaults.
   */
  async resolveRetryConfig(sourceId: string): Promise<TelemetryRetryConfig> {
    const settings = this.database.settings;
    if (!settings) return DEFAULT_RETRY_CONFIG;
    try {
      const [delaySeconds, maxAttempts, cooldownMinutes] = await Promise.all([
        settings.getSettingForSource(sourceId, RETRY_DELAY_SETTING_KEY),
        settings.getSettingForSource(sourceId, RETRY_MAX_ATTEMPTS_SETTING_KEY),
        settings.getSettingForSource(sourceId, RETRY_COOLDOWN_SETTING_KEY),
      ]);
      return resolveRetryConfig({ delaySeconds, maxAttempts, cooldownMinutes });
    } catch (err) {
      logger.warn(`[MeshCoreRemoteTelem:${sourceId}] Failed to read retry settings, using defaults:`, err);
      return DEFAULT_RETRY_CONFIG;
    }
  }

  /**
   * Issue the telemetry request(s) for a single target and persist any
   * resulting rows. Shared by the scheduler tick and the manual-poll
   * routes so both paths use identical request → convert → insert logic.
   *
   * This does NOT enforce the per-source 60s gate or stamp
   * `lastMeshTxAt` / `lastTelemetryRequestAt` — callers own that policy
   * (the scheduler pre-stamps for fair rotation; the manual routes gate
   * and stamp themselves before calling in).
   *
   * @param opts.includeStatus request the `SendStatusReq` stats blob
   *   (path #1). Only meaningful for Repeater / Room Server targets;
   *   companions don't ship these counters.
   * @param opts.includeLpp request `GetTelemetryData` LPP sensor data
   *   (path #3), best-effort guest-login first on repeater-like targets.
   * @returns the number of telemetry rows written and the per-path
   *   source tags (e.g. `['status:16', 'lpp:3']`).
   */
  async requestTelemetryForNode(
    manager: MeshCoreManager,
    target: Pick<DbMeshCoreNode, 'publicKey'> & { advType?: number | null; name?: string | null },
    opts: { includeStatus: boolean; includeLpp: boolean },
  ): Promise<{ written: number; sources: string[] }> {
    const isRepeaterLike =
      typeof target.advType === 'number' && REPEATER_ADV_TYPES.has(target.advType);
    const keyShort = target.publicKey.substring(0, 16);
    const nodeNum = nodeNumFromPubkey(target.publicKey);
    const ts = this.nowFn();
    const rows: DbTelemetry[] = [];
    const sources: string[] = [];
    // A successful status or LPP response is a live round-trip with the
    // node, exactly as much proof of "heard" as a contact advert or a
    // message (meshcoreManager.ts persistContact()/DM handling already
    // bump lastHeard for those). Without this, a node that only ever
    // responds to telemetry polls (no adverts, no messages) never refreshes
    // meshcore_nodes.lastHeard and can be flagged as inactive by
    // inactiveNodeNotificationService while actively answering telemetry
    // requests. See https://github.com/Yeraze/meshmonitor/issues/5131
    let gotResponse = false;

    // Path #1: SendStatusReq → StatusResponse. Works on any reachable
    // Repeater / Room Server with no login required, returns the
    // 16-field operational stats blob (battery, uptime, queue, packet
    // counters, RSSI/SNR, errors). Companion firmware doesn't ship
    // these counters, so the scheduler skips the call there to avoid
    // wasted air time. See https://github.com/Yeraze/meshmonitor/issues/3092.
    if (opts.includeStatus) {
      try {
        const status = await manager.requestNodeStatus(target.publicKey);
        if (status) {
          gotResponse = true;
          // Device Health (#4558 follow-up): detect a reboot from the uptime
          // reading BEFORE the batch insert below, so the "prior" it reads is the
          // last tick's value. DB read only, no packet sent.
          if (typeof status.uptimeSecs === 'number') {
            await detectMeshCoreReboot(
              this.database.telemetry,
              target.publicKey,
              `${MC_TELEMETRY_PREFIX}status_uptime_secs`,
              status.uptimeSecs,
              manager.sourceId,
            );
          }
          // Device Health (#4558 MeshCore parity): detect an external-power
          // transition from the battery voltage BEFORE the batch insert below,
          // so the prior it reads is the last tick's value. The scheduler stores
          // battery as mc_status_battery_volts (VOLTS → scale 1000 to mV);
          // status.batteryMv is already mV. HEURISTIC — a full/charging battery
          // is indistinguishable from wall power.
          if (typeof status.batteryMv === 'number') {
            await detectMeshCorePowerChange(
              this.database.telemetry,
              target.publicKey,
              `${MC_TELEMETRY_PREFIX}status_battery_volts`,
              1000,
              status.batteryMv,
              manager.sourceId,
            );
          }
          const statusRows = statusToTelemetryRows(status, target.publicKey, nodeNum, ts);
          if (statusRows.length > 0) {
            rows.push(...statusRows);
            sources.push(`status:${statusRows.length}`);
          }
          // Persist batteryMv to meshcore_nodes so getLowVoltageNodes() can
          // find it. Without this, batteryMv stays NULL in the table and the
          // low-battery notification service never fires for MeshCore nodes.
          // See https://github.com/Yeraze/meshmonitor/issues/3417
          if (typeof status.batteryMv === 'number' && status.batteryMv > 0) {
            try {
              await this.database.meshcore.upsertNode(
                { publicKey: target.publicKey, batteryMv: status.batteryMv },
                manager.sourceId,
              );
            } catch (err) {
              logger.warn(
                `[MeshCoreRemoteTelem:${manager.sourceId}] Failed to persist batteryMv for ${keyShort}…:`,
                err,
              );
            }
          }
        }
      } catch (err) {
        logger.warn(
          `[MeshCoreRemoteTelem:${manager.sourceId}] requestNodeStatus(${keyShort}…) threw:`,
          err,
        );
      }
    }

    // Path #3: GetTelemetryData binary request → BinaryResponse with a
    // Cayenne-LPP payload. Companion targets are the primary consumer of
    // this path (they're where actual sensors live), and Repeater targets
    // may also expose LPP channels once a guest session is established.
    if (opts.includeLpp) {
      // Best-effort guest-login: empty-password login is the canonical
      // way to unlock LPP `GetTelemetryData` responses on repeaters
      // whose `telemetry_mode_*` is set to `Disabled` for anonymous
      // callers. Tracked in-memory on the manager so we don't re-login
      // every tick. Failure is silently fine — the LPP request below
      // still runs in case the repeater is configured for anonymous
      // access.
      if (isRepeaterLike) {
        try {
          await manager.ensureGuestLogin(target.publicKey);
        } catch (err) {
          logger.debug(
            `[MeshCoreRemoteTelem:${manager.sourceId}] ensureGuestLogin(${keyShort}…) threw:`,
            err,
          );
        }
      }

      const records = await manager.requestRemoteTelemetry(target.publicKey);
      if (records && records.length > 0) {
        gotResponse = true;
        const lppRows: DbTelemetry[] = [];
        for (const rec of records) {
          lppRows.push(...recordToTelemetryRows(rec, target.publicKey, nodeNum, ts));
        }
        if (lppRows.length > 0) {
          rows.push(...lppRows);
          sources.push(`lpp:${lppRows.length}`);
        }

        await this.persistLppPosition(manager, target, records);
      }
    }

    return this.writeRows(manager, target, rows, sources, ts, gotResponse, opts);
  }

  /**
   * Store LPP records a subscribed node pushed (#6695): same rows, GNSS fix,
   * lastHeard stamp and automation events as a polled LPP reply.
   */
  async ingestPushedLpp(
    manager: MeshCoreManager,
    target: Pick<DbMeshCoreNode, 'publicKey'> & { advType?: number | null; name?: string | null },
    records: MeshCoreTelemetryRecord[],
    ts: number = this.nowFn(),
  ): Promise<{ written: number; sources: string[] }> {
    const nodeNum = nodeNumFromPubkey(target.publicKey);
    const rows: DbTelemetry[] = [];
    for (const rec of records) rows.push(...recordToTelemetryRows(rec, target.publicKey, nodeNum, ts));
    await this.persistLppPosition(manager, target, records);
    return this.writeRows(manager, target, rows, rows.length > 0 ? [`push:${rows.length}`] : [], ts, true, {
      includeStatus: false,
      includeLpp: true,
    });
  }

  private async persistLppPosition(
    manager: MeshCoreManager,
    target: Pick<DbMeshCoreNode, 'publicKey'>,
    records: MeshCoreTelemetryRecord[],
  ): Promise<void> {
    const keyShort = target.publicKey.substring(0, 16);
    // Persist GPS position (Cayenne-LPP type 136) to meshcore_nodes so that
    // Contact Details always reflects the latest GNSS fix from a telemetry poll,
    // not just the position carried in the last advert. Mirror of the batteryMv
    // persistence above. Issue: https://github.com/Yeraze/meshmonitor/issues/3861
    const gpsRecord = records.find(
      (r) =>
        r.type === LPP_GPS_TYPE &&
        typeof r.value === 'object' &&
        r.value !== null &&
        !Array.isArray(r.value),
    );
    if (gpsRecord) {
      const gpsVal = gpsRecord.value as Record<string, number>;
      const lat = typeof gpsVal.latitude === 'number' ? gpsVal.latitude : null;
      const lon = typeof gpsVal.longitude === 'number' ? gpsVal.longitude : null;
      if (lat !== null && lon !== null && !isBogusPosition(lat, lon)) {
        try {
          await this.database.meshcore.upsertNode(
            {
              publicKey: target.publicKey,
              latitude: lat,
              longitude: lon,
              // Tag as telemetry-sourced (#3908) so this GNSS fix takes
              // precedence over the static contact/advert position on
              // subsequent writes, instead of being clobbered by it.
              positionSource: 'telemetry',
            },
            manager.sourceId,
          );
        } catch (err) {
          logger.warn(
            `[MeshCoreRemoteTelem:${manager.sourceId}] Failed to persist GPS position for ${keyShort}…:`,
            err,
          );
        }
      }
    }
  }

  private async writeRows(
    manager: MeshCoreManager,
    target: Pick<DbMeshCoreNode, 'publicKey'> & { advType?: number | null; name?: string | null },
    rows: DbTelemetry[],
    sources: string[],
    ts: number,
    gotResponse: boolean,
    opts: { includeStatus: boolean; includeLpp: boolean },
  ): Promise<{ written: number; sources: string[] }> {
    const keyShort = target.publicKey.substring(0, 16);
    if (gotResponse) {
      try {
        // Routed through markHeard so every "we received something" site in
        // the codebase reads the same and shares the monotonic guard (#5131
        // follow-up). #5132 added this stamp via upsertNode; the next contact
        // sync then overwrote it with the firmware's stale advert time, which
        // is why the original report reproduced after that fix.
        await this.database.meshcore.markHeard(manager.sourceId, target.publicKey, ts);
      } catch (err) {
        logger.warn(
          `[MeshCoreRemoteTelem:${manager.sourceId}] Failed to persist lastHeard for ${keyShort}…:`,
          err,
        );
      }
    }

    if (rows.length === 0) {
      // Logged at info so silent-empty results are visible at normal log
      // levels. Operators have no other signal when a repeater's
      // `telemetry_mode_*` is set restrictively.
      const wanted = [opts.includeStatus ? 'status' : null, opts.includeLpp ? 'LPP' : null]
        .filter(Boolean)
        .join(' + ');
      logger.debug(
        `[MeshCoreRemoteTelem:${manager.sourceId}] No telemetry from ${keyShort}… (${wanted} empty/timeout)`,
      );
      return { written: 0, sources };
    }

    try {
      await this.database.telemetry.insertTelemetryBatch(rows, manager.sourceId);
      // Feed trigger.telemetry (#6237). Without this MeshCore readings were
      // stored but never reached the automation engine. The emitted copy uses
      // the canonical metric name so the "Voltage" filter matches.
      for (const row of rows) {
        const telemetryType =
          row.telemetryType === `${MC_TELEMETRY_PREFIX}status_battery_volts` ? 'voltage' : row.telemetryType;
        // #6397: the row's nodeNum is a hash of the key, so carry the contact's
        // identity too, or the automation cannot say which node it fired for.
        dataEventEmitter.emitTelemetry(Number(row.nodeNum), { ...row, telemetryType }, manager.sourceId, {
          meshcorePublicKey: target.publicKey,
          meshcoreName: target.name ?? null,
          meshcoreAdvType: target.advType ?? null,
        });
      }
      logger.debug(
        `[MeshCoreRemoteTelem:${manager.sourceId}] Wrote ${rows.length} telemetry rows for ${keyShort}… (${sources.join(', ')})`,
      );
      return { written: rows.length, sources };
    } catch (err) {
      logger.warn(`[MeshCoreRemoteTelem:${manager.sourceId}] insertTelemetryBatch failed:`, err);
      return { written: 0, sources };
    }
  }
}

/**
 * Module-level singleton handle, mirroring the local-node poller. server.ts
 * constructs the scheduler once at startup and route handlers don't need
 * to reach into it directly — but exposing it via setter/getter keeps the
 * pattern consistent with the local poller and leaves room for routes
 * that want to peek at scheduler state.
 */
let _scheduler: MeshCoreRemoteTelemetryScheduler | null = null;

export function setMeshCoreRemoteTelemetryScheduler(
  scheduler: MeshCoreRemoteTelemetryScheduler | null,
): void {
  _scheduler = scheduler;
}

export function getMeshCoreRemoteTelemetryScheduler(): MeshCoreRemoteTelemetryScheduler | null {
  return _scheduler;
}
