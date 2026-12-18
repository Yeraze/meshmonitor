/**
 * Waypoint route tests
 *
 * Converted from the monkey-patch pattern (vi.mock('../../services/database.js'))
 * to the real-middleware harness (createRouteTestApp). The harness uses the live
 * DatabaseService singleton with real session + requirePermission so that
 * checkPermissionAsync exercises actual SQL logic against permissions.sourceId rows.
 *
 * Route profile:
 *   Mounted at /api/sources/:id/waypoints via a parent sourceRouter.
 *   Every endpoint is gated by requirePermission('waypoints', …, { sourceIdFrom: 'params.id' }).
 *   'waypoints' IS a sourcey resource (SOURCEY_RESOURCES in types/permission.ts) so
 *   checkPermissionAsync does an exact-match on permissions.sourceId when a sourceId is
 *   provided by the middleware.
 *
 * Source-isolation assertion:
 *   Limited user receives waypoints:read on harness.sourceA ONLY (canWrite=false on
 *   the same row). GET sourceA → 200. GET/POST sourceB → 403 (real checkPermissionAsync,
 *   no row for sourceB). POST sourceA → 403 (canWrite=false, proves column-level check).
 *
 * Grant strategy note:
 *   The permissions schema has a UNIQUE constraint on (userId, resource, sourceId).
 *   A single grant() call creates one row with canRead XOR canWrite set.  Tests that
 *   need write-success use harness.admin (admin bypass in requirePermission) rather
 *   than stacking two grant() calls that would violate the unique constraint.
 *
 * Non-DB mocks stay: sourceManagerRegistry and waypointService are kept so
 * routes do not attempt real TCP connections or file I/O.
 * databaseService.waypoints.getAsync is spied on (stubStoredWaypoint, or
 * per-test for DELETE scenarios) since no waypoint rows are seeded in the
 * in-memory test DB.
 *
 * See src/server/test-helpers/routeTestApp.ts for the design rationale.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Router } from 'express';

// Non-DB mocks stay.
vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn(),
  },
}));

// The device limiter's bucket lasts the whole file (60/min outside production,
// keyed by IP) and this file sends dozens of writes, so a few more tests would
// start drawing 429s. waypoints.pacing.test.ts covers the limiter wiring; here
// it passes everything through.
vi.mock('../middleware/rateLimiters.js', async (orig) => ({
  ...(await orig<typeof import('../middleware/rateLimiters.js')>()),
  meshtasticDeviceLimiter: (_q: unknown, _r: unknown, next: () => void) => next(),
}));

vi.mock('../services/waypointService.js', () => ({
  waypointService: {
    list: vi.fn(),
    get: vi.fn(),
    createLocal: vi.fn(),
    update: vi.fn(),
    deleteLocal: vi.fn(),
    expireSweep: vi.fn(),
    recordSent: vi.fn(),
  },
}));

import databaseService from '../../services/database.js';
import waypointRoutes from './waypoints.js';
import { waypointService } from '../services/waypointService.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const mockWaypointService = waypointService as unknown as {
  list: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  createLocal: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  deleteLocal: ReturnType<typeof vi.fn>;
};

describe('Waypoint routes', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      // Match production wiring: parent router with :id, child waypoints router.
      // mergeParams on the waypoints router lets requirePermission read :id.
      mount: (app) => {
        const sourceRouter = Router();
        sourceRouter.use('/:id/waypoints', waypointRoutes);
        app.use('/api/sources', sourceRouter);
      },
    });

    // Grant waypoints:read on sourceA ONLY for the limited user (canWrite stays false
    // in the same row — only one row per (user, resource, sourceId) is allowed by the
    // UNIQUE constraint).  Tests needing write-success use harness.admin instead.
    await harness.grant(harness.limited.id, 'waypoints', 'read', harness.sourceA);
    // No grants for sourceB.

    vi.clearAllMocks();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  /**
   * PATCH reads the stored row before it edits it (to tell whether the edit
   * will send, which decides whether it takes the device limiter). No rows
   * are seeded here, so stand one in: broadcast, unlocked, slot 0.
   */
  function stubStoredWaypoint() {
    vi.spyOn(databaseService.waypoints, 'getAsync').mockImplementation(
      async (sourceId: string, waypointId: number) =>
        ({ sourceId, waypointId, isVirtual: false, lockedTo: null, channel: 0 }) as any,
    );
  }

  // ── GET /api/sources/:id/waypoints ──────────────────────────────────────────

  describe('GET /api/sources/:id/waypoints', () => {
    it('returns the list for an authorised user (sourceA — real waypoints:read grant)', async () => {
      const sample = [
        { sourceId: harness.sourceA, waypointId: 1, name: 'A', latitude: 30, longitude: -90 },
      ];
      mockWaypointService.list.mockResolvedValue(sample);

      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/waypoints`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: sample });
      expect(mockWaypointService.list).toHaveBeenCalledWith(harness.sourceA, expect.any(Object));
    });

    it('returns 403 when unauthenticated (anonymous user has no waypoints:read — real requirePermission)', async () => {
      // loginAs(null) → no session → requirePermission falls back to the real
      // anonymous user (seeded by DatabaseService.seedInitialData). Anonymous
      // has no waypoints:read grant → checkPermissionAsync returns false → 403.
      // (The old test expected 401 because findUserByUsernameAsync was mocked to
      // return null; with the real anonymous user always present, 403 is correct.)
      const agent = await harness.loginAs(null);
      const res = await agent.get(`/api/sources/${harness.sourceA}/waypoints`);
      expect(res.status).toBe(403);
    });

    it('returns 403 for sourceB (source isolation — no grant row for sourceB, real checkPermissionAsync)', async () => {
      // Limited has waypoints:read only on sourceA. requirePermission extracts
      // the sourceId from params.id, then calls checkPermissionAsync(userId,
      // 'waypoints', 'read', 'rt-source-b') — no matching row → false → 403.
      // Previously a `mockResolvedValue(false)` hid any real implementation bug.
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceB}/waypoints`);
      expect(res.status).toBe(403);
    });

    it('returns 200 for sourceA (source isolation — granted)', async () => {
      mockWaypointService.list.mockResolvedValue([]);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/waypoints`);
      expect(res.status).toBe(200);
    });

    it('returns 404 when the source does not exist', async () => {
      // Admin bypasses requirePermission; handler then calls sources.getSource()
      // on the real DB — 'nonexistent-source-xyz' was never created → 404.
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get('/api/sources/nonexistent-source-xyz/waypoints');
      expect(res.status).toBe(404);
    });
  });

  // ── POST /api/sources/:id/waypoints ─────────────────────────────────────────

  describe('POST /api/sources/:id/waypoints', () => {
    it('creates a waypoint with valid input', async () => {
      // Admin user bypasses requirePermission — no grant setup needed.
      mockWaypointService.createLocal.mockResolvedValue({
        sourceId: harness.sourceA,
        waypointId: 99,
        latitude: 30,
        longitude: -90,
        name: 'Test',
      });

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, name: 'Test', virtual: true });

      expect(res.status).toBe(201);
      expect(res.body.data.waypointId).toBe(99);
      expect(mockWaypointService.createLocal).toHaveBeenCalled();
    });

    it('rejects invalid coordinates with 400', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 999, lon: -90 });
      expect(res.status).toBe(400);
    });

    it('rejects missing coordinates with 400', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ name: 'no coords' });
      expect(res.status).toBe(400);
    });

    it('returns 403 for read-only limited user on sourceA (canWrite=false — real column-level check)', async () => {
      // Limited user has a waypoints row with canRead=true, canWrite=false on sourceA.
      // requirePermission('waypoints','write',...) calls checkPermissionAsync with action
      // 'write' → looks up canWrite field → false → 403. This proves the real row-level
      // write gate, not just a mock.
      const agent = await harness.loginAs(harness.limited);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90 });
      expect(res.status).toBe(403);
    });

    it('returns 403 for limited user on sourceB (source isolation — no grant)', async () => {
      // Limited has no waypoints grant on sourceB at all.
      const agent = await harness.loginAs(harness.limited);
      const res = await agent
        .post(`/api/sources/${harness.sourceB}/waypoints`)
        .send({ lat: 30, lon: -90 });
      expect(res.status).toBe(403);
    });

    it('rejects a rebroadcast interval below the 600 s (10-min) airtime floor', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, rebroadcast_interval_s: 300 });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/at least 600 seconds/);
    });

    it('rejects a non-integer rebroadcast interval', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, rebroadcast_interval_s: 700.5 });
      expect(res.status).toBe(400);
    });

    it('accepts a rebroadcast interval at the 10-min floor', async () => {
      mockWaypointService.createLocal.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 1, latitude: 30, longitude: -90,
      });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, rebroadcast_interval_s: 600 });
      expect(res.status).toBe(201);
    });
  });

  // ── Broadcast channel selection (#4341) ─────────────────────────────────────

  describe('broadcast channel (#4341)', () => {
    beforeEach(stubStoredWaypoint);

    /** Register a fake connected manager and hand back its broadcast spies. */
    function mockManager() {
      const broadcastWaypoint = vi.fn().mockResolvedValue(1234);
      const broadcastWaypointDelete = vi.fn().mockResolvedValue(1234);
      (sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>).mockReturnValue({
        getLocalNodeInfo: () => ({ nodeNum: 42 }),
        broadcastWaypoint,
        broadcastWaypointDelete,
      });
      return { broadcastWaypoint, broadcastWaypointDelete };
    }

    it('threads the chosen channel into createLocal and the outgoing packet', async () => {
      const { broadcastWaypoint } = mockManager();
      mockWaypointService.createLocal.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 7, latitude: 30, longitude: -90,
        name: '', description: '', iconCodepoint: null, expireAt: null, lockedTo: null,
        isVirtual: false, channel: 3,
      });

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, channel: 3 });

      expect(res.status).toBe(201);
      expect(mockWaypointService.createLocal).toHaveBeenCalledWith(
        harness.sourceA,
        42,
        expect.objectContaining({ channel: 3 }),
        expect.any(Object),
      );
      expect(broadcastWaypoint).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7 }),
        { channel: 3 },
      );
    });

    it('defaults to slot 0 when the caller omits the channel (pre-#4341 behaviour)', async () => {
      const { broadcastWaypoint } = mockManager();
      mockWaypointService.createLocal.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 8, latitude: 30, longitude: -90,
        name: '', description: '', iconCodepoint: null, expireAt: null, lockedTo: null,
        isVirtual: false, channel: 0,
      });

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90 });

      expect(res.status).toBe(201);
      expect(mockWaypointService.createLocal).toHaveBeenCalledWith(
        harness.sourceA,
        42,
        expect.objectContaining({ channel: 0 }),
        expect.any(Object),
      );
      expect(broadcastWaypoint).toHaveBeenCalledWith(expect.anything(), { channel: 0 });
    });

    it('falls back to slot 0 for a stored row that predates the column (channel null)', async () => {
      const { broadcastWaypoint } = mockManager();
      mockWaypointService.createLocal.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 9, latitude: 30, longitude: -90,
        name: '', description: '', iconCodepoint: null, expireAt: null, lockedTo: null,
        isVirtual: false, channel: null,
      });

      const agent = await harness.loginAs(harness.admin);
      await agent.post(`/api/sources/${harness.sourceA}/waypoints`).send({ lat: 30, lon: -90 });

      expect(broadcastWaypoint).toHaveBeenCalledWith(expect.anything(), { channel: 0 });
    });

    it.each([8, -1, 1.5, 'abc'])('rejects an out-of-range channel (%s) with 400', async (bad) => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, channel: bad });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/channel must be an integer between 0 and 7/);
    });

    it('PATCH threads a new channel through update and the rebroadcast packet', async () => {
      const { broadcastWaypoint } = mockManager();
      mockWaypointService.update.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 5, latitude: 30, longitude: -90,
        name: '', description: '', iconCodepoint: null, expireAt: null, lockedTo: null,
        isVirtual: false, channel: 2,
      });

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .patch(`/api/sources/${harness.sourceA}/waypoints/5`)
        .send({ channel: 2 });

      expect(res.status).toBe(200);
      expect(mockWaypointService.update).toHaveBeenCalledWith(
        harness.sourceA,
        5,
        42,
        expect.objectContaining({ channel: 2 }),
      );
      expect(broadcastWaypoint).toHaveBeenCalledWith(expect.anything(), { channel: 2 });
    });

    it('PATCH leaves the stored channel alone when the field is omitted', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 5, latitude: 30, longitude: -90,
        name: '', description: '', isVirtual: false, channel: 4,
      });

      const agent = await harness.loginAs(harness.admin);
      await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ name: 'edit' });

      const fields = mockWaypointService.update.mock.calls[0][3];
      expect(fields).not.toHaveProperty('channel');
    });

    // ── Hop limit (#5482) ──────────────────────────────────────────────────
    const baseRow = {
      latitude: 30, longitude: -90, name: '', description: '', iconCodepoint: null,
      expireAt: null, lockedTo: null, isVirtual: false, channel: 0,
    };

    it.each([
      [{ hop_limit: 2 }, 2],
      [{ hopLimit: 0 }, 0],
      [{ hop_limit: null }, null],
      [{}, null],
    ])('POST stores hop limit from %j as %s and sends with it', async (extra, expected) => {
      const { broadcastWaypoint } = mockManager();
      mockWaypointService.createLocal.mockResolvedValue({
        ...baseRow, sourceId: harness.sourceA, waypointId: 11, hopLimit: expected,
      });

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, ...extra });

      expect(res.status).toBe(201);
      expect(mockWaypointService.createLocal).toHaveBeenCalledWith(
        harness.sourceA, 42, expect.objectContaining({ hopLimit: expected }), expect.any(Object),
      );
      expect(broadcastWaypoint).toHaveBeenCalledWith(expect.anything(), { channel: 0, hopLimit: expected });
      expect(res.body.data.hopLimit).toBe(expected);
    });

    it.each([8, -1, 1.5, 'abc'])('POST rejects an invalid hop_limit (%s) with INVALID_HOP_LIMIT', async (bad) => {
      mockManager();
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/waypoints`)
        .send({ lat: 30, lon: -90, hop_limit: bad });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_HOP_LIMIT');
      expect(mockWaypointService.createLocal).not.toHaveBeenCalled();
    });

    it('PATCH threads a hop limit through update and the outgoing packet', async () => {
      const { broadcastWaypoint } = mockManager();
      mockWaypointService.update.mockResolvedValue({
        ...baseRow, sourceId: harness.sourceA, waypointId: 5, hopLimit: 1,
      });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ hop_limit: 1 });
      expect(res.status).toBe(200);
      expect(mockWaypointService.update.mock.calls[0][3]).toMatchObject({ hopLimit: 1 });
      expect(broadcastWaypoint).toHaveBeenCalledWith(expect.anything(), { channel: 0, hopLimit: 1 });
    });

    it('PATCH with hop_limit null clears it back to inherit', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({ ...baseRow, sourceId: harness.sourceA, waypointId: 5, hopLimit: null });
      const agent = await harness.loginAs(harness.admin);
      await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ hop_limit: null });
      expect(mockWaypointService.update.mock.calls[0][3]).toHaveProperty('hopLimit', null);
    });

    it('PATCH leaves the stored hop limit alone when the field is omitted', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({ ...baseRow, sourceId: harness.sourceA, waypointId: 5, hopLimit: 3 });
      const agent = await harness.loginAs(harness.admin);
      await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ name: 'x' });
      expect(mockWaypointService.update.mock.calls[0][3]).not.toHaveProperty('hopLimit');
    });

    it('PATCH rejects an out-of-range hop limit', async () => {
      mockManager();
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ hopLimit: 9 });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, code: 'INVALID_HOP_LIMIT' });
      expect(mockWaypointService.update).not.toHaveBeenCalled();
    });

    it('DELETE sends the tombstone with the stored hop limit', async () => {
      const { broadcastWaypointDelete } = mockManager();
      vi.spyOn(databaseService.waypoints, 'getAsync').mockResolvedValue({
        ...baseRow, sourceId: harness.sourceA, waypointId: 6, channel: 2, hopLimit: 1,
      } as any);
      mockWaypointService.deleteLocal.mockResolvedValue(true);
      const agent = await harness.loginAs(harness.admin);
      await agent.delete(`/api/sources/${harness.sourceA}/waypoints/6`);
      expect(broadcastWaypointDelete).toHaveBeenCalledWith(6, { channel: 2, hopLimit: 1 });
    });

    it('PATCH threads the virtual flag through update as isVirtual (#4795)', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 5, latitude: 30, longitude: -90,
        name: '', description: '', isVirtual: true, channel: 0,
      });

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .patch(`/api/sources/${harness.sourceA}/waypoints/5`)
        .send({ virtual: true });

      expect(res.status).toBe(200);
      expect(mockWaypointService.update).toHaveBeenCalledWith(
        harness.sourceA,
        5,
        42,
        expect.objectContaining({ isVirtual: true }),
      );
    });

    it('PATCH threads virtual:false through update — the reported bug (#4795)', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 5, latitude: 30, longitude: -90,
        name: '', description: '', isVirtual: false, channel: 0,
      });

      const agent = await harness.loginAs(harness.admin);
      await agent
        .patch(`/api/sources/${harness.sourceA}/waypoints/5`)
        .send({ virtual: false });

      expect(mockWaypointService.update).toHaveBeenCalledWith(
        harness.sourceA,
        5,
        42,
        expect.objectContaining({ isVirtual: false }),
      );
    });

    it('PATCH omits isVirtual from the update when virtual is absent (#4795)', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 5, latitude: 30, longitude: -90,
        name: '', description: '', isVirtual: false, channel: 4,
      });

      const agent = await harness.loginAs(harness.admin);
      await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ name: 'edit' });

      const fields = mockWaypointService.update.mock.calls[0][3];
      expect(fields).not.toHaveProperty('isVirtual');
    });

    it('sends the delete tombstone on the waypoint\'s own channel', async () => {
      const { broadcastWaypointDelete } = mockManager();
      vi.spyOn(databaseService.waypoints, 'getAsync').mockResolvedValue({
        sourceId: harness.sourceA, waypointId: 1, isVirtual: false, channel: 5,
      } as any);
      mockWaypointService.deleteLocal.mockResolvedValue(true);

      const agent = await harness.loginAs(harness.admin);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/waypoints/1`);

      expect(res.status).toBe(200);
      expect(broadcastWaypointDelete).toHaveBeenCalledWith(1, { channel: 5 });
    });
  });

  // ── PATCH /api/sources/:id/waypoints/:waypointId ────────────────────────────

  describe('PATCH /api/sources/:id/waypoints/:waypointId', () => {
    beforeEach(stubStoredWaypoint);

    it('returns 403 when waypoint is locked to another node', async () => {
      mockWaypointService.update.mockRejectedValue(new Error('waypoint 1 is locked to 999'));

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .patch(`/api/sources/${harness.sourceA}/waypoints/1`)
        .send({ name: 'edit' });
      expect(res.status).toBe(403);
    });
  });

  // ── DELETE /api/sources/:id/waypoints/:waypointId ───────────────────────────

  describe('DELETE /api/sources/:id/waypoints/:waypointId', () => {
    it('deletes when waypoint exists', async () => {
      // The DELETE handler calls databaseService.waypoints.getAsync directly
      // before delegating to waypointService.deleteLocal. Spy on the repo method
      // since no waypoint rows are seeded in the in-memory test DB.
      vi.spyOn(databaseService.waypoints, 'getAsync').mockResolvedValue({
        sourceId: harness.sourceA,
        waypointId: 1,
        isVirtual: true,
      } as any);
      mockWaypointService.deleteLocal.mockResolvedValue(true);

      const agent = await harness.loginAs(harness.admin);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/waypoints/1`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('returns 404 when waypoint missing', async () => {
      // Real databaseService.waypoints.getAsync returns null for an unknown
      // waypointId in the empty in-memory DB → handler returns 404.
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.delete(`/api/sources/${harness.sourceA}/waypoints/99999`);
      expect(res.status).toBe(404);
    });
  });

  describe('geofence fields (#5922)', () => {
    beforeEach(stubStoredWaypoint);

    const row = {
      latitude: 30, longitude: -90, name: '', description: '', iconCodepoint: null,
      expireAt: null, lockedTo: null, isVirtual: false, channel: 0,
      geofenceRadiusM: 500, boundingBox: null, notifyOnEnter: true, notifyOnExit: false, notifyFavoritesOnly: false,
    };

    function mockManager() {
      const broadcastWaypoint = vi.fn().mockResolvedValue(1234);
      (sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>).mockReturnValue({
        getLocalNodeInfo: () => ({ nodeNum: 42 }),
        broadcastWaypoint,
      });
      return { broadcastWaypoint };
    }

    it('POST stores the geofence and broadcasts it', async () => {
      const { broadcastWaypoint } = mockManager();
      mockWaypointService.createLocal.mockResolvedValue({ ...row, sourceId: harness.sourceA, waypointId: 3 });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(`/api/sources/${harness.sourceA}/waypoints`).send({
        lat: 30, lon: -90,
        geofence_radius_m: 500,
        bounding_box: { west: -90.1, south: 29.9, east: -89.9, north: 30.1 },
        notify_on_enter: true,
      });
      expect(res.status).toBe(201);
      expect(mockWaypointService.createLocal.mock.calls[0][2].geofence).toEqual({
        geofenceRadiusM: 500,
        boundingBox: { west: -90.1, south: 29.9, east: -89.9, north: 30.1 },
        notifyOnEnter: true,
      });
      expect(broadcastWaypoint.mock.calls[0][0]).toMatchObject({ id: 3, geofenceRadiusM: 500, notifyOnEnter: true });
    });

    it.each([
      [{ geofence_radius_m: 100 }],
      [{ geofence_radius_m: 20000 }],
      [{ geofence_radius_m: 500.5 }],
      [{ bounding_box: { west: 1, south: 2, east: 0, north: 4 } }],
      [{ bounding_box: { west: 1, south: 5, east: 3, north: 4 } }],
      [{ bounding_box: { west: 'x', south: 2, east: 3, north: 4 } }],
    ])('POST rejects an invalid geofence %j', async (bad) => {
      mockManager();
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(`/api/sources/${harness.sourceA}/waypoints`).send({ lat: 30, lon: -90, ...bad });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, code: 'INVALID_GEOFENCE' });
      expect(mockWaypointService.createLocal).not.toHaveBeenCalled();
    });

    it('PATCH passes only the geofence keys it was sent', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({ ...row, sourceId: harness.sourceA, waypointId: 5 });
      const agent = await harness.loginAs(harness.admin);
      await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ geofence_radius_m: null, notify_on_exit: true });
      expect(mockWaypointService.update.mock.calls[0][3].geofence).toEqual({ geofenceRadiusM: null, notifyOnExit: true });
    });

    it('PATCH without geofence keys leaves the geofence alone', async () => {
      mockManager();
      mockWaypointService.update.mockResolvedValue({ ...row, sourceId: harness.sourceA, waypointId: 5 });
      const agent = await harness.loginAs(harness.admin);
      await agent.patch(`/api/sources/${harness.sourceA}/waypoints/5`).send({ name: 'x' });
      expect(mockWaypointService.update.mock.calls[0][3]).not.toHaveProperty('geofence');
    });
  });
});
