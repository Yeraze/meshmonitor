/**
 * MeshCoreDmPathAttemptsRepository (#6634) on SQLite, PostgreSQL and MySQL,
 * with the table built by migration 254 itself (run twice: it must be
 * idempotent).
 *
 * PostgreSQL / MySQL run against the test containers on 5433 / 3307, each in a
 * private database. They skip silently without the containers: confirm via the
 * JSON reporter's numPendingTests.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import * as schema from '../schema/index.js';
import { MeshCoreDmPathAttemptsRepository, type MeshCoreDmPathAttemptRow } from './meshcoreDmPathAttempts.js';
import { migration as migration254, runMigration254Postgres, runMigration254Mysql } from '../../server/migrations/254_add_meshcore_dm_path_attempts.js';
import { postgresAvailable, mysqlAvailable, createIsolatedPostgresDatabase, createIsolatedMysqlDatabase } from './test-utils.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

const A = 'src-a';
const B = 'src-b';
const KEY = 'ab'.repeat(32);

const pending = (o: Partial<Omit<MeshCoreDmPathAttemptRow, 'id' | 'outcome' | 'resolvedAt'>> = {}) => ({
  sourceId: A, messageId: 'm1', contactPublicKey: KEY.toUpperCase(), attempt: 0, pathHex: 'a3,7f', hashBytes: 1,
  sentAt: 5000, ...o,
});

function runSuite(getRepo: () => MeshCoreDmPathAttemptsRepository, clear: () => Promise<void>) {
  let repo: MeshCoreDmPathAttemptsRepository;
  beforeEach(async () => {
    await clear();
    repo = getRepo();
  });

  it('requires a sourceId', async () => {
    await expect(repo.insertPending(pending({ sourceId: '' }))).rejects.toThrow(/sourceId/);
    await expect(repo.getSettledSince('', 0, 5)).rejects.toThrow(/sourceId/);
    await expect(repo.deleteBySourceId('')).rejects.toThrow(/sourceId/);
  });

  it('round-trips an attempt and settles it once; pending attempts are not listed', async () => {
    await repo.insertPending(pending());
    expect(await repo.getSettledSince(A, 0, 10)).toEqual([]);
    expect(await repo.resolve(A, 'm1', 0, 'delivered', 6000)).toBe(1);
    expect(await repo.resolve(A, 'm1', 0, 'timeout', 7000)).toBe(0);
    const rows = await repo.getSettledSince(A, 0, 10);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sourceId: A, messageId: 'm1', contactPublicKey: KEY, attempt: 0, pathHex: 'a3,7f', hashBytes: 1,
      outcome: 'delivered', sentAt: 5000, resolvedAt: 6000,
    });
  });

  it('keeps flood (null) and direct (empty) paths distinct', async () => {
    await repo.insertPending(pending({ messageId: 'f', pathHex: null, hashBytes: null }));
    await repo.insertPending(pending({ messageId: 'd', pathHex: '', hashBytes: null, sentAt: 5001 }));
    await repo.resolve(A, 'f', 0, 'timeout', 6000);
    await repo.resolve(A, 'd', 0, 'delivered', 6000);
    const rows = await repo.getSettledSince(A, 0, 10);
    expect(rows.find((r) => r.messageId === 'f')?.pathHex).toBeNull();
    expect(rows.find((r) => r.messageId === 'd')?.pathHex).toBe('');
  });

  it('resolve matches by source, message and attempt', async () => {
    await repo.insertPending(pending());
    expect(await repo.resolve(B, 'm1', 0, 'timeout', 1)).toBe(0);
    expect(await repo.resolve(A, 'm2', 0, 'timeout', 1)).toBe(0);
    expect(await repo.resolve(A, 'm1', 1, 'timeout', 1)).toBe(0);
    expect(await repo.resolve(A, 'm1', 0, 'timeout', 1)).toBe(1);
  });

  it('lists newest first, within the window, per source, capped', async () => {
    for (const [i, ts] of [1000, 3000, 2000].entries()) {
      await repo.insertPending(pending({ attempt: i, sentAt: ts }));
      await repo.resolve(A, 'm1', i, 'delivered', ts + 1);
    }
    await repo.insertPending(pending({ sourceId: B, sentAt: 9000 }));
    await repo.resolve(B, 'm1', 0, 'timeout', 9001);
    expect((await repo.getSettledSince(A, 0, 10)).map((r) => r.sentAt)).toEqual([3000, 2000, 1000]);
    expect((await repo.getSettledSince(A, 1500, 10)).map((r) => r.sentAt)).toEqual([3000, 2000]);
    expect(await repo.getSettledSince(A, 0, 2)).toHaveLength(2);
    expect(await repo.getSettledSince(B, 0, 10)).toHaveLength(1);
    expect(await repo.getSettledSince(A, 0, 0)).toEqual([]);
  });

  it('retention and source deletion touch only that source', async () => {
    for (const [attempt, ts] of [[0, 1000], [1, 9000]]) {
      await repo.insertPending(pending({ attempt, sentAt: ts }));
      await repo.resolve(A, 'm1', attempt, 'delivered', ts);
    }
    await repo.insertPending(pending({ sourceId: B, sentAt: 1000 }));
    await repo.resolve(B, 'm1', 0, 'delivered', 1000);
    await repo.deleteOlderThan(A, 5000);
    expect((await repo.getSettledSince(A, 0, 10)).map((r) => r.attempt)).toEqual([1]);
    expect(await repo.getSettledSince(B, 0, 10)).toHaveLength(1);
    await repo.deleteBySourceId(A);
    expect(await repo.getSettledSince(A, 0, 10)).toEqual([]);
    expect(await repo.getSettledSince(B, 0, 10)).toHaveLength(1);
  });
}

describe('MeshCoreDmPathAttemptsRepository — SQLite (migration registry)', () => {
  let t: ReturnType<typeof createTestDb>;
  beforeAll(() => { t = createTestDb(); });
  afterAll(() => { t.sqlite.close(); });

  it('migration 254 is idempotent on SQLite', () => {
    expect(() => migration254.up(t.sqlite)).not.toThrow();
    expect(() => migration254.up(t.sqlite)).not.toThrow();
  });

  runSuite(
    () => new MeshCoreDmPathAttemptsRepository(t.db, 'sqlite'),
    async () => { t.sqlite.prepare('DELETE FROM meshcore_dm_path_attempts').run(); },
  );
});

describe('MeshCoreDmPathAttemptsRepository — bare SQLite table from migration 254', () => {
  const sqlite = new Database(':memory:');
  migration254.up(sqlite);
  migration254.up(sqlite);
  const db = drizzleSqlite(sqlite, { schema });
  afterAll(() => sqlite.close());
  runSuite(
    () => new MeshCoreDmPathAttemptsRepository(db, 'sqlite'),
    async () => { sqlite.prepare('DELETE FROM meshcore_dm_path_attempts').run(); },
  );
});

describe.skipIf(!postgresAvailable)('MeshCoreDmPathAttemptsRepository — PostgreSQL (container)', () => {
  let pool: import('pg').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzlePostgres>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig254'));
    const client = await pool.connect();
    try {
      await runMigration254Postgres(client);
      await runMigration254Postgres(client); // idempotent
    } finally {
      client.release();
    }
    db = drizzlePostgres(pool, { schema });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCoreDmPathAttemptsRepository(db as never, 'postgres'),
    async () => { await pool.query('DELETE FROM meshcore_dm_path_attempts'); },
  );
});

describe.skipIf(!mysqlAvailable)('MeshCoreDmPathAttemptsRepository — MySQL (container)', () => {
  let pool: import('mysql2/promise').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzleMysql>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig254'));
    await runMigration254Mysql(pool);
    await runMigration254Mysql(pool); // idempotent
    db = drizzleMysql(pool, { schema, mode: 'default' });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCoreDmPathAttemptsRepository(db as never, 'mysql'),
    async () => { await pool.query('DELETE FROM meshcore_dm_path_attempts'); },
  );
});
