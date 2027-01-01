/**
 * #7025: a virtual channel that only repeats a radio slot is named in the
 * poll's `hiddenVirtualChannels` and left out of that source's unread counts,
 * in both routes that report them. Real auth, real SQL.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import pollRoutes from './pollRoutes.js';
import messageRoutes from './messageRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { clearDuplicateVirtualChannelCache } from '../utils/duplicateVirtualChannels.js';
import { CHANNEL_DB_OFFSET } from '../constants/meshtastic.js';

const KEY = 'c2VjcmV0LWtleS1mb3ItNzAyNQ==';

describe('duplicate virtual channels (#7025)', () => {
  let harness: RouteTestHarness;
  let entryId: number;
  let virtual: number;
  let packet = 0;
  const name = 'LongFast';

  const addRow = (id: string, channel: number) =>
    harness.db.messages.insertMessage(
      {
        id, channel, fromNodeNum: 2, toNodeNum: 0xffffffff, fromNodeId: '!00000002', toNodeId: '!ffffffff',
        text: 'hi', portnum: 1, timestamp: Date.now(), createdAt: Date.now(),
      } as never,
      harness.sourceA,
    );
  /** What ingest stores for a server-decrypted message that matches a slot. */
  const addPair = async (slot: number) => {
    const id = `${harness.sourceA}_2_${++packet}`;
    await addRow(id, slot);
    await addRow(`${id}_dbchan`, virtual);
    return id;
  };
  const view = async (user: 'admin' | 'limited', sourceId: string | undefined = harness.sourceA) => {
    clearDuplicateVirtualChannelCache();
    const agent = await harness.loginAs(harness[user]);
    const query = sourceId ? { sourceId } : {};
    const poll = await agent.get('/poll').query(query);
    const unread = await agent.get('/messages/unread-counts').query(query);
    expect([poll.status, unread.status]).toEqual([200, 200]);
    return { hidden: poll.body.hiddenVirtualChannels, poll: poll.body, unread: unread.body.channels ?? {} };
  };
  const expectHidden = async (user: 'admin' | 'limited') => {
    const v = await view(user);
    expect(v.hidden).toEqual([virtual]);
    expect(v.poll.unreadCounts.channels).not.toHaveProperty(String(virtual));
    expect(v.unread).not.toHaveProperty(String(virtual));
    expect(v.unread).toHaveProperty('1');
  };
  const expectShown = async (user: 'admin' | 'limited') => {
    const v = await view(user);
    expect(v.hidden).toEqual([]);
    expect(v.poll.unreadCounts.channels).toHaveProperty(String(virtual));
    expect(v.unread).toHaveProperty(String(virtual));
  };
  const grantEntry = () =>
    harness.db.channelDatabase.setPermissionAsync({ userId: harness.limited.id, channelDatabaseId: entryId, canViewOnMap: false, canRead: true });

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => { app.use('/', pollRoutes); app.use('/messages', messageRoutes); },
    });
    entryId = await harness.db.channelDatabase.createAsync({ name, psk: KEY, pskLength: 16 });
    virtual = CHANNEL_DB_OFFSET + entryId;
    await harness.db.channels.upsertChannel({ id: 0, name: '', psk: 'AQ==', role: 1 }, harness.sourceA);
    await harness.db.channels.upsertChannel({ id: 1, name, psk: KEY, role: 2 }, harness.sourceA);
  });
  afterEach(async () => {
    await harness.db.channelDatabase.deletePermissionAsync(harness.limited.id, entryId).catch(() => {});
    await harness.db.channelDatabase.deleteAsync(entryId).catch(() => {});
    await harness.cleanup();
  });

  it('hides a channel that only repeats readable slots, including an original filed on slot 0', async () => {
    await addPair(1);
    await addPair(0);
    await expectHidden('admin');
    for (const slot of ['channel_0', 'channel_1'] as const) await harness.grant(harness.limited.id, slot, 'read', harness.sourceA);
    await grantEntry();
    await expectHidden('limited');
  });

  it('never puts a key in the reply', async () => {
    await addPair(1);
    await harness.grant(harness.limited.id, 'channel_0', 'read', harness.sourceA);
    await harness.grant(harness.limited.id, 'channel_1', 'read', harness.sourceA);
    await grantEntry();
    expect(JSON.stringify((await view('limited')).poll)).not.toContain(KEY);
  });

  it('keeps the channel for a viewer who cannot read the slot with the originals', async () => {
    await addPair(1);
    await harness.grant(harness.limited.id, 'channel_0', 'read', harness.sourceA);
    await grantEntry();
    await expectShown('limited');
  });

  it('keeps the channel for a viewer without channel 0, who is sent no slot messages', async () => {
    await addPair(1);
    await harness.grant(harness.limited.id, 'channel_1', 'read', harness.sourceA);
    await grantEntry();
    await expectShown('limited');
  });

  it('keeps the channel when one original sits on a slot the viewer cannot read', async () => {
    await harness.db.channels.upsertChannel({ id: 2, name: 'Other', psk: 'Ag==', role: 2 }, harness.sourceA);
    await addPair(1);
    await addPair(2);
    for (const slot of ['channel_0', 'channel_1'] as const) await harness.grant(harness.limited.id, slot, 'read', harness.sourceA);
    await grantEntry();
    await expectShown('limited');
    await expectHidden('admin');
  });

  it('keeps the channel that holds a virtual-only message', async () => {
    await addPair(1);
    await addRow(`${harness.sourceA}_2_${++packet}`, virtual);
    await expectShown('admin');
  });

  it('keeps the channel after an original is deleted', async () => {
    const id = await addPair(1);
    await harness.db.messages.deleteMessage(id);
    await expectShown('admin');
  });

  it('keeps a channel with the same name and another key, or a disabled slot', async () => {
    await harness.db.channels.upsertChannel({ id: 1, name, psk: 'b3RoZXIta2V5LWZvci03MDI1ISE=', role: 2 }, harness.sourceA);
    await addPair(1);
    await expectShown('admin');
    await harness.db.channels.upsertChannel({ id: 1, name, psk: KEY, role: 0 }, harness.sourceA);
    await expectShown('admin');
  });

  it('does not change the cross-source view', async () => {
    await addPair(1);
    clearDuplicateVirtualChannelCache();
    const agent = await harness.loginAs(harness.admin);
    const poll = await agent.get('/poll');
    expect(poll.body).not.toHaveProperty('hiddenVirtualChannels');
    const unread = await agent.get('/messages/unread-counts');
    expect(unread.body.channels).toHaveProperty(String(virtual));
  });
});
