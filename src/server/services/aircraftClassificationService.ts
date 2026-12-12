/**
 * Likely-aircraft classification queue (#5364/#5365 Phase 1 WP2, spec §4.2).
 *
 * A single fire-and-forget, coalescing, single-flight batch queue fed from
 * the three position-write sites (`meshtasticManager.ts` POSITION_APP and
 * NodeInfo, `mqttIngestion.ts` POSITION_APP). `schedule()` never throws and
 * is never awaited by its callers — it just records the (sourceId, nodeNum)
 * key and kicks a drain loop if one isn't already running.
 *
 * The drain loop batches up to `MAX_BATCH` jobs at a time, resolves ground
 * elevation via `ElevationProvider.sample()` (memoised per node so a fixed
 * node is sampled at most once), and writes a classification only when it
 * actually changed. A hung or all-null sample starts a 10-minute provider
 * backoff so an offline DEM source doesn't retry on every packet — see D4.
 *
 * `reclassifySource()` is the D6/D7 silent, no-network recompute run after a
 * settings save. `backfillAll()` is the D11 one-time startup sweep.
 */
import { isLookupOnlySourceId } from '../../db/lookupOnlySourceIds.js';
import { logger } from '../../utils/logger.js';
import databaseService from '../../services/database.js';
import { dataEventEmitter, type NodeAircraftData } from './dataEventEmitter.js';
import { resolveProvider, type ElevationProvider } from './elevationProvider.js';
import { getEffectiveDbNodePosition } from '../utils/nodeEnhancer.js';
import { isBogusPosition } from '../../utils/nullIsland.js';
import { LruCache } from '../utils/lruCache.js';
import type { LatLng } from '../../utils/greatCircle.js';
import {
  AIRCRAFT_EXCLUDED_SOURCE_TYPES,
  classifyAircraft,
  isAircraftTransition,
  normalizeAircraftManualMark,
  normalizeLikelyAircraft,
  parseAircraftSettings,
  type AircraftManualMark,
  type AircraftBasis,
  type AircraftPrevious,
  type AircraftSettings,
} from '../../utils/aircraftClassification.js';
import type { DbNode } from '../../db/types.js';
import type {
  AircraftClassificationWrite,
  AircraftManualMarkWrite,
  AircraftReclassifyRow,
} from '../../db/repositories/nodes.js';

/**
 * Why a job was queued. Only 'position' — a live broadcast position fix —
 * can emit the became-aircraft event. Every other reason is silent, so it
 * never fires automations, ADS-B lookups, or position requests:
 *   - 'replay' (#6045): a replayed/retained position frame, a telemetry
 *     packet, or a NodeInfo-carried position. None is a fresh live
 *     observation, so a stale fix must not pose as a new aircraft sighting.
 *   - 'manual' (#5715): a person set or cleared a mark in the UI.
 *   - 'backfill' (D11): the one-time startup sweep.
 */
export type AircraftClassifyReason = 'position' | 'replay' | 'manual' | 'backfill';
const REASON_PRIORITY: Record<AircraftClassifyReason, number> = { position: 3, manual: 2, replay: 1, backfill: 0 };

/** What a person asked for in Node Details (#5715). */
export type AircraftManualMarkMode = 'not_aircraft' | 'aircraft' | 'clear';
export const AIRCRAFT_MANUAL_MARK_MODES: readonly AircraftManualMarkMode[] = ['not_aircraft', 'aircraft', 'clear'];

export type AircraftManualMarkResult =
  | { ok: true; previousMark: AircraftManualMark | null; anchor: { lat: number; lon: number } | null }
  | { ok: false; status: number; code: string; message: string };

/** A source that carried the node but could not take the all-sources mark (#6046). */
export interface AircraftManualMarkSkip {
  sourceId: string;
  code: string;
  message: string;
}

/** Outcome of an all-sources mark (#6046): the anchor source's own result, plus
 *  which other sources took the mark and which were skipped (and why). */
export type AircraftManualMarkManyResult =
  | {
      ok: true;
      previousMark: AircraftManualMark | null;
      anchor: { lat: number; lon: number } | null;
      applied: string[];
      skipped: AircraftManualMarkSkip[];
    }
  | { ok: false; status: number; code: string; message: string };

/** Max points per `ElevationProvider.sample()` call (spec §4.2). */
export const MAX_BATCH = 100;
/** Backstop against an unbounded queue; overflow drops the new key (logged at most once a minute). */
export const MAX_PENDING = 20_000;
/** `safeFetch` has no timeout (`ssrfGuard.ts`); this race prevents a hung fetch from wedging the single-flight queue (D4). */
export const SAMPLE_TIMEOUT_MS = 15_000;
/** How long an all-null / timed-out / failed sample suppresses further fetches (D4). */
export const PROVIDER_BACKOFF_MS = 10 * 60_000;
/** Max `(sourceId,nodeNum)` ground-elevation memo entries (D5). */
export const GROUND_MEMO_MAX = 20_000;
/** Delay after boot before the one-time silent backfill runs (D11). */
export const BACKFILL_DELAY_MS = 120_000;

/** Non-Meshtastic source types the D11 backfill and reclassify never touch (D2). Lives in the shared util. */
export { AIRCRAFT_EXCLUDED_SOURCE_TYPES };

interface PendingJob {
  sourceId: string;
  nodeNum: number;
  reason: AircraftClassifyReason;
}

interface GroundMemoEntry {
  latE4: number;
  lonE4: number;
  ground: number | null;
}

/** Per-job working state built up across the ground-resolution and classify passes. */
interface JobContext {
  job: PendingJob;
  node: DbNode;
  eff: ReturnType<typeof getEffectiveDbNodePosition>;
  previous: AircraftPrevious;
  settings: AircraftSettings;
  /** Resolved once ground lookup/fetch completes; null when no ground applies (basis msl/unknown). */
  groundElevationM: number | null;
  /** Set when this job needs a DEM sample (moved / never memoised / no memo hit). */
  needsSample: boolean;
  latE4?: number;
  lonE4?: number;
  lat?: number;
  lng?: number;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Phase 2 (D4): the node's "confirmed fixed" anchor, or null when it carries
 * no mark. `aircraftFixedAt` alone is not enough — both coordinates must be
 * finite (PG/MySQL may hand back numeric strings, so coerce).
 */
function fixedAnchorOf(row: {
  aircraftFixedLatitude?: number | string | null;
  aircraftFixedLongitude?: number | string | null;
}): { lat: number; lon: number } | null {
  if (row.aircraftFixedLatitude == null || row.aircraftFixedLongitude == null) return null;
  const lat = Number(row.aircraftFixedLatitude);
  const lon = Number(row.aircraftFixedLongitude);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

function positionOf(eff: { latitude?: number | null; longitude?: number | null }): { lat: number; lon: number } | null {
  return isFiniteNum(eff.latitude) && isFiniteNum(eff.longitude) ? { lat: eff.latitude, lon: eff.longitude } : null;
}

/** The stored fields `recomputeStoredRow` reads, taken from a full node row. */
function toReclassifyRow(n: DbNode): AircraftReclassifyRow {
  return {
    nodeNum: Number(n.nodeNum),
    altitude: n.altitude ?? null,
    groundElevation: n.groundElevation ?? null,
    likelyAircraft: normalizeLikelyAircraft(n.likelyAircraft),
    aircraftBasis: n.aircraftBasis ?? null,
    heightAboveGround: n.heightAboveGround ?? null,
    positionOverrideEnabled: n.positionOverrideEnabled == null ? null : Boolean(n.positionOverrideEnabled),
    latitudeOverride: n.latitudeOverride ?? null,
    longitudeOverride: n.longitudeOverride ?? null,
    altitudeOverride: n.altitudeOverride ?? null,
    latitude: n.latitude ?? null,
    longitude: n.longitude ?? null,
    aircraftFixedLatitude: n.aircraftFixedLatitude ?? null,
    aircraftFixedLongitude: n.aircraftFixedLongitude ?? null,
    aircraftManualMark: n.aircraftManualMark ?? null,
  };
}

export interface AircraftClassificationDeps {
  getNode(nodeNum: number, sourceId: string): Promise<DbNode | null>;
  writeClassification(nodeNum: number, sourceId: string, c: AircraftClassificationWrite): Promise<void>;
  listForReclassify(sourceId: string): Promise<AircraftReclassifyRow[]>;
  listUnclassifiedWithAltitude(sourceId: string): Promise<number[]>;
  clearClassification(sourceId: string): Promise<number>;
  /** Phase 2 (D4): clear (null) the "confirmed fixed" mark when the node moved beyond the release radius. */
  setFixed(nodeNum: number, sourceId: string, fixed: { atMs: number; lat: number; lon: number } | null): Promise<void>;
  /** #5715: store or clear a person's mark. */
  setManualMark(nodeNum: number, sourceId: string, mark: AircraftManualMarkWrite | null): Promise<void>;
  /** Source type, or null when the source does not exist. */
  getSourceType(sourceId: string): Promise<string | null>;
  getSourceSetting(sourceId: string, key: string): Promise<string | null>;
  getGlobalSetting(key: string): Promise<string | null>;
  listSources(): Promise<Array<{ id: string; type: string }>>;
  resolveProvider(url: string | undefined): ElevationProvider;
  emitAircraft(data: NodeAircraftData, sourceId: string): void;
  now(): number;
  setTimer: typeof setTimeout;
  clearTimer: typeof clearTimeout;
}

function defaultDeps(): AircraftClassificationDeps {
  return {
    getNode: (nodeNum, sourceId) => databaseService.nodes.getNode(nodeNum, sourceId),
    writeClassification: (nodeNum, sourceId, c) =>
      databaseService.nodes.setAircraftClassification(nodeNum, sourceId, c),
    listForReclassify: (sourceId) => databaseService.nodes.getAircraftReclassifyRows(sourceId),
    listUnclassifiedWithAltitude: (sourceId) =>
      databaseService.nodes.getUnclassifiedNodeNumsWithAltitude(sourceId),
    clearClassification: (sourceId) => databaseService.nodes.clearAircraftClassification(sourceId),
    setFixed: (nodeNum, sourceId, fixed) => databaseService.setAircraftFixedAsync(nodeNum, sourceId, fixed),
    setManualMark: (nodeNum, sourceId, mark) => databaseService.setAircraftManualMarkAsync(nodeNum, sourceId, mark),
    getSourceType: async (sourceId) => (await databaseService.sources.getSource(sourceId))?.type ?? null,
    getSourceSetting: (sourceId, key) => databaseService.settings.getSettingForSource(sourceId, key),
    getGlobalSetting: (key) => databaseService.settings.getSetting(key),
    // #6800: lookup-only MQTT sources are never classified.
    listSources: async () =>
      (await databaseService.sources.getAllSources())
        .filter((s) => !isLookupOnlySourceId(s.id))
        .map((s) => ({ id: s.id, type: s.type })),
    resolveProvider: (url) => resolveProvider(url),
    emitAircraft: (data, sourceId) => dataEventEmitter.emitNodeAircraft(data, sourceId),
    now: () => Date.now(),
    setTimer: setTimeout,
    clearTimer: clearTimeout,
  };
}

export class AircraftClassificationService {
  private readonly deps: AircraftClassificationDeps;
  private pending = new Map<string, PendingJob>();
  private drainPromise: Promise<void> | null = null;
  /**
   * Set synchronously the moment a drain is queued, cleared only once that
   * drain finishes. Guards `kickDrain()` against queuing a second microtask
   * while the first is still pending (`drainPromise` alone isn't set until
   * the deferred callback actually runs) — see `kickDrain()`.
   */
  private drainScheduled = false;
  private groundMemo: LruCache<string, GroundMemoEntry>;
  /** Global — `elevationSourceUrl`/`elevationEnabled` are global-only settings, so one provider serves every source. */
  private backoffUntil = 0;
  private lastDropLogAt = 0;

  constructor(deps?: Partial<AircraftClassificationDeps>) {
    this.deps = { ...defaultDeps(), ...deps };
    this.groundMemo = new LruCache<string, GroundMemoEntry>(GROUND_MEMO_MAX);
  }

  /**
   * Coalesces by `${sourceId}:${nodeNum}`; a pending job keeps its reason
   * when the new one ranks lower (`'position'` > `'manual'` > `'backfill'`). Sync, never throws,
   * never awaited by the caller — it just records the job and (if no drain
   * loop is already running) starts one.
   */
  schedule(sourceId: string, nodeNum: number, reason: AircraftClassifyReason = 'position'): void {
    // #6800: aircraft detection never runs on a lookup-only MQTT source.
    if (isLookupOnlySourceId(sourceId)) return;
    try {
      const key = `${sourceId}:${nodeNum}`;
      const existing = this.pending.get(key);
      if (existing && REASON_PRIORITY[existing.reason] > REASON_PRIORITY[reason]) {
        return; // Keep the higher-priority reason already queued.
      }
      if (!existing && this.pending.size >= MAX_PENDING) {
        const now = this.deps.now();
        if (now - this.lastDropLogAt >= 60_000) {
          this.lastDropLogAt = now;
          logger.debug(`Aircraft classification queue full (${MAX_PENDING}); dropping new jobs`);
        }
        return;
      }
      this.pending.set(key, { sourceId, nodeNum, reason });
      this.kickDrain();
    } catch (err) {
      logger.debug(`Aircraft classification schedule failed for ${sourceId}:${nodeNum}: ${err}`);
    }
  }

  /**
   * Defers the actual `drainLoop()` start to a microtask rather than calling
   * it inline. Calling an async function runs it synchronously up to its
   * first internal `await`, so an inline call here would let the very first
   * `schedule()` in a synchronous burst (e.g. 150 positions in one packet
   * loop tick) snatch a size-1 batch before the rest of the burst ever
   * reaches `pending` — defeating the `MAX_BATCH` grouping the batching
   * exists for. Deferring to a microtask lets the whole synchronous burst
   * populate `pending` first.
   */
  private kickDrain(): void {
    if (this.drainScheduled) return;
    this.drainScheduled = true;
    queueMicrotask(() => {
      this.drainPromise = this.drainLoop().finally(() => {
        this.drainPromise = null;
        this.drainScheduled = false;
      });
    });
  }

  /** Test hook: drains everything currently queued (starting a drain if none is running) and awaits it. */
  async drainForTest(): Promise<void> {
    this.kickDrain();
    // The microtask above may not have run yet — wait for it to assign
    // `drainPromise` before awaiting it.
    while (this.drainScheduled && !this.drainPromise) {
      await Promise.resolve();
    }
    if (this.drainPromise) {
      await this.drainPromise;
    }
  }

  /** Test hook: clears all in-memory state (queue, ground memo, backoff). */
  resetForTest(): void {
    this.pending.clear();
    this.drainPromise = null;
    this.drainScheduled = false;
    this.groundMemo = new LruCache<string, GroundMemoEntry>(GROUND_MEMO_MAX);
    this.backoffUntil = 0;
    this.lastDropLogAt = 0;
  }

  private async drainLoop(): Promise<void> {
    while (this.pending.size > 0) {
      const batch = this.takeBatch();
      try {
        await this.processBatch(batch);
      } catch (err) {
        logger.debug(`Aircraft classification batch failed: ${err}`);
      }
    }
  }

  private takeBatch(): PendingJob[] {
    const out: PendingJob[] = [];
    for (const job of this.pending.values()) {
      if (out.length >= MAX_BATCH) break;
      out.push(job);
    }
    for (const job of out) {
      this.pending.delete(`${job.sourceId}:${job.nodeNum}`);
    }
    return out;
  }

  private async processBatch(batch: PendingJob[]): Promise<void> {
    const settingsCache = new Map<string, AircraftSettings>();
    const disabledClearedSources = new Set<string>();
    const contexts: JobContext[] = [];

    // Pass 1: load settings + node, skip disabled sources, resolve ground
    // from the memo where possible, and collect the rest for sampling.
    for (const job of batch) {
      try {
        let settings = settingsCache.get(job.sourceId);
        if (!settings) {
          const [enabled, agl, msl] = await Promise.all([
            this.deps.getSourceSetting(job.sourceId, 'aircraftDetectionEnabled'),
            this.deps.getSourceSetting(job.sourceId, 'aircraftAglThresholdMeters'),
            this.deps.getSourceSetting(job.sourceId, 'aircraftMslThresholdMeters'),
          ]);
          settings = parseAircraftSettings({ enabled, aglThresholdM: agl, mslThresholdM: msl });
          settingsCache.set(job.sourceId, settings);
        }

        if (!settings.enabled) {
          if (!disabledClearedSources.has(job.sourceId)) {
            disabledClearedSources.add(job.sourceId);
            await this.deps.clearClassification(job.sourceId);
          }
          continue;
        }

        const node = await this.deps.getNode(job.nodeNum, job.sourceId);
        if (!node) continue;

        const eff = getEffectiveDbNodePosition(node);
        const previous: AircraftPrevious = {
          likelyAircraft: normalizeLikelyAircraft(node.likelyAircraft),
          basis: (node.aircraftBasis as AircraftBasis | null | undefined) ?? null,
        };

        const ctx: JobContext = {
          job,
          node,
          eff,
          previous,
          settings,
          groundElevationM: null,
          needsSample: false,
        };

        if (!isFiniteNum(eff.altitude)) {
          // No altitude → no ground needed; classifyAircraft returns 'unknown'.
          contexts.push(ctx);
          continue;
        }

        const lat = eff.latitude;
        const lng = eff.longitude;
        if (lat == null || lng == null || isBogusPosition(lat, lng, node.positionPrecisionBits)) {
          ctx.groundElevationM = null;
          contexts.push(ctx);
          continue;
        }

        const latE4 = Math.round(lat * 1e4);
        const lonE4 = Math.round(lng * 1e4);
        const memoKey = `${job.sourceId}:${job.nodeNum}`;
        const memo = this.groundMemo.get(memoKey);
        if (memo && memo.latE4 === latE4 && memo.lonE4 === lonE4) {
          ctx.groundElevationM = memo.ground;
        } else {
          ctx.needsSample = true;
          ctx.latE4 = latE4;
          ctx.lonE4 = lonE4;
          ctx.lat = lat;
          ctx.lng = lng;
        }
        contexts.push(ctx);
      } catch (err) {
        logger.debug(`Aircraft classification: skipping ${job.sourceId}:${job.nodeNum}: ${err}`);
      }
    }

    const needsSample = contexts.filter((c) => c.needsSample);
    if (needsSample.length > 0) {
      await this.resolveGroundSamples(needsSample);
    }

    // Pass 2: classify + write + emit.
    for (const ctx of contexts) {
      try {
        await this.classifyAndWrite(ctx);
      } catch (err) {
        logger.debug(`Aircraft classification: write failed for ${ctx.job.sourceId}:${ctx.job.nodeNum}: ${err}`);
      }
    }
  }

  private async resolveGroundSamples(needsSample: JobContext[]): Promise<void> {
    const elevationEnabled = await this.deps.getGlobalSetting('elevationEnabled');
    if (elevationEnabled === 'false') {
      for (const ctx of needsSample) ctx.groundElevationM = null;
      return;
    }

    const now = this.deps.now();
    if (now < this.backoffUntil) {
      for (const ctx of needsSample) ctx.groundElevationM = null;
      return;
    }

    const sourceUrl = (await this.deps.getGlobalSetting('elevationSourceUrl')) ?? undefined;
    const provider = this.deps.resolveProvider(sourceUrl);
    const points: LatLng[] = needsSample.map((ctx) => ({ lat: ctx.lat as number, lng: ctx.lng as number }));

    try {
      const outcome = await this.sampleWithTimeout(provider, points);
      if (outcome === 'timeout') {
        this.enterBackoff('elevation sample timed out');
        for (const ctx of needsSample) ctx.groundElevationM = null;
        return;
      }
      const allNull = outcome.length > 0 && outcome.every((v) => v === null);
      if (allNull) {
        this.enterBackoff('elevation sample returned no data');
      }
      needsSample.forEach((ctx, i) => {
        const value = outcome[i] ?? null;
        ctx.groundElevationM = value;
        if (value !== null) {
          this.groundMemo.set(`${ctx.job.sourceId}:${ctx.job.nodeNum}`, {
            latE4: ctx.latE4 as number,
            lonE4: ctx.lonE4 as number,
            ground: value,
          });
        }
      });
    } catch (err) {
      this.enterBackoff(`elevation sample failed: ${err}`);
      for (const ctx of needsSample) ctx.groundElevationM = null;
    }
  }

  private enterBackoff(reason: string): void {
    const now = this.deps.now();
    const alreadyBackingOff = now < this.backoffUntil;
    this.backoffUntil = now + PROVIDER_BACKOFF_MS;
    if (!alreadyBackingOff) {
      logger.warn(`Aircraft classification: ${reason}; backing off elevation sampling for 10 minutes`);
    }
  }

  private sampleWithTimeout(
    provider: ElevationProvider,
    points: LatLng[],
  ): Promise<(number | null)[] | 'timeout'> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = this.deps.setTimer(() => {
        if (settled) return;
        settled = true;
        resolve('timeout');
      }, SAMPLE_TIMEOUT_MS);
      provider.sample(points).then(
        (result) => {
          if (settled) return;
          settled = true;
          this.deps.clearTimer(timer);
          resolve(result);
        },
        (err) => {
          if (settled) return;
          settled = true;
          this.deps.clearTimer(timer);
          reject(err);
        },
      );
    });
  }

  private async classifyAndWrite(ctx: JobContext): Promise<void> {
    const { job, node, eff, previous, settings } = ctx;
    const c = classifyAircraft({
      altitudeM: eff.altitude,
      groundElevationM: ctx.groundElevationM,
      settings,
      previous,
      fixedAnchor: fixedAnchorOf(node),
      position: positionOf(eff),
      manualMark: normalizeAircraftManualMark(node.aircraftManualMark),
    });
    if (c.releaseFixed) {
      // Moved more than AIRCRAFT_FIXED_RELEASE_M from the anchor: drop the
      // mark and let this verdict stand.
      await this.deps.setFixed(job.nodeNum, job.sourceId, null);
    }

    const prevBasis = (node.aircraftBasis as string | null | undefined) ?? null;
    const prevGround = node.groundElevation ?? null;
    const prevHag = node.heightAboveGround ?? null;
    const likelyChanged = previous.likelyAircraft !== c.likelyAircraft;
    const basisChanged = prevBasis !== c.basis;
    const groundChanged = prevGround !== c.groundElevation;
    const hagChanged =
      prevHag === null || c.heightAboveGround === null
        ? prevHag !== c.heightAboveGround
        : Math.abs(prevHag - c.heightAboveGround) >= 1;
    const neverClassified = node.aircraftClassifiedAt == null;

    if (likelyChanged || basisChanged || groundChanged || hagChanged || neverClassified) {
      const write: AircraftClassificationWrite = {
        likelyAircraft: c.likelyAircraft,
        aircraftBasis: c.basis,
        groundElevation: c.groundElevation,
        heightAboveGround: c.heightAboveGround,
        aircraftClassifiedAt: this.deps.now(),
      };
      await this.deps.writeClassification(job.nodeNum, job.sourceId, write);
    }

    if (job.reason === 'position' && isAircraftTransition(previous.likelyAircraft, c.likelyAircraft)) {
      this.deps.emitAircraft(
        {
          nodeNum: job.nodeNum,
          previous: previous.likelyAircraft,
          current: true,
          basis: c.basis as 'agl' | 'msl',
          altitude: eff.altitude as number,
          groundElevation: c.groundElevation,
          heightAboveGround: c.heightAboveGround,
          thresholdM: c.basis === 'agl' ? settings.aglThresholdM : settings.mslThresholdM,
          latitude: eff.latitude ?? null,
          longitude: eff.longitude ?? null,
        },
        job.sourceId,
      );
    }
  }

  /**
   * #5715: a person marks a node as not aircraft, as aircraft, or clears the
   * mark. Validates, writes, then queues a silent ('manual') reclassify so the
   * UI sees the result at once. The caller checks permissions and audits.
   *
   *  - 'not_aircraft' anchors at the node's current effective position (the
   *    same position the classifier and the sweep's fixed rule use); a node
   *    with no usable position is refused.
   *  - 'aircraft' holds until cleared, whatever the altitude says.
   *  - 'clear' drops the manual mark and any fixed anchor, manual or not.
   *
   * Never emits the became-aircraft event, so automations and anything hung
   * off that event stay quiet.
   */
  async applyManualMark(
    sourceId: string,
    nodeNum: number,
    mode: AircraftManualMarkMode,
    byUserId: number | null,
  ): Promise<AircraftManualMarkResult> {
    return this.writeMarkToSource(sourceId, nodeNum, mode, byUserId);
  }

  /**
   * #6046: apply the same mark to every source that carries the node, reusing
   * ONE shared anchor across all `not_aircraft` rows.
   *
   * `anchorSourceId` is the source the person acted on. It is written first,
   * with the usual per-source validation, and the position it anchors at (for
   * `not_aircraft`) becomes the shared anchor for every other source — so a
   * node heard by several sources ends up with one consistent anchor rather
   * than each source's own slightly different fix. A failure on the anchor
   * source fails the whole call (and nothing on it is written past that point).
   * Every OTHER target that cannot take the mark — detection off, unsupported
   * type, node absent — is skipped and reported, never fatal.
   *
   * The caller owns the per-source `nodes:write` check: only sources the person
   * may write should appear in `targetSourceIds` (it must include the anchor).
   */
  async applyManualMarkMany(
    anchorSourceId: string,
    nodeNum: number,
    mode: AircraftManualMarkMode,
    byUserId: number | null,
    targetSourceIds: string[],
  ): Promise<AircraftManualMarkManyResult> {
    const anchorRes = await this.writeMarkToSource(anchorSourceId, nodeNum, mode, byUserId);
    if (!anchorRes.ok) return anchorRes;

    // The anchor source's own position (for not_aircraft) is reused verbatim on
    // every other source, so one node has one anchor across the whole mesh.
    const sharedAnchor = anchorRes.anchor ?? undefined;
    const applied: string[] = [anchorSourceId];
    const skipped: AircraftManualMarkSkip[] = [];
    for (const sid of targetSourceIds) {
      if (sid === anchorSourceId) continue;
      const r = await this.writeMarkToSource(sid, nodeNum, mode, byUserId, sharedAnchor);
      if (r.ok) applied.push(sid);
      else skipped.push({ sourceId: sid, code: r.code, message: r.message });
    }
    return { ok: true, previousMark: anchorRes.previousMark, anchor: anchorRes.anchor, applied, skipped };
  }

  /**
   * One source's write of the manual mark, with the validate → write →
   * recompute → schedule flow. `sharedAnchor`, when given, is used verbatim for
   * `not_aircraft` instead of the source's own effective position (#6046), so
   * an all-sources mark anchors every row at one point.
   */
  private async writeMarkToSource(
    sourceId: string,
    nodeNum: number,
    mode: AircraftManualMarkMode,
    byUserId: number | null,
    sharedAnchor?: { lat: number; lon: number },
  ): Promise<AircraftManualMarkResult> {
    const type = await this.deps.getSourceType(sourceId);
    if (type === null) {
      return { ok: false, status: 404, code: 'SOURCE_NOT_FOUND', message: 'Source not found' };
    }
    if (AIRCRAFT_EXCLUDED_SOURCE_TYPES.has(type)) {
      return {
        ok: false, status: 400, code: 'AIRCRAFT_SOURCE_UNSUPPORTED',
        message: 'Aircraft detection does not run on this source type',
      };
    }
    const [enabled, agl, msl] = await Promise.all([
      this.deps.getSourceSetting(sourceId, 'aircraftDetectionEnabled'),
      this.deps.getSourceSetting(sourceId, 'aircraftAglThresholdMeters'),
      this.deps.getSourceSetting(sourceId, 'aircraftMslThresholdMeters'),
    ]);
    const settings = parseAircraftSettings({ enabled, aglThresholdM: agl, mslThresholdM: msl });
    if (!settings.enabled) {
      return {
        ok: false, status: 409, code: 'AIRCRAFT_DETECTION_DISABLED',
        message: 'Aircraft detection is off for this source',
      };
    }
    const node = await this.deps.getNode(nodeNum, sourceId);
    if (!node) {
      return { ok: false, status: 404, code: 'NODE_NOT_FOUND', message: 'Node not found on this source' };
    }

    const previousMark = normalizeAircraftManualMark(node.aircraftManualMark);
    const atMs = this.deps.now();
    let anchor: { lat: number; lon: number } | null = null;
    if (mode === 'not_aircraft') {
      if (sharedAnchor) {
        // All-sources write: anchor every row at the position the acted-on
        // source resolved, not this source's own fix.
        anchor = sharedAnchor;
      } else {
        const eff = getEffectiveDbNodePosition(node);
        anchor = positionOf(eff);
        if (!anchor || isBogusPosition(anchor.lat, anchor.lon, node.positionPrecisionBits)) {
          return {
            ok: false, status: 400, code: 'AIRCRAFT_NO_POSITION',
            message: 'This node has no known position to anchor the mark to',
          };
        }
      }
      await this.deps.setManualMark(nodeNum, sourceId, { mode: 'not_aircraft', atMs, byUserId, ...anchor });
    } else if (mode === 'aircraft') {
      await this.deps.setManualMark(nodeNum, sourceId, { mode: 'aircraft', atMs, byUserId });
    } else {
      await this.deps.setManualMark(nodeNum, sourceId, null);
    }
    // Recompute now from stored values so the caller's next read already
    // shows the verdict (a cleared mark would otherwise show the stale flag
    // until the queue ran). The queued job below still runs, and may sample
    // the DEM if the node has no stored ground elevation.
    try {
      const fresh = await this.deps.getNode(nodeNum, sourceId);
      if (fresh) await this.recomputeStoredRow(toReclassifyRow(fresh), sourceId, settings);
    } catch (err) {
      logger.debug(`Aircraft manual mark: immediate recompute failed for ${nodeNum}@${sourceId}: ${err}`);
    }
    this.schedule(sourceId, nodeNum, 'manual');
    return { ok: true, previousMark, anchor };
  }

  /**
   * D6/D7: silent, no-network recompute from stored values, run right after
   * a settings save. Detection off → clears the source instead. Never emits
   * (D9) — only a live position job can fire `trigger.becameLikelyAircraft`.
   */
  async reclassifySource(sourceId: string): Promise<number> {
    try {
      const [enabled, agl, msl] = await Promise.all([
        this.deps.getSourceSetting(sourceId, 'aircraftDetectionEnabled'),
        this.deps.getSourceSetting(sourceId, 'aircraftAglThresholdMeters'),
        this.deps.getSourceSetting(sourceId, 'aircraftMslThresholdMeters'),
      ]);
      const settings = parseAircraftSettings({ enabled, aglThresholdM: agl, mslThresholdM: msl });

      if (!settings.enabled) {
        return this.deps.clearClassification(sourceId);
      }

      const rows = await this.deps.listForReclassify(sourceId);
      let written = 0;
      for (const row of rows) {
        try {
          if (await this.recomputeStoredRow(row, sourceId, settings)) written++;
        } catch (err) {
          logger.debug(`Aircraft reclassify: row ${row.nodeNum}@${sourceId} failed: ${err}`);
        }
      }
      return written;
    } catch (err) {
      logger.debug(`Aircraft reclassify failed for source ${sourceId}: ${err}`);
      return 0;
    }
  }

  /**
   * Recompute one row's verdict from its stored altitude and ground elevation
   * (no network, no event). Returns true when it wrote. Shared by
   * `reclassifySource` and the manual-mark path.
   */
  private async recomputeStoredRow(
    row: AircraftReclassifyRow,
    sourceId: string,
    settings: AircraftSettings,
  ): Promise<boolean> {
    const eff = getEffectiveDbNodePosition(row);
    const previous: AircraftPrevious = {
      likelyAircraft: normalizeLikelyAircraft(row.likelyAircraft),
      basis: (row.aircraftBasis as AircraftBasis | null | undefined) ?? null,
    };
    const c = classifyAircraft({
      altitudeM: eff.altitude,
      groundElevationM: row.groundElevation,
      settings,
      previous,
      fixedAnchor: fixedAnchorOf(row),
      position: positionOf(eff),
      manualMark: normalizeAircraftManualMark(row.aircraftManualMark),
    });
    if (c.releaseFixed) {
      await this.deps.setFixed(row.nodeNum, sourceId, null);
    }

    const prevGround = row.groundElevation ?? null;
    const prevHag = row.heightAboveGround ?? null;
    const likelyChanged = previous.likelyAircraft !== c.likelyAircraft;
    const basisChanged = (previous.basis ?? null) !== c.basis;
    const groundChanged = prevGround !== c.groundElevation;
    const hagChanged =
      prevHag === null || c.heightAboveGround === null
        ? prevHag !== c.heightAboveGround
        : Math.abs(prevHag - c.heightAboveGround) >= 1;

    if (likelyChanged || basisChanged || groundChanged || hagChanged) {
      await this.deps.writeClassification(row.nodeNum, sourceId, {
        likelyAircraft: c.likelyAircraft,
        aircraftBasis: c.basis,
        groundElevation: c.groundElevation,
        heightAboveGround: c.heightAboveGround,
        aircraftClassifiedAt: this.deps.now(),
      });
      return true;
    }
    return false;
  }

  /**
   * D11: once, ~2 minutes after boot, enqueue every unclassified-with-altitude
   * node row on every non-MeshCore/Reticulum source that has detection
   * enabled. Silent — jobs run with `reason: 'backfill'`, so no automation
   * event fires and no ground fetch bursts happen beyond the normal batching
   * / backoff rules.
   */
  async backfillAll(): Promise<void> {
    let sources: Array<{ id: string; type: string }>;
    try {
      sources = await this.deps.listSources();
    } catch (err) {
      logger.debug(`Aircraft backfill: failed to list sources: ${err}`);
      return;
    }

    const eligible = sources.filter((s) => !AIRCRAFT_EXCLUDED_SOURCE_TYPES.has(s.type));
    for (const source of eligible) {
      try {
        const enabled = await this.deps.getSourceSetting(source.id, 'aircraftDetectionEnabled');
        if (enabled === 'false') continue;
        const nodeNums = await this.deps.listUnclassifiedWithAltitude(source.id);
        for (const nodeNum of nodeNums) {
          this.schedule(source.id, nodeNum, 'backfill');
        }
      } catch (err) {
        logger.debug(`Aircraft backfill: failed for source ${source.id}: ${err}`);
      }
    }
  }
}

export const aircraftClassificationService = new AircraftClassificationService();
