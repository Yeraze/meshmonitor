/**
 * MeshCore neighbour SNR history (#6948) on the real route harness: the
 * history route and the telemetry window adapter both need `nodes:read` on
 * the source itself.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import contactsRoutes from './meshcoreContactsRoutes.js';
import telemetryRoutes from './telemetryRoutes.js';
import { neighborSnrType } from '../../utils/meshcoreNeighborSnr.js';

const REP = 'a'.repeat(64);
const N1 = 'b'.repeat(64);

describe('MeshCore neighbour SNR history (#6948)', () => {
  let harness: RouteTestHarness;
  const url = (sourceId: string, q = `?publicKey=${REP}`) => `/api/sources/${sourceId}/meshcore/neighbor-snr${q}`;
  const windowUrl = (sourceId: string) =>
    `/api/telemetry/${REP}?sourceId=${sourceId}&start=${Date.now() - 3_600_000}&end=${Date.now()}&types=${neighborSnrType(N1)}`;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app: express.Express) => {
        app.use('/api/sources/:id/meshcore', contactsRoutes);
        app.use('/api', telemetryRoutes);
      },
    });
    const now = Date.now();
    const store = harness.db.meshcoreNeighborSnr;
    await store.insertReadings(harness.sourceA, REP, [{ neighborPublicKey: N1, snr: 5, lastHeardSecs: 60 }], now - 120_000);
    await store.insertReadings(harness.sourceA, REP, [{ neighborPublicKey: N1, snr: -3, lastHeardSecs: 90 }], now - 60_000);
    await store.insertReadings(harness.sourceB, REP, [{ neighborPublicKey: N1, snr: 40, lastHeardSecs: 1 }], now - 60_000);
    await harness.db.meshcore.upsertNode({ publicKey: N1, name: 'Hilltop' }, harness.sourceA);
  });

  afterEach(async () => {
    await harness.db.meshcoreNeighborSnr.deleteBySourceId(harness.sourceA);
    await harness.db.meshcoreNeighborSnr.deleteBySourceId(harness.sourceB);
    await harness.cleanup();
  });

  it('needs nodes:read on THIS source and never mixes sources', async () => {
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceB);
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.get(url(harness.sourceA))).status).toBe(403);
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    const res = await agent.get(url(harness.sourceA));
    expect(res.status).toBe(200);
    expect(res.body.data.links).toHaveLength(1);
    expect(res.body.data.links[0]).toMatchObject({ neighborPublicKey: N1, neighborName: 'Hilltop', count: 2, minSnr: -3, maxSnr: 5, avgSnr: 1 });
  });

  it('validates publicKey and hours', async () => {
    const admin = await harness.loginAs(harness.admin);
    expect((await admin.get(url(harness.sourceA, ''))).body.code).toBe('INVALID_PUBLIC_KEY');
    expect((await admin.get(url(harness.sourceA, `?publicKey=${REP}&hours=0`))).body.code).toBe('INVALID_HOURS');
    expect((await admin.get(url(harness.sourceA, `?publicKey=${REP}&hours=99999`))).body.code).toBe('INVALID_HOURS');
  });

  it('serves one link through the telemetry window route as raw samples', async () => {
    const admin = await harness.loginAs(harness.admin);
    const res = await admin.get(windowUrl(harness.sourceA));
    expect(res.status).toBe(200);
    expect(res.body.data.neighborName).toBe('Hilltop');
    expect(res.body.data.points.map((p: { value: number; unit: string }) => [p.value, p.unit])).toEqual([[5, 'dB'], [-3, 'dB']]);
  });

  it('the telemetry window route refuses a link without nodes:read, even with the telemetry grants', async () => {
    await harness.grant(harness.limited.id, 'info', 'read');
    await harness.grant(harness.limited.id, 'nodes', 'viewOnMap', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    // The same caller may read this node's ordinary telemetry window...
    const plain = windowUrl(harness.sourceA).replace(/types=.*/, 'types=mc_battery_volts');
    expect((await agent.get(plain)).status).toBe(200);
    // ...but not its neighbours.
    expect((await agent.get(windowUrl(harness.sourceA))).status).toBe(403);
    await harness.revokeAll(harness.limited.id);
    await harness.grant(harness.limited.id, 'info', 'read');
    await harness.db.auth.createPermission({
      userId: harness.limited.id, resource: 'nodes', canRead: true, canWrite: false, canViewOnMap: true,
      sourceId: harness.sourceA, grantedAt: Date.now(), grantedBy: null,
    });
    expect((await agent.get(windowUrl(harness.sourceA))).status).toBe(200);
  });
});
