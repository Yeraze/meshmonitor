/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUserPreferences, PREFERENCES_KEY } from '../../prefs/useUserPreferences';

const prevFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = prevFetch;
});

function setup(stored: Record<string, unknown>, putStatus: number) {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/config')) return json({ baseUrl: '' });
    if (init?.method === 'PUT') return json(putStatus === 200 ? { success: true } : { error: 'nope' }, putStatus);
    return json({ success: true, data: { preferences: stored } });
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useUserPreferences(), { wrapper });
}

describe('useUserPreferences', () => {
  it('refetches after a successful write, so the cache holds the full map', async () => {
    const stored: Record<string, unknown> = { theme: 'latte' };
    const { result } = setup(stored, 200);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    stored.layout = 'workspace';
    await act(() => result.current.setPref('layout', 'workspace'));
    await waitFor(() => expect(result.current.prefs).toEqual({ theme: 'latte', layout: 'workspace' }));
  });

  it('rolls back and rethrows when the write fails', async () => {
    const { result } = setup({ layout: 'classic' }, 403);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await act(async () => {
      await expect(result.current.setPref('layout', 'workspace')).rejects.toThrow();
    });
    expect(result.current.prefs).toEqual({ layout: 'classic' });
  });

  describe('a failed write next to another write', () => {
    /** Each PUT/DELETE waits for the test to answer it; the first GET answers `stored`, later GETs hang. */
    function setupControlled(stored: Record<string, unknown>) {
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      const writes: Array<{ method: string; url: string; body: unknown; answer: (status: number) => void }> = [];
      let gets = 0;
      globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/config')) return Promise.resolve(json({ baseUrl: '' }));
        if (init?.method === 'PUT' || init?.method === 'DELETE') {
          return new Promise<Response>((resolve) => {
            writes.push({
              method: init.method!, url, body: init.body ? JSON.parse(String(init.body)) : undefined,
              answer: (status) => resolve(json(status === 200 ? { success: true } : { error: 'nope' }, status)),
            });
          });
        }
        gets += 1;
        return gets === 1 ? Promise.resolve(json({ success: true, data: { preferences: stored } })) : new Promise<Response>(() => {});
      }) as typeof fetch;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      return { writes, client, ...renderHook(() => useUserPreferences(), { wrapper }) };
    }
    const find = (writes: Array<{ url: string; body: unknown }>, key: string, value?: unknown) =>
      writes.find((w) => w.url.endsWith(`/preferences/${key}`) && (value === undefined || (w.body as { value?: unknown })?.value === value))!;

    it("keeps another key's successful change when this key's save fails", async () => {
      const { result, writes, client } = setupControlled({ theme: 'latte' });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      let a: Promise<void> = Promise.resolve();
      let b: Promise<void> = Promise.resolve();
      act(() => { a = result.current.setPref('layout', 'workspace'); });
      await waitFor(() => expect(find(writes, 'layout')).toBeDefined());
      act(() => { b = result.current.setPref('density', 'compact'); });
      await waitFor(() => expect(find(writes, 'density')).toBeDefined());
      await act(async () => { find(writes, 'density').answer(200); await b; });
      await act(async () => {
        find(writes, 'layout').answer(403);
        await expect(a).rejects.toThrow();
      });
      // The cache itself: the rendered map follows on the next notify tick.
      expect(client.getQueryData(PREFERENCES_KEY)).toEqual({ theme: 'latte', density: 'compact' });
      await waitFor(() => expect(result.current.prefs).toEqual({ theme: 'latte', density: 'compact' }));
    });

    it('leaves a key alone when a later save of it changed the value before the failure', async () => {
      const { result, writes, client } = setupControlled({ layout: 'classic' });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      let first: Promise<void> = Promise.resolve();
      let second: Promise<void> = Promise.resolve();
      act(() => { first = result.current.setPref('layout', 'workspace'); });
      await waitFor(() => expect(find(writes, 'layout', 'workspace')).toBeDefined());
      act(() => { second = result.current.setPref('layout', 'hybrid'); });
      await waitFor(() => expect(find(writes, 'layout', 'hybrid')).toBeDefined());
      await act(async () => { find(writes, 'layout', 'hybrid').answer(200); await second; });
      await act(async () => {
        find(writes, 'layout', 'workspace').answer(403);
        await expect(first).rejects.toThrow();
      });
      // The cache itself: the rendered map follows on the next notify tick.
      expect(client.getQueryData(PREFERENCES_KEY)).toEqual({ layout: 'hybrid' });
      await waitFor(() => expect(result.current.prefs).toEqual({ layout: 'hybrid' }));
    });

    it('a failed delete puts back only that key', async () => {
      const { result, writes, client } = setupControlled({ layout: 'classic', theme: 'latte' });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      let del: Promise<void> = Promise.resolve();
      let b: Promise<void> = Promise.resolve();
      act(() => { del = result.current.deletePref('layout'); });
      await waitFor(() => expect(find(writes, 'layout')).toBeDefined());
      act(() => { b = result.current.setPref('theme', 'mocha'); });
      await waitFor(() => expect(find(writes, 'theme')).toBeDefined());
      await act(async () => { find(writes, 'theme').answer(200); await b; });
      await act(async () => {
        find(writes, 'layout').answer(403);
        await expect(del).rejects.toThrow();
      });
      // The cache itself: the rendered map follows on the next notify tick.
      expect(client.getQueryData(PREFERENCES_KEY)).toEqual({ layout: 'classic', theme: 'mocha' });
      await waitFor(() => expect(result.current.prefs).toEqual({ layout: 'classic', theme: 'mocha' }));
    });
  });
});
