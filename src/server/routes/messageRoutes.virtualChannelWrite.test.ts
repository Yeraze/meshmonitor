/**
 * Deleting messages on a Channel Database (virtual) channel (#6365).
 *
 * Virtual channels live at `CHANNEL_DB_OFFSET + id`. The write paths used to
 * check `channel_${n}:write` for them too, a resource that only exists for
 * slots 0..7, so a non-admin could never purge one or delete a message on
 * one. They now follow the Channel Database rules: the global
 * `channel_database:write` grant, plus the per-entry read grant for that
 * entry (the same grant the read paths check). Admins pass as before.
 *
 * Runs through the real harness so every check hits seeded rows.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import messageRoutes from './messageRoutes.js';
import { CHANNEL_DB_OFFSET } from '../constants/meshtastic.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn().mockReturnValue(null),
    getAllManagers: vi.fn(() => []),
    startManager: vi.fn(),
    stopManager: vi.fn(),
  },
}));

vi.mock('../meshtasticManager.js', () => ({
  MeshtasticManager: vi.fn(),
  fallbackManager: { getLocalNodeInfo: () => null, getAllNodesAsync: async () => [] },
}));

const FROM = { nodeNum: 0x0c000002, nodeId: '!0c000002' };

describe('Channel Database (virtual) channel message deletes', () => {
  let harness: RouteTestHarness;
  let entryId: number;
  let otherEntryId: number;
  let channel: number;
  let otherChannel: number;
  let seq = 0;

  const seedMessage = async (sourceId: string, ch: number): Promise<string> => {
    const id = `${sourceId}_vdel_${++seq}_${Date.now()}`;
    await harness.db.messages.insertMessage(
      {
        id,
        fromNodeNum: FROM.nodeNum,
        toNodeNum: 0xffffffff,
        fromNodeId: FROM.nodeId,
        toNodeId: '!ffffffff',
        text: 'hello',
        channel: ch,
        portnum: 1,
        timestamp: Date.now(),
        createdAt: Date.now(),
      } as never,
      sourceId,
    );
    return id;
  };

  const canReadEntry = (channelDatabaseId: number) =>
    harness.db.channelDatabase.setPermissionAsync({
      userId: harness.limited.id,
      channelDatabaseId,
      canViewOnMap: false,
      canRead: true,
    });

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', messageRoutes) });
    entryId = await harness.db.channelDatabase.createAsync({ name: `vdel-${++seq}`, psk: 'AQ==', pskLength: 1 });
    otherEntryId = await harness.db.channelDatabase.createAsync({ name: `vdel-${++seq}`, psk: 'Ag==', pskLength: 1 });
    channel = CHANNEL_DB_OFFSET + entryId;
    otherChannel = CHANNEL_DB_OFFSET + otherEntryId;
  });

  afterEach(async () => {
    for (const id of [entryId, otherEntryId]) {
      await harness.db.channelDatabase.deletePermissionAsync(harness.limited.id, id).catch(() => {});
      await harness.db.channelDatabase.deleteAsync(id).catch(() => {});
    }
    await harness.cleanup();
  });

  describe('DELETE /channels/:channelId (purge)', () => {
    it('channel_database:write, messages:write and a read grant on the entry may purge it', async () => {
      await harness.grant(harness.limited.id, 'channel_database', 'write');
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      await canReadEntry(entryId);
      const id = await seedMessage(harness.sourceA, channel);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/channels/${channel}?sourceId=${harness.sourceA}`);
      expect(res.status).toBe(200);
      expect(res.body.deletedCount).toBe(1);
      expect(await harness.db.messages.getMessage(id)).toBeFalsy();
    });

    it('without channel_database:write the purge is refused', async () => {
      await canReadEntry(entryId);
      const id = await seedMessage(harness.sourceA, channel);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/channels/${channel}?sourceId=${harness.sourceA}`);
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/channel_database:write/);
      expect(await harness.db.messages.getMessage(id)).toBeTruthy();
    });

    it('channel_database:write without a read grant on that entry is refused', async () => {
      await harness.grant(harness.limited.id, 'channel_database', 'write');
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      await canReadEntry(otherEntryId);
      const id = await seedMessage(harness.sourceA, channel);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/channels/${channel}?sourceId=${harness.sourceA}`);
      expect(res.status).toBe(403);
      expect(await harness.db.messages.getMessage(id)).toBeTruthy();
    });

    it('messages:write on another source only is refused', async () => {
      await harness.grant(harness.limited.id, 'channel_database', 'write');
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceB);
      await canReadEntry(entryId);
      const id = await seedMessage(harness.sourceA, channel);
      const agent = await harness.loginAs(harness.limited);

      expect((await agent.delete(`/channels/${channel}?sourceId=${harness.sourceA}`)).status).toBe(403);
      expect((await agent.delete(`/${id}`)).status).toBe(403);
      expect(await harness.db.messages.getMessage(id)).toBeTruthy();
    });

    it('a channel_N:write grant does not cover a virtual channel', async () => {
      await harness.grant(harness.limited.id, 'channel_0', 'write', harness.sourceA);
      await canReadEntry(entryId);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.delete(`/channels/${channel}?sourceId=${harness.sourceA}`);
      expect(res.status).toBe(403);
    });

    it('anonymous is refused', async () => {
      const agent = await harness.loginAs(null);
      const res = await agent.delete(`/channels/${channel}?sourceId=${harness.sourceA}`);
      expect(res.status).toBe(403);
    });

    it('physical channels still need channel_N:write on the source', async () => {
      await harness.grant(harness.limited.id, 'channel_database', 'write');
      const agent = await harness.loginAs(harness.limited);
      expect((await agent.delete(`/channels/2?sourceId=${harness.sourceA}`)).status).toBe(403);
    });
  });

  describe('DELETE /:id (one message)', () => {
    it('channel_database:write, messages:write and a read grant on the entry may delete one of its messages', async () => {
      await harness.grant(harness.limited.id, 'channel_database', 'write');
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      await canReadEntry(entryId);
      const id = await seedMessage(harness.sourceA, channel);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/${id}`);
      expect(res.status).toBe(200);
      expect(await harness.db.messages.getMessage(id)).toBeFalsy();
    });

    it('without channel_database:write the delete is refused', async () => {
      // Holds a write grant elsewhere, so it gets past the "any write grant" gate.
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      await canReadEntry(entryId);
      const id = await seedMessage(harness.sourceA, channel);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/${id}`);
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/channel_database:write/);
      expect(await harness.db.messages.getMessage(id)).toBeTruthy();
    });

    it('channel_database:write without a read grant on that entry is refused', async () => {
      await harness.grant(harness.limited.id, 'channel_database', 'write');
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      await canReadEntry(otherEntryId);
      const id = await seedMessage(harness.sourceA, channel);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/${id}`);
      expect(res.status).toBe(403);
      expect(await harness.db.messages.getMessage(id)).toBeTruthy();
    });

    it('channel_database:write does not let a user delete a channel-0 message', async () => {
      await harness.grant(harness.limited.id, 'channel_database', 'write');
      const id = await seedMessage(harness.sourceA, 0);
      const agent = await harness.loginAs(harness.limited);
      expect((await agent.delete(`/${id}`)).status).toBe(403);
      expect(await harness.db.messages.getMessage(id)).toBeTruthy();
    });

    it('an admin may delete a message on any virtual channel', async () => {
      const id = await seedMessage(harness.sourceA, otherChannel);
      const agent = await harness.loginAs(harness.admin);
      expect((await agent.delete(`/${id}`)).status).toBe(200);
    });
  });
});
