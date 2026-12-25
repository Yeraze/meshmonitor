/**
 * Migration 270 — PostgreSQL / MySQL container behaviour (isolated DBs).
 * A silent skip still reports success; confirm via `numPendingTests`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { runMigration270Postgres, runMigration270Mysql } from './270_add_meshcore_acl_login_self_key.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

// Past 2^31, so a 32-bit column would overflow.
const KEY = 'b'.repeat(64);

describe.skipIf(!postgresAvailable)('migration 270 — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanup: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig270'));
    await pool.query('DROP TABLE IF EXISTS meshcore_nodes CASCADE');
    await pool.query(`
      CREATE TABLE meshcore_nodes (
        "publicKey" TEXT NOT NULL,
        "sourceId" TEXT NOT NULL,
        "createdAt" BIGINT NOT NULL,
        PRIMARY KEY ("sourceId", "publicKey")
      )
    `);
    await pool.query(`INSERT INTO meshcore_nodes ("publicKey", "sourceId", "createdAt") VALUES ('room', 'src-a', 1)`);
  });

  afterAll(async () => {
    await cleanup?.();
  });

  it('adds a nullable text column, is idempotent, and round-trips', async () => {
    const client = await pool.connect();
    try {
      await runMigration270Postgres(client);
      await expect(runMigration270Postgres(client)).resolves.toBeUndefined();
    } finally {
      client.release();
    }
    const { rows: before } = await pool.query(`SELECT "aclLoginSelfKey" FROM meshcore_nodes`);
    expect(before[0].aclLoginSelfKey).toBeNull();
    await pool.query(`UPDATE meshcore_nodes SET "aclLoginSelfKey" = '${KEY}'`);
    const { rows } = await pool.query(`SELECT "aclLoginSelfKey" FROM meshcore_nodes`);
    expect(rows[0].aclLoginSelfKey).toBe(KEY);
    const { rows: cols } = await pool.query(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'meshcore_nodes' AND column_name = 'aclLoginSelfKey'`,
    );
    expect(cols[0]).toEqual({ data_type: 'text', is_nullable: 'YES' });
  });
});

describe.skipIf(!mysqlAvailable)('migration 270 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig270'));
    await pool.query('DROP TABLE IF EXISTS meshcore_nodes');
    await pool.query(`
      CREATE TABLE meshcore_nodes (
        publicKey VARCHAR(64) NOT NULL,
        sourceId VARCHAR(64) NOT NULL,
        createdAt BIGINT NOT NULL,
        PRIMARY KEY (sourceId, publicKey)
      )
    `);
    await pool.query(`INSERT INTO meshcore_nodes (publicKey, sourceId, createdAt) VALUES ('room', 'src-a', 1)`);
  });

  afterAll(async () => {
    await cleanup?.();
  });

  it('adds a nullable text column, is idempotent, and round-trips', async () => {
    await runMigration270Mysql(pool);
    await expect(runMigration270Mysql(pool)).resolves.toBeUndefined();
    const [before] = await pool.query(`SELECT aclLoginSelfKey FROM meshcore_nodes`);
    expect((before as any[])[0].aclLoginSelfKey).toBeNull();
    await pool.query(`UPDATE meshcore_nodes SET aclLoginSelfKey = '${KEY}'`);
    const [rows] = await pool.query(`SELECT aclLoginSelfKey FROM meshcore_nodes`);
    expect((rows as any[])[0].aclLoginSelfKey).toBe(KEY);
    const [cols] = await pool.query(
      `SELECT DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'meshcore_nodes' AND COLUMN_NAME = 'aclLoginSelfKey'`,
    );
    expect((cols as any[])[0].DATA_TYPE).toBe('varchar');
    expect((cols as any[])[0].IS_NULLABLE).toBe('YES');
  });
});
