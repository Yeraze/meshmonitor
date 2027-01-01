/**
 * Migration 277 — PostgreSQL / MySQL container behaviour (isolated DBs).
 * A silent skip still reports success; confirm via `numPendingTests`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { runMigration277Postgres, runMigration277Mysql } from './277_add_meshcore_observer_report.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

describe.skipIf(!postgresAvailable)('migration 277 — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig277'));
    await pool.query('DROP TABLE IF EXISTS meshcore_messages CASCADE');
    await pool.query('CREATE TABLE meshcore_messages ("id" BIGINT PRIMARY KEY)');
    await pool.query('INSERT INTO meshcore_messages ("id") VALUES (1)');
  });
  afterAll(async () => { await cleanup?.(); });

  it('adds the column, is idempotent, and round-trips', async () => {
    const client = await pool.connect();
    try {
      await runMigration277Postgres(client);
      await runMigration277Postgres(client);
    } finally {
      client.release();
    }
    const read = async () => (await pool.query('SELECT "observerReport" AS s FROM meshcore_messages')).rows[0];
    expect(await read()).toEqual({ s: null });
    await pool.query(`UPDATE meshcore_messages SET "observerReport" = 'foo'`);
    expect((await read()).s).toBe('foo');
  });
});

describe.skipIf(!mysqlAvailable)('migration 277 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig277'));
    await pool.query('DROP TABLE IF EXISTS meshcore_messages');
    await pool.query('CREATE TABLE meshcore_messages (id BIGINT PRIMARY KEY)');
    await pool.query('INSERT INTO meshcore_messages (id) VALUES (1)');
  });
  afterAll(async () => { await cleanup?.(); });

  it('adds the column, is idempotent, and round-trips', async () => {
    await runMigration277Mysql(pool);
    await runMigration277Mysql(pool);
    const read = async () => ((await pool.query('SELECT observerReport AS s FROM meshcore_messages'))[0] as any[])[0];
    expect(await read()).toEqual({ s: null });
    await pool.query(`UPDATE meshcore_messages SET observerReport = 'foo'`);
    expect((await read()).s).toBe('foo');
  });
});
