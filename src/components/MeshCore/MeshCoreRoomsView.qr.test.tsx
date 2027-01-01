/**
 * @vitest-environment jsdom
 *
 * Tests for the Room Server QR Code button and modal in Classic MeshCoreRoomsView (#6257).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MeshCoreRoomsView } from './MeshCoreRoomsView';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers';

const { authState, publicViewState } = vi.hoisted(() => ({
  authState: { authenticated: true, canReadNodes: true },
  publicViewState: { active: false, hideLongNames: false, hidePublicKeys: false, coarseTime: false, hideMessageText: false },
}));

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

vi.mock('../../contexts/AuthContext', async () => ({
  AuthContext: (await import('react')).createContext(null),
  useAuth: () => ({
    authStatus: { authenticated: authState.authenticated },
    hasPermission: (resource: string, action: string) => {
      if (resource === 'nodes' && action === 'read') return authState.canReadNodes;
      return true;
    },
  }),
}));

vi.mock('../../hooks/usePublicInstanceView', () => ({
  usePublicInstanceView: () => publicViewState,
}));

vi.mock('../common/QrCodeCanvas', () => ({
  QrCodeCanvas: ({ value }: { value: string }) => <canvas data-testid="qr-canvas" data-value={value} />,
}));

const ROOM_PK_A = 'b'.repeat(64);
const ROOM_PK_B = 'c'.repeat(64);
const ROOM_A_QR_URL = `meshcore://contact/add?name=Polaris-Room&public_key=${ROOM_PK_A}&type=3`;

function makeActions(overrides?: Record<string, unknown>) {
  return {
    getLoggedInRooms: vi.fn().mockResolvedValue([]),
    getRoomCredentials: vi.fn().mockResolvedValue({ canRemember: true, stored: [] }),
    loginRoomWithSaved: vi.fn().mockResolvedValue({ success: true }),
    loginRoom: vi.fn().mockResolvedValue({ success: true }),
    sendRoomPost: vi.fn().mockResolvedValue(true),
    fetchRoomMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
    fetchRoomStats: vi.fn().mockResolvedValue([]),
    getRoomSyncConfig: vi.fn().mockResolvedValue(null),
    setRoomSyncConfig: vi.fn().mockResolvedValue(true),
    exportContact: vi.fn().mockResolvedValue([0x12, 0x34, 0x56]),
    ...overrides,
  };
}

const roomA: MeshCoreContact = { publicKey: ROOM_PK_A, advName: 'Polaris-Room', advType: 3 };
const roomB: MeshCoreContact = { publicKey: ROOM_PK_B, advName: 'Backup-Room', advType: 3 };

beforeEach(() => {
  vi.clearAllMocks();
  authState.authenticated = true;
  authState.canReadNodes = true;
  publicViewState.active = false;
  publicViewState.hideLongNames = false;
  publicViewState.hidePublicKeys = false;
});

describe('MeshCoreRoomsView QR Code button', () => {
  it('opens the room QR modal before logging in (even in receive-only mode) and closes on room switch', async () => {
    const actions = makeActions();
    render(
      <MeshCoreRoomsView
        messages={[]}
        contacts={[roomA, roomB]}
        status={{ connected: true, deviceType: 1 } as any}
        actions={actions as any}
        baseUrl=""
        sourceId="src-1"
        receiveOnly
      />,
    );

    fireEvent.click(screen.getByText('Polaris-Room'));
    const qrBtn = await screen.findByRole('button', { name: /QR Code/i });
    expect(qrBtn).toBeEnabled();
    fireEvent.click(qrBtn);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', ROOM_A_QR_URL);
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://123456',
    );
    expect(actions.exportContact).toHaveBeenCalledWith(ROOM_PK_A, expect.objectContaining({ quiet: true }));
    expect(actions.loginRoom).not.toHaveBeenCalled();

    // Switching rooms closes the modal cleanly.
    fireEvent.click(screen.getByText('Backup-Room'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('also shows QR Code in the logged-in room header', async () => {
    const actions = makeActions({
      getLoggedInRooms: vi.fn().mockResolvedValue([ROOM_PK_A]),
    });
    render(
      <MeshCoreRoomsView
        messages={[]}
        contacts={[roomA]}
        status={{ connected: true, deviceType: 1 } as any}
        actions={actions as any}
        baseUrl=""
        sourceId="src-1"
      />,
    );

    fireEvent.click(screen.getByText('Polaris-Room'));
    await waitFor(() => expect(screen.queryByText(/Not logged in/i)).toBeNull());
    const qrBtn = await screen.findByRole('button', { name: /QR Code/i });
    fireEvent.click(qrBtn);

    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', ROOM_A_QR_URL);
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://123456',
    );
  });

  it('shows local-only QR (without calling exportContact) when unauthenticated, disconnected, non-Companion, or not on device', async () => {
    const scenarios = [
      { label: 'unauthenticated', setup: () => { authState.authenticated = false; }, status: { connected: true, deviceType: 1 }, contact: roomA },
      { label: 'disconnected', setup: () => { authState.authenticated = true; }, status: { connected: false, deviceType: 1 }, contact: roomA },
      { label: 'Repeater source', setup: () => { authState.authenticated = true; }, status: { connected: true, deviceType: 2 }, contact: roomA },
      { label: 'not on device', setup: () => { authState.authenticated = true; }, status: { connected: true, deviceType: 1 }, contact: { ...roomA, onDevice: false } },
    ];

    for (const s of scenarios) {
      s.setup();
      const actions = makeActions();
      const { unmount } = render(
        <MeshCoreRoomsView
          messages={[]}
          contacts={[s.contact]}
          status={s.status as any}
          actions={actions as any}
          baseUrl=""
          sourceId="src-1"
        />,
      );
      fireEvent.click(screen.getByText('Polaris-Room'));
      const qrBtn = await screen.findByRole('button', { name: /QR Code/i });
      fireEvent.click(qrBtn);
      expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', ROOM_A_QR_URL);
      expect(screen.queryByText(/Signed advert URL/)).toBeNull();
      expect(actions.exportContact).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('hides the QR Code button when lacking nodes:read or when public-instance redaction hides names/keys', async () => {
    const actions = makeActions();

    authState.canReadNodes = false;
    const { unmount: u1 } = render(
      <MeshCoreRoomsView
        messages={[]}
        contacts={[roomA]}
        status={{ connected: true, deviceType: 1 } as any}
        actions={actions as any}
        baseUrl=""
        sourceId="src-1"
      />,
    );
    fireEvent.click(screen.getByText('Polaris-Room'));
    expect(await screen.findByText(/Not logged in/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /QR Code/i })).toBeNull();
    u1();

    authState.canReadNodes = true;
    publicViewState.active = true;
    publicViewState.hidePublicKeys = true;
    const { unmount: u2 } = render(
      <MeshCoreRoomsView
        messages={[]}
        contacts={[roomA]}
        status={{ connected: true, deviceType: 1 } as any}
        actions={actions as any}
        baseUrl=""
        sourceId="src-1"
      />,
    );
    fireEvent.click(screen.getByText('Polaris-Room'));
    expect(await screen.findByText(/Not logged in/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /QR Code/i })).toBeNull();
    u2();

    publicViewState.hidePublicKeys = false;
    publicViewState.hideLongNames = true;
    render(
      <MeshCoreRoomsView
        messages={[]}
        contacts={[roomA]}
        status={{ connected: true, deviceType: 1 } as any}
        actions={actions as any}
        baseUrl=""
        sourceId="src-1"
      />,
    );
    fireEvent.click(screen.getByText('Polaris-Room'));
    expect(await screen.findByText(/Not logged in/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /QR Code/i })).toBeNull();
  });
});
