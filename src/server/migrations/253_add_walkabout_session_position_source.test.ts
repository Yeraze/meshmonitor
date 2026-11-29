/**
 * Migration 253 (#6604): `coverage_walkabout_sessions.positionSource` on SQLite,
 * PostgreSQL and MySQL. PG/MySQL blocks use isolated databases and skip when
 * no container listens. Each backend creates the walkabout tables (248) first.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { migration as migration248, runMigration248Postgres, runMigration248Mysql } from './248_create_coverage_walkabout.js';
import { migration, runMigration253Postgres, runMigration253Mysql } from './253_add_walkabout_session_position_source.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

const INSERT = `INSERT INTO coverage_walkabout_sessions (id, sourceId, startedAt, createdAt, updatedAt) VALUES ('s1','src',1,1,1)`;

describe('Migration 253 — SQLite', () => {
  it('adds the column; existing rows read null; re-run keeps values', () => {
    const db = new Database(':memory:');
    migration248.up(db);
    db.exec(INSERT);
    migration.up(db);
    expect((db.prepare(`SELECT positionSource FROM coverage_walkabout_sessions`).get() as { positionSource: string | null }).positionSource).toBeNull();
    db.exec(`UPDATE coverage_walkabout_sessions SET positionSource = 'host'`);
    migration.up(db);
    expect((db.prepare(`SELECT positionSource FROM coverage_walkabout_sessions`).get() as { positionSource: string }).positionSource).toBe('host');
  });
});

describe.skipIf(!postgresAvailable)('Migration 253 — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig253'));
  });
  afterAll(async () => {
    await cleanup?.();
  });

  it('adds the column and is idempotent', async () => {
    const client = await pool.connect();
    try {
      await runMigration248Postgres(client);
      await runMigration253Postgres(client);
      await runMigration253Postgres(client);
    } finally {
      client.release();
    }
    const cols = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'coverage_walkabout_sessions' AND column_name = 'positionSource'`,
    );
    expect(cols.rows).toHaveLength(1);
  });
});

describe.skipIf(!mysqlAvailable)('Migration 253 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig253'));
  });
  afterAll(async () => {
    await cleanup?.();
  });

  it('adds the column and is idempotent', async () => {
    await runMigration248Mysql(pool);
    await runMigration253Mysql(pool);
    await runMigration253Mysql(pool);
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coverage_walkabout_sessions' AND COLUMN_NAME = 'positionSource'`,
    );
    expect(cols as unknown[]).toHaveLength(1);
  });
});
