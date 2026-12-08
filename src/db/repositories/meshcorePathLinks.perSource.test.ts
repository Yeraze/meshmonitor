/**
 * MeshCorePathLinksRepository on SQLite, PostgreSQL and MySQL, with the table
 * built by migration 265 itself (run twice: idempotent). Covers the upsert
 * merge rules, the time window, pruning and source isolation. PG/MySQL skip
 * silently without the containers; each owns a private database.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import * as schema from '../schema/index.js';
import { MeshCorePathLinksRepository } from './meshcorePathLinks.js';
import {
  migration as migration265,
  runMigration265Postgres,
  runMigration265Mysql,
} from '../../server/migrations/265_create_meshcore_path_links.js';
import { postgresAvailable, mysqlAvailable, createIsolatedPostgresDatabase, createIsolatedMysqlDatabase } from './test-utils.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

const A = 'src-a';
const B = 'src-b';
const K1 = 'aa'.repeat(32);
const K2 = 'bb'.repeat(32);
const K3 = 'cc'.repeat(32);
// Above 2^31: timestamps must be BIGINT on PostgreSQL / MySQL.
const T = 1_800_000_000_000;

function runSuite(getRepo: () => MeshCorePathLinksRepository, clear: () => Promise<void>) {
  let repo: MeshCorePathLinksRepository;
  beforeEach(async () => {
    await clear();
    repo = getRepo();
  });

  it('requires a sourceId', async () => {
    await expect(repo.getPathLinks('')).rejects.toThrow(/sourceId/);
    await expect(repo.upsertPathLinks('', [])).rejects.toThrow(/sourceId/);
    await expect(repo.pruneOlderThan('', T)).rejects.toThrow(/sourceId/);
    await expect(repo.deleteBySourceId('')).rejects.toThrow(/sourceId/);
  });

  it('stores pairs in canonical order and merges repeats', async () => {
    // Reversed and upper-case: still one row, nodeA < nodeB.
    await repo.upsertPathLinks(A, [{ nodeA: K2.toUpperCase(), nodeB: K1, firstSeenAt: T + 10, lastSeenAt: T + 20, observations: 2 }]);
    await repo.upsertPathLinks(A, [{ nodeA: K1, nodeB: K2, firstSeenAt: T, lastSeenAt: T + 5, observations: 3 }]);
    await repo.upsertPathLinks(A, [{ nodeA: K1, nodeB: K2, firstSeenAt: T + 50, lastSeenAt: T + 60, observations: 1 }]);
    const rows = await repo.getPathLinks(A);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ nodeA: K1, nodeB: K2, observations: 6, firstSeenAt: T, lastSeenAt: T + 60 });
  });

  it('skips self-loops', async () => {
    await repo.upsertPathLinks(A, [{ nodeA: K1, nodeB: K1, firstSeenAt: T, lastSeenAt: T, observations: 1 }]);
    expect(await repo.getPathLinks(A)).toEqual([]);
  });

  it('filters by sinceMs and prunes old rows', async () => {
    await repo.upsertPathLinks(A, [
      { nodeA: K1, nodeB: K2, firstSeenAt: T, lastSeenAt: T, observations: 1 },
      { nodeA: K1, nodeB: K3, firstSeenAt: T + 1000, lastSeenAt: T + 1000, observations: 1 },
    ]);
    expect((await repo.getPathLinks(A, { sinceMs: T + 500 })).map((r) => r.nodeB)).toEqual([K3]);
    await repo.pruneOlderThan(A, T + 500);
    expect((await repo.getPathLinks(A)).map((r) => r.nodeB)).toEqual([K3]);
  });

  it('keeps sources apart', async () => {
    await repo.upsertPathLinks(A, [{ nodeA: K1, nodeB: K2, firstSeenAt: T, lastSeenAt: T, observations: 2 }]);
    await repo.upsertPathLinks(B, [{ nodeA: K1, nodeB: K2, firstSeenAt: T, lastSeenAt: T, observations: 7 }]);
    expect((await repo.getPathLinks(A))[0].observations).toBe(2);
    expect((await repo.getPathLinks(B))[0].observations).toBe(7);

    await repo.pruneOlderThan(B, T + 1);
    expect(await repo.getPathLinks(B)).toEqual([]);
    expect(await repo.getPathLinks(A)).toHaveLength(1);

    await repo.upsertPathLinks(B, [{ nodeA: K1, nodeB: K3, firstSeenAt: T, lastSeenAt: T, observations: 1 }]);
    await repo.deleteBySourceId(B);
    expect(await repo.getPathLinks(B)).toEqual([]);
    expect((await repo.getPathLinks(A)).map((r) => r.sourceId)).toEqual([A]);
  });
}

describe('MeshCorePathLinksRepository — SQLite (migration registry)', () => {
  let t: ReturnType<typeof createTestDb>;
  beforeAll(() => { t = createTestDb(); });
  afterAll(() => { t.sqlite.close(); });

  it('migration 265 is idempotent on SQLite', () => {
    expect(() => migration265.up(t.sqlite)).not.toThrow();
    expect(() => migration265.up(t.sqlite)).not.toThrow();
  });

  runSuite(
    () => new MeshCorePathLinksRepository(t.db, 'sqlite'),
    async () => { t.sqlite.prepare('DELETE FROM meshcore_path_links').run(); },
  );
});

describe('MeshCorePathLinksRepository — bare SQLite table from migration 265', () => {
  const sqlite = new Database(':memory:');
  migration265.up(sqlite);
  migration265.up(sqlite);
  const db = drizzleSqlite(sqlite, { schema });
  afterAll(() => sqlite.close());
  runSuite(
    () => new MeshCorePathLinksRepository(db, 'sqlite'),
    async () => { sqlite.prepare('DELETE FROM meshcore_path_links').run(); },
  );
});

describe.skipIf(!postgresAvailable)('MeshCorePathLinksRepository — PostgreSQL (container)', () => {
  let pool: import('pg').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzlePostgres>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig265-path-links'));
    const client = await pool.connect();
    try {
      await runMigration265Postgres(client);
      await runMigration265Postgres(client);
    } finally {
      client.release();
    }
    db = drizzlePostgres(pool, { schema });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCorePathLinksRepository(db as never, 'postgres'),
    async () => { await pool.query('DELETE FROM meshcore_path_links'); },
  );
});

describe.skipIf(!mysqlAvailable)('MeshCorePathLinksRepository — MySQL (container)', () => {
  let pool: import('mysql2/promise').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzleMysql>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig265-path-links'));
    await runMigration265Mysql(pool);
    await runMigration265Mysql(pool);
    db = drizzleMysql(pool, { schema, mode: 'default' });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCorePathLinksRepository(db as never, 'mysql'),
    async () => { await pool.query('DELETE FROM meshcore_path_links'); },
  );
});
