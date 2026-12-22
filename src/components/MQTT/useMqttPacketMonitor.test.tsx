/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useCsrfFetch', () => ({ useCsrfFetch: () => fetchMock }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ hasPermission: () => true, authStatus: { user: { isAdmin: true } } }),
}));
vi.mock('../../hooks/useServerData', () => ({ useNodes: () => ({ nodes: [] }) }));

import { useMqttPacketMonitor } from './useMqttPacketMonitor';

const json = (body: unknown, ok = true, status = 200) =>
  Promise.resolve({ ok, status, json: () => Promise.resolve(body) });

describe('useMqttPacketMonitor retention limits', () => {
  it('a failed save after a successful one shows the last saved limit, not the original', async () => {
    let saves = 0;
    fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
      if (url.endsWith('/api/settings')) {
        saves += 1;
        return saves === 1 ? json({}) : json({}, false, 500);
      }
      if (init?.method === 'DELETE') return json({});
      return json({ data: { packets: [], total: 0, enabled: true, maxCount: 5000, maxAgeHours: 24, gateways: [] } });
    });

    const { result } = renderHook(() => useMqttPacketMonitor('', 'src1'));
    await waitFor(() => expect(result.current.maxCount).toBe(5000));

    await act(async () => { result.current.setMaxCount(100); });
    await act(async () => { await result.current.saveSettings({ mqtt_packet_log_max_count: '100' }); });
    expect(result.current.maxCount).toBe(100);

    await act(async () => { result.current.setMaxCount(200); });
    await act(async () => { await result.current.saveSettings({ mqtt_packet_log_max_count: '200' }); });
    expect(result.current.maxCount).toBe(100);
  });
});

// The gateway choice moved from one shared key to one key per source. A source
// with no choice of its own starts from the old shared key; the old key is kept
// (#6365).
describe('useMqttPacketMonitor gateway choice', () => {
  const LEGACY = 'mqttPacketMonitor.selectedGateways';
  const packetsUrls = () =>
    fetchMock.mock.calls
      .map(([u]) => new URL(String(u), 'http://localhost'))
      .filter((u) => u.pathname.endsWith('/mqtt/packets'));

  beforeEach(() => {
    localStorage.clear();
    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      json({ data: { packets: [], total: 0, enabled: true, maxCount: 5000, maxAgeHours: 24, gateways: [] } }),
    );
  });

  it('a source with no saved choice starts from the old shared key, which is kept', async () => {
    localStorage.setItem(LEGACY, JSON.stringify(['!11111111']));
    const { result } = renderHook(() => useMqttPacketMonitor('', 'src1'));

    expect(result.current.selectedGateways).toEqual(['!11111111']);
    await waitFor(() => expect(packetsUrls().some((u) => u.searchParams.get('gateways') === '!11111111')).toBe(true));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(`${LEGACY}:src1`)!)).toEqual(['!11111111']));
    expect(JSON.parse(localStorage.getItem(LEGACY)!)).toEqual(['!11111111']);
  });

  it("a source's own choice wins over the old key, an empty one included", async () => {
    localStorage.setItem(LEGACY, JSON.stringify(['!11111111']));
    localStorage.setItem(`${LEGACY}:src1`, JSON.stringify([]));
    localStorage.setItem(`${LEGACY}:src2`, JSON.stringify(['!22222222']));

    const { result, rerender } = renderHook(({ id }) => useMqttPacketMonitor('', id), { initialProps: { id: 'src1' } });
    expect(result.current.selectedGateways).toEqual([]);
    rerender({ id: 'src2' });
    expect(result.current.selectedGateways).toEqual(['!22222222']);
  });

  it('starts with none when storage throws', async () => {
    const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    try {
      const { result } = renderHook(() => useMqttPacketMonitor('', 'src1'));
      expect(result.current.selectedGateways).toEqual([]);
      await waitFor(() => expect(packetsUrls().length).toBeGreaterThan(0));
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});
