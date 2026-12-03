/**
 * GET /api/sources/:id/meshcore/nodes carries each node's latest stored uptime
 * (#6675). The node row has no uptime of its own on a radio source, so the
 * Node Status widget showed '-' for every MeshCore node. Real session + real
 * permission checks via the route harness; the manager is a stub.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import contactsRoutes from './meshcoreContactsRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import databaseService from '../../services/database.js';

const key = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const REPEATER = key(0xa1);
const LOCAL = key(0xb2);
const COMPANION = key(0xc3);

async function seedUptime(nodeId: string, type: string, value: number, ageMs: number, sourceId: string) {
  const ts = Date.now() - ageMs;
  await databaseService.telemetry.insertTelemetry(
    { nodeId, nodeNum: 0, telemetryType: type, timestamp: ts, value, unit: 's', createdAt: ts },
    sourceId,
  );
}

describe('meshcoreContactsRoutes GET /nodes — uptime (#6675)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    const rows = [
      { publicKey: REPEATER, name: 'Hill Repeater', advType: 2 },
      { publicKey: LOCAL, name: 'My Radio', advType: 1 },
      { publicKey: COMPANION, name: 'Phone', advType: 1 },
    ];
    harness = await createRouteTestApp({
      mount: (app) => app.use(
        '/api/sources/:id/meshcore',
        (_req, res, next) => {
          res.locals.meshcoreManager = { getAllNodes: async () => rows.map((r) => ({ ...r })) };
          next();
        },
        contactsRoutes,
      ),
    });

    // Remote status poll: an older and a newer reading.
    await seedUptime(REPEATER, 'mc_status_uptime_secs', 100, 60_000, harness.sourceA);
    await seedUptime(REPEATER, 'mc_status_uptime_secs', 3700, 1_000, harness.sourceA);
    // Local radio stats poll.
    await seedUptime(LOCAL, 'mc_uptime_secs', 90_000, 1_000, harness.sourceA);
    // Another source's reading for the companion must not leak into sourceA.
    await seedUptime(COMPANION, 'mc_status_uptime_secs', 42, 1_000, harness.sourceB);
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  const byKey = (data: Array<{ publicKey: string; uptimeSecs?: number }>) =>
    new Map(data.map((n) => [n.publicKey, n.uptimeSecs]));

  it('attaches the newest uptime per node, from status and local polls', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(`/api/sources/${harness.sourceA}/meshcore/nodes`);
    expect(res.status).toBe(200);
    const uptime = byKey(res.body.data);
    expect(uptime.get(REPEATER)).toBe(3700);
    expect(uptime.get(LOCAL)).toBe(90_000);
    // Never reported on this source: no uptime.
    expect(uptime.get(COMPANION)).toBeUndefined();
  });

  it('scopes the readings to the requested source', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(`/api/sources/${harness.sourceB}/meshcore/nodes`);
    expect(res.status).toBe(200);
    const uptime = byKey(res.body.data);
    expect(uptime.get(COMPANION)).toBe(42);
    expect(uptime.get(REPEATER)).toBeUndefined();
  });

  it('still needs nodes:read on the source', async () => {
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceB);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`/api/sources/${harness.sourceA}/meshcore/nodes`);
    expect(res.status).toBe(403);
  });
});
