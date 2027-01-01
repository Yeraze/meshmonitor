/**
 * Migration 277: `observerReport` on `meshcore_messages` (#7015).
 *
 * How many CoreScope observers heard one of our own sends, as JSON
 * (`{ count, regions: [{ code, count }] }`). NULL = never looked up, or not
 * seen by any. Idempotent on all three backends.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import {
  addColumnIfMissing,
  addColumnIfMissingPostgres,
  addColumnIfMissingMysql,
} from './helpers.js';

const LABEL = 'Migration 277';
const TABLE = 'meshcore_messages';
const COLUMN = 'observerReport';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    addColumnIfMissing(db, TABLE, COLUMN, `${COLUMN} TEXT`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (_db: Database): void => {
    logger.debug(`${LABEL} down: not implemented (column drops are destructive)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration277Postgres(client: import('pg').PoolClient): Promise<void> {
  await addColumnIfMissingPostgres(client, TABLE, COLUMN, `"${COLUMN}" TEXT`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration277Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  await addColumnIfMissingMysql(pool, TABLE, COLUMN, `${COLUMN} TEXT`);
  logger.info(`${LABEL} complete (MySQL)`);
}
