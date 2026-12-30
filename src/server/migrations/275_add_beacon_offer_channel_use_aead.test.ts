import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { migration } from './275_add_beacon_offer_channel_use_aead.js';

describe('migration 275 (SQLite)', () => {
  it('adds a nullable column, keeps old rows, and is idempotent', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE mesh_beacon_offers (nodeNum INTEGER PRIMARY KEY)');
    db.exec('INSERT INTO mesh_beacon_offers (nodeNum) VALUES (1)');
    migration.up(db);
    migration.up(db);
    expect(db.prepare('SELECT * FROM mesh_beacon_offers').get()).toEqual({ nodeNum: 1, offerChannelUseAead: null });
    db.close();
  });
});
