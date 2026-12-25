/**
 * Drizzle schema definition for MeshCore nodes table
 * Supports SQLite, PostgreSQL, and MySQL
 *
 * MeshCore uses public keys (64-char hex) as primary identifiers
 * instead of numeric node IDs like Meshtastic.
 */
import { sqliteTable, text, integer, real, primaryKey as sqlitePrimaryKey } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, integer as pgInteger, real as pgReal, doublePrecision as pgDoublePrecision, boolean as pgBoolean, bigint as pgBigint, primaryKey as pgPrimaryKey } from 'drizzle-orm/pg-core';
import { mysqlTable, varchar as myVarchar, int as myInt, double as myDouble, boolean as myBoolean, bigint as myBigint, primaryKey as myPrimaryKey } from 'drizzle-orm/mysql-core';

/**
 * MeshCore device types
 * 0 = Unknown
 * 1 = Companion (full-featured client)
 * 2 = Repeater (relay-only)
 * 3 = Room Server (BBS-style server)
 */

// ============ SQLite Schema ============

export const meshcoreNodesSqlite = sqliteTable('meshcore_nodes', {
  // 64 character hex public key — part of composite PK after migration 061
  publicKey: text('publicKey').notNull(),

  // Node identity
  name: text('name'),
  advType: integer('advType'), // 1=Companion, 2=Repeater, 3=RoomServer

  // Radio configuration
  txPower: integer('txPower'),
  maxTxPower: integer('maxTxPower'),
  radioFreq: real('radioFreq'),      // MHz (e.g., 910.525)
  radioBw: real('radioBw'),          // Bandwidth in kHz (e.g., 62.5)
  radioSf: integer('radioSf'),       // Spreading factor (e.g., 7)
  radioCr: integer('radioCr'),       // Coding rate (e.g., 5)

  // Position (if available)
  latitude: real('latitude'),
  longitude: real('longitude'),
  altitude: real('altitude'),
  // Which ingest path last wrote latitude/longitude: 'contact' (static/advert
  // position) or 'telemetry' (Cayenne-LPP GNSS fix). Lets upsertNode give a
  // telemetry fix precedence over the static contact position once
  // established (migration 111, issue #3908). NULL means unknown/pre-migration.
  positionSource: text('positionSource'),
  // #5578 (migration 194): did the latest ADVERT heard from this node carry a
  // position? false = it did not, though latitude/longitude above still hold
  // the last known fix (#3504). NULL = unknown (no advert seen since 194).
  lastAdvertHadPosition: integer('lastAdvertHadPosition', { mode: 'boolean' }),
  // #5909 (migration 215): did the latest ADVERT signature check out? Written
  // only by meshcore_mqtt ingest. NULL = never checked (device sources, or a
  // row that predates 215).
  advertSignatureVerified: integer('advertSignatureVerified', { mode: 'boolean' }),
  // #6281 (migration 227): security scanner flags. Written only by the scanner
  // (setNodeSecurityFlags) and the clear route; upsertNode never touches them.
  isExcessivePackets: integer('isExcessivePackets', { mode: 'boolean' }).default(false),
  packetRatePerHour: integer('packetRatePerHour'),
  advertRatePerHour: integer('advertRatePerHour'),
  packetRateLastChecked: integer('packetRateLastChecked'), // ms
  isTimeOffsetIssue: integer('isTimeOffsetIssue', { mode: 'boolean' }).default(false),
  timeOffsetSeconds: integer('timeOffsetSeconds'),
  timeOffsetSource: text('timeOffsetSource'), // 'advert' | 'message'
  timeOffsetCheckedAt: integer('timeOffsetCheckedAt'), // ms
  // #6274 (migration 230): set once this reporter's neighbour table has had its
  // first evaluation. Only the neighbour watch writes it; upsertNode never does.
  neighborWatchBaselinedAt: integer('neighborWatchBaselinedAt'), // ms
  // #5842 (migration 206): MeshMonitor-only location override, parallel to the
  // Meshtastic `nodes.positionOverride*` columns. Advert ingest never writes
  // these, and the override is never copied into latitude/longitude above.
  positionOverrideEnabled: integer('positionOverrideEnabled', { mode: 'boolean' }).default(false),
  latitudeOverride: real('latitudeOverride'),
  longitudeOverride: real('longitudeOverride'),
  altitudeOverride: real('altitudeOverride'),
  positionOverrideIsPrivate: integer('positionOverrideIsPrivate', { mode: 'boolean' }).default(false),
  // Per-node Timezone Override (IANA name, #6523). Only the timezone route writes it;
  // the automatic zone is derived from position on read and never stored.
  timezoneOverride: text('timezoneOverride'),

  // Telemetry
  batteryMv: integer('batteryMv'),   // Battery voltage in millivolts
  uptimeSecs: integer('uptimeSecs'), // Uptime in seconds

  // Signal quality (from last received packet)
  rssi: integer('rssi'),
  snr: real('snr'),
  lastHeard: integer('lastHeard'),   // Unix timestamp
  // #5390: earliest reception this source recorded for the node, MILLISECONDS
  // (same unit as MeshCore lastHeard). Set once from the first plausible lastHeard; never overwritten.
  firstHeard: integer('firstHeard'),

  // Admin status
  hasAdminAccess: integer('hasAdminAccess', { mode: 'boolean' }).default(false),
  lastAdminCheck: integer('lastAdminCheck'),
  // Optional saved admin password — AES-256-GCM ciphertext + metadata as JSON
  // (see migration 070 and src/server/services/meshcoreCredentialStore.ts).
  // NULL means "no saved credential, prompt the user". Persistence is only
  // offered when SESSION_SECRET was explicitly configured (otherwise the
  // ciphertext would be unrecoverable across restarts).
  adminCredential: text('adminCredential'),
  // Our companion's public key when a blank-password (ACL) login was confirmed
  // as admin (migration 270, #6939). Not a secret.
  aclLoginSelfKey: text('aclLoginSelfKey'),

  // Local node indicator
  isLocalNode: integer('isLocalNode', { mode: 'boolean' }).default(false),

  // Favorite indicator (migration 094). MeshCore firmware has no native
  // favorite concept, so this is stored server-side only and never pushed to
  // the device. Favorited nodes are pinned to the top of the node list.
  isFavorite: integer('isFavorite', { mode: 'boolean' }).default(false),

  // Owning source — required as part of composite PK after migration 061.
  sourceId: text('sourceId').notNull(),

  // Per-node remote-telemetry retrieval config (migration 060). The
  // MeshCoreRemoteTelemetryScheduler reads these to decide whether to
  // send `req_telemetry_sync` to this node on each tick.
  telemetryEnabled: integer('telemetryEnabled', { mode: 'boolean' }).default(false),
  telemetryIntervalMinutes: integer('telemetryIntervalMinutes').default(60),
  lastTelemetryRequestAt: integer('lastTelemetryRequestAt'),
  // Retry-burst / cooldown state (migration 220, #6033). Distinct from
  // lastTelemetryRequestAt (a request stamp) so a save or restart never
  // re-arms a cooldown or resets the miss count. lastTelemetrySuccessAt is
  // the last time a scheduled poll actually returned rows; telemetryMissCount
  // is the consecutive empty/timeout count; telemetryCooldownUntil (epoch ms)
  // blocks eligibility until it passes. NULL = none.
  lastTelemetrySuccessAt: integer('lastTelemetrySuccessAt'),
  telemetryMissCount: integer('telemetryMissCount').default(0),
  telemetryCooldownUntil: integer('telemetryCooldownUntil'),

  // Per-node neighbours-retrieval config (migration 153, #4618). Read by the
  // MeshCoreNeighboursScheduler; a separate column set from the telemetry trio
  // above so the two schedulers keep independent per-node cadences.
  neighborsEnabled: integer('neighborsEnabled', { mode: 'boolean' }).default(false),
  neighborsIntervalMinutes: integer('neighborsIntervalMinutes').default(60),
  lastNeighborsRequestAt: integer('lastNeighborsRequestAt'),

  // Per-node time-sync config (migration 156, #4916). Read by the
  // MeshCoreTimeSyncScheduler; a THIRD separate column set so time-sync,
  // telemetry, and neighbours each keep an independent per-node cadence.
  // Default 720 min (12h) — one sync costs 2-4 packets on the air
  // (`time <epoch>` + reply, plus login + reply when no admin session is
  // remembered, #5785), so this is far slower than the
  // 15-min Meshtastic auto time-sync default.
  timeSyncEnabled: integer('timeSyncEnabled', { mode: 'boolean' }).default(false),
  timeSyncIntervalMinutes: integer('timeSyncIntervalMinutes').default(720),
  lastTimeSyncAt: integer('lastTimeSyncAt'),

  // #5553 (migration 191): last time the LOCAL repeater's `neighbors` table
  // listed this node (epoch ms). NULL = learned from a RAW advert only, so not
  // a known zero-hop neighbour.
  repeaterNeighborAt: integer('repeaterNeighborAt'),

  // Per-room-server sync config (migration 072).
  roomSyncEnabled: integer('roomSyncEnabled', { mode: 'boolean' }).default(false),
  roomSyncIntervalMinutes: integer('roomSyncIntervalMinutes').default(60),
  lastRoomSyncAt: integer('lastRoomSyncAt'),
  lastRoomPostAt: integer('lastRoomPostAt'),
  roomSyncFailureCount: integer('roomSyncFailureCount').default(0),
  roomSyncLastError: text('roomSyncLastError'),
  // Last SUCCESSFUL room login from this source (migration 237, #6408).
  // Non-NULL = joined: Room Sync may re-join with a blank-password ACL login.
  lastRoomLoginOkAt: integer('lastRoomLoginOkAt'),
  // Last "Clear stored posts & re-sync" from this source (migration 251,
  // #6579): persisted 30-min cooldown + the one owed Room Sync login.
  lastRoomClearAt: integer('lastRoomClearAt'),
  roomCredential: text('roomCredential'),

  // MeshCore per-contact forwarding route (migration 068).
  // `outPath` is a comma-separated hex chain of hop hashes ("a3,7f,02");
  // `pathLen` is the hop count. Both NULL when the firmware's
  // OUT_PATH_UNKNOWN (0xFF) sentinel is set — next send will flood.
  outPath: text('out_path'),
  pathLen: integer('path_len'),

  // Timestamps
  createdAt: integer('createdAt').notNull(),
  updatedAt: integer('updatedAt').notNull(),
}, (table) => ({
  pk: sqlitePrimaryKey({ columns: [table.sourceId, table.publicKey] }),
}));

// ============ PostgreSQL Schema ============

export const meshcoreNodesPostgres = pgTable('meshcore_nodes', {
  publicKey: pgText('publicKey').notNull(),

  name: pgText('name'),
  advType: pgInteger('advType'),

  txPower: pgInteger('txPower'),
  maxTxPower: pgInteger('maxTxPower'),
  radioFreq: pgReal('radioFreq'),
  radioBw: pgReal('radioBw'),
  radioSf: pgInteger('radioSf'),
  radioCr: pgInteger('radioCr'),

  latitude: pgDoublePrecision('latitude'),
  longitude: pgDoublePrecision('longitude'),
  altitude: pgDoublePrecision('altitude'),
  positionSource: pgText('positionSource'),
  lastAdvertHadPosition: pgBoolean('lastAdvertHadPosition'),
  // #5909 (migration 215): did the latest ADVERT signature check out? Written
  // only by meshcore_mqtt ingest. NULL = never checked (device sources, or a
  // row that predates 215).
  advertSignatureVerified: pgBoolean('advertSignatureVerified'),
  isExcessivePackets: pgBoolean('isExcessivePackets').default(false),
  packetRatePerHour: pgInteger('packetRatePerHour'),
  advertRatePerHour: pgInteger('advertRatePerHour'),
  packetRateLastChecked: pgBigint('packetRateLastChecked', { mode: 'number' }),
  isTimeOffsetIssue: pgBoolean('isTimeOffsetIssue').default(false),
  timeOffsetSeconds: pgInteger('timeOffsetSeconds'),
  timeOffsetSource: pgText('timeOffsetSource'),
  timeOffsetCheckedAt: pgBigint('timeOffsetCheckedAt', { mode: 'number' }),
  neighborWatchBaselinedAt: pgBigint('neighborWatchBaselinedAt', { mode: 'number' }),
  positionOverrideEnabled: pgBoolean('positionOverrideEnabled').default(false),
  latitudeOverride: pgDoublePrecision('latitudeOverride'),
  longitudeOverride: pgDoublePrecision('longitudeOverride'),
  altitudeOverride: pgDoublePrecision('altitudeOverride'),
  positionOverrideIsPrivate: pgBoolean('positionOverrideIsPrivate').default(false),
  // Per-node Timezone Override (IANA name, #6523). Only the timezone route writes it;
  // the automatic zone is derived from position on read and never stored.
  timezoneOverride: pgText('timezoneOverride'),

  batteryMv: pgInteger('batteryMv'),
  uptimeSecs: pgBigint('uptimeSecs', { mode: 'number' }),

  rssi: pgInteger('rssi'),
  snr: pgReal('snr'),
  lastHeard: pgBigint('lastHeard', { mode: 'number' }),
  // #5390: earliest reception this source recorded for the node, MILLISECONDS
  // (same unit as MeshCore lastHeard). Set once from the first plausible lastHeard; never overwritten.
  firstHeard: pgBigint('firstHeard', { mode: 'number' }),

  hasAdminAccess: pgBoolean('hasAdminAccess').default(false),
  lastAdminCheck: pgBigint('lastAdminCheck', { mode: 'number' }),
  adminCredential: pgText('adminCredential'),
  aclLoginSelfKey: pgText('aclLoginSelfKey'),

  isLocalNode: pgBoolean('isLocalNode').default(false),

  isFavorite: pgBoolean('isFavorite').default(false),

  sourceId: pgText('sourceId').notNull(),

  telemetryEnabled: pgBoolean('telemetryEnabled').default(false),
  telemetryIntervalMinutes: pgInteger('telemetryIntervalMinutes').default(60),
  lastTelemetryRequestAt: pgBigint('lastTelemetryRequestAt', { mode: 'number' }),
  // Retry-burst / cooldown state (migration 220, #6033). See SQLite comment.
  lastTelemetrySuccessAt: pgBigint('lastTelemetrySuccessAt', { mode: 'number' }),
  telemetryMissCount: pgInteger('telemetryMissCount').default(0),
  telemetryCooldownUntil: pgBigint('telemetryCooldownUntil', { mode: 'number' }),

  neighborsEnabled: pgBoolean('neighborsEnabled').default(false),
  neighborsIntervalMinutes: pgInteger('neighborsIntervalMinutes').default(60),
  lastNeighborsRequestAt: pgBigint('lastNeighborsRequestAt', { mode: 'number' }),

  // Per-node time-sync config (migration 156, #4916). Read by the
  // MeshCoreTimeSyncScheduler; a THIRD separate column set so time-sync,
  // telemetry, and neighbours each keep an independent per-node cadence.
  // Default 720 min (12h) — one sync costs 2-4 packets on the air
  // (`time <epoch>` + reply, plus login + reply when no admin session is
  // remembered, #5785), so this is far slower than the
  // 15-min Meshtastic auto time-sync default.
  timeSyncEnabled: pgBoolean('timeSyncEnabled').default(false),
  timeSyncIntervalMinutes: pgInteger('timeSyncIntervalMinutes').default(720),
  lastTimeSyncAt: pgBigint('lastTimeSyncAt', { mode: 'number' }),
  repeaterNeighborAt: pgBigint('repeaterNeighborAt', { mode: 'number' }),

  roomSyncEnabled: pgBoolean('roomSyncEnabled').default(false),
  roomSyncIntervalMinutes: pgInteger('roomSyncIntervalMinutes').default(60),
  lastRoomSyncAt: pgBigint('lastRoomSyncAt', { mode: 'number' }),
  lastRoomPostAt: pgBigint('lastRoomPostAt', { mode: 'number' }),
  roomSyncFailureCount: pgInteger('roomSyncFailureCount').default(0),
  roomSyncLastError: pgText('roomSyncLastError'),
  lastRoomLoginOkAt: pgBigint('lastRoomLoginOkAt', { mode: 'number' }),
  lastRoomClearAt: pgBigint('lastRoomClearAt', { mode: 'number' }),
  roomCredential: pgText('roomCredential'),

  outPath: pgText('out_path'),
  pathLen: pgInteger('path_len'),

  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
}, (table) => ({
  pk: pgPrimaryKey({ columns: [table.sourceId, table.publicKey] }),
}));

// ============ MySQL Schema ============

export const meshcoreNodesMysql = mysqlTable('meshcore_nodes', {
  publicKey: myVarchar('publicKey', { length: 64 }).notNull(),

  name: myVarchar('name', { length: 255 }),
  advType: myInt('advType'),

  txPower: myInt('txPower'),
  maxTxPower: myInt('maxTxPower'),
  radioFreq: myDouble('radioFreq'),
  radioBw: myDouble('radioBw'),
  radioSf: myInt('radioSf'),
  radioCr: myInt('radioCr'),

  latitude: myDouble('latitude'),
  longitude: myDouble('longitude'),
  altitude: myDouble('altitude'),
  positionSource: myVarchar('positionSource', { length: 16 }),
  lastAdvertHadPosition: myBoolean('lastAdvertHadPosition'),
  // #5909 (migration 215): did the latest ADVERT signature check out? Written
  // only by meshcore_mqtt ingest. NULL = never checked (device sources, or a
  // row that predates 215).
  advertSignatureVerified: myBoolean('advertSignatureVerified'),
  isExcessivePackets: myBoolean('isExcessivePackets').default(false),
  packetRatePerHour: myInt('packetRatePerHour'),
  advertRatePerHour: myInt('advertRatePerHour'),
  packetRateLastChecked: myBigint('packetRateLastChecked', { mode: 'number' }),
  isTimeOffsetIssue: myBoolean('isTimeOffsetIssue').default(false),
  timeOffsetSeconds: myInt('timeOffsetSeconds'),
  timeOffsetSource: myVarchar('timeOffsetSource', { length: 16 }),
  timeOffsetCheckedAt: myBigint('timeOffsetCheckedAt', { mode: 'number' }),
  neighborWatchBaselinedAt: myBigint('neighborWatchBaselinedAt', { mode: 'number' }),
  positionOverrideEnabled: myBoolean('positionOverrideEnabled').default(false),
  latitudeOverride: myDouble('latitudeOverride'),
  longitudeOverride: myDouble('longitudeOverride'),
  altitudeOverride: myDouble('altitudeOverride'),
  positionOverrideIsPrivate: myBoolean('positionOverrideIsPrivate').default(false),
  // Per-node Timezone Override (IANA name, #6523). Only the timezone route writes it;
  // the automatic zone is derived from position on read and never stored.
  timezoneOverride: myVarchar('timezoneOverride', { length: 64 }),

  batteryMv: myInt('batteryMv'),
  uptimeSecs: myBigint('uptimeSecs', { mode: 'number' }),

  rssi: myInt('rssi'),
  snr: myDouble('snr'),
  lastHeard: myBigint('lastHeard', { mode: 'number' }),
  // #5390: earliest reception this source recorded for the node, MILLISECONDS
  // (same unit as MeshCore lastHeard). Set once from the first plausible lastHeard; never overwritten.
  firstHeard: myBigint('firstHeard', { mode: 'number' }),

  hasAdminAccess: myBoolean('hasAdminAccess').default(false),
  lastAdminCheck: myBigint('lastAdminCheck', { mode: 'number' }),
  adminCredential: myVarchar('adminCredential', { length: 1024 }),
  aclLoginSelfKey: myVarchar('aclLoginSelfKey', { length: 64 }),

  isLocalNode: myBoolean('isLocalNode').default(false),

  isFavorite: myBoolean('isFavorite').default(false),

  sourceId: myVarchar('sourceId', { length: 64 }).notNull(),

  telemetryEnabled: myBoolean('telemetryEnabled').default(false),
  telemetryIntervalMinutes: myInt('telemetryIntervalMinutes').default(60),
  lastTelemetryRequestAt: myBigint('lastTelemetryRequestAt', { mode: 'number' }),
  // Retry-burst / cooldown state (migration 220, #6033). See SQLite comment.
  lastTelemetrySuccessAt: myBigint('lastTelemetrySuccessAt', { mode: 'number' }),
  telemetryMissCount: myInt('telemetryMissCount').default(0),
  telemetryCooldownUntil: myBigint('telemetryCooldownUntil', { mode: 'number' }),

  neighborsEnabled: myBoolean('neighborsEnabled').default(false),
  neighborsIntervalMinutes: myInt('neighborsIntervalMinutes').default(60),
  lastNeighborsRequestAt: myBigint('lastNeighborsRequestAt', { mode: 'number' }),

  // Per-node time-sync config (migration 156, #4916). Read by the
  // MeshCoreTimeSyncScheduler; a THIRD separate column set so time-sync,
  // telemetry, and neighbours each keep an independent per-node cadence.
  // Default 720 min (12h) — one sync costs 2-4 packets on the air
  // (`time <epoch>` + reply, plus login + reply when no admin session is
  // remembered, #5785), so this is far slower than the
  // 15-min Meshtastic auto time-sync default.
  timeSyncEnabled: myBoolean('timeSyncEnabled').default(false),
  timeSyncIntervalMinutes: myInt('timeSyncIntervalMinutes').default(720),
  lastTimeSyncAt: myBigint('lastTimeSyncAt', { mode: 'number' }),
  repeaterNeighborAt: myBigint('repeaterNeighborAt', { mode: 'number' }),

  roomSyncEnabled: myBoolean('roomSyncEnabled').default(false),
  roomSyncIntervalMinutes: myInt('roomSyncIntervalMinutes').default(60),
  lastRoomSyncAt: myBigint('lastRoomSyncAt', { mode: 'number' }),
  lastRoomPostAt: myBigint('lastRoomPostAt', { mode: 'number' }),
  roomSyncFailureCount: myInt('roomSyncFailureCount').default(0),
  roomSyncLastError: myVarchar('roomSyncLastError', { length: 32 }),
  lastRoomLoginOkAt: myBigint('lastRoomLoginOkAt', { mode: 'number' }),
  lastRoomClearAt: myBigint('lastRoomClearAt', { mode: 'number' }),
  roomCredential: myVarchar('roomCredential', { length: 1024 }),

  outPath: myVarchar('out_path', { length: 255 }),
  pathLen: myInt('path_len'),

  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
}, (table) => ({
  pk: myPrimaryKey({ columns: [table.sourceId, table.publicKey] }),
}));

// ============ Type Inference ============

export type MeshCoreNodeSqlite = typeof meshcoreNodesSqlite.$inferSelect;
export type NewMeshCoreNodeSqlite = typeof meshcoreNodesSqlite.$inferInsert;
export type MeshCoreNodePostgres = typeof meshcoreNodesPostgres.$inferSelect;
export type NewMeshCoreNodePostgres = typeof meshcoreNodesPostgres.$inferInsert;
export type MeshCoreNodeMysql = typeof meshcoreNodesMysql.$inferSelect;
export type NewMeshCoreNodeMysql = typeof meshcoreNodesMysql.$inferInsert;
