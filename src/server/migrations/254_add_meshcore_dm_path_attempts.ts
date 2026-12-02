/**
 * Migration 254: create `meshcore_dm_path_attempts` (issue #6634).
 *
 * One row per MeshCore DM attempt MeshMonitor sent: the route the Companion
 * used (cached out path, or flood) and the outcome (pending, delivered,
 * timeout). The path suggester learns link reliability from it.
 * PER-SOURCE — every row carries a `sourceId`.
 *
 * Idempotent on all three backends: pure `CREATE ... IF NOT EXISTS` (MySQL via
 * the information_schema helper). No backfill; the table fills from live sends.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 254';
const TABLE = 'meshcore_dm_path_attempts';
const CONTACT_INDEX = 'meshcore_dm_path_attempts_contact_idx';
const TIME_INDEX = 'meshcore_dm_path_attempts_time_idx';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);

    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        messageId TEXT NOT NULL,
        contactPublicKey TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        pathHex TEXT,
        hashBytes INTEGER,
        outcome TEXT NOT NULL,
        sentAt INTEGER NOT NULL,
        resolvedAt INTEGER
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS ${CONTACT_INDEX} ON ${TABLE}(sourceId, contactPublicKey, sentAt)`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${TIME_INDEX} ON ${TABLE}(sourceId, sentAt)`);

    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    logger.info(`${LABEL} down (SQLite): dropping ${TABLE}`);
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration254Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      "messageId" TEXT NOT NULL,
      "contactPublicKey" TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      "pathHex" TEXT,
      "hashBytes" INTEGER,
      outcome TEXT NOT NULL,
      "sentAt" BIGINT NOT NULL,
      "resolvedAt" BIGINT
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS ${CONTACT_INDEX} ON ${TABLE}("sourceId", "contactPublicKey", "sentAt")`);
  await client.query(`CREATE INDEX IF NOT EXISTS ${TIME_INDEX} ON ${TABLE}("sourceId", "sentAt")`);

  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration254Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);

  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(64) NOT NULL,
      messageId VARCHAR(64) NOT NULL,
      contactPublicKey VARCHAR(64) NOT NULL,
      attempt INT NOT NULL,
      pathHex VARCHAR(512),
      hashBytes INT,
      outcome VARCHAR(16) NOT NULL,
      sentAt BIGINT NOT NULL,
      resolvedAt BIGINT,
      INDEX ${CONTACT_INDEX} (sourceId, contactPublicKey, sentAt),
      INDEX ${TIME_INDEX} (sourceId, sentAt)
    )
  `);

  logger.info(`${LABEL} complete (MySQL)`);
}
