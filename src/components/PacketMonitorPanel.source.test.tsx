/**
 * @vitest-environment jsdom
 *
 * The packet monitor panel works on the source it is shown for (#6365): the
 * relay guess reads that source's direct-neighbour RSSI, not every readable
 * source's, and Pop out opens the window for that source, so its per-source
 * permission check passes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const monitor = vi.hoisted(() => ({ sourceId: 'src-a' as string | null }));
vi.mock('./usePacketMonitor', async (orig) => ({
  ...(await orig<typeof import('./usePacketMonitor')>()),
  usePacketMonitor: () => ({
    sourceId: monitor.sourceId, canView: true, canWriteSettings: false, deviceInfo: null, nodes: [],
    autoScroll: true, setAutoScroll: vi.fn(), filters: { search: '' }, setFilters: vi.fn(), timeWindow: 'all',
    setTimeWindow: vi.fn(), showFilters: false, setShowFilters: vi.fn(), hideOwnPackets: false, setHideOwnPackets: vi.fn(),
    captureEnabled: null, togglingCapture: false, handleToggleCapture: vi.fn(), fromNodeOptions: [], relayFilterOptions: [],
    packets: [], hiddenCount: 0, total: 0, loading: false, loadingMore: false, hasMore: false, rateLimitError: null,
    loadMore: vi.fn(), fetchPackets: vi.fn(), handleExport: vi.fn(),
  }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ authStatus: { authenticated: true, user: { isAdmin: false } } }) }));
vi.mock('../contexts/SettingsContext', () => ({ useSettings: () => ({ timeFormat: '24', dateFormat: 'MM/DD/YYYY' }) }));
vi.mock('../hooks/usePublicInstanceView', () => ({ usePublicInstanceView: () => ({ active: false }) }));
vi.mock('../services/api', async (orig) => {
  const actual = await orig<typeof import('../services/api')>();
  actual.default.getDirectNeighborStats = vi.fn().mockResolvedValue({});
  return actual;
});
vi.mock('../utils/packetMonitorPopout', () => ({ openPacketMonitorPopout: vi.fn() }));

import PacketMonitorPanel from './PacketMonitorPanel';
import apiService from '../services/api';
import { openPacketMonitorPopout } from '../utils/packetMonitorPopout';

beforeEach(() => {
  vi.mocked(apiService.getDirectNeighborStats).mockClear();
  vi.mocked(openPacketMonitorPopout).mockClear();
});

describe('PacketMonitorPanel on a source', () => {
  it("reads the relay estimate from the panel's own source", async () => {
    monitor.sourceId = 'src-a';
    await act(async () => { render(<PacketMonitorPanel onClose={vi.fn()} />); });
    expect(apiService.getDirectNeighborStats).toHaveBeenCalledWith(24, 'src-a');
  });

  it("pops out the panel's own source", async () => {
    monitor.sourceId = 'src-a';
    await act(async () => { render(<PacketMonitorPanel onClose={vi.fn()} />); });
    fireEvent.click(screen.getByRole('button', { name: 'packet_monitor.popout' }));
    expect(openPacketMonitorPopout).toHaveBeenCalledWith('src-a');
  });

  it('with no source (a legacy single-source view) keeps the unscoped calls', async () => {
    monitor.sourceId = null;
    await act(async () => { render(<PacketMonitorPanel onClose={vi.fn()} />); });
    expect(apiService.getDirectNeighborStats).toHaveBeenCalledWith(24, undefined);
    fireEvent.click(screen.getByRole('button', { name: 'packet_monitor.popout' }));
    expect(openPacketMonitorPopout).toHaveBeenCalledWith(null);
  });
});
