/**
 * Channel history follows the channel's key, not its slot (#7003), and a
 * removed channel stays listed, read-only, until it is cleared (#7004).
 * Real repositories on the in-memory SQLite database; only the radio is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRouteTestApp, type RouteTestHarness } from './test-helpers/routeTestApp.js';
import channelRoutes from './routes/channelRoutes.js';
import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import { dataEventEmitter } from './services/dataEventEmitter.js';

const FOO = '11'.repeat(16);
const BLAH = '22'.repeat(16);
const EMPTY = '00'.repeat(16);

let harness: RouteTestHarness;
let manager: MeshCoreManager;
let slots: Array<{ name: string; secret: string }>;
let n = 0;

const set = (idx: number, name: string, secret: string) => { slots[idx] = { name, secret }; };
const clear = (idx: number) => set(idx, '', EMPTY);
const sync = () => manager.syncChannelsFromDevice();

async function message(text: string, from: string, to: string | null = null) {
  n += 1;
  await harness.db.meshcore.insertMessage(
    { id: `h${n}`, fromPublicKey: from, toPublicKey: to, text, timestamp: n, createdAt: n, messageType: 'text' } as never,
    harness.sourceA,
  );
}
const texts = async (idx: number) =>
  (await harness.db.meshcore.getChannelMessages(idx, 50, harness.sourceA)).map((m: { text: string }) => m.text).sort();
const listed = async (user = harness.admin) => {
  const agent = await harness.loginAs(user);
  return (await agent.get(`/all?sourceId=${harness.sourceA}`)).body as Array<Record<string, unknown>>;
};
const removed = async (user = harness.admin) => (await listed(user)).filter(c => c.removed === true);

beforeEach(async () => {
  harness = await createRouteTestApp({ mount: app => app.use('/', channelRoutes) });
  await harness.db.meshcore.deleteAllMessagesForSource(harness.sourceA);
  vi.spyOn(harness.db.sources, 'getSource').mockResolvedValue({ id: harness.sourceA, type: 'meshcore' } as never);
  manager = new MeshCoreManager(harness.sourceA);
  (manager as any).deviceType = MeshCoreDeviceType.COMPANION;
  slots = Array.from({ length: 5 }, () => ({ name: '', secret: EMPTY }));
  (manager as any).sendBridgeCommand = async (cmd: string) => ({
    id: '1',
    success: true,
    data: cmd === 'get_channels'
      ? slots.map((s, i) => ({ channel_idx: i, name: s.name, secret_hex: s.secret }))
      : {},
  });
});

afterEach(async () => {
  for (const c of await harness.db.channels.getAllChannels(harness.sourceA)) {
    await harness.db.channels.deleteChannel(c.id, harness.sourceA);
  }
  vi.restoreAllMocks();
  await harness.cleanup();
});

describe('MeshCore channel history follows the key', () => {
  it('walks the steps in #7003', async () => {
    set(1, 'foo', FOO);
    await sync();
    await message('heard on foo', 'channel-1');
    await message('sent on foo', 'ab'.repeat(32), 'channel-1');

    clear(1);
    await sync();
    const [gone] = await removed();
    expect(gone).toMatchObject({ name: 'foo', readOnly: true, removed: true });
    expect(await texts(gone.id as number)).toEqual(['heard on foo', 'sent on foo']);

    set(1, 'blah', BLAH);
    await sync();
    expect(await texts(1)).toEqual([]);
    await message('heard on blah', 'channel-1');

    set(2, 'foo', FOO);
    await sync();
    expect(await texts(1)).toEqual(['heard on blah']);
    expect(await texts(2)).toEqual(['heard on foo', 'sent on foo']);
    expect(await removed()).toEqual([]);
  });

  it('follows a swap made in another app, seen in one sync', async () => {
    set(1, 'foo', FOO);
    set(2, 'blah', BLAH);
    await sync();
    await message('F', 'channel-1');
    await message('B', 'channel-2');
    const events: unknown[] = [];
    vi.spyOn(dataEventEmitter, 'emitMeshCoreChannelsReordered').mockImplementation((d) => { events.push(d.moves.length); });

    set(1, 'blah', BLAH);
    set(2, 'foo', FOO);
    await sync();
    expect([await texts(1), await texts(2)]).toEqual([['B'], ['F']]);
    // Out to the keyed index, then back: clients follow both.
    expect(events).toEqual([2, 2]);
  });

  it('a rename keeps the history in place, and an unchanged sync moves nothing', async () => {
    set(1, 'foo', FOO);
    await sync();
    await message('F', 'channel-1');
    const emit = vi.spyOn(dataEventEmitter, 'emitMeshCoreChannelsReordered');
    set(1, 'foo2', FOO);
    await sync();
    await sync();
    expect(await texts(1)).toEqual(['F']);
    expect(emit).not.toHaveBeenCalled();
  });

  it('leaves a slot the scan did not reach alone', async () => {
    set(4, 'foo', FOO);
    await sync();
    await message('F', 'channel-4');
    slots = slots.slice(0, 2);
    await sync();
    expect(await texts(4)).toEqual(['F']);
  });

  it('files messages of a channel deleted before the upgrade apart from the next channel', async () => {
    await message('from long ago', 'channel-3');
    await sync();
    const [old] = await removed();
    expect(old).toMatchObject({ name: 'Old slot 3', readOnly: true });
    set(3, 'blah', BLAH);
    await sync();
    expect(await texts(3)).toEqual([]);
    expect(await texts(old.id as number)).toEqual(['from long ago']);
  });

  it('drops off the list once cleared', async () => {
    set(1, 'foo', FOO);
    await sync();
    await message('F', 'channel-1');
    clear(1);
    await sync();
    const [gone] = await removed();
    expect(await manager.purgeChannelMessages(gone.id as number)).toBe(1);
    expect(await removed()).toEqual([]);
  });

  it('shows a removed channel to admins only, unless the reader holds its key elsewhere', async () => {
    set(1, 'foo', FOO);
    await sync();
    await message('F', 'channel-1');
    await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
    clear(1);
    await sync();
    expect(await removed(harness.limited)).toEqual([]);
    expect(await removed()).toHaveLength(1);
  });

  it('cancels a waiting resend when the slot changes hands', async () => {
    set(1, 'foo', FOO);
    await sync();
    const timer = setTimeout(() => {}, 60_000);
    (manager as any).pendingChannelRetries.set('m', { channelIdx: 1, timer });
    set(1, 'blah', BLAH);
    await sync();
    expect((manager as any).pendingChannelRetries.size).toBe(0);
    clearTimeout(timer);
  });
});
