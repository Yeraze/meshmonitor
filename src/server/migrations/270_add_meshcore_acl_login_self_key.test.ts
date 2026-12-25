/**
 * Tests for migration 270 — `meshcore_nodes.aclLoginSelfKey` (#6939).
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migration } from './270_add_meshcore_acl_login_self_key.js';

const KEY = 'b'.repeat(64);

function createTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meshcore_nodes (
      publicKey TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      lastRoomSyncAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      PRIMARY KEY (sourceId, publicKey)
    )
  `);
}

describe('Migration 270 — meshcore_nodes.aclLoginSelfKey', () => {
  it('adds a nullable TEXT column and is idempotent', () => {
    const db = new Database(':memory:');
    createTable(db);
    migration.up(db);
    expect(() => migration.up(db)).not.toThrow();
    const col = (db.prepare('PRAGMA table_info(meshcore_nodes)').all() as Array<{ name: string; notnull: number; type: string }>)
      .find((c) => c.name === 'aclLoginSelfKey');
    expect(col).toBeDefined();
    expect(col!.notnull).toBe(0);
    expect(col!.type).toBe('TEXT');
    db.close();
  });

  it('leaves existing rows NULL and round-trips a value per source', () => {
    const db = new Database(':memory:');
    createTable(db);
    db.prepare(`INSERT INTO meshcore_nodes (publicKey, sourceId, createdAt, updatedAt)
      VALUES ('room', 'src-a', 1, 1), ('room', 'src-b', 1, 1)`).run();
    migration.up(db);
    expect(db.prepare(`SELECT sourceId, aclLoginSelfKey FROM meshcore_nodes ORDER BY sourceId`).all())
      .toEqual([{ sourceId: 'src-a', aclLoginSelfKey: null }, { sourceId: 'src-b', aclLoginSelfKey: null }]);
    db.prepare(`UPDATE meshcore_nodes SET aclLoginSelfKey = '${KEY}' WHERE sourceId = 'src-a'`).run();
    expect(db.prepare(`SELECT sourceId, aclLoginSelfKey FROM meshcore_nodes ORDER BY sourceId`).all())
      .toEqual([{ sourceId: 'src-a', aclLoginSelfKey: KEY }, { sourceId: 'src-b', aclLoginSelfKey: null }]);
    db.close();
  });
});
