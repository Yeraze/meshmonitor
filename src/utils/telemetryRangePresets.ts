/**
 * Telemetry chart time-range presets, shared by the per-node graphs and the
 * cross-source Telemetry Dashboard (#5896), plus the server-side retention
 * window for non-favorited telemetry (#6829).
 */

/** Global setting key for the non-favorite retention window, in days (#6829). */
export const TELEMETRY_RETENTION_DAYS_KEY = 'telemetryRetentionDays';
export const TELEMETRY_RETENTION_DAYS_DEFAULT = 7;
export const TELEMETRY_RETENTION_DAYS_MIN = 1;
/** A sanity bound, not a policy: ten years. */
export const TELEMETRY_RETENTION_DAYS_MAX = 3650;

/** Default retention window in hours (7 days). */
export const TELEMETRY_RETENTION_HOURS = TELEMETRY_RETENTION_DAYS_DEFAULT * 24;

/** Longest window any telemetry route will serve. */
export const TELEMETRY_MAX_QUERY_HOURS = TELEMETRY_RETENTION_DAYS_MAX * 24;

/**
 * Parse a stored `telemetryRetentionDays` value. Missing or non-numeric gives
 * the 7-day default; anything else is truncated and clamped to [1, 3650].
 * Applied on both read paths because a hand-edited settings row skips the UI.
 */
export function clampTelemetryRetentionDays(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return TELEMETRY_RETENTION_DAYS_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return TELEMETRY_RETENTION_DAYS_DEFAULT;
  return Math.max(TELEMETRY_RETENTION_DAYS_MIN, Math.min(Math.trunc(n), TELEMETRY_RETENTION_DAYS_MAX));
}

/**
 * Every selectable telemetry window, shortest to longest. Hours are fractional
 * where needed (0.25h = 15 minutes); the backend parses with parseFloat and
 * averages each window down to a manageable point count.
 */
export const ALL_TELEMETRY_RANGE_PRESETS: { label: string; hours: number }[] = [
  { label: '15m', hours: 0.25 },
  { label: '1h', hours: 1 },
  { label: '3h', hours: 3 },
  { label: '6h', hours: 6 },
  { label: '12h', hours: 12 },
  { label: '24h', hours: 24 },
  { label: '48h', hours: 48 },
  { label: '3d', hours: 72 },
  { label: '7d', hours: 168 },
  { label: '14d', hours: 14 * 24 },
  { label: '30d', hours: 30 * 24 },
  { label: '90d', hours: 90 * 24 },
  { label: '180d', hours: 180 * 24 },
  { label: '1y', hours: 365 * 24 },
  { label: '2y', hours: 730 * 24 },
];

/** The longest window either retention setting keeps, in days (at least 7). */
export function telemetryStoredDays(
  retentionDays: number = TELEMETRY_RETENTION_DAYS_DEFAULT,
  favoriteDays = 0,
): number {
  return Math.max(TELEMETRY_RETENTION_DAYS_DEFAULT, retentionDays || 0, favoriteDays || 0);
}

/**
 * The presets that fit inside the stored data: the longer of the plain
 * retention window and the favorites window, so no button asks for data that
 * has already been purged. 7d always shows, as it did before #6829.
 */
export function telemetryRangePresets(
  retentionDays: number = TELEMETRY_RETENTION_DAYS_DEFAULT,
  favoriteDays = 0,
): { label: string; hours: number }[] {
  const maxHours = telemetryStoredDays(retentionDays, favoriteDays) * 24;
  return ALL_TELEMETRY_RANGE_PRESETS.filter(p => p.hours <= maxHours);
}

/** Presets for the default 7-day window. */
export const TELEMETRY_RANGE_PRESETS = telemetryRangePresets();
