/**
 * @vitest-environment jsdom
 *
 * #6673: the room login field must not take a browser-saved password, the
 * view must know about logins Room Sync made on its own, and a login that
 * switched auto-sync back on must show it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MeshCoreRoomsView } from './MeshCoreRoomsView';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../../contexts/AuthContext', async () => ({
  AuthContext: (await import('react')).createContext(null),
  useAuth: () => ({ hasPermission: () => true }),
}));

const ROOM_PK = 'e'.repeat(64);
const room: MeshCoreContact = { publicKey: ROOM_PK, advName: 'Public Room', advType: 3 };

function makeActions(overrides: Record<string, unknown> = {}) {
  return {
    getRoomCredentials: vi.fn().mockResolvedValue({ canRemember: true, stored: [] }),
    getLoggedInRooms: vi.fn().mockResolvedValue([]),
    loginRoomWithSaved: vi.fn(),
    loginRoom: vi.fn().mockResolvedValue({ success: true }),
    getLoginProgress: vi.fn().mockResolvedValue(null),
    cancelLogin: vi.fn().mockResolvedValue(true),
    sendRoomPost: vi.fn().mockResolvedValue(true),
    fetchRoomMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
    fetchRoomStats: vi.fn().mockResolvedValue([]),
    getRoomSyncConfig: vi.fn().mockResolvedValue(null),
    setRoomSyncConfig: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function renderRooms(actions: ReturnType<typeof makeActions>) {
  render(
    <MeshCoreRoomsView
      messages={[]}
      contacts={[room]}
      status={{ connected: true } as any}
      actions={actions as any}
      baseUrl=""
      sourceId="src-1"
    />,
  );
  fireEvent.click(screen.getByText('Public Room'));
}

describe('MeshCoreRoomsView — #6673', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('keeps browsers and password managers out of the room password field', async () => {
    renderRooms(makeActions());
    const input = await screen.findByPlaceholderText('Password');
    // autocomplete="off" is ignored on password inputs by Chrome and most managers.
    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    expect(input.getAttribute('data-1p-ignore')).toBe('true');
    expect(input.getAttribute('data-lpignore')).toBe('true');
    expect(input.getAttribute('data-bwignore')).toBe('true');
    expect(input.getAttribute('name')).not.toMatch(/^(password|pass|pwd)$/i);
  });

  it('shows a room Room Sync already logged in to as logged in, with no password prompt', async () => {
    const actions = makeActions({ getLoggedInRooms: vi.fn().mockResolvedValue([ROOM_PK]) });
    renderRooms(actions);
    expect(await screen.findByPlaceholderText('Type a message…')).toBeTruthy();
    expect(screen.queryByText(/Not logged in/)).toBeNull();
    expect(screen.queryByPlaceholderText('Password')).toBeNull();
    expect(actions.loginRoom).not.toHaveBeenCalled();
  });

  it('ticks Auto-sync when the login switched it back on', async () => {
    const actions = makeActions({
      loginRoom: vi.fn().mockResolvedValue({ success: true, syncReenabled: true }),
    });
    renderRooms(actions);
    fireEvent.click(await screen.findByText('Login'));
    await screen.findByPlaceholderText('Type a message…');
    await waitFor(() => {
      const box = screen.getByText('Auto-sync').querySelector('input') as HTMLInputElement;
      expect(box.checked).toBe(true);
    });
  });
});
