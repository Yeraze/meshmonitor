/**
 * Migration 252 + BatteryChemistryOverridesRepository — PostgreSQL / MySQL
 * container behaviour (#6600). The SQLite suites build from the registry, so
 * only this catches a PG/MySQL `CREATE TABLE` that disagrees with the Drizzle
 * schema (e.g. an unquoted camelCase column folding to lowercase in PG).
 *
 * Own database per backend via createIsolated*Database. A silent skip still
 * reports `success: true`; confirm coverage via `numPendingTests`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import * as schema from '../../db/schema/index.js';
import { runMigration252Postgres, runMigration252Mysql } from './252_battery_chemistry_overrides.js';
import { BatteryChemistryOverridesRepository } from '../../db/repositories/batteryChemistryOverrides.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

const MC_KEY = 'cd'.repeat(32);

function repoBehaviour(getRepo: () => BatteryChemistryOverridesRepository) {
  it('upserts, reads back and clears', async () => {
    const repo = getRepo();
    await repo.setAsync(MC_KEY, 'lifepo4', 'admin');
    await repo.setAsync('!deadbeef', 'lipo');
    await repo.setAsync(MC_KEY, 'lipo_hv', 'admin');
    expect(Object.fromEntries(await repo.getMapAsync())).toEqual({ [MC_KEY]: 'lipo_hv', '!deadbeef': 'lipo' });
    await repo.clearAsync(MC_KEY);
    expect(Object.fromEntries(await repo.getMapAsync())).toEqual({ '!deadbeef': 'lipo' });
  });
}

describe.skipIf(!postgresAvailable)('migration 252 — PostgreSQL (container)', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedPostgresDatabase>>;
  let repo: BatteryChemistryOverridesRepository;

  beforeAll(async () => {
    isolated = await createIsolatedPostgresDatabase('mig252');
    const client = await isolated.pool.connect();
    try {
      await runMigration252Postgres(client);
      await runMigration252Postgres(client); // idempotent
    } finally {
      client.release();
    }
    repo = new BatteryChemistryOverridesRepository(drizzlePostgres(isolated.pool, { schema }) as never, 'postgres');
  }, 30_000);

  afterAll(async () => {
    if (isolated) await isolated.cleanup();
  });

  repoBehaviour(() => repo);
});

describe.skipIf(!mysqlAvailable)('migration 252 — MySQL (container)', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedMysqlDatabase>>;
  let repo: BatteryChemistryOverridesRepository;

  beforeAll(async () => {
    isolated = await createIsolatedMysqlDatabase('mig252');
    await runMigration252Mysql(isolated.pool);
    await runMigration252Mysql(isolated.pool); // idempotent
    repo = new BatteryChemistryOverridesRepository(drizzleMysql(isolated.pool, { schema, mode: 'default' }) as never, 'mysql');
  }, 30_000);

  afterAll(async () => {
    if (isolated) await isolated.cleanup();
  });

  repoBehaviour(() => repo);
});
