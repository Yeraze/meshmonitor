/**
 * MeshCoreObserverBrokerPresetsRepository + migration 274 on all three
 * backends. The PG/MySQL suites skip silently without the test containers;
 * confirm via numPendingTests.
 */
import Database from 'better-sqlite3';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import * as schema from '../schema/index.js';
import {
  MeshCoreObserverBrokerPresetsRepository,
  type MeshCoreObserverBrokerPresetInput,
} from './meshcoreObserverBrokerPresets.js';
import {
  migration,
  runMigration274Postgres,
  runMigration274Mysql,
} from '../../server/migrations/274_create_meshcore_observer_broker_presets.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from './test-utils.js';

const FL_MESH: MeshCoreObserverBrokerPresetInput = {
  name: 'FL Mesh',
  url: 'wss://mcmqtt.jntconnections.com:443',
  authMode: 'token',
  tokenAudience: 'mcmqtt.jntconnections.com',
  verifyTls: true,
};

function crudSuite(getRepo: () => MeshCoreObserverBrokerPresetsRepository) {
  it('creates, reads back booleans and nulls, updates, and deletes', async () => {
    const repo = getRepo();
    expect(await repo.listAsync()).toEqual([]);

    const created = await repo.createAsync(FL_MESH, 1000);
    expect(created).toMatchObject({ ...FL_MESH, createdAt: 1000, updatedAt: 1000 });
    expect(created.id).toBeGreaterThan(0);

    const password = await repo.createAsync(
      { name: 'Alpha Regional', url: 'mqtts://a.example.org:8883', authMode: 'password', tokenAudience: null, verifyTls: false },
      2000,
    );
    expect(password).toMatchObject({ authMode: 'password', tokenAudience: null, verifyTls: false });
    // Sorted by name.
    expect((await repo.listAsync()).map((p) => p.name)).toEqual(['Alpha Regional', 'FL Mesh']);

    const updated = await repo.updateAsync(created.id, { ...FL_MESH, name: 'FL Mesh US', verifyTls: false }, 3000);
    expect(updated).toMatchObject({ name: 'FL Mesh US', verifyTls: false, createdAt: 1000, updatedAt: 3000 });
    expect(await repo.updateAsync(999999, FL_MESH)).toBeNull();

    expect(await repo.isNameTakenAsync('fl mesh us')).toBe(true);
    expect(await repo.isNameTakenAsync('FL Mesh US', created.id)).toBe(false);
    expect(await repo.isNameTakenAsync('nope')).toBe(false);

    expect(await repo.deleteAsync(created.id)).toBe(true);
    expect(await repo.deleteAsync(created.id)).toBe(false);
    expect(await repo.getAsync(created.id)).toBeNull();
    expect((await repo.listAsync()).map((p) => p.id)).toEqual([password.id]);
  });
}

describe('MeshCoreObserverBrokerPresetsRepository — SQLite', () => {
  const db = new Database(':memory:');
  migration.up(db);
  migration.up(db); // idempotent
  const repo = new MeshCoreObserverBrokerPresetsRepository(drizzleSqlite(db, { schema }), 'sqlite');
  afterAll(() => db.close());
  crudSuite(() => repo);
});

describe.skipIf(!postgresAvailable)('MeshCoreObserverBrokerPresetsRepository — PostgreSQL (container)', () => {
  let repo: MeshCoreObserverBrokerPresetsRepository;
  let cleanup: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    const isolated = await createIsolatedPostgresDatabase('mcobserverpresets');
    cleanup = isolated.cleanup;
    const client = await isolated.pool.connect();
    try {
      await runMigration274Postgres(client);
      await runMigration274Postgres(client);
    } finally {
      client.release();
    }
    repo = new MeshCoreObserverBrokerPresetsRepository(drizzlePostgres(isolated.pool, { schema }) as never, 'postgres');
  });
  afterAll(async () => {
    await cleanup?.();
  });
  crudSuite(() => repo);
});

describe.skipIf(!mysqlAvailable)('MeshCoreObserverBrokerPresetsRepository — MySQL (container)', () => {
  let repo: MeshCoreObserverBrokerPresetsRepository;
  let cleanup: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    const isolated = await createIsolatedMysqlDatabase('mcobserverpresets');
    cleanup = isolated.cleanup;
    await runMigration274Mysql(isolated.pool);
    await runMigration274Mysql(isolated.pool);
    repo = new MeshCoreObserverBrokerPresetsRepository(drizzleMysql(isolated.pool, { schema, mode: 'default' }) as never, 'mysql');
  });
  afterAll(async () => {
    await cleanup?.();
  });
  crudSuite(() => repo);
});
