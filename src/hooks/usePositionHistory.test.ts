/**
 * @vitest-environment jsdom
 *
 * usePositionHistory reloads the selected node's trail from what it needs (#6365): the node list
 * gets a new identity on every poll, and a poll that changes nothing about the selected node must
 * not restart the paged load (the trail shrank to page 1 and refilled on every poll).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { DeviceInfo } from '../types/device';

const setPositionHistory = vi.fn();
const setPositionHistoryTotalFixes = vi.fn();
vi.mock('../contexts/MapContext', () => ({
  useMapContext: () => ({ setPositionHistory, setPositionHistoryTotalFixes }),
}));
const fetchAssetTrack = vi.fn();
vi.mock('./useAssetTracking', () => ({ fetchAssetTrack: (...a: unknown[]) => fetchAssetTrack(...a) }));

import { usePositionHistory, type UsePositionHistoryParams } from './usePositionHistory';

const node = (overrides: Partial<DeviceInfo> = {}): DeviceInfo => ({
  nodeNum: 0xbeef,
  user: { id: '!0000beef', longName: 'Walker', shortName: 'WLK' },
  position: { latitude: 37.9, longitude: 23.7 },
  positionTimestamp: 1_000,
  isMobile: true,
  lastHeard: 100,
  snr: 5,
  ...overrides,
} as DeviceInfo);

const fixes = [{ latitude: 37.9, longitude: 23.7, timestamp: 900 }];

function setup(nodes: DeviceInfo[]) {
  // One page, then an empty page ends the walk.
  const authFetch = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => fixes })
    .mockResolvedValue({ ok: true, json: async () => [] });
  const params = (n: DeviceInfo[]): UsePositionHistoryParams => ({
    selectedNodeId: '!0000beef', nodes: n, baseUrl: '', sourceId: 'src-1', authFetch,
  });
  const hook = renderHook((p: UsePositionHistoryParams) => usePositionHistory(p), { initialProps: params(nodes) });
  return { authFetch, rerenderWith: (n: DeviceInfo[]) => hook.rerender(params(n)) };
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 200)); });

describe('usePositionHistory reloads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchAssetTrack.mockResolvedValue({ totalFixes: 1, segments: [] });
  });

  it('a poll with unchanged data does not refetch the trail', async () => {
    const { authFetch, rerenderWith } = setup([node()]);
    await settle();
    const calls = authFetch.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    // A new poll: new array and node objects, other fields moved, the selected node's fix did not.
    rerenderWith([node({ lastHeard: 200, snr: 7 }), node({ nodeNum: 1, user: { id: '!00000001' } as DeviceInfo['user'] })]);
    await settle();
    expect(authFetch.mock.calls.length).toBe(calls);
  });

  it('a new fix for the selected node reloads the trail', async () => {
    const { authFetch, rerenderWith } = setup([node()]);
    await settle();
    const calls = authFetch.mock.calls.length;
    rerenderWith([node({ position: { latitude: 38, longitude: 23.8 }, positionTimestamp: 2_000 })]);
    await settle();
    expect(authFetch.mock.calls.length).toBeGreaterThan(calls);
  });

  it('a tracked asset is not refetched on an unchanged poll', async () => {
    const { rerenderWith } = setup([node({ asset: { retentionDays: 7 } })]);
    await settle();
    expect(fetchAssetTrack).toHaveBeenCalledTimes(1);
    rerenderWith([node({ asset: { retentionDays: 7 }, lastHeard: 300 })]);
    await settle();
    expect(fetchAssetTrack).toHaveBeenCalledTimes(1);
  });

  it('the node turning non-mobile clears the trail', async () => {
    const { rerenderWith } = setup([node()]);
    await settle();
    setPositionHistory.mockClear();
    rerenderWith([node({ isMobile: false })]);
    await settle();
    expect(setPositionHistory).toHaveBeenCalledWith([]);
  });
});
