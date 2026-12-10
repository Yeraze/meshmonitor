/**
 * @vitest-environment jsdom
 *
 * In MeshMonitor › Anonymous viewers: Classic's per-source switch that hides,
 * from signed-out viewers, nodes that reached this source over MQTT without
 * "OK to MQTT" and were never heard here over RF. Saved as you go, to the
 * source. Offered where Classic offers it: a Meshtastic radio, broker or
 * bridge, to someone who may write this source's settings.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { isMqttConsentFilterSourceType } from '../../../utils/mqttConsentFilter';
import { visibleCategories, type GateCtx } from '../categories';
import { mqtt, renderSettings } from './renderSettings';
import { meshmonitorFixtures } from './meshmonitorFixtures';
import { posted } from './settingsPosts';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

afterEach(() => vi.restoreAllMocks());

const label = 'Hide nodes without MQTT consent from signed-out viewers';
const ctx = (over: Partial<GateCtx> = {}): GateCtx => ({
  sourceId: 's1',
  sourceType: 'mqtt_bridge',
  isAdmin: false,
  isAuthenticated: true,
  firmwareOtaEnabled: true,
  hasPermission: () => true,
  ...over,
});
const offered = (c: GateCtx) => visibleCategories(c).some((d) => d.id === 'anonymous-viewers');

describe('Anonymous viewers settings', () => {
  it('shows the switch on an MQTT-fed source and saves it to that source', async () => {
    renderSettings(`${mqtt}/settings/anonymous-viewers`, { fixtures: meshmonitorFixtures() });
    const toggle = await screen.findByRole('switch', { name: label }, { timeout: 10_000 });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(posted()).toEqual([{ path: '/api/settings', sourceId: SOURCE_IDS.mqtt, body: { anonHideMqttNoConsent: '1' } }]));
  });

  it('is offered on a radio, broker or bridge to a settings writer of that source, and not without settings write', () => {
    for (const sourceType of ['meshtastic_tcp', 'mqtt_broker', 'mqtt_bridge']) {
      expect(isMqttConsentFilterSourceType(sourceType), sourceType).toBe(true);
      expect(offered(ctx({ sourceType })), sourceType).toBe(true);
    }
    expect(offered(ctx({ hasPermission: (r, a) => !(r === 'settings' && a === 'write') }))).toBe(false);
    const asked: unknown[] = [];
    offered(ctx({ hasPermission: (r, a, o) => { asked.push([r, a, o]); return true; } }));
    expect(asked).toContainEqual(['settings', 'write', { sourceId: 's1' }]);
  });

  it('is not offered for MeshCore, MeshCore-over-MQTT or Reticulum sources, which Classic leaves out too', () => {
    for (const sourceType of ['meshcore', 'meshcore_mqtt', 'meshcore_mqtt_broker', 'reticulum']) {
      expect(isMqttConsentFilterSourceType(sourceType), sourceType).toBe(false);
      expect(offered(ctx({ sourceType })), sourceType).toBe(false);
    }
  });
});
