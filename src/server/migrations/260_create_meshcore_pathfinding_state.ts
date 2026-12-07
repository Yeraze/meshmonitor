/**
 * Migration 260: create `meshcore_pathfinding_state` (issue #6748).
 *
 * One row per (source, companion contact) that Auto-Pathfinding has flooded a
 * path discovery to. Holds the miss counter that stops automatic floods after
 * 3 unanswered discoveries, plus the attempt / answer times the UI counts.
 * Persisted so a restart or a settings save never resets the give-up state
 * (CLAUDE.md mesh checklist Q3). PER-SOURCE: every row carries a `sourceId`.
 *
 * Idempotent on all three backends: pure `CREATE ... IF NOT EXISTS` (MySQL via
 * the information_schema helper). No backfill.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 260';
const TABLE = 'meshcore_pathfinding_state';
const UNIQUE_INDEX = 'meshcore_pathfinding_state_source_key_uq';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        publicKey TEXT NOT NULL,
        consecutiveMisses INTEGER NOT NULL DEFAULT 0,
        lastAttemptAt INTEGER,
        lastAnsweredAt INTEGER,
        lastMissAt INTEGER,
        lastHeardResetAt INTEGER,
        updatedAt INTEGER NOT NULL
      )
    `);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}(sourceId, publicKey)`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration260Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      "publicKey" TEXT NOT NULL,
      "consecutiveMisses" INTEGER NOT NULL DEFAULT 0,
      "lastAttemptAt" BIGINT,
      "lastAnsweredAt" BIGINT,
      "lastMissAt" BIGINT,
      "lastHeardResetAt" BIGINT,
      "updatedAt" BIGINT NOT NULL
    )
  `);
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}("sourceId", "publicKey")`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration260Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);
  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(64) NOT NULL,
      publicKey VARCHAR(64) NOT NULL,
      consecutiveMisses INT NOT NULL DEFAULT 0,
      lastAttemptAt BIGINT,
      lastAnsweredAt BIGINT,
      lastMissAt BIGINT,
      lastHeardResetAt BIGINT,
      updatedAt BIGINT NOT NULL,
      UNIQUE KEY ${UNIQUE_INDEX} (sourceId, publicKey)
    )
  `);
  logger.info(`${LABEL} complete (MySQL)`);
}
