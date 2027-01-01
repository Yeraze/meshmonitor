/**
 * Which sends are followed in CoreScope, and where the count is kept (#7015).
 * Real repositories on in-memory SQLite; the radio and the HTTP lookup are faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRouteTestApp, type RouteTestHarness } from './test-helpers/routeTestApp.js';
import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import { dataEventEmitter } from './services/dataEventEmitter.js';
import { meshcoreCoreScopeService, type TrackRequest } from './services/meshcoreCoreScopeService.js';
import { calculateMeshCorePacketHash } from './services/meshcoreObserverPacket.js';
import { encodeGroupTextPayload } from './utils/meshcoreGroupEcho.js';

const SECRET = Buffer.from('8b3387e9c5cdea6ac9e5edbaa115cd72', 'hex');
const SELF = `a1${'00'.repeat(31)}`;
const PEER = `b2${'00'.repeat(31)}`;

let harness: RouteTestHarness;
let manager: any;
let tracked: TrackRequest[];
let bridge: Array<{ cmd: string; args: Record<string, unknown> }>;

beforeEach(async () => {
  harness = await createRouteTestApp({ mount: () => {} });
  await harness.db.meshcore.deleteAllMessagesForSource(harness.sourceA);
  await harness.db.channels.upsertChannel({ id: 1, name: 'test', psk: SECRET.toString('base64') } as never, harness.sourceA);
  tracked = [];
  bridge = [];
  vi.spyOn(meshcoreCoreScopeService, 'getUrl').mockResolvedValue('https://cs.example.com');
  vi.spyOn(meshcoreCoreScopeService, 'track').mockImplementation(async (r) => { tracked.push(r); });
  manager = new MeshCoreManager(harness.sourceA);
  manager.deviceType = MeshCoreDeviceType.COMPANION;
  manager.connected = true;
  manager.localNode = { publicKey: SELF, name: 'Base' };
  manager.sendBridgeCommand = async (cmd: string, args: Record<string, unknown>) => {
    bridge.push({ cmd, args });
    return { id: '1', success: true, data: {} };
  };
});

afterEach(async () => {
  await harness.db.channels.deleteChannel(1, harness.sourceA);
  vi.restoreAllMocks();
  await harness.cleanup();
});

const wireCopy = (text: string, ts: number, path = '01aa') => `15${path}${encodeGroupTextPayload(SECRET, 'Base', text, ts)}`;

describe('CoreScope lookup of our own sends', () => {
  it('follows a channel send by the hash its packet has on the air, and stores the result on its source', async () => {
    const emitted = vi.spyOn(dataEventEmitter, 'emitMeshCoreMessageUpdated');
    await manager.sendMessage('hello', undefined, 1);
    await vi.waitFor(() => expect(tracked).toHaveLength(1));
    const ts = bridge.find((b) => b.cmd === 'send_message')!.args.sender_timestamp as number;
    expect(tracked[0]).toMatchObject({ sourceId: harness.sourceA, hash: calculateMeshCorePacketHash(wireCopy('hello', ts)), restart: false });

    const report = { count: 3, regions: [{ code: 'MCO', count: 2 }] };
    await tracked[0].onReport(report);
    const id = tracked[0].messageId;
    expect(emitted).toHaveBeenCalledWith({ id, observerReport: report }, harness.sourceA);
    expect((await manager.getChannelMessages(1)).find((m: { id: string }) => m.id === id).observerReport).toEqual(report);
    expect(manager.messages.find((m: { id: string }) => m.id === id).observerReport).toEqual(report);

    // A smaller later count, another source, or an unknown message changes nothing.
    await tracked[0].onReport({ count: 1, regions: [] });
    expect(emitted).toHaveBeenCalledTimes(1);
    expect(await harness.db.meshcore.saveObserverReport(harness.sourceB, id, { count: 9, regions: [] })).toBe(false);
    expect(await harness.db.meshcore.saveObserverReport(harness.sourceA, 'gone', { count: 9, regions: [] })).toBe(false);
    expect((await manager.getChannelMessages(1)).find((m: { id: string }) => m.id === id).observerReport).toEqual(report);
  });

  it('works nothing out while the URL is empty', async () => {
    vi.mocked(meshcoreCoreScopeService.getUrl).mockResolvedValue('');
    await manager.sendMessage('hello', undefined, 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(tracked).toHaveLength(0);
  });

  it('follows a DM only once a repeater is heard relaying it', async () => {
    await manager.sendMessage('psst', PEER);
    await new Promise((r) => setTimeout(r, 20));
    expect(tracked).toHaveLength(0);
    const payload = `b2a1${'5c'.repeat(18)}`;
    const raw = `0901aa${payload}`;
    await manager.correlateDmEcho({ payload_type: 2, raw_hex: raw, path_hops: ['aa'], src_hash: 'a1', dest_hash: 'b2', payload_hex: payload, snr: 5 });
    expect(tracked).toHaveLength(1);
    expect(tracked[0].hash).toBe(calculateMeshCorePacketHash(raw));
  });
});
