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

describe('sourceRoutes — lookup-only additional brokers (#6800 Phase 2B)', () => {
  let harness: RouteTestHarness;
  const extra = (n: number) => ({ url: `mqtt://extra${n}.example.invalid:1883`, username: `user${n}`, password: `secret-pw-${n}` });
  const stored = {
    upstream: { url: 'mqtt://example.invalid:1883', password: 'primary-pw' },
    subscriptions: ['msh/CA/#'],
    lookupOnly: true,
    additionalUpstreams: [extra(1), extra(2)],
  };

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', sourceRoutes) });
    await harness.db.sources.createSource({ id: 'multi-1', name: 'Multi feed', type: 'mqtt_bridge', enabled: false, config: stored });
  });
  afterEach(async () => {
    await harness.db.sources.deleteSource('multi-1').catch(() => undefined);
    await harness.cleanup();
  });

  it('rejects more than 3 additional brokers on create and on update', async () => {
    const agent = await harness.loginAs(harness.admin);
    const created = await agent.post('/').send(bridge({ lookupOnly: true, additionalUpstreams: [extra(1), extra(2), extra(3), extra(4)] }));
    expect(created.status).toBe(400);
    expect(created.body.code).toBe('TOO_MANY_UPSTREAMS');

    const updated = await agent.put('/multi-1').send({ config: { ...stored, additionalUpstreams: [extra(1), extra(2), extra(3), extra(4)] } });
    expect(updated.status).toBe(400);
    expect(updated.body.code).toBe('TOO_MANY_UPSTREAMS');
    expect((await harness.db.sources.getSource('multi-1'))?.config.additionalUpstreams).toHaveLength(2);
  });

  it('accepts 3 and rejects a broker listed twice', async () => {
    const agent = await harness.loginAs(harness.admin);
    const ok = await agent.put('/multi-1').send({ config: { ...stored, additionalUpstreams: [extra(1), extra(2), extra(3)] } });
    expect(ok.status).toBe(200);
    const dup = await agent.put('/multi-1').send({
      config: { ...stored, additionalUpstreams: [extra(1), { url: 'mqtt://EXTRA1.example.invalid:1883' }] },
    });
    expect(dup.status).toBe(400);
    expect(dup.body.code).toBe('DUPLICATE_UPSTREAM');
    const primaryDup = await agent.put('/multi-1').send({
      config: { ...stored, additionalUpstreams: [{ url: 'example.invalid' }] },
    });
    expect(primaryDup.body.code).toBe('DUPLICATE_UPSTREAM');
  });

  it('admin save without the passwords keeps the stored ones', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.put('/multi-1').send({
      config: {
        ...stored,
        additionalUpstreams: [
          { url: extra(1).url, username: 'user1' },
          { url: extra(2).url, username: 'user2', password: '' },
        ],
      },
    });
    expect(res.status).toBe(200);
    const saved = (await harness.db.sources.getSource('multi-1'))?.config.additionalUpstreams as Array<Record<string, unknown>>;
    expect(saved.map((u) => u.password)).toEqual(['secret-pw-1', 'secret-pw-2']);
  });

  it('a stored password never follows an entry to another broker', async () => {
    const agent = await harness.loginAs(harness.admin);
    await agent.put('/multi-1').send({
      config: { ...stored, additionalUpstreams: [{ url: 'mqtt://elsewhere.example.invalid:1883', username: 'user1' }, extra(2)] },
    });
    const saved = (await harness.db.sources.getSource('multi-1'))?.config.additionalUpstreams as Array<Record<string, unknown>>;
    expect(saved[0].password).toBeUndefined();
  });

  it('an editor never receives the passwords, and saving the masked config keeps them', async () => {
    await harness.grant(harness.limited.id, 'sources', 'read');
    await harness.grant(harness.limited.id, 'sources', 'write');
    const agent = await harness.loginAs(harness.limited);
    const list = await agent.get('/');
    const row = (list.body as Array<{ id: string; config: Record<string, any>; maskedConfigFields?: string[] }>)
      .find((r) => r.id === 'multi-1')!;
    expect(JSON.stringify(row)).not.toContain('secret-pw');
    expect(row.config.additionalUpstreams).toEqual([
      { url: extra(1).url, username: 'user1' },
      { url: extra(2).url, username: 'user2' },
    ]);
    expect(row.maskedConfigFields).toEqual(expect.arrayContaining(['additionalUpstreams.0.password', 'additionalUpstreams.1.password']));

    const res = await agent.put('/multi-1').send({ config: row.config });
    expect(res.status).toBe(200);
    const saved = (await harness.db.sources.getSource('multi-1'))?.config.additionalUpstreams as Array<Record<string, unknown>>;
    expect(saved.map((u) => u.password)).toEqual(['secret-pw-1', 'secret-pw-2']);
  });

  it('a viewer and an anonymous caller never see the extra brokers', async () => {
    await harness.grant(harness.limited.id, 'sources', 'read');
    for (const agent of [await harness.loginAs(harness.limited), await harness.loginAs(null)]) {
      const list = await agent.get('/');
      const row = (list.body as Array<{ id: string; config?: Record<string, unknown> }>).find((r) => r.id === 'multi-1');
      expect(JSON.stringify(row ?? {})).not.toContain('extra1');
    }
  });
});

