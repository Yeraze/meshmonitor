/**
 * ReticulumDestinationsView — destinations table for a Reticulum source
 * (#3960 Phase 1b WP3).
 *
 * Mirrors `MeshCoreNodesView`'s sort/filter/search/favorites-first patterns
 * (`src/components/MeshCore/MeshCoreNodesView.tsx`), simplified to a flat
 * table since destinations have no map/DM surface in Phase 1b. "Announce
 * rate" is derived here, never persisted server-side (build spec §2):
 * `announceCount / max(1, (lastSeen - firstSeen) / 1000)` announces/second,
 * rescaled to whichever of /hr or /day reads best for a given row.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReticulumDestinationRow } from '../../types/reticulum';
import { useSettings } from '../../contexts/SettingsContext';
import { formatTimeOrDate } from '../../utils/datetime';
import { UiIcon } from '../icons';
import HorizontalScroll from '../common/HorizontalScroll';
import {
  UNKNOWN_DESTINATION_TYPE,
  buildDestinationTypeOptions,
  destinationTypeKey,
  isLxmfDeliveryDestination,
  loadDestinationTypeFilter,
  saveDestinationTypeFilter,
} from './reticulumDestinationTypes';
import { useDismissOnOutside } from './useDismissOnOutside';
import { ReticulumBlockDialog } from './ReticulumBlockDialog';
import styles from './ReticulumDestinationsView.module.css';
import { copyTextToClipboard } from '../../utils/clipboard';

export interface ReticulumDestinationsViewProps {
  destinations: ReticulumDestinationRow[];
  /**
   * Callers wiring this to `useReticulum().toggleFavorite` pass an async
   * function that resolves `Promise<boolean>`; a plain sync `void` callback
   * (e.g. in tests) also fits. The return value is never awaited/used here.
   */
  onToggleFavorite: (hash: string, favorite: boolean) => void | Promise<void> | Promise<boolean>;
  loading?: boolean;
  /** Source id: keys the remembered type filter (#6709). Without it the
   *  filter still works but is not remembered. */
  sourceId?: string;
  /** Opens a DM with an `lxmf.delivery` destination (#6710). Omit it for
   *  viewers who cannot send on this source: the row action is then hidden. */
  onStartConversation?: (hash: string) => void;
  /** Blocks a destination (#6743). Omit it, and {@link onUnblockDestination},
   *  for viewers who cannot change messages on this source: the row action is
   *  then hidden. */
  onBlockDestination?: (hash: string, opts: { deleteHistory: boolean }) => Promise<boolean>;
  onUnblockDestination?: (hash: string) => Promise<boolean>;
  /** Lowercase hashes of this source's blocked destinations (#6743). */
  blockedHashes?: ReadonlySet<string>;
}

export type SortField = 'name' | 'lastSeen';
export type SortDirection = 'asc' | 'desc';

/**
 * Raw announce rate in announces/second, per the build spec §2 formula.
 * `max(1, …)` guards the freshly-seen case (lastSeen === firstSeen) from a
 * divide-by-zero.
 */
// eslint-disable-next-line react-refresh/only-export-components -- #3960 pure helper co-located with its only consumer for focused unit testing; not a component
export function computeAnnounceRatePerSecond(
  row: Pick<ReticulumDestinationRow, 'announceCount' | 'firstSeen' | 'lastSeen'>,
): number {
  const elapsedSeconds = Math.max(1, (row.lastSeen - row.firstSeen) / 1000);
  return row.announceCount / elapsedSeconds;
}

/**
 * Human-readable announce rate. The raw per-second figure from
 * {@link computeAnnounceRatePerSecond} is unreadably small for most
 * real-world announce cadences, so this rescales to /hr (when that reads as
 * at least "roughly one an hour") and falls back to /day otherwise.
 */
// eslint-disable-next-line react-refresh/only-export-components -- #3960 pure helper co-located with its only consumer for focused unit testing; not a component
export function formatAnnounceRate(
  row: Pick<ReticulumDestinationRow, 'announceCount' | 'firstSeen' | 'lastSeen'>,
): string {
  // A destination seen exactly once has no elapsed window to derive a rate
  // from — the max(1, …) clamp in computeAnnounceRatePerSecond would
  // otherwise report a misleading "1.0/hr", implying active traffic for a
  // single sighting (review finding, #3960 Phase 1b WP3).
  if (row.announceCount === 1 && row.firstSeen === row.lastSeen) {
    return '—';
  }
  const perHour = computeAnnounceRatePerSecond(row) * 3600;
  if (perHour >= 1) return `${perHour.toFixed(1)}/hr`;
  const perDay = perHour * 24;
  return `${perDay.toFixed(2)}/day`;
}

function truncateHash(hash: string): string {
  return hash.length > 12 ? `${hash.substring(0, 12)}…` : hash;
}

function renderNullable(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined) return '—';
  return digits > 0 ? value.toFixed(digits) : String(value);
}

// eslint-disable-next-line react-refresh/only-export-components -- #6365 pure helper shared with the Workspace Destinations page; not a component
export function sortRows(
  rows: ReticulumDestinationRow[],
  field: SortField,
  direction: SortDirection,
): ReticulumDestinationRow[] {
  const dir = direction === 'asc' ? 1 : -1;
  const comparator = (a: ReticulumDestinationRow, b: ReticulumDestinationRow): number => {
    if (field === 'name') {
      const an = a.displayName || a.destinationHash;
      const bn = b.displayName || b.destinationHash;
      return an.localeCompare(bn, undefined, { sensitivity: 'base' }) * dir;
    }
    return (a.lastSeen - b.lastSeen) * dir;
  };
  // Favorites-first, mirroring MeshCoreNodesView.sortRows: sort each
  // partition independently by the chosen field/direction, then concatenate
  // favorites first.
  const favorites = rows.filter(r => r.isFavorite).sort(comparator);
  const nonFavorites = rows.filter(r => !r.isFavorite).sort(comparator);
  return [...favorites, ...nonFavorites];
}

export const ReticulumDestinationsView: React.FC<ReticulumDestinationsViewProps> = ({
  destinations,
  onToggleFavorite,
  loading = false,
  sourceId,
  onStartConversation,
  onBlockDestination,
  onUnblockDestination,
  blockedHashes,
}) => {
  const { t } = useTranslation();
  const canBlock = !!onBlockDestination && !!onUnblockDestination;
  // #6743: the destination the block dialog is open for.
  const [blockTarget, setBlockTarget] = useState<ReticulumDestinationRow | null>(null);
  const { timeFormat, dateFormat } = useSettings();
  const [sortField, setSortField] = useState<SortField>('lastSeen');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [selectedTypes, setSelectedTypes] = useState<string[]>(() => loadDestinationTypeFilter(sourceId));
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const typeMenuRef = useRef<HTMLDivElement>(null);

  // Switching source restores that source's saved selection.
  useEffect(() => {
    setSelectedTypes(loadDestinationTypeFilter(sourceId));
  }, [sourceId]);

  // Close the type menu on an outside press (mouse or touch) or Escape.
  const closeTypeMenu = useCallback(() => setTypeMenuOpen(false), []);
  useDismissOnOutside(typeMenuOpen, [typeMenuRef], closeTypeMenu);

  const typeOptions = useMemo(() => buildDestinationTypeOptions(destinations), [destinations]);

  // A saved type no longer on this network is dropped quietly. Until the
  // list has loaded (still empty), keep the saved selection as-is so the
  // button shows it; with no rows there is nothing to filter anyway.
  const activeTypes = useMemo(() => {
    if (destinations.length === 0) return selectedTypes;
    const present = new Set(typeOptions.map(o => o.key));
    return selectedTypes.filter(k => present.has(k));
  }, [destinations.length, typeOptions, selectedTypes]);

  const updateTypes = useCallback((next: string[]) => {
    setSelectedTypes(next);
    saveDestinationTypeFilter(sourceId, next);
  }, [sourceId]);

  const toggleType = useCallback((key: string) => {
    updateTypes(activeTypes.includes(key) ? activeTypes.filter(k => k !== key) : [...activeTypes, key]);
  }, [activeTypes, updateTypes]);

  const typeLabel = useCallback((key: string) => (
    key === UNKNOWN_DESTINATION_TYPE ? t('reticulum.destinations.filter_unknown_type', 'Unknown') : key
  ), [t]);

  const clearFilters = useCallback(() => {
    updateTypes([]);
    setSearchQuery('');
  }, [updateTypes]);

  const handleCopyHash = useCallback(async (hash: string) => {
    try {
      if (!(await copyTextToClipboard(hash))) throw new Error('Clipboard copy failed');
    } catch {
      window.prompt(t('reticulum.destinations.copy_fallback', 'Copy this destination hash:'), hash);
    }
    setCopiedHash(hash);
    window.setTimeout(() => setCopiedHash(prev => (prev === hash ? null : prev)), 1500);
  }, [t]);

  const sorted = useMemo(
    () => sortRows(destinations, sortField, sortDirection),
    [destinations, sortField, sortDirection],
  );

  // Pipeline: sort (favorites first), then type filter, then text search.
  const typeFiltered = useMemo(() => {
    if (activeTypes.length === 0) return sorted;
    const wanted = new Set(activeTypes);
    return sorted.filter(r => wanted.has(destinationTypeKey(r)));
  }, [sorted, activeTypes]);

  const rows = useMemo(() => {
    if (!searchQuery.trim()) return typeFiltered;
    const q = searchQuery.toLowerCase();
    return typeFiltered.filter(r => (
      (r.displayName || '').toLowerCase().includes(q) ||
      (r.appName || '').toLowerCase().includes(q) ||
      (r.aspects || '').toLowerCase().includes(q) ||
      r.destinationHash.toLowerCase().includes(q)
    ));
  }, [typeFiltered, searchQuery]);

  const filtersActive = activeTypes.length > 0 || searchQuery.trim().length > 0;
  const typeButtonLabel = activeTypes.length === 0
    ? t('reticulum.destinations.filter_all_types', 'All types')
    : activeTypes.length === 1
      ? t('reticulum.destinations.filter_type_one', 'Type: {{type}}', { type: typeLabel(activeTypes[0]) })
      : t('reticulum.destinations.filter_type_selected', 'Type: {{count}} selected', { count: activeTypes.length });

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        <div className={styles.searchBar}>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('reticulum.destinations.search', 'Search destinations…')}
            aria-label={t('reticulum.destinations.search', 'Search destinations…')}
            className={styles.searchInput}
          />
          {searchQuery && (
            <button
              type="button"
              className={styles.searchClear}
              onClick={() => setSearchQuery('')}
              aria-label={t('common.clear', 'Clear')}
            >
              <UiIcon name="close" size={16} />
            </button>
          )}
        </div>
        <div className={styles.typeFilter} ref={typeMenuRef}>
          <button
            type="button"
            className={`${styles.typeFilterBtn}${activeTypes.length > 0 ? ` ${styles.typeFilterBtnActive}` : ''}`}
            onClick={() => setTypeMenuOpen(o => !o)}
            aria-haspopup="true"
            aria-expanded={typeMenuOpen}
            title={t('reticulum.destinations.filter_type', 'Filter by type')}
          >
            <UiIcon name="filter" size={14} />
            <span className={styles.typeFilterLabel}>{typeButtonLabel}</span>
          </button>
          {typeMenuOpen && (
            <div className={styles.typeMenu} role="group" aria-label={t('reticulum.destinations.filter_type', 'Filter by type')}>
              <label className={styles.typeOption}>
                <input
                  type="checkbox"
                  checked={activeTypes.length === 0}
                  onChange={() => updateTypes([])}
                />
                <span className={styles.typeOptionName}>{t('reticulum.destinations.filter_all_types', 'All types')}</span>
              </label>
              {typeOptions.map(opt => (
                <label key={opt.key} className={styles.typeOption}>
                  <input
                    type="checkbox"
                    checked={activeTypes.includes(opt.key)}
                    onChange={() => toggleType(opt.key)}
                  />
                  <span className={styles.typeOptionName}>{typeLabel(opt.key)}</span>
                  <span className={styles.typeOptionCount}>{opt.count}</span>
                </label>
              ))}
            </div>
          )}
        </div>
        <div className={styles.sortControls}>
          <select
            aria-label={t('reticulum.destinations.sort_by', 'Sort by')}
            title={t('reticulum.destinations.sort_by', 'Sort by')}
            value={sortField}
            onChange={(e) => setSortField(e.target.value as SortField)}
            className={styles.sortDropdown}
          >
            <option value="lastSeen">{t('reticulum.destinations.sort_last_heard', 'Last heard')}</option>
            <option value="name">{t('reticulum.destinations.sort_name', 'Name')}</option>
          </select>
          <button
            type="button"
            className={styles.sortDirectionBtn}
            onClick={() => setSortDirection(d => (d === 'asc' ? 'desc' : 'asc'))}
            title={sortDirection === 'asc' ? t('meshcore.ascending', 'Ascending') : t('meshcore.descending', 'Descending')}
            aria-label={sortDirection === 'asc' ? t('meshcore.ascending', 'Ascending') : t('meshcore.descending', 'Descending')}
          >
            <UiIcon name={sortDirection === 'asc' ? 'sortAscending' : 'sortDescending'} size={16} />
          </button>
        </div>
        <span className={styles.count}>{rows.length}</span>
      </div>

      {/* #4173 review N3: with no rows the message sits outside the table.
          Inside a colSpan cell it centred across the table's full 743px and
          landed off a 390px screen. With rows, the table scrolls sideways in a
          box that fades the edge still hiding columns. */}
      {rows.length === 0 ? (
        <div className={styles.emptyState} role="status">
          {loading && destinations.length === 0
            ? t('reticulum.destinations.loading', 'Loading destinations…')
            : destinations.length > 0 && filtersActive
              ? (
                <>
                  <span>{t('reticulum.destinations.filter_no_match', 'No destinations match the current filters')}</span>
                  <button type="button" className={styles.clearFiltersBtn} onClick={clearFilters}>
                    {t('reticulum.destinations.filter_clear', 'Clear filters')}
                  </button>
                </>
              )
              : t('reticulum.destinations.empty', 'No destinations seen yet')}
        </div>
      ) : (
        <HorizontalScroll className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={styles.favoriteCol} aria-label={t('reticulum.favorite.column', 'Favorite')} />
                {onStartConversation && (
                  <th className={styles.messageCol} aria-label={t('reticulum.destinations.col_message', 'Message')} />
                )}
                {canBlock && (
                  <th className={styles.messageCol} aria-label={t('reticulum.block.column', 'Block')} />
                )}
                <th>{t('reticulum.destinations.col_hash', 'Hash')}</th>
                <th>{t('reticulum.destinations.col_name', 'Name')}</th>
                <th>{t('reticulum.destinations.col_app', 'App')}</th>
                <th>{t('reticulum.destinations.col_aspects', 'Aspects')}</th>
                <th>{t('reticulum.destinations.col_hops', 'Hops')}</th>
                <th>{t('reticulum.destinations.col_rssi', 'RSSI')}</th>
                <th>{t('reticulum.destinations.col_snr', 'SNR')}</th>
                <th>{t('reticulum.destinations.col_quality', 'Quality')}</th>
                <th>{t('reticulum.destinations.col_last_heard', 'Last Heard')}</th>
                <th>{t('reticulum.destinations.col_announce_rate', 'Announce Rate')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const canMessage = !!onStartConversation && isLxmfDeliveryDestination(row);
                const blocked = !!blockedHashes?.has(row.destinationHash.toLowerCase());
                // Only lxmf.delivery destinations send messages; a blocked row
                // always keeps its Unblock button.
                const showBlock = canBlock && (blocked || isLxmfDeliveryDestination(row));
                return (
                <tr
                  key={row.destinationHash}
                  className={row.isFavorite ? styles.favoriteRow : undefined}
                  onDoubleClick={canMessage ? () => onStartConversation(row.destinationHash) : undefined}
                >
                  <td className={styles.favoriteCol}>
                    <button
                      type="button"
                      className={`${styles.favoriteBtn}${row.isFavorite ? ` ${styles.isFavorite}` : ''}`}
                      title={row.isFavorite
                        ? t('reticulum.favorite.remove', 'Remove from favorites')
                        : t('reticulum.favorite.add', 'Add to favorites')}
                      aria-label={row.isFavorite
                        ? t('reticulum.favorite.remove', 'Remove from favorites')
                        : t('reticulum.favorite.add', 'Add to favorites')}
                      aria-pressed={row.isFavorite}
                      onClick={() => onToggleFavorite(row.destinationHash, !row.isFavorite)}
                    >
                      <UiIcon name={row.isFavorite ? 'favorite' : 'favoriteOff'} size={16} />
                    </button>
                  </td>
                  {onStartConversation && (
                    <td className={styles.messageCol}>
                      {canMessage && (
                        <button
                          type="button"
                          className={styles.messageBtn}
                          title={t('reticulum.destinations.message', 'Send message')}
                          aria-label={t('reticulum.destinations.message', 'Send message')}
                          onClick={() => onStartConversation(row.destinationHash)}
                        >
                          <UiIcon name="messages" size={16} />
                        </button>
                      )}
                    </td>
                  )}
                  {canBlock && (
                    <td className={styles.messageCol}>
                      {showBlock && (
                        <button
                          type="button"
                          className={`${styles.blockBtn}${blocked ? ` ${styles.isBlocked}` : ''}`}
                          title={blocked
                            ? t('reticulum.block.unblock', 'Unblock')
                            : t('reticulum.block.action', 'Block')}
                          aria-label={blocked
                            ? t('reticulum.block.unblock_named', 'Unblock {{peer}}', { peer: row.displayName || truncateHash(row.destinationHash) })
                            : t('reticulum.block.action_named', 'Block {{peer}}', { peer: row.displayName || truncateHash(row.destinationHash) })}
                          aria-pressed={blocked}
                          data-testid="reticulum-destination-block"
                          onClick={() => (blocked ? void onUnblockDestination?.(row.destinationHash) : setBlockTarget(row))}
                        >
                          <UiIcon name="blocked" size={16} />
                        </button>
                      )}
                    </td>
                  )}
                  <td>
                    <button
                      type="button"
                      className={styles.hashBtn}
                      title={row.destinationHash}
                      onClick={() => void handleCopyHash(row.destinationHash)}
                    >
                      <span className={styles.hashText}>{truncateHash(row.destinationHash)}</span>
                      <UiIcon name="copy" size={13} />
                      {copiedHash === row.destinationHash && (
                        <span className={styles.copiedBadge}>{t('common.copied', 'Copied')}</span>
                      )}
                    </button>
                  </td>
                  <td>{row.displayName || '—'}</td>
                  <td>{row.appName || '—'}</td>
                  <td>{row.aspects || '—'}</td>
                  <td>{renderNullable(row.hops)}</td>
                  <td>{renderNullable(row.rssi)}</td>
                  <td>{renderNullable(row.snr, 1)}</td>
                  <td>{renderNullable(row.quality)}</td>
                  <td>{formatTimeOrDate(new Date(row.lastSeen), timeFormat, dateFormat)}</td>
                  <td>{formatAnnounceRate(row)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </HorizontalScroll>
      )}
      {blockTarget && onBlockDestination && (
        <ReticulumBlockDialog
          peerName={blockTarget.displayName || truncateHash(blockTarget.destinationHash)}
          onConfirm={opts => onBlockDestination(blockTarget.destinationHash, opts)}
          onClose={() => setBlockTarget(null)}
        />
      )}
    </div>
  );
};

export default ReticulumDestinationsView;
