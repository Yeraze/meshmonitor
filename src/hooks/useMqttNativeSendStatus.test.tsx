/**
 * @vitest-environment jsdom
 *
 * A viewer without messages:read gets a 403 for a broker's send-over-MQTT status. The errored
 * query must not ask again on every new reader or window focus (Yeraze/meshmonitor#6798 review),
 * while a save's invalidation still re-reads it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';

const get = vi.hoisted(() => vi.fn());
vi.mock('../services/api', async (orig) => {
  const real = await orig<typeof import('../services/api')>();
  return { ...real, default: { ...real.default, get } };
});

import { ApiError } from '../services/api';
import { mqttNativeStatusQueryKey, useMqttNativeSendStatus } from './useMqttNativeSendStatus';

function setup() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, read: () => renderHook(() => useMqttNativeSendStatus('src-mqtt', true), { wrapper }) };
}

describe('send-over-MQTT status read refused with 403', () => {
  beforeEach(() => {
    get.mockReset();
    get.mockRejectedValue(new ApiError('Forbidden', 403));
  });

  it('is not asked again by a new reader or a window focus', async () => {
    const { read } = setup();
    read();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    read();
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("a save's invalidation still reads it again", async () => {
    const { client, read } = setup();
    read();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await act(async () => { await client.invalidateQueries({ queryKey: mqttNativeStatusQueryKey('src-mqtt') }); });
    expect(get).toHaveBeenCalledTimes(2);
  });

  // Final review: only the refused read stops asking; a good status still refreshes on focus.
  it('a good status is still refreshed when the window regains focus', async () => {
    get.mockReset();
    get.mockResolvedValue({ success: true, data: { enabled: true } });
    const { read } = setup();
    read();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    // Past the 60 s staleTime, as after a while away from the tab.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 61_000);
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// A new reader (the composer opening) asks again over a cached failure that is not a refusal:
// a 500 or a network error may be over. A 403 stays cached, as above (#6365).
describe('send-over-MQTT status read that failed without a refusal', () => {
  beforeEach(() => get.mockReset());

  it('a cached 500 is read again when a new reader mounts', async () => {
    get.mockRejectedValueOnce(new ApiError('Server error', 500));
    const { read } = setup();
    read();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));

    get.mockResolvedValueOnce({ success: true, data: { enabled: true } });
    const second = read();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(second.result.current).toEqual({ enabled: true }));
  });

  it('a cached network error is read again when a new reader mounts', async () => {
    get.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { read } = setup();
    read();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));

    get.mockResolvedValueOnce({ success: true, data: { enabled: true } });
    read();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });
});
