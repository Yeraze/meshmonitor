/**
 * @vitest-environment jsdom
 *
 * Source URLs that today fell through to Classic (#6365 U22–U24): a gated
 * Meshtastic page without its grant, an unknown source and a device the viewer
 * can read nothing on each show a Workspace state, with no Classic page mounted
 * and none of its requests fired.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { SOURCE_IDS, athensFixture } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));
vi.mock('../../../pages/DashboardPage', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('dashboard') }));
vi.mock('../../automations/DeviceAutomations', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('device-automations') }));
vi.mock('../../tools/DeviceSecurity', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('device-security') }));
vi.mock('../../tools/DevicePackets', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('device-packets') }));
vi.mock('../../tools/InfoPage', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('info-page') }));

const R = { read: true, write: false };
const g2 = `/source/${SOURCE_IDS.g2}`;
/** Reads Station G2's nodes and messages; no automation, security or packet monitor grant. */
const reader = { permissions: { bySource: { [SOURCE_IDS.g2]: { nodes: R, messages: R, channel_0: R } } } };
const requested = () => vi.mocked(globalThis.fetch).mock.calls.map(([u]) => String(u));

describe('a gated device page without its grant (U22)', () => {
  it.each([
    ['automation', 'device-automations'],
    ['automation/auto-ack', 'device-automations'],
    ['security', 'device-security'],
    ['security/quiet', 'device-security'],
    ['packetmonitor', 'device-packets'],
  ])('a reader on %s gets the no-permission state, not Classic', async (path, page) => {
    renderChat(`${g2}/${path}`, reader);
    expect(await screen.findByText("You don't have permission to do this")).toBeInTheDocument();
    expect(screen.queryByTestId('page-app')).toBeNull();
    expect(screen.queryByTestId(`page-${page}`)).toBeNull();
    expect(requested().some((u) => u.includes('/api/announce/last'))).toBe(false);
  });

  it.each([
    ['automation', 'device-automations'],
    ['security', 'device-security'],
    ['packetmonitor', 'device-packets'],
  ])('an admin on %s still gets the page', async (path, page) => {
    renderChat(`${g2}/${path}`);
    expect(await screen.findByTestId(`page-${page}`)).toBeInTheDocument();
    expect(screen.queryByText("You don't have permission to do this")).toBeNull();
  });
});

describe('a page grant alone opens that page', () => {
  it.each([
    ['info', 'info', 'info-page'],
    ['security', 'security', 'device-security'],
  ])('a viewer holding only %s:read opens /%s on a Meshtastic device', async (resource, path, page) => {
    renderChat(`${g2}/${path}`, { permissions: { global: { [resource]: R }, bySource: {} } });
    expect(await screen.findByTestId(`page-${page}`)).toBeInTheDocument();
    expect(screen.queryByText('You do not have permission to view this device.')).toBeNull();
  });

  it('a viewer holding only info:read opens /info on an MQTT device', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/info`, { permissions: { global: { info: R }, bySource: {} } });
    expect(await screen.findByTestId('page-info-page')).toBeInTheDocument();
  });
});

describe('an MQTT bridge has no Automation page', () => {
  const bridge = { 'GET /api/sources': () => athensFixture.sources.map((s) => (s.id === SOURCE_IDS.mqtt ? { ...s, type: 'mqtt_bridge' } : s)) };

  it.each([
    ['an admin', {}],
    ['a reader', { permissions: { bySource: { [SOURCE_IDS.mqtt]: { nodes: R, automation: R } } } }],
  ])('%s on /automation gets a not-found state, not Classic', async (_who, opts) => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/automation`, { ...opts, fixtures: bridge });
    expect(await screen.findByText('Not found')).toBeInTheDocument();
    expect(screen.queryByTestId('page-app')).toBeNull();
    expect(screen.queryByTestId('page-device-automations')).toBeNull();
  });
});

describe('an unknown source (U23)', () => {
  it('shows "This device was not found." with no Classic dashboard', async () => {
    renderChat('/source/no-such-device/nodes');
    const note = await screen.findByText('This device was not found.');
    expect(note.closest('[data-page]')).not.toBeNull();
    expect(screen.queryByTestId('page-dashboard')).toBeNull();
    expect(screen.queryByTestId('page-app')).toBeNull();
  });

  it('on a phone it fills the page, below the header', async () => {
    renderChat('/source/no-such-device', { phone: true });
    const note = await screen.findByText('This device was not found.');
    expect(note.closest('[data-page]')).not.toBeNull();
    expect(screen.queryByTestId('page-dashboard')).toBeNull();
  });
});

describe('a device the viewer can read nothing on (U24)', () => {
  it('an anonymous viewer on an MQTT source gets the permission note and no data requests', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}`, { anonymous: true });
    expect(await screen.findByText('You do not have permission to view this device.')).toBeInTheDocument();
    expect(screen.queryByTestId('page-app')).toBeNull();
    const mqttCalls = requested().filter((u) => u.includes(SOURCE_IDS.mqtt));
    expect(mqttCalls).toEqual([]);
  });

  it('on its Nodes page too', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/nodes`, reader);
    expect(await screen.findByText('You do not have permission to view this device.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nodes' })).toBeNull();
  });

  it('an admin still gets the device', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/nodes`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Nodes' })).toBeInTheDocument();
    expect(screen.queryByText('You do not have permission to view this device.')).toBeNull();
  });
});
