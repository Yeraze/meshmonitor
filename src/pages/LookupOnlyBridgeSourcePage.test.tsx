/**
 * @vitest-environment jsdom
 *
 * #6843: a lookup-only MQTT bridge's Classic page shows its status and its
 * bridge settings only, and any other tab URL redirects to those settings.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../contexts/SettingsContext', () => ({
  SettingsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ authStatus: { authenticated: true }, hasPermission: () => true }),
}));
vi.mock('../components/UserMenu', () => ({ default: () => <div data-testid="user-menu" /> }));
vi.mock('../components/LoginModal', () => ({ default: () => null }));
// The Workspace opt-in banner needs a QueryClient; it has its own tests.
vi.mock('../components/WorkspaceBanner/WorkspaceBanner', () => ({ default: () => null }));
vi.mock('../components/MQTT/MqttBridgeConfigurationView', () => ({
  MqttBridgeConfigurationView: ({ sourceId }: { sourceId: string }) => <div data-testid="bridge-settings">{sourceId}</div>,
}));
const { statuses } = vi.hoisted(() => ({ statuses: new Map<string, unknown>() }));
vi.mock('../hooks/useDashboardData', () => ({ useSourceStatuses: () => statuses }));

import LookupOnlyBridgeSourcePage from './LookupOnlyBridgeSourcePage';
import { SourceProvider } from '../contexts/SourceContext';

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.hash}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="source/:sourceId/*"
          element={
            <SourceProvider sourceId="lookup-1" sourceName="CA feed" sourceType="mqtt_bridge">
              <LookupOnlyBridgeSourcePage />
              <Where />
            </SourceProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('LookupOnlyBridgeSourcePage (#6843)', () => {
  beforeEach(() => {
    statuses.clear();
    statuses.set('lookup-1', { sourceId: 'lookup-1', connected: true, nodeCount: 120, activeNodeCount: 80 });
  });

  it('shows the bridge settings and status, and none of the device shell', async () => {
    renderAt('/source/lookup-1/settings');
    expect(screen.getByTestId('bridge-settings')).toHaveTextContent('lookup-1');
    const status = screen.getByTestId('lookup-only-status');
    expect(status).toHaveTextContent('Connected');
    expect(status).toHaveTextContent('Reference nodes: 120');
    expect(status).toHaveTextContent('Updated in the last 24 h: 80');
    expect(screen.queryByText(/Transmit Disabled/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Device Configuration/i)).not.toBeInTheDocument();
  });

  it('counts connected brokers when the bridge has more than one (#6800 Phase 2B)', () => {
    statuses.set('lookup-1', {
      sourceId: 'lookup-1', connected: true, upstreamConnected: true, nodeCount: 1,
      additionalUpstreams: [{ index: 0, connected: true }, { index: 1, connected: false }],
    });
    renderAt('/source/lookup-1/settings');
    expect(screen.getByTestId('lookup-only-brokers')).toHaveTextContent('Brokers connected: 2 of 3');
  });

  it('shows no broker count for a single-broker bridge', () => {
    renderAt('/source/lookup-1/settings');
    expect(screen.queryByTestId('lookup-only-brokers')).toBeNull();
  });

  it.each(['', 'map', 'messages', 'nodes', 'configuration'])('redirects /%s to the bridge settings', async (tab) => {
    renderAt(`/source/lookup-1/${tab}`);
    expect(await screen.findByTestId('bridge-settings')).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/source/lookup-1/settings#settings-mqtt-bridge');
  });
});
