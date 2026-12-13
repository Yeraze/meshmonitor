/**
 * Migration 266: create `meshcore_path_hash_collisions` (#6803).
 *
 * The seen-state behind `trigger.pathHashCollision` / `pathHashCollisionCleared`.
 * One row per colliding routing hash a source currently has, at each hash width
 * (1, 2 or 3 bytes): `(sourceId, width, hash)` is unique and `memberKeys` holds
 * the colliding public keys, lower case, sorted, comma-joined. A row is deleted
 * when its hash stops colliding, which re-arms it.
 *
 * Baseline marker: a sentinel row with `width = 0` and `hash = ''` (and empty
 * `memberKeys`). A source without it has never been evaluated; its first run
 * records the collisions that already exist and fires nothing.
 *
 * PER-SOURCE: every row carries a `sourceId`. Idempotent on all three backends:
 * `CREATE ... IF NOT EXISTS` (MySQL via the information_schema helper). No backfill.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 266';
const TABLE = 'meshcore_path_hash_collisions';
const UNIQUE_INDEX = 'meshcore_path_hash_collisions_uq';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        width INTEGER NOT NULL,
        hash TEXT NOT NULL,
        memberKeys TEXT NOT NULL,
        updatedAt INTEGER NOT NULL
      )
    `);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}(sourceId, width, hash)`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration266Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      width INTEGER NOT NULL,
      hash TEXT NOT NULL,
      "memberKeys" TEXT NOT NULL,
      "updatedAt" BIGINT NOT NULL
    )
  `);
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}("sourceId", width, hash)`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration266Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);
  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(64) NOT NULL,
      width INT NOT NULL,
      hash VARCHAR(16) NOT NULL,
      memberKeys TEXT NOT NULL,
      updatedAt BIGINT NOT NULL,
      UNIQUE KEY ${UNIQUE_INDEX} (sourceId, width, hash)
    )
  `);
  logger.info(`${LABEL} complete (MySQL)`);
}
