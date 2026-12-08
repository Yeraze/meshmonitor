/** Param coercions shared by the gallery templates. */
import { RATE_LIMIT_MAX_ACTIONS_MIN, RATE_LIMIT_MAX_ACTIONS_MAX } from '../../../types/automation';

export function asSourceIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.length > 0);
}

/** `channelMulti` fields store `{ name, protocol? }` objects (AutomationBuilder.tsx). */
export function asChannelSelection(v: unknown): Array<{ name: string; protocol?: string }> {
  if (!Array.isArray(v)) return [];
  return v.filter((c): c is { name: string; protocol?: string } =>
    !!c && typeof c === 'object' && typeof (c as Record<string, unknown>).name === 'string');
}

export function browserTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/** A blank/non-integer/out-of-range override is ignored — falls back to the template default. */
export function normalizeRateLimitMax(v: unknown): number | undefined {
  if (v === '' || v == null) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) return undefined;
  if (n < RATE_LIMIT_MAX_ACTIONS_MIN || n > RATE_LIMIT_MAX_ACTIONS_MAX) return undefined;
  return n;
}
