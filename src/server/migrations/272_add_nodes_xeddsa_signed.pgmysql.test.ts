/**
 * Migration 272 — PostgreSQL / MySQL container behaviour (isolated DBs).
 * A silent skip still reports success; confirm via `numPendingTests`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { runMigration272Postgres, runMigration272Mysql } from './272_add_nodes_xeddsa_signed.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

// Past 2^31, so a 32-bit column would overflow.
const LATE = 4_000_000_000;

describe.skipIf(!postgresAvailable)('migration 272 — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig272'));
    await pool.query('DROP TABLE IF EXISTS nodes CASCADE');
    await pool.query('CREATE TABLE nodes ("nodeNum" BIGINT PRIMARY KEY)');
    await pool.query('INSERT INTO nodes ("nodeNum") VALUES (1)');
  });
  afterAll(async () => { await cleanup?.(); });

  it('adds both columns, is idempotent, and round-trips', async () => {
    const client = await pool.connect();
    try {
      await runMigration272Postgres(client);
      await runMigration272Postgres(client);
    } finally {
      client.release();
    }
    const read = async () => (await pool.query('SELECT "hasXeddsaSigned" AS s, "lastSignedAt" AS t FROM nodes')).rows[0];
    expect(await read()).toEqual({ s: null, t: null });
    await pool.query('UPDATE nodes SET "hasXeddsaSigned" = true, "lastSignedAt" = $1', [LATE]);
    const row = await read();
    expect([row.s, Number(row.t)]).toEqual([true, LATE]);
  });
});

describe.skipIf(!mysqlAvailable)('migration 272 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig272'));
    await pool.query('DROP TABLE IF EXISTS nodes');
    await pool.query('CREATE TABLE nodes (nodeNum BIGINT PRIMARY KEY)');
    await pool.query('INSERT INTO nodes (nodeNum) VALUES (1)');
  });
  afterAll(async () => { await cleanup?.(); });

  it('adds both columns, is idempotent, and round-trips', async () => {
    await runMigration272Mysql(pool);
    await runMigration272Mysql(pool);
    const read = async () => ((await pool.query('SELECT hasXeddsaSigned AS s, lastSignedAt AS t FROM nodes'))[0] as any[])[0];
    expect(await read()).toEqual({ s: null, t: null });
    await pool.query('UPDATE nodes SET hasXeddsaSigned = TRUE, lastSignedAt = ?', [LATE]);
    const row = await read();
    expect([row.s, Number(row.t)]).toEqual([1, LATE]);
  });
});
