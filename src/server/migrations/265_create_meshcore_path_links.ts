/**
 * Migration 265: create `meshcore_path_links`.
 *
 * Links between MeshCore nodes learned passively from the relay paths of
 * packets a source heard (no transmissions). One row per undirected pair, with
 * `nodeA < nodeB` (lower-case 64-hex public keys), a first/last-seen time (ms)
 * and an observation count. PER-SOURCE: every row carries a `sourceId`.
 *
 * Idempotent on all three backends: `CREATE ... IF NOT EXISTS` (MySQL via the
 * information_schema helpers). No backfill.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 265';
const TABLE = 'meshcore_path_links';
const UNIQUE_INDEX = 'meshcore_path_links_source_pair_uq';
const SEEN_INDEX = 'meshcore_path_links_source_seen_idx';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        nodeA TEXT NOT NULL,
        nodeB TEXT NOT NULL,
        firstSeenAt INTEGER NOT NULL,
        lastSeenAt INTEGER NOT NULL,
        observations INTEGER NOT NULL DEFAULT 0
      )
    `);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}(sourceId, nodeA, nodeB)`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${SEEN_INDEX} ON ${TABLE}(sourceId, lastSeenAt)`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration265Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      "nodeA" TEXT NOT NULL,
      "nodeB" TEXT NOT NULL,
      "firstSeenAt" BIGINT NOT NULL,
      "lastSeenAt" BIGINT NOT NULL,
      observations INTEGER NOT NULL DEFAULT 0
    )
  `);
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}("sourceId", "nodeA", "nodeB")`);
  await client.query(`CREATE INDEX IF NOT EXISTS ${SEEN_INDEX} ON ${TABLE}("sourceId", "lastSeenAt")`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration265Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);
  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(64) NOT NULL,
      nodeA VARCHAR(64) NOT NULL,
      nodeB VARCHAR(64) NOT NULL,
      firstSeenAt BIGINT NOT NULL,
      lastSeenAt BIGINT NOT NULL,
      observations INT NOT NULL DEFAULT 0,
      UNIQUE KEY ${UNIQUE_INDEX} (sourceId, nodeA, nodeB),
      INDEX ${SEEN_INDEX} (sourceId, lastSeenAt)
    )
  `);
  logger.info(`${LABEL} complete (MySQL)`);
}
