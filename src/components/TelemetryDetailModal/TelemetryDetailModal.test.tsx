/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import TelemetryDetailModal from './TelemetryDetailModal';
import { buildDetailSeries, normalizeZoom, useChartZoom, MIN_ZOOM_MS } from './telemetryDetail';
import type { TelemetryData } from '../../hooks/useTelemetry';

const HOUR = 3_600_000;

/** x values the stand-in chart hands to its mouse handlers. */
const dragAt = { a: 0, b: 0 };
const windowCalls: Array<{ start: number; end: number; live?: boolean; types: readonly string[] }> = [];
vi.mock('../../hooks/useTelemetry', () => ({
  useTelemetryWindow: (opts: { start: number; end: number; live?: boolean; types: readonly string[] }) => {
    windowCalls.push(opts);
    return {
      data: {
        points: [
          { nodeId: '!a', nodeNum: 1, telemetryType: 'voltage', timestamp: opts.start + 1000, value: 3.7, createdAt: 0 },
          { nodeId: '!a', nodeNum: 1, telemetryType: 'voltage', timestamp: opts.start + 2000, value: 3.8, createdAt: 0 },
        ],
        bucketMinutes: 0,
        start: opts.start,
        end: opts.end,
      },
      isLoading: false,
      error: null,
    };
  },
}));

vi.mock('../../contexts/SettingsContext', () => ({
  useSettings: () => ({ timeFormat: '24' }),
}));

// jsdom cannot lay out Recharts; stand in a chart whose buttons fire the
// mouse handlers the modal wires up, with chosen x values.
vi.mock('recharts', () => {
  const Null = () => null;
  return {
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    ComposedChart: (p: {
      onMouseDown: (s: { activeLabel?: number }) => void;
      onMouseMove: (s: { activeLabel?: number }) => void;
      onMouseUp: () => void;
      children: React.ReactNode;
    }) => (
      <div data-testid="chart">
        <button data-testid="drag-down" onClick={() => p.onMouseDown({ activeLabel: dragAt.a })} />
        <button data-testid="drag-move" onClick={() => p.onMouseMove({ activeLabel: dragAt.b })} />
        <button data-testid="drag-up" onClick={() => p.onMouseUp()} />
        {p.children}
      </div>
    ),
    Line: Null,
    XAxis: Null,
    YAxis: Null,
    CartesianGrid: Null,
    Tooltip: Null,
    ReferenceArea: () => <div data-testid="selection" />,
  };
});

const renderModal = (props: Partial<React.ComponentProps<typeof TelemetryDetailModal>> = {}) => {
  const onClose = vi.fn();
  render(
    <TelemetryDetailModal
      nodeId="!a"
      telemetryType="voltage"
      title="Node - Voltage"
      unit="V"
      color="red"
      baseUrl=""
      sourceId="src-A"
      initialHours={24}
      toDisplay={v => v}
      onClose={onClose}
      {...props}
    />
  );
  return { onClose };
};

const last = () => windowCalls[windowCalls.length - 1];

const drag = (a: number, b: number) => {
  dragAt.a = a;
  dragAt.b = b;
  fireEvent.click(screen.getByTestId('drag-down'));
  fireEvent.click(screen.getByTestId('drag-move'));
  fireEvent.click(screen.getByTestId('drag-up'));
};

describe('TelemetryDetailModal (#6598)', () => {
  beforeEach(() => {
    windowCalls.length = 0;
  });

  it('opens on the dashboard range as a live window and shows raw resolution', () => {
    renderModal({ initialHours: 24 });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(last().end - last().start).toBe(24 * HOUR);
    expect(last().live).toBe(true);
    expect(last().types).toEqual(['voltage']);
    expect(screen.getByTestId('telemetry-detail-range-24').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('telemetry-detail-resolution').textContent).toContain('telemetry_detail.resolution_raw');
  });

  it('opens an unlisted dashboard range on the next wider choice', () => {
    renderModal({ initialHours: 48 });
    expect(last().end - last().start).toBe(72 * HOUR);
    windowCalls.length = 0;
    renderModal({ initialHours: 5000 });
    expect(last().end - last().start).toBe(720 * HOUR);
  });

  it('has its own time range, independent of the dashboard', () => {
    renderModal({ initialHours: 24 });
    fireEvent.click(screen.getByTestId('telemetry-detail-range-6'));
    expect(last().end - last().start).toBe(6 * HOUR);
    expect(screen.getByTestId('telemetry-detail-range-6').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('telemetry-detail-range-720'));
    expect(last().end - last().start).toBe(720 * HOUR);
  });

  it('reads both paxcounter series', () => {
    renderModal({ telemetryType: 'paxcounterWifi', secondaryType: 'paxcounterBle' });
    expect(last().types).toEqual(['paxcounterWifi', 'paxcounterBle']);
  });

  it('closes from the close button and from Escape', () => {
    const { onClose } = renderModal();
    fireEvent.click(screen.getByLabelText('Close dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('drag zooms to a fixed window (fetching it) and double-click resets', () => {
    renderModal({ initialHours: 24 });
    const { start } = last();
    drag(start + 2 * HOUR, start + HOUR);
    expect(last().start).toBe(start + HOUR);
    expect(last().end).toBe(start + 2 * HOUR);
    expect(last().live).toBe(false);
    // No range reads as selected while zoomed.
    expect(screen.getByTestId('telemetry-detail-range-24').getAttribute('aria-pressed')).toBe('false');

    fireEvent.doubleClick(screen.getByTestId('telemetry-detail-chart'));
    expect(last().live).toBe(true);
    expect(last().end - last().start).toBe(24 * HOUR);
  });

  it('the reset button also leaves the zoom; picking a range clears it too', () => {
    renderModal({ initialHours: 24 });
    const reset = screen.getByLabelText('telemetry_detail.reset_zoom') as HTMLButtonElement;
    expect(reset.disabled).toBe(true);
    const { start } = last();
    drag(start, start + HOUR);
    expect(reset.disabled).toBe(false);
    fireEvent.click(reset);
    expect(last().live).toBe(true);

    drag(start, start + HOUR);
    fireEvent.click(screen.getByTestId('telemetry-detail-range-1'));
    expect(last().live).toBe(true);
    expect(last().end - last().start).toBe(HOUR);
  });

  it('ignores a drag too narrow to be a zoom', () => {
    renderModal();
    const { start } = last();
    drag(start, start + 1000);
    expect(last().live).toBe(true);
  });
});

describe('telemetryDetail helpers (#6598)', () => {
  const row = (telemetryType: string, timestamp: number, value: number): TelemetryData => ({
    nodeId: '!a', nodeNum: 1, telemetryType, timestamp, value, createdAt: 0,
  });

  it('buildDetailSeries sorts, scales, merges a second series and breaks long gaps', () => {
    const pts = buildDetailSeries(
      [row('w', 2000, 2), row('w', 1000, 1), row('b', 1000, 5), row('w', 1000 + 4 * HOUR, 3), row('other', 1500, 9)],
      'w',
      v => v * 10,
      'b'
    );
    expect(pts.map(p => p.timestamp)).toEqual([1000, 2000, 2001, 1000 + 4 * HOUR]);
    expect(pts[0]).toEqual({ timestamp: 1000, value: 10, value2: 50 });
    expect(pts[2].value).toBeNull();
  });

  it('normalizeZoom orders the ends and rejects narrow spans', () => {
    expect(normalizeZoom(5 * MIN_ZOOM_MS, MIN_ZOOM_MS)).toEqual([MIN_ZOOM_MS, 5 * MIN_ZOOM_MS]);
    expect(normalizeZoom(0, MIN_ZOOM_MS - 1)).toBeNull();
    expect(normalizeZoom(NaN, 1)).toBeNull();
  });

  it('useChartZoom tracks the selection while dragging', () => {
    const { result } = renderHook(() => useChartZoom());
    act(() => result.current.onMouseDown({ activeLabel: 0 }));
    act(() => result.current.onMouseMove({ activeLabel: 10 * MIN_ZOOM_MS }));
    expect(result.current.selection).toEqual([0, 10 * MIN_ZOOM_MS]);
    act(() => result.current.onMouseUp());
    expect(result.current.selection).toBeNull();
    expect(result.current.zoom).toEqual([0, 10 * MIN_ZOOM_MS]);
    act(() => result.current.reset());
    expect(result.current.zoom).toBeNull();
  });

  it('useChartZoom ignores moves with no drag and a press off the data', () => {
    const { result } = renderHook(() => useChartZoom());
    act(() => result.current.onMouseMove({ activeLabel: 5 }));
    expect(result.current.selection).toBeNull();
    act(() => result.current.onMouseDown({}));
    act(() => result.current.onMouseUp());
    expect(result.current.zoom).toBeNull();
  });
});
