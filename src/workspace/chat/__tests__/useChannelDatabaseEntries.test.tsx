/**
 * @vitest-environment jsdom
 *
 * A viewer with no Channel Database access gets a 403; that answer is cached as "no entries",
 * so opening channel after channel does not resend the refused request (#6840 review).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import apiService, { ApiError } from '../../../services/api';
import { useChannelDatabaseEntries } from '../useChannelDatabaseEntries';

afterEach(() => vi.restoreAllMocks());

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useChannelDatabaseEntries', () => {
  it('caches a 403 as no entries, so a second mount sends no request', async () => {
    const get = vi.spyOn(apiService, 'getChannelDatabaseEntries').mockRejectedValue(new ApiError('Forbidden', 403));
    const client = new QueryClient();
    const first = renderHook(() => useChannelDatabaseEntries(true), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(first.result.current.isPending).toBe(false));
    expect(first.result.current.entries).toEqual([]);
    first.unmount();

    const second = renderHook(() => useChannelDatabaseEntries(true), { wrapper: wrapperFor(client) });
    expect(second.result.current.isPending).toBe(false);
    expect(second.result.current.entries).toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('still surfaces other failures as errors (no entries, not cached as success)', async () => {
    const get = vi.spyOn(apiService, 'getChannelDatabaseEntries').mockRejectedValue(new ApiError('Boom', 500));
    const client = new QueryClient();
    const { result } = renderHook(() => useChannelDatabaseEntries(true), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(client.getQueryState(['channelDatabase', 'meshtastic'])?.status).toBe('error'));
    expect(result.current.entries).toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('sends nothing while disabled', () => {
    const get = vi.spyOn(apiService, 'getChannelDatabaseEntries');
    renderHook(() => useChannelDatabaseEntries(false), { wrapper: wrapperFor(new QueryClient()) });
    expect(get).not.toHaveBeenCalled();
  });
});
