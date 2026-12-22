/**
 * @vitest-environment jsdom
 *
 * The Classic "Try the Workspace layout" banner is offered on every Classic
 * page (#6365), including the global pages that have no source: unified
 * packets, analysis, reports, automations, settings, users, and the
 * lookup-only bridge's page. The banner itself (flag, admin offer, dismissal)
 * is covered by r3-classic-banner.test.tsx; here it is a marker, and each
 * page's heavy children are stubbed so only the page shell renders.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../WorkspaceBanner', () => ({
  default: ({ inline }: { inline?: boolean }) => (
    <div data-testid="workspace-banner" data-inline={inline ? 'true' : 'false'} />
  ),
}));

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../../test/mockI18n');
  return createReactI18nextMock();
});

const { auth } = vi.hoisted(() => ({ auth: { canView: true } }));
vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    authStatus: { authenticated: true, user: { id: 1, username: 'u' } },
    isAuthenticated: true,
    hasPermission: () => auth.canView,
  }),
}));
vi.mock('../../../contexts/SettingsContext', () => ({
  SettingsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useSettings: () => ({}),
}));
vi.mock('../../../services/api', () => ({
  default: {
    get: vi.fn().mockResolvedValue([]),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    setBaseUrl: vi.fn(),
  },
}));
vi.mock('../../SaveBar', () => ({ SaveBar: () => null, default: () => null }));

// Unified packets
vi.mock('../../../hooks/useUnifiedPackets', () => ({
  useUnifiedPackets: () => ({
    packets: [], sources: [], loading: false, loadingMore: false, hasMore: false,
    rateLimitError: false, loadMore: vi.fn(), refresh: vi.fn(),
  }),
}));
vi.mock('../../PacketStatsChart', () => ({ DISTRIBUTION_COLORS: ['#c0'], default: () => null }));
vi.mock('../../../services/packetApi', () => ({
  getPacketStats: vi.fn().mockResolvedValue({ enabled: true }),
  getUnifiedPacketDistribution: vi.fn().mockResolvedValue({ bySource: [], byDevice: [], byType: [], total: 0, enabled: true }),
}));
vi.mock('../../CrossSource/CrossSourcePacketTag', () => ({ default: () => null }));

// Analysis
vi.mock('../../MapAnalysis/MapAnalysisToolbar', () => ({ default: () => null }));
vi.mock('../../MapAnalysis/MapAnalysisCanvas', () => ({ default: () => null }));
vi.mock('../../MapAnalysis/AnalysisInspectorPanel', () => ({ default: () => null }));
vi.mock('../../MapAnalysis/MapAnalysisContext', () => ({
  MapAnalysisProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Reports
vi.mock('../../Analysis/AnalysisTab', () => ({ default: () => null }));

// Settings
vi.mock('../../SettingsTab', () => ({ default: () => null }));
vi.mock('../../search/ConfigSearchHost', () => ({ default: () => null }));

// Users
vi.mock('../../UsersTab', () => ({ default: () => null }));

// Lookup-only bridge
vi.mock('../../UserMenu', () => ({ default: () => null }));
vi.mock('../../LoginModal', () => ({ default: () => null }));
vi.mock('../../MQTT/MqttBridgeConfigurationView', () => ({ MqttBridgeConfigurationView: () => null }));
vi.mock('../../../hooks/useDashboardData', () => ({ useSourceStatuses: () => new Map() }));

import UnifiedPacketMonitorPage from '../../../pages/UnifiedPacketMonitorPage';
import MapAnalysisPage from '../../../pages/MapAnalysisPage';
import ReportsPage from '../../../pages/ReportsPage';
import AutomationsPage from '../../automations/AutomationsPage';
import GlobalSettingsPage from '../../../pages/GlobalSettingsPage';
import UsersPage from '../../../pages/UsersPage';
import LookupOnlyBridgeSourcePage from '../../../pages/LookupOnlyBridgeSourcePage';
import { SourceProvider } from '../../../contexts/SourceContext';

const PAGES: Array<[string, () => React.ReactElement]> = [
  ['unified/packets', () => <UnifiedPacketMonitorPage />],
  ['analysis', () => <MapAnalysisPage />],
  ['reports', () => <ReportsPage />],
  ['automations', () => <AutomationsPage />],
  ['settings', () => <GlobalSettingsPage />],
  ['users', () => <UsersPage />],
];

describe('Workspace banner on Classic global pages (#6365)', () => {
  beforeEach(() => {
    auth.canView = true;
  });

  it.each(PAGES)('/%s renders the banner in the page flow', async (_route, page) => {
    render(<MemoryRouter>{page()}</MemoryRouter>);
    const banner = await screen.findByTestId('workspace-banner');
    expect(banner.getAttribute('data-inline')).toBe('true');
    expect(screen.getAllByTestId('workspace-banner')).toHaveLength(1);
  });

  it('/unified/packets renders the banner without packet monitor permission too', async () => {
    auth.canView = false;
    render(<MemoryRouter><UnifiedPacketMonitorPage /></MemoryRouter>);
    expect(await screen.findByTestId('workspace-banner')).toBeTruthy();
  });

  it('the lookup-only bridge page renders the banner', async () => {
    render(
      <MemoryRouter initialEntries={['/source/lookup-1/settings']}>
        <Routes>
          <Route
            path="source/:sourceId/*"
            element={
              <SourceProvider sourceId="lookup-1" sourceName="CA feed" sourceType="mqtt_bridge">
                <LookupOnlyBridgeSourcePage />
              </SourceProvider>
            }
          />
        </Routes>
      </MemoryRouter>,
    );
    const banner = await screen.findByTestId('workspace-banner');
    expect(banner.getAttribute('data-inline')).toBe('true');
  });
});
