/**
 * @vitest-environment jsdom
 *
 * A favorited "Battery (estimated)" chart on the Dashboard (#6674). The type
 * has no stored rows, so the widget derives it from the node's voltage rows
 * and battery chemistry, as the node-detail graphs do.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen } from '@testing-library/react';
import TelemetryChart from './TelemetryChart';
import { useTelemetry } from '../hooks/useTelemetry';

vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: vi.fn(),
  useTelemetryWindow: () => ({ data: undefined, isLoading: false, error: null }),
  useSolarIrradiance: () => ({ data: undefined }),
}));
vi.mock('../hooks/useNodeTimezone', () => ({
  useNodeTimezone: () => ({ data: undefined }),
  useSetNodeTimezone: () => ({ mutate: vi.fn(), isPending: false }),
  listTimeZones: () => [],
}));
vi.mock('../hooks/useWidgetMode', () => ({
  useWidgetMode: () => ['numeric', vi.fn()],
}));
vi.mock('../hooks/useWidgetRange', () => ({
  useWidgetRange: () => [{ min: 0, max: 100 }, vi.fn()],
}));
vi.mock('../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ timeFormat: '24h' }),
}));
vi.mock('../contexts/SourceContext', () => ({
  useSource: () => ({ sourceId: 'src-test', sourceName: 'Test Source' }),
}));
let chemistryMap: Record<string, string> = {};
vi.mock('../hooks/useBatteryChemistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useBatteryChemistry')>()),
  useBatteryChemistryMap: () => chemistryMap,
}));
vi.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));
vi.mock('recharts', () => ({
  ComposedChart: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
  Area: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

const NODE_ID = '!a1b2c3d4';

const row = (telemetryType: string, value: number, unit: string) => ({
  id: 1,
  nodeId: NODE_ID,
  telemetryType,
  timestamp: Date.now() - 60_000,
  value,
  unit,
});

const setTelemetry = (rows: Array<ReturnType<typeof row>>) =>
  (useTelemetry as Mock).mockReturnValue({ data: rows, isLoading: false, error: null });

const renderChart = () =>
  render(
    <TelemetryChart
      id={`${NODE_ID}-battery_estimated`}
      favorite={{ nodeId: NODE_ID, telemetryType: 'battery_estimated' }}
      node={undefined}
      temperatureUnit="C"
      hours={24}
      baseUrl=""
      globalTimeRange={null}
      globalMinTime={undefined}
      onRemove={vi.fn()}
    />
  );

beforeEach(() => {
  vi.clearAllMocks();
  chemistryMap = {};
});

describe('TelemetryChart: favorited battery estimate (#6674)', () => {
  it('derives the percent from voltage rows with the default chemistry', () => {
    setTelemetry([row('voltage', 4.1, 'V')]);
    renderChart();
    // 4.1 V on the NMC curve.
    expect(screen.getByText('94')).toBeTruthy();
    expect(screen.getByText('%')).toBeTruthy();
  });

  it("uses the node's chosen chemistry", () => {
    chemistryMap = { [NODE_ID]: 'lifepo4' };
    setTelemetry([row('voltage', 3.3, 'V')]);
    renderChart();
    expect(screen.getByText('60')).toBeTruthy();
  });

  it('shows no data when the node reports its own battery level', () => {
    setTelemetry([row('voltage', 4.1, 'V'), row('batteryLevel', 80, '%')]);
    renderChart();
    expect(screen.queryByText('94')).toBeNull();
    expect(screen.queryByText('80')).toBeNull();
  });
});
