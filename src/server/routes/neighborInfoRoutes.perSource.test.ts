/**
 * GET /api/neighbor-info source isolation (#6648).
 *
 * The route used to check only `info:read` (on any source) and, with no
 * `sourceId`, return every source's links with node names and positions. Now
 * it needs info:read + nodes:read on the named source, spans only permitted
 * sources when none is named, and drops links to nodes the caller cannot see
 * on the map.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import neighborInfoRoutes from './neighborInfoRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

describe('neighborInfoRoutes — per-source isolation (#6648)', () => {
  let harness: RouteTestHarness;

  async function seedLink(sourceId: string, prefix: string): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await harness.db.nodes.upsertNode(
      { nodeNum: 111, nodeId: '!0000006f', longName: `${prefix}-One`, latitude: 30.1, longitude: -80.1 },
      sourceId,
    );
    await harness.db.nodes.upsertNode(
      { nodeNum: 222, nodeId: '!000000de', longName: `${prefix}-Two`, latitude: 30.2, longitude: -80.2 },
      sourceId,
    );
    await harness.db.neighbors.insertNeighborInfo(
      { nodeNum: 111, neighborNodeNum: 222, timestamp: now * 1000, createdAt: now },
      sourceId,
    );
  }

  async function grantSourceA(): Promise<void> {
    await harness.grant(harness.limited.id, 'info', 'read', harness.sourceA);
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    await harness.grant(harness.limited.id, 'channel_0', 'viewOnMap', harness.sourceA);
  }

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', neighborInfoRoutes) });
    await seedLink(harness.sourceA, 'Alpha');
    await seedLink(harness.sourceB, 'Bravo');
  });

  afterEach(async () => {
    await harness.db.neighbors.deleteAllNeighborInfo(harness.sourceA).catch(() => {});
    await harness.db.neighbors.deleteAllNeighborInfo(harness.sourceB).catch(() => {});
    await harness.cleanup();
  });

  it('with no sourceId, a user granted only A sees only A', async () => {
    await grantSourceA();
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/');
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).toContain('Alpha-One');
    expect(text).not.toContain('Bravo');
    expect(res.body.every((r: { sourceId: string }) => r.sourceId === harness.sourceA)).toBe(true);
  });

  it('naming the other source is refused', async () => {
    await grantSourceA();
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.get(`/?sourceId=${harness.sourceB}`)).status).toBe(403);
    expect((await agent.get(`/111?sourceId=${harness.sourceB}`)).status).toBe(403);
  });

  it('info:read alone is not enough: links need nodes:read on the source', async () => {
    await harness.grant(harness.limited.id, 'info', 'read', harness.sourceA);
    await harness.grant(harness.limited.id, 'info', 'read', harness.sourceB);
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.get(`/?sourceId=${harness.sourceA}`)).status).toBe(403);
    const res = await agent.get('/');
    expect(res.status).toBe(403);
  });

  it('drops links to nodes the caller cannot view on the map', async () => {
    await harness.grant(harness.limited.id, 'info', 'read', harness.sourceA);
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`/?sourceId=${harness.sourceA}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
    const perNode = await agent.get(`/111?sourceId=${harness.sourceA}`);
    expect(perNode.status).toBe(200);
    expect(perNode.body).toEqual([]);
  });

  it('an admin with no sourceId still sees every source', async () => {
    const agent = await harness.loginAs(harness.admin);
    const text = JSON.stringify((await agent.get('/')).body);
    expect(text).toContain('Alpha-One');
    expect(text).toContain('Bravo-One');
  });
});
