/**
 * Migration 275: `offerChannelUseAead` on `mesh_beacon_offers` (#6945).
 *
 * Whether the offered channel uses authenticated encryption. Nullable: NULL is
 * a beacon that offers no channel, or a row stored before this migration (the
 * next rebroadcast fills it in). Idempotent on all three backends.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import {
  addColumnIfMissing,
  addColumnIfMissingPostgres,
  addColumnIfMissingMysql,
} from './helpers.js';

const LABEL = 'Migration 275';
const TABLE = 'mesh_beacon_offers';
const COLUMN = 'offerChannelUseAead';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    addColumnIfMissing(db, TABLE, COLUMN, `${COLUMN} INTEGER`);
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (_db: Database): void => {
    logger.debug(`${LABEL} down: not implemented (column drops are destructive)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration275Postgres(client: import('pg').PoolClient): Promise<void> {
  await addColumnIfMissingPostgres(client, TABLE, COLUMN, `"${COLUMN}" BOOLEAN`);
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration275Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  await addColumnIfMissingMysql(pool, TABLE, COLUMN, `${COLUMN} BOOLEAN`);
  logger.info(`${LABEL} complete (MySQL)`);
}
