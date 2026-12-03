/**
 * Migration 255 (#6675): `nodes.uptimeSeconds` on SQLite, PostgreSQL and
 * MySQL, backfilled from the newest `uptimeSeconds` telemetry on the same
 * source. PG/MySQL blocks use isolated databases and skip when no container
 * listens. Each backend builds a minimal nodes + telemetry pair first.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { migration, runMigration255Postgres, runMigration255Mysql } from './255_add_nodes_uptime_seconds.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

// !a on src-a: two samples (newest wins). !a on src-b: its own sample.
// !b: no telemetry (stays null). !c on src-a: already set (left alone).
const SEED_ROWS = [
  [`INSERT INTO nodes (nodeNum, nodeId, sourceId) VALUES (1, '!a', 'src-a'), (1, '!a', 'src-b'), (2, '!b', 'src-a'), (3, '!c', 'src-a')`],
  [`INSERT INTO telemetry (nodeId, telemetryType, timestamp, value, sourceId) VALUES
     ('!a', 'uptimeSeconds', 1000, 100, 'src-a'),
     ('!a', 'uptimeSeconds', 2000, 3600, 'src-a'),
     ('!a', 'batteryLevel', 3000, 99, 'src-a'),
     ('!a', 'uptimeSeconds', 1500, 777, 'src-b'),
     ('!c', 'uptimeSeconds', 2000, 5, 'src-a')`],
];

const EXPECTED = [
  { nodeId: '!a', sourceId: 'src-a', uptimeSeconds: 3600 },
  { nodeId: '!a', sourceId: 'src-b', uptimeSeconds: 777 },
  { nodeId: '!b', sourceId: 'src-a', uptimeSeconds: null },
  { nodeId: '!c', sourceId: 'src-a', uptimeSeconds: 42 },
];

const norm = (rows: Array<Record<string, unknown>>) =>
  rows
    .map((r) => ({ nodeId: r.nodeId, sourceId: r.sourceId, uptimeSeconds: r.uptimeSeconds == null ? null : Number(r.uptimeSeconds) }))
    .sort((a, b) => `${a.nodeId}${a.sourceId}`.localeCompare(`${b.nodeId}${b.sourceId}`));

describe('Migration 255 — SQLite', () => {
  it('adds the column, backfills per source, and is idempotent', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE nodes (nodeNum INTEGER, nodeId TEXT, sourceId TEXT)`);
    db.exec(`CREATE TABLE telemetry (nodeId TEXT, telemetryType TEXT, timestamp INTEGER, value REAL, sourceId TEXT)`);
    for (const [sql] of SEED_ROWS) db.exec(sql);
    // A pre-set value must survive: add the column early, as a partial run would.
    db.exec(`ALTER TABLE nodes ADD COLUMN uptimeSeconds INTEGER`);
    db.exec(`UPDATE nodes SET uptimeSeconds = 42 WHERE nodeId = '!c'`);

    migration.up(db);
    migration.up(db);
    expect(norm(db.prepare(`SELECT nodeId, sourceId, uptimeSeconds FROM nodes`).all() as Array<Record<string, unknown>>)).toEqual(EXPECTED);
  });
});

describe.skipIf(!postgresAvailable)('Migration 255 — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig255'));
  });
  afterAll(async () => {
    await cleanup?.();
  });

  it('adds the column, backfills per source, and is idempotent', async () => {
    const q = (sql: string) => sql.replace(/(?<!')\b(nodeNum|nodeId|sourceId|telemetryType|uptimeSeconds)\b(?!')/g, '"$1"');
    await pool.query(q(`CREATE TABLE nodes (nodeNum BIGINT, nodeId TEXT, sourceId TEXT)`));
    await pool.query(q(`CREATE TABLE telemetry (nodeId TEXT, telemetryType TEXT, timestamp BIGINT, value DOUBLE PRECISION, sourceId TEXT)`));
    for (const [sql] of SEED_ROWS) await pool.query(q(sql));
    await pool.query(q(`ALTER TABLE nodes ADD COLUMN uptimeSeconds BIGINT`));
    await pool.query(q(`UPDATE nodes SET uptimeSeconds = 42 WHERE nodeId = '!c'`));
    const client = await pool.connect();
    try {
      await runMigration255Postgres(client);
      await runMigration255Postgres(client);
    } finally {
      client.release();
    }
    const res = await pool.query(q(`SELECT nodeId, sourceId, uptimeSeconds FROM nodes`));
    expect(norm(res.rows)).toEqual(EXPECTED);
  });
});

describe.skipIf(!mysqlAvailable)('Migration 255 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig255'));
  });
  afterAll(async () => {
    await cleanup?.();
  });

  it('adds the column, backfills per source, and is idempotent', async () => {
    await pool.query(`CREATE TABLE nodes (nodeNum BIGINT, nodeId VARCHAR(32), sourceId VARCHAR(64))`);
    await pool.query(`CREATE TABLE telemetry (nodeId VARCHAR(32), telemetryType VARCHAR(64), timestamp BIGINT, value DOUBLE, sourceId VARCHAR(64))`);
    for (const [sql] of SEED_ROWS) await pool.query(sql);
    await pool.query(`ALTER TABLE nodes ADD COLUMN uptimeSeconds BIGINT NULL`);
    await pool.query(`UPDATE nodes SET uptimeSeconds = 42 WHERE nodeId = '!c'`);
    await runMigration255Mysql(pool);
    await runMigration255Mysql(pool);
    const [rows] = await pool.query(`SELECT nodeId, sourceId, uptimeSeconds FROM nodes`);
    expect(norm(rows as Array<Record<string, unknown>>)).toEqual(EXPECTED);
  });
});
