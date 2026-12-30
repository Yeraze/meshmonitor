/**
 * Migration 274: create `meshcore_observer_broker_presets`.
 *
 * MeshCore Analyzer Observer brokers an admin saved so every MeshCore source
 * can add them in one click, next to the built-in presets. GLOBAL by design —
 * no sourceId: one broker serves many sources.
 *
 * Holds no secrets: a saved broker is its URL, login mode, token audience
 * (column `audience`: named so it is not mistaken for a secret) and
 * certificate check. A username/password broker's login is still stored per
 * source (meshcore_observer_credentials), as it is for a hand-typed row.
 *
 * Idempotent on all three backends: pure `CREATE ... IF NOT EXISTS` (MySQL via
 * the information_schema helper). No backfill.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 274';
const TABLE = 'meshcore_observer_broker_presets';
const NAME_INDEX = 'meshcore_observer_broker_presets_name_idx';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);

    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        authMode TEXT NOT NULL DEFAULT 'token',
        audience TEXT,
        verifyTls INTEGER NOT NULL DEFAULT 1,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      )
    `);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${NAME_INDEX} ON ${TABLE}(name)`);

    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    logger.info(`${LABEL} down (SQLite): dropping ${TABLE}`);
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration274Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      "authMode" TEXT NOT NULL DEFAULT 'token',
      audience TEXT,
      "verifyTls" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" BIGINT NOT NULL,
      "updatedAt" BIGINT NOT NULL
    )
  `);
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${NAME_INDEX} ON ${TABLE}(name)`);

  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration274Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);

  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(64) NOT NULL,
      url VARCHAR(255) NOT NULL,
      authMode VARCHAR(16) NOT NULL DEFAULT 'token',
      audience VARCHAR(255),
      verifyTls BOOLEAN NOT NULL DEFAULT true,
      createdAt BIGINT NOT NULL,
      updatedAt BIGINT NOT NULL,
      UNIQUE KEY ${NAME_INDEX} (name)
    )
  `);

  logger.info(`${LABEL} complete (MySQL)`);
}
