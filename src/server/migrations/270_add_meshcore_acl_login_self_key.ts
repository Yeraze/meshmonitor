/**
 * Migration 270: `meshcore_nodes.aclLoginSelfKey` (#6939).
 *
 *   aclLoginSelfKey TEXT / VARCHAR(64) NULL - our companion's own public key
 *   (64 hex) when a blank-password login to this node was confirmed as admin.
 *
 * A MeshCore node lets a client already in its ACL log in with a blank
 * password and keep its permission. A non-NULL value means the user logged in
 * without a password and the node granted admin, so scheduled jobs may do the
 * same when no password is saved. It holds a public key, no secret, and counts
 * only while the connected companion still has that key.
 *
 * Per-source like the rest of `meshcore_nodes`. NULL for every existing row.
 * Additive and idempotent on all three backends via the shared helpers.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import {
  addColumnIfMissing,
  addColumnIfMissingPostgres,
  addColumnIfMissingMysql,
} from './helpers.js';

const LABEL = 'Migration 270';
const TABLE = 'meshcore_nodes';
const COLUMN = 'aclLoginSelfKey';

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    logger.info(`${LABEL} (SQLite): adding ${COLUMN} to ${TABLE}...`);
    addColumnIfMissing(db, TABLE, COLUMN, 'aclLoginSelfKey TEXT');
    logger.info(`${LABEL} complete (SQLite)`);
  },

  down: (_db: Database): void => {
    logger.debug(`${LABEL} down: not implemented (column drops are destructive)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration270Postgres(client: import('pg').PoolClient): Promise<void> {
  logger.info(`${LABEL} (PostgreSQL): adding ${COLUMN} to ${TABLE}...`);
  await addColumnIfMissingPostgres(client, TABLE, COLUMN, '"aclLoginSelfKey" TEXT');
  logger.info(`${LABEL} complete (PostgreSQL)`);
}

// ============ MySQL ============

export async function runMigration270Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  logger.info(`${LABEL} (MySQL): adding ${COLUMN} to ${TABLE}...`);
  await addColumnIfMissingMysql(pool, TABLE, COLUMN, 'aclLoginSelfKey VARCHAR(64) NULL');
  logger.info(`${LABEL} complete (MySQL)`);
}
