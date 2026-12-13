/**
 * Drizzle schema for `meshcore_path_hash_collisions` (issue #6803, migration 266).
 *
 * The seen-state behind `trigger.pathHashCollision` / `pathHashCollisionCleared`:
 * one row per colliding routing hash a source has at each width (1-3 bytes),
 * with the colliding keys (lower case, sorted, comma-joined) in `memberKeys`.
 * A sentinel row (`width = 0`, `hash = ''`) marks the source as baselined.
 *
 * PER-SOURCE: every row carries a `sourceId`.
 */
import { sqliteTable, text, integer, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, integer as pgInteger, bigint as pgBigint, serial as pgSerial, uniqueIndex as pgUniqueIndex } from 'drizzle-orm/pg-core';
import { mysqlTable, varchar as myVarchar, text as myText, int as myInt, bigint as myBigint, serial as mySerial, uniqueIndex as myUniqueIndex } from 'drizzle-orm/mysql-core';

// ============ SQLite Schema ============

export const meshcorePathHashCollisionsSqlite = sqliteTable(
  'meshcore_path_hash_collisions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sourceId: text('sourceId').notNull(),
    width: integer('width').notNull(),
    hash: text('hash').notNull(),
    memberKeys: text('memberKeys').notNull(),
    updatedAt: integer('updatedAt').notNull(), // ms
  },
  (t) => ({
    uniq: uniqueIndex('meshcore_path_hash_collisions_uq').on(t.sourceId, t.width, t.hash),
  }),
);

// ============ PostgreSQL Schema ============

export const meshcorePathHashCollisionsPostgres = pgTable(
  'meshcore_path_hash_collisions',
  {
    id: pgSerial('id').primaryKey(),
    sourceId: pgText('sourceId').notNull(),
    width: pgInteger('width').notNull(),
    hash: pgText('hash').notNull(),
    memberKeys: pgText('memberKeys').notNull(),
    updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
  },
  (t) => ({
    uniq: pgUniqueIndex('meshcore_path_hash_collisions_uq').on(t.sourceId, t.width, t.hash),
  }),
);

// ============ MySQL Schema ============

export const meshcorePathHashCollisionsMysql = mysqlTable(
  'meshcore_path_hash_collisions',
  {
    id: mySerial('id').primaryKey(),
    sourceId: myVarchar('sourceId', { length: 64 }).notNull(),
    width: myInt('width').notNull(),
    hash: myVarchar('hash', { length: 16 }).notNull(),
    memberKeys: myText('memberKeys').notNull(),
    updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
  },
  (t) => ({
    uniq: myUniqueIndex('meshcore_path_hash_collisions_uq').on(t.sourceId, t.width, t.hash),
  }),
);
