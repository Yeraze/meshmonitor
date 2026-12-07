/**
 * Reticulum blocked-destination routes (#6743):
 *   GET    /api/sources/:id/reticulum/blocked
 *   POST   /api/sources/:id/reticulum/blocked/:hash
 *   DELETE /api/sources/:id/reticulum/blocked/:hash
 *
 * Real-middleware harness (createRouteTestApp), so the `messages` gates and
 * `requireAuth()` run for real against seeded permission rows. Only
 * sourceManagerRegistry is mocked: the routes are database-only.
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
import { reticulumBlocklist } from '../services/reticulumBlocklist.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const mockGetManager = sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>;

const PEER = 'ab'.repeat(16);

describe('Reticulum blocked-destination routes (#6743)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => {
        const sourceRouter = Router();
        sourceRouter.use('/:id/reticulum', reticulumRoutes);
        app.use('/api/sources', sourceRouter);
      },
    });
    mockGetManager.mockReset();
    mockGetManager.mockReturnValue(undefined);
    reticulumBlocklist.resetForTests();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const sourceId of [harness.sourceA, harness.sourceB]) {
      await harness.db.reticulum.unblockDestination(sourceId, PEER);
    }
    reticulumBlocklist.resetForTests();
    await harness.cleanup();
  });

  const blockedOn = async (sourceId: string) =>
    (await harness.db.reticulum.listBlockedDestinations(sourceId)).map((r) => r.destinationHash);

  describe('POST /blocked/:hash', () => {
    it('blocks on that source only, audits, and updates the ingest cache', async () => {
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      const audit = vi.spyOn(databaseService, 'auditLogAsync');
      const agent = await harness.loginAs(harness.limited);

      const res = await agent
        .post(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER.toUpperCase()}`)
        .send({ note: '  automated spam  ' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { destinationHash: PEER, blocked: true, alreadyBlocked: false } });
      expect(await blockedOn(harness.sourceA)).toEqual([PEER]);
      expect(await blockedOn(harness.sourceB)).toEqual([]);
      const [row] = await harness.db.reticulum.listBlockedDestinations(harness.sourceA);
      expect(row.blockedBy).toBe(harness.limited.id);
      expect(row.note).toBe('automated spam');
      expect(await reticulumBlocklist.isBlocked(harness.sourceA, PEER)).toBe(true);
      expect(await reticulumBlocklist.isBlocked(harness.sourceB, PEER)).toBe(false);
      expect(audit).toHaveBeenCalledWith(
        harness.limited.id,
        'reticulum_destination_blocked',
        'messages',
        expect.stringContaining(PEER),
        expect.anything(),
      );
    });

    it('is idempotent', async () => {
      const agent = await harness.loginAs(harness.admin);
      await agent.post(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`);
      const audit = vi.spyOn(databaseService, 'auditLogAsync');
      const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ destinationHash: PEER, blocked: true, alreadyBlocked: true });
      expect(await blockedOn(harness.sourceA)).toEqual([PEER]);
      expect(audit).not.toHaveBeenCalled();
    });

    it('two concurrent blocks of the same hash: one adds, one reports alreadyBlocked, one audit entry', async () => {
      const agent = await harness.loginAs(harness.admin);
      const audit = vi.spyOn(databaseService, 'auditLogAsync');
      const url = `/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`;
      const [a, b] = await Promise.all([agent.post(url), agent.post(url)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect([a.body.data.alreadyBlocked, b.body.data.alreadyBlocked].sort()).toEqual([false, true]);
      expect(await blockedOn(harness.sourceA)).toEqual([PEER]);
      expect(audit.mock.calls.filter((c) => c[1] === 'reticulum_destination_blocked')).toHaveLength(1);
    });

    it('403s with only messages:read, and with messages:write on another source', async () => {
      await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceB);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`);
      expect(res.status).toBe(403);
      expect(await blockedOn(harness.sourceA)).toEqual([]);
    });

    it('401s for an anonymous viewer', async () => {
      const agent = await harness.loginAs(null);
      const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`);
      expect(res.status).toBe(401);
    });

    it('400s on a malformed hash or a non-string note', async () => {
      const agent = await harness.loginAs(harness.admin);
      for (const bad of ['xyz', 'abc']) {
        const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/blocked/${bad}`);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_DESTINATION_HASH');
      }
      const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`).send({ note: 5 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_NOTE');
    });
  });

  describe('reticulumBlocklist serialization', () => {
    it('two concurrent block() calls on a cold cache: one true, one false, one row', async () => {
      const results = await Promise.all([
        reticulumBlocklist.block(harness.sourceA, PEER),
        reticulumBlocklist.block(harness.sourceA, PEER.toUpperCase()),
      ]);
      expect(results.sort()).toEqual([false, true]);
      expect(await blockedOn(harness.sourceA)).toEqual([PEER]);
    });

    it('block then unblock in parallel apply in order', async () => {
      const [added, removed] = await Promise.all([
        reticulumBlocklist.block(harness.sourceA, PEER),
        reticulumBlocklist.unblock(harness.sourceA, PEER),
      ]);
      expect([added, removed]).toEqual([true, true]);
      expect(await reticulumBlocklist.isBlocked(harness.sourceA, PEER)).toBe(false);
      expect(await blockedOn(harness.sourceA)).toEqual([]);
    });
  });

  describe('DELETE /blocked/:hash', () => {
    it('unblocks on that source only and audits', async () => {
      await harness.db.reticulum.blockDestination(harness.sourceA, PEER);
      await harness.db.reticulum.blockDestination(harness.sourceB, PEER);
      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      const audit = vi.spyOn(databaseService, 'auditLogAsync');
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ destinationHash: PEER, blocked: false, wasBlocked: true });
      expect(await blockedOn(harness.sourceA)).toEqual([]);
      expect(await blockedOn(harness.sourceB)).toEqual([PEER]);
      expect(await reticulumBlocklist.isBlocked(harness.sourceA, PEER)).toBe(false);
      expect(audit).toHaveBeenCalledWith(
        harness.limited.id,
        'reticulum_destination_unblocked',
        'messages',
        expect.stringContaining(PEER),
        expect.anything(),
      );
    });

    it('403s without messages:write on that source', async () => {
      await harness.db.reticulum.blockDestination(harness.sourceA, PEER);
      await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/blocked/${PEER}`);
      expect(res.status).toBe(403);
      expect(await blockedOn(harness.sourceA)).toEqual([PEER]);
    });

    it('400s on a malformed hash', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/reticulum/blocked/not-hex`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_DESTINATION_HASH');
    });
  });

  describe('GET /blocked', () => {
    it('lists that source\'s blocked destinations with messages:read, without blockedBy', async () => {
      await harness.db.reticulum.blockDestination(harness.sourceA, PEER, { blockedBy: harness.admin.id, note: 'n', blockedAt: 5_000 });
      await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);

      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/blocked`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: [{ destinationHash: PEER, blockedAt: 5_000, note: 'n' }] });

      const other = await agent.get(`/api/sources/${harness.sourceB}/reticulum/blocked`);
      expect(other.status).toBe(403);
    });
  });
});
