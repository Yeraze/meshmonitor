/**
 * Migration 261: create `reticulum_blocked_destinations` (issue #6743).
 *
 * One row per (source, destination hash) the source drops at ingest: an
 * inbound LXMF message from a blocked hash is never stored and fires no
 * notification, event or automation. The list is shared by every user of the
 * source. `blockedAt` is ms epoch; `blockedBy` is the user id (null for an
 * API token with no user); `note` is optional operator text.
 * PER-SOURCE — every row carries a `sourceId`.
 *
 * Idempotent on all three backends: pure `CREATE ... IF NOT EXISTS` (MySQL via
 * the information_schema helper). No backfill.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 261';
const TABLE = 'reticulum_blocked_destinations';
const UNIQUE_INDEX = 'reticulum_blocked_dest_source_hash_uq';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        destinationHash TEXT NOT NULL,
        blockedAt INTEGER NOT NULL,
        blockedBy INTEGER,
        note TEXT
      )
    `);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}(sourceId, destinationHash)`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration261Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      "destinationHash" TEXT NOT NULL,
      "blockedAt" BIGINT NOT NULL,
      "blockedBy" INTEGER,
      note TEXT
    )
  `);
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}("sourceId", "destinationHash")`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration261Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);
  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(191) NOT NULL,
      destinationHash VARCHAR(64) NOT NULL,
      blockedAt BIGINT NOT NULL,
      blockedBy INT NULL,
      note TEXT NULL,
      UNIQUE KEY ${UNIQUE_INDEX} (sourceId, destinationHash)
    )
  `);
  logger.info(`${LABEL} complete (MySQL)`);
}
