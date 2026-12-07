/**
 * MeshCore automatic-flood budget: shared constants and pure helpers (#6748).
 *
 * Browser-safe (no Node globals): the settings UI imports the clamp and the
 * floods-per-day estimate from here, the server imports the rest.
 *
 * Policy (maintainer decision on #6748): each source may send at most
 * `meshcoreAutoFloodBudgetPerDay` automatic floods in any rolling 24 h window,
 * default 12, range 0-48, 0 = none. The budget is shared by Auto-Pathfinding
 * path discovery and every automatic neighbour / telemetry request that has
 * to flood because the target has no known path. Direct-routed requests and
 * manual actions are not counted. A contact that ignores one discovery flood
 * gets no more until it is heard again.
 */

export const AUTO_FLOOD_BUDGET_SETTING_KEY = 'meshcoreAutoFloodBudgetPerDay';
/** Persisted send times (JSON) for the rolling window. Internal, not user-edited. */
export const AUTO_FLOOD_SEND_TIMES_SETTING_KEY = 'meshcoreAutoFloodSendTimes';

export const AUTO_FLOOD_BUDGET_DEFAULT = 12;
export const AUTO_FLOOD_BUDGET_MIN = 0;
export const AUTO_FLOOD_BUDGET_MAX = 48;
/** The UI warns above this many floods per day. */
export const AUTO_FLOOD_BUDGET_WARN_ABOVE = 24;
export const AUTO_FLOOD_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Unanswered automatic discoveries before Auto-Pathfinding gives up on a
 * contact (maintainer decision on #6750: one miss, until it is heard again).
 */
export const MESHCORE_PATHFINDING_MAX_MISSES = 1;

export type AutoFloodKind = 'path_discovery' | 'neighbours' | 'telemetry';
export const AUTO_FLOOD_KINDS: readonly AutoFloodKind[] = ['path_discovery', 'neighbours', 'telemetry'];

/** Parse and clamp a stored or submitted budget. Garbage reads as the default. */
export function clampAutoFloodBudget(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return AUTO_FLOOD_BUDGET_DEFAULT;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n)) return AUTO_FLOOD_BUDGET_DEFAULT;
  return Math.max(AUTO_FLOOD_BUDGET_MIN, Math.min(AUTO_FLOOD_BUDGET_MAX, Math.floor(n)));
}

export interface AutoFloodSend {
  /** ms */
  t: number;
  k: AutoFloodKind;
}

/** Parse the persisted send list; tolerates bare numbers and junk entries. */
export function parseAutoFloodSends(raw: string | null | undefined): AutoFloodSend[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: AutoFloodSend[] = [];
    for (const e of parsed) {
      if (typeof e === 'number' && Number.isFinite(e)) {
        out.push({ t: e, k: 'path_discovery' });
      } else if (e && typeof e === 'object' && Number.isFinite((e as AutoFloodSend).t)) {
        const k = (e as AutoFloodSend).k;
        out.push({ t: Number((e as AutoFloodSend).t), k: AUTO_FLOOD_KINDS.includes(k) ? k : 'path_discovery' });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Sends inside the trailing 24 h window ending at `now`. */
export function autoFloodsInWindow(sends: AutoFloodSend[], now: number): AutoFloodSend[] {
  return sends.filter((s) => s.t > now - AUTO_FLOOD_WINDOW_MS && s.t <= now);
}

/**
 * True when a contact has a known out path, so a request to it goes direct
 * and floods nothing. `pathLen` null / undefined is the firmware's
 * OUT_PATH_UNKNOWN; 0 means a direct neighbour (known).
 */
export function hasKnownOutPath(contact: { pathLen?: number | null } | null | undefined): boolean {
  const p = contact?.pathLen;
  return typeof p === 'number' && Number.isFinite(p) && p >= 0 && p < 64;
}

/**
 * Upper estimate of Auto-Pathfinding floods per day: every flood candidate once
 * per repeat cycle, but never faster than one target per interval and never
 * above the budget.
 */
export function estimateAutoPathfindingFloodsPerDay(opts: {
  floodCandidates: number;
  intervalMinutes: number;
  repeatHours: number;
  budget: number;
}): number {
  const candidates = Math.max(0, Math.floor(opts.floodCandidates));
  const interval = Math.max(1, opts.intervalMinutes);
  const repeat = Math.max(1, opts.repeatHours);
  const perDay = Math.ceil((candidates * 24) / repeat);
  const maxByInterval = Math.floor((24 * 60) / interval);
  return Math.min(clampAutoFloodBudget(opts.budget), perDay, maxByInterval);
}

/**
 * Most Auto-Pathfinding floods one clock hour can see: a cycle sends to every
 * candidate back to back, one per interval, so the first hour of a cycle is the
 * busiest. The rolling 24 h budget does not spread sends out, only caps them.
 */
export function estimateAutoPathfindingPeakHourFloods(opts: {
  floodCandidates: number;
  intervalMinutes: number;
  budget: number;
}): number {
  const candidates = Math.max(0, Math.floor(opts.floodCandidates));
  const perHourByInterval = Math.floor(60 / Math.max(1, opts.intervalMinutes));
  return Math.min(clampAutoFloodBudget(opts.budget), perHourByInterval, candidates);
}
