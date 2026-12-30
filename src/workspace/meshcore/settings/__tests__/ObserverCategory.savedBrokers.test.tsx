/** @vitest-environment jsdom */
/** Workspace Observer editor: regional analyzers and saved brokers in "Add a broker". */
import { beforeEach, describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWorkspace } from '../../../test/renderWorkspace';
import { athensFixture, SOURCE_IDS } from '../../../__fixtures__/athens';
import { SettingsProvider } from '../../../../contexts/SettingsContext';
import { ToastProvider } from '../../../../components/ToastContainer';
import { appBasename } from '../../../../init';
import { RuntimeContext } from '../../runtime';
import ObserverCategory from '../ObserverCategory';
import { resetSavedObserverBrokersForTests } from '../../../../hooks/useSavedObserverBrokers';

const TOKEN_URL = 'wss://tok.example:443';
const PASSWORD_URL = 'wss://pw.example:443';
const observer = {
  enabled: true,
  authMode: 'token',
  iataCode: 'ATH',
  brokers: [
    { url: TOKEN_URL, authMode: 'token', tokenAudience: 'aud-t', tokenTtlSeconds: 3600 },
    { url: PASSWORD_URL, authMode: 'password' },
  ],
  brokerCount: 2,
};

const puts: unknown[] = [];
const posts: unknown[] = [];
const SAVED = { id: 4, name: 'Healthcheck', url: 'mqtts://broker.example.org:8883', authMode: 'password', tokenAudience: null, verifyTls: true };
const fixtures = {
  'GET /api/meshcore-observer-broker-presets': () => ({ success: true, data: { canManage: true, presets: [SAVED] } }),
  'POST /api/meshcore-observer-broker-presets': (_u: URL, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body)));
    return { success: true, data: { id: 9 } };
  },
  'GET /api/sources': () => athensFixture.sources.map((s) => (s.id === SOURCE_IDS.heltec ? { ...s, config: { ...s.config, observer } } : s)),
  'PUT /api/sources/:id': (u: URL, init?: RequestInit) => {
    puts.push({ path: u.pathname, body: JSON.parse(String(init?.body)) as { config: { observer: { brokers: Array<Record<string, unknown>> } } } });
    return { success: true };
  },
  'GET /api/sources/:id/observer/status': () => ({
    success: true,
    data: {
      running: false, configured: true, authMode: 'token', keyStored: false, connected: false, publishes: 0, dropped: 0,
      lastPublishAt: null, lastError: null, tokenExpiresAt: null, brokers: [],
    },
  }),
  'GET /api/sources/:id/observer/key': () => ({
    success: true,
    data: { stored: false, publicKey: null, origin: null, updatedAt: null, keyRotated: false, canStore: true, reason: null },
  }),
  'GET /api/sources/:id/observer/credentials': () => ({
    success: true,
    data: { stored: false, username: null, updatedAt: null, keyRotated: false, canStore: true, reason: null, brokers: [] },
  }),
};

const runtime = {
  sourceId: SOURCE_IDS.heltec,
  deviceName: 'Heltec MeshCore',
  receiveOnly: false,
  meshCore: {
    status: null,
    nodes: [],
    contacts: [],
    messages: [],
    reactionResolutions: {},
    loading: false,
    hasLoadedOnce: false,
    error: null,
    actions: {},
  },
} as unknown as React.ComponentProps<typeof RuntimeContext.Provider>['value'];

function renderObserver() {
  return renderWorkspace(
    <SettingsProvider baseUrl={appBasename}>
      <ToastProvider>
        <RuntimeContext.Provider value={runtime}>
          <ObserverCategory sourceId={SOURCE_IDS.heltec} target="meshmonitor" readOnly={false} />
        </RuntimeContext.Provider>
      </ToastProvider>
    </SettingsProvider>,
    {
      route: `/source/${SOURCE_IDS.heltec}/settings/observer`,
      fixtures,
    },
  );
}


beforeEach(() => {
  resetSavedObserverBrokersForTests();
  puts.length = 0;
  posts.length = 0;
});

describe('Workspace Observer broker editor: regional and saved brokers', () => {
  it('offers the featured presets, saved brokers and regional analyzers', async () => {
    renderObserver();
    await screen.findByRole('group', { name: 'Broker 1' });
    await waitFor(() => expect(screen.getAllByRole('option', { name: 'Healthcheck' }).length).toBeGreaterThan(0));
    const names = screen.getAllByRole('option').map((o) => o.textContent);
    expect(names).toContain('MeshMapper');
    expect(names).toContain('FL Mesh');
    expect(names).toContain('Meshomatic US East');
  });

  it('adds a saved broker, then saves it into the source', async () => {
    renderObserver();
    await screen.findByRole('group', { name: 'Broker 1' });
    const option = await screen.findByRole('option', { name: 'Healthcheck' });
    const select = option.closest('select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'saved:4' } });
    expect(await screen.findByRole('group', { name: 'Healthcheck' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const brokers = (puts[0] as { body: { config: { observer: { brokers: Array<Record<string, unknown>> } } } }).body.config.observer.brokers;
    expect(brokers.map((b) => b.url)).toContain('mqtts://broker.example.org:8883');
  });

  it('Save broker on a card posts its reusable fields', async () => {
    renderObserver();
    await screen.findByRole('group', { name: 'Broker 1' });
    const tok = await screen.findByRole('group', { name: 'Broker 1' });
    const save = await within(tok).findByRole('button', { name: 'Save broker' });
    fireEvent.click(save);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({ name: 'tok.example', url: TOKEN_URL, authMode: 'token', tokenAudience: 'aud-t', verifyTls: true });
  });
});
