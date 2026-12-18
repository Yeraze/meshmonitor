/**
 * Waypoint routes and the shared device limiter (#6365).
 *
 * `meshtasticDeviceLimiter` caps how often one client may make the radio
 * send. Only a waypoint write that will go out over the mesh may use it up:
 * a refused request (no permission) and a write that sends nothing (a
 * virtual waypoint, or a source whose manager cannot broadcast) must leave
 * the budget alone. A write that does send keeps the same shared cap.
 *
 * Uses the REAL limiter (no stand-in), reset per test, so the cap here is
 * the configured one: 10 a minute in production, 60 otherwise.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Router } from 'express';

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: { getManager: vi.fn() },
}));

import databaseService from '../../services/database.js';
import waypointRoutes from './waypoints.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { meshtasticDeviceLimiter, normalizeRateLimitKey } from '../middleware/rateLimiters.js';
import { getEnvironmentConfig } from '../config/environment.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

/** The limiter's configured cap per minute (rateLimiters.ts). */
const CAP = getEnvironmentConfig().isProduction ? 10 : 60;

async function resetLimiter() {
  // supertest connects over loopback; reset every key that can name it.
  for (const ip of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) {
    await meshtasticDeviceLimiter.resetKey(normalizeRateLimitKey({ ip }));
  }
}

describe('Waypoint routes and meshtasticDeviceLimiter (#6365)', () => {
  let harness: RouteTestHarness;
  let broadcastWaypoint: ReturnType<typeof vi.fn>;
  let broadcastWaypointDelete: ReturnType<typeof vi.fn>;

  async function clearWaypoints() {
    for (const sourceId of [harness.sourceA, harness.sourceB]) {
      const rows = await databaseService.waypoints.listAsync(sourceId, { includeExpired: true });
      for (const row of rows) await databaseService.waypoints.deleteAsync(sourceId, row.waypointId);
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
    await resetLimiter();
    broadcastWaypoint = vi.fn().mockResolvedValue(1234);
    broadcastWaypointDelete = vi.fn().mockResolvedValue(1235);
    (sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>).mockReturnValue({
      getLocalNodeInfo: () => ({ nodeNum: 42 }),
      broadcastWaypoint,
      broadcastWaypointDelete,
    });
  });

  afterEach(async () => {
    await clearWaypoints();
    await resetLimiter();
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  const base = () => `/api/sources/${harness.sourceA}/waypoints`;

  /** Spend `n` sends; every one of them must get through. */
  async function spendSends(agent: Awaited<ReturnType<RouteTestHarness['loginAs']>>, n: number) {
    for (let i = 0; i < n; i++) {
      const res = await agent.post(base()).send({ lat: 30, lon: -90, name: `send ${i}` });
      expect(res.status).toBe(201);
    }
  }

  it('virtual creates, edits and deletes past the cap all succeed and leave the budget whole', async () => {
    const agent = await harness.loginAs(harness.admin);
    const created = await agent.post(base()).send({ lat: 30, lon: -90, name: 'Camp', virtual: true });
    expect(created.status).toBe(201);
    const waypointId = created.body.data.waypointId;

    for (let i = 0; i < CAP + 1; i++) {
      const res = await agent.patch(`${base()}/${waypointId}`).send({ name: `Camp ${i}` });
      expect(res.status).toBe(200);
    }
    for (let i = 0; i < CAP + 1; i++) {
      const res = await agent.post(base()).send({ lat: 31, lon: -91, name: `v${i}`, virtual: true });
      expect(res.status).toBe(201);
    }
    const del = await agent.delete(`${base()}/${waypointId}`);
    expect(del.status).toBe(200);
    expect(broadcastWaypoint).not.toHaveBeenCalled();
    expect(broadcastWaypointDelete).not.toHaveBeenCalled();

    // The whole budget is still there for writes that do send.
    await spendSends(agent, CAP);
    expect(broadcastWaypoint).toHaveBeenCalledTimes(CAP);
  });

  it('writes on a source whose manager cannot broadcast do not use the budget', async () => {
    (sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>).mockReturnValue({
      getLocalNodeInfo: () => ({ nodeNum: 42 }),
    });
    const agent = await harness.loginAs(harness.admin);
    for (let i = 0; i < CAP + 1; i++) {
      const res = await agent.post(base()).send({ lat: 30, lon: -90, name: `n${i}` });
      expect(res.status).toBe(201);
    }

    (sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>).mockReturnValue({
      getLocalNodeInfo: () => ({ nodeNum: 42 }),
      broadcastWaypoint,
      broadcastWaypointDelete,
    });
    await spendSends(agent, CAP);
  });

  it('anonymous and forbidden requests are refused without using the budget', async () => {
    const anon = await harness.loginAs(null);
    const limited = await harness.loginAs(harness.limited);
    for (let i = 0; i < CAP + 1; i++) {
      expect((await anon.post(base()).send({ lat: 30, lon: -90 })).status).toBe(403);
      expect((await limited.post(base()).send({ lat: 30, lon: -90 })).status).toBe(403);
      expect((await limited.patch(`${base()}/1`).send({ name: 'x' })).status).toBe(403);
      expect((await limited.delete(`${base()}/1`)).status).toBe(403);
    }
    expect(broadcastWaypoint).not.toHaveBeenCalled();

    const admin = await harness.loginAs(harness.admin);
    await spendSends(admin, CAP);
  });

  it('edits and deletes refused because the waypoint is locked to another node do not use the budget', async () => {
    const agent = await harness.loginAs(harness.admin);
    const created = await agent.post(base()).send({ lat: 30, lon: -90, name: 'Locked', locked_to: 999 });
    expect(created.status).toBe(201);
    const waypointId = created.body.data.waypointId;
    for (let i = 0; i < CAP + 1; i++) {
      const patch = await agent.patch(`${base()}/${waypointId}`).send({ name: 'x' });
      expect(patch.status).toBe(403);
      expect(patch.body.code).toBe('LOCKED');
      expect((await agent.delete(`${base()}/${waypointId}`)).status).toBe(403);
    }
    expect(broadcastWaypointDelete).not.toHaveBeenCalled();
    // The create above was one send; the rest of the budget is still there.
    await spendSends(agent, CAP - 1);
    expect((await agent.post(base()).send({ lat: 30, lon: -90 })).status).toBe(429);
  });

  it('a write that sends still gets 429 past the cap, and nothing is stored or sent', async () => {
    const agent = await harness.loginAs(harness.admin);
    await spendSends(agent, CAP);
    const before = (await databaseService.waypoints.listAsync(harness.sourceA, { includeExpired: true })).length;
    const sentBefore = broadcastWaypoint.mock.calls.length;

    const over = await agent.post(base()).send({ lat: 30, lon: -90, name: 'one too many' });
    expect(over.status).toBe(429);
    expect(over.body.error).toBe('Too many device operations, please slow down');

    // Edit and delete of a broadcast waypoint send too, so they are refused as well.
    const rows = await databaseService.waypoints.listAsync(harness.sourceA, { includeExpired: true });
    const sentId = rows[0].waypointId;
    expect((await agent.patch(`${base()}/${sentId}`).send({ name: 'x' })).status).toBe(429);
    expect((await agent.delete(`${base()}/${sentId}`)).status).toBe(429);

    expect(broadcastWaypoint.mock.calls.length).toBe(sentBefore);
    expect(broadcastWaypointDelete).not.toHaveBeenCalled();
    const after = await databaseService.waypoints.listAsync(harness.sourceA, { includeExpired: true });
    expect(after.length).toBe(before);
    expect(after.find((r) => r.waypointId === sentId)?.name).not.toBe('x');

    // A virtual write still works while the budget is spent: it sends nothing.
    const virtual = await agent.post(base()).send({ lat: 30, lon: -90, name: 'local', virtual: true });
    expect(virtual.status).toBe(201);
  });

  it('making a virtual waypoint broadcast is a send and uses the budget', async () => {
    const agent = await harness.loginAs(harness.admin);
    const created = await agent.post(base()).send({ lat: 30, lon: -90, name: 'Camp', virtual: true });
    const waypointId = created.body.data.waypointId;
    await spendSends(agent, CAP);

    const res = await agent.patch(`${base()}/${waypointId}`).send({ virtual: false });
    expect(res.status).toBe(429);
    const row = await databaseService.waypoints.getAsync(harness.sourceA, waypointId);
    expect(row?.isVirtual).toBe(true);
  });
});
