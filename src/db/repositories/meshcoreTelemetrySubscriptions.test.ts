/**
 * MeshCoreTelemetrySubscriptionsRepository (#6695) on SQLite, PostgreSQL and
 * MySQL, with the table built by migration 257 itself (run twice: idempotent).
 * Includes source isolation. PG/MySQL skip silently without the containers.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import * as schema from '../schema/index.js';
import { MeshCoreTelemetrySubscriptionsRepository } from './meshcoreTelemetrySubscriptions.js';
import {
  migration as migration257,
  runMigration257Postgres,
  runMigration257Mysql,
} from '../../server/migrations/257_add_meshcore_telemetry_subscriptions.js';
import { postgresAvailable, mysqlAvailable, createIsolatedPostgresDatabase, createIsolatedMysqlDatabase } from './test-utils.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

const A = 'src-a';
const B = 'src-b';
const KEY = 'ab'.repeat(32);
const DEFAULTS = { voltageDelta: 0.1, temperatureDelta: 1 };
// Above 2^31: the tag column must be BIGINT on PostgreSQL / MySQL.
const TAG = 0xfedcba98;

function runSuite(getRepo: () => MeshCoreTelemetrySubscriptionsRepository, clear: () => Promise<void>) {
  let repo: MeshCoreTelemetrySubscriptionsRepository;
  beforeEach(async () => {
    await clear();
    repo = getRepo();
  });

  it('requires a sourceId', async () => {
    await expect(repo.get('', KEY)).rejects.toThrow(/sourceId/);
    await expect(repo.listEnabled('')).rejects.toThrow(/sourceId/);
    await expect(repo.put('', KEY, {}, DEFAULTS)).rejects.toThrow(/sourceId/);
    await expect(repo.deleteBySourceId('')).rejects.toThrow(/sourceId/);
  });

  it('inserts with defaults, then updates in place (key is case-insensitive)', async () => {
    await repo.put(A, KEY.toUpperCase(), { enabled: true }, DEFAULTS, 1000);
    let row = await repo.get(A, KEY);
    expect(row).toMatchObject({ publicKey: KEY, enabled: true, voltageDelta: 0.1, temperatureDelta: 1, missCount: 0, pushTag: null });

    await repo.put(A, KEY, { voltageDelta: 0.25 }, DEFAULTS, 2000);
    await repo.update(A, KEY, { pushTag: TAG, expiresAt: 5_000_000_000_000, scope: 'de-by', lastError: 'no_reply' }, 3000);
    row = await repo.get(A, KEY);
    expect(row).toMatchObject({
      enabled: true, voltageDelta: 0.25, temperatureDelta: 1, pushTag: TAG,
      expiresAt: 5_000_000_000_000, scope: 'de-by', lastError: 'no_reply', updatedAt: 3000,
    });
  });

  it('keeps sources apart', async () => {
    await repo.put(A, KEY, { enabled: true }, DEFAULTS);
    await repo.put(B, KEY, { enabled: false }, DEFAULTS);
    expect((await repo.listEnabled(A)).map((r) => r.sourceId)).toEqual([A]);
    expect(await repo.listEnabled(B)).toEqual([]);

    await repo.update(B, KEY, { pushTag: 7 });
    expect((await repo.get(A, KEY))?.pushTag).toBeNull();

    await repo.deleteBySourceId(B);
    expect(await repo.get(B, KEY)).toBeNull();
    expect(await repo.get(A, KEY)).not.toBeNull();
  });
}

describe('MeshCoreTelemetrySubscriptionsRepository — SQLite (migration registry)', () => {
  let t: ReturnType<typeof createTestDb>;
  beforeAll(() => { t = createTestDb(); });
  afterAll(() => { t.sqlite.close(); });

  it('migration 257 is idempotent on SQLite', () => {
    expect(() => migration257.up(t.sqlite)).not.toThrow();
    expect(() => migration257.up(t.sqlite)).not.toThrow();
  });

  runSuite(
    () => new MeshCoreTelemetrySubscriptionsRepository(t.db, 'sqlite'),
    async () => { t.sqlite.prepare('DELETE FROM meshcore_telemetry_subscriptions').run(); },
  );
});

describe('MeshCoreTelemetrySubscriptionsRepository — bare SQLite table from migration 257', () => {
  const sqlite = new Database(':memory:');
  migration257.up(sqlite);
  migration257.up(sqlite);
  const db = drizzleSqlite(sqlite, { schema });
  afterAll(() => sqlite.close());
  runSuite(
    () => new MeshCoreTelemetrySubscriptionsRepository(db, 'sqlite'),
    async () => { sqlite.prepare('DELETE FROM meshcore_telemetry_subscriptions').run(); },
  );
});

describe.skipIf(!postgresAvailable)('MeshCoreTelemetrySubscriptionsRepository — PostgreSQL (container)', () => {
  let pool: import('pg').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzlePostgres>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig257'));
    const client = await pool.connect();
    try {
      await runMigration257Postgres(client);
      await runMigration257Postgres(client);
    } finally {
      client.release();
    }
    db = drizzlePostgres(pool, { schema });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCoreTelemetrySubscriptionsRepository(db as never, 'postgres'),
    async () => { await pool.query('DELETE FROM meshcore_telemetry_subscriptions'); },
  );
});

describe.skipIf(!mysqlAvailable)('MeshCoreTelemetrySubscriptionsRepository — MySQL (container)', () => {
  let pool: import('mysql2/promise').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzleMysql>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig257'));
    await runMigration257Mysql(pool);
    await runMigration257Mysql(pool);
    db = drizzleMysql(pool, { schema, mode: 'default' });
  });
  afterAll(async () => { await cleanup?.(); });

  runSuite(
    () => new MeshCoreTelemetrySubscriptionsRepository(db as never, 'mysql'),
    async () => { await pool.query('DELETE FROM meshcore_telemetry_subscriptions'); },
  );
});
