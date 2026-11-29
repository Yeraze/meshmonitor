/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/telemetry/query (#6599).
 *
 * The Dashboard Add Widget "query this node" cascade: 3 direct tries on the
 * known path, a path reset, then 1 flood, all under ONE manual mesh-TX slot.
 * Real auth + permission rows (route harness), the real router and the real
 * ManualMeshTxQueue; only the manager's radio calls and the scheduler's
 * request are stubs. Time is injected so the 60 s floor costs nothing. No RF.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

const registry = vi.hoisted(() => ({ managers: new Map<string, unknown>() }));
const scheduler = vi.hoisted(() => ({
  current: null as null | { requestTelemetryForNode: ReturnType<typeof vi.fn> },
}));

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: (id: string) => registry.managers.get(id),
    getAllManagers: () => [...registry.managers.values()],
  },
}));
vi.mock('../meshtasticManager.js', () => ({ fallbackManager: {} }));
vi.mock('../messageQueueService.js', () => ({ messageQueueService: {} }));
vi.mock('../middleware/rateLimiters.js', async (orig) => {
  const actual = await orig<typeof import('../middleware/rateLimiters.js')>();
  return { ...actual, meshcoreDeviceLimiter: (_q: unknown, _r: unknown, next: () => void) => next() };
});
vi.mock('../services/meshcoreRemoteTelemetryScheduler.js', async (orig) => {
  const actual = await orig<typeof import('../services/meshcoreRemoteTelemetryScheduler.js')>();
  return { ...actual, getMeshCoreRemoteTelemetryScheduler: () => scheduler.current };
});
vi.mock('./meshRequestRoutes.js', () => ({ default: {}, requestMeshtasticTelemetry: vi.fn() }));

import databaseService from '../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import meshcoreRoutes from './meshcoreRoutes.js';
import { MeshCoreDeviceType } from '../meshcoreManager.js';
import { ManualMeshTxQueue } from '../services/meshcoreManualTxQueue.js';

const SRC_A = 'q6599-a';
const SRC_B = 'q6599-b';
const PK = 'ab'.repeat(32);

const clock = { offset: 0, sleepers: [] as Array<(ok: boolean) => void> };
const now = () => Date.now() + clock.offset;
const parkedSleep = (_ms: number, signal?: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal?.aborted) return resolve(false);
    clock.sleepers.push(resolve);
  });

const makeStub = (contact: Record<string, unknown> | undefined) => {
  const s: Record<string, any> = { sourceType: 'meshcore', last: 0, connected: true, contact };
  s.isReceiveOnly = vi.fn(() => false);
  s.isConnected = vi.fn(() => s.connected);
  s.canTransmit = vi.fn(() => true);
  s.getConnectionStatus = vi.fn(() => ({ connected: true, deviceType: MeshCoreDeviceType.COMPANION, config: null }));
  s.getContact = vi.fn(() => s.contact);
  s.getLastMeshTxAt = vi.fn(() => s.last as number);
  s.recordMeshTx = vi.fn((w?: number) => { s.last = w ?? now(); });
  s.resetContactPath = vi.fn(async () => {
    s.contact = { ...s.contact, pathLen: null, outPath: null };
    return true;
  });
  const q = new ManualMeshTxQueue(
    { getLastMeshTxAt: () => s.getLastMeshTxAt(), recordMeshTx: (w) => s.recordMeshTx(w) },
    { now, sleep: parkedSleep },
  );
  s.waitForManualMeshTxSlot = (o: Parameters<ManualMeshTxQueue['waitForSlot']>[0]) => q.waitForSlot(o);
  s.tryClaimMeshTxSlot = (n?: number, f?: number) => q.tryClaim(n, f);
  s.getManualMeshTxStatus = (k: string, r: string) => q.status(k, r);
  s.hasManualMeshReservation = () => q.isHeld();
  return s;
};

describe('POST /nodes/:publicKey/telemetry/query (#6599)', () => {
  let h: RouteTestHarness;
  let stubA: ReturnType<typeof makeStub>;
  let adminTok: string;
  let limitedTok: string;
  let markTel: ReturnType<typeof vi.spyOn>;

  const post = (src: string, tok: string, body: object = {}) =>
    request(h.app)
      .post(`/api/sources/${src}/meshcore/nodes/${PK}/telemetry/query`)
      .set('Authorization', `Bearer ${tok}`)
      .send(body);

  beforeEach(async () => {
    clock.offset = 0;
    clock.sleepers = [];
    registry.managers.clear();
    scheduler.current = { requestTelemetryForNode: vi.fn(async () => ({ written: 0, sources: [] })) };
    h = await createRouteTestApp({ mount: (app) => app.use('/api/sources/:id/meshcore', meshcoreRoutes) });
    for (const id of [SRC_A, SRC_B]) {
      await databaseService.sources.deleteSource(id).catch(() => {});
      await databaseService.sources.createSource({ id, name: id, type: 'meshcore', config: {}, enabled: true });
    }
    stubA = makeStub({ publicKey: PK, advType: 1, pathLen: 2, outPath: 'aa,bb' });
    registry.managers.set(SRC_A, stubA);
    registry.managers.set(SRC_B, makeStub({ publicKey: PK, advType: 1, pathLen: 2 }));
    adminTok = await h.tokenFor(h.admin);
    limitedTok = await h.tokenFor(h.limited);
    markTel = vi.spyOn(databaseService.meshcore, 'markTelemetryRequested').mockResolvedValue(undefined as never);
  });

  afterEach(async () => {
    clock.sleepers.splice(0).forEach((w) => w(false));
    vi.restoreAllMocks();
    for (const id of [SRC_A, SRC_B]) await databaseService.sources.deleteSource(id).catch(() => {});
    await h.cleanup();
  });

  it('no answer: 3 direct tries, a path reset, then 1 flood, under one slot', async () => {
    const res = await post(SRC_A, adminTok).expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.written).toBe(0);
    expect(res.body.data.attempts.map((a: { route: string }) => a.route)).toEqual(['direct', 'direct', 'direct', 'flood']);
    expect(res.body.data.pathReset).toBe(true);
    expect(scheduler.current!.requestTelemetryForNode).toHaveBeenCalledTimes(4);
    expect(stubA.resetContactPath).toHaveBeenCalledTimes(1);
    // The reset came after the third direct try and before the flood.
    const resetOrder = stubA.resetContactPath.mock.invocationCallOrder[0];
    const tries = scheduler.current!.requestTelemetryForNode.mock.invocationCallOrder;
    expect(tries[2]).toBeLessThan(resetOrder);
    expect(tries[3]).toBeGreaterThan(resetOrder);
    // One slot: the grant stamps the floor once, each later try re-stamps it.
    expect(stubA.recordMeshTx).toHaveBeenCalledTimes(4);
    expect(markTel).toHaveBeenCalledTimes(1);
  });

  it('companion gets an LPP request; a repeater gets status', async () => {
    await post(SRC_A, adminTok).expect(200);
    expect(scheduler.current!.requestTelemetryForNode).toHaveBeenCalledWith(
      stubA, expect.objectContaining({ publicKey: PK }), { includeStatus: false, includeLpp: true },
    );
    scheduler.current!.requestTelemetryForNode.mockClear();
    stubA.contact = { publicKey: PK, advType: 2, pathLen: 1 };
    clock.offset += 61_000;
    const res = await post(SRC_A, adminTok).expect(200);
    expect(res.body.data.type).toBe('status');
    expect(scheduler.current!.requestTelemetryForNode).toHaveBeenCalledWith(
      stubA, expect.anything(), { includeStatus: true, includeLpp: false },
    );
  });

  it('stops at the first answer and keeps the path', async () => {
    scheduler.current!.requestTelemetryForNode
      .mockResolvedValueOnce({ written: 0, sources: [] })
      .mockResolvedValueOnce({ written: 4, sources: ['lpp:4'] });
    const res = await post(SRC_A, adminTok).expect(200);
    expect(res.body.data).toMatchObject({ written: 4, sources: ['lpp:4'], pathReset: false });
    expect(scheduler.current!.requestTelemetryForNode).toHaveBeenCalledTimes(2);
    expect(stubA.resetContactPath).not.toHaveBeenCalled();
  });

  it('no known path: one flood only, no reset', async () => {
    stubA.contact = { publicKey: PK, advType: 1, pathLen: -1 };
    const res = await post(SRC_A, adminTok).expect(200);
    expect(res.body.data.attempts).toEqual([{ route: 'flood', written: 0 }]);
    expect(scheduler.current!.requestTelemetryForNode).toHaveBeenCalledTimes(1);
    expect(stubA.resetContactPath).not.toHaveBeenCalled();
  });

  it('a second cascade inside the 60 s floor sends nothing at once (wait:false is not offered; it queues)', async () => {
    await post(SRC_A, adminTok).expect(200);
    const sentAfterFirst = scheduler.current!.requestTelemetryForNode.mock.calls.length;
    const pending = post(SRC_A, adminTok);
    // Give the second request time to reach the queue: still no new send.
    await new Promise((r) => setTimeout(r, 50));
    expect(scheduler.current!.requestTelemetryForNode.mock.calls.length).toBe(sentAfterFirst);
    clock.offset += 61_000;
    clock.sleepers.splice(0).forEach((w) => w(true));
    expect((await pending).status).toBe(200);
  });

  it('per-source permission: nodes:read on a different source is refused, nothing sent', async () => {
    await h.grant(h.limited.id, 'nodes', 'read', SRC_B);
    await post(SRC_A, limitedTok).expect(403);
    expect(scheduler.current!.requestTelemetryForNode).not.toHaveBeenCalled();
  });

  it('rejects a malformed public key', async () => {
    const res = await request(h.app)
      .post(`/api/sources/${SRC_A}/meshcore/nodes/nothex/telemetry/query`)
      .set('Authorization', `Bearer ${adminTok}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_INPUT');
  });
});
