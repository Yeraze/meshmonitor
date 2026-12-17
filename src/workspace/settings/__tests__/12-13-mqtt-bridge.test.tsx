/**
 * @vitest-environment jsdom
 *
 * Boards 12-13-mqtt-bridge (desktop) and 12-24-mqtt-bridge (phone), Task 5.8:
 * an MQTT bridge source's In MeshMonitor › MQTT bridge on the row kit (state
 * and save shared with today's view through useMqttBridgeConfig). It keeps
 * its own Save in the page's dock, because saving reconnects the upstream
 * broker: an edit sends nothing until Save, and Save is one PUT of the source.
 * The geo status comes from the shell's live status read: no extra request.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expectBoard } from '../../test/boardChecks';
import { renderSettings } from './renderSettings';
import { BRIDGE, bridgeFixtures } from './meshmonitorFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));
// Leaflet's map needs a real layout engine.
vi.mock('../../../components/BBoxMapEditor', () => ({ default: () => <div data-testid="bbox-editor" /> }));

afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };
const route = `/source/${BRIDGE}/settings/mqtt-bridge`;
const calls = (what: string) =>
  vi.mocked(fetch).mock.calls.filter(([u, init]) => `${init?.method ?? 'GET'} ${new URL(String(u), 'http://x').pathname}` === what);
const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');
const dock = () => screen.findByRole('region', { name: 'Unsaved bridge settings' }, T);

async function editUrl() {
  const url = await screen.findByDisplayValue('mqtts://mqtt.athensmesh.gr:8883', {}, T);
  fireEvent.change(url, { target: { value: 'mqtts://mqtt.athensmesh.gr:8884' } });
  return url;
}

describe('12-13-mqtt-bridge', () => {
  it('12-13-mqtt-bridge shows the board', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const { container } = renderSettings(route, { fixtures: bridgeFixtures() });
    await screen.findByText(/Last sweep/, {}, T);
    await editUrl();
    expect(await dock()).toHaveTextContent('1 change · Save bridge settings');
    expectBoard('12-13-mqtt-bridge', container);
  });

  // Classic keeps the bridge setup open to sources:read alone (canOpenSourceSettings): the MQTT
  // device gate (U24) must not refuse it before the settings frame is drawn.
  it('a viewer with only sources:read opens the bridge setup, not the device no-permission note', async () => {
    renderSettings(route, { fixtures: bridgeFixtures(), permissions: { global: { sources: { read: true, write: false } }, bySource: {} } });
    expect(await screen.findByDisplayValue('mqtts://mqtt.athensmesh.gr:8883', {}, T)).toBeInTheDocument();
    expect(screen.queryByText('You do not have permission to view this device.')).toBeNull();
  }, 20_000);

  it('draws the groups as kit cards, with no Classic heading or select of its own', async () => {
    renderSettings(route, { fixtures: bridgeFixtures() });
    await screen.findByDisplayValue('mqtts://mqtt.athensmesh.gr:8883', {}, T);
    for (const name of ['Connection', 'Subscribe (incoming)', 'Publish (outgoing)', 'Forwarding', 'Topic rewrites']) {
      expect(screen.getByRole('group', { name })).toBeInTheDocument();
    }
    expect(screen.getAllByRole('heading', { name: 'MQTT Bridge Configuration' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /LongFast/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('switch', { name: 'Skip raise on packets from this bridge' })).toBeChecked();
  });

  it('keeps its own Save: an edit sends nothing until Save, then one PUT', async () => {
    renderSettings(route, { fixtures: bridgeFixtures() });
    const url = await editUrl();
    fireEvent.blur(url);
    fireEvent.click(screen.getByRole('switch', { name: 'Relay traffic from other bridges' }));
    await act(async () => {});
    expect(writes()).toEqual([]);
    expect(await dock()).toHaveTextContent('2 changes · Save bridge settings');
    fireEvent.click(within(await dock()).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes().map(([u, init]) => `${init?.method} ${new URL(String(u), 'http://x').pathname}`)).toEqual([`PUT /api/sources/${BRIDGE}`]));
    const body = JSON.parse(String(writes()[0][1]?.body)) as { config: { upstream: { url: string }; relayOtherBridges: boolean } };
    expect(body.config.upstream.url).toBe('mqtts://mqtt.athensmesh.gr:8884');
    expect(body.config.relayOtherBridges).toBe(true);
  });

  it('after a save, today\'s advisory overlap warnings show (#5794 Phase 3); one read, after the PUT', async () => {
    renderSettings(route, {
      fixtures: {
        ...bridgeFixtures(),
        'GET /api/mqtt/overlaps': () => ({
          success: true,
          data: { warnings: [{ kind: 'multiple_downlinks', severity: 'warning', sources: [{ id: BRIDGE, name: 'Athens bridge' }, { id: 'src-g2', name: 'Station G2' }] }] },
        }),
      },
    });
    const url = await editUrl();
    fireEvent.blur(url);
    expect(calls('GET /api/mqtt/overlaps')).toHaveLength(0);
    fireEvent.click(within(await dock()).getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('mqtt-overlap-banner', {}, T)).toHaveTextContent('Saved. Check these MQTT warnings:');
    expect(calls('GET /api/mqtt/overlaps')).toHaveLength(1);
    // #6753: someone with sources:write may dismiss a warning for everyone, as in Classic.
    expect(within(screen.getByTestId('mqtt-overlap-banner')).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });

  it('Discard puts the saved values back and sends nothing', async () => {
    renderSettings(route, { fixtures: bridgeFixtures() });
    await editUrl();
    fireEvent.click(within(await dock()).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByDisplayValue('mqtts://mqtt.athensmesh.gr:8883', {}, T)).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it('reads the bridge\'s status once with the shell (the same query), with no poll of its own', async () => {
    renderSettings(route, { fixtures: bridgeFixtures() });
    await screen.findByText(/Last sweep/, {}, T);
    await act(async () => {});
    expect(calls(`GET /api/sources/${BRIDGE}/status`)).toHaveLength(1);
    expect(calls(`GET /api/sources/${BRIDGE}`)).toHaveLength(1);
  });
});

describe('12-24-mqtt-bridge', () => {
  it('12-24-mqtt-bridge shows the board', async () => {
    const { container } = renderSettings(route, { phone: true, fixtures: bridgeFixtures() });
    await editUrl();
    await dock();
    expectBoard('12-24-mqtt-bridge', container);
  });

  it('each group is a summary row that opens it in a sheet', async () => {
    renderSettings(route, { phone: true, fixtures: bridgeFixtures() });
    await screen.findByDisplayValue('mqtts://mqtt.athensmesh.gr:8883', {}, T);
    const row = screen.getByRole('button', { name: /^Subscribe \(incoming\)/ });
    expect(row).toHaveTextContent('msh/EU_868/GR/# · 1 blocked · Geographic box on');
    expect(screen.getByRole('button', { name: /^Publish \(outgoing\)/ })).toHaveTextContent('Uplink LongFast, Athens · block list');
    fireEvent.click(row);
    const sheet = await screen.findByRole('dialog', { name: 'Subscribe (incoming)' });
    expect(within(sheet).getByRole('switch', { name: 'Block specific topics' })).toBeChecked();
  });
});

describe('additional brokers on a lookup-only bridge (#6800 Phase 2B)', () => {
  const lookupConfig = {
    upstream: { url: 'mqtts://mqtt.athensmesh.gr:8883', username: 'athens' },
    subscriptions: ['msh/EU_868/GR/#'],
    lookupOnly: true,
    additionalUpstreams: [{ url: 'mqtts://extra.example:8883', username: 'extra', password: 'extra-secret' }],
  };

  it('is not offered on a normal bridge', async () => {
    renderSettings(route, { fixtures: bridgeFixtures() });
    await screen.findByDisplayValue('mqtts://mqtt.athensmesh.gr:8883', {}, T);
    expect(screen.queryByTestId('additional-brokers')).toBeNull();
  });

  it('lists the stored brokers with their live state, never the password, and stops at 3', async () => {
    renderSettings(route, {
      fixtures: bridgeFixtures({
        config: lookupConfig,
        status: { additionalUpstreams: [{ index: 0, connected: true, authStopped: false, evictionStopped: false }] },
      }),
    });
    expect(await screen.findByDisplayValue('mqtts://extra.example:8883', {}, T)).toBeInTheDocument();
    const editor = screen.getByTestId('additional-brokers');
    expect(within(editor).queryByDisplayValue('extra-secret')).toBeNull();
    expect(await within(editor).findByText('Connected', {}, T)).toBeInTheDocument();
    const add = within(editor).getByRole('button', { name: 'Add broker' });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(within(editor).getAllByLabelText(/^Broker \d URL$/)).toHaveLength(3);
    expect(add).toBeDisabled();
  });
});

