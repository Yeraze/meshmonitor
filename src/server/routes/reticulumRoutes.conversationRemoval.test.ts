/**
 * Reticulum conversation removal routes (#6741):
 *   DELETE /api/sources/:id/reticulum/messages/:peerHash
 *   POST   /api/sources/:id/reticulum/conversations/:peerHash/hide
 *
 * Real-middleware harness (createRouteTestApp), so the `messages:write`
 * gate and `requireAuth()` run for real against seeded permission rows.
 * Only sourceManagerRegistry is mocked: both routes are database-only and
 * must work with no bridge connection.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Router } from 'express';

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn(),
  },
}));

import reticulumRoutes from './reticulumRoutes.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import databaseService from '../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const mockGetManager = sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>;

const PEER = 'ab'.repeat(16);
const OTHER = 'cd'.repeat(16);
const SELF = 'ef'.repeat(16);

describe('Reticulum conversation removal routes (#6741)', () => {
  let harness: RouteTestHarness;

  const seed = async (sourceId: string, id: string, fromHash: string, toHash: string) => {
    await harness.db.reticulum.upsertMessage(sourceId, {
      id: `${sourceId}_${id}`,
      fromHash,
      toHash,
      content: id,
      timestamp: Date.now(),
      state: fromHash === SELF ? 'sent' : 'delivered',
    });
  };

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => {
        const sourceRouter = Router();
        sourceRouter.use('/:id/reticulum', reticulumRoutes);
        app.use('/api/sources', sourceRouter);
      },
    });
    mockGetManager.mockReset();
    // A connected manager whose own address disambiguates the peer side.
    mockGetManager.mockImplementation((id: string) => ({
      sourceId: id,
      sourceType: 'reticulum',
      isConnected: () => true,
      getOwnAddresses: () => [SELF],
    }));

    await seed(harness.sourceA, 'in', PEER, SELF);
    await seed(harness.sourceA, 'out', SELF, PEER);
    await seed(harness.sourceA, 'other', OTHER, SELF);
    await seed(harness.sourceB, 'in', PEER, SELF);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const sourceId of [harness.sourceA, harness.sourceB]) {
      for (const peer of [PEER, OTHER]) {
        await harness.db.reticulum.deleteConversation(sourceId, peer, SELF);
      }
      await harness.db.reticulum.deleteHiddenConversationsForSource(sourceId);
    }
    await harness.cleanup();
  });

  const peersOn = async (sourceId: string) =>
    (await harness.db.reticulum.listConversations(sourceId, SELF)).map((c) => c.peerHash).sort();

  describe('DELETE /:id/reticulum/messages/:peerHash', () => {
    it('deletes the conversation on that source only and reports deletedCount', async () => {
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      const audit = vi.spyOn(databaseService, 'auditLogAsync');
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/messages/${PEER.toUpperCase()}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { peerHash: PEER, deletedCount: 2 } });
      expect(await peersOn(harness.sourceA)).toEqual([OTHER]);
      expect(await peersOn(harness.sourceB)).toEqual([PEER]);
      expect(audit).toHaveBeenCalledWith(
        harness.limited.id,
        'reticulum_conversation_deleted',
        'messages',
        expect.stringContaining('"deletedCount":2'),
        expect.anything(),
      );
    });

    it('works with no manager registered (database only)', async () => {
      mockGetManager.mockReturnValue(undefined);
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/messages/${PEER}`);
      expect(res.status).toBe(200);
      expect(res.body.data.deletedCount).toBe(2);
    });

    it('403s with only messages:read, and with messages:write on another source', async () => {
      await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceB);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/messages/${PEER}`);
      expect(res.status).toBe(403);
      expect(await peersOn(harness.sourceA)).toEqual([PEER, OTHER].sort());
    });

    it('401s for an anonymous viewer', async () => {
      const agent = await harness.loginAs(null);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/messages/${PEER}`);
      expect(res.status).toBe(401);
    });

    it('400s on a malformed hash', async () => {
      const agent = await harness.loginAs(harness.admin);
      for (const bad of ['xyz', 'abc']) {
        const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/messages/${bad}`);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_PEER_HASH');
      }
    });
  });

  describe('POST /:id/reticulum/conversations/:peerHash/hide', () => {
    it('hides the conversation on that source only, keeping its messages', async () => {
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/conversations/${PEER}/hide`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { peerHash: PEER, hidden: true } });
      expect(await peersOn(harness.sourceA)).toEqual([OTHER]);
      expect(await peersOn(harness.sourceB)).toEqual([PEER]);
      expect(await harness.db.reticulum.listMessages(harness.sourceA, PEER)).toHaveLength(2);

      // GET /messages agrees.
      const adminAgent = await harness.loginAs(harness.admin);
      const adminList = await adminAgent.get(`/api/sources/${harness.sourceA}/reticulum/messages`);
      expect(adminList.body.data.map((c: { peerHash: string }) => c.peerHash)).toEqual([OTHER]);
    });

    it('403s without messages:write on that source', async () => {
      await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/conversations/${PEER}/hide`);
      expect(res.status).toBe(403);
      expect(await peersOn(harness.sourceA)).toEqual([PEER, OTHER].sort());
    });

    it('400s on a malformed hash', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/conversations/not-hex/hide`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_PEER_HASH');
    });
  });
});
