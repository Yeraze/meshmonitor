/**
 * Drizzle schema for `lookup_only_node_keys` (issue #6800 Phase 2B, migration 268).
 *
 * The public key each upstream broker of a lookup-only MQTT bridge reported
 * for a node: one row per (source, node, broker). `broker` is the broker URL
 * without credentials (`mqtts://host:port`, see `lookupOnlyBrokerId`). Key
 * agreement reads these rows next to the lookup-only node rows, so two brokers
 * on ONE source that disagree still block the key from being copied.
 *
 * PER-SOURCE: every row carries a `sourceId`. Public keys are not secrets.
 */
import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, bigint as pgBigint, serial as pgSerial, uniqueIndex as pgUniqueIndex, index as pgIndex } from 'drizzle-orm/pg-core';
import { mysqlTable, varchar as myVarchar, bigint as myBigint, serial as mySerial, uniqueIndex as myUniqueIndex, index as myIndex } from 'drizzle-orm/mysql-core';

// ============ SQLite Schema ============

export const lookupOnlyNodeKeysSqlite = sqliteTable(
  'lookup_only_node_keys',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sourceId: text('sourceId').notNull(),
    nodeNum: integer('nodeNum').notNull(),
    broker: text('broker').notNull(),
    publicKey: text('publicKey').notNull(),
    lastSeenAt: integer('lastSeenAt').notNull(), // ms
  },
  (t) => ({
    uniq: uniqueIndex('lookup_only_node_keys_uq').on(t.sourceId, t.nodeNum, t.broker),
    byNode: index('lookup_only_node_keys_source_node_idx').on(t.sourceId, t.nodeNum),
  }),
);

// ============ PostgreSQL Schema ============

export const lookupOnlyNodeKeysPostgres = pgTable(
  'lookup_only_node_keys',
  {
    id: pgSerial('id').primaryKey(),
    sourceId: pgText('sourceId').notNull(),
    nodeNum: pgBigint('nodeNum', { mode: 'number' }).notNull(),
    broker: pgText('broker').notNull(),
    publicKey: pgText('publicKey').notNull(),
    lastSeenAt: pgBigint('lastSeenAt', { mode: 'number' }).notNull(),
  },
  (t) => ({
    uniq: pgUniqueIndex('lookup_only_node_keys_uq').on(t.sourceId, t.nodeNum, t.broker),
    byNode: pgIndex('lookup_only_node_keys_source_node_idx').on(t.sourceId, t.nodeNum),
  }),
);

// ============ MySQL Schema ============

export const lookupOnlyNodeKeysMysql = mysqlTable(
  'lookup_only_node_keys',
  {
    id: mySerial('id').primaryKey(),
    sourceId: myVarchar('sourceId', { length: 64 }).notNull(),
    nodeNum: myBigint('nodeNum', { mode: 'number' }).notNull(),
    broker: myVarchar('broker', { length: 255 }).notNull(),
    publicKey: myVarchar('publicKey', { length: 128 }).notNull(),
    lastSeenAt: myBigint('lastSeenAt', { mode: 'number' }).notNull(),
  },
  (t) => ({
    uniq: myUniqueIndex('lookup_only_node_keys_uq').on(t.sourceId, t.nodeNum, t.broker),
    byNode: myIndex('lookup_only_node_keys_source_node_idx').on(t.sourceId, t.nodeNum),
  }),
);
