/**
 * Drizzle schema for received MeshBeacon offers (firmware 2.8+, #4723).
 *
 * Beacons were previously transient: `buildMeshBeaconContext` fired automations
 * off the packet and the offer was discarded. An actionable invitation card
 * needs them to outlive the packet — both to render at all, and so a dismissal
 * survives the next rebroadcast instead of nagging.
 *
 * Per-source, keyed on (sourceId, nodeNum): one live offer per beaconing node
 * per source. A rebroadcast UPDATES the row rather than appending, so the table
 * stays bounded by the number of beaconing neighbours, not by uptime.
 *
 * Supports SQLite, PostgreSQL, and MySQL.
 */
import {
  sqliteTable,
  text,
  integer,
  primaryKey as sqlitePrimaryKey,
  index as sqliteIndex,
} from 'drizzle-orm/sqlite-core';
import {
  pgTable,
  text as pgText,
  bigint as pgBigint,
  integer as pgInteger,
  boolean as pgBoolean,
  primaryKey as pgPrimaryKey,
  index as pgIndex,
} from 'drizzle-orm/pg-core';
import {
  mysqlTable,
  varchar as myVarchar,
  text as myText,
  bigint as myBigint,
  int as myInt,
  boolean as myBoolean,
  primaryKey as myPrimaryKey,
  index as myIndex,
} from 'drizzle-orm/mysql-core';

// ============ SQLite ============

export const meshBeaconOffersSqlite = sqliteTable('mesh_beacon_offers', {
  sourceId: text('sourceId').notNull(),
  /** Beaconing node's number (unsigned 32-bit). */
  nodeNum: integer('nodeNum').notNull(),
  /** Free-text beacon body; may be empty when the beacon carries only an offer. */
  message: text('message'),
  /** Channel the beacon advertises, when it advertises one. */
  offerChannelName: text('offerChannelName'),
  /**
   * Base64 PSK for the offered channel — a SECRET.
   *
   * `MeshBeacon.offer_channel` is a full `ChannelSettings` (name + psk), and
   * the name alone is useless: joining with the right name and the wrong key
   * produces a channel that silently decrypts nothing. It is stored so the
   * server can perform the join, and MUST NOT be serialized to any API
   * response — the accept happens server-side precisely so this never reaches
   * a client.
   */
  offerChannelPsk: text('offerChannelPsk'),
  /** The offered channel uses AES-CCM (#6945); null when none is offered or not known. */
  offerChannelUseAead: integer('offerChannelUseAead', { mode: 'boolean' }),
  /**
   * Meshtastic region enum; null when the beacon offers no region.
   *
   * Note `RegionCode.UNSET = 0`, and `offer_region` is a plain proto3 enum
   * field (no explicit presence), so a decoded 0 means "not offered" and
   * normalizes to null here. `offer_preset` is declared `optional`, so preset 0
   * (LONG_FAST) is a genuine offer — the two are deliberately asymmetric.
   */
  offerRegion: integer('offerRegion'),
  /** Modem-preset enum; null when the beacon offers no preset. Preset 0 is real. */
  offerPreset: integer('offerPreset'),
  /**
   * True when the beacon advertises a joinable network (any of channel/region/
   * preset). Mirrors the `hasOffer` convenience flag on the automation trigger
   * so a card can filter without comparing three optional columns.
   */
  hasOffer: integer('hasOffer', { mode: 'boolean' }).notNull(),
  /** ms epoch first seen; preserved across rebroadcasts. */
  firstSeenAt: integer('firstSeenAt').notNull(),
  /** ms epoch of the most recent rebroadcast. */
  lastSeenAt: integer('lastSeenAt').notNull(),
  /**
   * ms epoch the user dismissed this offer; null = still showing.
   *
   * A rebroadcast must NOT clear this — that is the whole point of persisting
   * it. It IS cleared when the offer's *content* changes (a different channel,
   * region or preset), because that is a new invitation rather than a repeat of
   * the one already declined.
   */
  dismissedAt: integer('dismissedAt'),
  /**
   * ms epoch the user muted this sender permanently; null = not muted (#5232).
   *
   * The difference from `dismissedAt` is the whole reason there are two
   * columns: a dismissal is "not now" and lapses when the advertised network
   * changes, a mute is "never" and survives that. Only an explicit un-mute
   * clears it.
   */
  mutedAt: integer('mutedAt'),
}, (table) => ({
  pk: sqlitePrimaryKey({ columns: [table.sourceId, table.nodeNum] }),
  lastSeenIdx: sqliteIndex('idx_mesh_beacon_offers_lastSeenAt').on(table.lastSeenAt),
}));

// ============ PostgreSQL ============

export const meshBeaconOffersPostgres = pgTable('mesh_beacon_offers', {
  sourceId: pgText('sourceId').notNull(),
  // nodeNum is unsigned 32-bit; PG INTEGER is signed 32-bit.
  nodeNum: pgBigint('nodeNum', { mode: 'number' }).notNull(),
  message: pgText('message'),
  offerChannelName: pgText('offerChannelName'),
  /** Base64 PSK — secret; never serialized to an API response. */
  offerChannelPsk: pgText('offerChannelPsk'),
  offerChannelUseAead: pgBoolean('offerChannelUseAead'),
  offerRegion: pgInteger('offerRegion'),
  offerPreset: pgInteger('offerPreset'),
  hasOffer: pgBoolean('hasOffer').notNull(),
  // ms-epoch timestamps overflow 32-bit INTEGER.
  firstSeenAt: pgBigint('firstSeenAt', { mode: 'number' }).notNull(),
  lastSeenAt: pgBigint('lastSeenAt', { mode: 'number' }).notNull(),
  dismissedAt: pgBigint('dismissedAt', { mode: 'number' }),
  /** ms epoch of a permanent mute (#5232); survives a changed offer. */
  mutedAt: pgBigint('mutedAt', { mode: 'number' }),
}, (table) => ({
  pk: pgPrimaryKey({ columns: [table.sourceId, table.nodeNum] }),
  lastSeenIdx: pgIndex('idx_mesh_beacon_offers_lastSeenAt').on(table.lastSeenAt),
}));

// ============ MySQL ============

export const meshBeaconOffersMysql = mysqlTable('mesh_beacon_offers', {
  // MySQL PK columns must be bounded length, not TEXT.
  sourceId: myVarchar('sourceId', { length: 191 }).notNull(),
  nodeNum: myBigint('nodeNum', { mode: 'number' }).notNull(),
  message: myText('message'),
  offerChannelName: myVarchar('offerChannelName', { length: 255 }),
  /** Base64 PSK — secret; never serialized to an API response. */
  offerChannelPsk: myText('offerChannelPsk'),
  offerChannelUseAead: myBoolean('offerChannelUseAead'),
  offerRegion: myInt('offerRegion'),
  offerPreset: myInt('offerPreset'),
  hasOffer: myBoolean('hasOffer').notNull(),
  firstSeenAt: myBigint('firstSeenAt', { mode: 'number' }).notNull(),
  lastSeenAt: myBigint('lastSeenAt', { mode: 'number' }).notNull(),
  dismissedAt: myBigint('dismissedAt', { mode: 'number' }),
  /** ms epoch of a permanent mute (#5232); survives a changed offer. */
  mutedAt: myBigint('mutedAt', { mode: 'number' }),
}, (table) => ({
  pk: myPrimaryKey({ columns: [table.sourceId, table.nodeNum] }),
  lastSeenIdx: myIndex('idx_mesh_beacon_offers_lastSeenAt').on(table.lastSeenAt),
}));

// ============ TYPE INFERENCE ============

export type MeshBeaconOfferSqlite = typeof meshBeaconOffersSqlite.$inferSelect;
export type NewMeshBeaconOfferSqlite = typeof meshBeaconOffersSqlite.$inferInsert;
export type MeshBeaconOfferPostgres = typeof meshBeaconOffersPostgres.$inferSelect;
export type NewMeshBeaconOfferPostgres = typeof meshBeaconOffersPostgres.$inferInsert;
export type MeshBeaconOfferMysql = typeof meshBeaconOffersMysql.$inferSelect;
export type NewMeshBeaconOfferMysql = typeof meshBeaconOffersMysql.$inferInsert;
