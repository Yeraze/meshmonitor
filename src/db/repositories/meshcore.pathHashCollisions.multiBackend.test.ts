/**
 * #6803: MeshCoreRepository path-hash collision seen-state
 * (getPathHashCollisionState, applyPathHashCollisionChanges, the baseline
 * marker) with per-source isolation and cleanup on purge / source delete, on
 * SQLite, PostgreSQL and MySQL. Each PG/MySQL fixture owns an isolated database
 * and skips silently when the containers are down: confirm coverage via
 * `numPendingTests`.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import type pg from 'pg';
import type mysql from 'mysql2/promise';
import * as schema from '../schema/index.js';
import { buildActiveSchema } from '../activeSchema.js';
import { MeshCoreRepository } from './meshcore.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';
import { postgresCreateTable, mysqlCreateTable } from '../../server/test-helpers/drizzleDdl.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from './test-utils.js';

const A = 'ab' + '11'.repeat(31);
const B = 'ab' + '22'.repeat(31);
const C = 'ab' + '33'.repeat(31);

function shared(getRepo: () => MeshCoreRepository) {
  it('starts unbaselined; upserts, reads back, updates members, deletes, marks baselined', async () => {
    const repo = getRepo();
    expect(await repo.getPathHashCollisionState('src-a')).toEqual({ baselined: false, rows: [] });

    await repo.applyPathHashCollisionChanges('src-a', {
      upserts: [{ width: 1, hash: 'ab', memberKeys: [A, B] }, { width: 2, hash: 'ab11', memberKeys: [A, C] }],
      deletes: [],
      markBaselined: true,
    });
    let state = await repo.getPathHashCollisionState('src-a');
    expect(state.baselined).toBe(true);
    expect(state.rows.sort((x, y) => x.width - y.width)).toEqual([
      { width: 1, hash: 'ab', memberKeys: [A, B] },
      { width: 2, hash: 'ab11', memberKeys: [A, C] },
    ]);

    await repo.applyPathHashCollisionChanges('src-a', {
      upserts: [{ width: 1, hash: 'ab', memberKeys: [A, B, C] }],
      deletes: [{ width: 2, hash: 'ab11' }],
    });
    state = await repo.getPathHashCollisionState('src-a');
    expect(state).toEqual({ baselined: true, rows: [{ width: 1, hash: 'ab', memberKeys: [A, B, C] }] });
  });

  it('is source scoped and refuses a missing sourceId', async () => {
    const repo = getRepo();
    await repo.applyPathHashCollisionChanges('src-a', { upserts: [{ width: 1, hash: 'ab', memberKeys: [A, B] }], deletes: [], markBaselined: true });
    await repo.applyPathHashCollisionChanges('src-b', { upserts: [{ width: 1, hash: 'ab', memberKeys: [A, C] }], deletes: [] });
    expect((await repo.getPathHashCollisionState('src-a')).rows[0].memberKeys).toEqual([A, B]);
    const b = await repo.getPathHashCollisionState('src-b');
    expect(b.baselined).toBe(false);
    expect(b.rows[0].memberKeys).toEqual([A, C]);

    // a delete on one source leaves the other alone
    await repo.applyPathHashCollisionChanges('src-b', { upserts: [], deletes: [{ width: 1, hash: 'ab' }] });
    expect((await repo.getPathHashCollisionState('src-a')).rows).toHaveLength(1);
    expect((await repo.getPathHashCollisionState('src-b')).rows).toHaveLength(0);

    await expect(repo.getPathHashCollisionState('')).rejects.toThrow(/sourceId/);
    await expect(repo.applyPathHashCollisionChanges('', { upserts: [], deletes: [] })).rejects.toThrow(/sourceId/);
    await expect(repo.deletePathHashCollisionsForSource('')).rejects.toThrow(/sourceId/);
  });

  it('cleanup: purge and source delete clear one source (marker included); delete-all clears every source', async () => {
    const repo = getRepo();
    for (const s of ['src-a', 'src-b']) {
      await repo.upsertNode({ publicKey: A, name: 'rep' }, s);
      await repo.applyPathHashCollisionChanges(s, { upserts: [{ width: 1, hash: 'ab', memberKeys: [A, B] }], deletes: [], markBaselined: true });
    }
    await repo.deleteNonFavoriteNodes('src-a');
    expect(await repo.getPathHashCollisionState('src-a')).toEqual({ baselined: false, rows: [] });
    expect((await repo.getPathHashCollisionState('src-b')).baselined).toBe(true);

    await repo.deletePathHashCollisionsForSource('src-b');
    expect(await repo.getPathHashCollisionState('src-b')).toEqual({ baselined: false, rows: [] });

    await repo.applyPathHashCollisionChanges('src-a', { upserts: [], deletes: [], markBaselined: true });
    await repo.applyPathHashCollisionChanges('src-b', { upserts: [], deletes: [], markBaselined: true });
    await repo.deleteAllNodes();
    expect((await repo.getPathHashCollisionState('src-a')).baselined).toBe(false);
    expect((await repo.getPathHashCollisionState('src-b')).baselined).toBe(false);
  });
}

describe('path-hash collision repo — SQLite', () => {
  let db: Database.Database;
  let repo: MeshCoreRepository;
  beforeEach(() => {
    const t = createTestDb();
    db = t.sqlite;
    repo = new MeshCoreRepository(t.db, 'sqlite');
  });
  afterEach(() => db.close());
  shared(() => repo);
});

describe.skipIf(!postgresAvailable)('path-hash collision repo — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanupDb: (() => Promise<void>) | undefined;
  let repo: MeshCoreRepository;

  beforeAll(async () => {
    ({ pool, cleanup: cleanupDb } = await createIsolatedPostgresDatabase('mcphc'));
    const tables = buildActiveSchema('postgres') as unknown as Record<string, unknown>;
    for (const t of [tables.meshcoreNodes, tables.meshcoreNeighborWatch, tables.meshcorePathHashCollisions]) {
      for (const statement of postgresCreateTable(t).split(';\n')) await pool.query(statement);
    }
    repo = new MeshCoreRepository(drizzlePostgres(pool, { schema }) as never, 'postgres');
  }, 60_000);
  afterAll(async () => {
    await cleanupDb?.();
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM meshcore_nodes');
    await pool.query('DELETE FROM meshcore_neighbor_watch');
    await pool.query('DELETE FROM meshcore_path_hash_collisions');
  });

  shared(() => repo);
});

describe.skipIf(!mysqlAvailable)('path-hash collision repo — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanupDb: (() => Promise<void>) | undefined;
  let repo: MeshCoreRepository;

  beforeAll(async () => {
    ({ pool, cleanup: cleanupDb } = await createIsolatedMysqlDatabase('mcphc'));
    const tables = buildActiveSchema('mysql') as unknown as Record<string, unknown>;
    await pool.query(mysqlCreateTable(tables.meshcoreNodes));
    await pool.query(mysqlCreateTable(tables.meshcoreNeighborWatch));
    await pool.query(mysqlCreateTable(tables.meshcorePathHashCollisions));
    repo = new MeshCoreRepository(drizzleMysql(pool, { schema, mode: 'default' }) as never, 'mysql');
  }, 60_000);
  afterAll(async () => {
    await cleanupDb?.();
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM meshcore_nodes');
    await pool.query('DELETE FROM meshcore_neighbor_watch');
    await pool.query('DELETE FROM meshcore_path_hash_collisions');
  });

  shared(() => repo);
});
