/**
 * Migration 252: the `battery_chemistry_overrides` table (issue #6600).
 *
 * The operator's battery chemistry choice for a node, used to estimate a
 * battery percent from reported voltage. GLOBAL by design — no `sourceId`: the
 * battery is part of the physical node, whichever source hears it. See the
 * schema file for the full rationale.
 *
 * `nodeId` is the node's telemetry id (Meshtastic `!xxxxxxxx` or MeshCore
 * 64-hex public key, lowercased) and the primary key, so every write is an
 * upsert. No backfill — an absent row means the default chemistry.
 *
 * Idempotent across SQLite / PostgreSQL / MySQL (CLAUDE.md migration recipe).
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 252';
const TABLE = 'battery_chemistry_overrides';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        nodeId TEXT PRIMARY KEY,
        chemistry TEXT NOT NULL,
        updatedBy TEXT,
        updatedAt INTEGER NOT NULL
      )
    `);
  },

  down: (_db: Database): void => {
    logger.debug(`${LABEL} down: not implemented (dropping operator settings is destructive)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration252Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      "nodeId" TEXT PRIMARY KEY,
      "chemistry" TEXT NOT NULL,
      "updatedBy" TEXT,
      "updatedAt" BIGINT NOT NULL
    )
  `);
}

// ============ MySQL ============

export async function runMigration252Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);
  await createTableIfMissingMysql(
    pool,
    TABLE,
    `CREATE TABLE ${TABLE} (
      nodeId VARCHAR(64) NOT NULL PRIMARY KEY,
      chemistry VARCHAR(16) NOT NULL,
      updatedBy VARCHAR(191),
      updatedAt BIGINT NOT NULL
    )`,
  );
}
