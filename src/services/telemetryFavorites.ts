/**
 * Add or remove one telemetry favorite on one source (#5896).
 *
 * Favorites stay per source: a JSON `[{ nodeId, telemetryType }]` list under
 * that source's `telemetryFavorites` setting, shared by every user of the
 * source. The cross-source dashboard shows the union of those lists and
 * writes each change to the list of the source it belongs to, which needs
 * `settings:write` there. Read-modify-write, like `useToggleFavorite`: the
 * settings API only takes the whole list.
 */
import apiService from './api.js';

export interface FavoriteEntry {
  nodeId: string;
  telemetryType: string;
}

function parseFavorites(raw: unknown): FavoriteEntry[] {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is FavoriteEntry =>
        !!f && typeof f === 'object'
        && typeof (f as FavoriteEntry).nodeId === 'string'
        && typeof (f as FavoriteEntry).telemetryType === 'string',
    );
  } catch {
    return [];
  }
}

/** Re-read one source's list, apply `edit`, write it back. `sourceId` null: the unscoped setting. */
async function rewriteFavorites(
  sourceId: string | null,
  edit: (list: FavoriteEntry[]) => FavoriteEntry[],
): Promise<void> {
  const query = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
  const settings = await apiService.get<Record<string, unknown>>(`/api/settings${query}`);
  const list = edit(parseFavorites(settings?.telemetryFavorites));
  await apiService.post(`/api/settings${query}`, { telemetryFavorites: JSON.stringify(list) });
}

export async function setTelemetryFavorite(
  sourceId: string,
  nodeId: string,
  telemetryType: string,
  favorite: boolean,
): Promise<void> {
  await rewriteFavorites(sourceId, (current) => {
    const list = current.filter((f) => !(f.nodeId === nodeId && f.telemetryType === telemetryType));
    if (favorite) list.push({ nodeId, telemetryType });
    return list;
  });
}

/**
 * Unstar every favourite on one source that `isRemoved` picks. The list is
 * read again first, so a star added from another tab or by another user since
 * the page loaded is kept; writing back the page's own copy would drop it.
 */
export async function removeTelemetryFavorites(
  sourceId: string | null,
  isRemoved: (favorite: FavoriteEntry) => boolean,
): Promise<void> {
  await rewriteFavorites(sourceId, (current) => current.filter((f) => !isRemoved(f)));
}
