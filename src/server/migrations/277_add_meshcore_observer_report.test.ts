import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { migration } from './277_add_meshcore_observer_report.js';

describe('migration 277 (SQLite)', () => {
  it('adds a nullable column, keeps old rows, and is idempotent', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE meshcore_messages (id INTEGER PRIMARY KEY)');
    db.exec('INSERT INTO meshcore_messages (id) VALUES (1)');
    migration.up(db);
    migration.up(db);
    expect(db.prepare('SELECT * FROM meshcore_messages').get()).toEqual({ id: 1, observerReport: null });
    db.close();
  });
});
