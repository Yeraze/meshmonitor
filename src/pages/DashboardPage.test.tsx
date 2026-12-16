/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DashboardPage from './DashboardPage';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// Module-scoped navigate spy so tests can verify default-landing-page redirects.
const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

// Spy on the props DashboardMap actually receives (#4412 Phase 3 WP5) — this
// is what proves DashboardPage resolves maxNodeAgeHours via the cross-source
// hook rather than a hardcoded default. DashboardPage sits outside any
// SourceProvider, so a naive per-source scoping of useSettings() would
// silently fall back to 24 with no error and no other failing test — see
// D3 in PER_SOURCE_NODE_DISPLAY_PHASE3_SPEC.md.
const dashboardMapMocks = vi.hoisted(() => ({
  spy: vi.fn(),
}));
const sidebarMocks = vi.hoisted(() => ({
  props: null as null | { nodeCounts: Map<string, number> },
}));

vi.mock('../hooks/useNodeDisplaySettings', () => ({
  useMaxNodeAgeHoursAcross: vi.fn(() => 24),
  useMaxInfraNodeAgeHoursAcross: vi.fn(() => 720),
}));

vi.mock('../hooks/useDashboardData', () => ({
  useDashboardSources: vi.fn(() => ({
    data: [{ id: 'src-1', name: 'Test Source', type: 'meshtastic_tcp', enabled: true }],
    isSuccess: true,
    isLoading: false,
  })),
  useSourceStatuses: vi.fn(
    () => new Map([['src-1', { sourceId: 'src-1', connected: true }]]),
  ),
  useDashboardSourceData: vi.fn(() => ({
    nodes: [],
    traceroutes: [],
    neighborInfo: [],
    channels: [],
    status: { sourceId: 'src-1', connected: true },
    isLoading: false,
    isError: false,
  })),
  useDashboardUnifiedData: vi.fn(() => ({
    nodes: [],
    traceroutes: [],
    neighborInfo: [],
    channels: [],
    status: null,
    isLoading: false,
    isError: false,
  })),
  useUnifiedStatus: vi.fn(() => ({ nodeCount: 0, connected: false })),
  UNIFIED_SOURCE_ID: '__unified__',
}));

vi.mock('../hooks/useMapAnalysisData', () => ({
  useMeshCoreNeighbors: vi.fn(() => ({ data: { items: [] }, isLoading: false, isError: false })),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    authStatus: { authenticated: false, user: null },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
    hasPermission: vi.fn(() => false),
  })),
}));

vi.mock('../contexts/CsrfContext', () => ({
  useCsrf: vi.fn(() => ({
    csrfToken: 'test-token',
    isLoading: false,
    refreshToken: vi.fn(),
    getToken: vi.fn(() => 'test-token'),
  })),
}));

vi.mock('../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  SettingsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useSettings: vi.fn(() => ({
    mapTileset: 'openstreetmap',
    customTilesets: [],
    defaultMapCenterLat: 30.0,
    defaultMapCenterLon: -90.0,
    defaultLandingPage: 'unified',
  })),
}));

vi.mock('../components/Dashboard/DashboardSidebar', () => ({
  default: (props: { onAddSource: () => void; isAdmin: boolean; nodeCounts: Map<string, number> }) => {
    sidebarMocks.props = props;
    const { onAddSource, isAdmin } = props;
    return (
      <div data-testid="dashboard-sidebar">
        {isAdmin && (
          <button type="button" onClick={onAddSource}>
            source.add_short
          </button>
        )}
      </div>
    );
  },
}));

vi.mock('../components/Dashboard/DashboardMap', () => ({
  default: (props: Record<string, unknown>) => {
    dashboardMapMocks.spy(props);
    return <div data-testid="dashboard-map" />;
  },
}));

vi.mock('../components/LoginModal', () => ({
  default: ({ isOpen }: { isOpen: boolean; onClose: () => void }) =>
    isOpen ? <div data-testid="login-modal" /> : null,
}));

vi.mock('../init', () => ({
  appBasename: '',
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderPage(queryClient?: QueryClient) {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Minimal admin auth mock so the "+ Add Source" button renders. */
async function mockAdminAuth() {
  const { useAuth } = await import('../contexts/AuthContext');
  vi.mocked(useAuth).mockReturnValue({
    authStatus: {
      authenticated: true,
      user: {
        id: 1,
        username: 'admin',
        email: null,
        displayName: null,
        authProvider: 'local',
        isAdmin: true,
        isActive: true,
        passwordLocked: false,
        mfaEnabled: false,
        createdAt: 0,
        lastLoginAt: null,
      },
      permissions: {} as any,
      channelDbPermissions: {},
      oidcEnabled: false,
      localAuthDisabled: false,
      anonymousDisabled: false,
    },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
    hasPermission: vi.fn(() => true),
    verifyMfa: vi.fn(),
    loginWithOIDC: vi.fn(),
    refreshAuth: vi.fn(),
    hasChannelDbPermission: vi.fn(() => true),
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('gives a lookup-only bridge its polled node count on the sidebar card (#6842)', async () => {
    const data = await import('../hooks/useDashboardData');
    const sources = [
      { id: 'src-1', name: 'Test Source', type: 'meshtastic_tcp', enabled: true },
      { id: 'lk-1', name: 'Canada shadow', type: 'mqtt_bridge', enabled: true, lookupOnly: true },
    ];
    vi.mocked(data.useDashboardSources).mockReturnValue({ data: sources, isSuccess: true, isLoading: false } as never);
    vi.mocked(data.useSourceStatuses).mockReturnValue(
      new Map([
        ['src-1', { sourceId: 'src-1', connected: true, nodeCount: 7 }],
        ['lk-1', { sourceId: 'lk-1', connected: true, nodeCount: 42, activeNodeCount: 30 }],
      ]) as never,
    );
    try {
      renderPage();
      await screen.findByTestId('dashboard-sidebar');
      expect(sidebarMocks.props?.nodeCounts.get('lk-1')).toBe(42);
    } finally {
      // Back to the vi.fn() defaults above for the other tests.
      vi.mocked(data.useDashboardSources).mockReset();
      vi.mocked(data.useSourceStatuses).mockReset();
    }
  });

  it('renders top bar with "MeshMonitor" text', () => {
    renderPage();
    expect(screen.getByText('MeshMonitor')).toBeInTheDocument();
  });

  it('renders the sidebar', () => {
    renderPage();
    expect(screen.getByTestId('dashboard-sidebar')).toBeInTheDocument();
  });

  it('renders the map', () => {
    renderPage();
    expect(screen.getByTestId('dashboard-map')).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // #4412 Phase 3 (D3) — DashboardPage renders outside any SourceProvider,
  // so it cannot read a single source's maxNodeAgeHours from useSettings().
  // It must resolve the value via useMaxNodeAgeHoursAcross(sourceIds) (the
  // most-permissive rule) instead. Named, non-droppable acceptance criterion
  // per PER_SOURCE_NODE_DISPLAY_PHASE3_SPEC.md §4.10/§9.5 — a regression here
  // would silently take a configured 72/168 down to the hardcoded 24 with no
  // error and no other failing test.
  // -------------------------------------------------------------------------
  it('passes the cross-source maxNodeAgeHours (D3) to DashboardMap, not the hardcoded default', async () => {
    const { useMaxNodeAgeHoursAcross } = await import('../hooks/useNodeDisplaySettings');
    vi.mocked(useMaxNodeAgeHoursAcross).mockReturnValue(168);

    renderPage();

    expect(useMaxNodeAgeHoursAcross).toHaveBeenCalledWith(['src-1']);
    expect(dashboardMapMocks.spy).toHaveBeenCalledWith(
      expect.objectContaining({ maxNodeAgeHours: 168 }),
    );

    // mockClear (via beforeEach's clearAllMocks) does not undo mockReturnValue
    // — restore the default explicitly so this override can't leak into
    // later tests in this file.
    vi.mocked(useMaxNodeAgeHoursAcross).mockReturnValue(24);
  });

  it('shows "Sign In" button when not authenticated', () => {
    renderPage();
    expect(screen.getByRole('button', { name: /source\.topbar\.sign_in/i })).toBeInTheDocument();
  });

  it('shows username when authenticated', async () => {
    const { useAuth } = await import('../contexts/AuthContext');
    vi.mocked(useAuth).mockReturnValue({
      authStatus: {
        authenticated: true,
        user: {
          id: 1,
          username: 'testuser',
          email: null,
          displayName: null,
          authProvider: 'local',
          isAdmin: false,
          isActive: true,
          passwordLocked: false,
          mfaEnabled: false,
          createdAt: 0,
          lastLoginAt: null,
        },
        permissions: {} as any,
        channelDbPermissions: {},
        oidcEnabled: false,
        localAuthDisabled: false,
        anonymousDisabled: false,
      },
      loading: false,
      login: vi.fn(),
      logout: vi.fn(),
      hasPermission: vi.fn(() => false),
      verifyMfa: vi.fn(),
      loginWithOIDC: vi.fn(),
      refreshAuth: vi.fn(),
      hasChannelDbPermission: vi.fn(() => false),
    });

    renderPage();
    expect(screen.getByText(/testuser/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Source mutation → cache invalidation (user-reported bug: adding a source
  // doesn't update the sidebar until the 15-second poll fires).
  // -------------------------------------------------------------------------
  describe('source mutations invalidate the source list cache', () => {
    const makeClientWithSpy = () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const spy = vi.spyOn(client, 'invalidateQueries');
      return { client, spy };
    };

    const mockFetchOk = () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'src-new', name: 'New' }),
      }) as any;
    };

    it('invalidates [dashboard, sources] after successful Add Source save', async () => {
      await mockAdminAuth();
      mockFetchOk();
      const { client, spy } = makeClientWithSpy();

      renderPage(client);

      // Open the add-source modal
      fireEvent.click(screen.getByRole('button', { name: /source\.add_short/i }));

      // Fill the minimum required fields via placeholders (translation keys in tests)
      const nameInput = screen.getByPlaceholderText('source.form.name_placeholder') as HTMLInputElement;
      const hostInput = screen.getByPlaceholderText('source.form.host_placeholder') as HTMLInputElement;
      fireEvent.change(nameInput, { target: { value: 'Test Source' } });
      fireEvent.change(hostInput, { target: { value: '10.0.0.1' } });

      // Save
      fireEvent.click(screen.getByRole('button', { name: /^common\.save$/i }));

      await waitFor(() => {
        expect(spy).toHaveBeenCalledWith({ queryKey: ['dashboard', 'sources'] });
      });
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/sources'),
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('does not invalidate [dashboard, sources] if the save fetch fails', async () => {
      await mockAdminAuth();
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({ error: 'boom' }),
      }) as any;
      const { client, spy } = makeClientWithSpy();

      renderPage(client);
      fireEvent.click(screen.getByRole('button', { name: /source\.add_short/i }));
      fireEvent.change(screen.getByPlaceholderText('source.form.name_placeholder'), { target: { value: 'X' } });
      fireEvent.change(screen.getByPlaceholderText('source.form.host_placeholder'), { target: { value: '1.2.3.4' } });
      fireEvent.click(screen.getByRole('button', { name: /^common\.save$/i }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalled();
      });
      // Failed save must NOT invalidate the cache (avoid flapping UI on errors)
      expect(spy).not.toHaveBeenCalledWith({ queryKey: ['dashboard', 'sources'] });
    });
  });

  // -------------------------------------------------------------------------
  // Default landing page redirect (issue #2917). Admin sets a source as the
  // default landing page; visiting `/` redirects to /source/:sourceId/.
  // The Sources button passes location.state.showList=true to bypass.
  // -------------------------------------------------------------------------
  describe('default landing page redirect', () => {
    async function setLanding(value: string) {
      const { useSettings } = await import('../contexts/SettingsContext');
      vi.mocked(useSettings).mockReturnValue({
        mapTileset: 'openstreetmap',
        customTilesets: [],
        defaultMapCenterLat: 30.0,
        defaultMapCenterLon: -90.0,
        defaultLandingPage: value,
      } as any);
    }

    function renderAt(initialEntries: any[]) {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={initialEntries}>
            <DashboardPage />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    }

    beforeEach(() => {
      mockNavigate.mockClear();
    });

    it('redirects to /source/:sourceId/ when default landing page is a source', async () => {
      await setLanding('src-1');
      renderAt(['/']);
      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith('/source/src-1/', { replace: true });
      });
    });

    it('does NOT redirect when location.state.showList is true (Sources button)', async () => {
      await setLanding('src-1');
      renderAt([{ pathname: '/', state: { showList: true } }]);
      await new Promise((r) => setTimeout(r, 50));
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('does NOT redirect when default landing page is "unified"', async () => {
      await setLanding('unified');
      renderAt(['/']);
      await new Promise((r) => setTimeout(r, 50));
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('does NOT redirect when the configured source is missing', async () => {
      await setLanding('does-not-exist');
      renderAt(['/']);
      await new Promise((r) => setTimeout(r, 50));
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });
});
