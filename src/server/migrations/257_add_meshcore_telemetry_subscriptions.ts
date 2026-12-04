/**
 * Migration 257: create `meshcore_telemetry_subscriptions` (issue #6695).
 *
 * One row per (source, remote node) that the user wants MeshCore v1.19
 * telemetry pushes from (REQ_TYPE_SUBSCRIBE 0x08). Holds the user's settings
 * (enabled, minimum deltas) and the live subscription state (push tag, expiry,
 * scope, retry counters). The push tag and expiry are persisted so a restart or
 * a settings save does not re-subscribe early (CLAUDE.md mesh checklist Q3).
 * PER-SOURCE — every row carries a `sourceId`.
 *
 * Idempotent on all three backends: pure `CREATE ... IF NOT EXISTS` (MySQL via
 * the information_schema helper). No backfill.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { createTableIfMissingMysql } from './helpers.js';

const LABEL = 'Migration 257';
const TABLE = 'meshcore_telemetry_subscriptions';
const UNIQUE_INDEX = 'meshcore_telem_subs_source_key_uq';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): creating ${TABLE}...`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceId TEXT NOT NULL,
        publicKey TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        voltageDelta REAL NOT NULL,
        temperatureDelta REAL NOT NULL,
        pushTag INTEGER,
        expiresAt INTEGER,
        scope TEXT,
        deltasChangedAt INTEGER,
        lastAttemptAt INTEGER,
        lastSuccessAt INTEGER,
        lastPushAt INTEGER,
        missCount INTEGER NOT NULL DEFAULT 0,
        cooldownUntil INTEGER,
        lastError TEXT,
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

export async function runMigration257Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): creating ${TABLE}...`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id SERIAL PRIMARY KEY,
      "sourceId" TEXT NOT NULL,
      "publicKey" TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      "voltageDelta" DOUBLE PRECISION NOT NULL,
      "temperatureDelta" DOUBLE PRECISION NOT NULL,
      "pushTag" BIGINT,
      "expiresAt" BIGINT,
      scope TEXT,
      "deltasChangedAt" BIGINT,
      "lastAttemptAt" BIGINT,
      "lastSuccessAt" BIGINT,
      "lastPushAt" BIGINT,
      "missCount" INTEGER NOT NULL DEFAULT 0,
      "cooldownUntil" BIGINT,
      "lastError" TEXT,
      "updatedAt" BIGINT NOT NULL
    )
  `);
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON ${TABLE}("sourceId", "publicKey")`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration257Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): creating ${TABLE}...`);
  await createTableIfMissingMysql(pool, TABLE, `
    CREATE TABLE ${TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sourceId VARCHAR(64) NOT NULL,
      publicKey VARCHAR(64) NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      voltageDelta DOUBLE NOT NULL,
      temperatureDelta DOUBLE NOT NULL,
      pushTag BIGINT,
      expiresAt BIGINT,
      scope VARCHAR(64),
      deltasChangedAt BIGINT,
      lastAttemptAt BIGINT,
      lastSuccessAt BIGINT,
      lastPushAt BIGINT,
      missCount INT NOT NULL DEFAULT 0,
      cooldownUntil BIGINT,
      lastError VARCHAR(32),
      updatedAt BIGINT NOT NULL,
      UNIQUE KEY ${UNIQUE_INDEX} (sourceId, publicKey)
    )
  `);
  logger.info(`${LABEL} complete (MySQL)`);
}
