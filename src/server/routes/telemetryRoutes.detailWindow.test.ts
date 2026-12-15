/**
 * GET /telemetry/:nodeId with `start`/`end` — the per-panel detail window
 * (#6598). Real-middleware harness: real session, auth and SQLite queries.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import telemetryRoutes from './telemetryRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { ALL_SOURCES } from '../../db/repositories/index.js';
import { computeDetailIntervalMinutes, TELEMETRY_DETAIL_RAW_CAP } from '../../utils/telemetryAveraging.js';

const NODE_ID = '!a1b2c3d4';
const NODE_NUM = 0xa1b2c3d4;
const MINUTE = 60_000;

describe('GET /telemetry/:nodeId detail window (#6598)', () => {
  let harness: RouteTestHarness;
  // Whole minutes, an hour back, so test rows never land in the future.
  const base = Math.floor((Date.now() - 60 * MINUTE) / MINUTE) * MINUTE;

  const seed = async (sourceId: string, type: string, offsetsMs: number[], value = 10) => {
    let packetId = 5000 + Math.floor(Math.random() * 100000);
    for (const [i, off] of offsetsMs.entries()) {
      await harness.db.telemetry.insertTelemetry(
        {
          nodeId: NODE_ID,
          nodeNum: NODE_NUM,
          telemetryType: type,
          timestamp: base + off,
          value: value + i,
          createdAt: base + off,
          packetId: packetId++,
        },
        sourceId,
      );
    }
  };

  const url = (q: string) => `/telemetry/${encodeURIComponent(NODE_ID)}?sourceId=${harness.sourceA}&${q}`;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', telemetryRoutes) });
  });

  afterEach(async () => {
    await harness.db.telemetry.deleteTelemetryByNode(NODE_NUM, ALL_SOURCES);
    await harness.cleanup();
  });

  it('returns raw rows (sub-minute, un-averaged) inside the window only', async () => {
    // Three samples 10 s apart would collapse into one 1-minute bucket.
    await seed(harness.sourceA, 'voltage', [0, 10_000, 20_000, 30 * MINUTE]);
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(url(`start=${base}&end=${base + 20_000}&types=voltage`));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.bucketMinutes).toBe(0);
    const ts = res.body.data.points.map((p: { timestamp: number }) => p.timestamp).sort();
    expect(ts).toEqual([base, base + 10_000, base + 20_000]);
  });

  it('never returns another source’s rows', async () => {
    await seed(harness.sourceA, 'voltage', [0]);
    await seed(harness.sourceB, 'voltage', [5_000], 99);
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(url(`start=${base}&end=${base + MINUTE}&types=voltage`));
    expect(res.body.data.points).toHaveLength(1);
    expect(res.body.data.points[0].value).toBe(10);
  });

  it('averages the window when no type is named', async () => {
    await seed(harness.sourceA, 'voltage', [0, 10_000, 20_000]);
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(url(`start=${base}&end=${base + 2 * MINUTE}`));
    expect(res.status).toBe(200);
    expect(res.body.data.bucketMinutes).toBe(1);
    const voltage = res.body.data.points.filter((p: { telemetryType: string }) => p.telemetryType === 'voltage');
    expect(voltage).toHaveLength(1);
    expect(voltage[0].value).toBeCloseTo(11);
  });

  it('treats an empty types= as every type (#6829 custom range)', async () => {
    await seed(harness.sourceA, 'voltage', [0, 10_000]);
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(url(`start=${base}&end=${base + 2 * MINUTE}&types=`));
    expect(res.status).toBe(200);
    expect(res.body.data.points.some((p: { telemetryType: string }) => p.telemetryType === 'voltage')).toBe(true);
  });

  it('keeps a long custom range near 1000 buckets (#6829)', async () => {
    const agent = await harness.loginAs(harness.admin);
    const yearMs = 365 * 24 * 60 * MINUTE;
    const res = await agent.get(url(`start=${Date.now() - yearMs}&end=${Date.now()}`));
    expect(res.status).toBe(200);
    // One year / 1000 buckets ≈ 526 minutes each.
    expect(res.body.data.bucketMinutes).toBeGreaterThanOrEqual(Math.ceil(yearMs / MINUTE / 1000));
  });

  it('rejects a bad window', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(url(`start=${base}&end=${base - 1}`));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_RANGE');
    const tooMany = await agent.get(url(`start=${base}&end=${base + 1}&types=a,b,c,d,e`));
    expect(tooMany.status).toBe(400);
  });

  it('still answers the bare array without start/end', async () => {
    await seed(harness.sourceA, 'voltage', [0]);
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(url('hours=24'));
    expect(Array.isArray(res.body)).toBe(true);
  });
});

describe('computeDetailIntervalMinutes (#6598)', () => {
  it('keeps 1-minute buckets up to the target and grows past it', () => {
    expect(computeDetailIntervalMinutes(0)).toBe(1);
    expect(computeDetailIntervalMinutes(60 * MINUTE)).toBe(1);
    expect(computeDetailIntervalMinutes(7 * 24 * 60 * MINUTE)).toBe(11);
    expect(TELEMETRY_DETAIL_RAW_CAP).toBeGreaterThan(1000);
  });
});
