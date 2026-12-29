/**
 * Drizzle schema for `meshcore_observer_broker_presets` (migration 274):
 * MeshCore Analyzer Observer brokers an admin saved so every MeshCore source
 * can add them in one click.
 *
 * GLOBAL by design (no sourceId): one broker is reused by many sources. Only
 * admins write rows; anyone who can edit a source or its configuration may
 * read them. `audience` is a signed-token broker's token audience (its host
 * name), not a secret. No secrets: a username/password broker's login stays per source
 * (meshcore_observer_credentials).
 */
import { sqliteTable, text, integer, uniqueIndex } from 'drizzle-orm/sqlite-core';
import {
  pgTable,
  text as pgText,
  boolean as pgBoolean,
  bigint as pgBigint,
  serial as pgSerial,
  uniqueIndex as pgUniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  mysqlTable,
  varchar as myVarchar,
  int as myInt,
  boolean as myBoolean,
  bigint as myBigint,
  uniqueIndex as myUniqueIndex,
} from 'drizzle-orm/mysql-core';

// ============ SQLite Schema ============

export const meshcoreObserverBrokerPresetsSqlite = sqliteTable('meshcore_observer_broker_presets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  authMode: text('authMode').notNull().default('token'),
  audience: text('audience'),
  verifyTls: integer('verifyTls', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('createdAt').notNull(),
  updatedAt: integer('updatedAt').notNull(),
}, (t) => ({
  nameUniq: uniqueIndex('meshcore_observer_broker_presets_name_idx').on(t.name),
}));

// ============ PostgreSQL Schema ============

export const meshcoreObserverBrokerPresetsPostgres = pgTable('meshcore_observer_broker_presets', {
  id: pgSerial('id').primaryKey(),
  name: pgText('name').notNull(),
  url: pgText('url').notNull(),
  authMode: pgText('authMode').notNull().default('token'),
  audience: pgText('audience'),
  verifyTls: pgBoolean('verifyTls').notNull().default(true),
  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
}, (t) => ({
  nameUniq: pgUniqueIndex('meshcore_observer_broker_presets_name_idx').on(t.name),
}));

// ============ MySQL Schema ============

export const meshcoreObserverBrokerPresetsMysql = mysqlTable('meshcore_observer_broker_presets', {
  id: myInt('id').autoincrement().primaryKey(),
  name: myVarchar('name', { length: 64 }).notNull(),
  url: myVarchar('url', { length: 255 }).notNull(),
  authMode: myVarchar('authMode', { length: 16 }).notNull().default('token'),
  audience: myVarchar('audience', { length: 255 }),
  verifyTls: myBoolean('verifyTls').notNull().default(true),
  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
}, (t) => ({
  nameUniq: myUniqueIndex('meshcore_observer_broker_presets_name_idx').on(t.name),
}));

// ============ Type Inference ============

export type MeshCoreObserverBrokerPresetSqlite = typeof meshcoreObserverBrokerPresetsSqlite.$inferSelect;
export type MeshCoreObserverBrokerPresetPostgres = typeof meshcoreObserverBrokerPresetsPostgres.$inferSelect;
export type MeshCoreObserverBrokerPresetMysql = typeof meshcoreObserverBrokerPresetsMysql.$inferSelect;
