/**
 * Drizzle schema definition for the nodes table
 * Supports SQLite, PostgreSQL, and MySQL
 */
import { sqliteTable, text, integer, real, primaryKey as sqlitePrimaryKey, uniqueIndex as sqliteUniqueIndex } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, integer as pgInteger, real as pgReal, doublePrecision as pgDoublePrecision, boolean as pgBoolean, bigint as pgBigint, primaryKey as pgPrimaryKey, uniqueIndex as pgUniqueIndex } from 'drizzle-orm/pg-core';
import { mysqlTable, varchar as myVarchar, int as myInt, double as myDouble, boolean as myBoolean, bigint as myBigint, primaryKey as myPrimaryKey, uniqueIndex as myUniqueIndex } from 'drizzle-orm/mysql-core';

// SQLite schema
export const nodesSqlite = sqliteTable('nodes', {
  nodeNum: integer('nodeNum').notNull(),
  nodeId: text('nodeId').notNull(),
  longName: text('longName'),
  shortName: text('shortName'),
  hwModel: integer('hwModel'),
  role: integer('role'),
  hopsAway: integer('hopsAway'),
  lastMessageHops: integer('lastMessageHops'),
  viaMqtt: integer('viaMqtt', { mode: 'boolean' }),
  // Most-recent transport mechanism by which we heard this node.
  // Values map to meshtastic.MeshPacket.TransportMechanism:
  //   0=INTERNAL, 1=LORA, 2-4=LORA_ALT*, 5=MQTT, 6=MULTICAST_UDP, 7=API.
  // Updated on every heard packet (most-recent wins). Map filters
  // (Show RF / Show UDP / Show MQTT) group on it; #3112.
  transportMechanism: integer('transportMechanism'),
  /** #4240: unix seconds last heard over each transport (NULL = never).
   *  ORed against the map's visibility toggles, with the user's active window
   *  applied so stale transports decay out. */
  transportLastRf: integer('transportLastRf'),
  transportLastMqtt: integer('transportLastMqtt'),
  transportLastUdp: integer('transportLastUdp'),
  /** #5156: the ok_to_mqtt bit (Data.bitfield bit 0) of the latest
   *  MQTT-delivered packet whose bitfield we could read. NULL = unknown. */
  mqttOkToMqtt: integer('mqttOkToMqtt', { mode: 'boolean' }),
  /** #5156: unix seconds when mqttOkToMqtt was read. */
  mqttOkToMqttAt: integer('mqttOkToMqttAt'),
  /** #5156: unix seconds of the last packet heard over LoRa with via_mqtt
   *  clear (real RF, not an MQTT downlink). NULL = never. */
  rfDirectLastHeard: integer('rfDirectLastHeard'),
  isStoreForwardServer: integer('isStoreForwardServer', { mode: 'boolean' }),
  macaddr: text('macaddr'),
  latitude: real('latitude'),
  longitude: real('longitude'),
  altitude: real('altitude'),
  batteryLevel: integer('batteryLevel'),
  voltage: real('voltage'),
  channelUtilization: real('channelUtilization'),
  airUtilTx: real('airUtilTx'),
  // #6675: latest device-metrics uptime (seconds). Kept on the row so it
  // outlives the 7-day telemetry purge, like batteryLevel.
  uptimeSeconds: integer('uptimeSeconds'),
  // #6950: a verified XEdDSA signature proves firmware 2.8+. lastSignedAt is Unix seconds.
  hasXeddsaSigned: integer('hasXeddsaSigned', { mode: 'boolean' }),
  lastSignedAt: integer('lastSignedAt'),
  lastHeard: integer('lastHeard'),
  // #5390: earliest reception this source recorded for the node, Unix SECONDS
  // (same unit as lastHeard). Set once from the first plausible lastHeard; never overwritten.
  firstHeard: integer('firstHeard'),
  snr: real('snr'),
  rssi: integer('rssi'),
  lastTracerouteRequest: integer('lastTracerouteRequest'),
  firmwareVersion: text('firmwareVersion'),
  channel: integer('channel'),
  isFavorite: integer('isFavorite', { mode: 'boolean' }).default(false),
  favoriteLocked: integer('favoriteLocked', { mode: 'boolean' }).default(false),
  isIgnored: integer('isIgnored', { mode: 'boolean' }).default(false),
  mobile: integer('mobile').default(0),
  rebootCount: integer('rebootCount'),
  publicKey: text('publicKey'),
  lastMeshReceivedKey: text('lastMeshReceivedKey'),
  hasPKC: integer('hasPKC', { mode: 'boolean' }),
  lastPKIPacket: integer('lastPKIPacket'),
  keyIsLowEntropy: integer('keyIsLowEntropy', { mode: 'boolean' }),
  duplicateKeyDetected: integer('duplicateKeyDetected', { mode: 'boolean' }),
  keyMismatchDetected: integer('keyMismatchDetected', { mode: 'boolean' }),
  keySecurityIssueDetails: text('keySecurityIssueDetails'),
  // Spam detection
  isExcessivePackets: integer('isExcessivePackets', { mode: 'boolean' }).default(false),
  packetRatePerHour: integer('packetRatePerHour'),
  packetRateLastChecked: integer('packetRateLastChecked'),
  // Time offset detection
  isTimeOffsetIssue: integer('isTimeOffsetIssue', { mode: 'boolean' }).default(false),
  timeOffsetSeconds: integer('timeOffsetSeconds'),
  welcomedAt: integer('welcomedAt'),
  // Status Message (#4818): the node's self-broadcast status from
  // PortNum.NODE_STATUS_APP (36), max 80 chars. One current value, cleared
  // (null) when the node broadcasts an empty status. Meshtastic-only.
  nodeStatus: text('nodeStatus'),
  nodeStatusUpdatedAt: integer('nodeStatusUpdatedAt'),
  // Position precision tracking
  positionChannel: integer('positionChannel'),
  positionPrecisionBits: integer('positionPrecisionBits'),
  positionGpsAccuracy: real('positionGpsAccuracy'),
  positionHdop: real('positionHdop'),
  positionTimestamp: integer('positionTimestamp'),
  // Meshtastic Position.location_source (LocSource enum): 0=UNSET, 1=MANUAL,
  // 2=INTERNAL GPS, 3=EXTERNAL GPS. Nullable; 0/null hidden in the UI (#4176).
  positionLocationSource: integer('positionLocationSource'),
  // Position override
  positionOverrideEnabled: integer('positionOverrideEnabled', { mode: 'boolean' }).default(false),
  latitudeOverride: real('latitudeOverride'),
  longitudeOverride: real('longitudeOverride'),
  altitudeOverride: real('altitudeOverride'),
  positionOverrideIsPrivate: integer('positionOverrideIsPrivate', { mode: 'boolean' }).default(false),
  // Per-node Timezone Override (IANA name, #6523). Only the timezone route writes it;
  // the automatic zone is derived from position on read and never stored.
  timezoneOverride: text('timezoneOverride'),
  // Map visibility — when true, suppress this node's marker on maps only (issue #3549)
  hideFromMap: integer('hideFromMap', { mode: 'boolean' }).default(false),
  // #5923: an admin pinned `channel`; packet-driven upserts leave it alone.
  channelLocked: integer('channelLocked', { mode: 'boolean' }).default(false),
  // User capability flags from the node's User protobuf (issue #3684)
  isUnmessagable: integer('isUnmessagable', { mode: 'boolean' }).default(false),
  isLicensed: integer('isLicensed', { mode: 'boolean' }).default(false),
  // Remote admin discovery
  hasRemoteAdmin: integer('hasRemoteAdmin', { mode: 'boolean' }).default(false),
  lastRemoteAdminCheck: integer('lastRemoteAdminCheck'),
  remoteAdminMetadata: text('remoteAdminMetadata'),
  // Free-text per-node notes — MeshMonitor-local annotation (#3921). Never
  // synced to the mesh; purely a server-side label like the mobile clients'
  // local "notes" field.
  notes: text('notes'),
  // Time sync
  lastTimeSync: integer('lastTimeSync'),
  // When this row was created by importing a contact URL rather than by
  // hearing the node (#5317). NULL for every normally-discovered node.
  importedAt: integer('importedAt'),
  // Likely-aircraft classification (#5364/#5365, migration 175). No DEFAULT,
  // no index. `upsertNode` never writes these — only the aircraft
  // classification repository methods do (like mobile/notes).
  likelyAircraft: integer('likelyAircraft', { mode: 'boolean' }),
  aircraftBasis: text('aircraftBasis'),
  groundElevation: real('groundElevation'),
  heightAboveGround: real('heightAboveGround'),
  aircraftClassifiedAt: integer('aircraftClassifiedAt'),
  // Aircraft age-out + "confirmed fixed" mark (#5364/#5365 Phase 2,
  // migration 177). Never written by `upsertNode`.
  aircraftAgedOutAt: integer('aircraftAgedOutAt'),
  aircraftFixedAt: integer('aircraftFixedAt'),
  aircraftFixedLatitude: real('aircraftFixedLatitude'),
  aircraftFixedLongitude: real('aircraftFixedLongitude'),
  // Manual aircraft mark (#5715, migration 200): 'not_aircraft' | 'aircraft'.
  // A 'not_aircraft' mark keeps its anchor in aircraftFixed*. Never written by
  // `upsertNode`.
  aircraftManualMark: text('aircraftManualMark'),
  aircraftManualMarkAt: integer('aircraftManualMarkAt'),
  aircraftManualMarkBy: integer('aircraftManualMarkBy'),
  // Timestamps
  createdAt: integer('createdAt').notNull(),
  updatedAt: integer('updatedAt').notNull(),
  // Source association — required as part of composite PK after migration 029
  sourceId: text('sourceId').notNull(),
}, (table) => ({
  pk: sqlitePrimaryKey({ columns: [table.nodeNum, table.sourceId] }),
  nodeIdSourceUniq: sqliteUniqueIndex('nodes_nodeId_sourceId_uniq').on(table.nodeId, table.sourceId),
}));

// PostgreSQL schema
export const nodesPostgres = pgTable('nodes', {
  nodeNum: pgBigint('nodeNum', { mode: 'number' }).notNull(),
  nodeId: pgText('nodeId').notNull(),
  longName: pgText('longName'),
  shortName: pgText('shortName'),
  hwModel: pgInteger('hwModel'),
  role: pgInteger('role'),
  hopsAway: pgInteger('hopsAway'),
  lastMessageHops: pgInteger('lastMessageHops'),
  viaMqtt: pgBoolean('viaMqtt'),
  // Most-recent transport mechanism — see SQLite schema for the value map.
  transportMechanism: pgInteger('transportMechanism'),
  /** #4240: per-transport last-seen stamps — see the SQLite definition. */
  transportLastRf: pgBigint('transportLastRf', { mode: 'number' }),
  transportLastMqtt: pgBigint('transportLastMqtt', { mode: 'number' }),
  transportLastUdp: pgBigint('transportLastUdp', { mode: 'number' }),
  /** #5156: MQTT consent — see the SQLite definition. */
  mqttOkToMqtt: pgBoolean('mqttOkToMqtt'),
  mqttOkToMqttAt: pgBigint('mqttOkToMqttAt', { mode: 'number' }),
  rfDirectLastHeard: pgBigint('rfDirectLastHeard', { mode: 'number' }),
  isStoreForwardServer: pgBoolean('isStoreForwardServer'),
  macaddr: pgText('macaddr'),
  // Using doublePrecision for coordinates (REAL only has ~7 significant digits, causes position jumps)
  latitude: pgDoublePrecision('latitude'),
  longitude: pgDoublePrecision('longitude'),
  altitude: pgDoublePrecision('altitude'),
  batteryLevel: pgInteger('batteryLevel'),
  voltage: pgReal('voltage'),
  channelUtilization: pgReal('channelUtilization'),
  airUtilTx: pgReal('airUtilTx'),
  uptimeSeconds: pgBigint('uptimeSeconds', { mode: 'number' }), // #6675
  hasXeddsaSigned: pgBoolean('hasXeddsaSigned'), // #6950
  lastSignedAt: pgBigint('lastSignedAt', { mode: 'number' }), // #6950
  lastHeard: pgBigint('lastHeard', { mode: 'number' }),
  // #5390: earliest reception this source recorded for the node, Unix SECONDS
  // (same unit as lastHeard). Set once from the first plausible lastHeard; never overwritten.
  firstHeard: pgBigint('firstHeard', { mode: 'number' }),
  snr: pgReal('snr'),
  rssi: pgInteger('rssi'),
  lastTracerouteRequest: pgBigint('lastTracerouteRequest', { mode: 'number' }),
  firmwareVersion: pgText('firmwareVersion'),
  channel: pgInteger('channel'),
  isFavorite: pgBoolean('isFavorite').default(false),
  favoriteLocked: pgBoolean('favoriteLocked').default(false),
  isIgnored: pgBoolean('isIgnored').default(false),
  mobile: pgInteger('mobile').default(0),
  rebootCount: pgInteger('rebootCount'),
  publicKey: pgText('publicKey'),
  lastMeshReceivedKey: pgText('lastMeshReceivedKey'),
  hasPKC: pgBoolean('hasPKC'),
  lastPKIPacket: pgBigint('lastPKIPacket', { mode: 'number' }),
  keyIsLowEntropy: pgBoolean('keyIsLowEntropy'),
  duplicateKeyDetected: pgBoolean('duplicateKeyDetected'),
  keyMismatchDetected: pgBoolean('keyMismatchDetected'),
  keySecurityIssueDetails: pgText('keySecurityIssueDetails'),
  // Spam detection
  isExcessivePackets: pgBoolean('isExcessivePackets').default(false),
  packetRatePerHour: pgInteger('packetRatePerHour'),
  packetRateLastChecked: pgBigint('packetRateLastChecked', { mode: 'number' }),
  // Time offset detection
  isTimeOffsetIssue: pgBoolean('isTimeOffsetIssue').default(false),
  timeOffsetSeconds: pgInteger('timeOffsetSeconds'),
  welcomedAt: pgBigint('welcomedAt', { mode: 'number' }),
  // Status Message (#4818): self-broadcast status from NODE_STATUS_APP (36),
  // max 80 chars; null when the node broadcasts an empty status.
  nodeStatus: pgText('nodeStatus'),
  nodeStatusUpdatedAt: pgBigint('nodeStatusUpdatedAt', { mode: 'number' }),
  // Position precision tracking
  positionChannel: pgInteger('positionChannel'),
  positionPrecisionBits: pgInteger('positionPrecisionBits'),
  positionGpsAccuracy: pgReal('positionGpsAccuracy'),
  positionHdop: pgReal('positionHdop'),
  positionTimestamp: pgBigint('positionTimestamp', { mode: 'number' }),
  // Meshtastic Position.location_source (LocSource enum): 0=UNSET, 1=MANUAL,
  // 2=INTERNAL GPS, 3=EXTERNAL GPS. Nullable; 0/null hidden in the UI (#4176).
  positionLocationSource: pgInteger('positionLocationSource'),
  // Position override
  positionOverrideEnabled: pgBoolean('positionOverrideEnabled').default(false),
  latitudeOverride: pgDoublePrecision('latitudeOverride'),
  longitudeOverride: pgDoublePrecision('longitudeOverride'),
  altitudeOverride: pgDoublePrecision('altitudeOverride'),
  positionOverrideIsPrivate: pgBoolean('positionOverrideIsPrivate').default(false),
  // Per-node Timezone Override (IANA name, #6523). Only the timezone route writes it;
  // the automatic zone is derived from position on read and never stored.
  timezoneOverride: pgText('timezoneOverride'),
  // Map visibility — when true, suppress this node's marker on maps only (issue #3549)
  hideFromMap: pgBoolean('hideFromMap').default(false),
  channelLocked: pgBoolean('channelLocked').default(false),
  // User capability flags from the node's User protobuf (issue #3684)
  isUnmessagable: pgBoolean('isUnmessagable').default(false),
  isLicensed: pgBoolean('isLicensed').default(false),
  // Remote admin discovery
  hasRemoteAdmin: pgBoolean('hasRemoteAdmin').default(false),
  lastRemoteAdminCheck: pgBigint('lastRemoteAdminCheck', { mode: 'number' }),
  remoteAdminMetadata: pgText('remoteAdminMetadata'),
  // Free-text per-node notes — MeshMonitor-local annotation (#3921). Never
  // synced to the mesh; purely a server-side label like the mobile clients'
  // local "notes" field.
  notes: pgText('notes'),
  // Time sync
  lastTimeSync: pgBigint('lastTimeSync', { mode: 'number' }),
  // See the SQLite table above (#5317).
  importedAt: pgBigint('importedAt', { mode: 'number' }),
  // Likely-aircraft classification (#5364/#5365, migration 175). See the
  // SQLite table above.
  likelyAircraft: pgBoolean('likelyAircraft'),
  aircraftBasis: pgText('aircraftBasis'),
  groundElevation: pgDoublePrecision('groundElevation'),
  heightAboveGround: pgDoublePrecision('heightAboveGround'),
  aircraftClassifiedAt: pgBigint('aircraftClassifiedAt', { mode: 'number' }),
  // Aircraft age-out + fixed mark (migration 177). See the SQLite table above.
  aircraftAgedOutAt: pgBigint('aircraftAgedOutAt', { mode: 'number' }),
  aircraftFixedAt: pgBigint('aircraftFixedAt', { mode: 'number' }),
  aircraftFixedLatitude: pgDoublePrecision('aircraftFixedLatitude'),
  aircraftFixedLongitude: pgDoublePrecision('aircraftFixedLongitude'),
  // Manual aircraft mark (#5715, migration 200). See the SQLite table above.
  aircraftManualMark: pgText('aircraftManualMark'),
  aircraftManualMarkAt: pgBigint('aircraftManualMarkAt', { mode: 'number' }),
  aircraftManualMarkBy: pgInteger('aircraftManualMarkBy'),
  // Timestamps
  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
  // Source association — required as part of composite PK after migration 029
  sourceId: pgText('sourceId').notNull(),
}, (table) => ({
  pk: pgPrimaryKey({ columns: [table.nodeNum, table.sourceId] }),
  nodeIdSourceUniq: pgUniqueIndex('nodes_nodeId_sourceId_uniq').on(table.nodeId, table.sourceId),
}));

// MySQL schema
export const nodesMysql = mysqlTable('nodes', {
  nodeNum: myBigint('nodeNum', { mode: 'number' }).notNull(),
  nodeId: myVarchar('nodeId', { length: 32 }).notNull(),
  longName: myVarchar('longName', { length: 255 }),
  shortName: myVarchar('shortName', { length: 32 }),
  hwModel: myInt('hwModel'),
  role: myInt('role'),
  hopsAway: myInt('hopsAway'),
  lastMessageHops: myInt('lastMessageHops'),
  viaMqtt: myBoolean('viaMqtt'),
  // Most-recent transport mechanism — see SQLite schema for the value map.
  transportMechanism: myInt('transportMechanism'),
  /** #4240: per-transport last-seen stamps — see the SQLite definition. */
  transportLastRf: myBigint('transportLastRf', { mode: 'number' }),
  transportLastMqtt: myBigint('transportLastMqtt', { mode: 'number' }),
  transportLastUdp: myBigint('transportLastUdp', { mode: 'number' }),
  /** #5156: MQTT consent — see the SQLite definition. */
  mqttOkToMqtt: myBoolean('mqttOkToMqtt'),
  mqttOkToMqttAt: myBigint('mqttOkToMqttAt', { mode: 'number' }),
  rfDirectLastHeard: myBigint('rfDirectLastHeard', { mode: 'number' }),
  isStoreForwardServer: myBoolean('isStoreForwardServer'),
  macaddr: myVarchar('macaddr', { length: 32 }),
  latitude: myDouble('latitude'),
  longitude: myDouble('longitude'),
  altitude: myDouble('altitude'),
  batteryLevel: myInt('batteryLevel'),
  voltage: myDouble('voltage'),
  channelUtilization: myDouble('channelUtilization'),
  airUtilTx: myDouble('airUtilTx'),
  uptimeSeconds: myBigint('uptimeSeconds', { mode: 'number' }), // #6675
  hasXeddsaSigned: myBoolean('hasXeddsaSigned'), // #6950
  lastSignedAt: myBigint('lastSignedAt', { mode: 'number' }), // #6950
  lastHeard: myBigint('lastHeard', { mode: 'number' }),
  // #5390: earliest reception this source recorded for the node, Unix SECONDS
  // (same unit as lastHeard). Set once from the first plausible lastHeard; never overwritten.
  firstHeard: myBigint('firstHeard', { mode: 'number' }),
  snr: myDouble('snr'),
  rssi: myInt('rssi'),
  lastTracerouteRequest: myBigint('lastTracerouteRequest', { mode: 'number' }),
  firmwareVersion: myVarchar('firmwareVersion', { length: 64 }),
  channel: myInt('channel'),
  isFavorite: myBoolean('isFavorite').default(false),
  favoriteLocked: myBoolean('favoriteLocked').default(false),
  isIgnored: myBoolean('isIgnored').default(false),
  mobile: myInt('mobile').default(0),
  rebootCount: myInt('rebootCount'),
  publicKey: myVarchar('publicKey', { length: 128 }),
  lastMeshReceivedKey: myVarchar('lastMeshReceivedKey', { length: 128 }),
  hasPKC: myBoolean('hasPKC'),
  lastPKIPacket: myBigint('lastPKIPacket', { mode: 'number' }),
  keyIsLowEntropy: myBoolean('keyIsLowEntropy'),
  duplicateKeyDetected: myBoolean('duplicateKeyDetected'),
  keyMismatchDetected: myBoolean('keyMismatchDetected'),
  keySecurityIssueDetails: myVarchar('keySecurityIssueDetails', { length: 512 }),
  // Spam detection
  isExcessivePackets: myBoolean('isExcessivePackets').default(false),
  packetRatePerHour: myInt('packetRatePerHour'),
  packetRateLastChecked: myBigint('packetRateLastChecked', { mode: 'number' }),
  // Time offset detection
  isTimeOffsetIssue: myBoolean('isTimeOffsetIssue').default(false),
  timeOffsetSeconds: myInt('timeOffsetSeconds'),
  welcomedAt: myBigint('welcomedAt', { mode: 'number' }),
  // Status Message (#4818): self-broadcast status from NODE_STATUS_APP (36),
  // max 80 chars; null when the node broadcasts an empty status.
  nodeStatus: myVarchar('nodeStatus', { length: 80 }),
  nodeStatusUpdatedAt: myBigint('nodeStatusUpdatedAt', { mode: 'number' }),
  // Position precision tracking
  positionChannel: myInt('positionChannel'),
  positionPrecisionBits: myInt('positionPrecisionBits'),
  positionGpsAccuracy: myDouble('positionGpsAccuracy'),
  positionHdop: myDouble('positionHdop'),
  positionTimestamp: myBigint('positionTimestamp', { mode: 'number' }),
  // Meshtastic Position.location_source (LocSource enum): 0=UNSET, 1=MANUAL,
  // 2=INTERNAL GPS, 3=EXTERNAL GPS. Nullable; 0/null hidden in the UI (#4176).
  positionLocationSource: myInt('positionLocationSource'),
  // Position override
  positionOverrideEnabled: myBoolean('positionOverrideEnabled').default(false),
  latitudeOverride: myDouble('latitudeOverride'),
  longitudeOverride: myDouble('longitudeOverride'),
  altitudeOverride: myDouble('altitudeOverride'),
  positionOverrideIsPrivate: myBoolean('positionOverrideIsPrivate').default(false),
  // Per-node Timezone Override (IANA name, #6523). Only the timezone route writes it;
  // the automatic zone is derived from position on read and never stored.
  timezoneOverride: myVarchar('timezoneOverride', { length: 64 }),
  // Map visibility — when true, suppress this node's marker on maps only (issue #3549)
  hideFromMap: myBoolean('hideFromMap').default(false),
  channelLocked: myBoolean('channelLocked').default(false),
  // User capability flags from the node's User protobuf (issue #3684)
  isUnmessagable: myBoolean('isUnmessagable').default(false),
  isLicensed: myBoolean('isLicensed').default(false),
  // Remote admin discovery
  hasRemoteAdmin: myBoolean('hasRemoteAdmin').default(false),
  lastRemoteAdminCheck: myBigint('lastRemoteAdminCheck', { mode: 'number' }),
  remoteAdminMetadata: myVarchar('remoteAdminMetadata', { length: 4096 }),
  // Free-text per-node notes — MeshMonitor-local annotation (#3921). Never
  // synced to the mesh; purely a server-side label like the mobile clients'
  // local "notes" field.
  notes: myVarchar('notes', { length: 2000 }),
  // Time sync
  lastTimeSync: myBigint('lastTimeSync', { mode: 'number' }),
  // See the SQLite table above (#5317).
  importedAt: myBigint('importedAt', { mode: 'number' }),
  // Likely-aircraft classification (#5364/#5365, migration 175). See the
  // SQLite table above.
  likelyAircraft: myBoolean('likelyAircraft'),
  aircraftBasis: myVarchar('aircraftBasis', { length: 8 }),
  groundElevation: myDouble('groundElevation'),
  heightAboveGround: myDouble('heightAboveGround'),
  aircraftClassifiedAt: myBigint('aircraftClassifiedAt', { mode: 'number' }),
  // Aircraft age-out + fixed mark (migration 177). See the SQLite table above.
  aircraftAgedOutAt: myBigint('aircraftAgedOutAt', { mode: 'number' }),
  aircraftFixedAt: myBigint('aircraftFixedAt', { mode: 'number' }),
  aircraftFixedLatitude: myDouble('aircraftFixedLatitude'),
  aircraftFixedLongitude: myDouble('aircraftFixedLongitude'),
  // Manual aircraft mark (#5715, migration 200). See the SQLite table above.
  aircraftManualMark: myVarchar('aircraftManualMark', { length: 16 }),
  aircraftManualMarkAt: myBigint('aircraftManualMarkAt', { mode: 'number' }),
  aircraftManualMarkBy: myInt('aircraftManualMarkBy'),
  // Timestamps
  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
  // Source association — required as part of composite PK after migration 029
  sourceId: myVarchar('sourceId', { length: 36 }).notNull(),
}, (table) => ({
  pk: myPrimaryKey({ columns: [table.nodeNum, table.sourceId] }),
  nodeIdSourceUniq: myUniqueIndex('nodes_nodeId_sourceId_uniq').on(table.nodeId, table.sourceId),
}));

// Type inference
export type NodeSqlite = typeof nodesSqlite.$inferSelect;
export type NewNodeSqlite = typeof nodesSqlite.$inferInsert;
export type NodePostgres = typeof nodesPostgres.$inferSelect;
export type NewNodePostgres = typeof nodesPostgres.$inferInsert;
export type NodeMysql = typeof nodesMysql.$inferSelect;
export type NewNodeMysql = typeof nodesMysql.$inferInsert;
