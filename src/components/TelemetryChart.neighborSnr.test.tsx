/**
 * @vitest-environment jsdom
 *
 * A starred MeshCore neighbour link on the Dashboard (#6948). The type has no
 * telemetry rows, so the widget reads the window route, not the node's rows.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen } from '@testing-library/react';
import TelemetryChart from './TelemetryChart';
import { useTelemetry, useTelemetryWindow } from '../hooks/useTelemetry';

import { neighborSnrType } from '../utils/meshcoreNeighborSnr';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: vi.fn(),
  useTelemetryWindow: vi.fn(),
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
vi.mock('../hooks/useBatteryChemistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useBatteryChemistry')>()),
  useBatteryChemistryMap: () => ({}),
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

const NODE_ID = 'a'.repeat(64);
const TYPE = neighborSnrType('b'.repeat(64));

const renderChart = () =>
  render(
    <TelemetryChart
      id="c1"
      favorite={{ nodeId: NODE_ID, telemetryType: TYPE }}
      node={undefined}
      temperatureUnit="C"
      hours={24}
      baseUrl=""
      globalTimeRange={null}
      globalMinTime={undefined}
      onRemove={vi.fn()}
    />
  );

const answer = (neighborName: string | null) => {
  (useTelemetry as Mock).mockReturnValue({ data: undefined, isLoading: false, error: null });
  (useTelemetryWindow as Mock).mockReturnValue({
    data: {
      points: [{ nodeId: NODE_ID, nodeNum: 0, telemetryType: TYPE, timestamp: Date.now() - 60_000, value: -7.5, unit: 'dB' }],
      neighborName,
    },
    isLoading: false,
    error: null,
  });
};

beforeEach(() => vi.clearAllMocks());

describe('dashboard chart for a MeshCore neighbour link (#6948)', () => {
  it('reads the link through the window route and names the neighbour', () => {
    answer('Hilltop');
    renderChart();
    expect((useTelemetryWindow as Mock).mock.lastCall![0]).toMatchObject({ nodeId: NODE_ID, types: [TYPE], live: true, enabled: true });
    expect((useTelemetry as Mock).mock.lastCall![0]).toMatchObject({ enabled: false });
    expect(screen.getByRole('heading').textContent).toContain('Hilltop');
    expect(screen.getByText(/-7\.5/)).toBeInTheDocument();
  });

  it('falls back to the key when the neighbour has no name', () => {
    answer(null);
    renderChart();
    expect(screen.getByRole('heading').textContent).toContain('Neighbor SNR: bbbbbbbb');
  });
});
