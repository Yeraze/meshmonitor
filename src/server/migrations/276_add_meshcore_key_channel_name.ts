/**
 * Migration 276: `keyChannelName` on `meshcore_messages` (#7003, #7004).
 *
 * The name of a channel this source no longer holds in any slot, kept on its
 * stored messages so the channel list can still name it. Nullable: NULL is a
 * message on a live slot, or one decrypted with another source's key.
 * Idempotent on all three backends.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import {
  addColumnIfMissing,
  addColumnIfMissingPostgres,
  addColumnIfMissingMysql,
} from './helpers.js';

const LABEL = 'Migration 276';
const TABLE = 'meshcore_messages';
const COLUMN = 'keyChannelName';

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

export async function runMigration276Postgres(client: import('pg').PoolClient): Promise<void> {
  await addColumnIfMissingPostgres(client, TABLE, COLUMN, `"${COLUMN}" TEXT`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration276Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  await addColumnIfMissingMysql(pool, TABLE, COLUMN, `${COLUMN} VARCHAR(255)`);
  logger.info(`${LABEL} complete (MySQL)`);
}
