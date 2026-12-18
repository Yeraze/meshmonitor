import { logger } from '../../utils/logger.js';
import { clampIntervalSetting, DISTANCE_DELETE_HOURS } from '../utils/schedulerInterval.js';
import databaseService from '../../services/database.js';
import { autoDeleteByDistanceService, DISTANCE_DELETE_LAST_RUN_AT_KEY } from './autoDeleteByDistanceService.js';

/**
 * Why the scheduler is being (re)started (#6365).
 * - `startup`: the source manager starting or the source (re)connecting. Only
 *   the first `startup` of the process for a source may catch up a missed run;
 *   a reconnect places the next run like a save does.
 * - `settingsSaved`: any save of the feature's settings, including one that
 *   turns it on. Saving does not start a run.
 */
export type DistanceDeleteStartReason = 'startup' | 'settingsSaved';

/** The process-start catch-up run comes this long after the start. */
const CATCH_UP_DELAY_MS = 120_000;

/**
 * Process-wide per-source state (#6365). Module-level on purpose: "process
 * start" outlives a manager, and so a scheduler, re-created for a source.
 * - `processStarted`: sources that have had their first `startup`.
 * - `owedCatchUp`: sources owed a run 2 minutes after a start, because the
 *   process started with no or an overdue last run. Cleared when that run
 *   fires (a disconnect before it keeps it owed, so a flap cannot lose it,
 *   nor add a second one), or when a start finds the feature off.
 */
const processStarted = new Set<string>();
const owedCatchUp = new Set<string>();

/** Test hook: forget every source's process-start state (a fresh process). */
export function __resetDistanceDeleteProcessStateForTests(): void {
  processStarted.clear();
  owedCatchUp.clear();
}

/**
 * Delay until the next delete cycle (#6365). An owed process-start catch-up
 * (see `owedCatchUp`) comes 2 minutes after the start. Otherwise the next run
 * is the persisted last run + interval; with no last run, or an overdue one,
 * it waits one interval, so a save or a reconnect never triggers a run by
 * itself. Never more than one interval (a last run stamped in the future).
 */
export function distanceDeleteFirstRunDelayMs(
  lastRunAt: number | null,
  intervalMs: number,
  now: number,
  owedCatchUpRun: boolean,
): number {
  if (owedCatchUpRun) return CATCH_UP_DELAY_MS;
  if (lastRunAt !== null) {
    const dueIn = lastRunAt + intervalMs - now;
    if (dueIn > 0) return Math.min(dueIn, intervalMs);
  }
  return intervalMs;
}

/**
 * Per-source auto-delete-by-distance scheduler (issue #3901).
 *
 * Each source manager (MQTT broker, MQTT bridge, MeshCore) owns one of these,
 * mirroring the inline scheduler MeshtasticManager already runs. It reads the
 * source's own `autoDeleteByDistanceEnabled` / `autoDeleteByDistanceIntervalHours`
 * via `getSettingForSource(sourceId, …)` and drives the shared
 * `autoDeleteByDistanceService.runDeleteCycle(sourceId)` — which is source-scoped,
 * so a source only ever prunes its own nodes with its own home coordinate /
 * threshold. There is no global all-sources scheduler anymore.
 */
export class DistanceDeleteScheduler {
  private interval: ReturnType<typeof setInterval> | null = null;
  private initialTimeout: ReturnType<typeof setTimeout> | null = null;
  // Bumped by stop(): a start() still reading settings when stop() (or a newer
  // start()) runs must not arm its timers afterwards.
  private generation = 0;

  constructor(private readonly sourceId: string) {}

  /**
   * Start (or restart) the scheduler from this source's persisted settings.
   * A no-op (after clearing any existing timers) when the source has
   * auto-delete-by-distance disabled. The first run is placed from the
   * persisted last run, or 2 minutes out when a process-start catch-up is owed (see
   * {@link distanceDeleteFirstRunDelayMs}); after it, one run per interval.
   */
  async start(reason: DistanceDeleteStartReason = 'startup'): Promise<void> {
    this.stop();
    const generation = this.generation;
    // Decided before any await, so two racing starts cannot both be "first".
    const processStart = reason === 'startup' && !processStarted.has(this.sourceId);
    if (reason === 'startup') processStarted.add(this.sourceId);

    // Settings just changed (this is called on save) — drop the inline check's
    // cached config for this source so per-packet decisions pick up the new
    // home/threshold/action immediately rather than after the TTL (#3900).
    autoDeleteByDistanceService.clearInlineConfigCache(this.sourceId);

    const enabled = await databaseService.settings.getSettingForSource(
      this.sourceId,
      'autoDeleteByDistanceEnabled',
    );
    if (enabled !== 'true') {
      owedCatchUp.delete(this.sourceId);
      logger.debug(`🗑️ Auto-delete-by-distance disabled for source ${this.sourceId}`);
      return;
    }

    const [intervalHoursStr, lastRunStr] = await Promise.all([
      databaseService.settings.getSettingForSource(this.sourceId, 'autoDeleteByDistanceIntervalHours'),
      databaseService.settings.getSettingForSource(this.sourceId, DISTANCE_DELETE_LAST_RUN_AT_KEY),
    ]);
    if (generation !== this.generation) return;
    // Clamp to the UI's 6–48 h. `Math.max(1, NaN)` is NaN, which setInterval
    // treats as 1 ms, and above ~596 h the delay overflows to 1 ms as well.
    const intervalHours = clampIntervalSetting(
      parseInt(intervalHoursStr || '24', 10),
      DISTANCE_DELETE_HOURS,
      `Source ${this.sourceId} autoDeleteByDistanceIntervalHours`,
      24,
    );
    const intervalMs = intervalHours * 60 * 60 * 1000;
    const lastRunNum = Number(lastRunStr);
    const lastRunAt = lastRunStr && Number.isFinite(lastRunNum) && lastRunNum > 0 ? lastRunNum : null;
    const now = Date.now();
    // Process start catches up a missing or overdue run; a reconnect does not.
    if (processStart && (lastRunAt === null || lastRunAt + intervalMs <= now)) {
      owedCatchUp.add(this.sourceId);
    }
    const firstRunDelayMs = distanceDeleteFirstRunDelayMs(lastRunAt, intervalMs, now, owedCatchUp.has(this.sourceId));

    logger.info(
      `🗑️ Starting auto-delete-by-distance scheduler for source ${this.sourceId} ` +
      `(interval: ${intervalHours}h, next run in ${Math.round(firstRunDelayMs / 60_000)} min, ${reason})`,
    );

    this.initialTimeout = setTimeout(() => {
      this.initialTimeout = null;
      owedCatchUp.delete(this.sourceId);
      this.runCycle();
      this.interval = setInterval(() => this.runCycle(), intervalMs);
    }, firstRunDelayMs);
  }

  private runCycle(): void {
    autoDeleteByDistanceService.runDeleteCycle(this.sourceId).catch((err) =>
      logger.error(`❌ Auto-delete-by-distance run failed for source ${this.sourceId}:`, err));
  }

  /** Stop the scheduler (does not abort an in-progress delete cycle). */
  stop(): void {
    // Drop the inline check's cached config too (#3900). start() clears it, and
    // a settings save always goes through start(), but stop() can be called on
    // its own (e.g. source shutdown, or disabling the feature). Without this the
    // 60s-TTL cache could keep dropping out-of-range POSITIONs as "enabled" for
    // up to a minute after the feature was turned off.
    autoDeleteByDistanceService.clearInlineConfigCache(this.sourceId);
    this.generation++;

    if (this.initialTimeout) {
      clearTimeout(this.initialTimeout);
      this.initialTimeout = null;
    }
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
      logger.debug(`⏹️ Auto-delete-by-distance scheduler stopped for source ${this.sourceId}`);
    }
  }

  /** True while a run is scheduled for this source (first run or periodic). */
  get running(): boolean {
    return this.interval !== null || this.initialTimeout !== null;
  }
}
