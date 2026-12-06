/**
 * Event-driven Auto Traceroute is per source (#6740).
 *
 * The queue and the known-route set live on each source's manager, and both
 * DB lookups behind them take a sourceId: picking a queued target reads the
 * node rows of that source only, and seeding the known-route set reads that
 * source's traceroutes only. A lookup on source A must never pick, or
 * suppress, a node on source B.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DatabaseService } from './database.js';
import { TracerouteEventTrigger } from '../server/services/tracerouteEventTrigger.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

const SOURCE_A = 'source-a';
const SOURCE_B = 'source-b';
const LOCAL = 999999;
const SHARED = 111; // heard on both sources
const ONLY_B = 222; // heard on B only
const HOUR_MS = 60 * 60 * 1000;

function seedSource(db: any, id: string) {
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO sources (id, name, type, config, enabled, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, id, 'meshtastic', '{}', 1, now, now);
}

function insertNode(db: any, nodeNum: number, sourceId: string, lastTracerouteRequest: number | null = null) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO nodes (
      nodeNum, nodeId, longName, shortName, hwModel, lastHeard, hopsAway,
      lastTracerouteRequest, createdAt, updatedAt, sourceId
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    nodeNum,
    `!${nodeNum.toString(16).padStart(8, '0')}`,
    `Node ${nodeNum}`,
    'T',
    0,
    Math.floor(now / 1000),
    2,
    lastTracerouteRequest,
    now,
    now,
    sourceId,
  );
}

describe('Event-driven Auto Traceroute — per-source isolation (#6740)', () => {
  let dbService: DatabaseService;
  let testDbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshmonitor-tr-event-'));
    testDbPath = path.join(tmpDir, 'test.db');
    process.env.DATABASE_PATH = testDbPath;
    dbService = new DatabaseService();
    seedSource(dbService.db, SOURCE_A);
    seedSource(dbService.db, SOURCE_B);
    for (const src of [SOURCE_A, SOURCE_B]) insertNode(dbService.db, LOCAL, src);
  });

  afterEach(() => {
    if (dbService && dbService.db) dbService.db.close();
    if (testDbPath && fs.existsSync(testDbPath)) {
      fs.rmSync(path.dirname(testDbPath), { recursive: true, force: true });
    }
    delete process.env.DATABASE_PATH;
  });

  it('a cooldown on source A does not suppress the same node on source B', async () => {
    insertNode(dbService.db, SHARED, SOURCE_A, Date.now() - 1 * HOUR_MS); // traced 1 h ago on A
    insertNode(dbService.db, SHARED, SOURCE_B, null);

    const onA = await dbService.selectQueuedTracerouteTargetAsync(LOCAL, SOURCE_A, [SHARED], 3);
    const onB = await dbService.selectQueuedTracerouteTargetAsync(LOCAL, SOURCE_B, [SHARED], 3);

    expect(onA.node).toBeNull();
    expect(onA.ineligible).toEqual([SHARED]);
    expect(onB.node?.nodeNum).toBe(SHARED);
    expect(onB.node?.sourceId).toBe(SOURCE_B);
  });

  it('a queue lookup on source A never picks a node heard only on source B', async () => {
    insertNode(dbService.db, ONLY_B, SOURCE_B, null);

    const onA = await dbService.selectQueuedTracerouteTargetAsync(LOCAL, SOURCE_A, [ONLY_B], 3);
    const onB = await dbService.selectQueuedTracerouteTargetAsync(LOCAL, SOURCE_B, [ONLY_B], 3);

    expect(onA.node).toBeNull();
    expect(onB.node?.nodeNum).toBe(ONLY_B);
  });

  it('the known-route set seeds from this source only', async () => {
    insertNode(dbService.db, SHARED, SOURCE_A);
    insertNode(dbService.db, SHARED, SOURCE_B);
    const now = Date.now();
    await dbService.traceroutes.insertTraceroute({
      fromNodeNum: LOCAL,
      toNodeNum: SHARED,
      fromNodeId: `!${LOCAL.toString(16).padStart(8, '0')}`,
      toNodeId: `!${SHARED.toString(16).padStart(8, '0')}`,
      route: '[]',
      routeBack: '[]',
      snrTowards: '[]',
      snrBack: '[]',
      timestamp: now,
      createdAt: now,
    } as any, SOURCE_A);

    expect(await dbService.traceroutes.getNodeNumsWithRoute(LOCAL, SOURCE_A)).toEqual([SHARED]);
    expect(await dbService.traceroutes.getNodeNumsWithRoute(LOCAL, SOURCE_B)).toEqual([]);

    // Two managers' triggers: the route on A does not hide SHARED on B.
    const triggerA = new TracerouteEventTrigger();
    const triggerB = new TracerouteEventTrigger();
    triggerA.seedRouteKnown(await dbService.traceroutes.getNodeNumsWithRoute(LOCAL, SOURCE_A), true);
    triggerB.seedRouteKnown(await dbService.traceroutes.getNodeNumsWithRoute(LOCAL, SOURCE_B), true);
    const packet = { fromNum: SHARED, localNodeNum: LOCAL, messageHops: 2, viaMqtt: false, live: true, isTraceroute: false };
    expect(triggerA.observe(packet)).toBeNull();
    expect(triggerB.observe(packet)).toBe('queued: no route');
    expect(triggerA.size).toBe(0);
  });

  it('a pending run with no route does not count as a known route', async () => {
    insertNode(dbService.db, SHARED, SOURCE_A);
    const now = Date.now();
    await dbService.traceroutes.insertTraceroute({
      fromNodeNum: LOCAL,
      toNodeNum: SHARED,
      fromNodeId: `!${LOCAL.toString(16).padStart(8, '0')}`,
      toNodeId: `!${SHARED.toString(16).padStart(8, '0')}`,
      route: null,
      timestamp: now,
      createdAt: now,
    } as any, SOURCE_A);

    expect(await dbService.traceroutes.getNodeNumsWithRoute(LOCAL, SOURCE_A)).toEqual([]);
  });
});
