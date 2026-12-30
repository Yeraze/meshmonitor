/**
 * Migration 275 — PostgreSQL / MySQL container behaviour (isolated DBs).
 * A silent skip still reports success; confirm via `numPendingTests`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { runMigration275Postgres, runMigration275Mysql } from './275_add_beacon_offer_channel_use_aead.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

describe.skipIf(!postgresAvailable)('migration 275 — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig275'));
    await pool.query('DROP TABLE IF EXISTS mesh_beacon_offers CASCADE');
    await pool.query('CREATE TABLE mesh_beacon_offers ("nodeNum" BIGINT PRIMARY KEY)');
    await pool.query('INSERT INTO mesh_beacon_offers ("nodeNum") VALUES (1)');
  });
  afterAll(async () => { await cleanup?.(); });

  it('adds the column, is idempotent, and round-trips', async () => {
    const client = await pool.connect();
    try {
      await runMigration275Postgres(client);
      await runMigration275Postgres(client);
    } finally {
      client.release();
    }
    const read = async () => (await pool.query('SELECT "offerChannelUseAead" AS s FROM mesh_beacon_offers')).rows[0];
    expect(await read()).toEqual({ s: null });
    await pool.query('UPDATE mesh_beacon_offers SET "offerChannelUseAead" = true');
    expect((await read()).s).toBe(true);
  });
});

describe.skipIf(!mysqlAvailable)('migration 275 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig275'));
    await pool.query('DROP TABLE IF EXISTS mesh_beacon_offers');
    await pool.query('CREATE TABLE mesh_beacon_offers (nodeNum BIGINT PRIMARY KEY)');
    await pool.query('INSERT INTO mesh_beacon_offers (nodeNum) VALUES (1)');
  });
  afterAll(async () => { await cleanup?.(); });

  it('adds the column, is idempotent, and round-trips', async () => {
    await runMigration275Mysql(pool);
    await runMigration275Mysql(pool);
    const read = async () => ((await pool.query('SELECT offerChannelUseAead AS s FROM mesh_beacon_offers'))[0] as any[])[0];
    expect(await read()).toEqual({ s: null });
    await pool.query('UPDATE mesh_beacon_offers SET offerChannelUseAead = TRUE');
    expect((await read()).s).toBe(1);
  });
});
