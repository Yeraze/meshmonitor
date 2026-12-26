/**
 * Migration 271: create `meshcore_neighbor_snr` (issue #6948).
 *
 * SNR history of a MeshCore repeater's neighbours, one row per neighbour per
 * successful neighbour read. PER-SOURCE: every row carries a `sourceId`.
 *
 * Idempotent on all three backends: pure `CREATE ... IF NOT EXISTS` (MySQL via
 * the information_schema helper). No backfill: past polls were not kept.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 271';
const TABLE = 'meshcore_neighbor_snr';
const LINK_INDEX = 'meshcore_neighbor_snr_link_idx';
const TIME_INDEX = 'meshcore_neighbor_snr_time_idx';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);

    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        publicKey TEXT NOT NULL,
        neighborPublicKey TEXT NOT NULL,
        snr REAL NOT NULL,
        lastHeardSecs INTEGER,
        timestamp INTEGER NOT NULL
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS ${LINK_INDEX} ON ${TABLE}(sourceId, publicKey, neighborPublicKey, timestamp)`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${TIME_INDEX} ON ${TABLE}(sourceId, timestamp)`);

    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    logger.info(`${LABEL} down (SQLite): dropping ${TABLE}`);
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration271Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      "publicKey" TEXT NOT NULL,
      "neighborPublicKey" TEXT NOT NULL,
      snr REAL NOT NULL,
      "lastHeardSecs" INTEGER,
      "timestamp" BIGINT NOT NULL
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS ${LINK_INDEX} ON ${TABLE}("sourceId", "publicKey", "neighborPublicKey", "timestamp")`);
  await client.query(`CREATE INDEX IF NOT EXISTS ${TIME_INDEX} ON ${TABLE}("sourceId", "timestamp")`);

  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration271Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);

  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(64) NOT NULL,
      publicKey VARCHAR(64) NOT NULL,
      neighborPublicKey VARCHAR(64) NOT NULL,
      snr DOUBLE NOT NULL,
      lastHeardSecs INT,
      \`timestamp\` BIGINT NOT NULL,
      INDEX ${LINK_INDEX} (sourceId, publicKey, neighborPublicKey, \`timestamp\`),
      INDEX ${TIME_INDEX} (sourceId, \`timestamp\`)
    )
  `);

  logger.info(`${LABEL} complete (MySQL)`);
}
