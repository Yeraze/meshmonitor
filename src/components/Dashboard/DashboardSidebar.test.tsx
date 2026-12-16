/**
 * @vitest-environment jsdom
 */
import type React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import DashboardSidebar from './DashboardSidebar';
import type { DashboardSource, SourceStatus } from '../../hooks/useDashboardData';
import { UNIFIED_SOURCE_ID } from '../../hooks/useDashboardData';

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: vi.fn(actual.useNavigate),
  };
});

// PR-C: kebab/prune gating now consults AuthContext.hasPermission instead
// of the legacy isAdmin prop. Default true so the bulk of pre-existing
// tests (which exercise unrelated behavior) keep passing.
const hasPermissionMock = vi.fn(() => true);
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ hasPermission: hasPermissionMock }),
}));

const makeSources = (): DashboardSource[] => [
  { id: 'src-1', name: 'Source Alpha', type: 'tcp', enabled: true },
  { id: 'src-2', name: 'Source Beta', type: 'mqtt', enabled: true },
  { id: 'src-3', name: 'Source Gamma', type: 'meshcore', enabled: false },
];

const makeStatusMap = (): Map<string, SourceStatus | null> =>
  new Map([
    ['src-1', { sourceId: 'src-1', connected: true }],
    ['src-2', { sourceId: 'src-2', connected: false }],
    ['src-3', null],
  ]);

const makeNodeCounts = (): Map<string, number> =>
  new Map([
    ['src-1', 5],
    ['src-2', 3],
    ['src-3', 0],
  ]);

const defaultProps = {
  sources: makeSources(),
  statusMap: makeStatusMap(),
  nodeCounts: makeNodeCounts(),
  selectedSourceId: null,
  onSelectSource: vi.fn(),
  isAdmin: false,
  isAuthenticated: true,
  onAddSource: vi.fn(),
  onEditSource: vi.fn(),
  onToggleSource: vi.fn(),
  onDeleteSource: vi.fn(),
};

function renderSidebar(props: Partial<React.ComponentProps<typeof DashboardSidebar>> = {}) {
  return render(
    <MemoryRouter>
      <DashboardSidebar {...defaultProps} {...props} />
    </MemoryRouter>,
  );
}

describe('DashboardSidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset to "all sources writable" for the bulk of these tests; the
    // PR-C gating block below overrides as needed.
    hasPermissionMock.mockImplementation(() => true);
  });

  it('renders all source names', () => {
    renderSidebar();
    expect(screen.getByText('Source Alpha')).toBeInTheDocument();
    expect(screen.getByText('Source Beta')).toBeInTheDocument();
    expect(screen.getByText('Source Gamma')).toBeInTheDocument();
  });

  it('selected card has .selected class', () => {
    renderSidebar({ selectedSourceId: 'src-2' });
    const cards = document.querySelectorAll('.dashboard-source-card');
    expect(cards[0]).not.toHaveClass('selected');
    expect(cards[1]).toHaveClass('selected');
    expect(cards[2]).not.toHaveClass('selected');
  });

  it('calls onSelectSource when clicking a card', () => {
    const onSelectSource = vi.fn();
    renderSidebar({ onSelectSource });
    fireEvent.click(screen.getByText('Source Alpha').closest('.dashboard-source-card')!);
    expect(onSelectSource).toHaveBeenCalledWith('src-1');
  });

  it('shows node count for authenticated users', () => {
    renderSidebar({ isAuthenticated: true });
    // t() mock returns key with {{count}} interpolation stripped (pluralized key)
    const counts = screen.getAllByText(/source\.node_count/);
    expect(counts.length).toBeGreaterThanOrEqual(2);
  });

  it('shows lock icon and not node count for unauthenticated users', () => {
    renderSidebar({ isAuthenticated: false });
    const locks = document.querySelectorAll('.dashboard-lock-icon .lucide-lock');
    expect(locks.length).toBeGreaterThan(0);
    expect(screen.queryByText(/source\.node_count/)).not.toBeInTheDocument();
  });

  it('shows kebab menu button when caller has sources:write on each source', () => {
    // PR-C: kebab visibility is gated by per-source sources:write rather
    // than the legacy isAdmin prop. With the default mock granting all
    // sources, every card renders its kebab.
    renderSidebar({ isAdmin: true });
    const kebabBtns = screen.getAllByRole('button', { name: 'source.options' });
    expect(kebabBtns).toHaveLength(3);
  });

  it('draws the kebab with UiIcon, not a text glyph (#4173 N8)', () => {
    renderSidebar({ isAdmin: true });
    const kebab = screen.getAllByRole('button', { name: 'source.options' })[0];
    expect(kebab.textContent).not.toContain('\u22ee');
    expect(kebab.querySelector('[data-ui-icon="more"]')).not.toBeNull();
  });

  it('does NOT show kebab menu when caller lacks sources:write on all sources', () => {
    hasPermissionMock.mockImplementation(() => false);
    renderSidebar({ isAdmin: false });
    expect(screen.queryByRole('button', { name: 'source.options' })).not.toBeInTheDocument();
  });

  // PR-C: per-source `sources:write` gating for the Prune Outside ROI
  // kebab. (a) non-admin with sources:write on the specific source still
  // sees the kebab; (b) admin without sources:write does not.
  it('non-admin with sources:write on a source sees the kebab on that source', () => {
    // Only grant src-2; others should be hidden.
    hasPermissionMock.mockImplementation((_resource: string, _action: string, opts?: { sourceId?: string | null }) => {
      return opts?.sourceId === 'src-2';
    });
    renderSidebar({ isAdmin: false });
    const kebabBtns = screen.queryAllByRole('button', { name: 'source.options' });
    expect(kebabBtns).toHaveLength(1);
  });

  it('admin without sources:write on any source does not see the kebab', () => {
    // The hasPermission consumer in DashboardSidebar treats false as no
    // kebab; the admin short-circuit lives inside the real useAuth hook,
    // which is mocked here. Verifying the mock-driven behavior is enough
    // to prove the gate flipped from isAdmin to the permission call.
    hasPermissionMock.mockImplementation(() => false);
    renderSidebar({ isAdmin: true });
    expect(screen.queryByRole('button', { name: 'source.options' })).not.toBeInTheDocument();
  });

  it('renders mesh-activity badge with the live tone when most heard nodes are recent', () => {
    const statusMap = new Map<string, SourceStatus | null>([
      ['src-1', { sourceId: 'src-1', connected: true, activeNodeCount: 4 }],
      ['src-2', { sourceId: 'src-2', connected: false }],
      ['src-3', null],
    ]);
    renderSidebar({ statusMap });
    const live = document.querySelector('.dashboard-activity-live');
    expect(live).toBeInTheDocument();
    // The i18n test mock returns keys verbatim — verify the mesh-activity
    // key wires through (interpolation isn't exercised here).
    expect(live?.textContent).toMatch(/source\.node_activity/);
  });

  it('labels the activity badge as a fixed 2h informational stat, not a filter (#5344)', () => {
    const statusMap = new Map<string, SourceStatus | null>([
      ['src-1', { sourceId: 'src-1', connected: true, activeNodeCount: 4 }],
      ['src-2', { sourceId: 'src-2', connected: false }],
      ['src-3', null],
    ]);
    renderSidebar({ statusMap });
    const badge = document.querySelector('.dashboard-activity-badge');
    // Visible text and tooltip use the role-explicit keys; en.json wording is
    // pinned in src/utils/ageWindow.locale.test.ts.
    // Count and role label are separate children so the pill stays short and
    // the label can be styled quieter; the tooltip keeps the full explanation.
    const parts = Array.from(badge?.children ?? []).map((el) => el.textContent);
    expect(parts).toEqual(['source.node_activity_count', 'source.node_activity_window']);
    expect(badge?.getAttribute('title')).toBe('source.node_activity_recent_title');
    // The status row may wrap so the pill never clips at the card edge.
    expect(badge?.parentElement?.className).toMatch(/statusRow/);
  });

  it('a lookup-only card keeps its node count and activity badge, labelled with the 24h window (#6842)', () => {
    const sources: DashboardSource[] = [
      { id: 'lk-1', name: 'Canada shadow', type: 'mqtt_bridge', enabled: true, lookupOnly: true } as DashboardSource,
    ];
    renderSidebar({
      sources,
      statusMap: new Map([['lk-1', { sourceId: 'lk-1', connected: true, nodeCount: 120, activeNodeCount: 80 } as SourceStatus]]),
      nodeCounts: new Map([['lk-1', 120]]),
    });
    const badge = document.querySelector('.dashboard-activity-badge');
    expect(badge).toBeInTheDocument();
    const parts = Array.from(badge?.children ?? []).map((el) => el.textContent);
    expect(parts).toEqual(['source.node_activity_count', 'source.node_activity_window_lookup']);
    expect(badge?.getAttribute('title')).toBe('source.node_activity_lookup_title');
  });

  it('lets the card header wrap so badges never squeeze the name to nothing (#6844)', () => {
    const sources: DashboardSource[] = [
      { id: 'lk-1', name: 'Canada shadow', type: 'mqtt_bridge', enabled: true, lookupOnly: true } as DashboardSource,
    ];
    renderSidebar({ sources, statusMap: new Map(), nodeCounts: new Map() });
    const name = screen.getByText('Canada shadow');
    expect(name.className).toMatch(/cardName/);
    expect(name.parentElement?.className).toMatch(/cardHeader/);
  });

  it('renders mesh-activity badge with idle tone when zero nodes heard recently', () => {
    const statusMap = new Map<string, SourceStatus | null>([
      ['src-1', { sourceId: 'src-1', connected: true, activeNodeCount: 0 }],
      ['src-2', { sourceId: 'src-2', connected: false }],
      ['src-3', null],
    ]);
    renderSidebar({ statusMap });
    expect(document.querySelector('.dashboard-activity-idle')).toBeInTheDocument();
  });

  it('omits mesh-activity badge when activeNodeCount is missing from server', () => {
    // Older server / pre-migration deployment — graceful fallback
    const statusMap = new Map<string, SourceStatus | null>([
      ['src-1', { sourceId: 'src-1', connected: true }],
      ['src-2', { sourceId: 'src-2', connected: false }],
      ['src-3', null],
    ]);
    renderSidebar({ statusMap });
    expect(document.querySelector('.dashboard-activity-badge')).not.toBeInTheDocument();
  });

  it('shows sidebar navigation links', () => {
    renderSidebar();
    expect(screen.getByRole('button', { name: /source\.sidebar\.unified_messages/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /source\.sidebar\.unified_telemetry/ })).toBeInTheDocument();
  });

  it('gives every sidebar navigation link an icon (#4395)', () => {
    renderSidebar();
    const links = Array.from(
      document.querySelectorAll('.dashboard-sidebar-links .dashboard-sidebar-link'),
    );
    // Unified Messages, Unified Telemetry, Unified Packets, Map Analysis,
    // Analysis & Reports, Automation Engine.
    expect(links).toHaveLength(6);
    for (const link of links) {
      expect(link.querySelector('[data-ui-icon]')).not.toBeNull();
    }
    const iconNames = links.map((l) =>
      l.querySelector('[data-ui-icon]')?.getAttribute('data-ui-icon'),
    );
    expect(iconNames).toEqual(['messages', 'telemetry', 'package', 'map', 'reports', 'bot']);
  });

  it('renders Map Analysis link below the unified links and navigates to /analysis on click', async () => {
    const navigate = vi.fn();
    vi.mocked(useNavigate).mockReturnValue(navigate);

    renderSidebar(); // existing helper from this file

    const link = await screen.findByRole('button', { name: /source\.sidebar\.map_analysis/i });
    expect(link).toBeInTheDocument();

    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith('/analysis');
  });

  it('disables Open button for disabled sources', () => {
    renderSidebar();
    const openButtons = screen.getAllByRole('button', { name: 'source.open' });
    // src-1 (enabled) and src-2 (enabled) should NOT be disabled
    expect(openButtons[0]).not.toBeDisabled();
    expect(openButtons[1]).not.toBeDisabled();
    // src-3 (disabled) should be disabled
    expect(openButtons[2]).toBeDisabled();
  });

  describe('Unified pseudo-source', () => {
    const unifiedSource: DashboardSource = {
      id: UNIFIED_SOURCE_ID,
      name: 'Unified',
      type: '__unified__',
      enabled: true,
    };

    const renderWithUnified = (props: Partial<typeof defaultProps> = {}) => {
      const sourcesWithUnified = [unifiedSource, ...makeSources()];
      const nodeCounts = new Map<string, number>([
        [UNIFIED_SOURCE_ID, 7],
        ['src-1', 5],
        ['src-2', 3],
        ['src-3', 0],
      ]);
      return renderSidebar({
        sources: sourcesWithUnified,
        nodeCounts,
        ...props,
      });
    };

    it('renders the Unified card when the synthetic source is in the list', () => {
      renderWithUnified();
      expect(screen.getByText('Unified')).toBeInTheDocument();
    });

    it('does NOT render an Open button for the Unified card', () => {
      renderWithUnified();
      // Three real sources still get Open buttons; the Unified card adds none.
      const openButtons = screen.getAllByRole('button', { name: 'source.open' });
      expect(openButtons).toHaveLength(3);
    });

    it('does NOT render a kebab menu for the Unified card even for admin users', () => {
      renderWithUnified({ isAdmin: true });
      // Three real sources keep their kebabs; Unified gets none.
      const kebabs = screen.getAllByRole('button', { name: 'source.options' });
      expect(kebabs).toHaveLength(3);
    });

    it('does NOT render a type/VN badge for the Unified card', () => {
      renderWithUnified();
      // The synthetic type token must never surface as a visible badge.
      expect(screen.queryByText('__unified__')).not.toBeInTheDocument();
    });

    it('shows connected status when at least one backing source is connected', () => {
      renderWithUnified();
      const unifiedCard = screen.getByText('Unified').closest('.dashboard-source-card')!;
      const dot = unifiedCard.querySelector('.dashboard-status-dot');
      expect(dot).not.toBeNull();
      expect(dot?.classList.contains('connected')).toBe(true);
    });

    it('shows disconnected status when no backing source is connected', () => {
      const allDown: Map<string, SourceStatus | null> = new Map([
        ['src-1', { sourceId: 'src-1', connected: false }],
        ['src-2', { sourceId: 'src-2', connected: false }],
        ['src-3', null],
      ]);
      renderWithUnified({ statusMap: allDown });
      const unifiedCard = screen.getByText('Unified').closest('.dashboard-source-card')!;
      const dot = unifiedCard.querySelector('.dashboard-status-dot');
      expect(dot?.classList.contains('disconnected')).toBe(true);
    });

    it('selects Unified when its card is clicked', () => {
      const onSelectSource = vi.fn();
      renderWithUnified({ onSelectSource });
      fireEvent.click(screen.getByText('Unified').closest('.dashboard-source-card')!);
      expect(onSelectSource).toHaveBeenCalledWith(UNIFIED_SOURCE_ID);
    });
  });

  describe('MeshCore MQTT ingest stopped after rejected logins (#5596)', () => {
    const ingestSources: DashboardSource[] = [
      { id: 'ingest-1', name: 'Region Feed', type: 'meshcore_mqtt', enabled: true },
    ];
    const REASON = 'Broker rejected the login 5 times in a row, so this source stopped reconnecting.';
    const stopped = new Map<string, SourceStatus | null>([
      [
        'ingest-1',
        {
          sourceId: 'ingest-1',
          connected: false,
          authStopped: true,
          permissionMessage: REASON,
          lastError: REASON,
        } as SourceStatus,
      ],
    ]);

    it('says the login was rejected instead of "connecting", and shows the reason', () => {
      renderSidebar({ sources: ingestSources, statusMap: stopped, nodeCounts: new Map([['ingest-1', 0]]) });

      expect(screen.getByText('source.status_auth_stopped')).toBeInTheDocument();
      expect(screen.queryByText('source.status_connecting')).toBeNull();
      const badge = document.querySelector('.dashboard-permission-badge')!;
      expect(badge).not.toBeNull();
      expect(badge.getAttribute('title')).toBe(REASON);
    });

    it('offers Connect even though auto-connect is on, and wires it to onConnectSource', () => {
      const onConnectSource = vi.fn();
      renderSidebar({
        sources: ingestSources,
        statusMap: stopped,
        nodeCounts: new Map([['ingest-1', 0]]),
        isAdmin: true,
        onConnectSource,
      });

      const button = screen.getByText('source.connect');
      expect(button.getAttribute('title')).toBe(REASON);
      fireEvent.click(button);
      expect(onConnectSource).toHaveBeenCalledWith('ingest-1');
    });

    it('offers no Connect button while the source is merely retrying', () => {
      renderSidebar({
        sources: ingestSources,
        statusMap: new Map([['ingest-1', { sourceId: 'ingest-1', connected: false, authStopped: false } as SourceStatus]]),
        nodeCounts: new Map([['ingest-1', 0]]),
        isAdmin: true,
        onConnectSource: vi.fn(),
      });

      expect(screen.queryByText('source.connect')).toBeNull();
      expect(screen.getByText('source.status_connecting')).toBeInTheDocument();
    });
  });

  describe('MQTT bridge stopped after rejected logins', () => {
    const bridge: DashboardSource[] = [
      { id: 'bridge-9', name: 'Upstream Bridge', type: 'mqtt_bridge', enabled: true },
    ];
    const counts = new Map([['bridge-9', 0]]);
    const REASON = 'Broker rejected the login 5 times in a row, so this bridge stopped reconnecting.';
    const statusOf = (over: Record<string, unknown>) =>
      new Map<string, SourceStatus | null>([
        ['bridge-9', { sourceId: 'bridge-9', connected: true, ...over } as SourceStatus],
      ]);
    const subscriberStopped = statusOf({
      connected: false,
      authStopped: true,
      authStoppedGatewayCount: 0,
      permissionMessage: REASON,
      lastError: REASON,
    });
    const gatewayBadge = () => screen.queryByTestId('gateway-stopped-badge');

    it('a stopped subscriber reads "Login rejected", with the reason and a Connect button', () => {
      const onConnectSource = vi.fn();
      renderSidebar({ sources: bridge, statusMap: subscriberStopped, nodeCounts: counts, isAdmin: true, onConnectSource });

      expect(screen.getByText('source.status_auth_stopped')).toBeInTheDocument();
      expect(screen.queryByText('source.status_connecting')).toBeNull();
      expect(document.querySelector('.dashboard-permission-badge')!.getAttribute('title')).toBe(REASON);
      expect(gatewayBadge()).toBeNull();

      const button = screen.getByText('source.connect');
      expect(button.getAttribute('title')).toBe(REASON);
      fireEvent.click(button);
      expect(onConnectSource).toHaveBeenCalledWith('bridge-9');
    });

    it('stopped gateways show a count badge, with the ids in the tooltip when the viewer gets them', () => {
      renderSidebar({
        sources: bridge,
        statusMap: statusOf({ authStoppedGatewayCount: 2, authStoppedGateways: ['!0000aaaa', '!0000bbbb'] }),
        nodeCounts: counts,
      });

      // The bridge itself is still connected.
      expect(screen.getByText('source.status_connected')).toBeInTheDocument();
      const badge = gatewayBadge()!;
      expect(badge.textContent).toMatch(/source\.gateways_rejected/);
      const title = badge.getAttribute('title') ?? '';
      expect(title).toContain('source.gateways_rejected_help');
      expect(title).toContain('!0000aaaa');
      expect(title).toContain('!0000bbbb');
    });

    it('a viewer who gets no ids still sees the count, and a tooltip without ids', () => {
      renderSidebar({
        sources: bridge,
        statusMap: statusOf({ authStoppedGatewayCount: 2 }),
        nodeCounts: counts,
        isAuthenticated: false,
      });

      const badge = gatewayBadge()!;
      expect(badge.textContent).toMatch(/source\.gateways_rejected/);
      expect(badge.getAttribute('title')).toBe('source.gateways_rejected_help');
    });

    it('offers an admin a Retry for stopped gateways while the bridge stays connected', () => {
      const onConnectSource = vi.fn();
      renderSidebar({
        sources: bridge,
        statusMap: statusOf({ authStoppedGatewayCount: 1, authStoppedGateways: ['!0000aaaa'] }),
        nodeCounts: counts,
        isAdmin: true,
        onConnectSource,
      });

      expect(screen.queryByText('source.connect')).toBeNull();
      const button = screen.getByText('source.retry_gateways');
      expect(button.getAttribute('title')).toBe('source.retry_gateways_help');
      fireEvent.click(button);
      expect(onConnectSource).toHaveBeenCalledWith('bridge-9');
    });

    it('offers a non-admin no Retry', () => {
      renderSidebar({
        sources: bridge,
        statusMap: statusOf({ authStoppedGatewayCount: 1 }),
        nodeCounts: counts,
        isAdmin: false,
        onConnectSource: vi.fn(),
      });

      expect(gatewayBadge()).not.toBeNull();
      expect(screen.queryByText('source.retry_gateways')).toBeNull();
    });

    it('a healthy bridge shows no rejected badge and no Connect or Retry', () => {
      renderSidebar({
        sources: bridge,
        statusMap: statusOf({ authStopped: false, authStoppedGatewayCount: 0, authStoppedGateways: [] }),
        nodeCounts: counts,
        isAdmin: true,
        onConnectSource: vi.fn(),
      });

      expect(gatewayBadge()).toBeNull();
      expect(screen.queryByText('source.connect')).toBeNull();
      expect(screen.queryByText('source.retry_gateways')).toBeNull();
    });

    it('a bridge that is merely retrying shows "connecting" and no Connect button', () => {
      renderSidebar({
        sources: bridge,
        statusMap: statusOf({ connected: false, authStopped: false, authStoppedGatewayCount: 0 }),
        nodeCounts: counts,
        isAdmin: true,
        onConnectSource: vi.fn(),
      });

      expect(screen.getByText('source.status_connecting')).toBeInTheDocument();
      expect(screen.queryByText('source.connect')).toBeNull();
    });
  });

  describe('Per-gateway publisher badge (mqtt_bridge)', () => {
    const bridgeSources: DashboardSource[] = [
      { id: 'bridge-1', name: 'Bridge Up', type: 'mqtt_bridge', enabled: true },
    ];

    function statusWithPublishers(
      publishers: Record<string, { connected: boolean; publishes: number; lastError: string | null }>,
    ): Map<string, SourceStatus | null> {
      return new Map([
        [
          'bridge-1',
          {
            sourceId: 'bridge-1',
            connected: true,
            publishers,
          } as SourceStatus,
        ],
      ]);
    }

    it('renders a "N gateways" badge with the connected style when every pool entry is connected', () => {
      renderSidebar({
        sources: bridgeSources,
        statusMap: statusWithPublishers({
          '!aabbccdd': { connected: true, publishes: 5, lastError: null },
          '!11223344': { connected: true, publishes: 2, lastError: null },
        }),
        nodeCounts: new Map([['bridge-1', 0]]),
      });
      const badge = document.querySelector('.dashboard-publisher-badge')!;
      expect(badge).not.toBeNull();
      // The i18n test mock returns keys verbatim — assert the "all
      // connected" key wired through (interpolation isn't exercised).
      expect(badge.textContent).toMatch(/source\.publishers_all_connected/);
      // No partial modifier when everyone's connected.
      expect(badge.classList.contains('dashboard-publisher-partial')).toBe(false);
      // Tooltip lists each publisher's clientId + state + publish count.
      const title = badge.getAttribute('title') ?? '';
      expect(title).toContain('connected !aabbccdd');
      expect(title).toContain('(5 pubs)');
      expect(title).toContain('connected !11223344');
      expect(title).toContain('(2 pubs)');
    });

    it('switches to partial style + alternate key when at least one publisher is down', () => {
      renderSidebar({
        sources: bridgeSources,
        statusMap: statusWithPublishers({
          '!aabbccdd': { connected: true, publishes: 5, lastError: null },
          '!11223344': { connected: false, publishes: 0, lastError: 'CONNACK 5 NOT_AUTHORIZED' },
        }),
        nodeCounts: new Map([['bridge-1', 0]]),
      });
      const badge = document.querySelector('.dashboard-publisher-badge')!;
      expect(badge.textContent).toMatch(/source\.publishers_partial/);
      expect(badge.classList.contains('dashboard-publisher-partial')).toBe(true);
      // Down entry's last error surfaces in the tooltip so the operator
      // can diagnose without opening DevTools.
      expect(badge.getAttribute('title') ?? '').toContain('CONNACK 5 NOT_AUTHORIZED');
    });

    it('renders no badge when the bridge is in single mode (publishers map empty)', () => {
      renderSidebar({
        sources: bridgeSources,
        statusMap: statusWithPublishers({}),
        nodeCounts: new Map([['bridge-1', 0]]),
      });
      expect(document.querySelector('.dashboard-publisher-badge')).toBeNull();
    });

    it('renders no badge for non-mqtt_bridge sources even if publishers field is present', () => {
      const tcpSource: DashboardSource[] = [
        { id: 'src-x', name: 'Some TCP', type: 'meshtastic_tcp', enabled: true },
      ];
      const statusMap: Map<string, SourceStatus | null> = new Map([
        [
          'src-x',
          {
            sourceId: 'src-x',
            connected: true,
            publishers: { '!aabbccdd': { connected: true, publishes: 1, lastError: null } },
          } as SourceStatus,
        ],
      ]);
      renderSidebar({
        sources: tcpSource,
        statusMap,
        nodeCounts: new Map([['src-x', 0]]),
      });
      expect(document.querySelector('.dashboard-publisher-badge')).toBeNull();
    });
  });

  describe('Analyzer Observer badge (#5014 Phase 2 WP3)', () => {
    const observerSource = (config: Record<string, unknown>): DashboardSource[] => [
      { id: 'obs-1', name: 'Observer Source', type: 'meshcore', enabled: true, config },
    ];

    it('shows OBS c/N + statusOn when the status poll reports some brokers connected', () => {
      renderSidebar({
        sources: observerSource({
          observer: {
            enabled: true,
            brokers: [{ url: 'wss://a.example.com:443' }, { url: 'wss://b.example.com:443' }],
          },
        }),
        statusMap: new Map([
          [
            'obs-1',
            {
              sourceId: 'obs-1',
              connected: true,
              observer: {
                brokers: [{ connected: true }, { connected: false }],
              },
            } as SourceStatus,
          ],
        ]),
        nodeCounts: new Map([['obs-1', 0]]),
      });
      const badge = document.querySelector('.dashboard-source-card-badge[title*="observer_badge_title"]');
      expect(badge).not.toBeNull();
      expect(badge!.textContent).toContain('OBS 1/2');
      expect(badge!.querySelector('[data-ui-icon="statusOn"]')).not.toBeNull();
    });

    it('shows OBS N (config count) + statusOff + "status unavailable" title when status.observer is absent', () => {
      renderSidebar({
        sources: observerSource({
          observer: {
            enabled: true,
            brokers: [{ url: 'wss://a.example.com:443' }, { url: 'wss://b.example.com:443' }],
          },
        }),
        statusMap: new Map([['obs-1', { sourceId: 'obs-1', connected: true } as SourceStatus]]),
        nodeCounts: new Map([['obs-1', 0]]),
      });
      const badge = document.querySelector('.dashboard-source-card-badge[title*="observer_badge_unknown"]');
      expect(badge).not.toBeNull();
      expect(badge!.textContent).toContain('OBS 2');
      expect(badge!.textContent).not.toMatch(/OBS \d+\/\d+/);
      expect(badge!.querySelector('[data-ui-icon="statusOff"]')).not.toBeNull();
    });

    it('counts a legacy brokerUrl-only config as 1 broker', () => {
      renderSidebar({
        sources: observerSource({
          observer: { enabled: true, brokerUrl: 'wss://legacy.example.com:443' },
        }),
        statusMap: new Map([['obs-1', { sourceId: 'obs-1', connected: true } as SourceStatus]]),
        nodeCounts: new Map([['obs-1', 0]]),
      });
      const badge = document.querySelector('.dashboard-source-card-badge[title*="observer_badge_unknown"]');
      expect(badge).not.toBeNull();
      expect(badge!.textContent).toContain('OBS 1');
    });

    it('renders no badge when observer.enabled is false', () => {
      renderSidebar({
        sources: observerSource({ observer: { enabled: false, brokers: [{ url: 'wss://a.example.com:443' }] } }),
        statusMap: new Map([['obs-1', { sourceId: 'obs-1', connected: true } as SourceStatus]]),
        nodeCounts: new Map([['obs-1', 0]]),
      });
      expect(
        document.querySelector('.dashboard-source-card-badge[title*="observer_badge"]'),
      ).toBeNull();
    });

    it('renders no observer badge for a non-meshcore source even with an observer config block', () => {
      const nonMeshcore: DashboardSource[] = [
        {
          id: 'src-x',
          name: 'Some TCP',
          type: 'meshtastic_tcp',
          enabled: true,
          config: { observer: { enabled: true, brokers: [{ url: 'wss://a.example.com:443' }] } },
        },
      ];
      renderSidebar({
        sources: nonMeshcore,
        statusMap: new Map([['src-x', { sourceId: 'src-x', connected: true } as SourceStatus]]),
        nodeCounts: new Map([['src-x', 0]]),
      });
      expect(
        document.querySelector('.dashboard-source-card-badge[title*="observer_badge"]'),
      ).toBeNull();
    });
  });

  // Issue #3355 — drag handles are hidden until the admin enters Edit mode.
  describe('Edit mode (drag-reorder gating)', () => {
    const queryDragHandles = () =>
      document.querySelectorAll('[title="Drag to reorder"]');

    it('does NOT render the Edit button when reordering is not wired up', () => {
      // No onReorderSources prop → canReorder is false regardless of perms.
      renderSidebar();
      expect(
        screen.queryByRole('button', { name: 'source.edit_mode' }),
      ).not.toBeInTheDocument();
    });

    it('does NOT render the Edit button without sources:write permission', () => {
      hasPermissionMock.mockImplementation(() => false);
      renderSidebar({ onReorderSources: vi.fn() });
      expect(
        screen.queryByRole('button', { name: 'source.edit_mode' }),
      ).not.toBeInTheDocument();
    });

    it('renders the Edit button for a permitted viewer with reorder wired up', () => {
      renderSidebar({ onReorderSources: vi.fn() });
      expect(
        screen.getByRole('button', { name: 'source.edit_mode' }),
      ).toBeInTheDocument();
    });

    it('hides drag handles until Edit mode is toggled on', () => {
      renderSidebar({ onReorderSources: vi.fn() });
      // Default: no handles.
      expect(queryDragHandles().length).toBe(0);

      fireEvent.click(screen.getByRole('button', { name: 'source.edit_mode' }));

      // Edit mode on: one handle per real (non-unified) source.
      expect(queryDragHandles().length).toBe(3);
      // Button label flips to "Done".
      expect(
        screen.getByRole('button', { name: 'source.edit_mode_done' }),
      ).toBeInTheDocument();
    });

    it('hides drag handles again when Edit mode is toggled off', () => {
      renderSidebar({ onReorderSources: vi.fn() });
      const toggle = screen.getByRole('button', { name: 'source.edit_mode' });
      fireEvent.click(toggle);
      expect(queryDragHandles().length).toBe(3);
      fireEvent.click(screen.getByRole('button', { name: 'source.edit_mode_done' }));
      expect(queryDragHandles().length).toBe(0);
    });

    // Issue #5233 — a reorder handle is only draggable under a finger if the
    // browser is told not to claim the touch gesture for scrolling or text
    // selection first. The Channels handle shipped without `touch-action: none`
    // and could not be dragged on iOS at all; this one always had it, but the
    // bare ⠿ glyph it drew was still selectable, so a long-press could raise
    // the selection callout over it. Both now share DRAG_HANDLE_TOUCH_STYLE.
    //
    // `-webkit-touch-callout` is not asserted here: jsdom does not know the
    // property and drops it on serialization, so the element cannot report it
    // regardless of what React rendered. dragHandleStyle.test.tsx pins it on
    // the constant instead.
    it('gives every drag handle the styles a touch drag needs (#5233)', () => {
      renderSidebar({ onReorderSources: vi.fn() });
      fireEvent.click(screen.getByRole('button', { name: 'source.edit_mode' }));

      const handles = Array.from(queryDragHandles()) as HTMLElement[];
      expect(handles.length).toBe(3);

      handles.forEach((handle) => {
        expect(handle.style.touchAction).toBe('none');
        expect(handle.style.userSelect).toBe('none');
        expect(handle.style.getPropertyValue('-webkit-user-select')).toBe('none');
        // Drawn as a UiIcon now, not a selectable braille character.
        expect(handle.textContent).not.toContain('⠿');
        expect(handle.querySelector('svg')).not.toBeNull();
      });
    });
  });

  // Issue #3356 — resizable sidebar with persisted width.
  describe('Resizable sidebar', () => {
    const WIDTH_KEY = 'dashboard-sidebar-width';

    beforeEach(() => {
      window.localStorage.clear();
    });

    const getAside = () => document.querySelector('aside.dashboard-sidebar') as HTMLElement;

    it('renders a resize handle', () => {
      renderSidebar();
      expect(
        screen.getByRole('separator', { name: 'source.resize_sidebar' }),
      ).toBeInTheDocument();
    });

    it('applies the default width as a CSS variable when none is persisted', () => {
      renderSidebar();
      expect(getAside().style.getPropertyValue('--dashboard-sidebar-width')).toBe('240px');
    });

    it('loads a persisted width from localStorage', () => {
      window.localStorage.setItem(WIDTH_KEY, '320');
      renderSidebar();
      expect(getAside().style.getPropertyValue('--dashboard-sidebar-width')).toBe('320px');
    });

    it('clamps an out-of-range persisted width to the max bound', () => {
      window.localStorage.setItem(WIDTH_KEY, '9999');
      renderSidebar();
      expect(getAside().style.getPropertyValue('--dashboard-sidebar-width')).toBe('480px');
    });

    it('resizes via arrow keys and persists the new width', () => {
      renderSidebar();
      const handle = screen.getByRole('separator', { name: 'source.resize_sidebar' });
      fireEvent.keyDown(handle, { key: 'ArrowRight' });
      expect(getAside().style.getPropertyValue('--dashboard-sidebar-width')).toBe('256px');
      expect(window.localStorage.getItem(WIDTH_KEY)).toBe('256');
      fireEvent.keyDown(handle, { key: 'ArrowLeft' });
      expect(getAside().style.getPropertyValue('--dashboard-sidebar-width')).toBe('240px');
      expect(window.localStorage.getItem(WIDTH_KEY)).toBe('240');
    });

    it('does not shrink below the minimum width via keyboard', () => {
      window.localStorage.setItem(WIDTH_KEY, '208'); // 8px above the 200 min
      renderSidebar();
      const handle = screen.getByRole('separator', { name: 'source.resize_sidebar' });
      fireEvent.keyDown(handle, { key: 'ArrowLeft' });
      // 208 - 16 would be 192, clamped to the 200 minimum.
      expect(getAside().style.getPropertyValue('--dashboard-sidebar-width')).toBe('200px');
    });

    it('resizes via pointer drag and persists on pointer up', () => {
      renderSidebar();
      const handle = screen.getByRole('separator', { name: 'source.resize_sidebar' });
      fireEvent.pointerDown(handle, { clientX: 240 });
      fireEvent.pointerMove(window, { clientX: 300 });
      expect(getAside().style.getPropertyValue('--dashboard-sidebar-width')).toBe('300px');
      fireEvent.pointerUp(window, { clientX: 300 });
      expect(window.localStorage.getItem(WIDTH_KEY)).toBe('300');
    });
  });

  describe('shared footer (#4436)', () => {
    it('renders the Discord invite link in a new tab', () => {
      renderSidebar();
      const discord = screen.getByTitle('source.sidebar.discord');
      expect(discord).toHaveAttribute('href', 'https://discord.gg/JVR3VBETQE');
      expect(discord).toHaveAttribute('target', '_blank');
    });

    it('renders News, GitHub, and Website links', () => {
      renderSidebar();
      expect(screen.getByTitle('source.sidebar.news')).toBeInTheDocument();
      expect(screen.getByTitle('source.sidebar.github')).toHaveAttribute(
        'href',
        'https://github.com/Yeraze/meshmonitor',
      );
      expect(screen.getByTitle('source.sidebar.website')).toHaveAttribute(
        'href',
        'https://meshmonitor.org',
      );
    });

    it('hides Users for non-admin viewers and shows it for admins', () => {
      const { unmount } = renderSidebar({ isAdmin: false });
      expect(screen.queryByTitle('source.sidebar.users')).toBeNull();
      unmount();
      renderSidebar({ isAdmin: true });
      expect(screen.getByTitle('source.sidebar.users')).toBeInTheDocument();
    });

    it('shows the gear, named Global Settings, for a non-admin viewer with settings:read', () => {
      // Default mock grants every permission; the viewer is not an admin.
      // The dashboard gear opens /settings, the install-wide page, so it is
      // not called "Settings" like a source's own gear (#5683 follow-up).
      renderSidebar({ isAdmin: false });
      const gear = screen.getByTitle('nav.global_settings');
      expect(gear).toHaveAccessibleName('nav.global_settings');
      expect(screen.queryByTitle('source.sidebar.settings')).toBeNull();
    });

    it('hides Settings when the viewer lacks settings:read', () => {
      hasPermissionMock.mockImplementation(
        (resource: string) => resource !== 'settings',
      );
      renderSidebar({ isAdmin: false });
      expect(screen.queryByTitle('nav.global_settings')).toBeNull();
      expect(screen.queryByTitle('source.sidebar.settings')).toBeNull();
    });
  });

  // ── #5197: bulk "Mark all read" ─────────────────────────────────────────────
  //
  // Added BESIDE the #5124 visibility toggle, not in place of it. The request
  // asked to replace that toggle on the grounds that it is duplicated in
  // Settings; it is not — the sidebar chip is its only control and it gates the
  // 15s poll as well as the badge. These pin the rendering rules that keep both
  // controls usable in one header.
  describe('mark all DMs read (#5197)', () => {
    const markAllButton = () => screen.queryByText('source.mark_all_dms_read');

    it('is hidden when nothing is unread', () => {
      // Otherwise it would occupy header space permanently for an action that
      // has nothing to do — and crowd the toggle next to it on a narrow screen.
      renderSidebar({ unreadBySource: {}, onMarkAllDmsRead: vi.fn() });
      expect(markAllButton()).not.toBeInTheDocument();
    });

    it('appears once any source has an unread DM', () => {
      renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 3 } },
        onMarkAllDmsRead: vi.fn(),
      });
      expect(markAllButton()).toBeInTheDocument();
    });

    it('is hidden for an unauthenticated viewer', () => {
      renderSidebar({
        isAuthenticated: false,
        unreadBySource: { 'src-2': { directMessages: 3 } },
        onMarkAllDmsRead: vi.fn(),
      });
      expect(markAllButton()).not.toBeInTheDocument();
    });

    it('is hidden when the owner supplies no handler', () => {
      renderSidebar({ unreadBySource: { 'src-2': { directMessages: 3 } } });
      expect(markAllButton()).not.toBeInTheDocument();
    });

    it('fires immediately below the confirm threshold', () => {
      const onMarkAllDmsRead = vi.fn();
      const confirmSpy = vi.spyOn(window, 'confirm');
      renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 3 } },
        onMarkAllDmsRead,
      });

      fireEvent.click(markAllButton()!);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(onMarkAllDmsRead).toHaveBeenCalledTimes(1);
      confirmSpy.mockRestore();
    });

    it('confirms first when the total is large, and honours a cancel', () => {
      // Read state has no undo, so clearing a big backlog by stray tap is
      // unrecoverable. 50+ is the line; below it a prompt is just friction.
      const onMarkAllDmsRead = vi.fn();
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
      renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 30 }, 'src-3': { directMessages: 25 } },
        onMarkAllDmsRead,
      });

      fireEvent.click(markAllButton()!);
      expect(confirmSpy).toHaveBeenCalled();
      expect(onMarkAllDmsRead).not.toHaveBeenCalled();
      confirmSpy.mockRestore();
    });

    it('proceeds when a large-total confirm is accepted', () => {
      const onMarkAllDmsRead = vi.fn();
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 80 } },
        onMarkAllDmsRead,
      });

      fireEvent.click(markAllButton()!);
      expect(onMarkAllDmsRead).toHaveBeenCalledTimes(1);
      confirmSpy.mockRestore();
    });

    it('is disabled while the request is in flight', () => {
      renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 3 } },
        onMarkAllDmsRead: vi.fn(),
        markAllDmsReadPending: true,
      });
      expect(markAllButton()).toBeDisabled();
    });

    it('renders alongside the #5124 visibility toggle, not instead of it', () => {
      // The explicit anti-regression for the "replace it" half of the request:
      // with both handlers wired, BOTH controls must be present.
      renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 3 } },
        onMarkAllDmsRead: vi.fn(),
        onToggleUnreadIndicator: vi.fn(),
      });
      expect(screen.getByText('settings.unread_indicator')).toBeInTheDocument();
      expect(markAllButton()).toBeInTheDocument();
    });
  });

  // ── #5124: per-source unread DM badge ───────────────────────────────────────
  //
  // The counts arrive as a prop, already permission-filtered by the server
  // (`/api/messages/unread-by-source` re-checks `messages:read` per source id).
  // What this component owns is the rendering rule, and one part of it is
  // load-bearing: a source ABSENT from the map gets no badge, because absent
  // means "the server would not answer for this source", not "zero".
  describe('unread DM badge (#5124)', () => {
    const badges = () =>
      Array.from(document.querySelectorAll('.dashboard-unread-badge')).map(
        (el) => el.textContent,
      );

    it('renders a badge only for sources with a count', () => {
      renderSidebar({ unreadBySource: { 'src-2': { directMessages: 3 } } });
      expect(badges()).toEqual(['3']);
    });

    it('renders nothing when the map is empty', () => {
      renderSidebar({ unreadBySource: {} });
      expect(badges()).toEqual([]);
    });

    it('renders nothing when the indicator is off', () => {
      // The owner passes `undefined` rather than the data when the preference
      // is off, so the component never has to know about the preference.
      renderSidebar({ unreadBySource: undefined });
      expect(badges()).toEqual([]);
    });

    it('omits the badge for an unauthenticated viewer', () => {
      // Unread is per-user; an anonymous viewer has no unread state, and the
      // server returns nothing for them either.
      renderSidebar({
        isAuthenticated: false,
        unreadBySource: { 'src-2': { directMessages: 3 } },
      });
      expect(badges()).toEqual([]);
    });

    it('caps the displayed count at 99+', () => {
      renderSidebar({ unreadBySource: { 'src-2': { directMessages: 250 } } });
      expect(badges()).toEqual(['99+']);
    });

    it('treats a zero count as no badge', () => {
      // The server should never send 0, but a badge reading "0" would be worse
      // than none if it ever did.
      renderSidebar({ unreadBySource: { 'src-2': { directMessages: 0 } } });
      expect(badges()).toEqual([]);
    });

    it('shows the toggle only when the owner wired a handler', () => {
      const onToggleUnreadIndicator = vi.fn();
      const { unmount } = renderSidebar({ onToggleUnreadIndicator });
      const btn = screen.getByTitle('settings.unread_indicator_help');
      fireEvent.click(btn);
      // Default preference is on, so the click asks to turn it off.
      expect(onToggleUnreadIndicator).toHaveBeenCalledWith(false);
      unmount();

      renderSidebar({ onToggleUnreadIndicator: undefined });
      expect(screen.queryByTitle('settings.unread_indicator_help')).toBeNull();
    });
  });

  describe('MQTT direction badge (#5794)', () => {
    const sources: DashboardSource[] = [
      { id: 'brk', name: 'Broker', type: 'mqtt_broker', enabled: true, config: {} },
      { id: 'up', name: 'Upstream', type: 'mqtt_bridge', enabled: true, config: { brokerSourceId: 'brk' } },
      { id: 'solo', name: 'Watcher', type: 'mqtt_bridge', enabled: true, config: {} },
    ];

    it('takes bridge modes from status for a non-admin', () => {
      renderSidebar({
        sources,
        statusMap: new Map<string, SourceStatus | null>([
          ['brk', { sourceId: 'brk', connected: true }],
          ['up', { sourceId: 'up', connected: true, mode: 'subscribe_only' } as SourceStatus],
          ['solo', { sourceId: 'solo', connected: true, mode: 'bidirectional' } as SourceStatus],
        ]),
      });
      expect(screen.getByTestId('mqtt-direction-up')).toHaveAttribute('data-direction', 'downlink');
      expect(screen.getByTestId('mqtt-direction-brk')).toHaveAttribute('data-direction', 'downlink');
      expect(screen.getByTestId('mqtt-direction-solo')).toHaveAttribute('data-direction', 'monitor');
    });

    it('shows nothing for a non-admin when status carries no mode', () => {
      renderSidebar({ sources, statusMap: new Map() });
      expect(screen.queryByTestId('mqtt-direction-up')).not.toBeInTheDocument();
      expect(screen.queryByTestId('mqtt-direction-brk')).not.toBeInTheDocument();
    });

    it('marks a linked node as client proxy, without the warning colour', () => {
      renderSidebar({
        sources: [
          ...sources,
          { id: 'n', name: 'Node', type: 'meshtastic_tcp', enabled: true, config: { mqttLink: { enabled: true, mqttBrokerSourceId: 'brk' } } },
        ],
        statusMap: new Map(),
      });
      const chip = screen.getByTestId('mqtt-direction-n');
      expect(chip).toHaveAttribute('data-direction', 'client_proxy');
      expect(chip.className).not.toMatch(/mqttDirToMesh/);
      expect(chip.querySelector('svg')).not.toBeNull();
    });

    it('falls back to config for an admin', () => {
      renderSidebar({ sources, statusMap: new Map(), isAdmin: true });
      expect(screen.getByTestId('mqtt-direction-up')).toHaveAttribute('data-direction', 'both');
    });
  });

  describe('MQTT overlap badge (#5794 Phase 3)', () => {
    const sources: DashboardSource[] = [
      { id: 'b1', name: 'Bridge 1', type: 'mqtt_bridge', enabled: true, config: {} },
      { id: 'b2', name: 'Bridge 2', type: 'mqtt_bridge', enabled: true, config: {} },
      { id: 'n', name: 'Node', type: 'meshtastic_tcp', enabled: true, config: {} },
      { id: 'quiet', name: 'Quiet', type: 'mqtt_bridge', enabled: true, config: {} },
    ];

    it('marks each source a warning names, and only those', () => {
      renderSidebar({
        sources,
        mqttOverlapWarnings: [
          {
            kind: 'shared_broker',
            severity: 'warning',
            sources: [{ id: 'b1', name: 'Bridge 1' }, { id: 'b2', name: 'Bridge 2' }],
            topic: 'msh/#',
          },
          { kind: 'node_unverified', severity: 'info', sources: [{ id: 'n', name: 'Node' }], reason: 'not_loaded' },
        ],
      });
      const b1 = screen.getByTestId('mqtt-overlap-b1');
      expect(b1).toHaveAttribute('title', 'mqtt_overlap.shared_broker');
      expect(b1.className).toMatch(/mqttOverlap/);
      expect(b1.className).not.toMatch(/mqttOverlapInfo/);
      expect(screen.getByTestId('mqtt-overlap-b2')).toBeInTheDocument();
      // An unverified node is info, not a warning.
      expect(screen.getByTestId('mqtt-overlap-n').className).toMatch(/mqttOverlapInfo/);
      expect(screen.queryByTestId('mqtt-overlap-quiet')).not.toBeInTheDocument();
    });

    it('draws nothing when the owner passes no warnings', () => {
      renderSidebar({ sources });
      expect(screen.queryByTestId('mqtt-overlap-b1')).not.toBeInTheDocument();
    });
  });

  describe('FWD pill (#5537)', () => {
    const withForwarding = (forwarding: SourceStatus['forwarding'] | undefined) =>
      new Map<string, SourceStatus | null>([
        ['src-1', { sourceId: 'src-1', connected: true, forwarding }],
        ['src-2', { sourceId: 'src-2', connected: false }],
        ['src-3', null],
      ]);

    it('is absent when the status carries no forwarding summary', () => {
      renderSidebar();
      expect(screen.queryByTestId('fwd-pill-src-1')).not.toBeInTheDocument();
    });

    it('shows on + active rule count, clickable with write access', async () => {
      const onToggleForwarding = vi.fn().mockResolvedValue(undefined);
      const onSelectSource = vi.fn();
      renderSidebar({
        statusMap: withForwarding({ enabled: true, ruleCount: 3, activeRuleCount: 2, canWrite: true }),
        onToggleForwarding,
        onSelectSource,
      });
      const pill = screen.getByTestId('fwd-pill-src-1');
      expect(pill).toHaveAttribute('aria-pressed', 'true');
      expect(pill).toHaveTextContent(/2$/);
      expect(pill).not.toBeDisabled();
      fireEvent.click(pill);
      await waitFor(() => expect(onToggleForwarding).toHaveBeenCalledWith('src-1', false));
      // The click stays on the pill and does not select the card.
      expect(onSelectSource).not.toHaveBeenCalled();
    });

    it('shows off and turns forwarding back on', async () => {
      const onToggleForwarding = vi.fn().mockResolvedValue(undefined);
      renderSidebar({
        statusMap: withForwarding({ enabled: false, ruleCount: 3, activeRuleCount: 2, canWrite: true }),
        onToggleForwarding,
      });
      const pill = screen.getByTestId('fwd-pill-src-1');
      expect(pill).toHaveAttribute('aria-pressed', 'false');
      expect(pill).toHaveTextContent(/off$/);
      fireEvent.click(pill);
      await waitFor(() => expect(onToggleForwarding).toHaveBeenCalledWith('src-1', true));
    });

    it('is read-only without automation write on the source', () => {
      const onToggleForwarding = vi.fn();
      renderSidebar({
        statusMap: withForwarding({ enabled: true, ruleCount: 1, activeRuleCount: 1, canWrite: false }),
        onToggleForwarding,
      });
      const pill = screen.getByTestId('fwd-pill-src-1');
      expect(pill).toBeDisabled();
      fireEvent.click(pill);
      expect(onToggleForwarding).not.toHaveBeenCalled();
    });

    it('is read-only when no toggle handler is wired', () => {
      renderSidebar({
        statusMap: withForwarding({ enabled: true, ruleCount: 1, activeRuleCount: 1, canWrite: true }),
      });
      expect(screen.getByTestId('fwd-pill-src-1')).toBeDisabled();
    });
  });
});

// A viewer without `sources:read` gets the flags the card draws from but not
// the endpoints behind them: no Virtual Node port, no Observer broker list.
describe('source card with endpoints withheld', () => {
  it('shows a bare VN badge when the Virtual Node port is withheld', () => {
    renderSidebar({
      sources: [
        { id: 'vn-1', name: 'VN Source', type: 'meshtastic_tcp', enabled: true, config: { virtualNode: { enabled: true } } },
      ],
      statusMap: new Map([['vn-1', { sourceId: 'vn-1', connected: true } as SourceStatus]]),
      nodeCounts: new Map([['vn-1', 0]]),
    });
    const badge = document.querySelector('.dashboard-source-card-badge[title="source.virtual_node_badge_title"]');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toBe('VN');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('keeps the port on the VN badge when the server sends it', () => {
    renderSidebar({
      sources: [
        {
          id: 'vn-1',
          name: 'VN Source',
          type: 'meshtastic_tcp',
          enabled: true,
          config: { virtualNode: { enabled: true, port: 4404 } },
        },
      ],
      statusMap: new Map([['vn-1', { sourceId: 'vn-1', connected: true } as SourceStatus]]),
      nodeCounts: new Map([['vn-1', 0]]),
    });
    const badge = document.querySelector('.dashboard-source-card-badge[title="source.virtual_node_badge_title"]');
    expect(badge!.textContent).toBe('VN:4404');
  });

  it('draws the Observer badge from brokerCount when the broker list is withheld', () => {
    renderSidebar({
      sources: [
        {
          id: 'obs-1',
          name: 'Observer Source',
          type: 'meshcore',
          enabled: true,
          config: { observer: { enabled: true, brokerCount: 2 } },
        },
      ],
      statusMap: new Map([
        [
          'obs-1',
          {
            sourceId: 'obs-1',
            connected: true,
            observer: { connected: true, brokers: [{ connected: true }, { connected: false }] },
          } as unknown as SourceStatus,
        ],
      ]),
      nodeCounts: new Map([['obs-1', 0]]),
    });
    const badge = document.querySelector('.dashboard-source-card-badge[title*="observer_badge_title"]');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toContain('OBS 1/2');
  });
  describe('MQTT proxy warning (#5013)', () => {
    const nodeSources = (): DashboardSource[] => [
      { id: 'src-1', name: 'Source Alpha', type: 'meshtastic_tcp', enabled: true },
      { id: 'src-2', name: 'Source Beta', type: 'mqtt_bridge', enabled: true },
      { id: 'src-3', name: 'Source Gamma', type: 'meshcore', enabled: false },
    ];
    // The server sends `mqttProxyUnlinked` only when its rule holds AND the
    // viewer has `configuration` read on the source; the card draws what it gets.
    const withFlag = (flag: boolean | undefined) =>
      new Map<string, SourceStatus | null>([
        ['src-1', { sourceId: 'src-1', connected: true, ...(flag === undefined ? {} : { mqttProxyUnlinked: flag }) }],
        ['src-2', { sourceId: 'src-2', connected: true }],
        ['src-3', null],
      ]);

    it('is absent when the status carries no flag (rule false, or viewer lacks the grant)', () => {
      renderSidebar({ sources: nodeSources(), statusMap: withFlag(undefined) });
      expect(screen.queryByTestId('mqtt-proxy-warning-src-1')).not.toBeInTheDocument();
    });

    it('is absent when the flag is false', () => {
      renderSidebar({ sources: nodeSources(), statusMap: withFlag(false) });
      expect(screen.queryByTestId('mqtt-proxy-warning-src-1')).not.toBeInTheDocument();
    });

    it('shows on the flagged Meshtastic node card only', () => {
      renderSidebar({ sources: nodeSources(), statusMap: withFlag(true) });
      expect(screen.getByTestId('mqtt-proxy-warning-src-1')).toBeInTheDocument();
      expect(screen.queryByTestId('mqtt-proxy-warning-src-2')).not.toBeInTheDocument();
      expect(screen.queryByTestId('mqtt-proxy-warning-src-3')).not.toBeInTheDocument();
    });

    it('ignores the flag on a source that is not a Meshtastic node', () => {
      renderSidebar({
        sources: nodeSources(),
        statusMap: new Map<string, SourceStatus | null>([
          ['src-1', { sourceId: 'src-1', connected: true }],
          ['src-2', { sourceId: 'src-2', connected: true, mqttProxyUnlinked: true }],
          ['src-3', null],
        ]),
      });
      expect(screen.queryByTestId('mqtt-proxy-warning-src-2')).not.toBeInTheDocument();
    });

    it('opens the detail with the sidecar caveat and both links, without selecting the card', () => {
      const navigate = vi.fn();
      vi.mocked(useNavigate).mockReturnValue(navigate);
      const onSelectSource = vi.fn();
      renderSidebar({ sources: nodeSources(), statusMap: withFlag(true), onSelectSource });

      const badge = screen.getByTestId('mqtt-proxy-warning-src-1');
      expect(badge).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('mqtt-proxy-warning-detail-src-1')).not.toBeInTheDocument();

      fireEvent.click(badge);
      expect(badge).toHaveAttribute('aria-expanded', 'true');
      const detail = screen.getByTestId('mqtt-proxy-warning-detail-src-1');
      // The i18n mock returns keys: the sidecar caveat must be on the card.
      expect(detail).toHaveTextContent('source.mqtt_proxy_warning_sidecar');
      const docs = detail.querySelector('a');
      expect(docs).toHaveAttribute('href', 'https://meshmonitor.org/features/mqtt-broker#why-no-mqtt-traffic');
      expect(docs).toHaveAttribute('target', '_blank');

      fireEvent.click(screen.getByTestId('mqtt-proxy-warning-open-src-1'));
      expect(navigate).toHaveBeenCalledWith('/source/src-1/configuration');
      fireEvent.click(detail);
      expect(onSelectSource).not.toHaveBeenCalled();

      fireEvent.click(badge);
      expect(screen.queryByTestId('mqtt-proxy-warning-detail-src-1')).not.toBeInTheDocument();
    });
  });

  // ── #5254: opt-in channel replies & tapbacks ──────────────────────────────
  describe('channel replies in the unread badge (#5254)', () => {
    const toggle = () => screen.queryByText('settings.unread_include_replies');

    it('adds replies to the badge and the mark-all total', () => {
      const { container } = renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 2, channelReplies: 3 } },
        onMarkAllDmsRead: vi.fn(),
      });
      expect(container.querySelector('.dashboard-unread-badge')).toHaveTextContent('5');
      expect(screen.queryByText('source.mark_all_dms_read')).toBeInTheDocument();
    });

    it('shows a replies-only badge', () => {
      const { container } = renderSidebar({
        unreadBySource: { 'src-2': { directMessages: 0, channelReplies: 1 } },
      });
      expect(container.querySelector('.dashboard-unread-badge')).toHaveTextContent('1');
    });

    it('offers the toggle only while the indicator is on', () => {
      const onToggle = vi.fn();
      const { unmount } = renderSidebar({
        unreadIndicatorEnabled: true,
        onToggleUnreadIndicator: vi.fn(),
        unreadIncludeReplies: false,
        onToggleUnreadIncludeReplies: onToggle,
      });
      expect(toggle()).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(toggle()!);
      expect(onToggle).toHaveBeenCalledWith(true);
      unmount();

      renderSidebar({
        unreadIndicatorEnabled: false,
        onToggleUnreadIndicator: vi.fn(),
        onToggleUnreadIncludeReplies: onToggle,
      });
      expect(toggle()).not.toBeInTheDocument();
    });
  });
});
