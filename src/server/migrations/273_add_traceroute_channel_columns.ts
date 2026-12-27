/**
 * Migration 273: which channel a traceroute goes out on (#6954).
 *
 * Adds a nullable `channel` to `auto_traceroute_nodes` (the per-node override;
 * NULL = automatic) and to `auto_traceroute_log` (the slot the attempt used;
 * NULL on rows from before this migration). Idempotent on all three backends.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import {
  addColumnIfMissing,
  addColumnIfMissingPostgres,
  addColumnIfMissingMysql,
} from './helpers.js';

const LABEL = 'Migration 273';
const TABLES = ['auto_traceroute_nodes', 'auto_traceroute_log'];
const COLUMN = 'channel';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    for (const table of TABLES) addColumnIfMissing(db, table, COLUMN, `${COLUMN} INTEGER`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (_db: Database): void => {
    logger.debug(`${LABEL} down: not implemented (column drops are destructive)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration273Postgres(client: import('pg').PoolClient): Promise<void> {
  for (const table of TABLES) await addColumnIfMissingPostgres(client, table, COLUMN, `"${COLUMN}" INTEGER`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration273Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  for (const table of TABLES) await addColumnIfMissingMysql(pool, table, COLUMN, `${COLUMN} INT`);
  logger.info(`${LABEL} complete (MySQL)`);
}
