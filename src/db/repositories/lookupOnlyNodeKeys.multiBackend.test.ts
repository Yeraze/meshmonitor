/**
 * #6800 Phase 2B: LookupOnlyNodeKeysRepository (per-broker public keys of
 * lookup-only MQTT bridges) on SQLite, PostgreSQL and MySQL. Each PG/MySQL
 * fixture owns an isolated database and skips silently when the containers
 * are down: confirm coverage via `numPendingTests`.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import type pg from 'pg';
import type mysql from 'mysql2/promise';
import * as schema from '../schema/index.js';
import { buildActiveSchema } from '../activeSchema.js';
import { LookupOnlyNodeKeysRepository } from './lookupOnlyNodeKeys.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';
import { postgresCreateTable, mysqlCreateTable } from '../../server/test-helpers/drizzleDdl.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from './test-utils.js';

/** Above 2^31: a signed 32-bit column would overflow. */
const BIG = 0xfeedbeef;
const A = 'mqtt://a.example:1883';
const B = 'mqtts://b.example:8883';

function shared(getRepo: () => LookupOnlyNodeKeysRepository) {
  it('upserts one row per (source, node, broker) and updates it in place', async () => {
    const repo = getRepo();
    await repo.upsertKey('src-a', BIG, A, 'key1', 1000);
    await repo.upsertKey('src-a', BIG, B, 'key2', 1000);
    await repo.upsertKey('src-a', BIG, A, 'key1b', 2000);
    const rows = (await repo.listKeysForNode(['src-a'], BIG)).sort((x, y) => x.broker.localeCompare(y.broker));
    expect(rows).toEqual([
      { sourceId: 'src-a', nodeNum: BIG, broker: A, publicKey: 'key1b', lastSeenAt: 2000 },
      { sourceId: 'src-a', nodeNum: BIG, broker: B, publicKey: 'key2', lastSeenAt: 1000 },
    ]);
    expect(typeof rows[0].nodeNum).toBe('number');
  });

  it('records nothing for a blank key or broker', async () => {
    const repo = getRepo();
    await repo.upsertKey('src-a', 1, A, '');
    await repo.upsertKey('src-a', 1, A, null);
    await repo.upsertKey('src-a', 1, '', 'k');
    expect(await repo.listKeys(['src-a'])).toEqual([]);
  });

  it('lists across the given sources only, optionally narrowed to node numbers', async () => {
    const repo = getRepo();
    await repo.upsertKey('src-a', 1, A, 'a1');
    await repo.upsertKey('src-a', 2, A, 'a2');
    await repo.upsertKey('src-b', 1, A, 'b1');
    await repo.upsertKey('src-c', 1, A, 'c1');
    const keys = (rows: Array<{ publicKey: string }>) => rows.map((r) => r.publicKey).sort();
    expect(keys(await repo.listKeys(['src-a', 'src-b'], [1]))).toEqual(['a1', 'b1']);
    expect(keys(await repo.listKeys(['src-a']))).toEqual(['a1', 'a2']);
    expect(await repo.listKeys([])).toEqual([]);
    expect(await repo.listKeys(['src-a'], [])).toEqual([]);
  });

  it('deletes by source, by node, and by age, one source at a time', async () => {
    const repo = getRepo();
    await repo.upsertKey('src-a', 1, A, 'old', 100);
    await repo.upsertKey('src-a', 2, A, 'new', 900);
    await repo.upsertKey('src-b', 1, A, 'other-old', 100);
    expect(await repo.deleteOlderThan('src-a', 500)).toBe(1);
    expect((await repo.listKeys(['src-a'])).map((r) => r.publicKey)).toEqual(['new']);
    expect(await repo.listKeys(['src-b'])).toHaveLength(1);

    await repo.deleteForNode('src-a', 2);
    expect(await repo.listKeys(['src-a'])).toEqual([]);

    await repo.upsertKey('src-a', 3, A, 'x');
    await repo.deleteBySourceId('src-b');
    expect(await repo.listKeys(['src-b'])).toEqual([]);
    expect(await repo.listKeys(['src-a'])).toHaveLength(1);

    await repo.deleteAllSources();
    expect(await repo.listKeys(['src-a'])).toEqual([]);
  });

  it('refuses a missing sourceId', async () => {
    const repo = getRepo();
    await expect(repo.upsertKey('', 1, A, 'k')).rejects.toThrow(/sourceId/);
    await expect(repo.deleteBySourceId('')).rejects.toThrow(/sourceId/);
    await expect(repo.deleteOlderThan('', 1)).rejects.toThrow(/sourceId/);
  });
}

describe('lookup-only node keys repo — SQLite', () => {
  let db: Database.Database;
  let repo: LookupOnlyNodeKeysRepository;
  beforeEach(() => {
    const t = createTestDb();
    db = t.sqlite;
    repo = new LookupOnlyNodeKeysRepository(t.db, 'sqlite');
  });
  afterEach(() => db.close());
  shared(() => repo);
});

describe.skipIf(!postgresAvailable)('lookup-only node keys repo — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanupDb: (() => Promise<void>) | undefined;
  let repo: LookupOnlyNodeKeysRepository;

  beforeAll(async () => {
    ({ pool, cleanup: cleanupDb } = await createIsolatedPostgresDatabase('lonk'));
    const tables = buildActiveSchema('postgres') as unknown as Record<string, unknown>;
    for (const statement of postgresCreateTable(tables.lookupOnlyNodeKeys).split(';\n')) await pool.query(statement);
    repo = new LookupOnlyNodeKeysRepository(drizzlePostgres(pool, { schema }) as never, 'postgres');
  }, 60_000);
  afterAll(async () => {
    await cleanupDb?.();
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM lookup_only_node_keys');
  });

  shared(() => repo);
});

describe.skipIf(!mysqlAvailable)('lookup-only node keys repo — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanupDb: (() => Promise<void>) | undefined;
  let repo: LookupOnlyNodeKeysRepository;

  beforeAll(async () => {
    ({ pool, cleanup: cleanupDb } = await createIsolatedMysqlDatabase('lonk'));
    const tables = buildActiveSchema('mysql') as unknown as Record<string, unknown>;
    await pool.query(mysqlCreateTable(tables.lookupOnlyNodeKeys));
    repo = new LookupOnlyNodeKeysRepository(drizzleMysql(pool, { schema, mode: 'default' }) as never, 'mysql');
  }, 60_000);
  afterAll(async () => {
    await cleanupDb?.();
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM lookup_only_node_keys');
  });

  shared(() => repo);
});
