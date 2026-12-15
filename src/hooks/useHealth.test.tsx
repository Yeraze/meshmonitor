/**
 * @vitest-environment jsdom
 *
 * A backend upgrade reloads the page as the app's own reload, so the Workspace settings leave
 * guard doesn't ask before it (Yeraze/meshmonitor#6798 known open bug).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useHealth } from './useHealth';
import { isAppReload, markAppReload } from '../workspace/settings/appReload';

const realLocation = window.location;
afterEach(() => {
  Object.defineProperty(window, 'location', { value: realLocation, writable: true });
  markAppReload()(); // clear the mark
  vi.unstubAllGlobals();
});

describe('useHealth on a backend upgrade', () => {
  it('reloads as the app\'s own reload', async () => {
    let version = '4.15.0';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok', version }), { status: 200 })));
    let markedAtReload: boolean | null = null;
    const reload = vi.fn(() => { markedAtReload = isAppReload(); });
    Object.defineProperty(window, 'location', { value: { ...realLocation, reload }, writable: true });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

    const { result } = renderHook(() => useHealth({ reloadOnVersionChange: true, refetchInterval: 60_000 }), { wrapper });
    await waitFor(() => expect(result.current.data?.version).toBe('4.15.0'));
    version = '4.16.0';
    await client.refetchQueries({ queryKey: ['health', ''] });
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(markedAtReload).toBe(true);
  });
});
