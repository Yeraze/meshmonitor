/**
 * Drizzle schema for `meshcore_pathfinding_state` (issue #6748).
 *
 * One row per (source, companion contact) Auto-Pathfinding has flooded a path
 * discovery to: the consecutive-miss counter (3 misses = no more automatic
 * floods until the contact is heard again) and the attempt / answer times.
 *
 * PER-SOURCE: every row carries a `sourceId`.
 */
import { sqliteTable, text, integer, uniqueIndex } from 'drizzle-orm/sqlite-core';
import {
  pgTable, text as pgText, bigint as pgBigint, serial as pgSerial, integer as pgInteger,
  uniqueIndex as pgUniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  mysqlTable, varchar as myVarchar, int as myInt, bigint as myBigint, uniqueIndex as myUniqueIndex,
} from 'drizzle-orm/mysql-core';

const UQ = 'meshcore_pathfinding_state_source_key_uq';

export const meshcorePathfindingStateSqlite = sqliteTable('meshcore_pathfinding_state', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sourceId: text('sourceId').notNull(),
  publicKey: text('publicKey').notNull(),
  consecutiveMisses: integer('consecutiveMisses').notNull().default(0),
  lastAttemptAt: integer('lastAttemptAt'),
  lastAnsweredAt: integer('lastAnsweredAt'),
  lastMissAt: integer('lastMissAt'),
  lastHeardResetAt: integer('lastHeardResetAt'),
  updatedAt: integer('updatedAt').notNull(),
}, (t) => ({
  sourceKey: uniqueIndex(UQ).on(t.sourceId, t.publicKey),
}));

export const meshcorePathfindingStatePostgres = pgTable('meshcore_pathfinding_state', {
  id: pgSerial('id').primaryKey(),
  sourceId: pgText('sourceId').notNull(),
  publicKey: pgText('publicKey').notNull(),
  consecutiveMisses: pgInteger('consecutiveMisses').notNull().default(0),
  lastAttemptAt: pgBigint('lastAttemptAt', { mode: 'number' }),
  lastAnsweredAt: pgBigint('lastAnsweredAt', { mode: 'number' }),
  lastMissAt: pgBigint('lastMissAt', { mode: 'number' }),
  lastHeardResetAt: pgBigint('lastHeardResetAt', { mode: 'number' }),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
}, (t) => ({
  sourceKey: pgUniqueIndex(UQ).on(t.sourceId, t.publicKey),
}));

export const meshcorePathfindingStateMysql = mysqlTable('meshcore_pathfinding_state', {
  id: myInt('id').autoincrement().primaryKey(),
  sourceId: myVarchar('sourceId', { length: 64 }).notNull(),
  publicKey: myVarchar('publicKey', { length: 64 }).notNull(),
  consecutiveMisses: myInt('consecutiveMisses').notNull().default(0),
  lastAttemptAt: myBigint('lastAttemptAt', { mode: 'number' }),
  lastAnsweredAt: myBigint('lastAnsweredAt', { mode: 'number' }),
  lastMissAt: myBigint('lastMissAt', { mode: 'number' }),
  lastHeardResetAt: myBigint('lastHeardResetAt', { mode: 'number' }),
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
}, (t) => ({
  sourceKey: myUniqueIndex(UQ).on(t.sourceId, t.publicKey),
}));
