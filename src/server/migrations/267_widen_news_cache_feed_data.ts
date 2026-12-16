/**
 * Migration 267: widen MySQL `news_cache.feedData` from TEXT to MEDIUMTEXT (#6846).
 *
 * The baseline (migration 001) created the MySQL column as `TEXT NOT NULL`,
 * which MySQL/MariaDB cap at 65,535 bytes. The meshmonitor.org news feed is
 * now ~250 KB, so every refresh failed with
 * `Data too long for column 'feedData'`. MEDIUMTEXT holds up to 16 MiB.
 *
 * SQLite TEXT and PostgreSQL TEXT are unbounded, so those backends are no-ops.
 *
 * Idempotent: the MySQL path reads `information_schema.COLUMNS` and only
 * alters a column that is still `text` (or narrower).
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';

const LABEL = 'Migration 267';
const TABLE = 'news_cache';
const COLUMN = 'feedData';
const ALREADY_WIDE = new Set(['mediumtext', 'longtext']);

// ============ SQLite ============

export const migration = {
  up: (_db: Database): void => {
    logger.info(`${LABEL} (SQLite): no-op (TEXT is unbounded)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration267Postgres(_client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): no-op (TEXT is unbounded)`);
}

// ============ MySQL ============

export async function runMigration267Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  const [rows] = await pool.query(
    `SELECT DATA_TYPE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [TABLE, COLUMN],
  );
  const currentType = (rows as Array<{ DATA_TYPE?: string }>)[0]?.DATA_TYPE?.toLowerCase();
  if (currentType === undefined) {
    logger.debug(`${LABEL} (MySQL): ${TABLE}.${COLUMN} not found, skipping`);
    return;
  }
  if (ALREADY_WIDE.has(currentType)) {
    logger.debug(`${LABEL} (MySQL): ${TABLE}.${COLUMN} already ${currentType}, skipping`);
    return;
  }
  await pool.query(
    `ALTER TABLE ${TABLE} MODIFY COLUMN \`${COLUMN}\` MEDIUMTEXT
     CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL`,
  );
  logger.info(`${LABEL} (MySQL): ${TABLE}.${COLUMN} widened from ${currentType} to MEDIUMTEXT`);
}
