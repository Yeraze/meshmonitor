/**
 * Migration 268: create `lookup_only_node_keys` (#6800 Phase 2B).
 *
 * A lookup-only MQTT bridge may listen to up to four brokers. This table keeps
 * the public key each broker reported for a node, one row per
 * `(sourceId, nodeNum, broker)`, so NodeInfo key agreement can see a conflict
 * between two brokers of the same source. `broker` is the broker URL without
 * credentials (`mqtts://host:port`).
 *
 * PER-SOURCE: every row carries a `sourceId`. Idempotent on all three backends:
 * `CREATE ... IF NOT EXISTS` (MySQL via the information_schema helper). No backfill.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 268';
const TABLE = 'lookup_only_node_keys';
const UNIQUE_INDEX = 'lookup_only_node_keys_uq';
const NODE_INDEX = 'lookup_only_node_keys_source_node_idx';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        nodeNum INTEGER NOT NULL,
        broker TEXT NOT NULL,
        publicKey TEXT NOT NULL,
        lastSeenAt INTEGER NOT NULL
      )
    `);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}(sourceId, nodeNum, broker)`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${NODE_INDEX} ON ${TABLE}(sourceId, nodeNum)`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (db: Database): void => {
    db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  },
};

// ============ PostgreSQL ============

export async function runMigration268Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      "nodeNum" BIGINT NOT NULL,
      broker TEXT NOT NULL,
      "publicKey" TEXT NOT NULL,
      "lastSeenAt" BIGINT NOT NULL
    )
  `);
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}("sourceId", "nodeNum", broker)`);
  await client.query(`CREATE INDEX IF NOT EXISTS ${NODE_INDEX} ON ${TABLE}("sourceId", "nodeNum")`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration268Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);
  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(64) NOT NULL,
      nodeNum BIGINT NOT NULL,
      broker VARCHAR(255) NOT NULL,
      publicKey VARCHAR(128) NOT NULL,
      lastSeenAt BIGINT NOT NULL,
      UNIQUE KEY ${UNIQUE_INDEX} (sourceId, nodeNum, broker),
      INDEX ${NODE_INDEX} (sourceId, nodeNum)
    )
  `);
  logger.info(`${LABEL} complete (MySQL)`);
}
