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
});
