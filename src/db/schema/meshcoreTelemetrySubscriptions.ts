/**
 * Drizzle schema for `meshcore_telemetry_subscriptions` (issue #6695).
 *
 * One row per (source, remote node) subscribed to MeshCore v1.19 telemetry
 * pushes. Settings (enabled, deltas) plus live state (push tag, expiry, scope,
 * retry counters), persisted so restarts and saves never re-subscribe early.
 *
 * PER-SOURCE — every row carries a `sourceId`.
 */
import { sqliteTable, text, integer, real, uniqueIndex } from 'drizzle-orm/sqlite-core';
import {
  pgTable, text as pgText, bigint as pgBigint, serial as pgSerial, integer as pgInteger,
  boolean as pgBoolean, doublePrecision as pgDouble, uniqueIndex as pgUniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  mysqlTable, varchar as myVarchar, int as myInt, bigint as myBigint, boolean as myBoolean,
  double as myDouble, uniqueIndex as myUniqueIndex,
} from 'drizzle-orm/mysql-core';

const UQ = 'meshcore_telem_subs_source_key_uq';

export const meshcoreTelemetrySubscriptionsSqlite = sqliteTable('meshcore_telemetry_subscriptions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sourceId: text('sourceId').notNull(),
  publicKey: text('publicKey').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  voltageDelta: real('voltageDelta').notNull(),
  temperatureDelta: real('temperatureDelta').notNull(),
  pushTag: integer('pushTag'),
  expiresAt: integer('expiresAt'),
  scope: text('scope'),
  deltasChangedAt: integer('deltasChangedAt'),
  lastAttemptAt: integer('lastAttemptAt'),
  lastSuccessAt: integer('lastSuccessAt'),
  lastPushAt: integer('lastPushAt'),
  missCount: integer('missCount').notNull().default(0),
  cooldownUntil: integer('cooldownUntil'),
  lastError: text('lastError'),
  updatedAt: integer('updatedAt').notNull(),
}, (t) => ({
  sourceKey: uniqueIndex(UQ).on(t.sourceId, t.publicKey),
}));

export const meshcoreTelemetrySubscriptionsPostgres = pgTable('meshcore_telemetry_subscriptions', {
  id: pgSerial('id').primaryKey(),
  sourceId: pgText('sourceId').notNull(),
  publicKey: pgText('publicKey').notNull(),
  enabled: pgBoolean('enabled').notNull().default(false),
  voltageDelta: pgDouble('voltageDelta').notNull(),
  temperatureDelta: pgDouble('temperatureDelta').notNull(),
  // Unsigned 32-bit tag: BIGINT, not the signed 32-bit INTEGER.
  pushTag: pgBigint('pushTag', { mode: 'number' }),
  expiresAt: pgBigint('expiresAt', { mode: 'number' }),
  scope: pgText('scope'),
  deltasChangedAt: pgBigint('deltasChangedAt', { mode: 'number' }),
  lastAttemptAt: pgBigint('lastAttemptAt', { mode: 'number' }),
  lastSuccessAt: pgBigint('lastSuccessAt', { mode: 'number' }),
  lastPushAt: pgBigint('lastPushAt', { mode: 'number' }),
  missCount: pgInteger('missCount').notNull().default(0),
  cooldownUntil: pgBigint('cooldownUntil', { mode: 'number' }),
  lastError: pgText('lastError'),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
}, (t) => ({
  sourceKey: pgUniqueIndex(UQ).on(t.sourceId, t.publicKey),
}));

export const meshcoreTelemetrySubscriptionsMysql = mysqlTable('meshcore_telemetry_subscriptions', {
  id: myInt('id').autoincrement().primaryKey(),
  sourceId: myVarchar('sourceId', { length: 64 }).notNull(),
  publicKey: myVarchar('publicKey', { length: 64 }).notNull(),
  enabled: myBoolean('enabled').notNull().default(false),
  voltageDelta: myDouble('voltageDelta').notNull(),
  temperatureDelta: myDouble('temperatureDelta').notNull(),
  pushTag: myBigint('pushTag', { mode: 'number' }),
  expiresAt: myBigint('expiresAt', { mode: 'number' }),
  scope: myVarchar('scope', { length: 64 }),
  deltasChangedAt: myBigint('deltasChangedAt', { mode: 'number' }),
  lastAttemptAt: myBigint('lastAttemptAt', { mode: 'number' }),
  lastSuccessAt: myBigint('lastSuccessAt', { mode: 'number' }),
  lastPushAt: myBigint('lastPushAt', { mode: 'number' }),
  missCount: myInt('missCount').notNull().default(0),
  cooldownUntil: myBigint('cooldownUntil', { mode: 'number' }),
  lastError: myVarchar('lastError', { length: 32 }),
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
}, (t) => ({
  sourceKey: myUniqueIndex(UQ).on(t.sourceId, t.publicKey),
}));
