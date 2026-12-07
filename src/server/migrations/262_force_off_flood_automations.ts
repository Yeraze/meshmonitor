/**
 * Migration 262: turn MeshCore Auto-Pathfinding and Meshtastic Auto Traceroute
 * off on every source, once.
 *
 * Both features flood the mesh. From this release, turning either on asks the
 * user to confirm the mesh impact first, so every install that had them on is
 * switched off and its owner has to come back, read that warning and turn it
 * on again on purpose. Users are told in the release's news post.
 *
 *   meshcoreAutoPathfindingEnabled  -> 'false'
 *   tracerouteIntervalMinutes       -> '0'  (Auto Traceroute is "on" when > 0)
 *   tracerouteEventDrivenEnabled    -> 'false'
 *
 * Applies to the per-source rows (`source:<id>:<key>`) and any legacy global
 * row. Only rows that are currently on change; nothing is created.
 *
 * Runs once per database (migration ledger / settingsKey). Re-running is safe
 * in the sense that it only writes "off", but it would switch off a feature a
 * user turned back on, so it must stay registered under its own settingsKey.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';

const LABEL = 'Migration 262';

/** [setting key, value that means off] */
const TURN_OFF: ReadonlyArray<readonly [string, string]> = [
  ['meshcoreAutoPathfindingEnabled', 'false'],
  ['tracerouteIntervalMinutes', '0'],
  ['tracerouteEventDrivenEnabled', 'false'],
];

/** LIKE pattern for the per-source copies. Keys hold no `%` or `_`-sensitive parts we rely on. */
function sourcePattern(key: string): string {
  return `source:%:${key}`;
}

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    const now = Date.now();
    const stmt = db.prepare(
      'UPDATE settings SET value = ?, updatedAt = ? WHERE (key = ? OR key LIKE ?) AND value <> ?',
    );
    let changed = 0;
    for (const [key, off] of TURN_OFF) {
      changed += stmt.run(off, now, key, sourcePattern(key), off).changes;
    }
    logger.info(`${LABEL} (SQLite): turned off ${changed} Auto-Pathfinding / Auto Traceroute setting(s)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration262Postgres(client: import('pg').PoolClient): Promise<void> {
  const now = Date.now();
  let changed = 0;
  for (const [key, off] of TURN_OFF) {
    const res = await client.query(
      'UPDATE settings SET value = $1, "updatedAt" = $2 WHERE ("key" = $3 OR "key" LIKE $4) AND value <> $1',
      [off, now, key, sourcePattern(key)],
    );
    changed += res.rowCount ?? 0;
  }
  logger.info(`${LABEL} (PostgreSQL): turned off ${changed} Auto-Pathfinding / Auto Traceroute setting(s)`);
}

// ============ MySQL ============

export async function runMigration262Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  const now = Date.now();
  let changed = 0;
  for (const [key, off] of TURN_OFF) {
    const [res] = await pool.query(
      'UPDATE settings SET value = ?, updatedAt = ? WHERE (`key` = ? OR `key` LIKE ?) AND value <> ?',
      [off, now, key, sourcePattern(key), off],
    );
    changed += (res as { affectedRows?: number }).affectedRows ?? 0;
  }
  logger.info(`${LABEL} (MySQL): turned off ${changed} Auto-Pathfinding / Auto Traceroute setting(s)`);
}
