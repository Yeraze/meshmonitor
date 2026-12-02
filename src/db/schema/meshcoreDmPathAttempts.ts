/**
 * Drizzle schema for `meshcore_dm_path_attempts` (issue #6634).
 *
 * One row per MeshCore DM *attempt* MeshMonitor sent: the route the Companion
 * used for that attempt (its cached out path at send time, or a flood when it
 * had none) and how the attempt ended. A message can have several attempts
 * (the #3977 retry cadence: same path, then flood), so this is keyed by
 * `(sourceId, messageId, attempt)`, not by message.
 *
 * The path suggester (`meshcorePathSuggester.ts`) learns link reliability from
 * these outcomes: a delivered attempt is evidence every link on its path
 * worked; a timeout is evidence against them. `message_events` keeps the
 * per-message timeline but never recorded which path an attempt used.
 *
 * `outcome` is 'pending' until the ack or the retry timer settles it. A row
 * still pending after a restart simply stays pending; the suggester ignores
 * pending rows.
 *
 * PER-SOURCE — every row carries a `sourceId`.
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, bigint as pgBigint, serial as pgSerial, integer as pgInteger, index as pgIndex } from 'drizzle-orm/pg-core';
import { mysqlTable, varchar as myVarchar, int as myInt, bigint as myBigint, index as myIndex } from 'drizzle-orm/mysql-core';

// ============ SQLite Schema ============

export const meshcoreDmPathAttemptsSqlite = sqliteTable('meshcore_dm_path_attempts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sourceId: text('sourceId').notNull(),
  messageId: text('messageId').notNull(),
  contactPublicKey: text('contactPublicKey').notNull(),
  attempt: integer('attempt').notNull(),
  // Comma-separated hop tokens ("a3,7f" / "a3f2,7f01"); '' = direct (0 hops);
  // NULL = flood (no cached path).
  pathHex: text('pathHex'),
  hashBytes: integer('hashBytes'),
  outcome: text('outcome').notNull(),
  sentAt: integer('sentAt').notNull(),
  resolvedAt: integer('resolvedAt'),
}, (t) => ({
  contactIdx: index('meshcore_dm_path_attempts_contact_idx').on(t.sourceId, t.contactPublicKey, t.sentAt),
  timeIdx: index('meshcore_dm_path_attempts_time_idx').on(t.sourceId, t.sentAt),
}));

// ============ PostgreSQL Schema ============

export const meshcoreDmPathAttemptsPostgres = pgTable('meshcore_dm_path_attempts', {
  id: pgSerial('id').primaryKey(),
  sourceId: pgText('sourceId').notNull(),
  messageId: pgText('messageId').notNull(),
  contactPublicKey: pgText('contactPublicKey').notNull(),
  attempt: pgInteger('attempt').notNull(),
  pathHex: pgText('pathHex'),
  hashBytes: pgInteger('hashBytes'),
  outcome: pgText('outcome').notNull(),
  sentAt: pgBigint('sentAt', { mode: 'number' }).notNull(),
  resolvedAt: pgBigint('resolvedAt', { mode: 'number' }),
}, (t) => ({
  contactIdx: pgIndex('meshcore_dm_path_attempts_contact_idx').on(t.sourceId, t.contactPublicKey, t.sentAt),
  timeIdx: pgIndex('meshcore_dm_path_attempts_time_idx').on(t.sourceId, t.sentAt),
}));

// ============ MySQL Schema ============

export const meshcoreDmPathAttemptsMysql = mysqlTable('meshcore_dm_path_attempts', {
  id: myInt('id').autoincrement().primaryKey(),
  sourceId: myVarchar('sourceId', { length: 64 }).notNull(),
  messageId: myVarchar('messageId', { length: 64 }).notNull(),
  contactPublicKey: myVarchar('contactPublicKey', { length: 64 }).notNull(),
  attempt: myInt('attempt').notNull(),
  // Up to 3 hash bytes per hop x 63 hops, plus separators.
  pathHex: myVarchar('pathHex', { length: 512 }),
  hashBytes: myInt('hashBytes'),
  outcome: myVarchar('outcome', { length: 16 }).notNull(),
  sentAt: myBigint('sentAt', { mode: 'number' }).notNull(),
  resolvedAt: myBigint('resolvedAt', { mode: 'number' }),
}, (t) => ({
  contactIdx: myIndex('meshcore_dm_path_attempts_contact_idx').on(t.sourceId, t.contactPublicKey, t.sentAt),
  timeIdx: myIndex('meshcore_dm_path_attempts_time_idx').on(t.sourceId, t.sentAt),
}));
