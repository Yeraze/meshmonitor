/**
 * @vitest-environment jsdom
 *
 * Tests for MeshCoreDirectMessagesView export & QR Code gating (#6257):
 * - requires authentication, nodes:read, Companion, and a 64-hex peer key
 * - hides export/QR for prefix-only DM peers (prevents HTTP 400)
 * - keeps an open QR modal intact across transient disconnects
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const authState = vi.hoisted(() => ({
  authenticated: true,
  canReadNodes: true,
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

vi.mock('../../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ timeFormat: '24', dateFormat: 'MM/DD/YYYY', temperatureUnit: 'F', telemetryVisualizationHours: 24 }),
  useSettingsOptional: () => ({ linkPreviewsEnabled: false }),
  useOptionalMuteSettings: () => null,
}));

vi.mock('../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })),
}));

vi.mock('../ToastContainer', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../TelemetryGraphs', () => ({ default: () => null }));
vi.mock('../NodeNameHistory', () => ({ default: () => null }));
vi.mock('../DirectRfSection', () => ({ DirectRfSection: () => null }));
vi.mock('./MeshCoreTraceSnrCard', () => ({ MeshCoreTraceSnrCard: () => null }));
vi.mock('./MeshCoreTracePathMap', () => ({ MeshCoreTracePathMap: () => null }));
vi.mock('./MeshCoreTraceSnrCharts', () => ({ MeshCoreTraceSnrCharts: () => null }));
vi.mock('./MeshCoreNeighborSnrCharts', () => ({ MeshCoreNeighborSnrCharts: () => null }));
vi.mock('../common/QrCodeCanvas', () => ({
  QrCodeCanvas: ({ value }: { value: string }) => <canvas data-testid="qr-canvas" data-value={value} />,
}));

import { MeshCoreDirectMessagesView } from './MeshCoreDirectMessagesView';
import type { MeshCoreActions, ConnectionStatus } from './hooks/useMeshCore';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers';

const REAL_PK = 'a'.repeat(64);
const PREFIX_KEY = 'deadbeef1234';

function makeActions(overrides: Partial<MeshCoreActions> = {}): MeshCoreActions {
  return {
    connect: vi.fn().mockResolvedValue(true),
    disconnect: vi.fn().mockResolvedValue(undefined),
    refreshContacts: vi.fn().mockResolvedValue(undefined),
    sendAdvert: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(true),
    clearError: vi.fn(),
    resetContactPath: vi.fn().mockResolvedValue(true),
    shareContact: vi.fn().mockResolvedValue({ ok: true }),
    setContactOutPath: vi.fn().mockResolvedValue(true),
    traceContactPath: vi.fn().mockResolvedValue(null),
    pingContactZeroHop: vi.fn().mockResolvedValue({ ok: false }),
    discoverContactPath: vi.fn().mockResolvedValue(null),
    removeContact: vi.fn().mockResolvedValue(true),
    exportContact: vi.fn().mockResolvedValue([0xde, 0xad, 0xbe, 0xef]),
    getNeighbours: vi.fn().mockResolvedValue(null),
    fetchDmMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
    fetchDmPeers: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as MeshCoreActions;
}

function makeStatus(connected = true, deviceType = 1): ConnectionStatus {
  return {
    connected,
    deviceType,
    deviceTypeName: deviceType === 1 ? 'Companion' : 'Repeater',
    config: null,
    localNode: { publicKey: 'self'.padEnd(64, '0'), name: 'Self', advType: deviceType },
  };
}

const realContact: MeshCoreContact = {
  publicKey: REAL_PK,
  advName: 'Remote Bob',
  advType: 1,
  lastSeen: Date.now(),
};

beforeEach(() => {
  vi.clearAllMocks();
  authState.authenticated = true;
  authState.canReadNodes = true;
  try {
    localStorage.removeItem('meshcoreDmSort');
    localStorage.removeItem('meshcoreContactDetailsCollapsed');
  } catch { /* ignore */ }
});

describe('MeshCoreDirectMessagesView export & QR gating', () => {
  it('shows Export & QR Code for a 64-hex peer and keeps the modal mounted across transient disconnects', async () => {
    const actions = makeActions();
    const { rerender } = render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        status={makeStatus(true)}
        actions={actions}
        sourceId="src-1"
      />,
    );

    fireEvent.click(screen.getByText('Remote Bob'));
    const qrBtn = await screen.findByRole('button', { name: 'QR Code' });
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    fireEvent.click(qrBtn);

    expect(await screen.findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://deadbeef');
    expect(actions.exportContact).toHaveBeenCalledTimes(1);

    // Transient disconnect hides the trigger buttons without closing the open modal.
    rerender(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        status={makeStatus(false)}
        actions={actions}
        sourceId="src-1"
      />,
    );
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Closing and reconnecting does not reopen the modal.
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        status={makeStatus(true)}
        actions={actions}
        sourceId="src-1"
      />,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'QR Code' })).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions.exportContact).toHaveBeenCalledTimes(1);
  });

  it('hides Export & QR Code for prefix-only DM peers', async () => {
    const prefixContact: MeshCoreContact = {
      publicKey: PREFIX_KEY,
      advName: 'Prefix Pete',
      advType: 1,
    };
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[prefixContact]}
        status={makeStatus(true)}
        actions={makeActions()}
        sourceId="src-1"
      />,
    );

    fireEvent.click(screen.getByText('Prefix Pete'));
    expect(await screen.findByText(PREFIX_KEY)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('hides Export & QR Code when unauthenticated or lacking nodes:read', async () => {
    authState.authenticated = false;
    const { unmount } = render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        status={makeStatus(true)}
        actions={makeActions()}
        sourceId="src-1"
      />,
    );
    fireEvent.click(screen.getByText('Remote Bob'));
    expect(await screen.findByText(REAL_PK)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
    unmount();

    authState.authenticated = true;
    authState.canReadNodes = false;
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        status={makeStatus(true)}
        actions={makeActions()}
        sourceId="src-1"
      />,
    );
    fireEvent.click(screen.getByText('Remote Bob'));
    expect(await screen.findByText(REAL_PK)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });
});
