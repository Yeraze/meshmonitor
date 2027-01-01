/**
 * @vitest-environment jsdom
 *
 * Tests for the MeshCore DM/Node-Detail view's hosting of the per-node
 * telemetry-retrieval config panel. The panel was moved here from
 * `MeshCoreNodesView` and should only mount when:
 *   - the selected DM peer has a real 64-hex MeshCore pubkey, AND
 *   - the view is in per-source mode (sourceId + baseUrl are passed).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  const t = (key: string, fallback?: string | Record<string, unknown>) => {
    if (typeof fallback === 'string') return fallback;
    return key;
  };
  return createReactI18nextMock(t);
});

vi.mock('../../contexts/AuthContext', async () => ({
  AuthContext: (await import('react')).createContext(null),
  useAuth: () => ({ authStatus: { authenticated: true }, hasPermission: () => true }),
}));

vi.mock('../../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ timeFormat: '24', dateFormat: 'MM/DD/YYYY', temperatureUnit: 'F', telemetryVisualizationHours: 48 }),
  // LinkPreview (mounted inside rendered message bubbles) reads this.
  useSettingsOptional: () => ({ linkPreviewsEnabled: false }),
  useOptionalMuteSettings: () => null,
}));

const csrfFetchMock = vi.fn();
vi.mock('../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => csrfFetchMock,
}));

// MeshCoreNodeTelemetryConfig (mounted inside the DM detail pane) uses
// useToast() to surface the receive-only 409 toast (#4547 Phase 2 WP3).
const showToastMock = vi.fn();
vi.mock('../ToastContainer', () => ({
  useToast: () => ({ showToast: showToastMock }),
}));

// TelemetryGraphs is exercised by its own tests; here we only need to
// confirm the DM view mounts it with the right props when conditions are
// met. Stub the heavy graphs component with a sentinel so we don't need
// ToastProvider / QueryClientProvider / SourceProvider in this test.
vi.mock('../TelemetryGraphs', () => ({
  default: (props: { nodeId: string; baseUrl?: string; temperatureUnit?: string; telemetryHours?: number; showTimeRangeSelector?: boolean }) => (
    <div
      data-testid="telemetry-graphs"
      data-node-id={props.nodeId}
      data-base-url={props.baseUrl ?? ''}
      data-temp-unit={props.temperatureUnit ?? ''}
      data-telemetry-hours={props.telemetryHours ?? ''}
      data-show-range-selector={props.showTimeRangeSelector ? 'true' : 'false'}
    />
  ),
}));

import { MeshCoreDirectMessagesView } from './MeshCoreDirectMessagesView';
import type { MeshCoreActions, ConnectionStatus, MeshCoreMessage, MeshCoreNode } from './hooks/useMeshCore';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers';

function makeActions(overrides: Partial<MeshCoreActions> = {}): MeshCoreActions {
  return {
    connect: vi.fn().mockResolvedValue(true),
    disconnect: vi.fn().mockResolvedValue(undefined),
    refreshContacts: vi.fn().mockResolvedValue(undefined),
    sendAdvert: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(true),
    setDeviceName: vi.fn().mockResolvedValue(true),
    setRadioParams: vi.fn().mockResolvedValue(true),
    setCoords: vi.fn().mockResolvedValue(true),
    setAdvertLocPolicy: vi.fn().mockResolvedValue(true),
    setTelemetryModeBase: vi.fn().mockResolvedValue(true),
    setTelemetryModeLoc: vi.fn().mockResolvedValue(true),
    setTelemetryModeEnv: vi.fn().mockResolvedValue(true),
    refreshAll: vi.fn().mockResolvedValue(undefined),
    clearError: vi.fn(),
    // Contact + remote-admin actions: a repeater/room contact-detail panel
    // mounts the remote-admin console, which calls getRemoteAdminCapability on
    // mount. Without these the panel throws in JSDOM (#3755 repeater tests).
    resetContactPath: vi.fn().mockResolvedValue(true),
    shareContact: vi.fn().mockResolvedValue({ ok: true }),
    setContactOutPath: vi.fn().mockResolvedValue(true),
    traceContactPath: vi.fn().mockResolvedValue(null),
    pingContactZeroHop: vi.fn().mockResolvedValue({ ok: false, error: 'no reply' }),
    discoverContactPath: vi.fn().mockResolvedValue({ suggestedTimeoutMs: 0, discoveryTimeoutMs: 30000 }),
    removeContact: vi.fn().mockResolvedValue(true),
    addContactToDevice: vi.fn().mockResolvedValue({ success: true, status: 'added' }),
    exportContact: vi.fn().mockResolvedValue(null),
    getNeighbours: vi.fn().mockResolvedValue(null),
    loginRemote: vi.fn().mockResolvedValue({ success: false }),
    loginRemoteWithSaved: vi.fn().mockResolvedValue({ success: false }),
    sendCliCommand: vi.fn().mockResolvedValue(null),
    getRemoteAdminCapability: vi.fn().mockResolvedValue(null),
    forgetRemoteCredential: vi.fn().mockResolvedValue(true),
    getRemoteStatus: vi.fn().mockResolvedValue(null),
    // #6186: server-backed DM history + thread list.
    fetchDmMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
    fetchDmPeers: vi.fn().mockResolvedValue([]),
    fetchRoomMessages: vi.fn().mockResolvedValue({ messages: [], hasMore: false }),
    fetchRoomStats: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as MeshCoreActions;
}

function makeStatus(): ConnectionStatus {
  return {
    connected: true,
    deviceType: 1,
    deviceTypeName: 'companion',
    config: null,
    localNode: { publicKey: 'self'.padEnd(64, '0'), name: 'self', advType: 1 },
  };
}

const REAL_PK = 'a'.repeat(64);
const REAL_PK_2 = 'b'.repeat(64);

const realContact: MeshCoreContact = {
  publicKey: REAL_PK,
  advName: 'Remote Bob',
  advType: 1,
  rssi: -72,
  snr: 8.5,
  pathLen: 2,
  lastSeen: Date.now(),
};

const messages: MeshCoreMessage[] = [];

beforeEach(() => {
  try { localStorage.removeItem('meshcoreDmSort'); } catch { /* ignore */ }
  csrfFetchMock.mockReset();
  csrfFetchMock.mockResolvedValue(
    new Response(
      JSON.stringify({
        success: true,
        data: { enabled: false, intervalMinutes: 60, lastRequestAt: null },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ),
  );
});

describe('MeshCoreDirectMessagesView — per-node telemetry-config panel', () => {
  it('renders the telemetry-retrieval panel when the selected peer has a real 64-hex pubkey and sourceId is set', async () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl=""
        sourceId="src-a"
      />,
    );

    // Pick the peer in the DM sidebar.
    fireEvent.click(screen.getByText('Remote Bob'));

    await waitFor(() => {
      expect(screen.getByText('Telemetry Retrieval')).toBeTruthy();
    });

    // Panel made its GET against the per-node telemetry-config endpoint. The
    // view also fetches /api/settings for the Required Repeaters list (#6194),
    // so locate the telemetry-config call among all calls rather than assuming
    // it is the first.
    expect(csrfFetchMock).toHaveBeenCalled();
    const calledUrl = csrfFetchMock.mock.calls
      .map((c) => c[0] as string)
      .find((u) => u.includes('/telemetry-config'));
    expect(calledUrl).toBeTruthy();
    expect(calledUrl).toContain('/api/sources/src-a/meshcore/nodes/');
    expect(calledUrl).toContain(REAL_PK);
  });

  it('does NOT render the telemetry-retrieval panel when sourceId is not provided (singleton mode)', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    fireEvent.click(screen.getByText('Remote Bob'));

    expect(screen.queryByText('Telemetry Retrieval')).toBeNull();
    expect(csrfFetchMock).not.toHaveBeenCalled();
  });

  it('does NOT render the panel for a non-64-hex peer key (e.g. inbound prefix-only)', () => {
    const prefixOnly: MeshCoreContact = {
      publicKey: 'cafebabe1234', // 12 hex chars — fails the real-key gate
      advName: 'Prefix Pete',
      advType: 1,
    };

    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[prefixOnly]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl=""
        sourceId="src-a"
      />,
    );

    fireEvent.click(screen.getByText('Prefix Pete'));

    expect(screen.queryByText('Telemetry Retrieval')).toBeNull();
    // The per-node telemetry-config endpoint must not be hit for a prefix-only
    // key. (The view may still fetch /api/settings for Required Repeaters,
    // which is unrelated — #6194.)
    const telemetryCalls = csrfFetchMock.mock.calls
      .map((c) => c[0] as string)
      .filter((u) => u.includes('/telemetry-config'));
    expect(telemetryCalls).toHaveLength(0);
  });

  it('mounts the TelemetryGraphs component with the selected pubkey when sourceId is set', async () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl="/meshmonitor"
        sourceId="src-a"
      />,
    );

    fireEvent.click(screen.getByText('Remote Bob'));

    const graphs = await screen.findByTestId('telemetry-graphs');
    expect(graphs.getAttribute('data-node-id')).toBe(REAL_PK);
    expect(graphs.getAttribute('data-base-url')).toBe('/meshmonitor');
    // #3659: the user's Temperature Unit + telemetry time-range settings are
    // forwarded so the graph isn't hardcoded to Celsius / 24h.
    expect(graphs.getAttribute('data-temp-unit')).toBe('F');
    expect(graphs.getAttribute('data-telemetry-hours')).toBe('48');
    // #4969: MeshCore node details get the same time-window selector as
    // Meshtastic node details.
    expect(graphs.getAttribute('data-show-range-selector')).toBe('true');
  });

  it('does NOT mount TelemetryGraphs for a non-real-pubkey peer', () => {
    const prefixOnly: MeshCoreContact = {
      publicKey: 'cafebabe1234',
      advName: 'Prefix Pete',
      advType: 1,
    };

    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[prefixOnly]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl=""
        sourceId="src-a"
      />,
    );

    fireEvent.click(screen.getByText('Prefix Pete'));
    expect(screen.queryByTestId('telemetry-graphs')).toBeNull();
  });

  it('does NOT mount TelemetryGraphs when sourceId is not provided', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    fireEvent.click(screen.getByText('Remote Bob'));
    expect(screen.queryByTestId('telemetry-graphs')).toBeNull();
  });

  it('sorts DM peers by name when the user picks "Name" and toggles to ascending', () => {
    const contactsList: MeshCoreContact[] = [
      { publicKey: REAL_PK, advName: 'Charlie', advType: 1, lastSeen: 1000 },
      { publicKey: REAL_PK_2, advName: 'alpha', advType: 1, lastSeen: 3000 },
      { publicKey: 'c'.repeat(64), advName: 'Bravo', advType: 1, lastSeen: 2000 },
    ];

    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={contactsList}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    const dropdown = screen.getByTitle('Sort by') as HTMLSelectElement;
    fireEvent.change(dropdown, { target: { value: 'name' } });
    // Direction starts 'desc' — click the direction button (titled
    // "Descending" in that state) to flip to ascending.
    fireEvent.click(screen.getByTitle('nodes.descending'));

    const names = Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-name'))
      .map((el) => el.querySelector('.mc-node-row-display-name')?.textContent || '');
    expect(names).toEqual(['alpha', 'Bravo', 'Charlie']);
  });

  it('sorts DM peers by public key (lowercase hex) when "Public key" is selected (#6185)', () => {
    const contactsList: MeshCoreContact[] = [
      { publicKey: REAL_PK, advName: 'Charlie', advType: 1, lastSeen: 1000 },
      { publicKey: REAL_PK_2, advName: 'alpha', advType: 1, lastSeen: 3000 },
      { publicKey: 'c'.repeat(64), advName: 'Bravo', advType: 1, lastSeen: 2000 },
    ];

    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={contactsList}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    const dropdown = screen.getByTitle('Sort by') as HTMLSelectElement;
    fireEvent.change(dropdown, { target: { value: 'publicKey' } });
    // Direction starts 'desc' — flip to ascending for natural hex order.
    fireEvent.click(screen.getByTitle('nodes.descending'));

    const names = Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-name'))
      .map((el) => el.querySelector('.mc-node-row-display-name')?.textContent || '');
    // aaa…(Charlie) < bbb…(alpha) < ccc…(Bravo)
    expect(names).toEqual(['Charlie', 'alpha', 'Bravo']);
  });

  it('compares DM peer public keys case-insensitively (#6185)', () => {
    // 'B'.repeat(64) (ASCII 66) sorts BEFORE 'a'.repeat(64) (ASCII 97) by raw
    // byte order but AFTER it once both are lowercased, so a lowercase compare
    // puts the 'a' peer first. Both are valid 64-char hex keys.
    const contactsList: MeshCoreContact[] = [
      { publicKey: 'B'.repeat(64), advName: 'PeerB', advType: 1, lastSeen: 1000 },
      { publicKey: 'a'.repeat(64), advName: 'PeerA', advType: 1, lastSeen: 2000 },
    ];

    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={contactsList}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    const dropdown = screen.getByTitle('Sort by') as HTMLSelectElement;
    fireEvent.change(dropdown, { target: { value: 'publicKey' } });
    fireEvent.click(screen.getByTitle('nodes.descending'));

    const names = Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-name'))
      .map((el) => el.querySelector('.mc-node-row-display-name')?.textContent || '');
    expect(names).toEqual(['PeerA', 'PeerB']);
  });

  it('keeps favorited peers pinned when the user switches to public-key sort (#6185)', () => {
    const contactsList: MeshCoreContact[] = [
      { publicKey: REAL_PK, advName: 'Charlie', advType: 1, lastSeen: 1000 },
      { publicKey: REAL_PK_2, advName: 'alpha', advType: 1, lastSeen: 2000 },
      { publicKey: 'c'.repeat(64), advName: 'Bravo', advType: 1, lastSeen: 3000 },
    ];
    // 'Bravo' (ccc…) is favorited — it would sort LAST under public-key/asc, so
    // the favorite pin must override that and float it to the top.
    const nodes: MeshCoreNode[] = [
      { publicKey: REAL_PK, name: 'Charlie', advType: 1, isFavorite: false },
      { publicKey: REAL_PK_2, name: 'alpha', advType: 1, isFavorite: false },
      { publicKey: 'c'.repeat(64), name: 'Bravo', advType: 1, isFavorite: true },
    ];

    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={contactsList}
        nodes={nodes}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    const dropdown = screen.getByTitle('Sort by') as HTMLSelectElement;
    fireEvent.change(dropdown, { target: { value: 'publicKey' } });
    fireEvent.click(screen.getByTitle('nodes.descending'));

    const names = Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-name'))
      .map((el) => el.querySelector('.mc-node-row-display-name')?.textContent || '');
    // Bravo pinned first despite sorting last by key; the rest follow in hex order.
    expect(names).toEqual(['Bravo', 'Charlie', 'alpha']);
  });

  // Issue #3620: favorited MeshCore nodes pin to the top of the DM contact
  // list, consistent with the Meshtastic DM list and the MeshCore node list.
  // The favorite flag lives server-side on the node list (issue #3588), not on
  // contacts, so it's threaded in via the `nodes` prop.
  it('pins favorited peers to the top of the DM list regardless of sort order', () => {
    const contactsList: MeshCoreContact[] = [
      { publicKey: REAL_PK, advName: 'Charlie', advType: 1, lastSeen: 3000 },
      { publicKey: REAL_PK_2, advName: 'alpha', advType: 1, lastSeen: 2000 },
      { publicKey: 'c'.repeat(64), advName: 'Bravo', advType: 1, lastSeen: 1000 },
    ];
    // Only 'Bravo' is favorited; it has the OLDEST lastSeen and would normally
    // sort last under the default (lastMessage / desc) order.
    const nodes: MeshCoreNode[] = [
      { publicKey: REAL_PK, name: 'Charlie', advType: 1, isFavorite: false },
      { publicKey: REAL_PK_2, name: 'alpha', advType: 1, isFavorite: false },
      { publicKey: 'c'.repeat(64), name: 'Bravo', advType: 1, isFavorite: true },
    ];

    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={contactsList}
        nodes={nodes}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    const names = Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-name'))
      .map((el) => el.querySelector('.mc-node-row-display-name')?.textContent || '');
    // Bravo (favorite) is pinned first despite having the oldest lastSeen.
    expect(names[0]).toBe('Bravo');
    expect(document.querySelector('.mc-node-row .mc-dm-row-favorite .lucide-star')).not.toBeNull();
  });

  // The `aFav !== bFav` pin runs ahead of BOTH sort branches, so favorites must
  // also stay on top under name sort (not just the default lastMessage sort).
  it('keeps favorited peers pinned when the user switches to name sort', () => {
    const contactsList: MeshCoreContact[] = [
      { publicKey: REAL_PK, advName: 'Charlie', advType: 1, lastSeen: 1000 },
      { publicKey: REAL_PK_2, advName: 'alpha', advType: 1, lastSeen: 2000 },
      { publicKey: 'c'.repeat(64), advName: 'Zeta', advType: 1, lastSeen: 3000 },
    ];
    // 'Zeta' is favorited — alphabetically last, so it would normally sort to
    // the bottom under name/asc; the favorite pin must override that.
    const nodes: MeshCoreNode[] = [
      { publicKey: REAL_PK, name: 'Charlie', advType: 1, isFavorite: false },
      { publicKey: REAL_PK_2, name: 'alpha', advType: 1, isFavorite: false },
      { publicKey: 'c'.repeat(64), name: 'Zeta', advType: 1, isFavorite: true },
    ];

    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={contactsList}
        nodes={nodes}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    const dropdown = screen.getByTitle('Sort by') as HTMLSelectElement;
    fireEvent.change(dropdown, { target: { value: 'name' } });
    // Flip from the default 'desc' to ascending.
    fireEvent.click(screen.getByTitle('nodes.descending'));

    const names = Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-name'))
      .map((el) => el.querySelector('.mc-node-row-display-name')?.textContent || '');
    // Zeta pinned first despite name/asc; non-favorites follow in name order.
    expect(names).toEqual(['Zeta', 'alpha', 'Charlie']);
  });

  it('collapses the node list when the toggle button is clicked, and restores it on re-click', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    // Starts expanded — peer is visible and the toggle reads "Collapse node list".
    expect(screen.getByText('Remote Bob')).toBeTruthy();
    const toggle = screen.getByTitle('Collapse node list');
    expect(toggle.querySelector('.lucide-arrow-left')).not.toBeNull();

    // Click collapses — peer row is unmounted, toggle now reads "Expand…".
    fireEvent.click(toggle);
    expect(screen.queryByText('Remote Bob')).toBeNull();
    const expandToggle = screen.getByTitle('Expand node list');
    expect(expandToggle.querySelector('.lucide-arrow-right')).not.toBeNull();

    // Click again restores the list.
    fireEvent.click(expandToggle);
    expect(screen.getByText('Remote Bob')).toBeTruthy();
    expect(screen.getByTitle('Collapse node list')).toBeTruthy();
  });

  it('refetches telemetry config when switching from one real-pubkey peer to another', async () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[
          realContact,
          { ...realContact, publicKey: REAL_PK_2, advName: 'Remote Carol' },
        ]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl=""
        sourceId="src-a"
      />,
    );

    fireEvent.click(screen.getByText('Remote Bob'));
    await waitFor(() => {
      const urls = csrfFetchMock.mock.calls.map(c => c[0] as string);
      expect(urls.some(u => u.includes(REAL_PK))).toBe(true);
    });

    fireEvent.click(screen.getByText('Remote Carol'));
    await waitFor(() => {
      const urls = csrfFetchMock.mock.calls.map(c => c[0] as string);
      expect(urls.some(u => u.includes(REAL_PK_2))).toBe(true);
    });
  });

  // Regression: the right pane carries the `meshcore-main-pane--dm` modifier
  // class that opts into the page-scrolling layout (bounded message stream
  // height + flowing contact-detail / telemetry block below). Dropping it
  // would revert to the 45%-capped detail pane.
  it('applies the meshcore-main-pane--dm modifier to opt into page-scroll layout', () => {
    const { container } = render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    const mainPane = container.querySelector('.meshcore-main-pane');
    expect(mainPane?.classList.contains('meshcore-main-pane--dm')).toBe(true);
  });
});

describe('MeshCoreDirectMessagesView — repeaters are not messageable (#3755)', () => {
  const repeaterContact: MeshCoreContact = {
    publicKey: REAL_PK_2,
    advName: 'Repeater Rita',
    advType: 2, // Repeater — cannot receive DMs
    rssi: -80,
    snr: 5,
    pathLen: 1,
    lastSeen: Date.now(),
  };

  it('keeps the repeater listed in the contact sidebar (still browsable)', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact, repeaterContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    // Repeaters are NOT filtered out of the list — only their messaging is removed.
    expect(screen.getByText('Remote Bob')).toBeTruthy();
    expect(screen.getByText('Repeater Rita')).toBeTruthy();
  });

  it('hides the message composer and shows a notice when a repeater is selected', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact, repeaterContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    fireEvent.click(screen.getByText('Repeater Rita'));

    // No compose input for a repeater — the messaging feature is gone, not just disabled.
    expect(screen.queryByPlaceholderText('Type a message…')).toBeNull();
    // Replaced by an explanatory notice.
    expect(screen.getByText(/Repeaters cannot receive direct messages/i)).toBeTruthy();
  });

  it('still renders the message composer for a normal (companion) contact', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact, repeaterContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    fireEvent.click(screen.getByText('Remote Bob'));

    expect(screen.getByPlaceholderText('Type a message…')).toBeTruthy();
    expect(screen.queryByText(/Repeaters cannot receive direct messages/i)).toBeNull();
  });

  it('still renders node details (telemetry) for a selected repeater', async () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact, repeaterContact]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl=""
        sourceId="src-a"
      />,
    );
    fireEvent.click(screen.getByText('Repeater Rita'));

    // The detail/telemetry side still mounts even though messaging is removed.
    await waitFor(() => {
      expect(screen.getByText('Telemetry Retrieval')).toBeTruthy();
    });
  });
});

// Issue #3890: a node-type (advType) filter on the Node Details contact list so
// users with many repeaters/sensors can narrow to just their companions.
describe('MeshCoreDirectMessagesView — node-type filter (#3890)', () => {
  const mixed: MeshCoreContact[] = [
    { publicKey: 'a'.repeat(64), advName: 'Companion Carl', advType: 1, lastSeen: 4000 },
    { publicKey: 'b'.repeat(64), advName: 'Repeater Rita', advType: 2, lastSeen: 3000 },
    { publicKey: 'c'.repeat(64), advName: 'Sensor Sam', advType: 4, lastSeen: 2000 },
    { publicKey: 'd'.repeat(64), advName: 'Companion Cora', advType: 1, lastSeen: 1000 },
  ];

  const listedNames = (): string[] =>
    Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-display-name'))
      .map((el) => el.textContent || '');

  it('shows every advType by default (filter = All types)', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={mixed}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    const names = listedNames();
    expect(names).toContain('Companion Carl');
    expect(names).toContain('Repeater Rita');
    expect(names).toContain('Sensor Sam');
    expect(names).toContain('Companion Cora');
  });

  it('shows only companions when the Companion filter is selected', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={mixed}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    const filter = screen.getByTitle('Filter by node type') as HTMLSelectElement;
    fireEvent.change(filter, { target: { value: '1' } });

    const names = listedNames();
    expect(names).toContain('Companion Carl');
    expect(names).toContain('Companion Cora');
    expect(names).not.toContain('Repeater Rita');
    expect(names).not.toContain('Sensor Sam');
  });

  it('shows only repeaters when the Repeater filter is selected', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={mixed}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    const filter = screen.getByTitle('Filter by node type') as HTMLSelectElement;
    fireEvent.change(filter, { target: { value: '2' } });

    expect(listedNames()).toEqual(['Repeater Rita']);
  });

  it('combines the type filter with the search box', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={mixed}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    // Companions only…
    fireEvent.change(screen.getByTitle('Filter by node type'), { target: { value: '1' } });
    // …then narrow further to "Carl".
    fireEvent.change(screen.getByPlaceholderText('Search contacts or messages…'), { target: { value: 'Carl' } });

    expect(listedNames()).toEqual(['Companion Carl']);
  });

  it('matches a conversation by message content, not just the contact name (#3922)', () => {
    const self = 'self'.padEnd(64, '0');
    const dmMessages: MeshCoreMessage[] = [
      // DM from self to Carl whose body mentions "pizza" — Carl's name has no
      // "pizza", so only content matching should surface him.
      { id: 'm1', fromPublicKey: self, toPublicKey: 'a'.repeat(64), text: 'pizza tonight?', timestamp: 5000, messageType: 'text' },
      // Unrelated DM to Rita — should stay hidden for a "pizza" search.
      { id: 'm2', fromPublicKey: self, toPublicKey: 'b'.repeat(64), text: 'traceroute please', timestamp: 4000, messageType: 'text' },
    ];
    render(
      <MeshCoreDirectMessagesView
        messages={dmMessages}
        contacts={mixed}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText('Search contacts or messages…'), { target: { value: 'pizza' } });

    const names = listedNames();
    expect(names).toContain('Companion Carl');
    expect(names).not.toContain('Repeater Rita');
    expect(names).not.toContain('Sensor Sam');
    expect(names).not.toContain('Companion Cora');
  });

  it('shows a type-specific empty state when no contact matches the filter', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[mixed[0], mixed[3]]} // companions only — no repeaters
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    fireEvent.change(screen.getByTitle('Filter by node type'), { target: { value: '2' } });

    expect(screen.getByText('No contacts of this type')).toBeTruthy();
  });
});

describe('MeshCoreDirectMessagesView — DM unread marking (#3891)', () => {
  it('writes a per-source DM read-marker when a contact is opened', async () => {
    localStorage.removeItem('meshmonitor-meshcore-dm-lastread-src-a');
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl=""
        sourceId="src-a"
      />,
    );
    fireEvent.click(screen.getByText('Remote Bob'));

    await waitFor(() => {
      const raw = localStorage.getItem('meshmonitor-meshcore-dm-lastread-src-a');
      expect(raw).toBeTruthy();
      expect(JSON.parse(raw as string)[REAL_PK]).toBeGreaterThan(0);
    });
  });
});

describe('MeshCoreDirectMessagesView — receive-only mode (#4547 Phase 2 WP3)', () => {
  it('disables the DM send box with a tooltip', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
        receiveOnly
      />,
    );
    fireEvent.click(screen.getByText('Remote Bob'));
    const input = screen.getByPlaceholderText('Type a message…');
    expect(input).toBeDisabled();
    expect(input).toHaveAttribute(
      'title',
      'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.',
    );
  });

  it('threads receiveOnly to MeshCoreContactDetailPanel and MeshCoreNodeTelemetryConfig', async () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
        baseUrl=""
        sourceId="src-a"
        receiveOnly
      />,
    );
    fireEvent.click(screen.getByText('Remote Bob'));

    // ContactDetailPanel: Share Contact is one of the six gated RF buttons.
    const shareBtn = await screen.findByRole('button', { name: 'Share Contact' });
    expect(shareBtn).toBeDisabled();

    // NodeTelemetryConfig: Poll Status is gated too.
    const pollBtn = await screen.findByText('Poll Status');
    expect(pollBtn.closest('button')).toBeDisabled();
  });

  it('leaves the DM send box enabled and untitled when receiveOnly is false', () => {
    render(
      <MeshCoreDirectMessagesView
        messages={messages}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );
    fireEvent.click(screen.getByText('Remote Bob'));
    const input = screen.getByPlaceholderText('Type a message…');
    expect(input).not.toBeDisabled();
    expect(input).not.toHaveAttribute('title');
  });
});

describe('MeshCoreDirectMessagesView — server-backed DM history (#6186)', () => {
  it("shows a peer's DM history even when 100+ newer channel messages fill the window", async () => {
    const SELF = 'self'.padEnd(64, '0');
    const buriedDm: MeshCoreMessage = {
      id: 'buried-dm', fromPublicKey: REAL_PK, toPublicKey: SELF,
      text: 'buried message', timestamp: 1, messageType: 'text',
    } as unknown as MeshCoreMessage;
    // 150 newer channel messages — the window that used to evict the DM.
    const noise: MeshCoreMessage[] = Array.from({ length: 150 }, (_, i) => ({
      id: `chan-${i}`, fromPublicKey: 'channel-1', toPublicKey: 'channel-1',
      text: `noise ${i}`, timestamp: 100 + i, messageType: 'channel',
    })) as unknown as MeshCoreMessage[];
    const fetchDmMessages = vi.fn().mockResolvedValue({ messages: [buriedDm], hasMore: false });

    render(
      <MeshCoreDirectMessagesView
        messages={noise}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions({ fetchDmMessages })}
        baseUrl=""
        sourceId="src-a"
      />,
    );

    fireEvent.click(screen.getByText('Remote Bob'));

    // The DM pane loads this peer's history from the server, not the window.
    await waitFor(() => {
      expect(fetchDmMessages).toHaveBeenCalledWith(REAL_PK, expect.objectContaining({ offset: 0 }));
    });
    await waitFor(() => {
      expect(screen.getByText('buried message')).toBeTruthy();
    });
    // Channel noise never leaks into the DM pane.
    expect(screen.queryByText('noise 0')).toBeNull();
  });
});

// #6212 follow-up: the DM view folds the server-backed history into the live
// window exactly like the channel view. Relay evidence (heardBy, #6194) is
// monotonic, so a confirmation on one copy must survive even when the other
// copy — the one that wins the dedupe — carries none. Mirrors the channel
// test "keeps the history confirmation when the live copy has no heardBy".
describe('MeshCoreDirectMessagesView — DM relay confirmation survives the history/live merge (#6212)', () => {
  it('keeps the history copy\'s heardBy when the live copy has none', async () => {
    const SELF = 'self'.padEnd(64, '0');
    // A DM WE sent, old enough to clear the resend cooldown.
    const base = {
      id: 'dm-relay-send', fromPublicKey: SELF, toPublicKey: REAL_PK,
      text: 'relay dm', timestamp: Date.now() - 60_000,
      senderTimestamp: Math.floor(Date.now() / 1000) - 60, messageType: 'text',
    } as unknown as MeshCoreMessage;
    // Server backlog (#6186) carries the relay confirmation…
    const historyCopy = {
      ...base, heardBy: [{ hash: 'ab', name: 'R1', snr: 3, hops: 0 }],
    } as unknown as MeshCoreMessage;
    // …but the live window holds the SAME id WITHOUT heardBy. The live copy
    // wins the dedupe, so a plain copy-wins fold would erase the confirmation.
    const liveCopy = { ...base } as unknown as MeshCoreMessage;
    const fetchDmMessages = vi.fn().mockResolvedValue({ messages: [historyCopy], hasMore: false });

    render(
      <MeshCoreDirectMessagesView
        messages={[liveCopy]}
        contacts={[realContact]}
        status={makeStatus()}
        actions={makeActions({ fetchDmMessages, resendMessage: vi.fn() } as Partial<MeshCoreActions>)}
        baseUrl=""
        sourceId="src-a"
      />,
    );

    fireEvent.click(screen.getByText('Remote Bob'));
    await waitFor(() => {
      expect(fetchDmMessages).toHaveBeenCalledWith(REAL_PK, expect.objectContaining({ offset: 0 }));
    });
    await waitFor(() => expect(screen.getAllByText('relay dm').length).toBeGreaterThan(0));

    // The merged copy keeps the relay: the heard-by antenna counts the one
    // repeater (not 0), and — heard by a repeater — the resend button stays
    // hidden. Without the merge the badge would read 0 and resend would return.
    const badge = await screen.findByTestId('mc-heard-by-badge');
    expect(badge.textContent).toContain('1');
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
  });
});


// #6259 WP-D: shared DM filter, last-message preview, stat chips.
describe('MeshCoreDirectMessagesView — DM list parity (#6259)', () => {
  const SELF = 'f'.repeat(64);
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  const contacts: MeshCoreContact[] = [
    { publicKey: A, advName: 'Alpha', advType: 1, lastSeen: 1, snr: 6.5, pathLen: 2, latitude: 1, longitude: 2 } as MeshCoreContact,
    { publicKey: B, advName: 'Bravo', advType: 1, lastSeen: 1 } as MeshCoreContact,
  ];
  const nodes = [{ publicKey: B, isFavorite: true }] as unknown as MeshCoreNode[];
  const dm = (id: string, from: string, to: string, text: string, ts: number) =>
    ({ id, fromPublicKey: from, toPublicKey: to, text, timestamp: ts, messageType: 'text' }) as unknown as MeshCoreMessage;
  const status = () => ({ ...makeStatus(), localNode: { publicKey: SELF } }) as ConnectionStatus;
  const names = (): string[] =>
    Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-display-name')).map((el) => el.textContent || '');
  const renderView = (messages: MeshCoreMessage[]) =>
    render(
      <MeshCoreDirectMessagesView messages={messages} contacts={contacts} nodes={nodes} status={status()} actions={makeActions()} />,
    );

  it('shows the last message preview and stat chips on rows', () => {
    renderView([dm('1', A, SELF, 'hello there', Date.now() - 1000)]);
    expect(screen.getAllByText('hello there').length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain('6.5dB');
    expect(document.body.textContent).toContain('2 nodes.hop');
  });

  it('shows the no-messages placeholder for a peer with no message', () => {
    renderView([dm('1', A, SELF, 'hi', Date.now())]);
    expect(screen.getAllByText('messages.no_messages_preview').length).toBe(1);
  });

  it('filters by favorites, with-position and recent', () => {
    renderView([
      dm('1', A, SELF, 'new', Date.now() - 1000),
      dm('2', B, SELF, 'old', Date.now() - 3 * 24 * 3600 * 1000),
    ]);
    const filter = screen.getByTitle('messages.filter_conversations_title') as HTMLSelectElement;
    expect(Array.from(filter.options).map((o) => o.value)).toEqual(['all', 'unread', 'recent', 'favorites', 'withPosition']);
    fireEvent.change(filter, { target: { value: 'favorites' } });
    expect(names()).toEqual(['Bravo']);
    fireEvent.change(filter, { target: { value: 'withPosition' } });
    expect(names()).toEqual(['Alpha']);
    fireEvent.change(filter, { target: { value: 'recent' } });
    expect(names()).toEqual(['Alpha']);
  });

  it('persists the sort choice under meshcoreDmSort', () => {
    renderView([]);
    fireEvent.change(screen.getByTitle('Sort by'), { target: { value: 'name' } });
    expect(JSON.parse(localStorage.getItem('meshcoreDmSort') || '{}').field).toBe('name');
  });
});

describe('MeshCoreDirectMessagesView — DB-only persisted nodes fallback', () => {
  const DB_COMPANION_PK = 'c'.repeat(64);
  const DB_REPEATER_PK = 'd'.repeat(64);

  it('renders full details for a DB-only companion without falsely claiming Not-in-radio or 1970 firstHeard', () => {
    const dbNodes: MeshCoreNode[] = [
      {
        publicKey: DB_COMPANION_PK,
        name: 'Field Companion',
        advType: 1,
        latitude: 37.42,
        longitude: -122.14,
        rssi: -75,
        snr: 6,
        firstHeard: 0,
        lastHeard: Date.now() - 60_000,
      },
    ];
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[]}
        nodes={dbNodes}
        status={makeStatus()}
        actions={makeActions()}
        initialSelectedContact={DB_COMPANION_PK}
      />,
    );

    expect(screen.getByText('Field Companion')).toBeTruthy();
    expect(screen.getByPlaceholderText('Type a message…')).toBeTruthy();
    expect(screen.queryByTestId('meshcore-not-on-device')).toBeNull();
    expect(document.body.textContent).not.toContain('1970');
  });

  it('marks a DB-only node as not-on-device (showing Add to radio & disabling Export, keeping QR enabled) once Companion contacts have loaded', () => {
    const dbNodes: MeshCoreNode[] = [
      {
        publicKey: DB_COMPANION_PK,
        name: 'Field Companion',
        advType: 1,
        latitude: 37.42,
        longitude: -122.14,
        lastHeard: Date.now() - 60_000,
      },
    ];
    const { unmount } = render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        nodes={dbNodes}
        status={makeStatus()}
        actions={makeActions()}
        initialSelectedContact={DB_COMPANION_PK}
      />,
    );

    expect(screen.getByText('Field Companion')).toBeTruthy();
    expect(screen.getByTestId('meshcore-not-on-device')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add to radio' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'QR Code' })).toBeEnabled();
    unmount();

    // Contacts containing only the synthetic local row (before get_contacts finishes)
    // must NOT falsely flag DB-only nodes as off-device.
    const localOnlyContact: MeshCoreContact = {
      publicKey: makeStatus().localNode!.publicKey,
      advName: 'Self (local)',
      advType: 1,
      isLocal: true,
    };
    const { unmount: u2 } = render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[localOnlyContact]}
        nodes={dbNodes}
        status={makeStatus()}
        actions={makeActions()}
        initialSelectedContact={DB_COMPANION_PK}
      />,
    );
    expect(screen.getByText('Field Companion')).toBeTruthy();
    expect(screen.queryByTestId('meshcore-not-on-device')).toBeNull();
    u2();

    // Repeater sources do not have a Companion contact table, so no not-on-device banner.
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[realContact]}
        nodes={dbNodes}
        status={{ ...makeStatus(), deviceType: 2, deviceTypeName: 'Repeater' }}
        actions={makeActions()}
        initialSelectedContact={DB_COMPANION_PK}
      />,
    );
    expect(screen.getByText('Field Companion')).toBeTruthy();
    expect(screen.queryByTestId('meshcore-not-on-device')).toBeNull();
  });

  it('hides the DM composer and renders details for a DB-only repeater', () => {
    const dbNodes: MeshCoreNode[] = [
      {
        publicKey: DB_REPEATER_PK,
        name: 'Ridge Repeater',
        advType: 2,
        latitude: 37.45,
        longitude: -122.20,
        lastHeard: Date.now() - 60_000,
      },
    ];
    render(
      <MeshCoreDirectMessagesView
        messages={[]}
        contacts={[]}
        nodes={dbNodes}
        status={makeStatus()}
        actions={makeActions()}
        initialSelectedContact={DB_REPEATER_PK}
      />,
    );

    expect(screen.getByText('Ridge Repeater')).toBeTruthy();
    expect(screen.queryByPlaceholderText('Type a message…')).toBeNull();
    expect(screen.getByText(/Repeaters cannot receive direct messages/i)).toBeTruthy();
    expect(screen.queryByTestId('meshcore-not-on-device')).toBeNull();
  });

  it('canonicalizes 12-hex inbound DM prefixes and filters DB-only historical peers by type, favorites, and valid position', () => {
    const selfPk = makeStatus().localNode!.publicKey;
    const peerA = 'c1'.repeat(32);
    const peerB = 'd2'.repeat(32);
    const dbNodes: MeshCoreNode[] = [
      {
        publicKey: peerA.toUpperCase(),
        name: 'Evicted Companion',
        advType: 1,
        snr: 4.5,
        latitude: 37.42,
        longitude: -122.14,
        isFavorite: true,
        lastHeard: Date.now() - 60_000,
      },
      {
        publicKey: peerB,
        name: 'NullIsland Sensor',
        advType: 4,
        latitude: 0,
        longitude: 0,
        lastHeard: Date.now() - 60_000,
      },
    ];
    const dmMessages: MeshCoreMessage[] = [
      // Outbound uses full 64-hex key, inbound uses 12-hex prefix — must merge into one row.
      {
        id: 'dm-out-1',
        fromPublicKey: selfPk,
        toPublicKey: peerA,
        text: 'ping',
        timestamp: Date.now() - 20_000,
        messageType: 'text',
      } as unknown as MeshCoreMessage,
      {
        id: 'dm-in-1',
        fromPublicKey: peerA.slice(0, 12),
        toPublicKey: selfPk,
        text: 'pong',
        timestamp: Date.now() - 10_000,
        messageType: 'text',
      } as unknown as MeshCoreMessage,
      {
        id: 'dm-in-2',
        fromPublicKey: peerB,
        toPublicKey: selfPk,
        text: 'sensor msg',
        timestamp: Date.now() - 5_000,
        messageType: 'text',
      } as unknown as MeshCoreMessage,
    ];
    render(
      <MeshCoreDirectMessagesView
        messages={dmMessages}
        contacts={[]}
        nodes={dbNodes}
        status={makeStatus()}
        actions={makeActions()}
      />,
    );

    const rowNames = () =>
      Array.from(document.querySelectorAll('.mc-node-row .mc-node-row-display-name')).map((el) => el.textContent || '');
    // Single merged row for peerA (pinned first as favorite despite case difference) + peerB.
    expect(rowNames()).toEqual(['Evicted Companion', 'NullIsland Sensor']);

    // withPosition keeps peerA (valid coords) and drops peerB (Null Island 0,0).
    const filter = screen.getByTitle('messages.filter_conversations_title') as HTMLSelectElement;
    fireEvent.change(filter, { target: { value: 'withPosition' } });
    expect(rowNames()).toEqual(['Evicted Companion']);

    // Reset dmFilter and filter by Sensor role (advType=4).
    fireEvent.change(filter, { target: { value: 'all' } });
    const typeSelect = screen.getByTitle('Filter by node type') as HTMLSelectElement;
    fireEvent.change(typeSelect, { target: { value: '4' } });
    expect(rowNames()).toEqual(['NullIsland Sensor']);

    // Selecting the mixed-case DB-only peer still renders its live DM messages.
    fireEvent.change(typeSelect, { target: { value: 'all' } });
    fireEvent.click(screen.getByText('Evicted Companion'));
    expect(screen.getAllByText('ping').length).toBeGreaterThan(0);
    expect(screen.getAllByText('pong').length).toBeGreaterThan(0);
  });
});
