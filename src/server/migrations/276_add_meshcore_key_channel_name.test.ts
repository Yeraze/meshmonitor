import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { migration } from './276_add_meshcore_key_channel_name.js';

describe('migration 276 (SQLite)', () => {
  it('adds a nullable column, keeps old rows, and is idempotent', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE meshcore_messages (id INTEGER PRIMARY KEY)');
    db.exec('INSERT INTO meshcore_messages (id) VALUES (1)');
    migration.up(db);
    migration.up(db);
    expect(db.prepare('SELECT * FROM meshcore_messages').get()).toEqual({ id: 1, keyChannelName: null });
    db.close();
  });
});
