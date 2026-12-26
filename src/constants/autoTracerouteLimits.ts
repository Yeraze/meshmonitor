/**
 * Auto Traceroute airtime limits (#4959), shared by the server and the
 * settings screens so all of them clamp the same way.
 */

/** Automatic traceroutes per source in a rolling 24 h. 0 = no cap. */
export const TRACEROUTE_DAILY_CAP = { default: 48, min: 0, max: 480 } as const;

/** Unanswered sends in a row before the wait grows. */
export const TRACEROUTE_BACKOFF_AFTER_MISSES = 2;

/** Longest wait between automatic traceroutes to a silent node. */
export const TRACEROUTE_BACKOFF_MAX_HOURS = 168;

/**
 * Coerce a stored or posted cap to a whole number in range. Blank or
 * unparseable input reads as the default, never as "no cap".
 */
export function clampTracerouteDailyCap(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return TRACEROUTE_DAILY_CAP.default;
  return Math.min(TRACEROUTE_DAILY_CAP.max, Math.max(TRACEROUTE_DAILY_CAP.min, Math.round(n)));
}

/**
 * Hours to wait before tracing a node again after `misses` unanswered sends in
 * a row, or 0 when backoff does not apply yet. Doubles per miss from the
 * expiry: at 24 h, 2 misses wait 48 h, then 96 h, then the 168 h ceiling. An
 * expiry of 0 ("always due") counts as 1 h here, so silent nodes still back off.
 */
export function tracerouteBackoffHours(misses: number, expirationHours: number): number {
  if (misses < TRACEROUTE_BACKOFF_AFTER_MISSES) return 0;
  return Math.min(TRACEROUTE_BACKOFF_MAX_HOURS, Math.max(1, expirationHours) * 2 ** (misses - 1));
}
