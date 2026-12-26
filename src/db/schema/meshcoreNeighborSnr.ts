/**
 * Drizzle schema for `meshcore_neighbor_snr` (issue #6948).
 *
 * One row per neighbour per successful neighbour read of a repeater: the SNR
 * the repeater reported and how long ago it had heard the neighbour.
 * `meshcore_neighbor_info` keeps only the latest set; this table is the
 * history. Only rows the read returned are stored, never carried-over ones.
 *
 * Keys are lowercase. PER-SOURCE: every row carries a `sourceId`.
 */
import { sqliteTable, text, integer, real, index } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, bigint as pgBigint, serial as pgSerial, integer as pgInteger, real as pgReal, index as pgIndex } from 'drizzle-orm/pg-core';
import { mysqlTable, varchar as myVarchar, int as myInt, bigint as myBigint, double as myDouble, index as myIndex } from 'drizzle-orm/mysql-core';

// ============ SQLite Schema ============

export const meshcoreNeighborSnrSqlite = sqliteTable('meshcore_neighbor_snr', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sourceId: text('sourceId').notNull(),
  publicKey: text('publicKey').notNull(),
  neighborPublicKey: text('neighborPublicKey').notNull(),
  snr: real('snr').notNull(),
  lastHeardSecs: integer('lastHeardSecs'),
  timestamp: integer('timestamp').notNull(),
}, (t) => ({
  linkIdx: index('meshcore_neighbor_snr_link_idx').on(t.sourceId, t.publicKey, t.neighborPublicKey, t.timestamp),
  timeIdx: index('meshcore_neighbor_snr_time_idx').on(t.sourceId, t.timestamp),
}));

// ============ PostgreSQL Schema ============

export const meshcoreNeighborSnrPostgres = pgTable('meshcore_neighbor_snr', {
  id: pgSerial('id').primaryKey(),
  sourceId: pgText('sourceId').notNull(),
  publicKey: pgText('publicKey').notNull(),
  neighborPublicKey: pgText('neighborPublicKey').notNull(),
  snr: pgReal('snr').notNull(),
  lastHeardSecs: pgInteger('lastHeardSecs'),
  timestamp: pgBigint('timestamp', { mode: 'number' }).notNull(),
}, (t) => ({
  linkIdx: pgIndex('meshcore_neighbor_snr_link_idx').on(t.sourceId, t.publicKey, t.neighborPublicKey, t.timestamp),
  timeIdx: pgIndex('meshcore_neighbor_snr_time_idx').on(t.sourceId, t.timestamp),
}));

// ============ MySQL Schema ============

export const meshcoreNeighborSnrMysql = mysqlTable('meshcore_neighbor_snr', {
  id: myInt('id').autoincrement().primaryKey(),
  sourceId: myVarchar('sourceId', { length: 64 }).notNull(),
  publicKey: myVarchar('publicKey', { length: 64 }).notNull(),
  neighborPublicKey: myVarchar('neighborPublicKey', { length: 64 }).notNull(),
  snr: myDouble('snr').notNull(),
  lastHeardSecs: myInt('lastHeardSecs'),
  timestamp: myBigint('timestamp', { mode: 'number' }).notNull(),
}, (t) => ({
  linkIdx: myIndex('meshcore_neighbor_snr_link_idx').on(t.sourceId, t.publicKey, t.neighborPublicKey, t.timestamp),
  timeIdx: myIndex('meshcore_neighbor_snr_time_idx').on(t.sourceId, t.timestamp),
}));
