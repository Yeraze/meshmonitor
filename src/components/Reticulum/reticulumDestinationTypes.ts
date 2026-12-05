/**
 * Pure helpers for the Reticulum Destinations view's type filter (#6709)
 * and the "start a conversation" actions (#6710).
 */
import type { ReticulumDestinationRow } from '../../types/reticulum';

/** Type key for rows with no `appName` (never announced with app data). */
export const UNKNOWN_DESTINATION_TYPE = '__unknown__';

/**
 * Full `appName.aspects` type key, e.g. `lxmf.delivery` or
 * `nomadnetwork.node`. Just `appName` when there are no aspects, and
 * {@link UNKNOWN_DESTINATION_TYPE} when there is no `appName`.
 */
export function destinationTypeKey(row: Pick<ReticulumDestinationRow, 'appName' | 'aspects'>): string {
  const app = row.appName?.trim();
  if (!app) return UNKNOWN_DESTINATION_TYPE;
  const aspects = row.aspects?.trim();
  return aspects ? `${app}.${aspects}` : app;
}

export interface DestinationTypeOption {
  key: string;
  count: number;
}

/**
 * Distinct type keys present in `rows`, sorted by count (desc), then key.
 * The unknown bucket always comes last.
 */
export function buildDestinationTypeOptions(
  rows: ReadonlyArray<Pick<ReticulumDestinationRow, 'appName' | 'aspects'>>,
): DestinationTypeOption[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = destinationTypeKey(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const isUnknown = (key: string) => (key === UNKNOWN_DESTINATION_TYPE ? 1 : 0);
  return Array.from(counts, ([key, count]) => ({ key, count }))
    .sort((a, b) => isUnknown(a.key) - isUnknown(b.key) || b.count - a.count || a.key.localeCompare(b.key));
}

/** True for an LXMF delivery destination — the only kind an LXMF message reaches. */
export function isLxmfDeliveryDestination(row: Pick<ReticulumDestinationRow, 'appName' | 'aspects'>): boolean {
  return destinationTypeKey(row) === 'lxmf.delivery';
}

/** A Reticulum destination hash is 16 bytes: 32 hex characters. */
export function isReticulumDestinationHash(value: string): boolean {
  return /^[0-9a-f]{32}$/i.test(value.trim());
}

function typeFilterStorageKey(sourceId: string): string {
  return `reticulum.destinations.typeFilter.${sourceId}`;
}

/** Saved type selection for a source; `[]` when none or storage is unavailable. */
export function loadDestinationTypeFilter(sourceId: string | undefined): string[] {
  if (!sourceId) return [];
  try {
    const raw = window.localStorage.getItem(typeFilterStorageKey(sourceId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function saveDestinationTypeFilter(sourceId: string | undefined, types: string[]): void {
  if (!sourceId) return;
  try {
    if (types.length === 0) {
      window.localStorage.removeItem(typeFilterStorageKey(sourceId));
    } else {
      window.localStorage.setItem(typeFilterStorageKey(sourceId), JSON.stringify(types));
    }
  } catch {
    // Private window / blocked storage: the filter still works, it just isn't remembered.
  }
}

/** Server `code` for a send to a hash the bridge has no path/identity for (#6710). */
export const RETICULUM_DESTINATION_UNKNOWN = 'RETICULUM_DESTINATION_UNKNOWN';

/** Server `code` when the shared `messageLimiter` rejects a send (429). */
export const RETICULUM_RATE_LIMITED = 'RATE_LIMITED';
