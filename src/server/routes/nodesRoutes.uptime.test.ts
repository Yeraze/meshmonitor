/**
 * GET /nodes keeps a node's last uptime past the 7-day telemetry purge
 * (#6675). Battery lives on the node row and never expired, but uptime lived
 * only in telemetry, so the Node Status widget showed battery and '-' for the
 * same node. Real session + permission checks via the route harness.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import nodesRouter from './nodesRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import databaseService from '../../services/database.js';

const NUM = 0x6675a001;
const ID = '!6675a001';
const SILENT_NUM = 0x6675a002;
const SILENT_ID = '!6675a002';
const DAY = 24 * 60 * 60 * 1000;

describe('nodesRoutes GET /nodes — uptime survives the telemetry purge (#6675)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', nodesRouter) });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  /** What an ingest writes: the node row (battery + uptime) and a telemetry sample. */
  async function ingest(sourceId: string, uptime: number, ageMs: number) {
    const at = Date.now() - ageMs;
    await databaseService.nodes.upsertNode(
      { nodeNum: NUM, nodeId: ID, longName: 'Hilltop', shortName: 'HT', channel: 0, lastHeard: Math.floor(at / 1000), batteryLevel: 77, uptimeSeconds: uptime },
      sourceId,
    );
    await databaseService.telemetry.insertTelemetry(
      { nodeId: ID, nodeNum: NUM, telemetryType: 'uptimeSeconds', timestamp: at, value: uptime, unit: 's', createdAt: at },
      sourceId,
    );
  }

  async function fetchNode(sourceId: string, id = ID) {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get(`/nodes?sourceId=${sourceId}`);
    expect(res.status).toBe(200);
    return (res.body as Array<{ user?: { id?: string }; uptimeSeconds?: number; deviceMetrics?: { uptimeSeconds?: number; batteryLevel?: number } }>)
      .find((n) => n.user?.id === id);
  }

  it('still shows the last uptime once its telemetry rows are purged', async () => {
    await ingest(harness.sourceA, 90_061, 30 * DAY);
    await databaseService.purgeOldTelemetryAsync(168, 7);
    const left = await databaseService.telemetry.getLatestTelemetryValueForAllNodes('uptimeSeconds', harness.sourceA);
    expect(left.has(ID)).toBe(false);

    const node = await fetchNode(harness.sourceA);
    expect(node?.deviceMetrics?.batteryLevel).toBe(77);
    expect(node?.deviceMetrics?.uptimeSeconds).toBe(90_061);
    expect(node?.uptimeSeconds).toBe(90_061);
  });

  it('keeps each source to its own uptime', async () => {
    await ingest(harness.sourceA, 111, 60_000);
    await ingest(harness.sourceB, 222, 60_000);
    expect((await fetchNode(harness.sourceA))?.uptimeSeconds).toBe(111);
    expect((await fetchNode(harness.sourceB))?.uptimeSeconds).toBe(222);
  });

  it('leaves uptime unset for a node that never reported one', async () => {
    await databaseService.nodes.upsertNode(
      { nodeNum: SILENT_NUM, nodeId: SILENT_ID, longName: 'Silent', shortName: 'SL', channel: 0, lastHeard: Math.floor(Date.now() / 1000), batteryLevel: 50 },
      harness.sourceA,
    );
    const node = await fetchNode(harness.sourceA, SILENT_ID);
    expect(node?.deviceMetrics?.batteryLevel).toBe(50);
    expect(node?.deviceMetrics?.uptimeSeconds).toBeUndefined();
    expect(node?.uptimeSeconds).toBeUndefined();
  });
});
