/**
 * Lookup-only MQTT bridge sources (#6800).
 *
 * A lookup-only source is an `mqtt_bridge` source with `config.lookupOnly ===
 * true`. It stores only NodeInfo-type reference data (NODEINFO_APP and
 * MAP_REPORT_APP) from a wide feed, never sends anything, and stays out of
 * every view. Its one job is to be a NodeInfo donor for nodes your real
 * sources hear.
 *
 * Shared by the server and the frontend, so keep it free of imports.
 */

/** Retention window for a lookup-only source's rows, in days (#6800 decision). */
export const LOOKUP_RETENTION_DEFAULT_DAYS = 7;
export const LOOKUP_RETENTION_MIN_DAYS = 1;
export const LOOKUP_RETENTION_MAX_DAYS = 30;

/**
 * #6800 Phase 2B: brokers a lookup-only bridge may add to its main upstream
 * (4 in all). The source routes reject more; the settings forms stop at it.
 */
export const MAX_ADDITIONAL_UPSTREAMS = 3;

/**
 * The "active nodes" window for a lookup-only source's status, in hours
 * (#6842). Its `lastHeard` moves only on NodeInfo or a map report, and nodes
 * send NodeInfo about every 3 h, so the usual 2 h window would undercount.
 */
export const LOOKUP_ONLY_ACTIVE_WINDOW_HOURS = 24;

interface SourceLike {
  type?: unknown;
  config?: unknown;
  /** Set by GET /api/sources, which may withhold `config` from a viewer. */
  lookupOnly?: unknown;
}

/** True for an `mqtt_bridge` source configured as lookup-only. */
export function isLookupOnlySource(source: SourceLike | null | undefined): boolean {
  if (!source) return false;
  if (source.lookupOnly === true) return true;
  if (source.type !== 'mqtt_bridge') return false;
  const config = source.config as Record<string, unknown> | null | undefined;
  return !!config && typeof config === 'object' && config.lookupOnly === true;
}

/**
 * The configured retention in whole days, clamped to 1–30. Absent or invalid
 * reads as the 7-day default.
 */
export function resolveLookupRetentionDays(config: unknown): number {
  const raw = (config as Record<string, unknown> | null | undefined)?.lookupRetentionDays;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return LOOKUP_RETENTION_DEFAULT_DAYS;
  return Math.min(LOOKUP_RETENTION_MAX_DAYS, Math.max(LOOKUP_RETENTION_MIN_DAYS, Math.round(n)));
}

/** True when `value` is a valid stored retention: an integer from 1 to 30. */
export function isValidLookupRetentionDays(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= LOOKUP_RETENTION_MIN_DAYS && value <= LOOKUP_RETENTION_MAX_DAYS;
}

/**
 * Region roots big enough on their own to flood a lookup-only feed. Meshtastic
 * design#167 measures `msh/US` at about 100 messages a second.
 */
export const LARGE_REGION_ROOTS: readonly string[] = ['US', 'EU_868'];

/**
 * Scope guard heuristic (#6800): is this subscription wider than one country
 * root? It is when, before the first wildcard, it fixes fewer than two topic
 * levels (`#`, `msh/#`, `msh/+/#`), or when it fixes exactly a root listed in
 * {@link LARGE_REGION_ROOTS} (`msh/US/#`). `msh/CA/#` and `msh/US/TX/#` pass.
 *
 * A warning only: the form still saves.
 */
export function isTopicWiderThanCountryRoot(topic: string): boolean {
  const trimmed = topic.trim();
  if (!trimmed) return false;
  const levels = trimmed.split('/');
  const fixed: string[] = [];
  for (const level of levels) {
    if (level === '#' || level === '+') break;
    fixed.push(level);
  }
  // No wildcard at all: an exact topic, nothing to flood.
  if (fixed.length === levels.length) return false;
  if (fixed.length < 2) return true;
  return fixed.length === 2 && LARGE_REGION_ROOTS.includes(fixed[1].toUpperCase());
}

/** The subscriptions in `topics` that trip {@link isTopicWiderThanCountryRoot}. */
export function wideLookupTopics(topics: readonly string[]): string[] {
  return topics.map((t) => t.trim()).filter((t) => t && isTopicWiderThanCountryRoot(t));
}
