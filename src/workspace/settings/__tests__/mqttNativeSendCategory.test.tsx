/**
 * @vitest-environment jsdom
 *
 * In MeshMonitor › Send over MQTT (no radio) (#4305): Classic's
 * MqttNativeSendSection on a broker or bridge source, for a viewer with
 * `sources` read; it saves through Classic's route and sends nothing itself.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { visibleCategories, type GateCtx } from '../categories';
import { mqtt, renderSettings } from './renderSettings';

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

  it('the page shows Classic\'s section and saves through its route', async () => {
    renderSettings(`${mqtt}/settings/mqtt-native-send`, {
      fixtures: { [`PUT ${ROUTE}`]: () => ({ success: true, data: athensFixture.mqttNative }) },
    });
    const save = await screen.findByRole('button', { name: 'Save' }, { timeout: 10_000 });
    expect(screen.getByText(/Every gateway that downlinks the channel transmits each message on RF/)).toBeInTheDocument();
    expect(screen.getByText('!0e57a7e1')).toBeInTheDocument();

    fireEvent.click(save);
    await waitFor(() => expect(calls('PUT', ROUTE)).toHaveLength(1));
    expect(JSON.parse(String(calls('PUT', ROUTE)[0][1]?.body))).toEqual({
      hopLimit: 3, maxPerMinute: 6, maxPerHour: 60, longName: '', shortName: '', rootTopic: null,
    });

    // Turning it on is a settings write only: no message goes out.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Let this source send messages over MQTT' }));
    await waitFor(() => expect(calls('PUT', ROUTE)).toHaveLength(2));
    expect(JSON.parse(String(calls('PUT', ROUTE)[1][1]?.body))).toEqual({ enabled: true });
    expect(calls('POST', `${ROUTE}/send`)).toHaveLength(0);
  });
});
