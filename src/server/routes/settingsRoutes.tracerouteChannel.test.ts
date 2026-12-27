/**
 * Traceroute channel overrides (#6954): the per-node one on
 * /api/settings/traceroute-nodes and the per-source `tracerouteChannel` setting.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import settingsRoutes from './settingsRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

let harness: RouteTestHarness;

beforeEach(async () => {
  harness = await createRouteTestApp({ mount: (app) => app.use('/api/settings', settingsRoutes) });
});

afterEach(async () => {
  for (const source of [harness.sourceA, harness.sourceB]) {
    await harness.db.autoTraceroute.setAutoTracerouteNodes([], source).catch(() => {});
    await harness.db.settings.deleteSourceSettings(source).catch(() => {});
  }
  await harness.cleanup();
});

const nodesUrl = (sourceId: string) => `/api/settings/traceroute-nodes?sourceId=${sourceId}`;
const body = (over: Record<string, unknown> = {}) => ({ enabled: true, nodeNums: [100, 200], ...over });

describe('per-node traceroute channels', () => {
  it('round-trips per source, and a save without the field keeps them', async () => {
    const agent = await harness.loginAs(harness.admin);
    expect((await agent.post(nodesUrl(harness.sourceA)).send(body({ nodeChannels: { 100: 2 } }))).status).toBe(200);
    expect((await agent.get(nodesUrl(harness.sourceA))).body.nodeChannels).toEqual({ 100: 2 });
    expect((await agent.get(nodesUrl(harness.sourceB))).body.nodeChannels).toEqual({});

    await agent.post(nodesUrl(harness.sourceA)).send(body());
    expect((await agent.get(nodesUrl(harness.sourceA))).body.nodeChannels).toEqual({ 100: 2 });
  });

  it.each([[{ 100: 8 }], [{ 100: '2' }], [{ '!00000064': 2 }], [[1]], [null]])('rejects %j', async (nodeChannels) => {
    const agent = await harness.loginAs(harness.admin);
    expect((await agent.post(nodesUrl(harness.sourceA)).send(body({ nodeChannels }))).status).toBe(400);
  });
});

describe('per-source traceroute channel', () => {
  it.each([['3', '3'], [0, '0'], ['auto', 'auto'], ['9', 'auto']])('stores %j as %s', async (sent, stored) => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post(`/api/settings?sourceId=${harness.sourceA}`).send({ tracerouteChannel: sent });
    expect(res.status).toBe(200);
    expect(await harness.db.settings.getSettingForSource(harness.sourceA, 'tracerouteChannel')).toBe(stored);
    expect(await harness.db.settings.getSettingForSource(harness.sourceB, 'tracerouteChannel')).toBeNull();
  });

  it('needs settings:write on that source', async () => {
    await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceB);
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.post(`/api/settings?sourceId=${harness.sourceA}`).send({ tracerouteChannel: '0' })).status).toBe(403);
  });
});
