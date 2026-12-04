/**
 * Route tests (#6695) — GET/PATCH /nodes/:publicKey/telemetry-subscription.
 * Real-middleware harness; only the source-manager registry is stubbed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import meshcoreRoutes from './meshcoreRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import databaseService from '../../services/database.js';
import { MAX_SUBSCRIPTIONS_PER_SOURCE } from '../../utils/meshcoreTelemetrySubscription.js';

const h = vi.hoisted(() => ({ stubs: new Map<string, Record<string, any>>() }));

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: (id: string) => h.stubs.get(id),
    getAllManagers: () => Array.from(h.stubs.values()),
  },
}));

const KEY = 'ab'.repeat(32);

function stub(sourceId: string, advType = 2) {
  return {
    sourceId,
    sourceType: 'meshcore' as const,
    isReceiveOnly: () => false,
    canTransmit: () => true,
    isConnected: () => true,
    getContact: () => ({ advType }),
  };
}

describe('MeshCore telemetry-subscription routes (#6695)', () => {
  let harness: RouteTestHarness;
  const url = (sid: string, key = KEY) => `/sources/${sid}/meshcore/nodes/${key}/telemetry-subscription`;

  beforeEach(async () => {
    h.stubs.clear();
    h.stubs.set('rt-source-a', stub('rt-source-a'));
    h.stubs.set('rt-source-b', stub('rt-source-b'));
    harness = await createRouteTestApp({ mount: (app) => app.use('/sources/:id/meshcore', meshcoreRoutes) });
    await databaseService.meshcoreTelemetrySubscriptions.deleteBySourceId(harness.sourceA);
    await databaseService.meshcoreTelemetrySubscriptions.deleteBySourceId(harness.sourceB);
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('GET needs nodes:read on this source and returns defaults', async () => {
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceB);
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.get(url(harness.sourceA))).status).toBe(403);

    const res = await agent.get(url(harness.sourceB));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      enabled: false, voltageDelta: 0.1, temperatureDelta: 1, active: false,
      enabledCount: 0, maxPerSource: MAX_SUBSCRIPTIONS_PER_SOURCE,
    });
  });

  it('PATCH needs configuration:write on this source', async () => {
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceB);
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.patch(url(harness.sourceA)).send({ enabled: true })).status).toBe(403);
    expect(await databaseService.meshcoreTelemetrySubscriptions.get(harness.sourceA, KEY)).toBeNull();
  });

  it('enables, stores deltas, and keeps sources apart', async () => {
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.patch(url(harness.sourceA)).send({ enabled: true, voltageDelta: 0.2 });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ enabled: true, voltageDelta: 0.2, temperatureDelta: 1, enabledCount: 1 });
    const row = await databaseService.meshcoreTelemetrySubscriptions.get(harness.sourceA, KEY);
    expect(row?.deltasChangedAt).not.toBeNull();
    expect(await databaseService.meshcoreTelemetrySubscriptions.get(harness.sourceB, KEY)).toBeNull();
  });

  it('rejects deltas below the floor', async () => {
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const v = await agent.patch(url(harness.sourceA)).send({ voltageDelta: 0.01 });
    expect(v.status).toBe(400);
    const t = await agent.patch(url(harness.sourceA)).send({ temperatureDelta: 0.1 });
    expect(t.status).toBe(400);
    expect((await agent.patch(url(harness.sourceA)).send({})).status).toBe(400);
  });

  it('refuses nodes that are not repeaters or sensors', async () => {
    h.stubs.set(harness.sourceA, stub(harness.sourceA, 1));
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    const res = await (await harness.loginAs(harness.limited)).patch(url(harness.sourceA)).send({ enabled: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NOT_SUBSCRIBABLE');
  });

  it('caps enabled subscriptions per source', async () => {
    const repo = databaseService.meshcoreTelemetrySubscriptions;
    for (let i = 0; i < MAX_SUBSCRIPTIONS_PER_SOURCE; i++) {
      await repo.put(harness.sourceA, i.toString(16).padStart(2, '0').repeat(32), { enabled: true }, { voltageDelta: 0.1, temperatureDelta: 1 });
    }
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.patch(url(harness.sourceA)).send({ enabled: true });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SUBSCRIPTION_LIMIT');
    // The other source is unaffected.
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceB);
    expect((await agent.patch(url(harness.sourceB)).send({ enabled: true })).status).toBe(200);
  });

  it('disabling clears the live state', async () => {
    const repo = databaseService.meshcoreTelemetrySubscriptions;
    await repo.put(harness.sourceA, KEY, { enabled: true, pushTag: 77, expiresAt: Date.now() + 3_000_000 }, { voltageDelta: 0.1, temperatureDelta: 1 });
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    const res = await (await harness.loginAs(harness.limited)).patch(url(harness.sourceA)).send({ enabled: false });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ enabled: false, active: false, expiresAt: null });
    expect((await repo.get(harness.sourceA, KEY))?.pushTag).toBeNull();
  });
});
