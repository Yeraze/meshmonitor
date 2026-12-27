/**
 * Drizzle schema definition for miscellaneous tables
 * Includes: backup_history, system_backup_history, custom_themes, user_map_preferences, upgrade_history
 * Supports SQLite, PostgreSQL, and MySQL
 */
import { sqliteTable, text, integer, real, primaryKey as sqlitePrimaryKey } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, integer as pgInteger, real as pgReal, boolean as pgBoolean, bigint as pgBigint, serial as pgSerial, primaryKey as pgPrimaryKey } from 'drizzle-orm/pg-core';
import { mysqlTable, mediumtext as myMediumText, varchar as myVarchar, text as myText, int as myInt, double as myDouble, boolean as myBoolean, bigint as myBigint, serial as mySerial, primaryKey as myPrimaryKey } from 'drizzle-orm/mysql-core';
import { usersSqlite, usersPostgres, usersMysql } from './auth.js';

// ============ BACKUP HISTORY ============

export const backupHistorySqlite = sqliteTable('backup_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  nodeId: text('nodeId'),
  nodeNum: integer('nodeNum'),
  filename: text('filename').notNull(),
  filePath: text('filePath').notNull(),
  fileSize: integer('fileSize'),
  backupType: text('backupType').notNull(), // 'auto' or 'manual'
  timestamp: integer('timestamp').notNull(),
  createdAt: integer('createdAt').notNull(),
  sourceId: text('sourceId'), // NULL = legacy / unowned (admin-only)
  protocol: text('protocol').notNull().default('meshtastic'),
});

export const backupHistoryPostgres = pgTable('backup_history', {
  id: pgSerial('id').primaryKey(),
  nodeId: pgText('nodeId'),
  nodeNum: pgBigint('nodeNum', { mode: 'number' }),
  filename: pgText('filename').notNull(),
  filePath: pgText('filePath').notNull(),
  fileSize: pgInteger('fileSize'),
  backupType: pgText('backupType').notNull(),
  timestamp: pgBigint('timestamp', { mode: 'number' }).notNull(),
  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
  sourceId: pgText('sourceId'),
  protocol: pgText('protocol').notNull().default('meshtastic'),
});

// ============ SYSTEM BACKUP HISTORY ============

export const systemBackupHistorySqlite = sqliteTable('system_backup_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  backupPath: text('backupPath').notNull(),
  backupType: text('backupType').notNull(), // 'auto' or 'manual'
  schemaVersion: integer('schemaVersion'),
  appVersion: text('appVersion'),
  totalSize: integer('totalSize'),
  tableCount: integer('tableCount'),
  rowCount: integer('rowCount'),
  timestamp: integer('timestamp').notNull(),
  createdAt: integer('createdAt').notNull(),
});

export const systemBackupHistoryPostgres = pgTable('system_backup_history', {
  id: pgSerial('id').primaryKey(),
  backupPath: pgText('backupPath').notNull(),
  backupType: pgText('backupType').notNull(),
  schemaVersion: pgInteger('schemaVersion'),
  appVersion: pgText('appVersion'),
  // Bytes. BIGINT since migration 197: a backup can pass 2 GiB.
  totalSize: pgBigint('totalSize', { mode: 'number' }),
  tableCount: pgInteger('tableCount'),
  rowCount: pgInteger('rowCount'),
  timestamp: pgBigint('timestamp', { mode: 'number' }).notNull(),
  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
});

// ============ CUSTOM THEMES ============

export const customThemesSqlite = sqliteTable('custom_themes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  definition: text('definition').notNull(), // JSON string
  is_builtin: integer('is_builtin', { mode: 'boolean' }).default(false),
  created_by: integer('created_by').references(() => usersSqlite.id, { onDelete: 'set null' }),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

export const customThemesPostgres = pgTable('custom_themes', {
  id: pgSerial('id').primaryKey(),
  name: pgText('name').notNull(),
  slug: pgText('slug').notNull().unique(),
  definition: pgText('definition').notNull(), // JSON string
  is_builtin: pgBoolean('is_builtin').default(false),
  created_by: pgInteger('created_by').references(() => usersPostgres.id, { onDelete: 'set null' }),
  created_at: pgBigint('created_at', { mode: 'number' }).notNull(),
  updated_at: pgBigint('updated_at', { mode: 'number' }).notNull(),
});

// ============ USER MAP PREFERENCES ============

export const userMapPreferencesSqlite = sqliteTable('user_map_preferences', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().references(() => usersSqlite.id, { onDelete: 'cascade' }),
  centerLat: real('centerLat'),
  centerLng: real('centerLng'),
  zoom: real('zoom'),
  selectedLayer: text('selectedLayer'),
  mapTileset: text('map_tileset'),
  mapTilesetLight: text('map_tileset_light'),
  mapTilesetDark: text('map_tileset_dark'),
  showPaths: integer('show_paths', { mode: 'boolean' }).default(false),
  showNeighborInfo: integer('show_neighbor_info', { mode: 'boolean' }).default(false),
  showRoute: integer('show_route', { mode: 'boolean' }).default(true),
  showMotion: integer('show_motion', { mode: 'boolean' }).default(true),
  showMqttNodes: integer('show_mqtt_nodes', { mode: 'boolean' }).default(true),
  // Per-transport map visibility (#3112). RF default true; UDP default
  // false so a busy multicast-UDP feed doesn't saturate the map.
  showUdpNodes: integer('show_udp_nodes', { mode: 'boolean' }).default(false),
  showRfNodes: integer('show_rf_nodes', { mode: 'boolean' }).default(true),
  showMeshcoreNodes: integer('show_meshcore_nodes', { mode: 'boolean' }).default(true),
  // Waypoint marker visibility (#3253). Default true so existing users keep
  // seeing waypoints they've placed; opt-out via the Map Features panel.
  showWaypoints: integer('show_waypoints', { mode: 'boolean' }).default(true),
  showAnimations: integer('show_animations', { mode: 'boolean' }).default(false),
  showAccuracyRegions: integer('show_accuracy_regions', { mode: 'boolean' }).default(false),
  showEstimatedPositions: integer('show_estimated_positions', { mode: 'boolean' }).default(false),
  // ATAK contact marker visibility (#3691, persisted in #4378). Default false —
  // opt-in, unlike showWaypoints.
  showAtakContacts: integer('show_atak_contacts', { mode: 'boolean' }).default(false),
  // Per-source unread-DM badge on the Sources list (#5124). Default true —
  // the badge is the feature; the toggle exists because a reporter with 5+
  // sources expects it lit constantly and wants it gone.
  unreadIndicatorEnabled: integer('unread_indicator_enabled', { mode: 'boolean' }).default(true),
  unreadIncludeReplies: integer('unread_include_replies', { mode: 'boolean' }).default(false),
  // Within-accuracy-cell marker offset for low-precision nodes (#5177).
  // Default true = today's decluttering behaviour; false pins every node at
  // exactly the position it reported.
  spreadNodes: integer('spread_nodes', { mode: 'boolean' }).default(true),
  // Per-source coloured ring around node markers on Unified maps (#6125).
  // Default false = opt-in; the ring reuses getSourceColor so it matches the
  // colour that source already uses elsewhere.
  colorNodesBySource: integer('color_nodes_by_source', { mode: 'boolean' }).default(false),
  // Likely-aircraft map display choice (#5364/#5365, migration 176):
  // 'show' | 'mark' | 'hide'. NULL reads as 'mark'.
  aircraftDisplayMode: text('aircraft_display_mode'),
  // Likely-aircraft flight trails (#5364/#5365 Phase 3, migration 178).
  showAircraftTrails: integer('show_aircraft_trails', { mode: 'boolean' }).default(false),
  aircraftTrailHours: integer('aircraft_trail_hours').default(6),
  positionHistoryHours: integer('position_history_hours'),
  // Map age slider: hide nodes/traceroutes older than this on the map (hours).
  // NULL = follow the global maxNodeAgeHours setting. See #3322.
  mapMaxAgeHours: integer('map_max_age_hours'),
  // Position history "points only" toggle (#3492): omit the connecting line.
  positionHistoryPointsOnly: integer('position_history_points_only', { mode: 'boolean' }).default(false),
  // Per-source "Show MQTT/Bridge Messages" (#5824, migration 205): JSON
  // object { [sourceId]: boolean }. NULL = never set on any source.
  showMqttMessagesBySource: text('show_mqtt_messages_by_source'),
  createdAt: integer('createdAt'),
  updatedAt: integer('updatedAt'),
});

export const userMapPreferencesPostgres = pgTable('user_map_preferences', {
  id: pgSerial('id').primaryKey(),
  userId: pgInteger('userId').notNull().references(() => usersPostgres.id, { onDelete: 'cascade' }),
  centerLat: pgReal('centerLat'),
  centerLng: pgReal('centerLng'),
  zoom: pgReal('zoom'),
  selectedLayer: pgText('selectedLayer'),
  mapTileset: pgText('map_tileset'),
  mapTilesetLight: pgText('map_tileset_light'),
  mapTilesetDark: pgText('map_tileset_dark'),
  showPaths: pgBoolean('show_paths').default(false),
  showNeighborInfo: pgBoolean('show_neighbor_info').default(false),
  showRoute: pgBoolean('show_route').default(true),
  showMotion: pgBoolean('show_motion').default(true),
  showMqttNodes: pgBoolean('show_mqtt_nodes').default(true),
  showUdpNodes: pgBoolean('show_udp_nodes').default(false),
  showRfNodes: pgBoolean('show_rf_nodes').default(true),
  showMeshcoreNodes: pgBoolean('show_meshcore_nodes').default(true),
  showWaypoints: pgBoolean('show_waypoints').default(true),
  showAnimations: pgBoolean('show_animations').default(false),
  showAccuracyRegions: pgBoolean('show_accuracy_regions').default(false),
  showEstimatedPositions: pgBoolean('show_estimated_positions').default(false),
  showAtakContacts: pgBoolean('show_atak_contacts').default(false),
  unreadIndicatorEnabled: pgBoolean('unread_indicator_enabled').default(true),
  unreadIncludeReplies: pgBoolean('unread_include_replies').default(false),
  spreadNodes: pgBoolean('spread_nodes').default(true),
  colorNodesBySource: pgBoolean('color_nodes_by_source').default(false),
  aircraftDisplayMode: pgText('aircraft_display_mode'),
  showAircraftTrails: pgBoolean('show_aircraft_trails').default(false),
  aircraftTrailHours: pgInteger('aircraft_trail_hours').default(6),
  positionHistoryHours: pgInteger('position_history_hours'),
  mapMaxAgeHours: pgInteger('map_max_age_hours'),
  positionHistoryPointsOnly: pgBoolean('position_history_points_only').default(false),
  showMqttMessagesBySource: pgText('show_mqtt_messages_by_source'),
  createdAt: pgBigint('createdAt', { mode: 'number' }),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }),
});

// NOTE: the `upgrade_history` table (SQLite/Postgres/MySQL) was removed in v4.13
// (Auto-Upgrade Retirement). Migration 117 drops it. Do not re-add.

// ============ SOLAR ESTIMATES ============
// solar_estimates (forecast.solar cache) removed in #6523; migration 246 drops
// it. Per-node sunlight lives in solar_irradiance. Do not re-add.

// ============ AUTO TRACEROUTE NODES ============

export const autoTracerouteNodesSqlite = sqliteTable('auto_traceroute_nodes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  nodeNum: integer('nodeNum').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  createdAt: integer('createdAt').notNull(),
  sourceId: text('sourceId'),
  // #6954: slot 0-7 to trace this node on; null = automatic.
  channel: integer('channel'),
});

export const autoTracerouteNodesPostgres = pgTable('auto_traceroute_nodes', {
  id: pgSerial('id').primaryKey(),
  nodeNum: pgBigint('nodeNum', { mode: 'number' }).notNull(),
  enabled: pgBoolean('enabled').default(true),
  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
  sourceId: pgText('sourceId'),
  channel: pgInteger('channel'),
});

// ============ MESHCORE PATHFINDING TARGETS (#4024) ============
// OR-union "specific contact" allowlist for MeshCore Auto-Pathfinding target
// filtering. Always source-scoped — no legacy unscoped rows, unlike
// auto_traceroute_nodes.

export const meshcorePathfindingTargetsSqlite = sqliteTable('meshcore_pathfinding_targets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sourceId: text('sourceId').notNull(),
  publicKey: text('publicKey').notNull(),
  createdAt: integer('createdAt').notNull(),
});

export const meshcorePathfindingTargetsPostgres = pgTable('meshcore_pathfinding_targets', {
  id: pgSerial('id').primaryKey(),
  sourceId: pgText('sourceId').notNull(),
  publicKey: pgText('publicKey').notNull(),
  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
});

// ============ AUTO TIME SYNC NODES ============

export const autoTimeSyncNodesSqlite = sqliteTable('auto_time_sync_nodes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  nodeNum: integer('nodeNum').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  createdAt: integer('createdAt').notNull(),
  sourceId: text('sourceId'),
});

export const autoTimeSyncNodesPostgres = pgTable('auto_time_sync_nodes', {
  id: pgSerial('id').primaryKey(),
  nodeNum: pgBigint('nodeNum', { mode: 'number' }).notNull(),
  enabled: pgBoolean('enabled').default(true),
  createdAt: pgBigint('createdAt', { mode: 'number' }).notNull(),
  sourceId: pgText('sourceId'),
});

// ============ AUTO TRACEROUTE LOG ============

export const autoTracerouteLogSqlite = sqliteTable('auto_traceroute_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  timestamp: integer('timestamp').notNull(),
  toNodeNum: integer('to_node_num').notNull(),
  toNodeName: text('to_node_name'),
  success: integer('success'),
  createdAt: integer('created_at'),
  sourceId: text('sourceId'),
  // #6740: why the target was picked ('queued: no route', 'scheduled', ...).
  reason: text('reason'),
  // #6954: slot the attempt went out on; null on older rows.
  channel: integer('channel'),
});

export const autoTracerouteLogPostgres = pgTable('auto_traceroute_log', {
  id: pgSerial('id').primaryKey(),
  timestamp: pgBigint('timestamp', { mode: 'number' }).notNull(),
  toNodeNum: pgBigint('to_node_num', { mode: 'number' }).notNull(),
  toNodeName: pgText('to_node_name'),
  success: pgInteger('success'),
  createdAt: pgBigint('created_at', { mode: 'number' }),
  sourceId: pgText('sourceId'),
  reason: pgText('reason'),
  channel: pgInteger('channel'),
});

// ============ AUTO KEY REPAIR STATE ============

export const autoKeyRepairStateSqlite = sqliteTable('auto_key_repair_state', {
  nodeNum: integer('nodeNum').primaryKey(),
  attemptCount: integer('attemptCount').default(0),
  lastAttemptTime: integer('lastAttemptTime'),
  exhausted: integer('exhausted').default(0),
  startedAt: integer('startedAt').notNull(),
});

export const autoKeyRepairStatePostgres = pgTable('auto_key_repair_state', {
  nodeNum: pgBigint('nodeNum', { mode: 'number' }).primaryKey(),
  attemptCount: pgInteger('attemptCount').default(0),
  lastAttemptTime: pgBigint('lastAttemptTime', { mode: 'number' }),
  exhausted: pgInteger('exhausted').default(0),
  startedAt: pgBigint('startedAt', { mode: 'number' }).notNull(),
});

// ============ AUTO KEY REPAIR LOG ============

export const autoKeyRepairLogSqlite = sqliteTable('auto_key_repair_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  timestamp: integer('timestamp').notNull(),
  nodeNum: integer('nodeNum').notNull(),
  nodeName: text('nodeName'),
  action: text('action').notNull(),
  success: integer('success'),
  createdAt: integer('created_at'),
  oldKeyFragment: text('oldKeyFragment'),
  newKeyFragment: text('newKeyFragment'),
  sourceId: text('sourceId'),
});

export const autoKeyRepairLogPostgres = pgTable('auto_key_repair_log', {
  id: pgSerial('id').primaryKey(),
  timestamp: pgBigint('timestamp', { mode: 'number' }).notNull(),
  nodeNum: pgBigint('nodeNum', { mode: 'number' }).notNull(),
  nodeName: pgText('nodeName'),
  action: pgText('action').notNull(),
  success: pgInteger('success'),
  createdAt: pgBigint('created_at', { mode: 'number' }),
  oldKeyFragment: pgText('oldKeyFragment'),
  newKeyFragment: pgText('newKeyFragment'),
  sourceId: pgText('sourceId'),
});

// ============ AUTO DISTANCE DELETE LOG ============

export const autoDistanceDeleteLogSqlite = sqliteTable('auto_distance_delete_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  timestamp: integer('timestamp').notNull(),
  nodesDeleted: integer('nodes_deleted').notNull(),
  thresholdKm: real('threshold_km').notNull(),
  details: text('details'),
  createdAt: integer('created_at'),
  sourceId: text('sourceId'),
});

export const autoDistanceDeleteLogPostgres = pgTable('auto_distance_delete_log', {
  id: pgSerial('id').primaryKey(),
  timestamp: pgBigint('timestamp', { mode: 'number' }).notNull(),
  nodesDeleted: pgInteger('nodes_deleted').notNull(),
  thresholdKm: pgReal('threshold_km').notNull(),
  details: pgText('details'),
  createdAt: pgBigint('created_at', { mode: 'number' }),
  sourceId: pgText('sourceId'),
});

// ============ GEOFENCE COOLDOWNS ============

export const geofenceCooldownsSqlite = sqliteTable('geofence_cooldowns', {
  triggerId: text('triggerId').notNull(),
  nodeNum: integer('nodeNum').notNull(),
  firedAt: integer('firedAt').notNull(),
}, (table) => [
  sqlitePrimaryKey({ columns: [table.triggerId, table.nodeNum] }),
]);

export const geofenceCooldownsPostgres = pgTable('geofence_cooldowns', {
  triggerId: pgText('triggerId').notNull(),
  nodeNum: pgBigint('nodeNum', { mode: 'number' }).notNull(),
  firedAt: pgBigint('firedAt', { mode: 'number' }).notNull(),
}, (table) => [
  pgPrimaryKey({ columns: [table.triggerId, table.nodeNum] }),
]);

// ============ MYSQL SCHEMAS ============

export const backupHistoryMysql = mysqlTable('backup_history', {
  id: mySerial('id').primaryKey(),
  nodeId: myVarchar('nodeId', { length: 32 }),
  nodeNum: myBigint('nodeNum', { mode: 'number' }),
  filename: myVarchar('filename', { length: 255 }).notNull(),
  filePath: myVarchar('filePath', { length: 512 }).notNull(),
  fileSize: myInt('fileSize'),
  backupType: myVarchar('backupType', { length: 32 }).notNull(),
  timestamp: myBigint('timestamp', { mode: 'number' }).notNull(),
  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
  sourceId: myVarchar('sourceId', { length: 36 }),
  protocol: myVarchar('protocol', { length: 16 }).notNull().default('meshtastic'),
});

export const systemBackupHistoryMysql = mysqlTable('system_backup_history', {
  id: mySerial('id').primaryKey(),
  backupPath: myVarchar('backupPath', { length: 512 }).notNull(),
  backupType: myVarchar('backupType', { length: 32 }).notNull(),
  schemaVersion: myInt('schemaVersion'),
  appVersion: myVarchar('appVersion', { length: 32 }),
  // Bytes. BIGINT since migration 197: a backup can pass 2 GiB.
  totalSize: myBigint('totalSize', { mode: 'number' }),
  tableCount: myInt('tableCount'),
  rowCount: myInt('rowCount'),
  timestamp: myBigint('timestamp', { mode: 'number' }).notNull(),
  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
});

export const customThemesMysql = mysqlTable('custom_themes', {
  id: mySerial('id').primaryKey(),
  name: myVarchar('name', { length: 128 }).notNull(),
  slug: myVarchar('slug', { length: 128 }).notNull().unique(),
  definition: myText('definition').notNull(), // JSON string
  is_builtin: myBoolean('is_builtin').default(false),
  created_by: myInt('created_by').references(() => usersMysql.id, { onDelete: 'set null' }),
  created_at: myBigint('created_at', { mode: 'number' }).notNull(),
  updated_at: myBigint('updated_at', { mode: 'number' }).notNull(),
});

export const userMapPreferencesMysql = mysqlTable('user_map_preferences', {
  id: mySerial('id').primaryKey(),
  userId: myInt('userId').notNull().references(() => usersMysql.id, { onDelete: 'cascade' }),
  centerLat: myDouble('centerLat'),
  centerLng: myDouble('centerLng'),
  zoom: myDouble('zoom'),
  selectedLayer: myVarchar('selectedLayer', { length: 64 }),
  mapTileset: myVarchar('map_tileset', { length: 255 }),
  mapTilesetLight: myVarchar('map_tileset_light', { length: 255 }),
  mapTilesetDark: myVarchar('map_tileset_dark', { length: 255 }),
  showPaths: myBoolean('show_paths').default(false),
  showNeighborInfo: myBoolean('show_neighbor_info').default(false),
  showRoute: myBoolean('show_route').default(true),
  showMotion: myBoolean('show_motion').default(true),
  showMqttNodes: myBoolean('show_mqtt_nodes').default(true),
  showUdpNodes: myBoolean('show_udp_nodes').default(false),
  showRfNodes: myBoolean('show_rf_nodes').default(true),
  showMeshcoreNodes: myBoolean('show_meshcore_nodes').default(true),
  showWaypoints: myBoolean('show_waypoints').default(true),
  showAnimations: myBoolean('show_animations').default(false),
  showAccuracyRegions: myBoolean('show_accuracy_regions').default(false),
  showEstimatedPositions: myBoolean('show_estimated_positions').default(false),
  showAtakContacts: myBoolean('show_atak_contacts').default(false),
  unreadIndicatorEnabled: myBoolean('unread_indicator_enabled').default(true),
  unreadIncludeReplies: myBoolean('unread_include_replies').default(false),
  spreadNodes: myBoolean('spread_nodes').default(true),
  colorNodesBySource: myBoolean('color_nodes_by_source').default(false),
  aircraftDisplayMode: myVarchar('aircraft_display_mode', { length: 8 }),
  showAircraftTrails: myBoolean('show_aircraft_trails').default(false),
  aircraftTrailHours: myInt('aircraft_trail_hours').default(6),
  positionHistoryHours: myInt('position_history_hours'),
  mapMaxAgeHours: myInt('map_max_age_hours'),
  positionHistoryPointsOnly: myBoolean('position_history_points_only').default(false),
  showMqttMessagesBySource: myText('show_mqtt_messages_by_source'),
  createdAt: myBigint('createdAt', { mode: 'number' }),
  updatedAt: myBigint('updatedAt', { mode: 'number' }),
});

// upgradeHistoryMysql removed in v4.13 (Auto-Upgrade Retirement); migration 117 drops it.

// solarEstimatesMysql removed in #6523; migration 246 drops it.

export const autoTracerouteNodesMysql = mysqlTable('auto_traceroute_nodes', {
  id: mySerial('id').primaryKey(),
  nodeNum: myBigint('nodeNum', { mode: 'number' }).notNull(),
  enabled: myBoolean('enabled').default(true),
  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
  sourceId: myVarchar('sourceId', { length: 64 }),
  channel: myInt('channel'),
});

export const meshcorePathfindingTargetsMysql = mysqlTable('meshcore_pathfinding_targets', {
  id: mySerial('id').primaryKey(),
  sourceId: myVarchar('sourceId', { length: 255 }).notNull(),
  publicKey: myVarchar('publicKey', { length: 64 }).notNull(),
  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
});

export const autoTimeSyncNodesMysql = mysqlTable('auto_time_sync_nodes', {
  id: mySerial('id').primaryKey(),
  nodeNum: myBigint('nodeNum', { mode: 'number' }).notNull(),
  enabled: myBoolean('enabled').default(true),
  createdAt: myBigint('createdAt', { mode: 'number' }).notNull(),
  sourceId: myVarchar('sourceId', { length: 64 }),
});

export const autoTracerouteLogMysql = mysqlTable('auto_traceroute_log', {
  id: mySerial('id').primaryKey(),
  timestamp: myBigint('timestamp', { mode: 'number' }).notNull(),
  toNodeNum: myBigint('to_node_num', { mode: 'number' }).notNull(),
  toNodeName: myText('to_node_name'),
  success: myInt('success'),
  createdAt: myBigint('created_at', { mode: 'number' }),
  sourceId: myVarchar('sourceId', { length: 64 }),
  reason: myVarchar('reason', { length: 64 }),
  channel: myInt('channel'),
});

export const autoKeyRepairStateMysql = mysqlTable('auto_key_repair_state', {
  nodeNum: myBigint('nodeNum', { mode: 'number' }).primaryKey(),
  attemptCount: myInt('attemptCount').default(0),
  lastAttemptTime: myBigint('lastAttemptTime', { mode: 'number' }),
  exhausted: myInt('exhausted').default(0),
  startedAt: myBigint('startedAt', { mode: 'number' }).notNull(),
});

export const autoKeyRepairLogMysql = mysqlTable('auto_key_repair_log', {
  id: mySerial('id').primaryKey(),
  timestamp: myBigint('timestamp', { mode: 'number' }).notNull(),
  nodeNum: myBigint('nodeNum', { mode: 'number' }).notNull(),
  nodeName: myText('nodeName'),
  action: myText('action').notNull(),
  success: myInt('success'),
  createdAt: myBigint('created_at', { mode: 'number' }),
  oldKeyFragment: myText('oldKeyFragment'),
  newKeyFragment: myText('newKeyFragment'),
  sourceId: myVarchar('sourceId', { length: 64 }),
});

export const autoDistanceDeleteLogMysql = mysqlTable('auto_distance_delete_log', {
  id: mySerial('id').primaryKey(),
  timestamp: myBigint('timestamp', { mode: 'number' }).notNull(),
  nodesDeleted: myInt('nodes_deleted').notNull(),
  thresholdKm: myDouble('threshold_km').notNull(),
  details: myText('details'),
  createdAt: myBigint('created_at', { mode: 'number' }),
  sourceId: myVarchar('sourceId', { length: 64 }),
});

export const geofenceCooldownsMysql = mysqlTable('geofence_cooldowns', {
  triggerId: myVarchar('triggerId', { length: 255 }).notNull(),
  nodeNum: myBigint('nodeNum', { mode: 'number' }).notNull(),
  firedAt: myBigint('firedAt', { mode: 'number' }).notNull(),
}, (table) => [
  myPrimaryKey({ columns: [table.triggerId, table.nodeNum] }),
]);

// ============ NEWS CACHE ============
// Stores cached news feed from meshmonitor.org

export const newsCacheSqlite = sqliteTable('news_cache', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  feedData: text('feedData').notNull(), // JSON string of full feed
  fetchedAt: integer('fetchedAt').notNull(),
  sourceUrl: text('sourceUrl').notNull(),
});

export const newsCachePostgres = pgTable('news_cache', {
  id: pgSerial('id').primaryKey(),
  feedData: pgText('feedData').notNull(),
  fetchedAt: pgBigint('fetchedAt', { mode: 'number' }).notNull(),
  sourceUrl: pgText('sourceUrl').notNull(),
});

export const newsCacheMysql = mysqlTable('news_cache', {
  id: mySerial('id').primaryKey(),
  // MEDIUMTEXT: the feed exceeds MySQL TEXT's 64 KiB cap (#6846, migration 267).
  feedData: myMediumText('feedData').notNull(),
  fetchedAt: myBigint('fetchedAt', { mode: 'number' }).notNull(),
  sourceUrl: myVarchar('sourceUrl', { length: 512 }).notNull(),
});

// ============ USER NEWS STATUS ============
// Tracks which news items users have seen/dismissed

export const userNewsStatusSqlite = sqliteTable('user_news_status', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('userId').notNull().references(() => usersSqlite.id, { onDelete: 'cascade' }),
  lastSeenNewsId: text('lastSeenNewsId'),
  dismissedNewsIds: text('dismissedNewsIds'), // JSON array of dismissed news IDs
  updatedAt: integer('updatedAt').notNull(),
});

export const userNewsStatusPostgres = pgTable('user_news_status', {
  id: pgSerial('id').primaryKey(),
  userId: pgInteger('userId').notNull().references(() => usersPostgres.id, { onDelete: 'cascade' }),
  lastSeenNewsId: pgText('lastSeenNewsId'),
  dismissedNewsIds: pgText('dismissedNewsIds'),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
});

export const userNewsStatusMysql = mysqlTable('user_news_status', {
  id: mySerial('id').primaryKey(),
  userId: myInt('userId').notNull().references(() => usersMysql.id, { onDelete: 'cascade' }),
  lastSeenNewsId: myVarchar('lastSeenNewsId', { length: 128 }),
  dismissedNewsIds: myText('dismissedNewsIds'),
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
});

// Type inference exports
export type BackupHistorySqlite = typeof backupHistorySqlite.$inferSelect;
export type NewBackupHistorySqlite = typeof backupHistorySqlite.$inferInsert;
export type BackupHistoryPostgres = typeof backupHistoryPostgres.$inferSelect;
export type NewBackupHistoryPostgres = typeof backupHistoryPostgres.$inferInsert;

export type SystemBackupHistorySqlite = typeof systemBackupHistorySqlite.$inferSelect;
export type NewSystemBackupHistorySqlite = typeof systemBackupHistorySqlite.$inferInsert;
export type SystemBackupHistoryPostgres = typeof systemBackupHistoryPostgres.$inferSelect;
export type NewSystemBackupHistoryPostgres = typeof systemBackupHistoryPostgres.$inferInsert;

export type CustomThemeSqlite = typeof customThemesSqlite.$inferSelect;
export type NewCustomThemeSqlite = typeof customThemesSqlite.$inferInsert;
export type CustomThemePostgres = typeof customThemesPostgres.$inferSelect;
export type NewCustomThemePostgres = typeof customThemesPostgres.$inferInsert;

export type UserMapPreferenceSqlite = typeof userMapPreferencesSqlite.$inferSelect;
export type NewUserMapPreferenceSqlite = typeof userMapPreferencesSqlite.$inferInsert;
export type UserMapPreferencePostgres = typeof userMapPreferencesPostgres.$inferSelect;
export type NewUserMapPreferencePostgres = typeof userMapPreferencesPostgres.$inferInsert;


export type AutoTracerouteNodeSqlite = typeof autoTracerouteNodesSqlite.$inferSelect;
export type NewAutoTracerouteNodeSqlite = typeof autoTracerouteNodesSqlite.$inferInsert;
export type AutoTracerouteNodePostgres = typeof autoTracerouteNodesPostgres.$inferSelect;
export type NewAutoTracerouteNodePostgres = typeof autoTracerouteNodesPostgres.$inferInsert;
export type AutoTracerouteNodeMysql = typeof autoTracerouteNodesMysql.$inferSelect;
export type NewAutoTracerouteNodeMysql = typeof autoTracerouteNodesMysql.$inferInsert;

export type AutoTimeSyncNodeSqlite = typeof autoTimeSyncNodesSqlite.$inferSelect;
export type NewAutoTimeSyncNodeSqlite = typeof autoTimeSyncNodesSqlite.$inferInsert;
export type AutoTimeSyncNodePostgres = typeof autoTimeSyncNodesPostgres.$inferSelect;
export type NewAutoTimeSyncNodePostgres = typeof autoTimeSyncNodesPostgres.$inferInsert;
export type AutoTimeSyncNodeMysql = typeof autoTimeSyncNodesMysql.$inferSelect;
export type NewAutoTimeSyncNodeMysql = typeof autoTimeSyncNodesMysql.$inferInsert;

export type BackupHistoryMysql = typeof backupHistoryMysql.$inferSelect;
export type NewBackupHistoryMysql = typeof backupHistoryMysql.$inferInsert;
export type SystemBackupHistoryMysql = typeof systemBackupHistoryMysql.$inferSelect;
export type NewSystemBackupHistoryMysql = typeof systemBackupHistoryMysql.$inferInsert;
export type CustomThemeMysql = typeof customThemesMysql.$inferSelect;
export type NewCustomThemeMysql = typeof customThemesMysql.$inferInsert;
export type UserMapPreferenceMysql = typeof userMapPreferencesMysql.$inferSelect;
export type NewUserMapPreferenceMysql = typeof userMapPreferencesMysql.$inferInsert;

export type NewsCacheSqlite = typeof newsCacheSqlite.$inferSelect;
export type NewNewsCacheSqlite = typeof newsCacheSqlite.$inferInsert;
export type NewsCachePostgres = typeof newsCachePostgres.$inferSelect;
export type NewNewsCachePostgres = typeof newsCachePostgres.$inferInsert;
export type NewsCacheMysql = typeof newsCacheMysql.$inferSelect;
export type NewNewsCacheMysql = typeof newsCacheMysql.$inferInsert;

export type UserNewsStatusSqlite = typeof userNewsStatusSqlite.$inferSelect;
export type NewUserNewsStatusSqlite = typeof userNewsStatusSqlite.$inferInsert;
export type UserNewsStatusPostgres = typeof userNewsStatusPostgres.$inferSelect;
export type NewUserNewsStatusPostgres = typeof userNewsStatusPostgres.$inferInsert;
export type UserNewsStatusMysql = typeof userNewsStatusMysql.$inferSelect;
export type NewUserNewsStatusMysql = typeof userNewsStatusMysql.$inferInsert;

export type MeshcorePathfindingTargetSqlite = typeof meshcorePathfindingTargetsSqlite.$inferSelect;
export type NewMeshcorePathfindingTargetSqlite = typeof meshcorePathfindingTargetsSqlite.$inferInsert;
export type MeshcorePathfindingTargetPostgres = typeof meshcorePathfindingTargetsPostgres.$inferSelect;
export type NewMeshcorePathfindingTargetPostgres = typeof meshcorePathfindingTargetsPostgres.$inferInsert;
export type MeshcorePathfindingTargetMysql = typeof meshcorePathfindingTargetsMysql.$inferSelect;
export type NewMeshcorePathfindingTargetMysql = typeof meshcorePathfindingTargetsMysql.$inferInsert;

// ============ USER PREFERENCES (#6365) ============
// Per-user key/value store; `value` is JSON text. Unique (userId, key).

export const userPreferencesSqlite = sqliteTable('user_preferences', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().references(() => usersSqlite.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const userPreferencesPostgres = pgTable('user_preferences', {
  id: pgSerial('id').primaryKey(),
  userId: pgInteger('userId').notNull().references(() => usersPostgres.id, { onDelete: 'cascade' }),
  key: pgText('key').notNull(),
  value: pgText('value').notNull(),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
});

export const userPreferencesMysql = mysqlTable('user_preferences', {
  id: mySerial('id').primaryKey(),
  userId: myInt('userId').notNull().references(() => usersMysql.id, { onDelete: 'cascade' }),
  key: myVarchar('key', { length: 191 }).notNull(),
  value: myMediumText('value').notNull(), // TEXT caps at 65,535 bytes; the API cap is 65,536
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
});
