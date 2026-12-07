/**
 * MeshCorePathfindingStateRepository (#6748) on SQLite, PostgreSQL and MySQL,
 * with the table built by migration 260 itself (run twice: idempotent).
 * Covers the miss counter and source isolation. PG/MySQL skip silently
 * without the containers.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import * as schema from '../schema/index.js';
import { MeshCorePathfindingStateRepository } from './meshcorePathfindingState.js';
import {
  migration as migration260,
  runMigration260Postgres,
  runMigration260Mysql,
} from '../../server/migrations/260_create_meshcore_pathfinding_state.js';
import { postgresAvailable, mysqlAvailable, createIsolatedPostgresDatabase, createIsolatedMysqlDatabase } from './test-utils.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

const A = 'src-a';
const B = 'src-b';
const KEY = 'cd'.repeat(32);
// Above 2^31: timestamps must be BIGINT on PostgreSQL / MySQL.
const T = 1_800_000_000_000;

function runSuite(getRepo: () => MeshCorePathfindingStateRepository, clear: () => Promise<void>) {
  let repo: MeshCorePathfindingStateRepository;
  beforeEach(async () => {
    await clear();
    repo = getRepo();
  });

  it('requires a sourceId', async () => {
    await expect(repo.listForSource('')).rejects.toThrow(/sourceId/);
    await expect(repo.recordMiss('', KEY)).rejects.toThrow(/sourceId/);
    await expect(repo.deleteBySourceId('')).rejects.toThrow(/sourceId/);
  });

  it('counts misses, resets on an answer, and stores times (key case-insensitive)', async () => {
    await repo.recordAttempt(A, KEY.toUpperCase(), T);
    await repo.recordMiss(A, KEY, T + 1);
    await repo.recordMiss(A, KEY, T + 2);
    await repo.recordMiss(A, KEY, T + 3);
    let row = await repo.get(A, KEY);
    expect(row).toMatchObject({ publicKey: KEY, consecutiveMisses: 3, lastAttemptAt: T, lastMissAt: T + 3 });

    await repo.recordAnswered(A, KEY, T + 4);
    row = await repo.get(A, KEY);
    expect(row).toMatchObject({ consecutiveMisses: 0, lastAnsweredAt: T + 4, lastAttemptAt: T });
  });

  it('resetMisses clears misses and leaves a clean row untouched', async () => {
    await repo.recordMiss(A, KEY, T);
    await repo.resetMisses(A, KEY, T + 10);
    expect(await repo.get(A, KEY)).toMatchObject({ consecutiveMisses: 0, lastHeardResetAt: T + 10 });

    await repo.resetMisses(A, KEY, T + 20);
    expect((await repo.get(A, KEY))?.lastHeardResetAt).toBe(T + 10);
    // No row: no-op, nothing created.
    await repo.resetMisses(A, 'ef'.repeat(32), T);
    expect(await repo.get(A, 'ef'.repeat(32))).toBeNull();
  });

  it('keeps sources apart', async () => {
    await repo.recordMiss(A, KEY, T);
    await repo.recordMiss(A, KEY, T);
    await repo.recordMiss(B, KEY, T);
    expect((await repo.get(A, KEY))?.consecutiveMisses).toBe(2);
    expect((await repo.get(B, KEY))?.consecutiveMisses).toBe(1);

    await repo.resetMisses(B, KEY, T);
    expect((await repo.get(A, KEY))?.consecutiveMisses).toBe(2);
    expect((await repo.listForSource(B)).map((r) => r.consecutiveMisses)).toEqual([0]);

    await repo.deleteBySourceId(B);
    expect(await repo.listForSource(B)).toEqual([]);
    expect((await repo.listForSource(A)).map((r) => r.sourceId)).toEqual([A]);
  });
}

describe('MeshCorePathfindingStateRepository — SQLite (migration registry)', () => {
  let t: ReturnType<typeof createTestDb>;
  beforeAll(() => { t = createTestDb(); });
  afterAll(() => { t.sqlite.close(); });

  it('migration 260 is idempotent on SQLite', () => {
    expect(() => migration260.up(t.sqlite)).not.toThrow();
    expect(() => migration260.up(t.sqlite)).not.toThrow();
  });

  runSuite(
    () => new MeshCorePathfindingStateRepository(t.db, 'sqlite'),
    async () => { t.sqlite.prepare('DELETE FROM meshcore_pathfinding_state').run(); },
  );
});

describe('MeshCorePathfindingStateRepository — bare SQLite table from migration 260', () => {
  const sqlite = new Database(':memory:');
  migration260.up(sqlite);
  migration260.up(sqlite);
  const db = drizzleSqlite(sqlite, { schema });
  afterAll(() => sqlite.close());
  runSuite(
    () => new MeshCorePathfindingStateRepository(db, 'sqlite'),
    async () => { sqlite.prepare('DELETE FROM meshcore_pathfinding_state').run(); },
  );
});

describe.skipIf(!postgresAvailable)('MeshCorePathfindingStateRepository — PostgreSQL (container)', () => {
  let pool: import('pg').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzlePostgres>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig260'));
    const client = await pool.connect();
    try {
      await runMigration260Postgres(client);
      await runMigration260Postgres(client);
    } finally {
      client.release();
    }
    db = drizzlePostgres(pool, { schema });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCorePathfindingStateRepository(db as never, 'postgres'),
    async () => { await pool.query('DELETE FROM meshcore_pathfinding_state'); },
  );
});

describe.skipIf(!mysqlAvailable)('MeshCorePathfindingStateRepository — MySQL (container)', () => {
  let pool: import('mysql2/promise').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzleMysql>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig260'));
    await runMigration260Mysql(pool);
    await runMigration260Mysql(pool);
    db = drizzleMysql(pool, { schema, mode: 'default' });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCorePathfindingStateRepository(db as never, 'mysql'),
    async () => { await pool.query('DELETE FROM meshcore_pathfinding_state'); },
  );
});
