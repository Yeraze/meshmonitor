/**
 * Migration 269: drop the legacy `userId` column from SQLite
 * `user_map_preferences` (#6933).
 *
 * Some old SQLite installs created the table with `id` AND a camelCase
 * `userId INTEGER NOT NULL`. Migration 007 added a nullable `user_id` beside
 * it, and migration 046, which would have dropped `userId`, only rebuilds a
 * table that has no `id`. On those databases every insert (which names only
 * `user_id`) fails with "NOT NULL constraint failed:
 * user_map_preferences.userId", and rows whose `user_id` is NULL are never
 * found.
 *
 * When `userId` is present this rebuilds the table in its current shape:
 *   - `user_id` is filled from `userId` where it is NULL;
 *   - one row is kept per user, preferring one that already had `user_id`
 *     (the app has only ever read and updated that one), then the newest;
 *   - rows for users that no longer exist are dropped, as the foreign key's
 *     ON DELETE CASCADE would have done;
 *   - other legacy camelCase columns are dropped, as in migration 046.
 *
 * Idempotent: a table without `userId` is left alone.
 *
 * PostgreSQL / MySQL: no-op. Their user column is `userId` by design.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';

const LABEL = 'Migration 269';
const TABLE = 'user_map_preferences';
const REBUILD_TABLE = 'user_map_preferences_rebuild_269';

/** Every column but `id` and `user_id`, as of migration 268. */
const COLUMNS: ReadonlyArray<readonly [name: string, ddl: string]> = [
  ['centerLat', 'REAL'],
  ['centerLng', 'REAL'],
  ['zoom', 'REAL'],
  ['selectedLayer', 'TEXT'],
  ['map_tileset', 'TEXT'],
  ['show_paths', 'INTEGER DEFAULT 0'],
  ['show_neighbor_info', 'INTEGER DEFAULT 0'],
  ['show_route', 'INTEGER DEFAULT 1'],
  ['show_motion', 'INTEGER DEFAULT 1'],
  ['show_mqtt_nodes', 'INTEGER DEFAULT 1'],
  ['show_meshcore_nodes', 'INTEGER DEFAULT 1'],
  ['show_animations', 'INTEGER DEFAULT 0'],
  ['show_accuracy_regions', 'INTEGER DEFAULT 0'],
  ['show_estimated_positions', 'INTEGER DEFAULT 0'],
  ['position_history_hours', 'INTEGER'],
  ['createdAt', 'INTEGER'],
  ['updatedAt', 'INTEGER'],
  ['show_udp_nodes', 'INTEGER DEFAULT 0'],
  ['show_rf_nodes', 'INTEGER DEFAULT 1'],
  ['show_waypoints', 'INTEGER DEFAULT 1'],
  ['map_max_age_hours', 'INTEGER'],
  ['position_history_points_only', 'INTEGER DEFAULT 0'],
  ['map_tileset_light', 'TEXT'],
  ['map_tileset_dark', 'TEXT'],
  ['show_atak_contacts', 'INTEGER DEFAULT 0'],
  ['unread_indicator_enabled', 'INTEGER DEFAULT 1'],
  ['spread_nodes', 'INTEGER DEFAULT 1'],
  ['aircraft_display_mode', 'TEXT'],
  ['show_aircraft_trails', 'INTEGER DEFAULT 0'],
  ['aircraft_trail_hours', 'INTEGER DEFAULT 6'],
  ['show_mqtt_messages_by_source', 'TEXT'],
  ['color_nodes_by_source', 'INTEGER DEFAULT 0'],
  ['unread_include_replies', 'INTEGER DEFAULT 0'],
];

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    // table_info returns no rows for a missing table, so that case skips too.
    const live = new Set(
      (db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!live.has('userId')) {
      logger.debug(`${LABEL} (SQLite): no legacy ${TABLE}.userId, skipping`);
      return;
    }

    const hasUserId = live.has('user_id');
    const userExpr = hasUserId ? 'COALESCE(user_id, userId)' : 'userId';
    const preferBound = hasUserId ? '(user_id IS NULL), ' : '';
    const copy = COLUMNS.map(([name]) => name).filter((name) => live.has(name));
    const copyList = copy.map((name) => `, ${name}`).join('');

    const prevForeignKeys = db.pragma('foreign_keys', { simple: true }) as number;
    if (prevForeignKeys) db.pragma('foreign_keys = OFF');
    const prevLegacyAlter = db.pragma('legacy_alter_table', { simple: true }) as number;
    if (!prevLegacyAlter) db.pragma('legacy_alter_table = ON');

    try {
      const tx = db.transaction(() => {
        db.exec(`DROP TABLE IF EXISTS ${REBUILD_TABLE}`);
        db.exec(`
          CREATE TABLE ${REBUILD_TABLE} (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            ${COLUMNS.map(([name, ddl]) => `${name} ${ddl}`).join(',\n            ')}
          )
        `);
        db.exec(`
          INSERT INTO ${REBUILD_TABLE} (user_id${copyList})
          SELECT owner${copyList} FROM (
            SELECT *, ${userExpr} AS owner,
                   ROW_NUMBER() OVER (
                     PARTITION BY ${userExpr} ORDER BY ${preferBound}rowid DESC
                   ) AS owner_rank
            FROM ${TABLE}
          )
          WHERE owner_rank = 1 AND owner IN (SELECT id FROM users)
          ORDER BY owner
        `);
        db.exec(`DROP TABLE ${TABLE}`);
        db.exec(`ALTER TABLE ${REBUILD_TABLE} RENAME TO ${TABLE}`);
      });
      tx();
    } finally {
      if (!prevLegacyAlter) db.pragma('legacy_alter_table = OFF');
      if (prevForeignKeys) db.pragma('foreign_keys = ON');
    }

    logger.info(`${LABEL} (SQLite): rebuilt ${TABLE} without the legacy userId column`);
  },
};

// ============ PostgreSQL ============

export async function runMigration269Postgres(_client: import('pg').PoolClient): Promise<void> {
  logger.debug(`${LABEL} (PostgreSQL): no-op (userId is the current column)`);
}

// ============ MySQL ============

export async function runMigration269Mysql(_pool: import('mysql2/promise').Pool): Promise<void> {
  logger.debug(`${LABEL} (MySQL): no-op (userId is the current column)`);
}
