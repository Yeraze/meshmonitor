/**
 * Waypoint pacing (#6365).
 *
 * A create or edit from the UI sends the waypoint right away. That send must
 * stamp `lastBroadcastAt`, or the 60 s rebroadcast scheduler (which picks
 * NULL `lastBroadcastAt` first) sends the same waypoint again about a minute
 * later. And the routes that send go through `meshtasticDeviceLimiter`, the
 * same per-client cap as the other device operations.
 *
 * Runs the real waypointService against the harness's in-memory SQLite DB so
 * the scheduler tick reads the row the route wrote. Only the source manager
 * (no radio here) and the limiter (stand-in that counts and can refuse) are
 * mocked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Router } from 'express';

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: { getManager: vi.fn() },
}));

// Stand-in for meshtasticDeviceLimiter: counts passes and answers 429 when
// `limiter.block` is set, so the tests prove which routes are wired through it
// and that a refused request never reaches the radio.
const limiter = vi.hoisted(() => ({ calls: 0, block: false }));
vi.mock('../middleware/rateLimiters.js', async (orig) => {
  const actual = await orig<typeof import('../middleware/rateLimiters.js')>();
  return {
    ...actual,
    meshtasticDeviceLimiter: (_q: unknown, res: any, next: () => void) => {
      limiter.calls++;
      if (limiter.block) {
        return res.status(429).json({ error: 'Too many device operations, please slow down', retryAfter: '1 minute' });
      }
      next();
    },
  };
});

import databaseService from '../../services/database.js';
import waypointRoutes from './waypoints.js';
import { waypointService } from '../services/waypointService.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const INTERVAL_S = 600;

describe('Waypoint pacing (#6365)', () => {
  let harness: RouteTestHarness;
  let broadcastWaypoint: ReturnType<typeof vi.fn>;
  let broadcastWaypointDelete: ReturnType<typeof vi.fn>;

  async function clearWaypoints() {
    for (const sourceId of [harness.sourceA, harness.sourceB]) {
      const rows = await databaseService.waypoints.listAsync(sourceId, { includeExpired: true });
      for (const row of rows) await databaseService.waypoints.deleteAsync(sourceId, row.waypointId);
    }
  }

  /** Run one scheduler tick with the clock moved `offsetS` seconds ahead. */
  async function tickAt(offsetS: number) {
    const realNow = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(realNow + offsetS * 1000);
    try {
      return await waypointService.rebroadcastTick();
    } finally {
      spy.mockRestore();
    }
  }

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => {
        const sourceRouter = Router();
        sourceRouter.use('/:id/waypoints', waypointRoutes);
        app.use('/api/sources', sourceRouter);
      },
    });
    await clearWaypoints();
    limiter.calls = 0;
    limiter.block = false;
    broadcastWaypoint = vi.fn().mockResolvedValue(1234);
    broadcastWaypointDelete = vi.fn().mockResolvedValue(1235);
    (sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>).mockReturnValue({
      getLocalNodeInfo: () => ({ nodeNum: 42 }),
      canTransmit: () => true,
      broadcastWaypoint,
      broadcastWaypointDelete,
    });
  });

  afterEach(async () => {
    await clearWaypoints();
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  async function create(body: Record<string, unknown> = {}) {
    const agent = await harness.loginAs(harness.admin);
    return agent
      .post(`/api/sources/${harness.sourceA}/waypoints`)
      .send({ lat: 30, lon: -90, name: 'Camp', rebroadcast_interval_s: INTERVAL_S, ...body });
  }

  describe('a create that sends stamps lastBroadcastAt', () => {
    it('the scheduler does not re-send a new waypoint until its interval has passed', async () => {
      const res = await create();
      expect(res.status).toBe(201);
      expect(broadcastWaypoint).toHaveBeenCalledTimes(1);

      const waypointId = res.body.data.waypointId;
      const row = await databaseService.waypoints.getAsync(harness.sourceA, waypointId);
      expect(row?.lastBroadcastAt).toEqual(expect.any(Number));
      // The response carries the stamped row, so the editor shows when it went out.
      expect(res.body.data.lastBroadcastAt).toBe(row?.lastBroadcastAt);

      // A minute later (the scheduler's cadence): nothing goes out.
      expect(await tickAt(60)).toBeNull();
      expect(broadcastWaypoint).toHaveBeenCalledTimes(1);

      // Once the interval has passed, the scheduler sends it again.
      const resent = await tickAt(INTERVAL_S + 1);
      expect(resent?.waypointId).toBe(waypointId);
      expect(broadcastWaypoint).toHaveBeenCalledTimes(2);
    });

    it('a send the manager refuses (packet id 0) leaves lastBroadcastAt unset so the scheduler retries', async () => {
      broadcastWaypoint.mockResolvedValueOnce(0);
      const res = await create();
      expect(res.status).toBe(201);
      const row = await databaseService.waypoints.getAsync(harness.sourceA, res.body.data.waypointId);
      expect(row?.lastBroadcastAt).toBeNull();
    });

    it('a send that throws leaves lastBroadcastAt unset and still answers 201', async () => {
      broadcastWaypoint.mockRejectedValueOnce(new Error('transport closed'));
      const res = await create();
      expect(res.status).toBe(201);
      const row = await databaseService.waypoints.getAsync(harness.sourceA, res.body.data.waypointId);
      expect(row?.lastBroadcastAt).toBeNull();
    });

    it('a virtual (local-only) create sends nothing and stamps nothing', async () => {
      const res = await create({ virtual: true });
      expect(res.status).toBe(201);
      expect(broadcastWaypoint).not.toHaveBeenCalled();
      const row = await databaseService.waypoints.getAsync(harness.sourceA, res.body.data.waypointId);
      expect(row?.lastBroadcastAt).toBeNull();
    });
  });

  describe('an edit that sends stamps lastBroadcastAt', () => {
    it('the scheduler does not re-send an edited waypoint a minute later', async () => {
      // A waypoint stored with no send yet: the scheduler would pick it first.
      const created = await create({ virtual: true });
      const waypointId = created.body.data.waypointId;

      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .patch(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`)
        .send({ name: 'Camp 2', virtual: false });
      expect(res.status).toBe(200);
      expect(broadcastWaypoint).toHaveBeenCalledTimes(1);

      const row = await databaseService.waypoints.getAsync(harness.sourceA, waypointId);
      expect(row?.lastBroadcastAt).toEqual(expect.any(Number));
      expect(res.body.data.lastBroadcastAt).toBe(row?.lastBroadcastAt);

      expect(await tickAt(60)).toBeNull();
      expect(broadcastWaypoint).toHaveBeenCalledTimes(1);
    });

    it('an edit whose send is refused keeps the previous stamp', async () => {
      const created = await create();
      const waypointId = created.body.data.waypointId;
      const before = (await databaseService.waypoints.getAsync(harness.sourceA, waypointId))?.lastBroadcastAt;
      expect(before).toEqual(expect.any(Number));
      await databaseService.waypoints.markRebroadcastedAsync(harness.sourceA, waypointId, 1000);

      broadcastWaypoint.mockResolvedValueOnce(0);
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .patch(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`)
        .send({ name: 'Camp 2' });
      expect(res.status).toBe(200);
      const row = await databaseService.waypoints.getAsync(harness.sourceA, waypointId);
      expect(row?.lastBroadcastAt).toBe(1000);
    });
  });

  describe('meshtasticDeviceLimiter', () => {
    it('POST, PATCH and DELETE go through it; GET does not', async () => {
      const created = await create();
      expect(limiter.calls).toBe(1);
      const waypointId = created.body.data.waypointId;
      const agent = await harness.loginAs(harness.admin);

      await agent.get(`/api/sources/${harness.sourceA}/waypoints`);
      expect(limiter.calls).toBe(1);

      await agent.patch(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`).send({ name: 'x' });
      expect(limiter.calls).toBe(2);

      const del = await agent.delete(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`);
      expect(del.status).toBe(200);
      // DELETE sends a removal tombstone, so it is a device send too.
      expect(broadcastWaypointDelete).toHaveBeenCalledTimes(1);
      expect(limiter.calls).toBe(3);
    });

    it('a refused request answers 429 with the reason and touches neither the radio nor the DB', async () => {
      const created = await create();
      const waypointId = created.body.data.waypointId;
      broadcastWaypoint.mockClear();
      limiter.block = true;
      const agent = await harness.loginAs(harness.admin);

      const post = await agent.post(`/api/sources/${harness.sourceA}/waypoints`).send({ lat: 31, lon: -91 });
      expect(post.status).toBe(429);
      expect(post.body.error).toBe('Too many device operations, please slow down');

      const patch = await agent.patch(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`).send({ name: 'x' });
      expect(patch.status).toBe(429);

      const del = await agent.delete(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`);
      expect(del.status).toBe(429);

      expect(broadcastWaypoint).not.toHaveBeenCalled();
      expect(broadcastWaypointDelete).not.toHaveBeenCalled();
      const rows = await databaseService.waypoints.listAsync(harness.sourceA, { includeExpired: true });
      expect(rows.map((r) => [r.waypointId, r.name])).toEqual([[waypointId, 'Camp']]);
    });

    it('virtual-only requests skip it: they send nothing, so a full limiter must not refuse them', async () => {
      limiter.block = true;
      const created = await create({ virtual: true });
      expect(created.status).toBe(201);
      const waypointId = created.body.data.waypointId;
      const agent = await harness.loginAs(harness.admin);

      const patch = await agent.patch(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`).send({ name: 'x' });
      expect(patch.status).toBe(200);

      const del = await agent.delete(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`);
      expect(del.status).toBe(200);
      expect(limiter.calls).toBe(0);
      expect(broadcastWaypoint).not.toHaveBeenCalled();
      expect(broadcastWaypointDelete).not.toHaveBeenCalled();
    });

    it('a PATCH that turns a virtual waypoint real goes through it', async () => {
      const created = await create({ virtual: true });
      const waypointId = created.body.data.waypointId;
      limiter.block = true;
      const agent = await harness.loginAs(harness.admin);
      const patch = await agent
        .patch(`/api/sources/${harness.sourceA}/waypoints/${waypointId}`)
        .send({ virtual: false });
      expect(patch.status).toBe(429);
      expect(broadcastWaypoint).not.toHaveBeenCalled();
    });
  });
});
