/**
 * #7026: channel moves made from the web UI must carry the source's own
 * automation settings, once, and leave other sources and the legacy global
 * keys alone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const { manager, decodeUrl } = vi.hoisted(() => ({
  manager: {
    sourceId: 'rt-source-a',
    sourceType: 'meshtastic_tcp',
    beginEditSettings: vi.fn().mockResolvedValue(undefined),
    commitEditSettings: vi.fn().mockResolvedValue(undefined),
    setChannelConfig: vi.fn().mockResolvedValue(undefined),
    restartTimerScheduler: vi.fn(),
    restartGeofenceEngine: vi.fn(),
  },
  decodeUrl: vi.fn(),
}));

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn((id: string) => (id === manager.sourceId ? manager : undefined)),
    getAllManagers: vi.fn(() => [manager]),
    getPrimaryMeshtasticSourceId: vi.fn(() => manager.sourceId),
  },
}));
vi.mock('../services/channelUrlService.js', () => ({ default: { decodeUrl, encodeUrl: vi.fn() } }));

import channelRoutes from './channelRoutes.js';

// Both routes pace their admin packets with real waits (about 6 s here).
const PACED_ROUTE_TIMEOUT_MS = 20_000;

describe('channel moves carry per-source automation settings (#7026)', () => {
  let harness: RouteTestHarness;
  const ack = (sourceId: string) => harness.db.settings.getSettingForSource(sourceId, 'autoAckChannels');

  beforeEach(async () => {
    vi.clearAllMocks();
    harness = await createRouteTestApp({ mount: app => app.use('/channels', channelRoutes) });
    const names = ['', 'Alpha', 'Bravo'];
    for (const sourceId of [harness.sourceA, harness.sourceB]) {
      for (const [id, name] of names.entries()) {
        await harness.db.channels.upsertChannel({ id, name, psk: `KEY${id}`, role: id === 0 ? 1 : 2 }, sourceId, { allowBlankName: true });
      }
      await harness.db.settings.setSourceSettings(sourceId, {
        autoAckChannels: '1',
        timerTriggers: JSON.stringify([{ id: 't', channels: [1] }]),
      });
    }
    await harness.db.settings.setSetting('autoAckChannels', '1');
  });
  afterEach(() => harness.cleanup());

  it('reorder moves the source\'s settings and restarts its timers', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/channels/reorder')
      .send({ sourceId: harness.sourceA, newOrder: [0, 2, 1, 3, 4, 5, 6, 7] });
    expect(res.status).toBe(200);

    expect(await ack(harness.sourceA)).toBe('2');
    expect(await ack(harness.sourceB)).toBe('1');
    expect(await harness.db.settings.getSetting('autoAckChannels')).toBe('1');
    expect(manager.restartTimerScheduler).toHaveBeenCalledTimes(1);
    expect(manager.restartGeofenceEngine).not.toHaveBeenCalled();
  }, PACED_ROUTE_TIMEOUT_MS);

  it('a URL import leaves the move to the next config sync, so it is applied once', async () => {
    decodeUrl.mockReturnValue({
      channels: [{ name: '', psk: 'KEY0' }, { name: 'Bravo', psk: 'KEY2' }, { name: 'Alpha', psk: 'KEY1' }],
    });
    const migrateMessages = vi.spyOn(harness.db.messages, 'migrateMessagesForChannelMoves');
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/channels/import-config')
      .send({ sourceId: harness.sourceA, url: 'https://meshtastic.org/e/#x' });
    expect(res.status).toBe(200);
    expect(manager.commitEditSettings).toHaveBeenCalledTimes(1);

    // Stored channels and settings both still describe the old layout.
    expect((await harness.db.channels.getChannelById(1, harness.sourceA))?.name).toBe('Alpha');
    expect(await ack(harness.sourceA)).toBe('1');
    expect(migrateMessages).not.toHaveBeenCalled();
    migrateMessages.mockRestore();
  }, PACED_ROUTE_TIMEOUT_MS);
});
