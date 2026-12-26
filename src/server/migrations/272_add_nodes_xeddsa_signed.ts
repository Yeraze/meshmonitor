/**
 * Migration 272: nodes.hasXeddsaSigned and nodes.lastSignedAt (#6950).
 *
 * hasXeddsaSigned: this source's radio has verified an XEdDSA signature from
 * the node (firmware 2.8+). lastSignedAt: when we last received one live, Unix
 * SECONDS like lastHeard; NULL when only the radio's own NodeDB says so.
 */
import type { Database } from 'better-sqlite3';
import { addColumnIfMissing, addColumnIfMissingPostgres, addColumnIfMissingMysql } from './helpers.js';

export const migration = {
  up: (db: Database): void => {
    addColumnIfMissing(db, 'nodes', 'hasXeddsaSigned', 'hasXeddsaSigned INTEGER');
    addColumnIfMissing(db, 'nodes', 'lastSignedAt', 'lastSignedAt INTEGER');
  },
};

export async function runMigration272Postgres(client: import('pg').PoolClient): Promise<void> {
  await addColumnIfMissingPostgres(client, 'nodes', 'hasXeddsaSigned', '"hasXeddsaSigned" BOOLEAN');
  await addColumnIfMissingPostgres(client, 'nodes', 'lastSignedAt', '"lastSignedAt" BIGINT');
}

export async function runMigration272Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  await addColumnIfMissingMysql(pool, 'nodes', 'hasXeddsaSigned', '`hasXeddsaSigned` BOOLEAN NULL');
  await addColumnIfMissingMysql(pool, 'nodes', 'lastSignedAt', '`lastSignedAt` BIGINT NULL');
}
