/**
 * Event-driven Auto Traceroute limits (#6740), shared by the server and the
 * Auto Traceroute settings section so both clamp the same way.
 */

/** Per-node cooldown, read against the persisted `nodes.lastTracerouteRequest`. */
export const TRACEROUTE_EVENT_COOLDOWN_HOURS = { default: 3, min: 1, max: 24 } as const;

/** Queued nodes kept per source; the oldest entry drops when full. */
export const TRACEROUTE_EVENT_QUEUE_CAP = 256;

/** Packets in a row that must show the same new hop count before it counts. */
export const TRACEROUTE_HOP_CHANGE_CONFIRMATIONS = 2;

/**
 * Coerce a stored or posted cooldown to a whole number of hours in range.
 * Blank or unparseable input reads as the default.
 */
export function clampTracerouteEventCooldownHours(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return TRACEROUTE_EVENT_COOLDOWN_HOURS.default;
  return Math.min(
    TRACEROUTE_EVENT_COOLDOWN_HOURS.max,
    Math.max(TRACEROUTE_EVENT_COOLDOWN_HOURS.min, Math.round(n)),
  );
}
