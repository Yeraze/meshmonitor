/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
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
