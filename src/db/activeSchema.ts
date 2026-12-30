/**
 * Active Schema Map
 *
 * Resolves the correct dialect-specific Drizzle table objects once at construction time.
 * This eliminates the need for 3-way branching (if sqlite / else if mysql / else postgres)
 * in every repository method.
 *
 * Usage: const tables = buildActiveSchema(dbType);
 *        db.select().from(tables.nodes)...
 */
import { DatabaseType } from './types.js';

// Core tables
import {
  nodesSqlite, nodesPostgres, nodesMysql,
} from './schema/nodes.js';
import {
  messagesSqlite, messagesPostgres, messagesMysql,
} from './schema/messages.js';
import {
  channelsSqlite, channelsPostgres, channelsMysql,
} from './schema/channels.js';
import {
  telemetrySqlite, telemetryPostgres, telemetryMysql,
} from './schema/telemetry.js';
import {
  traceroutesSqlite, traceroutesPostgres, traceroutesMysql,
  routeSegmentsSqlite, routeSegmentsPostgres, routeSegmentsMysql,
} from './schema/traceroutes.js';
import {
  settingsSqlite, settingsPostgres, settingsMysql,
} from './schema/settings.js';
import {
  neighborInfoSqlite, neighborInfoPostgres, neighborInfoMysql,
} from './schema/neighbors.js';

// Auth tables
import {
  usersSqlite, usersPostgres, usersMysql,
  permissionsSqlite, permissionsPostgres, permissionsMysql,
  sessionsSqlite, sessionsPostgres, sessionsMysql,
  auditLogSqlite, auditLogPostgres, auditLogMysql,
  apiTokensSqlite, apiTokensPostgres, apiTokensMysql,
  userPasskeysSqlite, userPasskeysPostgres, userPasskeysMysql,
} from './schema/auth.js';

// Notification tables
import {
  pushSubscriptionsSqlite, pushSubscriptionsPostgres, pushSubscriptionsMysql,
  userNotificationPreferencesSqlite, userNotificationPreferencesPostgres, userNotificationPreferencesMysql,
  waypointNotificationsSqlite,
  waypointNotificationsPostgres,
  waypointNotificationsMysql,
  readMessagesSqlite, readMessagesPostgres, readMessagesMysql,
} from './schema/notifications.js';

// Per-user conversation read watermarks (issue #4607)
import {
  conversationReadStateSqlite, conversationReadStatePostgres, conversationReadStateMysql,
} from './schema/conversationReadState.js';

// Packet logging
import {
  packetLogSqlite, packetLogPostgres, packetLogMysql,
} from './schema/packets.js';
import {
  mqttPacketLogSqlite, mqttPacketLogPostgres, mqttPacketLogMysql,
} from './schema/mqttPacketLog.js';
import {
  mqttOkToMqttViolationsSqlite, mqttOkToMqttViolationsPostgres, mqttOkToMqttViolationsMysql,
} from './schema/mqttOkToMqttViolations.js';

// Miscellaneous tables
import {
  backupHistorySqlite, backupHistoryPostgres, backupHistoryMysql,
  systemBackupHistorySqlite, systemBackupHistoryPostgres, systemBackupHistoryMysql,
  customThemesSqlite, customThemesPostgres, customThemesMysql,
  userMapPreferencesSqlite, userMapPreferencesPostgres, userMapPreferencesMysql,
  userPreferencesSqlite, userPreferencesPostgres, userPreferencesMysql,
  autoTracerouteNodesSqlite, autoTracerouteNodesPostgres, autoTracerouteNodesMysql,
  meshcorePathfindingTargetsSqlite, meshcorePathfindingTargetsPostgres, meshcorePathfindingTargetsMysql,
  autoTimeSyncNodesSqlite, autoTimeSyncNodesPostgres, autoTimeSyncNodesMysql,
  autoTracerouteLogSqlite, autoTracerouteLogPostgres, autoTracerouteLogMysql,
  autoKeyRepairStateSqlite, autoKeyRepairStatePostgres, autoKeyRepairStateMysql,
  autoKeyRepairLogSqlite, autoKeyRepairLogPostgres, autoKeyRepairLogMysql,
  autoDistanceDeleteLogSqlite, autoDistanceDeleteLogPostgres, autoDistanceDeleteLogMysql,
  geofenceCooldownsSqlite, geofenceCooldownsPostgres, geofenceCooldownsMysql,
  newsCacheSqlite, newsCachePostgres, newsCacheMysql,
  userNewsStatusSqlite, userNewsStatusPostgres, userNewsStatusMysql,
} from './schema/misc.js';

// Channel Database tables
import {
  channelDatabaseSqlite, channelDatabasePostgres, channelDatabaseMysql,
  channelDatabasePermissionsSqlite, channelDatabasePermissionsPostgres, channelDatabasePermissionsMysql,
} from './schema/channelDatabase.js';

// Ignored Nodes table
import {
  ignoredNodesSqlite, ignoredNodesPostgres, ignoredNodesMysql,
} from './schema/ignoredNodes.js';

// MeshCore tables
import {
  meshcoreNodesSqlite, meshcoreNodesPostgres, meshcoreNodesMysql,
} from './schema/meshcoreNodes.js';
import {
  meshcoreMessagesSqlite, meshcoreMessagesPostgres, meshcoreMessagesMysql,
} from './schema/meshcoreMessages.js';
import {
  meshcoreNeighborsSqlite, meshcoreNeighborsPostgres, meshcoreNeighborsMysql,
} from './schema/meshcoreNeighbors.js';
import {
  meshcoreNeighborWatchSqlite, meshcoreNeighborWatchPostgres, meshcoreNeighborWatchMysql,
} from './schema/meshcoreNeighborWatch.js';
import {
  meshcorePacketLogSqlite, meshcorePacketLogPostgres, meshcorePacketLogMysql,
} from './schema/meshcorePacketLog.js';
import {
  meshcorePositionHistorySqlite, meshcorePositionHistoryPostgres, meshcorePositionHistoryMysql,
} from './schema/meshcorePositionHistory.js';
import {
  meshcoreHeardRepeatersSqlite, meshcoreHeardRepeatersPostgres, meshcoreHeardRepeatersMysql,
} from './schema/meshcoreHeardRepeaters.js';
import {
  messageEventsSqlite, messageEventsPostgres, messageEventsMysql,
} from './schema/messageEvents.js';
import {
  meshtasticHeardRepeatersSqlite, meshtasticHeardRepeatersPostgres, meshtasticHeardRepeatersMysql,
} from './schema/meshtasticHeardRepeaters.js';
import {
  pkiExchangeStateSqlite, pkiExchangeStatePostgres, pkiExchangeStateMysql,
} from './schema/pkiExchangeState.js';
import {
  mapMarkersSqlite, mapMarkersPostgres, mapMarkersMysql,
} from './schema/mapMarkers.js';
import {
  meshcoreHopSnrSqlite, meshcoreHopSnrPostgres, meshcoreHopSnrMysql,
} from './schema/meshcoreHopSnr.js';
import {
  meshcoreNeighborSnrSqlite, meshcoreNeighborSnrPostgres, meshcoreNeighborSnrMysql,
} from './schema/meshcoreNeighborSnr.js';
import {
  meshcoreTraceRunsSqlite, meshcoreTraceRunsPostgres, meshcoreTraceRunsMysql,
} from './schema/meshcoreTraceRuns.js';
import {
  meshcoreTelemetrySubscriptionsSqlite, meshcoreTelemetrySubscriptionsPostgres, meshcoreTelemetrySubscriptionsMysql,
} from './schema/meshcoreTelemetrySubscriptions.js';
import {
  meshcorePathfindingStateSqlite, meshcorePathfindingStatePostgres, meshcorePathfindingStateMysql,
} from './schema/meshcorePathfindingState.js';
import {
  meshcorePathLinksSqlite, meshcorePathLinksPostgres, meshcorePathLinksMysql,
} from './schema/meshcorePathLinks.js';
import {
  meshcorePathHashCollisionsSqlite, meshcorePathHashCollisionsPostgres, meshcorePathHashCollisionsMysql,
} from './schema/meshcorePathHashCollisions.js';
import {
  lookupOnlyNodeKeysSqlite, lookupOnlyNodeKeysPostgres, lookupOnlyNodeKeysMysql,
} from './schema/lookupOnlyNodeKeys.js';
import {
  meshcoreDmPathAttemptsSqlite, meshcoreDmPathAttemptsPostgres, meshcoreDmPathAttemptsMysql,
} from './schema/meshcoreDmPathAttempts.js';
import {
  nodeNameHistorySqlite, nodeNameHistoryPostgres, nodeNameHistoryMysql,
} from './schema/nodeNameHistory.js';
import {
  mqttBrokerPresetsSqlite, mqttBrokerPresetsPostgres, mqttBrokerPresetsMysql,
} from './schema/mqttBrokerPresets.js';
import {
  meshcoreObserverBrokerPresetsSqlite, meshcoreObserverBrokerPresetsPostgres, meshcoreObserverBrokerPresetsMysql,
} from './schema/meshcoreObserverBrokerPresets.js';
import {
  meshcoreCliHistorySqlite, meshcoreCliHistoryPostgres, meshcoreCliHistoryMysql,
} from './schema/meshcoreCliHistory.js';
import {
  meshcoreAdminSessionsSqlite, meshcoreAdminSessionsPostgres, meshcoreAdminSessionsMysql,
} from './schema/meshcoreAdminSessions.js';
import {
  coverageReceptionsSqlite, coverageReceptionsPostgres, coverageReceptionsMysql,
} from './schema/coverageReceptions.js';
import {
  coverageImportsSqlite, coverageImportsPostgres, coverageImportsMysql,
} from './schema/coverageImports.js';
import {
  coverageSurveysSqlite, coverageSurveysPostgres, coverageSurveysMysql,
} from './schema/coverageSurveys.js';
import {
  coverageWalkaboutSessionsSqlite, coverageWalkaboutSessionsPostgres, coverageWalkaboutSessionsMysql,
  coverageWalkaboutSamplesSqlite, coverageWalkaboutSamplesPostgres, coverageWalkaboutSamplesMysql,
  coverageWalkaboutReceptionsSqlite, coverageWalkaboutReceptionsPostgres, coverageWalkaboutReceptionsMysql,
} from './schema/coverageWalkabout.js';
import {
  crossSourceLinksSqlite, crossSourceLinksPostgres, crossSourceLinksMysql,
} from './schema/crossSourceLinks.js';
import {
  directRfContactsSqlite, directRfContactsPostgres, directRfContactsMysql,
} from './schema/directRfContacts.js';
import {
  solarIrradianceSqlite, solarIrradiancePostgres, solarIrradianceMysql,
} from './schema/solarIrradiance.js';
import {
  translationCacheSqlite, translationCachePostgres, translationCacheMysql,
  messageTranslationsSqlite, messageTranslationsPostgres, messageTranslationsMysql,
} from './schema/translations.js';
import {
  aircraftFlightMatchesSqlite, aircraftFlightMatchesPostgres, aircraftFlightMatchesMysql,
} from './schema/aircraftFlightMatches.js';

// Mesh Issues findings (global — no sourceId) (epic #4964 Phase 1 WP1)
import {
  meshIssuesSqlite, meshIssuesPostgres, meshIssuesMysql,
} from './schema/meshIssues.js';

// Embed Profiles table
import {
  embedProfilesSqlite, embedProfilesPostgres, embedProfilesMysql,
} from './schema/embedProfiles.js';
import {
  automationsSqlite, automationsPostgres, automationsMysql,
  automationRunsSqlite, automationRunsPostgres, automationRunsMysql,
} from './schema/automations.js';
import {
  automationVariablesSqlite, automationVariablesPostgres, automationVariablesMysql,
  automationVariableValuesSqlite, automationVariableValuesPostgres, automationVariableValuesMysql,
} from './schema/automationVariables.js';
import {
  automationHomeAnchorsSqlite, automationHomeAnchorsPostgres, automationHomeAnchorsMysql,
} from './schema/automationHomeAnchors.js';
import {
  automationFireStateSqlite, automationFireStatePostgres, automationFireStateMysql,
} from './schema/automationFireState.js';

// MeshCore saved-regions catalog (global — no sourceId) (#3770)
import {
  meshcoreSavedRegionsSqlite, meshcoreSavedRegionsPostgres, meshcoreSavedRegionsMysql,
} from './schema/savedRegions.js';

// Operator-hosted privacy documents (global — no sourceId) (#5156)
import {
  privacyDocumentsSqlite, privacyDocumentsPostgres, privacyDocumentsMysql,
} from './schema/privacyDocuments.js';
import {
  solarNodeOverridesSqlite, solarNodeOverridesPostgres, solarNodeOverridesMysql,
} from './schema/solarNodeOverrides.js';
import {
  batteryChemistryOverridesSqlite, batteryChemistryOverridesPostgres, batteryChemistryOverridesMysql,
} from './schema/batteryChemistryOverrides.js';
// Tracked assets (global — no sourceId) (#5354)
import {
  assetNodesSqlite, assetNodesPostgres, assetNodesMysql,
} from './schema/assetNodes.js';
// MeshCore Ignore / Block, per source (#5408)
import {
  meshcoreIgnoredNodesSqlite, meshcoreIgnoredNodesPostgres, meshcoreIgnoredNodesMysql,
  meshcoreMessageFiltersSqlite, meshcoreMessageFiltersPostgres, meshcoreMessageFiltersMysql,
} from './schema/meshcoreFilters.js';

// Waypoints table
import {
  waypointsSqlite, waypointsPostgres, waypointsMysql,
} from './schema/waypoints.js';

// Sources table
import {
  sourcesSqlite, sourcesPostgres, sourcesMysql,
} from './schema/sources.js';

// Estimated positions table (global — no sourceId)
import {
  estimatedPositionsSqlite, estimatedPositionsPostgres, estimatedPositionsMysql,
} from './schema/estimatedPositions.js';

// Per-estimate anchor rationale (global — no sourceId, issue #4609)
import {
  estimatedPositionAnchorsSqlite, estimatedPositionAnchorsPostgres, estimatedPositionAnchorsMysql,
} from './schema/estimatedPositionAnchors.js';

// Automated Remote Favorites Management (issue #2608)
import {
  autoFavoriteTargetsSqlite, autoFavoriteTargetsPostgres, autoFavoriteTargetsMysql,
  autoFavoriteAssignmentsSqlite, autoFavoriteAssignmentsPostgres, autoFavoriteAssignmentsMysql,
} from './schema/autoFavoriteTargets.js';
import {
  sourcePkiKeysSqlite, sourcePkiKeysPostgres, sourcePkiKeysMysql,
} from './schema/sourcePkiKeys.js';
import {
  mqttNativeIdentitiesSqlite, mqttNativeIdentitiesPostgres, mqttNativeIdentitiesMysql,
} from './schema/mqttNativeIdentities.js';
import {
  meshcoreObserverKeysSqlite, meshcoreObserverKeysPostgres, meshcoreObserverKeysMysql,
} from './schema/meshcoreObserverKeys.js';
import {
  meshcoreSourcePkiKeysSqlite, meshcoreSourcePkiKeysPostgres, meshcoreSourcePkiKeysMysql,
} from './schema/meshcoreSourcePkiKeys.js';
import {
  meshcoreObserverCredentialsSqlite, meshcoreObserverCredentialsPostgres, meshcoreObserverCredentialsMysql,
} from './schema/meshcoreObserverCredentials.js';
import {
  scriptSecretsSqlite, scriptSecretsPostgres, scriptSecretsMysql,
} from './schema/scriptSecrets.js';
import {
  deadDropMessagesSqlite, deadDropMessagesPostgres, deadDropMessagesMysql,
} from './schema/deadDrop.js';

// ATAK contacts table (ATAK/CoT Phase 2, issue #3691)
import {
  atakContactsSqlite, atakContactsPostgres, atakContactsMysql,
} from './schema/atakContacts.js';

// Received MeshBeacon offers (#4723)
import {
  meshBeaconOffersSqlite, meshBeaconOffersPostgres, meshBeaconOffersMysql,
} from './schema/meshBeaconOffers.js';

// Reticulum tables (epic #3960, Phase 1a + Phase 2)
import {
  reticulumDestinationsSqlite, reticulumDestinationsPostgres, reticulumDestinationsMysql,
  reticulumInterfacesSqlite, reticulumInterfacesPostgres, reticulumInterfacesMysql,
  reticulumMessagesSqlite, reticulumMessagesPostgres, reticulumMessagesMysql,
  reticulumPathsSqlite, reticulumPathsPostgres, reticulumPathsMysql,
  reticulumHiddenConversationsSqlite, reticulumHiddenConversationsPostgres, reticulumHiddenConversationsMysql,
  reticulumBlockedDestinationsSqlite, reticulumBlockedDestinationsPostgres, reticulumBlockedDestinationsMysql,
} from './schema/reticulum.js';

// Node identity-merge journal (#5032) — undo tape for the 2.8 renumber merge.
import {
  nodeIdentityMergesSqlite, nodeIdentityMergesPostgres, nodeIdentityMergesMysql,
} from './schema/nodeIdentityMerges.js';

/**
 * Runtime table map interface.
 *
 * All properties are typed as `any` because Drizzle's dialect-specific table types
 * (SQLiteTableWithColumns, PgTableWithColumns, MySqlTableWithColumns) are incompatible
 * at compile time but structurally identical at runtime for query building.
 */
export interface ActiveSchema {
  // Core tables
  nodes: any;
  messages: any;
  channels: any;
  telemetry: any;
  traceroutes: any;
  routeSegments: any;
  settings: any;
  neighborInfo: any;

  // Auth tables
  users: any;
  permissions: any;
  sessions: any;
  auditLog: any;
  apiTokens: any;
  // WebAuthn passkeys on local users (#5841)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5841 matches the existing ActiveSchema per-dialect table pattern
  userPasskeys: any;

  // Notification tables
  pushSubscriptions: any;
  userNotificationPreferences: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4750: matches every sibling in this map; typing the three Drizzle dialects here is Phase 6 burn-down work, not this feature's.
  waypointNotifications: any;
  readMessages: any;

  // Per-user conversation read watermarks (issue #4607)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4607 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  conversationReadState: any;

  // Packet logging
  packetLog: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4124 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  mqttPacketLog: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4114 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  mqttOkToMqttViolations: any;

  // Miscellaneous tables
  backupHistory: any;
  systemBackupHistory: any;
  customThemes: any;
  userMapPreferences: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6365 same untyped table slot as its siblings
  userPreferences: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6523 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  solarIrradiance: any;
  autoTracerouteNodes: any;
  // meshcorePathfindingTargets (#4024) is intentionally NOT declared here —
  // it is served by the `[key: string]: any` index signature below so this
  // file doesn't grow its no-explicit-any lint-baseline count. Accessed as
  // `this.tables.meshcorePathfindingTargets` from MeshcorePathfindingTargetsRepository.
  autoTimeSyncNodes: any;
  autoTracerouteLog: any;
  autoKeyRepairState: any;
  autoKeyRepairLog: any;
  autoDistanceDeleteLog: any;
  geofenceCooldowns: any;
  newsCache: any;
  userNewsStatus: any;

  // Channel Database tables
  channelDatabase: any;
  channelDatabasePermissions: any;

  // Ignored Nodes
  ignoredNodes: any;

  // MeshCore tables
  meshcoreNodes: any;
  meshcoreMessages: any;
  meshcoreNeighbors: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6274 same dialect-union escape hatch as every table above
  meshcoreNeighborWatch: any;
  meshcorePacketLog: any;
  meshcorePositionHistory: any;
  meshcoreHeardRepeaters: any;

  // Per-message delivery event timeline (#4816 Phase 3, protocol-agnostic)
  messageEvents: any;

  // Meshtastic Heard-By (#4816 Phase 4 WP1)
  meshtasticHeardRepeaters: any;

  // Reliable PKI per-node exchange state (#5691)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5691 matches the existing ActiveSchema per-dialect table pattern
  pkiExchangeState: any;
  // Local map markers (#5686)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5686 matches the existing ActiveSchema per-dialect table pattern
  mapMarkers: any;
  // MeshCore per-hop trace SNR (#5722)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5722 matches the existing ActiveSchema per-dialect table pattern
  meshcoreHopSnr: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6948 matches the existing ActiveSchema per-dialect table pattern
  meshcoreNeighborSnr: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6276 same per-backend union as every sibling table in this interface
  meshcoreTraceRuns: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6695 same untyped table map as every sibling entry
  meshcoreTelemetrySubscriptions: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6748 same untyped table map as every sibling entry
  meshcorePathfindingState: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6766 same untyped table map as every sibling entry
  meshcorePathLinks: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6803 same shape as every other table entry here
  meshcorePathHashCollisions: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6800 same shape as every other table entry here
  lookupOnlyNodeKeys: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6634 same per-backend union as every sibling table in this interface
  meshcoreDmPathAttempts: any;
  // Node rename history (#5862)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5862 matches the existing ActiveSchema per-dialect table pattern
  nodeNameHistory: any;
  // Saved MQTT broker presets (#5794)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5794 matches the existing ActiveSchema per-dialect table pattern
  mqttBrokerPresets: any;
  // Saved MeshCore Analyzer Observer brokers (migration 274)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches the existing ActiveSchema per-dialect table pattern; the repository queries it like mqttBrokerPresets
  meshcoreObserverBrokerPresets: any;
  // MeshCore CLI command history (#5892)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5892 matches the existing ActiveSchema per-dialect table pattern
  meshcoreCliHistory: any;

  // MeshCore remote-admin sessions (#5785)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5785 matches the existing ActiveSchema per-dialect table pattern
  meshcoreAdminSessions: any;

  // Coverage Report RF receptions (#5277 Phase 1 WP1)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5277 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  coverageReceptions: any;

  // Coverage Report imported-file batches, per-source (#5891 Phase 3)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5891 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  coverageImports: any;

  // Coverage Report saved surveys, global — no sourceId (#5277 Phase 4b WP1)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5277 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  coverageSurveys: any;

  // Walkabout Coverage, per-source (#5891 Phase 1)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5891 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  coverageWalkaboutSessions: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5891 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  coverageWalkaboutSamples: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5891 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  coverageWalkaboutReceptions: any;

  // Cross-source "heard here" link aggregates, two source ids per row (#5561)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5561 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  crossSourceLinks: any;

  // Direct RF Contacts daily rollup, per-source (#6210)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6210 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  directRfContacts: any;

  // Translation cache (global) + per-source message links (#5520)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5520 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  translationCache: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5520 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  messageTranslations: any;

  // ADS-B flight matches for likely aircraft, per source (#5374)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5374 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  aircraftFlightMatches: any;

  // Mesh Issues findings (global — no sourceId) (epic #4964 Phase 1 WP1)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4964 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  meshIssues: any;

  // Embed Profiles
  embedProfiles: any;

  // Automation Engine (global — no sourceId)
  automations: any;
  automationRuns: any;
  automationVariables: any;
  automationVariableValues: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches ActiveSchema per-dialect table pattern
  automationHomeAnchors: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3962 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  automationFireState: any;

  // MeshCore saved-regions catalog (global — no sourceId) (#3770)
  meshcoreSavedRegions: any;

  // Operator-hosted privacy documents (global — no sourceId) (#5156)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches ActiveSchema per-dialect table pattern
  privacyDocuments: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3195 dialect-union table slot, same shape as every sibling here
  solarNodeOverrides: any;
  batteryChemistryOverrides: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5354 dialect-union table slot, same shape as every sibling here
  assetNodes: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5408 dialect-union table slot, same shape as every sibling here
  meshcoreIgnoredNodes: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5408 dialect-union table slot, same shape as every sibling here
  meshcoreMessageFilters: any;

  // Waypoints
  waypoints: any;

  // Sources
  sources: any;

  // Estimated positions (global — no sourceId)
  estimatedPositions: any;

  // Per-estimate anchor rationale (global — no sourceId, issue #4609)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4609 every entry in this map is `any` by design (see the interface doc: the three dialect table types are incompatible at compile time, identical at runtime)
  estimatedPositionAnchors: any;

  // Automated Remote Favorites Management (issue #2608)
  autoFavoriteTargets: any;
  autoFavoriteAssignments: any;

  // Per-source PKI private keys for DM decryption (issue #3441)
  sourcePkiKeys: any;

  // Per-source MQTT-native send identities (issue #4305)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4305 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  mqttNativeIdentities: any;

  // Per-source MeshCore Analyzer Observer signing keys (epic #4457)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4457 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  meshcoreObserverKeys: any;

  // Per-source MeshCore Companion device identity private keys (issue #6195)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6195 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  meshcoreSourcePkiKeys: any;

  // Per-source MeshCore Analyzer Observer static MQTT credentials (issue #4595)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4595 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  meshcoreObserverCredentials: any;
  // Global script secrets (sealed values handed to user scripts as env vars)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  scriptSecrets: any;

  // Dead Drop / Mailbox — async per-source message store
  deadDropMessages: any;

  // ATAK contacts (ATAK/CoT Phase 2, issue #3691)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3691 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  atakContacts: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4723 same reason as every other field here (see the interface doc comment): the three per-backend table types are incompatible at compile time but structurally identical at runtime. Disabled rather than baselined so the file's `any` count does not ratchet up.
  meshBeaconOffers: any;

  // Reticulum tables (epic #3960, Phase 1a + Phase 2)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3960 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  reticulumDestinations: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3960 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  reticulumInterfaces: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3960 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  reticulumMessages: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3960 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  reticulumPaths: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6741 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  reticulumHiddenConversations: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6743 matches the existing ActiveSchema per-dialect table pattern; typing burn-down is #3962 Phase 6
  reticulumBlockedDestinations: any;
  /**
   * `unknown`, not `any`, unlike its neighbours: this entry is new and the
   * merge repository already narrows it at the point of use, so there is no
   * reason to add another `any` to the burn-down pile (#3962 Phase 6).
   */
  nodeIdentityMerges: unknown;

  // Allow dynamic access for flexibility
  [key: string]: any;
}

/**
 * Static map of database type to dialect-specific table objects.
 */
const SCHEMA_MAP: Record<DatabaseType, ActiveSchema> = {
  sqlite: {
    nodes: nodesSqlite,
    messages: messagesSqlite,
    channels: channelsSqlite,
    telemetry: telemetrySqlite,
    traceroutes: traceroutesSqlite,
    routeSegments: routeSegmentsSqlite,
    settings: settingsSqlite,
    neighborInfo: neighborInfoSqlite,
    users: usersSqlite,
    permissions: permissionsSqlite,
    sessions: sessionsSqlite,
    auditLog: auditLogSqlite,
    apiTokens: apiTokensSqlite,
    userPasskeys: userPasskeysSqlite,
    pushSubscriptions: pushSubscriptionsSqlite,
    userNotificationPreferences: userNotificationPreferencesSqlite,
    waypointNotifications: waypointNotificationsSqlite,
    readMessages: readMessagesSqlite,
    conversationReadState: conversationReadStateSqlite,
    packetLog: packetLogSqlite,
    mqttPacketLog: mqttPacketLogSqlite,
    mqttOkToMqttViolations: mqttOkToMqttViolationsSqlite,
    backupHistory: backupHistorySqlite,
    systemBackupHistory: systemBackupHistorySqlite,
    customThemes: customThemesSqlite,
    userMapPreferences: userMapPreferencesSqlite,
    userPreferences: userPreferencesSqlite,
    solarIrradiance: solarIrradianceSqlite,
    autoTracerouteNodes: autoTracerouteNodesSqlite,
    meshcorePathfindingTargets: meshcorePathfindingTargetsSqlite,
    autoTimeSyncNodes: autoTimeSyncNodesSqlite,
    autoTracerouteLog: autoTracerouteLogSqlite,
    autoKeyRepairState: autoKeyRepairStateSqlite,
    autoKeyRepairLog: autoKeyRepairLogSqlite,
    autoDistanceDeleteLog: autoDistanceDeleteLogSqlite,
    geofenceCooldowns: geofenceCooldownsSqlite,
    newsCache: newsCacheSqlite,
    userNewsStatus: userNewsStatusSqlite,
    channelDatabase: channelDatabaseSqlite,
    channelDatabasePermissions: channelDatabasePermissionsSqlite,
    ignoredNodes: ignoredNodesSqlite,
    meshcoreNodes: meshcoreNodesSqlite,
    meshcoreMessages: meshcoreMessagesSqlite,
    meshcoreNeighbors: meshcoreNeighborsSqlite,
    meshcoreNeighborWatch: meshcoreNeighborWatchSqlite,
    meshcorePacketLog: meshcorePacketLogSqlite,
    meshcorePositionHistory: meshcorePositionHistorySqlite,
    meshcoreHeardRepeaters: meshcoreHeardRepeatersSqlite,
    messageEvents: messageEventsSqlite,
    meshtasticHeardRepeaters: meshtasticHeardRepeatersSqlite,
    pkiExchangeState: pkiExchangeStateSqlite,
    mapMarkers: mapMarkersSqlite,
    meshcoreHopSnr: meshcoreHopSnrSqlite,
    meshcoreNeighborSnr: meshcoreNeighborSnrSqlite,
    meshcoreTraceRuns: meshcoreTraceRunsSqlite,
    meshcoreTelemetrySubscriptions: meshcoreTelemetrySubscriptionsSqlite,
    meshcorePathfindingState: meshcorePathfindingStateSqlite,
    meshcorePathLinks: meshcorePathLinksSqlite,
    meshcorePathHashCollisions: meshcorePathHashCollisionsSqlite,
    lookupOnlyNodeKeys: lookupOnlyNodeKeysSqlite,
    meshcoreDmPathAttempts: meshcoreDmPathAttemptsSqlite,
    nodeNameHistory: nodeNameHistorySqlite,
    mqttBrokerPresets: mqttBrokerPresetsSqlite,
    meshcoreObserverBrokerPresets: meshcoreObserverBrokerPresetsSqlite,
    meshcoreCliHistory: meshcoreCliHistorySqlite,
    meshcoreAdminSessions: meshcoreAdminSessionsSqlite,
    coverageReceptions: coverageReceptionsSqlite,
    coverageImports: coverageImportsSqlite,
    coverageSurveys: coverageSurveysSqlite,
    coverageWalkaboutSessions: coverageWalkaboutSessionsSqlite,
    coverageWalkaboutSamples: coverageWalkaboutSamplesSqlite,
    coverageWalkaboutReceptions: coverageWalkaboutReceptionsSqlite,
    crossSourceLinks: crossSourceLinksSqlite,
    directRfContacts: directRfContactsSqlite,
    translationCache: translationCacheSqlite,
    messageTranslations: messageTranslationsSqlite,
    aircraftFlightMatches: aircraftFlightMatchesSqlite,
    meshIssues: meshIssuesSqlite,
    embedProfiles: embedProfilesSqlite,
    automations: automationsSqlite,
    automationRuns: automationRunsSqlite,
    automationVariables: automationVariablesSqlite,
    automationVariableValues: automationVariableValuesSqlite,
    automationHomeAnchors: automationHomeAnchorsSqlite,
    automationFireState: automationFireStateSqlite,
    meshcoreSavedRegions: meshcoreSavedRegionsSqlite,
    privacyDocuments: privacyDocumentsSqlite,
    solarNodeOverrides: solarNodeOverridesSqlite,
    batteryChemistryOverrides: batteryChemistryOverridesSqlite,
    assetNodes: assetNodesSqlite,
    meshcoreIgnoredNodes: meshcoreIgnoredNodesSqlite,
    meshcoreMessageFilters: meshcoreMessageFiltersSqlite,
    waypoints: waypointsSqlite,
    sources: sourcesSqlite,
    estimatedPositions: estimatedPositionsSqlite,
    estimatedPositionAnchors: estimatedPositionAnchorsSqlite,
    autoFavoriteTargets: autoFavoriteTargetsSqlite,
    autoFavoriteAssignments: autoFavoriteAssignmentsSqlite,
    sourcePkiKeys: sourcePkiKeysSqlite,
    mqttNativeIdentities: mqttNativeIdentitiesSqlite,
    meshcoreObserverKeys: meshcoreObserverKeysSqlite,
    meshcoreSourcePkiKeys: meshcoreSourcePkiKeysSqlite,
    meshcoreObserverCredentials: meshcoreObserverCredentialsSqlite,
    scriptSecrets: scriptSecretsSqlite,
    deadDropMessages: deadDropMessagesSqlite,
    atakContacts: atakContactsSqlite,
    meshBeaconOffers: meshBeaconOffersSqlite,
    reticulumDestinations: reticulumDestinationsSqlite,
    reticulumInterfaces: reticulumInterfacesSqlite,
    reticulumMessages: reticulumMessagesSqlite,
    reticulumPaths: reticulumPathsSqlite,
    reticulumHiddenConversations: reticulumHiddenConversationsSqlite,
    reticulumBlockedDestinations: reticulumBlockedDestinationsSqlite,
    nodeIdentityMerges: nodeIdentityMergesSqlite,
  },
  postgres: {
    nodes: nodesPostgres,
    messages: messagesPostgres,
    channels: channelsPostgres,
    telemetry: telemetryPostgres,
    traceroutes: traceroutesPostgres,
    routeSegments: routeSegmentsPostgres,
    settings: settingsPostgres,
    neighborInfo: neighborInfoPostgres,
    users: usersPostgres,
    permissions: permissionsPostgres,
    sessions: sessionsPostgres,
    auditLog: auditLogPostgres,
    apiTokens: apiTokensPostgres,
    userPasskeys: userPasskeysPostgres,
    pushSubscriptions: pushSubscriptionsPostgres,
    userNotificationPreferences: userNotificationPreferencesPostgres,
    waypointNotifications: waypointNotificationsPostgres,
    readMessages: readMessagesPostgres,
    conversationReadState: conversationReadStatePostgres,
    packetLog: packetLogPostgres,
    mqttPacketLog: mqttPacketLogPostgres,
    mqttOkToMqttViolations: mqttOkToMqttViolationsPostgres,
    backupHistory: backupHistoryPostgres,
    systemBackupHistory: systemBackupHistoryPostgres,
    customThemes: customThemesPostgres,
    userMapPreferences: userMapPreferencesPostgres,
    userPreferences: userPreferencesPostgres,
    solarIrradiance: solarIrradiancePostgres,
    autoTracerouteNodes: autoTracerouteNodesPostgres,
    meshcorePathfindingTargets: meshcorePathfindingTargetsPostgres,
    autoTimeSyncNodes: autoTimeSyncNodesPostgres,
    autoTracerouteLog: autoTracerouteLogPostgres,
    autoKeyRepairState: autoKeyRepairStatePostgres,
    autoKeyRepairLog: autoKeyRepairLogPostgres,
    autoDistanceDeleteLog: autoDistanceDeleteLogPostgres,
    geofenceCooldowns: geofenceCooldownsPostgres,
    newsCache: newsCachePostgres,
    userNewsStatus: userNewsStatusPostgres,
    channelDatabase: channelDatabasePostgres,
    channelDatabasePermissions: channelDatabasePermissionsPostgres,
    ignoredNodes: ignoredNodesPostgres,
    meshcoreNodes: meshcoreNodesPostgres,
    meshcoreMessages: meshcoreMessagesPostgres,
    meshcoreNeighbors: meshcoreNeighborsPostgres,
    meshcoreNeighborWatch: meshcoreNeighborWatchPostgres,
    meshcorePacketLog: meshcorePacketLogPostgres,
    meshcorePositionHistory: meshcorePositionHistoryPostgres,
    meshcoreHeardRepeaters: meshcoreHeardRepeatersPostgres,
    messageEvents: messageEventsPostgres,
    meshtasticHeardRepeaters: meshtasticHeardRepeatersPostgres,
    pkiExchangeState: pkiExchangeStatePostgres,
    mapMarkers: mapMarkersPostgres,
    meshcoreHopSnr: meshcoreHopSnrPostgres,
    meshcoreNeighborSnr: meshcoreNeighborSnrPostgres,
    meshcoreTraceRuns: meshcoreTraceRunsPostgres,
    meshcoreTelemetrySubscriptions: meshcoreTelemetrySubscriptionsPostgres,
    meshcorePathfindingState: meshcorePathfindingStatePostgres,
    meshcorePathLinks: meshcorePathLinksPostgres,
    meshcorePathHashCollisions: meshcorePathHashCollisionsPostgres,
    lookupOnlyNodeKeys: lookupOnlyNodeKeysPostgres,
    meshcoreDmPathAttempts: meshcoreDmPathAttemptsPostgres,
    nodeNameHistory: nodeNameHistoryPostgres,
    mqttBrokerPresets: mqttBrokerPresetsPostgres,
    meshcoreObserverBrokerPresets: meshcoreObserverBrokerPresetsPostgres,
    meshcoreCliHistory: meshcoreCliHistoryPostgres,
    meshcoreAdminSessions: meshcoreAdminSessionsPostgres,
    coverageReceptions: coverageReceptionsPostgres,
    coverageImports: coverageImportsPostgres,
    coverageSurveys: coverageSurveysPostgres,
    coverageWalkaboutSessions: coverageWalkaboutSessionsPostgres,
    coverageWalkaboutSamples: coverageWalkaboutSamplesPostgres,
    coverageWalkaboutReceptions: coverageWalkaboutReceptionsPostgres,
    crossSourceLinks: crossSourceLinksPostgres,
    directRfContacts: directRfContactsPostgres,
    translationCache: translationCachePostgres,
    messageTranslations: messageTranslationsPostgres,
    aircraftFlightMatches: aircraftFlightMatchesPostgres,
    meshIssues: meshIssuesPostgres,
    embedProfiles: embedProfilesPostgres,
    automations: automationsPostgres,
    automationRuns: automationRunsPostgres,
    automationVariables: automationVariablesPostgres,
    automationVariableValues: automationVariableValuesPostgres,
    automationHomeAnchors: automationHomeAnchorsPostgres,
    automationFireState: automationFireStatePostgres,
    meshcoreSavedRegions: meshcoreSavedRegionsPostgres,
    privacyDocuments: privacyDocumentsPostgres,
    solarNodeOverrides: solarNodeOverridesPostgres,
    batteryChemistryOverrides: batteryChemistryOverridesPostgres,
    assetNodes: assetNodesPostgres,
    meshcoreIgnoredNodes: meshcoreIgnoredNodesPostgres,
    meshcoreMessageFilters: meshcoreMessageFiltersPostgres,
    waypoints: waypointsPostgres,
    sources: sourcesPostgres,
    estimatedPositions: estimatedPositionsPostgres,
    estimatedPositionAnchors: estimatedPositionAnchorsPostgres,
    autoFavoriteTargets: autoFavoriteTargetsPostgres,
    autoFavoriteAssignments: autoFavoriteAssignmentsPostgres,
    sourcePkiKeys: sourcePkiKeysPostgres,
    mqttNativeIdentities: mqttNativeIdentitiesPostgres,
    meshcoreObserverKeys: meshcoreObserverKeysPostgres,
    meshcoreSourcePkiKeys: meshcoreSourcePkiKeysPostgres,
    meshcoreObserverCredentials: meshcoreObserverCredentialsPostgres,
    scriptSecrets: scriptSecretsPostgres,
    deadDropMessages: deadDropMessagesPostgres,
    atakContacts: atakContactsPostgres,
    meshBeaconOffers: meshBeaconOffersPostgres,
    reticulumDestinations: reticulumDestinationsPostgres,
    reticulumInterfaces: reticulumInterfacesPostgres,
    reticulumMessages: reticulumMessagesPostgres,
    reticulumPaths: reticulumPathsPostgres,
    reticulumHiddenConversations: reticulumHiddenConversationsPostgres,
    reticulumBlockedDestinations: reticulumBlockedDestinationsPostgres,
    nodeIdentityMerges: nodeIdentityMergesPostgres,
  },
  mysql: {
    nodes: nodesMysql,
    messages: messagesMysql,
    channels: channelsMysql,
    telemetry: telemetryMysql,
    traceroutes: traceroutesMysql,
    routeSegments: routeSegmentsMysql,
    settings: settingsMysql,
    neighborInfo: neighborInfoMysql,
    users: usersMysql,
    permissions: permissionsMysql,
    sessions: sessionsMysql,
    auditLog: auditLogMysql,
    apiTokens: apiTokensMysql,
    userPasskeys: userPasskeysMysql,
    pushSubscriptions: pushSubscriptionsMysql,
    userNotificationPreferences: userNotificationPreferencesMysql,
    waypointNotifications: waypointNotificationsMysql,
    readMessages: readMessagesMysql,
    conversationReadState: conversationReadStateMysql,
    packetLog: packetLogMysql,
    mqttPacketLog: mqttPacketLogMysql,
    mqttOkToMqttViolations: mqttOkToMqttViolationsMysql,
    backupHistory: backupHistoryMysql,
    systemBackupHistory: systemBackupHistoryMysql,
    customThemes: customThemesMysql,
    userMapPreferences: userMapPreferencesMysql,
    userPreferences: userPreferencesMysql,
    solarIrradiance: solarIrradianceMysql,
    autoTracerouteNodes: autoTracerouteNodesMysql,
    meshcorePathfindingTargets: meshcorePathfindingTargetsMysql,
    autoTimeSyncNodes: autoTimeSyncNodesMysql,
    autoTracerouteLog: autoTracerouteLogMysql,
    autoKeyRepairState: autoKeyRepairStateMysql,
    autoKeyRepairLog: autoKeyRepairLogMysql,
    autoDistanceDeleteLog: autoDistanceDeleteLogMysql,
    geofenceCooldowns: geofenceCooldownsMysql,
    newsCache: newsCacheMysql,
    userNewsStatus: userNewsStatusMysql,
    channelDatabase: channelDatabaseMysql,
    channelDatabasePermissions: channelDatabasePermissionsMysql,
    ignoredNodes: ignoredNodesMysql,
    meshcoreNodes: meshcoreNodesMysql,
    meshcoreMessages: meshcoreMessagesMysql,
    meshcoreNeighbors: meshcoreNeighborsMysql,
    meshcoreNeighborWatch: meshcoreNeighborWatchMysql,
    meshcorePacketLog: meshcorePacketLogMysql,
    meshcorePositionHistory: meshcorePositionHistoryMysql,
    meshcoreHeardRepeaters: meshcoreHeardRepeatersMysql,
    messageEvents: messageEventsMysql,
    meshtasticHeardRepeaters: meshtasticHeardRepeatersMysql,
    pkiExchangeState: pkiExchangeStateMysql,
    mapMarkers: mapMarkersMysql,
    meshcoreHopSnr: meshcoreHopSnrMysql,
    meshcoreNeighborSnr: meshcoreNeighborSnrMysql,
    meshcoreTraceRuns: meshcoreTraceRunsMysql,
    meshcoreTelemetrySubscriptions: meshcoreTelemetrySubscriptionsMysql,
    meshcorePathfindingState: meshcorePathfindingStateMysql,
    meshcorePathLinks: meshcorePathLinksMysql,
    meshcorePathHashCollisions: meshcorePathHashCollisionsMysql,
    lookupOnlyNodeKeys: lookupOnlyNodeKeysMysql,
    meshcoreDmPathAttempts: meshcoreDmPathAttemptsMysql,
    nodeNameHistory: nodeNameHistoryMysql,
    mqttBrokerPresets: mqttBrokerPresetsMysql,
    meshcoreObserverBrokerPresets: meshcoreObserverBrokerPresetsMysql,
    meshcoreCliHistory: meshcoreCliHistoryMysql,
    meshcoreAdminSessions: meshcoreAdminSessionsMysql,
    coverageReceptions: coverageReceptionsMysql,
    coverageImports: coverageImportsMysql,
    coverageSurveys: coverageSurveysMysql,
    coverageWalkaboutSessions: coverageWalkaboutSessionsMysql,
    coverageWalkaboutSamples: coverageWalkaboutSamplesMysql,
    coverageWalkaboutReceptions: coverageWalkaboutReceptionsMysql,
    crossSourceLinks: crossSourceLinksMysql,
    directRfContacts: directRfContactsMysql,
    translationCache: translationCacheMysql,
    messageTranslations: messageTranslationsMysql,
    aircraftFlightMatches: aircraftFlightMatchesMysql,
    meshIssues: meshIssuesMysql,
    embedProfiles: embedProfilesMysql,
    automations: automationsMysql,
    automationRuns: automationRunsMysql,
    automationVariables: automationVariablesMysql,
    automationVariableValues: automationVariableValuesMysql,
    automationHomeAnchors: automationHomeAnchorsMysql,
    automationFireState: automationFireStateMysql,
    meshcoreSavedRegions: meshcoreSavedRegionsMysql,
    privacyDocuments: privacyDocumentsMysql,
    solarNodeOverrides: solarNodeOverridesMysql,
    batteryChemistryOverrides: batteryChemistryOverridesMysql,
    assetNodes: assetNodesMysql,
    meshcoreIgnoredNodes: meshcoreIgnoredNodesMysql,
    meshcoreMessageFilters: meshcoreMessageFiltersMysql,
    waypoints: waypointsMysql,
    sources: sourcesMysql,
    estimatedPositions: estimatedPositionsMysql,
    estimatedPositionAnchors: estimatedPositionAnchorsMysql,
    autoFavoriteTargets: autoFavoriteTargetsMysql,
    autoFavoriteAssignments: autoFavoriteAssignmentsMysql,
    sourcePkiKeys: sourcePkiKeysMysql,
    mqttNativeIdentities: mqttNativeIdentitiesMysql,
    meshcoreObserverKeys: meshcoreObserverKeysMysql,
    meshcoreSourcePkiKeys: meshcoreSourcePkiKeysMysql,
    meshcoreObserverCredentials: meshcoreObserverCredentialsMysql,
    scriptSecrets: scriptSecretsMysql,
    deadDropMessages: deadDropMessagesMysql,
    atakContacts: atakContactsMysql,
    meshBeaconOffers: meshBeaconOffersMysql,
    reticulumDestinations: reticulumDestinationsMysql,
    reticulumInterfaces: reticulumInterfacesMysql,
    reticulumMessages: reticulumMessagesMysql,
    reticulumPaths: reticulumPathsMysql,
    reticulumHiddenConversations: reticulumHiddenConversationsMysql,
    reticulumBlockedDestinations: reticulumBlockedDestinationsMysql,
    nodeIdentityMerges: nodeIdentityMergesMysql,
  },
};

/**
 * Build the active schema for a given database type.
 * Returns a frozen object mapping table group names to the correct dialect-specific table.
 */
export function buildActiveSchema(dbType: DatabaseType): ActiveSchema {
  const schema = SCHEMA_MAP[dbType];
  if (!schema) {
    throw new Error(`Unknown database type: ${dbType}`);
  }
  return Object.freeze({ ...schema });
}
