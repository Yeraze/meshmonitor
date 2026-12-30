/**
 * @vitest-environment jsdom
 *
 * Regional analyzers and saved brokers in the Analyzer Observer's broker list
 * (MeshCore Configuration page). Same harness as
 * MeshCoreObserverSection.brokerEditor.test.tsx, plus a stubbed saved list. Renders the real section inside a real
 * SaveBarProvider + SaveBar; the source list, the API and the key/credential/
 * status hooks are stubbed.
 *
 * The global react-i18next mock returns the raw key, so assertions match keys.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SaveBarProvider } from '../../contexts/SaveBarContext';
import { SaveBar } from '../SaveBar';

let grants: Record<string, boolean> = {};
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: (r: string, a: string) => grants[`${r}:${a}`] ?? false,
  }),
}));

let sources: Array<{ id: string; name: string; type: string; enabled: boolean; config: Record<string, unknown> }> = [];
vi.mock('../../hooks/useDashboardData', () => ({
  useSourceStatuses: () => new Map(),
  useDashboardSources: () => ({ data: sources }),
}));

vi.mock('./hooks/useObserverKey', () => ({
  useObserverKey: () => ({
    status: null,
    loading: false,
    loadError: null,
    busy: null,
    actionError: null,
    refresh: vi.fn(),
    importFromDevice: vi.fn(),
    setManualKey: vi.fn(),
    clearKey: vi.fn(),
    clearActionError: vi.fn(),
  }),
}));
const credentialCalls = { save: vi.fn(), clear: vi.fn() };
vi.mock('./hooks/useObserverCredentials', () => ({
  useObserverCredentials: () => ({
    status: null,
    loading: false,
    loadError: null,
    busy: null,
    actionError: null,
    refresh: vi.fn(),
    saveCredentials: credentialCalls.save,
    clearCredentials: credentialCalls.clear,
    clearLegacyCredential: vi.fn(),
    clearActionError: vi.fn(),
  }),
}));
vi.mock('./hooks/useObserverStatus', () => ({
  useObserverStatus: () => ({ status: null, loading: false, error: null, refetch: vi.fn() }),
}));

const { putMock, invalidateMock } = vi.hoisted(() => ({ putMock: vi.fn(), invalidateMock: vi.fn() }));
vi.mock('../../services/api', async () => {
  const actual = await vi.importActual<typeof import('../../services/api')>('../../services/api');
  return { ...actual, default: { put: putMock } };
});
vi.mock('../../config/queryClient', () => ({ queryClient: { invalidateQueries: invalidateMock } }));


const savedState = vi.hoisted(() => ({
  list: { canManage: true, presets: [] as Array<Record<string, unknown>> },
  create: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../../hooks/useSavedObserverBrokers', () => ({
  useSavedObserverBrokers: () => savedState.list,
  getSavedObserverBrokers: () => savedState.list,
  useCreateSavedObserverBroker: () => ({ mutateAsync: savedState.create, isPending: false }),
  useDeleteSavedObserverBroker: () => ({ mutateAsync: savedState.remove, isPending: false }),
}));

import { MeshCoreObserverSection } from './MeshCoreObserverSection';

const SOURCE_ID = 'mc1';
const storedObserver = {
  enabled: true,
  authMode: 'token',
  iataCode: 'MIA',
  brokers: [{ url: 'wss://mqtt.meshmapper.net:443', authMode: 'token', tokenAudience: 'mqtt.meshmapper.net', label: 'MeshMapper' }],
  brokerCount: 1,
};
const baseConfig = {
  transport: 'usb',
  serialPort: '/dev/ttyACM0',
  deviceType: 'companion',
  virtualNode: { enabled: true, port: 5000 },
};

const SAVED = {
  id: 4,
  name: 'Healthcheck',
  url: 'mqtts://broker.example.org:8883',
  authMode: 'password',
  tokenAudience: null,
  verifyTls: true,
};

function renderSection() {
  return render(
    <SaveBarProvider>
      <MeshCoreObserverSection sourceId={SOURCE_ID} connected={true} />
      <SaveBar />
    </SaveBarProvider>,
  );
}

const rows = () => screen.queryAllByTestId(/observer-broker-row-/);
const more = () => screen.getByTestId('observer-more-brokers') as HTMLSelectElement;

beforeEach(() => {
  vi.clearAllMocks();
  grants = { 'configuration:read': true, 'configuration:write': true, 'sources:write': true };
  sources = [{ id: SOURCE_ID, name: 'MC', type: 'meshcore', enabled: true, config: { ...baseConfig, observer: storedObserver } }];
  putMock.mockResolvedValue({ success: true });
  savedState.list = { canManage: true, presets: [SAVED] };
  savedState.create.mockResolvedValue({ id: 9 });
  savedState.remove.mockResolvedValue(undefined);
});

describe('More brokers: regional analyzers and saved brokers', () => {
  it('offers every regional analyzer and each saved broker', () => {
    renderSection();
    const values = Array.from(more().options).map((o) => o.value);
    expect(values).toContain('flmesh_us');
    expect(values).toContain('meshomatic');
    expect(values).toContain('saved:4');
    expect(values.filter((v) => v && !v.startsWith('saved:'))).toHaveLength(25);
  });

  it('adds a regional analyzer as a signed-token row', () => {
    renderSection();
    fireEvent.change(more(), { target: { value: 'meshomatic' } });
    expect(rows()).toHaveLength(2);
    expect(screen.getByDisplayValue('wss://us-east.meshomatic.net:443/mqtt')).toBeTruthy();
    expect(screen.getByDisplayValue('us-east.meshomatic.net')).toBeTruthy();
  });

  it('adds a saved broker with its own values', () => {
    renderSection();
    fireEvent.change(more(), { target: { value: 'saved:4' } });
    expect(rows()).toHaveLength(2);
    expect(screen.getByDisplayValue('mqtts://broker.example.org:8883')).toBeTruthy();
    expect(screen.getByDisplayValue('Healthcheck')).toBeTruthy();
  });

  it('saves a broker card for an admin, without owner claims or a login', async () => {
    renderSection();
    fireEvent.click(screen.getByTestId('observer-broker-save-1'));
    await waitFor(() => expect(savedState.create).toHaveBeenCalledTimes(1));
    expect(savedState.create).toHaveBeenCalledWith({
      name: 'MeshMapper',
      url: 'wss://mqtt.meshmapper.net:443',
      authMode: 'token',
      tokenAudience: 'mqtt.meshmapper.net',
      verifyTls: true,
    });
  });

  it('shows Saved, disabled, for a card whose broker is already saved', () => {
    savedState.list = {
      canManage: true,
      presets: [{ ...SAVED, id: 5, name: 'MM', url: 'wss://MQTT.meshmapper.net:443', authMode: 'token', tokenAudience: 'mqtt.meshmapper.net' }],
    };
    renderSection();
    const button = screen.getByTestId('observer-broker-save-1') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('meshcore.observer.saved_already');
  });

  it('deletes a saved broker after asking', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'meshcore.observer.saved_delete' }));
    expect(savedState.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    await waitFor(() => expect(savedState.remove).toHaveBeenCalledWith(4));
  });

  it('hides Save broker and the saved list from a non-admin, but still offers saved brokers', () => {
    savedState.list = { canManage: false, presets: [SAVED] };
    renderSection();
    expect(screen.queryByTestId('observer-broker-save-1')).toBeNull();
    expect(screen.queryByTestId('observer-saved-brokers')).toBeNull();
    expect(Array.from(more().options).map((o) => o.value)).toContain('saved:4');
  });
});
