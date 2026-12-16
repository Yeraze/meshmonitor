/**
 * @vitest-environment jsdom
 *
 * Try again counts per source: a retry on one source must not make another source refetch
 * its cached refused status (#6840 review).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import apiService, { ApiError } from '../services/api';
import { useMqttNativeSendForm } from './useMqttNativeSendForm';
import { mqttNativeStatusQueryKey } from './useMqttNativeSendStatus';

vi.mock('./useCsrfFetch', () => ({ useCsrfFetch: () => vi.fn() }));
vi.mock('../components/ToastContainer', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

afterEach(() => vi.restoreAllMocks());

async function seedRefused(client: QueryClient, sourceId: string) {
  await client
    .fetchQuery({ queryKey: mqttNativeStatusQueryKey(sourceId), queryFn: () => Promise.reject(new ApiError('Forbidden', 403)), retry: false })
    .catch(() => undefined);
}

describe('useMqttNativeSendForm Try again', () => {
  it('resets per source: after a retry on A, a cached refusal on B is shown, not refetched', async () => {
    const client = new QueryClient();
    await seedRefused(client, 'a');
    await seedRefused(client, 'b');
    const get = vi.spyOn(apiService, 'get').mockRejectedValue(new ApiError('Forbidden', 403));
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

    const { result, rerender } = renderHook(({ sourceId }) => useMqttNativeSendForm({ baseUrl: '', sourceId }), {
      wrapper,
      initialProps: { sourceId: 'a' },
    });
    // The cached refusal is shown as is.
    await waitFor(() => expect(result.current.loadError).toBe('forbidden'));
    expect(get).not.toHaveBeenCalled();

    // Try again on A asks again.
    act(() => result.current.reload());
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.loadError).toBe('forbidden'));

    // B's cached refusal is shown without a request.
    rerender({ sourceId: 'b' });
    await waitFor(() => expect(result.current.loadError).toBe('forbidden'));
    expect(get).toHaveBeenCalledTimes(1);
  });
});
