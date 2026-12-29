/** @vitest-environment jsdom */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWorkspace } from '../../../test/renderWorkspace';
import { athensFixture, SOURCE_IDS } from '../../../__fixtures__/athens';
import { SettingsProvider } from '../../../../contexts/SettingsContext';
import { appBasename } from '../../../../init';
import { RuntimeContext } from '../../runtime';
import ObserverCategory from '../ObserverCategory';

vi.mock('../../../../components/ToastContainer', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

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
const fixtures = {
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
      <RuntimeContext.Provider value={runtime}>
        <ObserverCategory sourceId={SOURCE_IDS.heltec} target="meshmonitor" readOnly={false} />
      </RuntimeContext.Provider>
    </SettingsProvider>,
    {
      route: `/source/${SOURCE_IDS.heltec}/settings/observer`,
      fixtures,
    },
  );
}

const URL_LABEL = 'Broker URL';
const TTL_LABEL = 'Token lifetime (seconds, optional)';
const tokenGroup = () => screen.findByRole('group', { name: 'Broker 1' });
const passwordGroup = () => screen.findByRole('group', { name: 'Broker 2' });

describe('Workspace Observer broker editor: token lifetime', () => {
  it('password row has no token lifetime field; token row shows it with the stored value', async () => {
    renderObserver();
    const tok = await tokenGroup();
    const pw = await passwordGroup();
    expect(within(tok).getByLabelText(URL_LABEL)).toHaveValue(TOKEN_URL);
    expect(within(pw).getByLabelText(URL_LABEL)).toHaveValue(PASSWORD_URL);
    expect(within(tok).getByLabelText(TTL_LABEL)).toHaveValue('3600');
    expect(within(pw).queryByLabelText(TTL_LABEL)).toBeNull();
  });

  it('token lifetime edit round-trips on save', async () => {
    puts.length = 0;
    renderObserver();
    const tok = await tokenGroup();
    const field = within(tok).getByLabelText(TTL_LABEL);
    fireEvent.change(field, { target: { value: '1800' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const brokers = (puts[0] as { body: { config: { observer: { brokers: Array<Record<string, unknown>> } } } }).body.config.observer.brokers;
    const tokenEntry = brokers.find((b) => b.url === TOKEN_URL)!;
    const passwordEntry = brokers.find((b) => b.url === PASSWORD_URL)!;
    expect(tokenEntry.tokenTtlSeconds).toBe(1800);
    expect('tokenTtlSeconds' in passwordEntry).toBe(false);
  });
});
