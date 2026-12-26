/**
 * MeshCoreNeighborSnrCharts and its helpers (#6948).
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
const getMock = vi.fn();
vi.mock('../../services/api', () => ({ default: { setBaseUrl: () => {}, get: (...a: unknown[]) => getMock(...a) } }));
vi.mock('../../init', () => ({ appBasename: '' }));
const mutate = vi.fn();
let favorites = new Set<string>();
vi.mock('../../hooks/useFavorites', () => ({
  useFavorites: () => ({ data: favorites }),
  useToggleFavorite: () => ({ mutate }),
}));
vi.mock('../../hooks/useNodeTimezone', () => ({ useNodeTimezone: () => ({ data: undefined }) }));
vi.mock('../NodeTimezoneControl', () => ({ default: () => null }));
vi.mock('../ToastContainer', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../TelemetryDetailModal/TelemetryDetailModal', () => ({
  default: ({ telemetryType }: { telemetryType: string }) => <div data-testid="detail" data-type={telemetryType} />,
}));
const csv = vi.fn();
vi.mock('../../utils/telemetrySeriesDisplay', () => ({ downloadTelemetryCsv: (...a: unknown[]) => csv(...a) }));
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  LineChart: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Line: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null,
}));

import { MeshCoreNeighborSnrCharts } from './MeshCoreNeighborSnrCharts';
import { neighborSnrChartData, neighborSnrType, parseNeighborSnrType } from '../../utils/meshcoreNeighborSnr';

const REP = 'a'.repeat(64);
const N1 = 'b'.repeat(64);
const H = 3_600_000;
const link = {
  neighborPublicKey: N1, neighborName: 'Hilltop', count: 2, avgSnr: 1, minSnr: -3, maxSnr: 5, lastTimestamp: 2 * H,
  points: [{ timestamp: H, snr: 5, lastHeardSecs: 60 }, { timestamp: 2 * H, snr: -3, lastHeardSecs: 90 }],
};
const reply = (links: unknown[]) => ({ success: true, data: { hours: 168, links } });

beforeEach(() => {
  vi.clearAllMocks();
  favorites = new Set();
});

describe('helpers', () => {
  it('round-trips a link type and rejects anything else', () => {
    expect(parseNeighborSnrType(neighborSnrType(N1.toUpperCase()))).toBe(N1);
    expect(parseNeighborSnrType('mc_neighbor_snr_bbbb')).toBeNull();
    expect(parseNeighborSnrType('mc_battery_volts')).toBeNull();
  });

  it('breaks the line where polling stopped, but not at a slow steady poll', () => {
    const at = (h: number) => ({ timestamp: h * H, snr: 1, lastHeardSecs: null });
    expect(neighborSnrChartData([at(0), at(12), at(24)]).filter((p) => p.snr === null)).toHaveLength(0);
    expect(neighborSnrChartData([at(0), at(1), at(2), at(9)]).filter((p) => p.snr === null)).toHaveLength(1);
    expect(neighborSnrChartData([at(0), at(1), at(9)]).filter((p) => p.snr === null)).toHaveLength(1);
    expect(neighborSnrChartData([])).toEqual([]);
  });
});

describe('MeshCoreNeighborSnrCharts', () => {
  it('renders nothing without history or on an error', async () => {
    getMock.mockResolvedValueOnce(reply([]));
    const { container, unmount } = render(<MeshCoreNeighborSnrCharts sourceId="s1" publicKey={REP} />);
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(1));
    expect(container).toBeEmptyDOMElement();
    unmount();
    getMock.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 403 }));
    const again = render(<MeshCoreNeighborSnrCharts sourceId="s1" publicKey={REP} />);
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));
    expect(again.container).toBeEmptyDOMElement();
  });

  it('draws a chart per neighbour with star, full-size view and CSV', async () => {
    getMock.mockResolvedValue(reply([link]));
    render(<MeshCoreNeighborSnrCharts sourceId="s1" publicKey={REP} />);
    expect(await screen.findByText('Hilltop (dB)')).toBeInTheDocument();
    const type = neighborSnrType(N1);

    fireEvent.click(screen.getByRole('button', { pressed: false, name: /favorite/i }));
    expect(mutate).toHaveBeenCalledWith({ nodeId: REP, telemetryType: type, currentFavorites: favorites });

    fireEvent.click(screen.getByTitle(/telemetry\.export_csv|Export CSV/));
    expect(csv).toHaveBeenCalledWith(
      [{ timestamp: H, value: 5 }, { timestamp: 2 * H, value: -3 }],
      { nodeId: REP, telemetryType: type, unit: 'dB', hours: 168 },
    );

    fireEvent.click(screen.getByTitle(/telemetry_detail\.open|Open detail/));
    expect(screen.getByTestId('detail')).toHaveAttribute('data-type', type);
  });

  it('asks for the picked range and keeps the control when it is empty', async () => {
    getMock.mockResolvedValueOnce(reply([link])).mockResolvedValue(reply([]));
    render(<MeshCoreNeighborSnrCharts sourceId="s1" publicKey={REP} />);
    fireEvent.click(await screen.findByRole('button', { name: '24h' }));
    await waitFor(() => expect(getMock.mock.lastCall![0]).toContain('hours=24'));
    await waitFor(() => expect(screen.queryByTestId('meshcore-neighbor-snr-chart')).toBeNull());
    expect(screen.getByRole('button', { name: '24h' })).toHaveAttribute('aria-pressed', 'true');
  });
});
