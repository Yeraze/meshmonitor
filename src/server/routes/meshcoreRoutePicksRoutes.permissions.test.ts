/**
 * GET /api/sources/:id/meshcore/route-picks (#6991) against the real auth
 * middleware and the singleton's :memory: SQLite DB.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import routePicksRoutes from './meshcoreRoutePicksRoutes.js';
import { discardRouteEvidence } from '../services/meshcoreRouteEvidence.js';

const OWN = 'rt-picks-own';
const OTHER = 'rt-picks-other';
const key = (prefix: string) => prefix.padEnd(64, '0');
const NEAR = key('7f01');
const FAR = key('7f02');
const NEXT = key('a3');

let harness: RouteTestHarness;

async function grantReadAndMap(userId: number, sourceId: string): Promise<void> {
  await harness.db.auth.createPermission({
    userId, resource: 'nodes', canRead: true, canWrite: false, canViewOnMap: true,
    sourceId, grantedAt: Date.now(), grantedBy: null,
  });
}

beforeEach(async () => {
  harness = await createRouteTestApp({ mount: (app) => app.use('/api/sources/:id/meshcore', routePicksRoutes) });
  await harness.db.meshcore.deleteAllNodes();
  for (const id of [OWN, OTHER]) {
    await harness.db.sources.deleteSource(id).catch(() => {});
    await harness.db.sources.createSource({ id, name: id, type: 'meshcore', config: {}, enabled: true });
    discardRouteEvidence(id);
  }
  const lastHeard = Date.now();
  // Only the positions tell the two 7f repeaters apart.
  await harness.db.meshcore.upsertNode({ publicKey: FAR, name: 'Far', advType: 2, latitude: 45, longitude: 5, lastHeard }, OWN);
  await harness.db.meshcore.upsertNode({ publicKey: NEAR, name: 'Near', advType: 2, latitude: 52.1, longitude: 4.3, lastHeard }, OWN);
  await harness.db.meshcore.upsertNode({ publicKey: NEXT, name: 'Next', advType: 2, latitude: 52.0, longitude: 4.3, lastHeard }, OWN);
});

afterEach(async () => {
  await harness.db.meshcore.deleteAllNodes();
  for (const id of [OWN, OTHER]) {
    await harness.db.sources.deleteSource(id).catch(() => {});
    discardRouteEvidence(id);
  }
  await harness.cleanup();
});

const path = (query = 'hops=7f,a3', id = OWN) => `/api/sources/${id}/meshcore/route-picks?${query}`;

describe('GET /route-picks', () => {
  it('names the repeater that fits the route, and gives no position', async () => {
    const agent = await harness.loginAs(harness.limited);
    await grantReadAndMap(harness.limited.id, OWN);
    const res = await agent.get(path());
    expect(res.status).toBe(200);
    expect(res.body.data.hops.map((h: { publicKey: string }) => h.publicKey)).toEqual([NEAR, NEXT]);
    expect(res.body.data.hops[0].confidence).toBeGreaterThan(0.9);
    expect(res.body.data.hops[0].alternatives).toEqual(['Far']);
    expect(res.body.data.hops[0].name).toBe('Near');
    expect(JSON.stringify(res.body)).not.toMatch(/lat|lon|position/i);
  });

  it('gives no hint from positions the viewer may not see', async () => {
    const agent = await harness.loginAs(harness.limited);
    await harness.grant(harness.limited.id, 'nodes', 'read', OWN);
    const res = await agent.get(path());
    expect(res.status).toBe(200);
    expect(res.body.data.hops[0].confidence).toBeLessThan(0.1);
  });

  it('refuses a viewer with a grant on another source only', async () => {
    const agent = await harness.loginAs(harness.limited);
    await grantReadAndMap(harness.limited.id, OTHER);
    expect((await agent.get(path())).status).toBe(403);
  });

  it('answers a hop nobody matches with a null key', async () => {
    const agent = await harness.loginAs(harness.limited);
    await grantReadAndMap(harness.limited.id, OWN);
    expect((await agent.get(path('hops=01'))).body.data.hops).toEqual([{ publicKey: null, name: null, confidence: 0, alternatives: [] }]);
  });

  it.each(['', 'hops=', 'hops=zz', 'hops=7f,7', `hops=${Array(65).fill('7f').join(',')}`])('rejects bad hops (%#)', async (query) => {
    const agent = await harness.loginAs(harness.limited);
    await grantReadAndMap(harness.limited.id, OWN);
    const res = await agent.get(path(query));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_HOPS');
  });
});
