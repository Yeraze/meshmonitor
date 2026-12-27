/**
 * Multi-Database AutoTraceroute Repository Tests
 *
 * Validates AutoTracerouteRepository against SQLite, PostgreSQL, and MySQL backends
 * using the shared test factory from test-utils.ts.
 *
 * SQLite: always runs (in-memory)
 * PostgreSQL: requires test container on port 5433 (skipped if unavailable)
 * MySQL: requires test container on port 3307 (skipped if unavailable)
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, beforeAll } from 'vitest';
import { AutoTracerouteRepository } from './autoTraceroute.js';
import {
  TestBackend,
  createPostgresBackend,
  createMysqlBackend,
  clearTable,
  postgresAvailable,
  mysqlAvailable,
} from './test-utils.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';


const POSTGRES_CREATE = `
  DROP TABLE IF EXISTS auto_traceroute_nodes CASCADE;
  CREATE TABLE auto_traceroute_nodes (
    id SERIAL PRIMARY KEY,
    "nodeNum" BIGINT NOT NULL,
    enabled BOOLEAN DEFAULT true,
    "createdAt" BIGINT NOT NULL,
    "sourceId" TEXT,
    channel INTEGER,
    UNIQUE("nodeNum", "sourceId")
  );
  DROP TABLE IF EXISTS auto_traceroute_log CASCADE;
  CREATE TABLE auto_traceroute_log (
    id SERIAL PRIMARY KEY, timestamp BIGINT NOT NULL, to_node_num BIGINT NOT NULL, to_node_name TEXT,
    success INTEGER, created_at BIGINT, "sourceId" TEXT, reason TEXT, channel INTEGER
  );
  DROP TABLE IF EXISTS traceroutes CASCADE;
  CREATE TABLE traceroutes (
    id SERIAL PRIMARY KEY, "fromNodeNum" BIGINT NOT NULL, "toNodeNum" BIGINT NOT NULL,
    "fromNodeId" TEXT NOT NULL, "toNodeId" TEXT NOT NULL, route TEXT,
    timestamp BIGINT NOT NULL, "createdAt" BIGINT NOT NULL, "sourceId" TEXT
  )
`;

const MYSQL_CREATE = `
  DROP TABLE IF EXISTS auto_traceroute_nodes;
  CREATE TABLE auto_traceroute_nodes (
    id SERIAL PRIMARY KEY,
    nodeNum BIGINT NOT NULL,
    enabled BOOLEAN DEFAULT true,
    createdAt BIGINT NOT NULL,
    sourceId VARCHAR(64),
    channel INT,
    UNIQUE(nodeNum, sourceId)
  );
  DROP TABLE IF EXISTS auto_traceroute_log;
  CREATE TABLE auto_traceroute_log (
    id SERIAL PRIMARY KEY, timestamp BIGINT NOT NULL, to_node_num BIGINT NOT NULL, to_node_name TEXT,
    success INT, created_at BIGINT, sourceId VARCHAR(64), reason VARCHAR(64), channel INT
  );
  DROP TABLE IF EXISTS traceroutes;
  CREATE TABLE traceroutes (
    id SERIAL PRIMARY KEY, fromNodeNum BIGINT NOT NULL, toNodeNum BIGINT NOT NULL,
    fromNodeId VARCHAR(32) NOT NULL, toNodeId VARCHAR(32) NOT NULL, route TEXT,
    timestamp BIGINT NOT NULL, createdAt BIGINT NOT NULL, sourceId VARCHAR(64)
  )
`;

const ALL_TABLES = ['auto_traceroute_nodes', 'auto_traceroute_log', 'traceroutes'];

/**
 * Shared test suite that runs against any backend.
 */
function runAutoTracerouteTests(getBackend: () => TestBackend) {
  let repo: AutoTracerouteRepository;

  beforeEach(async () => {
    const backend = getBackend();
    if (!backend.available) return;
    repo = new AutoTracerouteRepository(backend.drizzleDb, backend.dbType);
  });

  // ============ AUTO-TRACEROUTE NODES ============

  it('getAutoTracerouteNodes - empty initially', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    const nodes = await repo.getAutoTracerouteNodes();
    expect(nodes).toHaveLength(0);
  });

  it('setAutoTracerouteNodes - replaces all entries', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    await repo.setAutoTracerouteNodes([100, 200, 300]);
    let nodes = await repo.getAutoTracerouteNodes();
    expect(nodes).toHaveLength(3);
    expect(nodes.sort()).toEqual([100, 200, 300]);

    // Replace with different set
    await repo.setAutoTracerouteNodes([400, 500]);
    nodes = await repo.getAutoTracerouteNodes();
    expect(nodes).toHaveLength(2);
    expect(nodes.sort()).toEqual([400, 500]);
  });

  it('setAutoTracerouteNodes - empty array clears all', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    await repo.setAutoTracerouteNodes([100, 200]);
    await repo.setAutoTracerouteNodes([]);
    const nodes = await repo.getAutoTracerouteNodes();
    expect(nodes).toHaveLength(0);
  });

  it('per-node channels: stored per source, kept when omitted, and remapped on a swap (#6954)', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    await repo.setAutoTracerouteNodes([100, 200, 300], 'src-a', { 100: 2, 200: 3, 999: 1 });
    await repo.setAutoTracerouteNodes([100], 'src-b', { 100: 2 });
    expect(await repo.getAutoTracerouteNodeChannels('src-a')).toEqual({ 100: 2, 200: 3 });

    // A caller that knows nothing of channels keeps those of the nodes that stay.
    await repo.setAutoTracerouteNodes([100, 200], 'src-a');
    expect(await repo.getAutoTracerouteNodeChannels('src-a')).toEqual({ 100: 2, 200: 3 });

    await repo.remapAutoTracerouteNodeChannels(new Map([[2, 3], [3, 2]]), 'src-a');
    expect(await repo.getAutoTracerouteNodeChannels('src-a')).toEqual({ 100: 3, 200: 2 });
    expect(await repo.getAutoTracerouteNodeChannels('src-b')).toEqual({ 100: 2 });

    await repo.setAutoTracerouteNodes([100, 200], 'src-a', {});
    expect(await repo.getAutoTracerouteNodeChannels('src-a')).toEqual({});
  });

  it('logs the channel an attempt used (#6954)', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    await repo.logAutoTracerouteAttempt(100, 'A', 'src-a', 'scheduled', 0);
    expect((await repo.getAutoTracerouteLog(10, 'src-a'))[0]).toMatchObject({ toNodeNum: 100, channel: 0 });
  });

  it('addAutoTracerouteNode - adds single node', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    await repo.addAutoTracerouteNode(12345);
    const nodes = await repo.getAutoTracerouteNodes();
    expect(nodes).toContain(12345);
  });

  it('addAutoTracerouteNode - idempotent for duplicate', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    await repo.addAutoTracerouteNode(12345);
    await repo.addAutoTracerouteNode(12345); // Should not throw
    const nodes = await repo.getAutoTracerouteNodes();
    expect(nodes.filter(n => n === 12345)).toHaveLength(1);
  });

  it('removeAutoTracerouteNode - removes specific node', async () => {
    const backend = getBackend();
    if (!backend.available) { console.log(`⚠ Skipped: ${backend.skipReason}`); return; }

    await repo.setAutoTracerouteNodes([100, 200, 300]);
    await repo.removeAutoTracerouteNode(200);
    const nodes = await repo.getAutoTracerouteNodes();
    expect(nodes).not.toContain(200);
    expect(nodes).toHaveLength(2);
  });

  // ============ BACKOFF HISTORY + COUNTERS (#4959) ============

  describe('history and counters (#4959)', () => {
    const LOCAL = 0xf0000001; // over 2^31: must survive BIGINT round trips
    const HOUR = 60 * 60 * 1000;
    const NOW = Date.now();

    /** Table and column names as each backend spells them. */
    const q = (name: string) => (getBackend().dbType === 'postgres' ? `"${name}"` : name);

    async function send(node: number, hoursAgo: number, success: 0 | 1 | null, sourceId = 'src-a') {
      await getBackend().exec(
        `INSERT INTO auto_traceroute_log (timestamp, to_node_num, success, ${q('sourceId')})
         VALUES (${NOW - hoursAgo * HOUR}, ${node}, ${success ?? 'NULL'}, '${sourceId}')`);
    }

    async function trace(from: number, to: number, hoursAgo: number, route: string | null, sourceId = 'src-a') {
      const at = NOW - hoursAgo * HOUR;
      await getBackend().exec(
        `INSERT INTO traceroutes (${['fromNodeNum', 'toNodeNum', 'fromNodeId', 'toNodeId', 'route', 'timestamp', 'createdAt', 'sourceId'].map(q).join(', ')})
         VALUES (${from}, ${to}, '!a', '!b', ${route === null ? 'NULL' : `'${route}'`}, ${at}, ${at}, '${sourceId}')`);
    }

    async function missesOf(node: number, sourceId = 'src-a') {
      return (await repo.getAutoTracerouteHistory(sourceId, LOCAL, NOW)).misses.get(node) ?? 0;
    }

    beforeEach(async () => {
      const backend = getBackend();
      if (!backend.available || backend.dbType !== 'sqlite') return;
      // The migrated SQLite schema ties traceroutes to nodes; the nodes are not under test.
      await backend.exec('PRAGMA foreign_keys = OFF');
    });

    it('counts only the misses since the last answer', async () => {
      await send(10, 90, 0); await send(10, 80, 1); await send(10, 50, 0); await send(10, 20, 0);
      expect(await missesOf(10)).toBe(2);
    });

    it('a pending send counts only after its 5 minute timeout', async () => {
      await send(10, 0.01, null); await send(11, 1, null);
      expect(await missesOf(10)).toBe(0);
      expect(await missesOf(11)).toBe(1);
    });

    it('a stored route in either direction clears the count; an unanswered one does not', async () => {
      for (const n of [10, 11, 12]) { await send(n, 50, 0); await send(n, 20, 0); }
      await trace(LOCAL, 10, 5, '[]');
      await trace(11, LOCAL, 5, '[7]');
      await trace(LOCAL, 12, 5, null);
      expect(await missesOf(10)).toBe(0);
      expect(await missesOf(11)).toBe(0);
      expect(await missesOf(12)).toBe(2);
    });

    it('keeps sources apart', async () => {
      await send(10, 50, 0, 'src-a'); await send(10, 20, 0, 'src-a');
      await send(10, 10, 1, 'src-b');
      await trace(LOCAL, 10, 5, '[]', 'src-b');
      expect(await missesOf(10, 'src-a')).toBe(2);
      expect(await missesOf(10, 'src-b')).toBe(0);
      expect(await repo.countAutoTraceroutesSince('src-a', NOW - 24 * HOUR)).toBe(1);
      expect(await repo.countAutoTraceroutesSince('src-c', 0)).toBe(0);
    });

    it('reports the newest target', async () => {
      await send(10, 5, 0); await send(11, 1, 1); await send(12, 3, 0);
      expect((await repo.getAutoTracerouteHistory('src-a', LOCAL, NOW)).lastTarget).toBe(11);
      expect((await repo.getAutoTracerouteHistory('src-b', LOCAL, NOW)).lastTarget).toBeNull();
    });

    it('sums sends by result over 24 h and 30 days', async () => {
      await send(10, 1, 1); await send(10, 2, 0); await send(11, 0.01, null);
      await send(10, 100, 0); await send(10, 31 * 24, 0);
      expect(await repo.getAutoTracerouteStats('src-a', NOW)).toEqual({ sent24h: 3, sent30d: 4, answered30d: 1, unanswered30d: 2 });
    });

    it('keeps more than 100 rows and drops those past 90 days', async () => {
      await send(10, 91 * 24, 0); await send(10, 89 * 24, 0);
      for (let i = 0; i < 101; i++) await send(11, 1, 0);
      await repo.logAutoTracerouteAttempt(12, 'N', 'src-a', 'scheduled');
      expect(await repo.countAutoTraceroutesSince('src-a', 0)).toBe(103);
    });
  });
}

// --- SQLite Backend ---
describe('AutoTracerouteRepository - SQLite Backend', () => {
  let backend: TestBackend;

  beforeEach(() => {
    const t = createTestDb();
    backend = {
      dbType: 'sqlite',
      drizzleDb: t.db,
      exec: async (sql: string) => { t.sqlite.exec(sql); },
      close: async () => { t.close(); },
      available: true,
    };
  });

  afterEach(async () => {
    await backend.close();
  });

  runAutoTracerouteTests(() => backend);
});

// --- PostgreSQL Backend ---
describe.skipIf(!postgresAvailable)('AutoTracerouteRepository - PostgreSQL Backend', () => {
  let backend: TestBackend;

  beforeAll(async () => {
    backend = await createPostgresBackend(POSTGRES_CREATE, 'r_autotraceroute');
    if (backend.available) {
      console.log('✓ PostgreSQL connection established for auto-traceroute tests');
    } else {
      console.log(`⚠ ${backend.skipReason}`);
    }
  });

  afterAll(async () => {
    if (backend) await backend.close();
  });

  beforeEach(async () => {
    if (!backend.available) return;
    for (const table of ALL_TABLES) {
      await clearTable(backend, table);
    }
  });

  runAutoTracerouteTests(() => backend);
});

// --- MySQL Backend ---
describe.skipIf(!mysqlAvailable)('AutoTracerouteRepository - MySQL Backend', () => {
  let backend: TestBackend;

  beforeAll(async () => {
    backend = await createMysqlBackend(MYSQL_CREATE, 'r_autotraceroute');
    if (backend.available) {
      console.log('✓ MySQL connection established for auto-traceroute tests');
    } else {
      console.log(`⚠ ${backend.skipReason}`);
    }
  });

  afterAll(async () => {
    if (backend) await backend.close();
  });

  beforeEach(async () => {
    if (!backend.available) return;
    for (const table of ALL_TABLES) {
      await clearTable(backend, table);
    }
  });

  runAutoTracerouteTests(() => backend);
});
