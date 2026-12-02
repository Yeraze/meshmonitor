/**
 * Solar analysis source scoping (#6648).
 *
 * `/solar-nodes` and `/solar-forecast` passed `undefined` to the telemetry
 * query when the caller's permitted source set was empty, which drops the
 * source filter: a caller with no grant (or `?sources=bogus`) got every
 * source's battery telemetry. An empty set must mean an empty result.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import analysisRoutes from './analysisRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const NODE_A = 0x0a0a0a01;
const NODE_B = 0x0b0b0b01;

describe('analysisRoutes — solar source scoping (#6648)', () => {
  let harness: RouteTestHarness;

  async function seed(nodeNum: number, sourceId: string, longName: string): Promise<void> {
    const nodeId = `!${nodeNum.toString(16).padStart(8, '0')}`;
    await harness.db.nodes.upsertNode(
      { nodeNum, nodeId, longName, shortName: longName.slice(0, 4), lastHeard: Math.floor(Date.now() / 1000) },
      sourceId,
    );
    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      const ts = now - i * 3600_000;
      await harness.db.telemetry.insertTelemetry(
        { nodeId, nodeNum, telemetryType: 'batteryLevel', timestamp: ts, value: 80 - i, createdAt: ts },
        sourceId,
      );
    }
  }

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', analysisRoutes) });
    await seed(NODE_A, harness.sourceA, 'AlphaSolar');
    await seed(NODE_B, harness.sourceB, 'BravoSolar');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.db.telemetry.deleteTelemetryByNode(NODE_A, harness.sourceA);
    await harness.db.telemetry.deleteTelemetryByNode(NODE_B, harness.sourceB);
    await harness.cleanup();
  });

  const analyzed = (body: { analyzed_nodes?: Array<{ node_num: number }> }) =>
    (body.analyzed_nodes ?? []).map((n) => n.node_num);

  it('a user granted only source A sees only A in /solar-nodes', async () => {
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/solar-nodes');
    expect(res.status).toBe(200);
    expect(analyzed(res.body)).toContain(NODE_A);
    expect(analyzed(res.body)).not.toContain(NODE_B);
  });

  it('a user with no permitted source gets no telemetry from /solar-nodes', async () => {
    await harness.revokeAll(harness.limited.id);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/solar-nodes');
    expect(res.status).toBe(200);
    expect(analyzed(res.body)).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain('BravoSolar');
  });

  it('?sources= naming only unpermitted sources returns nothing, not everything', async () => {
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`/solar-nodes?sources=${harness.sourceB},bogus`);
    expect(res.status).toBe(200);
    expect(analyzed(res.body)).toEqual([]);
  });

  it.each(['/solar-nodes', '/solar-forecast'])('%s never queries telemetry without a source filter', async (url) => {
    const spy = vi.spyOn(harness.db.telemetry, 'getTelemetryByTypesSince');
    await harness.revokeAll(harness.limited.id);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`${url}?sources=bogus`);
    expect(res.status).toBe(200);
    for (const call of spy.mock.calls) {
      const sourceIds = call[2];
      expect(Array.isArray(sourceIds) && sourceIds.length > 0).toBe(true);
    }
  });
});
