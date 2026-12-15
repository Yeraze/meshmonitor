/**
 * The data of the cross-source Telemetry Dashboard's graphs view (#5896),
 * shared by UnifiedTelemetryGraphs and the Workspace's Overview › Telemetry
 * (#6365): the range (kept in this browser), the favorited series, the source
 * filter, sections by category in the user's saved order (#6829), Y-axis
 * ranges and removing a favorite.
 * Fetched once on load, on a range change and on `fetchSeries`: no polling.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import apiService, { ApiError } from '../../services/api';
import { setTelemetryFavorite } from '../../services/telemetryFavorites';
import { resolveSourceColor } from '../../utils/sourceColors';
import { ALL_TELEMETRY_RANGE_PRESETS } from '../../utils/telemetryRangePresets';
import { useTelemetryRangePresets, useTelemetryStoredDays } from '../../hooks/useTelemetryRangePresets';
import type { TelemetryWindow } from '../../utils/telemetryCustomRange';
import { TELEMETRY_CATEGORY_ORDER, type TelemetryCategory } from '../../utils/telemetryCategory';
import type { CombinedSeries } from '../CombinedTelemetryChart/CombinedTelemetryChart';
import { parseChartYRangeMap, withChartYRange, type ChartYRange } from '../../utils/chartYRange';
import {
  MAX_TELEMETRY_ORDER_PANELS,
  MAX_TELEMETRY_ORDER_SECTIONS,
  moveKey,
  sortBySavedOrder,
  telemetryPanelKey,
  withOrderedKeys,
  type TelemetryPanelOrder,
} from '../../utils/telemetryPanelOrder';
import { useTelemetryPanelOrder } from './useTelemetryPanelOrder';

const RANGE_STORAGE_KEY = 'unifiedTelemetryHours';
const DEFAULT_HOURS = 24;
/**
 * Fixed Y-axis ranges (#6348) for this cross-source view. It spans sources, so
 * there is no one source's dashboard config to hold them; like the range
 * choice above they live in this browser.
 */
const Y_RANGE_STORAGE_KEY = 'unifiedTelemetryYRanges';

function loadYRanges(): Record<string, ChartYRange> {
  try {
    return parseChartYRangeMap(localStorage.getItem(Y_RANGE_STORAGE_KEY));
  } catch {
    return {};
  }
}

function loadHours(): number {
  try {
    const saved = parseFloat(localStorage.getItem(RANGE_STORAGE_KEY) ?? '');
    if (ALL_TELEMETRY_RANGE_PRESETS.some((p) => p.hours === saved)) return saved;
  } catch {
    // Storage blocked: use the default.
  }
  return DEFAULT_HOURS;
}

export interface TelemetrySection {
  category: TelemetryCategory;
  items: CombinedSeries[];
}

/** Group by category, then put sections and the panels in each in the saved order. */
function orderedSections(list: CombinedSeries[], order: TelemetryPanelOrder): TelemetrySection[] {
  const by = new Map<TelemetryCategory, CombinedSeries[]>();
  for (const s of list) {
    const cat = (TELEMETRY_CATEGORY_ORDER as string[]).includes(s.category) ? (s.category as TelemetryCategory) : 'other';
    let items = by.get(cat);
    if (!items) by.set(cat, (items = []));
    items.push(s);
  }
  const categories = sortBySavedOrder(TELEMETRY_CATEGORY_ORDER.filter((c) => by.has(c)), (c) => c, order.sections);
  return categories.map((c) => ({ category: c, items: sortBySavedOrder(by.get(c)!, telemetryPanelKey, order.panels) }));
}

interface SeriesResponse {
  success: boolean;
  data: { series: CombinedSeries[] };
}

/** `reloadToken`: bumped by the caller to force a refetch (a favorite changed elsewhere). */
export function useUnifiedTelemetrySeries(reloadToken = 0) {
  const { t } = useTranslation();
  const [hours, setHours] = useState<number>(loadHours);
  const presets = useTelemetryRangePresets();
  const storedDays = useTelemetryStoredDays();
  // A custom start/end window (#6829) replaces `hours` while set; not kept in
  // this browser, since a fixed past window would look stale next visit.
  const [customRange, setCustomRange] = useState<TelemetryWindow | null>(null);
  const [series, setSeries] = useState<CombinedSeries[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  const [yRanges, setYRanges] = useState<Record<string, ChartYRange>>(loadYRanges);

  const changeYRange = useCallback((key: string, range: ChartYRange | null) => {
    setYRanges((prev) => {
      const next = withChartYRange(prev, key, range);
      try {
        localStorage.setItem(Y_RANGE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage blocked: the range lasts for this visit only.
      }
      return next;
    });
  }, []);

  const fetchSeries = useCallback(async () => {
    setLoading(true);
    try {
      const query = customRange
        ? `start=${Math.floor(customRange.startMs)}&end=${Math.ceil(customRange.endMs)}`
        : `hours=${hours}`;
      const res = await apiService.get<SeriesResponse>(`/api/unified/telemetry/series?${query}`);
      setSeries(res?.data?.series ?? []);
      setFetchedAt(Date.now());
      setError('');
    } catch (err) {
      setError(err instanceof ApiError ? t('unified.telemetry.failed') : t('unified.telemetry.network_error'));
    } finally {
      setLoading(false);
    }
  }, [hours, customRange, t]);

  useEffect(() => {
    void fetchSeries();
  }, [fetchSeries, reloadToken]);

  const chooseHours = (h: number) => {
    setCustomRange(null);
    setHours(h);
    try {
      localStorage.setItem(RANGE_STORAGE_KEY, String(h));
    } catch {
      // Storage blocked: the choice lasts for this visit only.
    }
  };

  // Every source with a line, in first-seen order: a stable colour per source
  // and the filter's options.
  const sources = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of series) for (const l of s.lines) if (!seen.has(l.sourceId)) seen.set(l.sourceId, l.sourceName);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [series]);
  const sourceIds = useMemo(() => sources.map((s) => s.id), [sources]);
  const colorFor = useCallback((sourceId: string) => resolveSourceColor(sourceId, sourceIds), [sourceIds]);

  const visible = useMemo(() => {
    if (!sourceFilter) return series;
    return series
      .map((s) => ({ ...s, lines: s.lines.filter((l) => l.sourceId === sourceFilter) }))
      .filter((s) => s.lines.length > 0);
  }, [series, sourceFilter]);

  const { order, canSave: canReorder, save: saveOrder, saveFailed: orderSaveFailed } = useTelemetryPanelOrder();
  const sections = useMemo(() => orderedSections(visible, order), [visible, order]);
  // Moves work on every series, not just the ones shown, so a panel hidden by
  // a filter keeps its place.
  const allSections = useMemo(() => orderedSections(series, order), [series, order]);

  /** Move panel `active` to where panel `over` sits in section `category`. */
  const movePanel = useCallback((category: TelemetryCategory, active: string, over: string) => {
    const keys = allSections.find((s) => s.category === category)?.items.map(telemetryPanelKey) ?? [];
    const next = moveKey(keys, active, over);
    if (next.every((k, i) => k === keys[i])) return;
    void saveOrder({ ...order, panels: withOrderedKeys(order.panels, next, MAX_TELEMETRY_ORDER_PANELS) });
  }, [allSections, order, saveOrder]);

  /** Move section `active` to where section `over` sits. */
  const moveSection = useCallback((active: TelemetryCategory, over: TelemetryCategory) => {
    const keys = allSections.map((s) => s.category as string);
    const next = moveKey(keys, active, over);
    if (next.every((k, i) => k === keys[i])) return;
    void saveOrder({ ...order, sections: withOrderedKeys(order.sections, next, MAX_TELEMETRY_ORDER_SECTIONS) });
  }, [allSections, order, saveOrder]);

  const timeRange = useMemo<[number, number]>(
    () => (customRange ? [customRange.startMs, customRange.endMs] : [fetchedAt - hours * 3600 * 1000, fetchedAt]),
    [fetchedAt, hours, customRange],
  );

  // Remove a series from every favorites list the viewer may change. A list on
  // a source they cannot change keeps it, so the chart may stay.
  const removeFavorite = useCallback(async (s: CombinedSeries) => {
    const key = `${s.subjectKey}|${s.type}`;
    const editable = s.lines.filter((l) => l.favorited && l.canEditFavorite);
    setBusyKey(key);
    try {
      await Promise.all(editable.map((l) => setTelemetryFavorite(l.sourceId, s.subjectKey, s.favoriteType, false)));
    } catch {
      setError(t('unified.telemetry.favorite_failed'));
    } finally {
      setBusyKey(null);
      void fetchSeries();
    }
  }, [fetchSeries, t]);

  return {
    hours, chooseHours, series, loading, error, sourceFilter, setSourceFilter, busyKey, yRanges, changeYRange,
    fetchSeries, sources, colorFor, sections, timeRange, removeFavorite, presets,
    customRange, setCustomRange, storedDays,
    canReorder, movePanel, moveSection, orderSaveFailed,
  };
}
