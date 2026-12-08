/**
 * Drizzle schema for `meshcore_path_links` (migration 265).
 *
 * Undirected links between MeshCore nodes, learned passively from the relay
 * paths of packets a source heard. `nodeA < nodeB` (lower-case 64-hex keys).
 *
 * PER-SOURCE: every row carries a `sourceId`.
 */
import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
import {
  pgTable, text as pgText, bigint as pgBigint, serial as pgSerial, integer as pgInteger,
  uniqueIndex as pgUniqueIndex, index as pgIndex,
} from 'drizzle-orm/pg-core';
import {
  mysqlTable, varchar as myVarchar, int as myInt, bigint as myBigint,
  uniqueIndex as myUniqueIndex, index as myIndex,
} from 'drizzle-orm/mysql-core';

const UQ = 'meshcore_path_links_source_pair_uq';
const SEEN = 'meshcore_path_links_source_seen_idx';

export const meshcorePathLinksSqlite = sqliteTable('meshcore_path_links', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sourceId: text('sourceId').notNull(),
  nodeA: text('nodeA').notNull(),
  nodeB: text('nodeB').notNull(),
  firstSeenAt: integer('firstSeenAt').notNull(),
  lastSeenAt: integer('lastSeenAt').notNull(),
  observations: integer('observations').notNull().default(0),
}, (t) => ({
  pair: uniqueIndex(UQ).on(t.sourceId, t.nodeA, t.nodeB),
  seen: index(SEEN).on(t.sourceId, t.lastSeenAt),
}));

export const meshcorePathLinksPostgres = pgTable('meshcore_path_links', {
  id: pgSerial('id').primaryKey(),
  sourceId: pgText('sourceId').notNull(),
  nodeA: pgText('nodeA').notNull(),
  nodeB: pgText('nodeB').notNull(),
  firstSeenAt: pgBigint('firstSeenAt', { mode: 'number' }).notNull(),
  lastSeenAt: pgBigint('lastSeenAt', { mode: 'number' }).notNull(),
  observations: pgInteger('observations').notNull().default(0),
}, (t) => ({
  pair: pgUniqueIndex(UQ).on(t.sourceId, t.nodeA, t.nodeB),
  seen: pgIndex(SEEN).on(t.sourceId, t.lastSeenAt),
}));

export const meshcorePathLinksMysql = mysqlTable('meshcore_path_links', {
  id: myInt('id').autoincrement().primaryKey(),
  sourceId: myVarchar('sourceId', { length: 64 }).notNull(),
  nodeA: myVarchar('nodeA', { length: 64 }).notNull(),
  nodeB: myVarchar('nodeB', { length: 64 }).notNull(),
  firstSeenAt: myBigint('firstSeenAt', { mode: 'number' }).notNull(),
  lastSeenAt: myBigint('lastSeenAt', { mode: 'number' }).notNull(),
  observations: myInt('observations').notNull().default(0),
}, (t) => ({
  pair: myUniqueIndex(UQ).on(t.sourceId, t.nodeA, t.nodeB),
  seen: myIndex(SEEN).on(t.sourceId, t.lastSeenAt),
}));
