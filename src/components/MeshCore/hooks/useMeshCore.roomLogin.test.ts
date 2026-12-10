/**
 * @vitest-environment jsdom
 *
 * useMeshCore room logins pass the server's `syncReenabled` through.
 * `/rooms/login` and `/rooms/login-with-saved` report whether Room Sync was turned
 * back on; Classic's Rooms view and the Workspace's useMeshCoreRoom flip their
 * switch from it, so a dropped flag left the switch off until the room reopened.
 * Mock shape as useMeshCore.receiveOnly.test.ts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('../../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => (globalThis as any).fetch,
}));
vi.mock('../../../contexts/MapContext', () => ({
  useMapContext: () => ({ setMeshCoreNodes: vi.fn() }),
}));
vi.mock('../../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({ state: { socket: { connected: true, on: vi.fn(), off: vi.fn(), emit: vi.fn(), io: { on: vi.fn(), off: vi.fn() } } } }),
}));
vi.mock('../../ToastContainer', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../../test/mockI18n');
  return createReactI18nextMock();
});

import { useMeshCore } from './useMeshCore';

const ROOM_PK = 'b'.repeat(64);
const snapshot = {
  success: true,
  data: {
    status: { connected: true, deviceType: 1, deviceTypeName: 'Companion', config: null, localNode: { publicKey: 'a'.repeat(64), name: 'Me', advType: 1 } },
    contacts: [], nodes: [], messages: [], seqCursor: 0,
  },
};

function serve(login: Record<string, unknown>, saved: Record<string, unknown>) {
  (globalThis as any).fetch = vi.fn().mockImplementation(async (url: string) => {
    const body = url.includes('/snapshot') ? snapshot : url.endsWith('/rooms/login-with-saved') ? saved : url.endsWith('/rooms/login') ? login : { success: false };
    return { ok: true, status: 200, json: async () => body };
  });
}

async function renderConnectedHook() {
  const { result } = renderHook(() => useMeshCore({ baseUrl: '', sourceId: 'src-1', enabled: true }));
  await waitFor(() => expect(result.current.hasLoadedOnce).toBe(true));
  return result;
}

describe('useMeshCore room logins pass syncReenabled through', () => {
  afterEach(() => vi.restoreAllMocks());

  it('loginRoom passes syncReenabled through', async () => {
    serve({ success: true, persisted: false, syncReenabled: true }, {});
    const r = await renderConnectedHook();
    expect(await r.current.actions.loginRoom(ROOM_PK, 'pw')).toMatchObject({ success: true, syncReenabled: true });
  });

  it('loginRoomWithSaved passes syncReenabled through', async () => {
    serve({}, { success: true, usedStored: true, syncReenabled: true });
    const r = await renderConnectedHook();
    expect(await r.current.actions.loginRoomWithSaved(ROOM_PK)).toMatchObject({ success: true, syncReenabled: true });
  });

  it('a response without the flag reads false', async () => {
    serve({ success: true }, { success: true, usedStored: true });
    const r = await renderConnectedHook();
    expect((await r.current.actions.loginRoom(ROOM_PK, 'pw')).syncReenabled).toBe(false);
    expect((await r.current.actions.loginRoomWithSaved(ROOM_PK)).syncReenabled).toBe(false);
  });
});
