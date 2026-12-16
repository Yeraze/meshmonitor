/**
 * #6800 — lookup-only MQTT bridge config on the source routes: validation on
 * create, and the top-level `lookupOnly` flag on GET /api/sources that every
 * viewer receives (config itself may be withheld).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import sourceRoutes from './sourceRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn().mockReturnValue(null),
    startManager: vi.fn(),
    stopManager: vi.fn(),
    addManager: vi.fn(),
    removeManager: vi.fn(),
    getAllManagers: vi.fn().mockReturnValue([]),
    on: vi.fn(),
    off: vi.fn(),
  },
}));

const bridge = (extra: Record<string, unknown>) => ({
  name: 'CA feed',
  type: 'mqtt_bridge',
  enabled: false,
  config: { upstream: { url: 'mqtt://example.invalid:1883' }, subscriptions: ['msh/CA/#'], ...extra },
});

describe('sourceRoutes — lookup-only MQTT bridges (#6800)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', sourceRoutes) });
  });
  afterEach(async () => {
    await harness.cleanup();
  });

  it('rejects a lookup-only bridge with a parent broker', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/').send(bridge({ lookupOnly: true, brokerSourceId: harness.sourceA }));
    expect(res.status).toBe(400);
  });

  it('rejects a retention outside 1–30 days', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/').send(bridge({ lookupOnly: true, lookupRetentionDays: 31 }));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_LOOKUP_ONLY_CONFIG');
  });

  it('validates the merged config on update: lookup-only with a kept parent broker is refused', async () => {
    await harness.db.sources.createSource({
      id: 'broker-1', name: 'Broker', type: 'mqtt_broker', enabled: false,
      config: { listener: { port: 18831 }, auth: { username: 'u', password: 'p' }, gateway: { nodeNum: 1, nodeId: '!00000001' } },
    });
    const stored = {
      upstream: { url: 'mqtt://example.invalid:1883' },
      subscriptions: ['msh/CA/#'],
      brokerSourceId: 'broker-1',
    };
    await harness.db.sources.createSource({ id: 'bridge-1', name: 'Bridge', type: 'mqtt_bridge', enabled: false, config: stored });
    const agent = await harness.loginAs(harness.admin);

    const kept = await agent.put('/bridge-1').send({ config: { ...stored, lookupOnly: true } });
    expect(kept.status).toBe(400);
    expect(kept.body.code).toBe('INVALID_LOOKUP_ONLY_CONFIG');
    expect((await harness.db.sources.getSource('bridge-1'))?.config.lookupOnly).toBeUndefined();

    // Dropping the parent broker in the same save is what the form sends.
    const { brokerSourceId: _drop, ...standalone } = stored;
    void _drop;
    const ok = await agent.put('/bridge-1').send({ config: { ...standalone, lookupOnly: true } });
    expect(ok.status).toBe(200);
    const saved = (await harness.db.sources.getSource('bridge-1'))?.config;
    expect(saved?.lookupOnly).toBe(true);
    expect(saved?.brokerSourceId).toBeUndefined();

    await harness.db.sources.deleteSource('bridge-1');
    await harness.db.sources.deleteSource('broker-1');
  });

  it('flags a lookup-only source on the public list, outside config', async () => {
    await harness.db.sources.createSource({
      id: 'lookup-1',
      name: 'CA feed',
      type: 'mqtt_bridge',
      config: { upstream: { url: 'mqtt://example.invalid' }, subscriptions: ['msh/CA/#'], lookupOnly: true },
      enabled: false,
    });
    const anon = await harness.loginAs(null);
    const res = await anon.get('/');
    expect(res.status).toBe(200);
    const row = (res.body as Array<{ id: string; lookupOnly?: boolean }>).find((s) => s.id === 'lookup-1');
    expect(row?.lookupOnly).toBe(true);
    const other = (res.body as Array<{ id: string; lookupOnly?: boolean }>).find((s) => s.id === harness.sourceA);
    expect(other?.lookupOnly).toBe(false);
    await harness.db.sources.deleteSource('lookup-1');
  });

  it('counts a lookup-only source as active over 24 h, other sources over 2 h (#6842)', async () => {
    const config = { upstream: { url: 'mqtt://example.invalid' }, subscriptions: ['msh/CA/#'] };
    await harness.db.sources.createSource({ id: 'lookup-status', name: 'CA feed', type: 'mqtt_bridge', config: { ...config, lookupOnly: true }, enabled: false });
    await harness.db.sources.createSource({ id: 'plain-status', name: 'Plain bridge', type: 'mqtt_bridge', config, enabled: false });
    const nowSec = Math.floor(Date.now() / 1000);
    // One node heard 5 h ago (NodeInfo cadence) and one 30 h ago, on each source.
    const seed = async (sourceId: string, base: number) => {
      await harness.db.nodes.upsertNode({ nodeNum: base + 1, nodeId: `!${(base + 1).toString(16)}`, channel: 0, lastHeard: nowSec - 5 * 3600 } as never, sourceId);
      await harness.db.nodes.upsertNode({ nodeNum: base + 2, nodeId: `!${(base + 2).toString(16)}`, channel: 0, lastHeard: nowSec - 30 * 3600 } as never, sourceId);
    };
    await seed('lookup-status', 0x68420000);
    await seed('plain-status', 0x68430000);

    const admin = await harness.loginAs(harness.admin);
    const lookup = await admin.get('/lookup-status/status');
    expect(lookup.status).toBe(200);
    expect(lookup.body).toMatchObject({ nodeCount: 2, activeNodeCount: 1 });
    const plain = await admin.get('/plain-status/status');
    expect(plain.status).toBe(200);
    expect(plain.body).toMatchObject({ nodeCount: 2, activeNodeCount: 0 });

    await harness.db.sources.deleteSource('lookup-status');
    await harness.db.sources.deleteSource('plain-status');
  });
});
