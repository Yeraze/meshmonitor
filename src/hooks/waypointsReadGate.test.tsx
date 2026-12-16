/**
 * Waypoints and local markers are fetched only for a source the viewer may
 * read (`waypoints:read`); otherwise every map load paid a 403 per source.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockApi = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../services/api', () => ({ default: mockApi }));
vi.mock('../init', () => ({ appBasename: '' }));

import { AuthContext } from '../contexts/authContextObject';
import { useWaypoints } from './useWaypoints';
import { useMapMarkers } from './useMapMarkers';

function wrapperFor(readable: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const auth = {
    hasPermission: (resource: string, action: string, opts?: { sourceId?: string | null }) =>
      resource === 'waypoints' && action === 'read' && readable.includes(opts?.sourceId ?? ''),
  } as any;
  return ({ children }: { children: React.ReactNode }) => (
    <AuthContext.Provider value={auth}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </AuthContext.Provider>
  );
}

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => [] });
  global.fetch = fetchMock as any;
  mockApi.get.mockReset();
  mockApi.get.mockResolvedValue({ success: true, data: [] });
});

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('waypoints:read gate', () => {
  it('useWaypoints skips a source the viewer cannot read', async () => {
    renderHook(() => useWaypoints('src-b'), { wrapper: wrapperFor(['src-a']) });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('useWaypoints fetches a readable source', async () => {
    renderHook(() => useWaypoints('src-a'), { wrapper: wrapperFor(['src-a']) });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/sources/src-a/waypoints');
  });

  it('useMapMarkers skips a source the viewer cannot read', async () => {
    renderHook(() => useMapMarkers('src-b'), { wrapper: wrapperFor(['src-a']) });
    await settle();
    expect(mockApi.get).not.toHaveBeenCalled();
  });

  it('useMapMarkers fetches a readable source', async () => {
    renderHook(() => useMapMarkers('src-a'), { wrapper: wrapperFor(['src-a']) });
    await settle();
    expect(mockApi.get).toHaveBeenCalledWith('/api/sources/src-a/markers');
  });
});
