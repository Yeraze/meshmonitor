/**
 * Migration 253: where a walkabout session takes its position fixes (#6604).
 *
 * Adds a nullable `positionSource` to `coverage_walkabout_sessions`.
 * Null = the browser posts fixes (every session before this migration, and
 * imports); 'host' = the server reads a GPS on the MeshMonitor host (gpsd or
 * serial NMEA). Idempotent on all three backends.
 */
import type { Database } from 'better-sqlite3';
import { addColumnIfMissing, addColumnIfMissingPostgres, addColumnIfMissingMysql } from './helpers.js';

const SESS = 'coverage_walkabout_sessions';

export const migration = {
  up: (db: Database): void => {
    addColumnIfMissing(db, SESS, 'positionSource', 'positionSource TEXT');
  },
};

export async function runMigration253Postgres(client: import('pg').PoolClient): Promise<void> {
  await addColumnIfMissingPostgres(client, SESS, 'positionSource', '"positionSource" TEXT');
}

export async function runMigration253Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  await addColumnIfMissingMysql(pool, SESS, 'positionSource', '`positionSource` VARCHAR(16) NULL');
}
