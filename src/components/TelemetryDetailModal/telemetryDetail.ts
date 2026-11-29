/**
 * Pure helpers for the telemetry detail modal (#6598): the range choices, the
 * series builder and the drag-to-zoom state.
 */
import { useCallback, useState } from 'react';
import type { TelemetryData } from '../../hooks/useTelemetry';

/** The modal's own range choices, in hours. */
export const DETAIL_RANGE_HOURS = [1, 6, 24, 72, 168, 720] as const;

/** A drag narrower than this is a click, not a zoom. */
export const MIN_ZOOM_MS = 60_000;

/** A break longer than this draws as a gap in the line. */
const GAP_MS = 3 * 60 * 60 * 1000;

export interface DetailPoint {
  timestamp: number;
  value: number | null;
  /** The second series (paxcounter BLE), when there is one. */
  value2?: number | null;
}

/**
 * Merge `primaryType` (and an optional `secondaryType`) rows into chart points
 * sorted by time, mapped to the display unit, with a null point in each long
 * gap so the line breaks there.
 */
export function buildDetailSeries(
  rows: readonly TelemetryData[],
  primaryType: string,
  toDisplay: (v: number) => number,
  secondaryType?: string
): DetailPoint[] {
  const byTs = new Map<number, DetailPoint>();
  for (const row of rows) {
    const isPrimary = row.telemetryType === primaryType;
    if (!isPrimary && row.telemetryType !== secondaryType) continue;
    const ts = Number(row.timestamp);
    const point = byTs.get(ts) ?? { timestamp: ts, value: null, ...(secondaryType ? { value2: null } : {}) };
    if (isPrimary) point.value = toDisplay(row.value);
    else point.value2 = toDisplay(row.value);
    byTs.set(ts, point);
  }
  const sorted = [...byTs.values()].sort((a, b) => a.timestamp - b.timestamp);
  const out: DetailPoint[] = [];
  sorted.forEach((p, i) => {
    out.push(p);
    const next = sorted[i + 1];
    if (next && next.timestamp - p.timestamp > GAP_MS) {
      out.push({ timestamp: p.timestamp + 1, value: null, ...(secondaryType ? { value2: null } : {}) });
    }
  });
  return out;
}

/** The drag's two ends as an ordered window, or null when too narrow. */
export function normalizeZoom(a: number, b: number, minMs: number = MIN_ZOOM_MS): [number, number] | null {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return hi - lo >= minMs ? [lo, hi] : null;
}

/** What Recharts hands chart mouse handlers; only the x value matters here. */
interface ChartPointerState {
  activeLabel?: string | number;
}

const labelOf = (state: ChartPointerState | null | undefined): number | null => {
  if (state?.activeLabel === undefined || state.activeLabel === '') return null;
  const n = Number(state.activeLabel);
  return Number.isFinite(n) ? n : null;
};

/**
 * Drag-to-zoom state for a time-axis chart. Drag sets `selection`; release
 * zooms to it; `reset` returns to the base window.
 */
export function useChartZoom() {
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const [dragStart, setDragStart] = useState<number | null>(null);
  const [dragEnd, setDragEnd] = useState<number | null>(null);

  const onMouseDown = useCallback((state: ChartPointerState | null | undefined) => {
    const x = labelOf(state);
    setDragStart(x);
    setDragEnd(x);
  }, []);

  const onMouseMove = useCallback(
    (state: ChartPointerState | null | undefined) => {
      if (dragStart === null) return;
      const x = labelOf(state);
      if (x !== null) setDragEnd(x);
    },
    [dragStart]
  );

  const onMouseUp = useCallback(() => {
    if (dragStart !== null && dragEnd !== null) {
      const next = normalizeZoom(dragStart, dragEnd);
      if (next) setZoom(next);
    }
    setDragStart(null);
    setDragEnd(null);
  }, [dragStart, dragEnd]);

  const reset = useCallback(() => {
    setZoom(null);
    setDragStart(null);
    setDragEnd(null);
  }, []);

  const selection: [number, number] | null =
    dragStart !== null && dragEnd !== null && dragStart !== dragEnd
      ? [Math.min(dragStart, dragEnd), Math.max(dragStart, dragEnd)]
      : null;

  return { zoom, selection, onMouseDown, onMouseMove, onMouseUp, reset };
}
