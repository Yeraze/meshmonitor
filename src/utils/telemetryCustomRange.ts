/**
 * Custom start/end windows for the telemetry graphs (#6829). Shared by the
 * server (validating `?start=&end=`) and the date picker, so both agree on
 * what a valid window is. Dependency-free.
 */
import { TELEMETRY_MAX_QUERY_HOURS } from './telemetryRangePresets.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A fixed window, both edges in ms. */
export interface TelemetryWindow {
  startMs: number;
  endMs: number;
}

/**
 * Validate a `start`/`end` (ms) pair. Both must be numbers with end after
 * start. The start is then clamped to what any route will serve: no earlier
 * than the longest retention window allows. The end is left alone, since a
 * client clock running ahead must not turn a live window into an error; rows
 * past now are dropped by the query's own horizon guard. Null when the pair is
 * invalid or nothing is left after clamping.
 */
export function parseTelemetryWindow(
  startRaw: unknown,
  endRaw: unknown,
  now: number = Date.now(),
): TelemetryWindow | null {
  if (startRaw === undefined || startRaw === null || startRaw === '') return null;
  if (endRaw === undefined || endRaw === null || endRaw === '') return null;
  const start = Number(startRaw);
  const end = Number(endRaw);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return null;
  const startMs = Math.max(start, now - TELEMETRY_MAX_QUERY_HOURS * HOUR_MS);
  return end > startMs ? { startMs, endMs: end } : null;
}

/** `YYYY-MM-DD` for a local-time date, as `<input type="date">` uses. */
export function toDateInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDateInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Turn two picked dates into a window: from local midnight of `startDate` to
 * the end of `endDate` (or now, when that is sooner). Null when either date
 * is missing or the end comes before the start.
 */
export function windowFromDateInputs(
  startDate: string,
  endDate: string,
  now: number = Date.now(),
): TelemetryWindow | null {
  const start = parseDateInput(startDate);
  const end = parseDateInput(endDate);
  if (!start || !end) return null;
  const endOfDay = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1).getTime() - 1;
  const startMs = start.getTime();
  const endMs = Math.min(endOfDay, now);
  return endMs > startMs ? { startMs, endMs } : null;
}

/** Earliest date the picker offers: the longest stored window back from today. */
export function earliestPickableDate(maxDays: number, now: number = Date.now()): string {
  return toDateInputValue(now - Math.max(1, maxDays) * DAY_MS);
}

/** Window width in hours, for titles and CSV names. */
export function windowHours(w: TelemetryWindow): number {
  return (w.endMs - w.startMs) / HOUR_MS;
}

/** Short label for a window, e.g. "Jun 1, 2026 – Jun 7, 2026", in the browser's locale. */
export function formatTelemetryWindow(w: TelemetryWindow, locale?: string): string {
  const fmt = (ms: number) => new Date(ms).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
  return `${fmt(w.startMs)} – ${fmt(w.endMs)}`;
}
