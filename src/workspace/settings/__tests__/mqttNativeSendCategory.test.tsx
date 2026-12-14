/**
 * @vitest-environment jsdom
 *
 * In MeshMonitor › Send over MQTT (no radio) (#4305): Classic's
 * MqttNativeSendSection on a broker or bridge source, for a viewer with
 * `sources` read; it saves through Classic's route and sends nothing itself.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { visibleCategories, type GateCtx } from '../categories';
import { goBack, goTo, mqtt, realUrl, renderSettings } from './renderSettings';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

afterEach(() => vi.restoreAllMocks());

const ROUTE = `/api/sources/${SOURCE_IDS.mqtt}/mqtt/native`;
const calls = (method: string, path: string) =>
  vi.mocked(fetch).mock.calls.filter(([u, i]) => new URL(String(u), 'http://x').pathname === path && (i?.method ?? 'GET') === method);

const ctx = (over: Partial<GateCtx> = {}): GateCtx => ({
  sourceId: SOURCE_IDS.mqtt,
  sourceType: 'mqtt_broker',
  isAdmin: false,
  isAuthenticated: true,
  firmwareOtaEnabled: false,
  hasPermission: () => true,
  ...over,
});
const offered = (over: Partial<GateCtx>) => visibleCategories(ctx(over)).some((c) => c.id === 'mqtt-native-send');

const page = `${mqtt}/settings/mqtt-native-send`;
const noHint = { ...athensFixture.mqttNative, rootTopicHint: null, effectiveRootTopic: null };
const onSwitch = () => screen.findByRole('switch', { name: 'Let this source send messages over MQTT' }, { timeout: 10_000 });

describe('Send over MQTT (no radio)', () => {
  it('the category is offered on broker and bridge sources with sources read, not on a radio or without the grant', () => {
    expect(offered({ sourceType: 'mqtt_broker' })).toBe(true);
    expect(offered({ sourceType: 'mqtt_bridge' })).toBe(true);
    expect(offered({ sourceType: 'meshtastic_tcp' })).toBe(false);
    expect(offered({ hasPermission: (resource, action) => !(resource === 'sources' && action === 'read') })).toBe(false);
  });

  it('sources read alone does not offer it: the section reads its status with messages read on this source', () => {
    expect(offered({ hasPermission: (resource) => resource === 'sources' })).toBe(false);
    const asked: unknown[] = [];
    expect(offered({ hasPermission: (r, a, o) => { asked.push([r, a, o]); return r === 'sources' || r === 'messages'; } })).toBe(true);
    expect(asked).toContainEqual(['messages', 'read', { sourceId: ctx({}).sourceId }]);
  });

  it('the page draws today\'s rows and words in Workspace rows, not Classic\'s section', async () => {
    renderSettings(page);
    const toggle = await onSwitch();
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/Every gateway that downlinks the channel transmits each message on RF/)).toBeInTheDocument();
    expect(screen.getByText('!0e57a7e1')).toBeInTheDocument();
    expect(screen.getByText(/Each source may send at most 6 messages a minute and 60 an hour/)).toBeInTheDocument();
    expect(screen.getByLabelText('MQTT root topic')).toHaveAttribute('placeholder', 'msh/EU_868/GR');
    expect(document.querySelector('.settings-section')).toBeNull();
  });

  it('Save sends the names, topic and limits in one PUT; turning it on is a settings write only', async () => {
    renderSettings(page, { fixtures: { [`PUT ${ROUTE}`]: () => ({ success: true, data: athensFixture.mqttNative }) } });
    await onSwitch();
    fireEvent.change(screen.getByLabelText('Short name'), { target: { value: 'ATH' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls('PUT', ROUTE)).toHaveLength(1));
    expect(JSON.parse(String(calls('PUT', ROUTE)[0][1]?.body))).toEqual({
      hopLimit: 3, maxPerMinute: 6, maxPerHour: 60, longName: '', shortName: 'ATH', rootTopic: null,
    });
    fireEvent.click(await onSwitch());
    await waitFor(() => expect(calls('PUT', ROUTE)).toHaveLength(2));
    expect(JSON.parse(String(calls('PUT', ROUTE)[1][1]?.body))).toEqual({ enabled: true });
    expect(calls('POST', `${ROUTE}/send`)).toHaveLength(0);
  });

  it('turning it on with a typed, unsaved root topic sends that topic in the same PUT', async () => {
    renderSettings(page, {
      fixtures: {
        [`GET ${ROUTE}`]: () => ({ success: true, data: noHint }),
        [`PUT ${ROUTE}`]: () => ({ success: true, data: { ...noHint, enabled: true, config: { ...noHint.config, rootTopic: 'msh/EU_868/GR' } } }),
      },
    });
    await onSwitch();
    fireEvent.change(screen.getByLabelText('MQTT root topic'), { target: { value: 'msh/EU_868/GR' } });
    fireEvent.click(await onSwitch());
    await waitFor(() => expect(calls('PUT', ROUTE)).toHaveLength(1));
    expect(JSON.parse(String(calls('PUT', ROUTE)[0][1]?.body))).toEqual({ enabled: true, rootTopic: 'msh/EU_868/GR' });
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Let this source send messages over MQTT' })).toBeChecked());
  });

  // Yeraze/meshmonitor#6798: the switch's save re-seeded the whole form from the reply.
  it('turning it on keeps an unsaved short name, still unsaved', async () => {
    renderSettings(page, {
      fixtures: { [`PUT ${ROUTE}`]: () => ({ success: true, data: { ...athensFixture.mqttNative, enabled: true } }) },
    });
    await onSwitch();
    fireEvent.change(screen.getByLabelText('Short name'), { target: { value: 'ATH' } });
    fireEvent.click(await onSwitch());
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Let this source send messages over MQTT' })).toBeChecked());
    expect(screen.getByLabelText('Short name')).toHaveValue('ATH');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('an unsaved edit asks before a link leaves the page; Keep editing keeps it, Discard follows the link', async () => {
    renderSettings(page);
    await onSwitch();
    fireEvent.change(screen.getByLabelText('Short name'), { target: { value: 'ATH' } });
    const nodeDisplay = () => within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', { name: 'Node Display' });
    fireEvent.click(nodeDisplay());
    const sheet = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    expect(sheet).toHaveTextContent('Send over MQTT (no radio)');
    expect(sheet).toHaveTextContent('Short name');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(realUrl()).toBe(page);
    expect(screen.getByLabelText('Short name')).toHaveValue('ATH');
    fireEvent.click(nodeDisplay());
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(realUrl()).toBe(`${mqtt}/settings/node-display`));
  });

  it('Back out of the page with an unsaved edit asks, and a second Back asks again', async () => {
    renderSettings(`${mqtt}/settings/node-display`);
    await screen.findByRole('navigation', { name: 'Settings' }, { timeout: 10_000 });
    goTo(page);
    await onSwitch();
    fireEvent.change(screen.getByLabelText('Short name'), { target: { value: 'ATH' } });
    goBack();
    await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    goBack();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument();
    expect(realUrl()).toBe(page);
    expect(screen.getByLabelText('Short name')).toHaveValue('ATH');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Discard unsaved changes?' })).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(realUrl()).toBe(`${mqtt}/settings/node-display`));
  });

  it('after Save, a link leaves at once', async () => {
    renderSettings(page, {
      fixtures: { [`PUT ${ROUTE}`]: () => ({ success: true, data: { ...athensFixture.mqttNative, config: { ...athensFixture.mqttNative.config, shortName: 'ATH' } } }) },
    });
    await onSwitch();
    fireEvent.change(screen.getByLabelText('Short name'), { target: { value: 'ATH' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls('PUT', ROUTE)).toHaveLength(1));
    await waitFor(() => expect(screen.getByLabelText('Short name')).toHaveValue('ATH'));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', { name: 'Node Display' }));
    await waitFor(() => expect(realUrl()).toBe(`${mqtt}/settings/node-display`));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with no root topic and no hint, the switch is off with the reason as text', async () => {
    renderSettings(page, { fixtures: { [`GET ${ROUTE}`]: () => ({ success: true, data: noHint }) } });
    expect(await onSwitch()).toBeDisabled();
    expect(screen.getByText('Set the MQTT root topic (for example msh/US/FL) before turning this on')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('MQTT root topic'), { target: { value: 'msh/EU_868/GR' } });
    expect(await onSwitch()).toBeEnabled();
  });

  it('a refused topic shows the server\'s words and the switch stays off', async () => {
    renderSettings(page, {
      fixtures: {
        [`GET ${ROUTE}`]: () => ({ success: true, data: noHint }),
        [`PUT ${ROUTE}`]: () => new Response(
          JSON.stringify({ success: false, code: 'INVALID_ROOT_TOPIC', error: 'Root topic must be a plain topic such as msh/US/FL (no + or #)' }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      },
    });
    await onSwitch();
    fireEvent.change(screen.getByLabelText('MQTT root topic'), { target: { value: 'msh/#' } });
    fireEvent.click(await onSwitch());
    expect(await screen.findByText('Root topic must be a plain topic such as msh/US/FL (no + or #)')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Let this source send messages over MQTT' })).not.toBeChecked();
  });

  const failWith = (status: number) => () =>
    new Response(JSON.stringify({ success: false, code: 'X', error: 'no' }), { status, headers: { 'content-type': 'application/json' } });

  it('shows the loading state while the status is read', async () => {
    renderSettings(page, { fixtures: { [`GET ${ROUTE}`]: () => new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'application/json' } }) } });
    await screen.findByRole('navigation', { name: 'Settings' }, { timeout: 10_000 });
    const inPage = () => screen.getByRole('main').querySelector('[data-kind="loading"]');
    await waitFor(() => expect(inPage()).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 50));
    expect(inPage()).toBeInTheDocument();
  });

  it('a refused status read (403) shows the no-permission state', async () => {
    renderSettings(page, { fixtures: { [`GET ${ROUTE}`]: failWith(403) } });
    expect(await screen.findByText("You don't have permission to do this", {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  // The shell's chip reads the same status; the page reuses that refused read instead of asking again.
  it('a refused status read is asked once per open, and not again after leaving and coming back', async () => {
    renderSettings(page, { fixtures: { [`GET ${ROUTE}`]: failWith(403) } });
    await screen.findByText("You don't have permission to do this", {}, { timeout: 10_000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(calls('GET', ROUTE)).toHaveLength(1);
    goTo(`${mqtt}/settings/node-display`);
    await screen.findByRole('navigation', { name: 'Settings' }, { timeout: 10_000 });
    goTo(page);
    await screen.findByText("You don't have permission to do this", {}, { timeout: 10_000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(calls('GET', ROUTE)).toHaveLength(1);
  }, 30_000);

  it('a failed status read (500) shows the error state, and Try again reads it again', async () => {
    let fail = true;
    renderSettings(page, { fixtures: { [`GET ${ROUTE}`]: () => (fail ? failWith(500)() : { success: true, data: athensFixture.mqttNative }) } });
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    fail = false;
    fireEvent.click(retry);
    expect(await onSwitch()).toBeInTheDocument();
  });

  it('without sources:write the rows are view only and there is no Save', async () => {
    renderSettings(page, { permissions: { global: { sources: { read: true, write: false } }, bySource: { [SOURCE_IDS.mqtt]: { messages: { read: true, write: false } } } } });
    expect(await onSwitch()).toBeDisabled();
    expect(screen.getByLabelText('Short name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
