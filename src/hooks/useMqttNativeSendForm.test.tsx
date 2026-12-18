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

const STATUS = {
  sourceId: 'a',
  enabled: true,
  readiness: { ok: true },
  identity: null,
  identityBlocker: null,
  config: { hopLimit: 3, maxPerMinute: 6, maxPerHour: 60, longName: 'MM', shortName: 'MM', rootTopic: 'msh/US', announceChannelId: null },
  rootTopicHint: null,
  effectiveRootTopic: 'msh/US',
  limits: { hardMaxPerMinute: 6, hardMaxPerHour: 60, maxHopLimit: 7, nodeInfoIntervalMs: 0, longNameMaxBytes: 39, shortNameMaxBytes: 4 },
};

async function seedRefused(client: QueryClient, sourceId: string, error: Error = new ApiError('Forbidden', 403)) {
  await client
    .fetchQuery({ queryKey: mqttNativeStatusQueryKey(sourceId), queryFn: () => Promise.reject(error), retry: false })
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

// Opening the page reads again only a cached failure that is not a refusal: a 500 or a network
// error may be over by now, while a 403 stays until Try again (#6365).
describe('useMqttNativeSendForm opening over a cached failure', () => {
  const wrapperFor = (client: QueryClient) => ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  it('reads again over a cached 500 and shows the status', async () => {
    const client = new QueryClient();
    await seedRefused(client, 'a', new ApiError('Server error', 500));
    const get = vi.spyOn(apiService, 'get').mockResolvedValue({ success: true, data: STATUS });

    const { result } = renderHook(() => useMqttNativeSendForm({ baseUrl: '', sourceId: 'a' }), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.status).not.toBeNull());
    expect(get).toHaveBeenCalledTimes(1);
    expect(result.current.loadError).toBeNull();
  });

  it('reads again over a cached network error', async () => {
    const client = new QueryClient();
    await seedRefused(client, 'a', new TypeError('Failed to fetch'));
    const get = vi.spyOn(apiService, 'get').mockResolvedValue({ success: true, data: STATUS });

    const { result } = renderHook(() => useMqttNativeSendForm({ baseUrl: '', sourceId: 'a' }), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.status).not.toBeNull());
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('shows a cached 403 as is, without a request', async () => {
    const client = new QueryClient();
    await seedRefused(client, 'a');
    const get = vi.spyOn(apiService, 'get').mockResolvedValue({ success: true, data: STATUS });

    const { result } = renderHook(() => useMqttNativeSendForm({ baseUrl: '', sourceId: 'a' }), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.loadError).toBe('forbidden'));
    expect(get).not.toHaveBeenCalled();
  });
});
