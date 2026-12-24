/**
 * Migration 269 — legacy `userId NOT NULL` on SQLite user_map_preferences (#6933).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '../../db/schema/index.js';
import { registry } from '../../db/migrations.js';
import { MapPreferencesRepository } from '../../db/repositories/mapPreferences.js';
import { migration } from './269_rebuild_legacy_user_map_preferences_sqlite.js';

const TABLE = 'user_map_preferences';

interface ColumnInfo { name: string; type: string; notnull: number; dflt_value: string | null }

const columnsOf = (db: Database.Database): ColumnInfo[] =>
  db.prepare(`PRAGMA table_info(${TABLE})`).all() as ColumnInfo[];

/** Run the registered SQLite migrations numbered from..to. */
function runMigrations(db: Database.Database, from: number, to: number): void {
  const get = (key: string): string | null =>
    (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  const set = (key: string, value: string): void => {
    db.prepare('INSERT OR REPLACE INTO settings (key, value, createdAt, updatedAt) VALUES (?, ?, 0, 0)').run(key, value);
  };
  for (const m of registry.getAll()) {
    if (m.number >= from && m.number <= to) m.sqlite?.(db, get, set);
  }
}

function addUser(db: Database.Database, id: number): void {
  db.prepare(
    `INSERT INTO users (id, username, auth_provider, is_admin, is_active, created_at) VALUES (?, ?, 'local', 0, 1, 0)`,
  ).run(id, `user${id}`);
}

const repoFor = (db: Database.Database) => new MapPreferencesRepository(drizzle(db, { schema }), 'sqlite');

describe('migration 269 — rebuild legacy user_map_preferences', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
  });

  afterEach(() => {
    db.close();
  });

  describe('table with both id and legacy userId', () => {
    beforeEach(() => {
      runMigrations(db, 1, 1);
      // The legacy shape, put through the real 002..268 chain: 007 adds
      // user_id, 046 skips because id exists.
      db.exec(`DROP TABLE ${TABLE}`);
      db.exec(`
        CREATE TABLE ${TABLE} (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          userId INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          centerLat REAL,
          centerLng REAL,
          zoom REAL,
          selectedLayer TEXT,
          showAccuracyRegions INTEGER,
          createdAt INTEGER,
          updatedAt INTEGER
        )
      `);
      runMigrations(db, 2, 268);
      db.exec('DELETE FROM users');
      [1, 2, 3].forEach((id) => addUser(db, id));
      // Written between 007 and #2717: userId set, user_id NULL.
      db.prepare(`INSERT INTO ${TABLE} (userId, map_tileset, show_paths, createdAt, updatedAt) VALUES (1, 'custom', 1, 10, 20)`).run();
    });

    it('reproduces the failure before the migration', async () => {
      expect(columnsOf(db).map((c) => c.name)).toEqual(expect.arrayContaining(['id', 'userId', 'user_id']));
      expect(await repoFor(db).getMapPreferences(1)).toBeNull();
      await expect(repoFor(db).saveMapPreferences(1, { showPaths: true })).rejects.toThrow(
        /user_map_preferences\.userId/,
      );
    });

    it('recovers the saved row, and existing and new users can save', async () => {
      migration.up(db);
      const repo = repoFor(db);

      expect(await repo.getMapPreferences(1)).toMatchObject({ mapTileset: 'custom', showPaths: true });
      await repo.saveMapPreferences(1, { showPaths: false });
      expect(await repo.getMapPreferences(1)).toMatchObject({ mapTileset: 'custom', showPaths: false });
      await repo.saveMapPreferences(2, { showRoute: false });
      expect(await repo.getMapPreferences(2)).toMatchObject({ showRoute: false });

      expect(db.prepare(`SELECT createdAt, updatedAt FROM ${TABLE} WHERE user_id = 1`).get()).toEqual({
        createdAt: 10,
        updatedAt: 20,
      });
    });

    it('ends with the same columns as a fresh install', () => {
      migration.up(db);
      const fresh = new Database(':memory:');
      try {
        runMigrations(fresh, 1, 269);
        // createdAt/updatedAt stay nullable, as in migration 046: old rows may lack them.
        const shape = (d: Database.Database) =>
          columnsOf(d)
            .map((c) => ({
              name: c.name,
              type: c.type,
              dflt: c.dflt_value,
              notnull: /^(created|updated)At$/.test(c.name) ? null : c.notnull,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
        expect(shape(db)).toEqual(shape(fresh));
      } finally {
        fresh.close();
      }
    });

    it('drops rows whose user is gone', () => {
      db.pragma('foreign_keys = OFF');
      db.prepare(`INSERT INTO ${TABLE} (userId) VALUES (99)`).run();
      db.pragma('foreign_keys = ON');
      migration.up(db);
      expect(db.prepare(`SELECT user_id FROM ${TABLE}`).all()).toEqual([{ user_id: 1 }]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    });

    it('is idempotent, restores pragmas and keeps the cascade', () => {
      migration.up(db);
      const before = db.prepare(`SELECT * FROM ${TABLE}`).all();
      migration.up(db);
      expect(db.prepare(`SELECT * FROM ${TABLE}`).all()).toEqual(before);
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.pragma('legacy_alter_table', { simple: true })).toBe(0);

      db.prepare('DELETE FROM users WHERE id = 1').run();
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get()).toEqual({ n: 0 });
    });
  });

  it('keeps one row per user, preferring one already bound to user_id, then the newest', () => {
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      INSERT INTO users VALUES (1), (2);
      CREATE TABLE ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId INTEGER NOT NULL,
        user_id INTEGER,
        map_tileset TEXT
      );
      INSERT INTO ${TABLE} (userId, user_id, map_tileset) VALUES
        (1, 1, 'bound'), (1, NULL, 'unbound'), (2, NULL, 'old'), (2, NULL, 'new');
    `);
    migration.up(db);
    expect(db.prepare(`SELECT user_id, map_tileset FROM ${TABLE} ORDER BY user_id`).all()).toEqual([
      { user_id: 1, map_tileset: 'bound' },
      { user_id: 2, map_tileset: 'new' },
    ]);
  });

  it('handles a legacy table that never gained user_id', () => {
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      INSERT INTO users VALUES (1);
      CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, userId INTEGER NOT NULL, zoom REAL);
      INSERT INTO ${TABLE} (userId, zoom) VALUES (1, 7);
    `);
    migration.up(db);
    expect(db.prepare(`SELECT user_id, zoom FROM ${TABLE}`).all()).toEqual([{ user_id: 1, zoom: 7 }]);
  });

  it('leaves a current table alone, and a missing table is a no-op', () => {
    expect(() => migration.up(db)).not.toThrow();
    runMigrations(db, 1, 268);
    const ddl = () => db.prepare(`SELECT sql FROM sqlite_master WHERE name = '${TABLE}'`).get();
    const before = ddl();
    migration.up(db);
    expect(ddl()).toEqual(before);
  });
});
