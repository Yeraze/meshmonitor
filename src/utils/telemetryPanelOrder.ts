/**
 * The saved order of the Unified Telemetry graphs (#6829), shared by the
 * Classic page, the Workspace's Overview › Telemetry and the server's
 * preference validation. Pure: no DOM, no Node APIs.
 *
 * Stored per user under `telemetry.panelOrder` as `{ sections, panels }`:
 * `sections` lists category names, `panels` lists `${subjectKey}|${type}`
 * keys. A panel's place counts only among the panels of its own section.
 * Anything not in a list keeps its default order after the listed ones; a
 * listed key that no longer exists is ignored.
 */

export const TELEMETRY_PANEL_ORDER_KEY = 'telemetry.panelOrder';
export const MAX_TELEMETRY_ORDER_SECTIONS = 32;
export const MAX_TELEMETRY_ORDER_PANELS = 1000;
export const MAX_TELEMETRY_ORDER_KEY_LENGTH = 256;

export interface TelemetryPanelOrder {
  sections: string[];
  panels: string[];
}

export const EMPTY_TELEMETRY_PANEL_ORDER: TelemetryPanelOrder = { sections: [], panels: [] };

/** The stable key of one panel: one node (across sources) and one telemetry type. */
export const telemetryPanelKey = (s: { subjectKey: string; type: string }) => `${s.subjectKey}|${s.type}`;

const isKeyList = (v: unknown): v is string[] => Array.isArray(v) && v.every((k) => typeof k === 'string');

/** Read a stored value; anything malformed reads as no saved order. */
export function parseTelemetryPanelOrder(value: unknown): TelemetryPanelOrder {
  if (typeof value !== 'object' || value === null) return EMPTY_TELEMETRY_PANEL_ORDER;
  const { sections, panels } = value as Record<string, unknown>;
  return { sections: isKeyList(sections) ? sections : [], panels: isKeyList(panels) ? panels : [] };
}

/**
 * Sort `items` by their key's place in `saved`. Unlisted items follow the
 * listed ones, in their given order (the sort is stable).
 */
export function sortBySavedOrder<T>(items: readonly T[], keyOf: (item: T) => string, saved: readonly string[]): T[] {
  const rank = new Map<string, number>();
  saved.forEach((k, i) => {
    if (!rank.has(k)) rank.set(k, i);
  });
  const end = saved.length;
  return items
    .map((item, i) => ({ item, i, r: rank.get(keyOf(item)) ?? end }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}

/** Move `active` to where `over` sits in `keys`. Unknown keys leave it unchanged. */
export function moveKey(keys: readonly string[], active: string, over: string): string[] {
  const from = keys.indexOf(active);
  const to = keys.indexOf(over);
  if (from < 0 || to < 0 || from === to) return [...keys];
  const next = [...keys];
  next.splice(from, 1);
  next.splice(to, 0, active);
  return next;
}

/**
 * Save `ordered` (every key of one list, in its new order) into `saved`.
 * Keys not in `ordered` (another section's panels, or panels hidden right now)
 * keep their entries; ordered keys go last, so they rank among themselves.
 * The oldest entries drop off past `max`.
 */
export function withOrderedKeys(saved: readonly string[], ordered: readonly string[], max: number): string[] {
  const set = new Set(ordered);
  const next = [...saved.filter((k) => !set.has(k)), ...ordered];
  return next.length > max ? next.slice(next.length - max) : next;
}
