/**
 * Lookup-only source retention (#6800) — global singleton.
 *
 * A lookup-only MQTT bridge collects NodeInfo for a whole region, so its node
 * table would grow without bound. Each source keeps a node row for
 * `config.lookupRetentionDays` days (1–30, default 7) after the row's last
 * update; older rows are deleted with everything hanging off them, through the
 * same cascade as a manual node delete (`DatabaseService.deleteNodeAsync`).
 * Only that source's rows are touched.
 *
 * Timing follows aircraftAgeOutScheduler: one 1 h tick (first one 10 min after
 * boot) sweeps each lookup-only source whose persisted
 * `lookupRetentionLastRunAt` is at least 6 h old, or missing. The due check
 * reads the database, never an instance field, so a restart is not a run and a
 * settings save never re-arms anything (saves do not touch this scheduler).
 *
 * A sweep deletes in batches until nothing older than the cutoff is left, but
 * stops after a time budget (~60 s per source per tick), yielding between
 * batches. If rows remain, it stores {@link BACKLOG_MARKER} instead of a run
 * time, so the next hourly tick sweeps again rather than waiting 6 h. A busy
 * country feed can age out tens of thousands of rows a day.
 *
 * Mesh impact: none. It deletes database rows and sends nothing.
 */
import { logger } from '../../utils/logger.js';
import databaseService from '../../services/database.js';
import { isLookupOnlySource, resolveLookupRetentionDays } from '../../utils/lookupOnlySource.js';

export const LAST_RUN_AT_KEY = 'lookupRetentionLastRunAt';
export const TICK_INTERVAL_MS = 60 * 60_000;
export const FIRST_TICK_DELAY_MS = 10 * 60_000;
export const MIN_RUN_GAP_MS = 6 * 60 * 60_000;
/** Rows fetched and deleted per batch. */
export const BATCH_SIZE = 1000;
/** Time one source may spend deleting in one tick before it yields to the next tick. */
export const SWEEP_TIME_BUDGET_MS = 60_000;
/** Stored in place of a run time while stale rows remain: due again next tick. */
export const BACKLOG_MARKER = 'backlog';
const DAY_MS = 24 * 60 * 60_000;

export interface LookupOnlyRetentionDeps {
  listSources(): Promise<Array<{ id: string; type: string; config: Record<string, unknown> }>>;
  getLastRunAt(sourceId: string): Promise<string | null>;
  setLastRunAt(sourceId: string, value: string): Promise<void>;
  findStaleNodeNums(sourceId: string, cutoffMs: number, limit: number): Promise<number[]>;
  deleteNode(nodeNum: number, sourceId: string): Promise<unknown>;
  /** #6800 Phase 2B: drop per-broker key rows not seen since the cutoff. */
  pruneNodeKeys(sourceId: string, cutoffMs: number): Promise<number>;
  now(): number;
}

/**
 * Pure due check: never run, a backlog left by the last sweep (any value that
 * is not a time, see {@link BACKLOG_MARKER}), or at least 6 h ago.
 */
export function isRetentionDue(lastRunAtRaw: string | null, nowMs: number): boolean {
  if (lastRunAtRaw == null || lastRunAtRaw === '') return true;
  const last = Number(lastRunAtRaw);
  if (!Number.isFinite(last)) return true;
  return nowMs - last >= MIN_RUN_GAP_MS;
}

function defaultDeps(): LookupOnlyRetentionDeps {
  return {
    listSources: () => databaseService.sources.getAllSources(),
    getLastRunAt: (sourceId) => databaseService.settings.getSettingForSource(sourceId, LAST_RUN_AT_KEY),
    setLastRunAt: (sourceId, value) => databaseService.settings.setSourceSetting(sourceId, LAST_RUN_AT_KEY, value),
    findStaleNodeNums: (sourceId, cutoffMs, limit) =>
      databaseService.nodes.getNodeNumsUpdatedBefore(sourceId, cutoffMs, limit),
    deleteNode: (nodeNum, sourceId) => databaseService.deleteNodeAsync(nodeNum, sourceId),
    pruneNodeKeys: (sourceId, cutoffMs) => databaseService.lookupOnlyNodeKeys.deleteOlderThan(sourceId, cutoffMs),
    now: () => Date.now(),
  };
}

export class LookupOnlyRetentionScheduler {
  private readonly deps: LookupOnlyRetentionDeps;
  private firstTimer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private running = new Set<string>();

  private readonly budgetMs: number;
  private readonly batchSize: number;
  private readonly yieldFn: () => Promise<void>;

  constructor(
    deps?: Partial<LookupOnlyRetentionDeps>,
    opts?: { budgetMs?: number; batchSize?: number; yieldFn?: () => Promise<void> },
  ) {
    this.deps = { ...defaultDeps(), ...deps };
    this.budgetMs = opts?.budgetMs ?? SWEEP_TIME_BUDGET_MS;
    this.batchSize = opts?.batchSize ?? BATCH_SIZE;
    this.yieldFn = opts?.yieldFn ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  }

  initialize(): void {
    if (this.firstTimer || this.interval) return;
    this.firstTimer = setTimeout(() => {
      this.firstTimer = null;
      void this.tick();
      this.interval = setInterval(() => void this.tick(), TICK_INTERVAL_MS);
      this.interval.unref?.();
    }, FIRST_TICK_DELAY_MS);
    this.firstTimer.unref?.();
    logger.debug('Lookup-only retention scheduler initialized (first tick in 10 min, then hourly)');
  }

  shutdown(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.interval) clearInterval(this.interval);
    this.firstTimer = null;
    this.interval = null;
  }

  /** One pass over every lookup-only source. Exposed for tests. */
  async tick(): Promise<void> {
    let sources: Awaited<ReturnType<LookupOnlyRetentionDeps['listSources']>>;
    try {
      sources = await this.deps.listSources();
    } catch (err) {
      logger.debug(`Lookup-only retention tick: failed to list sources: ${err}`);
      return;
    }
    for (const source of sources) {
      if (!isLookupOnlySource(source)) continue;
      if (this.running.has(source.id)) continue;
      this.running.add(source.id);
      try {
        const now = this.deps.now();
        if (!isRetentionDue(await this.deps.getLastRunAt(source.id), now)) continue;
        await this.sweepSource(source.id, resolveLookupRetentionDays(source.config), now);
      } catch (err) {
        logger.warn(`Lookup-only retention sweep failed for source ${source.id}:`, err);
      } finally {
        this.running.delete(source.id);
      }
    }
  }

  /**
   * Delete `sourceId`'s node rows last updated more than `days` days before
   * `now`, in batches, until none are left or the time budget runs out. Then
   * record the run, or the backlog marker when rows remain. Returns the
   * number of rows deleted.
   */
  async sweepSource(sourceId: string, days: number, now: number): Promise<number> {
    const cutoffMs = now - days * DAY_MS;
    // Per-broker key rows (#6800 Phase 2B) age out on the same window. One
    // statement; a failure here must not stop the node sweep.
    try {
      await this.deps.pruneNodeKeys(sourceId, cutoffMs);
    } catch (err) {
      logger.warn(`Lookup-only retention: failed to prune broker keys for ${sourceId}:`, err);
    }
    const started = this.deps.now();
    let deleted = 0;
    let backlog = false;
    // Node numbers a delete failed for: skipped so a bad row cannot spin the loop.
    const failed = new Set<number>();
    for (;;) {
      const batch = (await this.deps.findStaleNodeNums(sourceId, cutoffMs, this.batchSize + failed.size))
        .filter((n) => !failed.has(n));
      if (batch.length === 0) break;
      for (const nodeNum of batch) {
        try {
          await this.deps.deleteNode(nodeNum, sourceId);
          deleted++;
        } catch (err) {
          failed.add(nodeNum);
          logger.warn(`Lookup-only retention: failed to delete node ${nodeNum}@${sourceId}:`, err);
        }
      }
      if (batch.length < this.batchSize) break;
      if (this.deps.now() - started >= this.budgetMs) {
        backlog = true;
        break;
      }
      await this.yieldFn();
    }
    // Recorded after the work, so a crash mid-sweep runs again next tick.
    await this.deps.setLastRunAt(sourceId, backlog ? BACKLOG_MARKER : String(now));
    if (deleted > 0) {
      logger.info(
        `Lookup-only retention: deleted ${deleted} node(s) older than ${days} day(s) from source ${sourceId}` +
          (backlog ? '; more remain, continuing next tick' : ''),
      );
    }
    return deleted;
  }
}

export const lookupOnlyRetentionScheduler = new LookupOnlyRetentionScheduler();
