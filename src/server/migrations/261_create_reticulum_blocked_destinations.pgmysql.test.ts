/**
 * Migration 261 + ReticulumRepository blocklist methods — PostgreSQL / MySQL
 * container behaviour (#6743). The SQLite suites build from the registry, so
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
import { runMigration261Postgres, runMigration261Mysql } from './261_create_reticulum_blocked_destinations.js';
import { ReticulumRepository } from '../../db/repositories/reticulum.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

const HASH = 'ab'.repeat(16);

function repoBehaviour(getRepo: () => ReticulumRepository) {
  it('blocks idempotently, lists and unblocks', async () => {
    const repo = getRepo();
    expect(await repo.blockDestination('src-a', HASH, { blockedBy: 3, note: 'spam', blockedAt: 1_700_000_000_000 })).toBe(true);
    expect(await repo.blockDestination('src-a', HASH)).toBe(false);
    expect(await repo.listBlockedDestinations('src-a')).toEqual([
      { destinationHash: HASH, blockedAt: 1_700_000_000_000, blockedBy: 3, note: 'spam' },
    ]);
    expect((await repo.getBlockedDestinationHashes('src-b')).size).toBe(0);
    expect(await repo.unblockDestination('src-a', HASH)).toBe(true);
    expect(await repo.listBlockedDestinations('src-a')).toEqual([]);
  });
}

describe.skipIf(!postgresAvailable)('migration 261 — PostgreSQL (container)', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedPostgresDatabase>>;
  let repo: ReticulumRepository;

  beforeAll(async () => {
    isolated = await createIsolatedPostgresDatabase('mig261');
    const client = await isolated.pool.connect();
    try {
      await runMigration261Postgres(client);
      await runMigration261Postgres(client); // idempotent
    } finally {
      client.release();
    }
    repo = new ReticulumRepository(drizzlePostgres(isolated.pool, { schema }) as never, 'postgres');
  }, 30_000);

  afterAll(async () => {
    if (isolated) await isolated.cleanup();
  });

  repoBehaviour(() => repo);
});

describe.skipIf(!mysqlAvailable)('migration 261 — MySQL (container)', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedMysqlDatabase>>;
  let repo: ReticulumRepository;

  beforeAll(async () => {
    isolated = await createIsolatedMysqlDatabase('mig261');
    await runMigration261Mysql(isolated.pool);
    await runMigration261Mysql(isolated.pool); // idempotent
    repo = new ReticulumRepository(drizzleMysql(isolated.pool, { schema, mode: 'default' }) as never, 'mysql');
  }, 30_000);

  afterAll(async () => {
    if (isolated) await isolated.cleanup();
  });

  repoBehaviour(() => repo);
});
