/**
 * Migration 262: Auto-Pathfinding and Auto Traceroute are switched off once on
 * every source; other settings and already-off rows are left alone. PG/MySQL
 * blocks use isolated databases and skip when no container listens.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { migration, runMigration262Postgres, runMigration262Mysql } from './262_force_off_flood_automations.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

const SEED: Array<[string, string]> = [
  ['source:mc1:meshcoreAutoPathfindingEnabled', 'true'],
  ['source:mc2:meshcoreAutoPathfindingEnabled', 'false'],
  ['source:mc1:meshcoreAutoPathfindingIntervalMinutes', '5'],
  ['source:mt1:tracerouteIntervalMinutes', '15'],
  ['source:mt2:tracerouteIntervalMinutes', '0'],
  ['source:mt1:tracerouteEventDrivenEnabled', 'true'],
  ['tracerouteIntervalMinutes', '30'],
  ['source:mt1:tracerouteSortByHops', 'true'],
];

const EXPECTED: Record<string, string> = {
  'source:mc1:meshcoreAutoPathfindingEnabled': 'false',
  'source:mc2:meshcoreAutoPathfindingEnabled': 'false',
  'source:mc1:meshcoreAutoPathfindingIntervalMinutes': '5',
  'source:mt1:tracerouteIntervalMinutes': '0',
  'source:mt2:tracerouteIntervalMinutes': '0',
  'source:mt1:tracerouteEventDrivenEnabled': 'false',
  tracerouteIntervalMinutes: '0',
  'source:mt1:tracerouteSortByHops': 'true',
};

const asMap = (rows: Array<{ key: string; value: string }>) =>
  Object.fromEntries(rows.map((r) => [r.key, r.value]));

describe('migration 262 — SQLite', () => {
  it('turns both features off and touches nothing else', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL)');
    const ins = db.prepare('INSERT INTO settings VALUES (?, ?, 1, 1)');
    for (const [k, v] of SEED) ins.run(k, v);

    migration.up(db);
    migration.up(db); // a re-run only writes "off" again

    const rows = db.prepare('SELECT key, value, updatedAt FROM settings').all() as Array<{ key: string; value: string; updatedAt: number }>;
    expect(asMap(rows)).toEqual(EXPECTED);
    // Rows that were already off, or unrelated, keep their timestamp.
    expect(rows.find((r) => r.key === 'source:mt2:tracerouteIntervalMinutes')?.updatedAt).toBe(1);
    expect(rows.find((r) => r.key === 'source:mt1:tracerouteSortByHops')?.updatedAt).toBe(1);
    db.close();
  });
});

describe.skipIf(!postgresAvailable)('migration 262 — PostgreSQL (container)', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedPostgresDatabase>>;

  beforeAll(async () => {
    isolated = await createIsolatedPostgresDatabase('mig262');
    await isolated.pool.query(
      'CREATE TABLE settings ("key" TEXT PRIMARY KEY, value TEXT NOT NULL, "createdAt" BIGINT NOT NULL, "updatedAt" BIGINT NOT NULL)',
    );
    for (const [k, v] of SEED) {
      await isolated.pool.query('INSERT INTO settings VALUES ($1, $2, 1, 1)', [k, v]);
    }
  }, 30_000);

  afterAll(async () => {
    if (isolated) await isolated.cleanup();
  });

  it('turns both features off and touches nothing else', async () => {
    const client = await isolated.pool.connect();
    try {
      await runMigration262Postgres(client);
      await runMigration262Postgres(client);
    } finally {
      client.release();
    }
    const { rows } = await isolated.pool.query('SELECT "key", value FROM settings');
    expect(asMap(rows)).toEqual(EXPECTED);
  });
});

describe.skipIf(!mysqlAvailable)('migration 262 — MySQL (container)', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedMysqlDatabase>>;

  beforeAll(async () => {
    isolated = await createIsolatedMysqlDatabase('mig262');
    await isolated.pool.query(
      'CREATE TABLE settings (`key` VARCHAR(255) PRIMARY KEY, value TEXT NOT NULL, createdAt BIGINT NOT NULL, updatedAt BIGINT NOT NULL)',
    );
    for (const [k, v] of SEED) {
      await isolated.pool.query('INSERT INTO settings VALUES (?, ?, 1, 1)', [k, v]);
    }
  }, 30_000);

  afterAll(async () => {
    if (isolated) await isolated.cleanup();
  });

  it('turns both features off and touches nothing else', async () => {
    await runMigration262Mysql(isolated.pool);
    await runMigration262Mysql(isolated.pool);
    const [rows] = await isolated.pool.query('SELECT `key`, value FROM settings');
    expect(asMap(rows as Array<{ key: string; value: string }>)).toEqual(EXPECTED);
  });
});
