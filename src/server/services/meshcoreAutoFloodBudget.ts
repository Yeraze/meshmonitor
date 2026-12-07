/**
 * Per-source daily budget for automatic MeshCore floods (#6748).
 *
 * Each flood is re-broadcast by every repeater in range, so its real cost is
 * the airtime of the shared (often solar-powered) infrastructure, not one
 * packet. This caps the automatic ones: Auto-Pathfinding path discovery and
 * the neighbour / telemetry pollers when their target has no known path.
 *
 * Mesh impact (CLAUDE.md checklist):
 *  - Send times persist in a per-source setting (rolling 24 h window), like
 *    Auto Welcome's send times, so a restart or a settings save never resets
 *    the budget.
 *  - A slot is claimed under a per-source lock BEFORE the send (never
 *    check-then-stamp). A send that then fails still counts, which errs
 *    toward fewer floods.
 *  - Direct-routed requests and manual actions never come through here.
 */
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import {
  AUTO_FLOOD_BUDGET_SETTING_KEY,
  AUTO_FLOOD_SEND_TIMES_SETTING_KEY,
  autoFloodsInWindow,
  clampAutoFloodBudget,
  parseAutoFloodSends,
  type AutoFloodKind,
  type AutoFloodSend,
} from '../../utils/meshcoreAutoFloodBudget.js';

/** This source's budget (floods per rolling 24 h), clamped. */
export async function readAutoFloodBudget(sourceId: string): Promise<number> {
  return clampAutoFloodBudget(await databaseService.settings.getSettingForSource(sourceId, AUTO_FLOOD_BUDGET_SETTING_KEY));
}

/** Automatic floods sent in the trailing 24 h. */
export async function recentAutoFloods(sourceId: string, now: number): Promise<AutoFloodSend[]> {
  const raw = await databaseService.settings.getSettingForSource(sourceId, AUTO_FLOOD_SEND_TIMES_SETTING_KEY);
  return autoFloodsInWindow(parseAutoFloodSends(raw), now);
}

/** Floods still allowed in the current window. A read only: never use it to authorise a send. */
export async function autoFloodBudgetRemaining(sourceId: string, now: number): Promise<number> {
  const [budget, recent] = await Promise.all([readAutoFloodBudget(sourceId), recentAutoFloods(sourceId, now)]);
  return Math.max(0, budget - recent.length);
}

/** Per-source promise chain behind {@link withAutoFloodLock}. */
const floodLocks = new Map<string, Promise<void>>();

/** Run `fn` with this source's flood-budget lock held. Not re-entrant. */
export function withAutoFloodLock<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
  const prev = floodLocks.get(sourceId) ?? Promise.resolve();
  const run = prev.then(fn);
  const tail = run.then(() => undefined, () => undefined);
  floodLocks.set(sourceId, tail);
  void tail.then(() => {
    if (floodLocks.get(sourceId) === tail) floodLocks.delete(sourceId);
  });
  return run;
}

export interface AutoFloodClaim {
  claimed: boolean;
  /** Floods in the window after this claim. */
  used: number;
  budget: number;
}

/**
 * Claim `count` automatic floods for this source. Under the lock: read the
 * window, refuse when `used + count` would pass the budget, else persist the
 * new send times and return claimed. Never throws: a database error refuses.
 */
export function claimAutoFloodSlot(
  sourceId: string,
  kind: AutoFloodKind,
  now: number = Date.now(),
  count: number = 1,
): Promise<AutoFloodClaim> {
  return withAutoFloodLock(sourceId, async () => {
    try {
      const budget = await readAutoFloodBudget(sourceId);
      const recent = await recentAutoFloods(sourceId, now);
      const n = Math.max(1, Math.floor(count));
      if (recent.length + n > budget) {
        return { claimed: false, used: recent.length, budget };
      }
      for (let i = 0; i < n; i++) recent.push({ t: now, k: kind });
      await databaseService.settings.setSourceSetting(sourceId, AUTO_FLOOD_SEND_TIMES_SETTING_KEY, JSON.stringify(recent));
      return { claimed: true, used: recent.length, budget };
    } catch (err) {
      logger.warn(`[MeshCoreAutoFlood:${sourceId}] budget claim failed, refusing: ${(err as Error).message}`);
      return { claimed: false, used: 0, budget: 0 };
    }
  });
}
