/**
 * A remote node's channel read with no module settings: proto3 leaves module_settings out when
 * position_precision is 0 (location off on that channel). The route must report 0, not 32 (full
 * precision), or the next save (or a shared config URL) turns full-precision location on
 * (Yeraze/meshmonitor#6798 known open bug).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import adminRoutes from './adminRoutes.js';
import channelUrlService from '../services/channelUrlService.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { sourceManagerRegistry, type ISourceManager } from '../sourceManagerRegistry.js';

const LOCAL = 0x0a0b0c0d;
const REMOTE = 0x0a0b0c0e;
const KEY = Buffer.alloc(32, 9).toString('base64');

describe('remote channel with no module settings', () => {
  let harness: RouteTestHarness;
  let requestRemoteChannel: ReturnType<typeof vi.fn>;

  function makeManager(): ISourceManager {
    return {
      sourceId: harness.sourceA,
      sourceType: 'meshtastic_tcp',
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn().mockReturnValue({ sourceId: harness.sourceA, sourceName: 'A', sourceType: 'meshtastic_tcp', connected: true }),
      getLocalNodeInfo: vi.fn().mockReturnValue({ nodeNum: LOCAL, nodeId: '!0a0b0c0d', longName: 'Local', shortName: 'LOC' }),
      getSessionPasskey: vi.fn().mockReturnValue(null),
      requestRemoteChannel,
      isTxEnabled: vi.fn().mockReturnValue(true),
    } as unknown as ISourceManager;
  }

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', adminRoutes) });
    requestRemoteChannel = vi.fn(async (_node: number, index: number) => {
      // 3: a reply with no settings block at all. 4: MQTT on, one flag in snake_case.
      if (index === 3) return { index, role: 2 };
      if (index === 4) {
        return { index, role: 2, settings: { name: 'Marousi', psk: Buffer.from(KEY, 'base64'), uplinkEnabled: true, downlink_enabled: true } };
      }
      return {
        index,
        role: 2,
        settings: index === 1
          ? { name: 'Athens', psk: Buffer.from(KEY, 'base64'), moduleSettings: { positionPrecision: 13 } }
          : { name: 'Kifisia', psk: Buffer.from(KEY, 'base64') },
      };
    });
    await sourceManagerRegistry.addManager(makeManager());
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await sourceManagerRegistry.removeManager(harness.sourceA);
    await harness.cleanup();
  });

  it('get-channel reports location off (0), and a set precision as given', async () => {
    const agent = await harness.loginAs(harness.admin);
    const off = await agent.post('/get-channel').send({ sourceId: harness.sourceA, nodeNum: REMOTE, channelIndex: 2 });
    expect(off.status).toBe(200);
    expect(off.body.channel.positionPrecision).toBe(0);
    const set = await agent.post('/get-channel').send({ sourceId: harness.sourceA, nodeNum: REMOTE, channelIndex: 1 });
    expect(set.body.channel.positionPrecision).toBe(13);
  });

  it('export-config encodes location off (0) for it', async () => {
    const encode = vi.spyOn(channelUrlService, 'encodeUrl');
    const agent = await harness.loginAs(harness.admin);
    await agent.post('/export-config').send({ sourceId: harness.sourceA, nodeNum: REMOTE, channelIds: [1, 2] });
    expect(encode).toHaveBeenCalled();
    const channels = encode.mock.calls[0][0] as Array<{ positionPrecision: number }>;
    expect(channels.map((c) => c.positionPrecision)).toEqual([13, 0]);
  });

  // A missing uplink/downlink is off (protobuf's own default). Reading it as on made the next
  // save send an admin set_channel that turned MQTT on at the remote node (#6365).
  it('get-channel reports MQTT uplink/downlink off when the reply leaves them out', async () => {
    const agent = await harness.loginAs(harness.admin);
    for (const channelIndex of [2, 3]) {
      const res = await agent.post('/get-channel').send({ sourceId: harness.sourceA, nodeNum: REMOTE, channelIndex });
      expect(res.status).toBe(200);
      expect(res.body.channel).toMatchObject({ uplinkEnabled: false, downlinkEnabled: false });
    }
    const on = await agent.post('/get-channel').send({ sourceId: harness.sourceA, nodeNum: REMOTE, channelIndex: 4 });
    expect(on.body.channel).toMatchObject({ uplinkEnabled: true, downlinkEnabled: true });
  });

  it('export-config encodes MQTT uplink/downlink off when the reply leaves them out', async () => {
    const encode = vi.spyOn(channelUrlService, 'encodeUrl');
    const agent = await harness.loginAs(harness.admin);
    await agent.post('/export-config').send({ sourceId: harness.sourceA, nodeNum: REMOTE, channelIds: [2, 3, 4] });
    expect(encode).toHaveBeenCalled();
    const channels = encode.mock.calls[0][0] as Array<{ uplinkEnabled: boolean; downlinkEnabled: boolean }>;
    expect(channels.map((c) => [c.uplinkEnabled, c.downlinkEnabled])).toEqual([[false, false], [false, false], [true, true]]);
  });
});
