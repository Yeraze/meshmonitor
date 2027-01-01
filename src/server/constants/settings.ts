import {
  TRANSLATION_PROVIDER_SETTING_KEYS,
  TRANSLATION_PROVIDER_SECRET_SETTING_KEYS,
} from '../../types/translationProviders.js';
import { SETTINGS_TAB_PER_SOURCE_KEYS } from '../../constants/nodeDisplayDefaults.js';

/**
 * Valid settings keys allowlist.
 *
 * This is the single source of truth for which settings can be saved via
 * POST /api/settings. Both server.ts and the persistence tests import
 * from here — add new settings to this list and they'll be accepted
 * everywhere automatically.
 */
export const VALID_SETTINGS_KEYS = [
  'defaultLayout', // #6365 — install default layout: classic | workspace
  'offerWorkspaceBanner', // #6365 — show the Workspace-layout banner to Classic users
  'maxNodeAgeHours',
  'nodeDetailsMaxAgeHours', // #5728 — independent age window for Node Details page
  // P7a (#6254): Security tab dead-node threshold, per source, whole days.
  // Unset reads as the protocol default (see securityDeadNodeDays below).
  'securityDeadNodeDays',
  'maxInfraNodeAgeHours', // #4899 — separate age window for MeshCore repeaters/room servers
  'txTargetMaxAgeHoursWhenUnlimited', // #5376 — TX-target window when maxNodeAgeHours is 0
  'tracerouteIntervalMinutes',
  'temperatureUnit',
  'distanceUnit',
  'positionHistoryLineStyle',
  'telemetryVisualizationHours',
  'telemetryFavorites',
  'telemetryCustomOrder',
  // Scheduled-telemetry retry burst + cooldown (#6033). Per-source: after a
  // missed/timed-out scheduled pull, a node retries after N seconds up to M
  // attempts, then cools down for K minutes. Defaults 90s / 5 / 30m. Shared by
  // the MeshCore remote-telemetry scheduler and the Meshtastic remote-LocalStats
  // scheduler (each reads them per its own source).
  'telemetryRetryDelaySeconds',
  'telemetryRetryMaxAttempts',
  'telemetryRetryCooldownMinutes',
  'dashboardWidgets',
  'dashboardSolarVisibility',
  // Fixed Y-axis min/max per dashboard chart widget (#6348). Per-source,
  // client-only JSON; validated and normalized in settingsRoutes on save.
  'dashboardChartYRange',
  // Walkabout hex map SNR band edges (#6571). Per-source, client-only,
  // "strong,medium,weak" dB; validated and normalized in settingsRoutes.
  'walkaboutSnrBands',
  'autoAckEnabled',
  'autoAckRegex',
  'autoAckMessage',
  'autoAckMessageDirect',
  'autoAckChannels',
  'autoAckDirectMessages',
  'autoAckUseDM',
  'autoAckSkipIncompleteNodes',
  'autoAckIgnoredNodes',
  'autoAckTapbackEnabled',
  'autoAckReplyEnabled',
  'autoAckDirectEnabled',
  'autoAckDirectTapbackEnabled',
  'autoAckDirectReplyEnabled',
  'autoAckMultihopEnabled',
  'autoAckMultihopTapbackEnabled',
  'autoAckMultihopReplyEnabled',
  'autoAckTestMessages',
  'autoAckCooldownSeconds',
  // Pre-send delay (seconds) before a Meshtastic auto-ack reply is sent (#3876).
  'autoAckPreSendDelaySeconds',
  // App-level DM resend attempt cap for MessageQueueService (#4266). Bounded
  // to [1,3] server-side — an unbounded value would let Auto-Ack be abused as
  // a repeat-broadcast/spam mechanism. Channel sends stay hardcoded to 1.
  'autoAckMaxAttempts',
  // Hop-limit override for Auto-Acknowledge replies and tapbacks (#5121).
  'autoAckHopLimit',
  // Channel auto-acks wait 5-30 s and stay quiet once this many other nodes
  // have answered the same message. 0 = no cap; default 2; 0-10 enforced on
  // save (settingsRoutes) and clamped on read (autoAckResponseCap.ts).
  'autoAckMaxResponses',
  // #6449: also answer messages whose sender set the Meshtastic is_automation
  // bit. Off (absent) by default: Auto-Acknowledge skips automated messages.
  'autoAckRespondToAutomation',
  // #5890: operator-chosen 0-hop / MQTT tapback glyphs (blank = built-in).
  'hopEmojiZeroHop',
  'hopEmojiMqtt',
  // Auto-ack matrix (discussion #3564, #5796): {Channel,Direct} × {ZeroHop,MultiHop,Ip},
  // each cell with Reply / Tapback / Respond-via-DM. These supersede the legacy
  // hop-only keys above (autoAckDirect*/autoAckMultihop*/autoAckUseDM/
  // autoAckDirectMessages), which migration 093 folds into these.
  'autoAckChannelZeroHopReplyEnabled',
  'autoAckChannelZeroHopTapbackEnabled',
  'autoAckChannelZeroHopReplyDmEnabled',
  'autoAckChannelMultiHopReplyEnabled',
  'autoAckChannelMultiHopTapbackEnabled',
  'autoAckChannelMultiHopReplyDmEnabled',
  'autoAckDirectZeroHopReplyEnabled',
  'autoAckDirectZeroHopTapbackEnabled',
  'autoAckDirectZeroHopReplyDmEnabled',
  'autoAckDirectMultiHopReplyEnabled',
  'autoAckDirectMultiHopTapbackEnabled',
  'autoAckDirectMultiHopReplyDmEnabled',
  // IP row (#5796): messages that reached the node over MQTT or multicast UDP.
  'autoAckChannelIpReplyEnabled',
  'autoAckChannelIpTapbackEnabled',
  'autoAckChannelIpReplyDmEnabled',
  'autoAckDirectIpReplyEnabled',
  'autoAckDirectIpTapbackEnabled',
  'autoAckDirectIpReplyDmEnabled',
  'customTapbackEmojis',
  'automationAirtimeCutoffThreshold',
  'automationAirtimeCutoffSource',
  'automationAirtimeCutoffNeighborMaxHops',
  // Issue #6007: auto vs manual neighbour picks, sample count (3-5), manual node list
  'automationAirtimeCutoffNeighborMode',
  'automationAirtimeCutoffNeighborSampleCount',
  'automationAirtimeCutoffNeighborNodes',
  'autoAnnounceEnabled',
  'autoAnnounceIntervalHours',
  'autoAnnounceMessage',
  'autoAnnounceChannelIndex',
  'autoAnnounceChannelIndexes',
  // Hop-limit override for auto-announcements (#5121).
  'autoAnnounceHopLimit',
  'autoAnnounceSplitLongMessages',
  'autoAnnounceOnStart',
  'autoAnnounceUseSchedule',
  'autoAnnounceSchedule',
  'autoAnnounceNodeInfoEnabled',
  'autoAnnounceNodeInfoChannels',
  'autoAnnounceNodeInfoDelaySeconds',
  'autoWelcomeEnabled',
  'autoWelcomeMessage',
  'autoWelcomeTarget',
  'autoWelcomeWaitForName',
  'autoWelcomeMaxHops',
  'autoWelcomeDelay',
  'pkiDmDecryptionEnabled',
  // Global master switch for PKI DM decryption (#3441) — gates every source.
  'pkiDmDecryptionGloballyEnabled',
  'autoResponderEnabled',
  'autoResponderTriggers',
  'autoResponderSkipIncompleteNodes',
  // #6449: same opt-in as autoAckRespondToAutomation, for the Auto-Responder.
  'autoResponderRespondToAutomation',
  'timerTriggers',
  'iconStyle',
  'preferredSortField',
  'preferredSortDirection',
  'preferredDashboardSortOption',
  'timeFormat',
  'dateFormat',
  // #7019: IANA zone for automation schedules and message {DATE}/{TIME}. Blank = server zone.
  'scheduleTimezone',
  'mapTileset',
  'mapTilesetLight',
  'mapTilesetDark',
  'cartoApiKey',
  'packet_log_enabled',
  'packet_log_max_count',
  'packet_log_max_age_hours',
  'meshcore_packet_log_enabled',
  'meshcore_packet_log_max_count',
  // Separate cap for meshcore_mqtt region feeds (#5040) — far higher volume
  // than one radio's earshot, so it cannot share the device-source cap.
  'meshcore_mqtt_packet_log_max_count',
  'meshcore_packet_log_max_age_hours',
  'mqtt_packet_log_enabled',
  'mqtt_packet_log_max_count',
  'mqtt_packet_log_max_age_hours',
  // `ok_to_mqtt` violation detection (#4114). Durable-write kill switch is
  // DEFAULT ON — inverted from the `mqtt_packet_log_enabled` convention
  // (`=== '1'` means on): here `=== '0'` means off, and anything else,
  // including unset, means on. This is deliberate so the feature works on
  // installs that never touched settings. See
  // docs/internal/dev-notes/MQTT_OK_TO_MQTT_PHASE1_SPEC.md §2(g).
  'mqtt_oktomqtt_violation_log_enabled',
  'mqtt_oktomqtt_violation_retention_days',
  'mqtt_oktomqtt_violation_max_count',
  // Rolling retention window (days) for the MeshCore position-history trail (#3852).
  'meshcore_position_history_retention_days',
  // Rolling retention window (days) for coverage_receptions, the Coverage
  // Report RF-reception log (#5277 P1 WP2). Global, default 7, clamped 1-90
  // (see clampCoverageRetentionDays in src/utils/coverage.ts).
  'coverage_retention_days',
  // #6829: days to keep non-favorited telemetry (default 7). Global, read by
  // the hourly purge; see clampTelemetryRetentionDays.
  'telemetryRetentionDays',
  // Rolling retention window (days) for direct_rf_contacts, the Direct RF
  // Contacts daily rollup (#6210). Global, default 30, clamped 1-365 (see
  // clampDirectRfRetentionDays in src/utils/directRfContacts.ts).
  'direct_rf_contacts_retention_days',
  // Opt-in MQTT gateway-reception recording for the Coverage Report (#5277
  // P2, per-source, MQTT sources only, default off). Read via
  // getSettingForSource, never the bare key (#5080) — see
  // src/server/services/coverageMqttSettings.ts.
  'coverage_mqtt_enabled',
  // #5156: per-source, default off. Hide nodes that declined ok_to_mqtt (and
  // were never heard over direct RF) from anonymous viewers. Read via
  // getSettingForSource only — see src/server/utils/mqttConsentVisibility.ts.
  'anonHideMqttNoConsent',
  'solarMonitoringEnabled',
  // Open-Meteo per-node sunlight (#6523). Grid size in degrees, refresh in
  // hours; the API key (paid plans only, blank = free tier) is server-only via
  // the `_token` suffix.
  'solarMonitoringGridSize',
  'solarMonitoringRefreshHours',
  'solar_open_meteo_api_token',
  'mapPinStyle',
  'mapPinColorMode',
  'nodeListStyle',
  'favoriteTelemetryStorageDays',
  'theme',
  'appearanceMode',
  'darkTheme',
  'lightTheme',
  'customTilesets',
  'hideIncompleteNodes',
  'inactiveNodeThresholdHours',
  'inactiveNodeCheckIntervalMinutes',
  'inactiveNodeCooldownHours',
  'lowBatteryCheckIntervalMinutes',
  'lowBatteryCooldownHours',
  'maintenanceEnabled',
  'maintenanceTime',
  'messageRetentionDays',
  'tracerouteRetentionDays',
  'routeSegmentRetentionDays',
  'neighborInfoRetentionDays',
  'auditLogRetentionDays', // #5870
  'meshcoreCliHistoryRetentionDays', // #5892
  // Position estimation (global, batch — issue #3271)
  'position_estimation_enabled',
  'position_estimation_frequency_hours',
  'position_estimation_lookback_hours',
  // Max acceptable uncertainty (km). Estimates whose computed radius exceeds
  // this are discarded rather than stored (issue #3271 follow-up). 0 = no limit.
  'position_estimation_max_uncertainty_km',
  // Auto-Enrichment: scheduled NodeInfo Enrichment "Fix All" (global — #5287).
  // Its run-state keys (last run, pending pushes) are server-owned and written
  // directly by autoEnrichmentScheduler, so they are deliberately absent here.
  'autoEnrichmentEnabled',
  'autoEnrichmentScheduleType',
  'autoEnrichmentIntervalMinutes',
  'autoEnrichmentCron',
  'autoEnrichmentPushToNodeDb',
  // MeshWars forwarder: posts MeshCore heard-repeater results to MeshWars.
  // Global, admin-only write (ADMIN_ONLY_SETTINGS_KEYS). The API key is
  // server-only via the `_token` suffix. Its last-forward time is server-owned
  // and written directly by meshwarsForwarder, so it is absent here.
  'meshwarsEnabled',
  'meshwarsSourceId',
  'meshwarsBaseUrl',
  'meshwars_api_token',
  // Mesh Issues Analysis (global, batch, passive — issue #4964)
  'mesh_issues_enabled',
  'mesh_issues_frequency_hours',
  'mesh_issues_lookback_hours',
  'mesh_issues_pair_bucket_hours',
  'mesh_issues_last_run',
  // Phase 3 (#4964): tier/rule toggles, tunable thresholds, and the
  // server-written last-run summary (see thresholds.ts's resolveThresholds).
  'mesh_issues_tier_a_enabled',
  'mesh_issues_tier_b_enabled',
  'mesh_issues_tier_c_enabled',
  'mesh_issues_b7_enabled',
  'mesh_issues_air_util_tx_pct',
  'mesh_issues_channel_util_pct',
  'mesh_issues_mobile_span_meters',
  'mesh_issues_snr_asymmetry_db',
  'mesh_issues_over_broadcast_seconds',
  // Consecutive clean runs before an open finding auto-closes (post-epic
  // follow-up #4964) — default 3, clamp 1-20, resolved via resolveThresholds.
  'mesh_issues_auto_close_runs',
  // Max km between positioned nodes for B1/B6 cluster adjacency (#4976) —
  // default 30, clamp 1-500, resolved via resolveThresholds.
  'mesh_issues_router_cluster_max_link_km',
  // Node-health tunables (#6279): A6 stale windows (hours, per protocol) and
  // A8/A3 low-battery lines — each clamped in resolveThresholds.
  'mesh_issues_stale_hours_meshtastic',
  'mesh_issues_stale_hours_meshcore',
  'mesh_issues_low_battery_pct',
  'mesh_issues_low_battery_mv',
  // Per-rule mute list, CSV of MESH_ISSUE_RULE_IDS (report reorg #4964 WP2,
  // spec §5.2/§9.5). One key for all 22 rules — see thresholds.ts's
  // resolveDisabledRules for the clamp-on-read parse.
  'mesh_issues_disabled_rules',
  'mesh_issues_last_run_summary',
  'autoKeyManagementEnabled',
  'autoKeyManagementIntervalMinutes',
  'autoKeyManagementMaxExchanges',
  'autoKeyManagementAutoPurge',
  'autoKeyManagementImmediatePurge',
  'autoDeleteByDistanceEnabled',
  'autoDeleteByDistanceIntervalHours',
  'autoDeleteByDistanceThresholdKm',
  'autoDeleteByDistanceLat',
  'autoDeleteByDistanceLon',
  'autoDeleteByDistanceAction',
  'remoteAdminScannerIntervalMinutes',
  'remoteAdminScannerExpirationHours',
  'tracerouteScheduleEnabled',
  'tracerouteScheduleStart',
  'tracerouteScheduleEnd',
  // Event-driven Auto Traceroute (#6740) — per source
  'tracerouteEventDrivenEnabled',
  'tracerouteEventDrivenCooldownHours',
  'tracerouteDailyCap',
  // 'auto' or the slot (0-7) traceroutes go out on (#6954) — per source
  'tracerouteChannel',
  'remoteAdminScheduleEnabled',
  'remoteAdminScheduleStart',
  'remoteAdminScheduleEnd',
  'geofenceTriggers',
  'autoPingEnabled',
  'autoPingIntervalSeconds',
  'autoPingMaxPings',
  'autoPingTimeoutSeconds',
  'autoFavoriteEnabled',
  'autoFavoriteStaleHours',
  // Likely-aircraft detection (#5364/#5365), Settings -> Node Display. Master
  // switch + AGL/MSL thresholds; join NODE_DISPLAY_SETTING_KEYS in WP5.
  'aircraftDetectionEnabled',
  'aircraftAglThresholdMeters',
  'aircraftMslThresholdMeters',
  // Aircraft age-out (#5364/#5365 Phase 2). LastRunAt/LastResult are
  // server-written and live only in PER_SOURCE_SETTINGS_KEYS.
  'aircraftAgeOutEnabled',
  'aircraftAgeOutHours',
  'aircraftAgeOutAction',
  // #5704: ask a newly flagged aircraft for its position (opt-in; transmits).
  'aircraftPositionRequestsEnabled',
  // Sign-flipped position correction (#5363), Settings -> Node Display.
  // Per source: the reference is the source's own node. Display only.
  'signFlipCorrectionEnabled',
  'signFlipCorrectionRangeKm',
  'signFlipReferenceLatitude',
  'signFlipReferenceLongitude',
  // Auto-Favorite exclusion for likely aircraft (#5364/#5365 D14), Automation
  // -> Auto Favorite section.
  'autoFavoriteExcludeAircraft',
  'homoglyphEnabled',
  // Reliable PKI (#5691): send a node our NodeInfo before a PKI send when the
  // last PKI exchange with it failed. `reliablePkiMode` is the install-wide
  // default ('off' | 'asNeeded', default 'off'); `reliablePkiSourceMode` is a
  // per-source override ('inherit' | 'off' | 'asNeeded'). Validated on save.
  'reliablePkiMode',
  'reliablePkiSourceMode',
  // Global privacy toggle (issue #3416): when '0'/'false', the /api/link-preview
  // endpoint refuses to fetch external URLs and the UI renders no preview cards.
  'linkPreviewsEnabled',
  // Global Map toggle (default ON = '1'). When enabled (historical behavior),
  // Null Island (0,0) fixes — including precision-obscured ones — are discarded
  // on ingest across every source. When '0'/'false', those (0,0) reports are
  // stored as received so operators can see nodes transmitting them. Non-finite /
  // out-of-range junk is always discarded regardless. See positionIngestConfig.ts.
  'discardInvalidPositions',
  // Global privacy toggle (issue #4202, default OFF): when enabled, the server
  // emits an `X-Robots-Tag: noindex, nofollow` header on every response AND
  // serves a disallow-all `/robots.txt`, discouraging search engines and LLM
  // crawlers from indexing a publicly-exposed dashboard. See robotsConfig.ts.
  'noIndexEnabled',
  // Public-instance mode (#5156): redacts API responses for signed-out viewers.
  'publicInstanceModeEnabled',
  'publicInstanceHideLongNames',
  'publicInstanceHidePublicKeys',
  'publicInstanceRoundTimestamps',
  'publicInstanceHideMessageText',
  // Anonymous sending opt-in (#6499, default OFF): lets a signed-out visitor
  // POST /api/messages/send when the anonymous account holds a write grant.
  'allowAnonymousSend',
  // Node-name anti-spam (#6382, default OFF). Global, admin-only write. When
  // on, invite links in node names are replaced with a placeholder before the
  // name is stored. See src/utils/nodeNameSanitizer.ts.
  'nodeNameSanitizeEnabled',
  'nodeNameSanitizeBuiltins',
  'nodeNameSanitizeCustomPatterns',
  'nodeNameSanitizePlaceholder',
  // Global privacy disclosure links (issue #5156). A publicly-reachable
  // MeshMonitor re-serves mesh data to anonymous visitors and to tokenless
  // embed viewers; these let the operator disclose the policy that applies.
  // Empty string = no link rendered. An operator-hosted document in
  // `privacy_documents` takes precedence over the matching URL here.
  'privacyPolicyUrl',
  'termsOfServiceUrl',
  'contactUrl',
  // Global opt-in (issue #3979, default OFF): when enabled, an AUTOMATED MeshCore
  // channel/broadcast send that hears ZERO repeaters within 30s is resent exactly
  // once. Applies only to automated senders (Automation Engine action.sendMessage,
  // Auto-Acknowledge, auto-responder, auto-announce, timer triggers) — never to
  // user-initiated sends. Distinct from the always-on DM ack-retry (#3977/#3980).
  'meshcoreChannelRetryEnabled',
  // MeshCore reactions (#5759): global opt-in. When on, a received reaction is
  // still offered to Auto-Acknowledge with its raw text. Default off.
  'meshcoreReactionsAckOnReceive',
  // Global reply-timeout (seconds) for the MeshCore CLI console — the window the
  // server waits for a repeater/room-server to answer a `/admin/cli` or `/cli`
  // command before returning a 504 (issue #4027). Lower it when your repeater is
  // in direct range so you can re-fire a command sooner instead of waiting the
  // default 15s. Clamped to 1..60s; absent/invalid => the built-in 15s default.
  'meshcoreCliTimeoutSeconds',
  // Global opt-in (#5909, default OFF): when a relay hash in a MeshCore message
  // route matches none of the source's own contacts, the route view may look it
  // up among MeshCore nodes on OTHER sources the viewer can read (meshcore_mqtt
  // nodes only with a verified advert). Read by the hop-candidates route.
  'meshcoreCrossSourceHopResolution',
  // How many times a remote admin command is attempted before settling as
  // timed_out (#4487). Only a timeout is retried — an explicit routing
  // rejection settles immediately. Clamped 1..10; absent/invalid => 1, i.e.
  // exactly the pre-#4487 single-attempt behaviour.
  'adminRetryAttempts',
  'localStatsIntervalMinutes',
  'statusMessageReapplyAfterReboot', // #5745: opt-in, per source; re-apply the last verified Status Message after a reboot
  'nodeHopsCalculation',
  'nodeDimmingEnabled',
  'nodeDimmingStartHours',
  'nodeDimmingMinOpacity',
  'analyticsProvider',
  'analyticsConfig',
  'neighborInfoMinZoom',
  'defaultMapCenterLat',
  'defaultMapCenterLon',
  'defaultMapCenterZoom',
  // Target zoom when centering on a single node — clamped to never zoom out
  // (issue #4046 item 2). Also feeds the zoom-gated spiderfier's "zoom in
  // first" click flow (item 4).
  'mapCenterTargetZoom',
  // Zoom below which a click on a CROWDED marker zooms in first rather than
  // opening the popup. `0` disables the gate entirely. Isolated markers are
  // never gated at any zoom (issue #4551).
  'mapZoomGateThreshold',
  // Whether overlapping markers collapse into numbered cluster bubbles below
  // `mapZoomGateThreshold`. Independent of the click zoom gate (issue #5404).
  'mapClusteringEnabled',
  'securityDigestEnabled',
  'securityDigestAppriseUrl',
  'securityDigestTime',
  'securityDigestReportType',
  'securityDigestSuppressEmpty',
  'securityDigestFormat',
  'activeMapStyleId',
  'telemetryWidgetModes',
  'telemetryWidgetRanges',
  'autoHeapManagementEnabled',
  'autoHeapManagementThresholdBytes',
  'tracerouteFilterLastHeardEnabled',
  'tracerouteFilterLastHeardHours',
  'tracerouteFilterHopsEnabled',
  'tracerouteFilterHopsMin',
  'tracerouteFilterHopsMax',
  // Remote LocalStats automation (issue #3398): periodically request local_stats
  // telemetry from remote nodes selected by list/role/favorite/name-regex.
  'remoteLocalStatsIntervalMinutes',
  'remoteLocalStatsScheduleEnabled',
  'remoteLocalStatsScheduleStart',
  'remoteLocalStatsScheduleEnd',
  'remoteLocalStatsFilterEnabled',
  'remoteLocalStatsFilterNodes',
  'remoteLocalStatsFilterNodesEnabled',
  'remoteLocalStatsFilterRoles',
  'remoteLocalStatsFilterRolesEnabled',
  'remoteLocalStatsFilterFavoriteEnabled',
  'remoteLocalStatsFilterNameRegex',
  'remoteLocalStatsFilterRegexEnabled',
  'remoteLocalStatsFilterLastHeardEnabled',
  'remoteLocalStatsFilterLastHeardHours',
  'defaultLandingPage',
  'appriseApiServerUrl',
  'externalUrl',
  // MeshCore automatic-flood budget (#6748) — per source
  'meshcoreAutoFloodBudgetPerDay',
  // MeshCore discovery responder (be discoverable; see issue #1027)
  'meshcoreRespondToDiscovery',
  // MeshCore auto-acknowledge
  'meshcoreAutoFavoriteEnabled',
  'meshcoreAutoFavoriteIntervalHours',
  'meshcoreAutoFavoriteStaleHours',
  'meshcoreAutoFavoriteNodes',
  'meshcoreAutoWelcomeEnabled',
  'meshcoreAutoWelcomeMessage',
  'meshcoreAutoWelcomeTarget',
  'meshcoreAutoWelcomeWaitForName',
  'meshcoreAutoWelcomeMaxHops',
  'meshcoreAutoWelcomeDelaySeconds',
  'meshcoreAutoWelcomeMaxPerHour',
  'meshcoreAutoWelcomeWelcomed',
  'meshcoreAutoWelcomeSendTimes',
  'meshcoreAutoWelcomeChannelNames',
  'meshcoreAutoWelcomeAdvertEnabled',
  'meshcoreAutoWelcomeAdvertWaitSeconds',
  'meshcoreAutoWelcomeAdvertSendTimes',
  'meshcoreAutoAckEnabled',
  'meshcoreAutoAckRegex',
  'meshcoreAutoAckMessage',
  'meshcoreAutoAckChannels',
  'meshcoreAutoAckDirectMessages',
  'meshcoreAutoAckUseDM',
  'meshcoreAutoAckCooldownSeconds',
  'meshcoreAutoAckPreSendDelaySeconds',
  // Split a long reply into up to 3 sends instead of truncating it (#5564)
  'meshcoreAutoAckSplitLongMessages',
  'meshcoreAutoAckTestMessages',
  // Send channel acks under another name (#6937)
  'meshcoreAutoAckSenderName',
  // Per-sender ignore list for the MeshCore auto-responder (#4391)
  'meshcoreAutoAckIgnoredNodes',
  // MeshCore auto-announce
  'meshcoreAutoAnnounceEnabled',
  'meshcoreAutoAnnounceIntervalHours',
  'meshcoreAutoAnnounceMessage',
  'meshcoreAutoAnnounceChannelIndexes',
  // Split a long announce into up to 3 sends instead of truncating it (#6316)
  'meshcoreAutoAnnounceSplitLongMessages',
  'meshcoreAutoAnnounceOnStart',
  'meshcoreAutoAnnounceUseSchedule',
  'meshcoreAutoAnnounceSchedule',
  'meshcoreAutoAnnounceAdvertEnabled',
  'meshcoreAutoAnnounceAdvertDelaySeconds',
  // 'zero_hop' | 'flood'; absent = flood (pre-existing burst configs)
  'meshcoreAutoAnnounceAdvertMode',
  'meshcoreAutoAnnounceLastRunAt',
  'meshcoreAutoAnnounceSenderName',
  // MeshCore auto-responder
  'meshcoreAutoResponderEnabled',
  'meshcoreAutoResponderTriggers',
  // MeshCore timer triggers
  'meshcoreTimerTriggers',
  // MeshCore default region/scope (#3667) — applied to all originated flood
  // traffic (DMs, adverts, requests) unless a channel overrides it. Empty =
  // unscoped (legacy '*' / null region).
  'meshcoreDefaultScope',
  // MeshCore default path hash size (#4945) — per source. 1/2/3 bytes; pushed
  // to the companion firmware's persistent path_hash_mode (CMD 61). Wider hashes
  // reduce path/loop-table collisions on larger meshes.
  'meshcoreDefaultPathHashSize',
  // MeshCore strict receive-only mode (#4547) — per source. Blocks every
  // RF-transmitting command/scheduler on this MeshCore source when true.
  'meshcoreReceiveOnly',
  // MeshCore reactions (#5759) — per source. Unset or anything but 'false' = on.
  'meshcoreReactionsInboundEnabled',
  // MeshCore outbound reactions (#5762) — per source; default in MESHCORE_REACTIONS_OUTBOUND_DEFAULT
  'meshcoreReactionsOutboundEnabled',
  // MeshCore Required Repeater (#6178) — per source. Full public key (hex) of
  // the one repeater whose relay keeps a channel send "unheard" (so the resend
  // button stays). Empty/unset = default "heard by any repeater". Kept for read
  // back-compat; #6193 replaced it with the list keys below (no migration).
  'meshcoreRequiredRepeater',
  // MeshCore Required Repeaters list (#6193) — per source. JSON array of full
  // public-key hex strings; the gate ends the resend window per `...Mode`.
  'meshcoreRequiredRepeaters',
  // MeshCore Required Repeater mode (#6193) — per source. 'any' | 'all';
  // anything but 'all' reads as 'any' (the default).
  'meshcoreRequiredRepeaterMode',
  // MeshCore Auto Resend (#6240) — per source. 'true' resends own channel and
  // DM sends until the Required Repeater(s) rule is met, within the manual
  // Resend limits. Off unless 'true'; inert while the list is empty.
  'meshcoreAutoResendEnabled',
  // Terrain Link Profile / elevation backend (#4111 Phase 1). Global (not
  // per-source) — elevation is source-agnostic public DEM data.
  // `elevationEnabled` is the public availability flag the Map Analysis page
  // reads via GET /api/settings; `elevationSourceUrl` may embed an API key
  // (custom Open-Topo-Data-compatible source) so it is also listed in
  // SECRET_SETTINGS_KEYS below — server-only, never needed client-side since
  // every elevation fetch is server-proxied.
  'elevationEnabled',
  'elevationSourceUrl',
  // Tropospheric ducting overlay (#5734). Global, off by default, admin-only
  // write (ADMIN_ONLY_SETTINGS_KEYS below). Not secret: every map viewer reads
  // it to decide whether to show the toggle.
  'ductingOverlayEnabled',
  // MQTT root finder live directory refresh (#6337). Global, off by default,
  // admin-only write (ADMIN_ONLY_SETTINGS_KEYS below). When on, a finder use
  // may fetch the community root list from api.meshtastic.org.
  'mqttRootDirectoryRefreshEnabled',
  // Default Meshtastic source (#5245). Global, admin-only write
  // (ADMIN_ONLY_SETTINGS_KEYS), hidden from non-admins (SECRET_SETTINGS_KEYS).
  // Empty = Automatic (first TCP source started). Applied live to the registry.
  'defaultMeshtasticSourceId',
  // ADS-B flight matching for likely aircraft (#5374). Global (not per-source):
  // it configures one outbound service, like elevation. `adsb_api_token` is
  // server-only via SECRET_SETTINGS_KEY_PATTERN (`_token` suffix).
  'adsbMatchEnabled',
  'adsbFeed',
  'adsb_api_token',
  // OpenSky Network feed credentials (#5877). Both server-only: the secret via
  // the `_secret` suffix, the id via SECRET_SETTINGS_KEYS. The feed's
  // Retry-After pause (`adsb_opensky_paused_until`) is written by the server
  // only and deliberately NOT listed here, so a save cannot clear it.
  'adsb_opensky_client_id',
  'adsb_opensky_client_secret',
  // ATAK/CoT Phase 3 (issue #3691): plaintext TCP CoT feed for ATAK/WinTAK.
  // Default OFF. When enabled, streams CoT <event> XML on cotFeedPort.
  'cotFeedEnabled',
  'cotFeedPort',
  // Reticulum epic #3960, Phase 1a WP1: retention cap for `reticulum_destinations`
  // — a busy mesh can push thousands of announced destinations. Default 2000;
  // ReticulumRepository.upsertDestination prunes oldest-by-lastSeen beyond the
  // cap, skipping favorites (attach spec §11 risk 4).
  'reticulum_destinations_max',
  // #5255: per-script update sources an admin typed in, as a JSON object keyed
  // by script filename. Global, since scripts live on disk, not per source.
  'scriptUpdateSources',
  // Message translation settings. The per-provider fields (URLs, model, one
  // API key per provider) come from the provider descriptors (#5518) — add a
  // field there, not here.
  'translationEnabled',
  'translationProvider',
  'translationDefaultLanguage',
  'translationDefaultOutgoingLanguage',
  // Virtual Node message replay (#6160). Global, opt-in (default off). When on,
  // a reconnecting app is re-sent the text messages stored since its last sign
  // of life. The exclude list (CSV of IPs for scripts/loggers) overrides the
  // VN_REPLAY_EXCLUDE_IPS env var when non-empty. Read globally via getSetting;
  // the per-source, per-IP marks live under virtualNode.replayCursors.<id>,
  // written directly by the server (not POSTable).
  'virtualNodeReplayEnabled',
  'virtualNodeReplayExcludeIps',
  ...TRANSLATION_PROVIDER_SETTING_KEYS,
  // AI channel summaries (#6566): the OpenAI-compatible endpoint the
  // Automation Engine's "Summarize channels" step calls. Admin-only; the
  // `_token` suffix hides the key from non-admins.
  'aiSummaryBaseUrl',
  'aiSummaryModel',
  'ai_summary_api_token',
] as const;

export type ValidSettingKey = typeof VALID_SETTINGS_KEYS[number];

/**
 * Settings keys that are scoped per-source.
 *
 * These are read by per-source MeshtasticManager instances via
 * `databaseService.settings.getSettingForSource(this.sourceId, key)`. After
 * removing the global fallback (issue #2839), reads of these keys for a
 * source that has no per-source override return null — the caller's own
 * default kicks in, which is the correct behaviour for multi-source setups.
 *
 * The list is derived by grepping `getSettingForSource(...)` call sites in
 * the server. Update when adding a new per-source setting.
 *
 * Used by:
 *   - Migration 050 — promotes legacy global values into the default source's
 *     namespace on upgrade so single-source v3.x users don't lose config.
 *   - Future audit / lint rules that may want to assert that all per-source
 *     reads target a registered key.
 */
export const PER_SOURCE_SETTINGS_KEYS = [
  // Reliable PKI per-source override (#5691), read with getSettingForSource.
  'reliablePkiSourceMode',
  // Auto-ack
  'autoAckChannels',
  'autoAckCooldownSeconds',
  'autoAckPreSendDelaySeconds',
  'autoAckMaxAttempts',
  'autoAckHopLimit',
  'autoAckMaxResponses',
  'autoAckRespondToAutomation',
  'hopEmojiZeroHop',
  'hopEmojiMqtt',
  'autoAckDirectEnabled',
  'autoAckDirectMessages',
  'autoAckDirectReplyEnabled',
  'autoAckDirectTapbackEnabled',
  'autoAckEnabled',
  'autoAckIgnoredNodes',
  'autoAckMessage',
  'autoAckMessageDirect',
  'autoAckMultihopEnabled',
  'autoAckMultihopReplyEnabled',
  'autoAckMultihopTapbackEnabled',
  'autoAckRegex',
  'autoAckSkipIncompleteNodes',
  'autoAckUseDM',
  // Auto-ack 2x2 matrix (discussion #3564)
  'autoAckChannelZeroHopReplyEnabled',
  'autoAckChannelZeroHopTapbackEnabled',
  'autoAckChannelZeroHopReplyDmEnabled',
  'autoAckChannelMultiHopReplyEnabled',
  'autoAckChannelMultiHopTapbackEnabled',
  'autoAckChannelMultiHopReplyDmEnabled',
  'autoAckDirectZeroHopReplyEnabled',
  'autoAckDirectZeroHopTapbackEnabled',
  'autoAckDirectZeroHopReplyDmEnabled',
  'autoAckDirectMultiHopReplyEnabled',
  'autoAckDirectMultiHopTapbackEnabled',
  'autoAckDirectMultiHopReplyDmEnabled',
  // IP row (#5796): messages that reached the node over MQTT or multicast UDP.
  'autoAckChannelIpReplyEnabled',
  'autoAckChannelIpTapbackEnabled',
  'autoAckChannelIpReplyDmEnabled',
  'autoAckDirectIpReplyEnabled',
  'autoAckDirectIpTapbackEnabled',
  'autoAckDirectIpReplyDmEnabled',
  // Automation airtime cutoff (pauses all automations above channel-utilization threshold)
  'automationAirtimeCutoffThreshold',
  'automationAirtimeCutoffSource',
  'automationAirtimeCutoffNeighborMaxHops',
  // Issue #6007: auto vs manual neighbour picks, sample count (3-5), manual node list
  'automationAirtimeCutoffNeighborMode',
  'automationAirtimeCutoffNeighborSampleCount',
  'automationAirtimeCutoffNeighborNodes',
  // Auto-announce
  'autoAnnounceChannelIndexes',
  'autoAnnounceHopLimit',
  'autoAnnounceSplitLongMessages',
  'autoAnnounceEnabled',
  'autoAnnounceIntervalHours',
  'autoAnnounceMessage',
  'autoAnnounceNodeInfoChannels',
  'autoAnnounceNodeInfoDelaySeconds',
  'autoAnnounceNodeInfoEnabled',
  'autoAnnounceOnStart',
  'autoAnnounceSchedule',
  'autoAnnounceUseSchedule',
  // Auto-delete by distance
  'autoDeleteByDistanceAction',
  'autoDeleteByDistanceEnabled',
  'autoDeleteByDistanceIntervalHours',
  'autoDeleteByDistanceLat',
  'autoDeleteByDistanceLon',
  'autoDeleteByDistanceThresholdKm',
  // Auto-favorite
  'autoFavoriteEnabled',
  'autoFavoriteNodes',
  'autoFavoriteStaleHours',
  // Likely-aircraft exclusion for Auto-Favorite (#5364/#5365 D14) + the
  // server-managed two-strike sweep state (D19, PER_SOURCE_KEYS_NOT_POSTABLE).
  'autoFavoriteExcludeAircraft',
  'autoFavoriteAircraftStrikes',
  // Likely-aircraft detection (#5364/#5365), Settings -> Node Display.
  'aircraftDetectionEnabled',
  'aircraftAglThresholdMeters',
  'aircraftMslThresholdMeters',
  // Aircraft age-out (#5364/#5365 Phase 2). The last two are written only by
  // aircraftAgeOutService (PER_SOURCE_KEYS_NOT_POSTABLE).
  'aircraftAgeOutEnabled',
  'aircraftAgeOutHours',
  'aircraftAgeOutAction',
  // #5704: ask a newly flagged aircraft for its position (opt-in; transmits).
  'aircraftPositionRequestsEnabled',
  'aircraftAgeOutLastRunAt',
  'aircraftAgeOutLastResult',
  // #6800: lookup-only MQTT source retention sweep's last run (ms), written
  // only by lookupOnlyRetentionScheduler (PER_SOURCE_KEYS_NOT_POSTABLE).
  'lookupRetentionLastRunAt',
  // #5704: start times of recent aircraft position-request sequences (JSON
  // ms array), written only by aircraftPositionRequestService.
  'aircraftPositionRequestStarts',
  // #5723: per-path last-run times and the hourly count for scheduled
  // MeshCore traces (JSON), written only by tracePathScheduleService.
  'tracePathScheduleState',
  'statusMessageReapplyAfterReboot', // #5745
  'statusMessageLastVerified', // #5745: server-written, see PER_SOURCE_KEYS_NOT_POSTABLE
  // Per-sender last-alert times for MeshCore mention notifications (JSON),
  // written only by meshcoreMentionNotificationService.
  'meshcoreMentionNotifyState',
  // New-node alert gate state (learning window end, hourly counter), written only
  // by newNodeAlertGate.
  'newNodeAlertLearnUntil',
  'newNodeAlertRate',
  // Sign-flipped position correction (#5363), Settings -> Node Display.
  'signFlipCorrectionEnabled',
  'signFlipCorrectionRangeKm',
  'signFlipReferenceLatitude',
  'signFlipReferenceLongitude',
  // Auto-heap-management
  'autoHeapManagementEnabled',
  'autoHeapManagementThresholdBytes',
  // Auto-key-management (every key resolved per source since #6365)
  'autoKeyManagementEnabled',
  'autoKeyManagementIntervalMinutes',
  'autoKeyManagementMaxExchanges',
  'autoKeyManagementAutoPurge',
  'autoKeyManagementImmediatePurge',
  // Auto-ping
  'autoPingEnabled',
  'autoPingIntervalSeconds',
  'autoPingMaxPings',
  'autoPingTimeoutSeconds',
  // Auto-responder (the feature the screenshots in #2839 call "Automations")
  'autoResponderEnabled',
  'autoResponderSkipIncompleteNodes',
  'autoResponderRespondToAutomation',
  'autoResponderTriggers',
  // Auto-time-sync
  'autoTimeSyncEnabled',
  'autoTimeSyncIntervalMinutes',
  // Auto-welcome
  'autoWelcomeEnabled',
  'autoWelcomeMaxHops',
  'autoWelcomeMessage',
  'autoWelcomeTarget',
  'autoWelcomeWaitForName',
  'autoWelcomeDelay',
  // PKI direct-message decryption (issue #3441) — per source
  'pkiDmDecryptionEnabled',
  // MeshCore automatic-flood budget (#6748) — per source
  'meshcoreAutoFloodBudgetPerDay',
  'meshcoreAutoFloodSendTimes',
  // MeshCore discovery responder (be discoverable; see issue #1027)
  'meshcoreRespondToDiscovery',
  // MeshCore auto-acknowledge
  'meshcoreAutoFavoriteEnabled',
  'meshcoreAutoFavoriteIntervalHours',
  'meshcoreAutoFavoriteStaleHours',
  'meshcoreAutoFavoriteNodes',
  'meshcoreAutoWelcomeEnabled',
  'meshcoreAutoWelcomeMessage',
  'meshcoreAutoWelcomeTarget',
  'meshcoreAutoWelcomeWaitForName',
  'meshcoreAutoWelcomeMaxHops',
  'meshcoreAutoWelcomeDelaySeconds',
  'meshcoreAutoWelcomeMaxPerHour',
  'meshcoreAutoWelcomeWelcomed',
  'meshcoreAutoWelcomeSendTimes',
  'meshcoreAutoWelcomeChannelNames',
  'meshcoreAutoWelcomeAdvertEnabled',
  'meshcoreAutoWelcomeAdvertWaitSeconds',
  'meshcoreAutoWelcomeAdvertSendTimes',
  'meshcoreAutoAckEnabled',
  'meshcoreAutoAckRegex',
  'meshcoreAutoAckMessage',
  'meshcoreAutoAckChannels',
  'meshcoreAutoAckDirectMessages',
  'meshcoreAutoAckUseDM',
  'meshcoreAutoAckCooldownSeconds',
  'meshcoreAutoAckPreSendDelaySeconds',
  // Split a long reply into up to 3 sends instead of truncating it (#5564)
  'meshcoreAutoAckSplitLongMessages',
  'meshcoreAutoAckTestMessages',
  // Send channel acks under another name (#6937)
  'meshcoreAutoAckSenderName',
  // Per-sender ignore list for the MeshCore auto-responder (#4391)
  'meshcoreAutoAckIgnoredNodes',
  // MeshCore auto-announce
  'meshcoreAutoAnnounceEnabled',
  'meshcoreAutoAnnounceIntervalHours',
  'meshcoreAutoAnnounceMessage',
  'meshcoreAutoAnnounceChannelIndexes',
  // Split a long announce into up to 3 sends instead of truncating it (#6316)
  'meshcoreAutoAnnounceSplitLongMessages',
  'meshcoreAutoAnnounceOnStart',
  'meshcoreAutoAnnounceUseSchedule',
  'meshcoreAutoAnnounceSchedule',
  'meshcoreAutoAnnounceAdvertEnabled',
  'meshcoreAutoAnnounceAdvertDelaySeconds',
  // 'zero_hop' | 'flood'; absent = flood (pre-existing burst configs)
  'meshcoreAutoAnnounceAdvertMode',
  'meshcoreAutoAnnounceLastRunAt',
  'meshcoreAutoAnnounceSenderName',
  // Last flood advert sent from this source (ms). Server-managed floor for
  // automated flood adverts; see PER_SOURCE_KEYS_NOT_POSTABLE.
  'meshcoreLastFloodAdvertAt',
  // Last LXMF announce from a Reticulum source (ms, #6011). Server-managed: it
  // drives the Announce now cooldown and the periodic timer; see
  // PER_SOURCE_KEYS_NOT_POSTABLE.
  'reticulumLastAnnounceAt',
  // MeshCore auto-responder
  'meshcoreAutoResponderEnabled',
  'meshcoreAutoResponderTriggers',
  // MeshCore timer triggers
  'meshcoreTimerTriggers',
  // Message Forwarding rules (#5446) — per source, JSON array, both protocols.
  // Written ONLY by POST /api/sources/:id/forwarding (per-source `automation`
  // write), so it is deliberately absent from VALID_SETTINGS_KEYS and listed in
  // PER_SOURCE_KEYS_NOT_POSTABLE. The managers still re-validate on read.
  'forwardingRules',
  // Message Forwarding master switch (#5537) — per source, 'true'/'false',
  // absent = on. Written ONLY by PUT /api/sources/:id/forwarding/enabled and by
  // action.setSourceForwardingEnabled, so it is NOT_POSTABLE too.
  'forwardingEnabled',
  // MeshCore default region/scope (#3667) — per source (per node)
  'meshcoreDefaultScope',
  // MeshCore default path hash size (#4945) — per source (per node)
  'meshcoreDefaultPathHashSize',
  // P7a (#6254): Security tab dead-node threshold (days) — per source
  'securityDeadNodeDays',
  // MeshCore strict receive-only mode (#4547) — per source (#4547 §2.1)
  'meshcoreReceiveOnly',
  // MeshCore inbound reactions (#5759) — per source; unset reads as on
  'meshcoreReactionsInboundEnabled',
  // MeshCore outbound reactions (#5762) — per source; default in MESHCORE_REACTIONS_OUTBOUND_DEFAULT
  'meshcoreReactionsOutboundEnabled',
  // MeshCore sender-name override policy (#6282) — per source, JSON
  // {enabled, allowedNames[]}. Written ONLY by PUT
  // /api/sources/:id/meshcore/config/sender-names (per-source `configuration`
  // write, audited), so it is NOT_POSTABLE and kept out of the public GET.
  'meshcoreSenderNameOverride',
  // MeshCore Required Repeater (#6178) — per source (full repeater public key)
  'meshcoreRequiredRepeater',
  // MeshCore Required Repeaters list + mode (#6193) — per source
  'meshcoreRequiredRepeaters',
  'meshcoreRequiredRepeaterMode',
  'meshcoreAutoResendEnabled',
  // Node Display (#4412 / per-source node display epic). All ten keys in the
  // Settings → Node Display section are per-source as of Phase 1; Phase 2 converts
  // the server reads to getSettingForSource(). `localStatsIntervalMinutes` is
  // already listed under "Misc per-source" below — do not duplicate it.
  'maxNodeAgeHours',
  // #5728 — standalone per-source Node Details page age cutoff (defaults to
  // maxNodeAgeHours when unstored), outside the frozen ten migration-131 keys.
  'nodeDetailsMaxAgeHours',
  // #4899 — standalone per-source Infrastructure age cutoff (advType 2/3),
  // NOT one of the frozen ten Node Display keys / migration-131 seed.
  'maxInfraNodeAgeHours',
  // #5376 — per-source TX-target window used when maxNodeAgeHours is 0
  // ("unlimited"); bounds auto-traceroute / remote-admin / remote LocalStats.
  'txTargetMaxAgeHoursWhenUnlimited',
  'inactiveNodeThresholdHours',
  'inactiveNodeCheckIntervalMinutes',
  'inactiveNodeCooldownHours',
  'nodeHopsCalculation',
  'hideIncompleteNodes',
  'nodeDimmingEnabled',
  'nodeDimmingStartHours',
  'nodeDimmingMinOpacity',
  // Misc per-source
  // NOTE: `externalUrl` was listed here until #4437. It never had a per-source
  // reader, and now has an explicitly global one (`securityDigestService.ts`
  // reads it via `getSetting`). It lives in GLOBAL_ONLY_SETTINGS_KEYS instead,
  // so a per-source POST is dropped with a warning rather than stored where
  // nothing will ever read it. Migration 050's frozen copy still lists it —
  // that list is deliberately frozen history and must not be edited (#4419).
  'geofenceTriggers',
  'lastAnnouncementTime',
  'localNodeNum',
  'localStatsIntervalMinutes',
  'timerTriggers',
  'transportTrafficCheckpoint',
  // Remote admin
  'remoteAdminScannerIntervalMinutes',
  'remoteAdminScheduleEnabled',
  'remoteAdminScheduleEnd',
  'remoteAdminScheduleStart',
  // Security digest
  'securityDigestAppriseUrl',
  'securityDigestFormat',
  'securityDigestReportType',
  'securityDigestSuppressEmpty',
  // Traceroute scheduler / filters
  'tracerouteIntervalMinutes',
  'tracerouteScheduleEnabled',
  'tracerouteScheduleEnd',
  'tracerouteScheduleStart',
  'tracerouteEventDrivenEnabled',
  'tracerouteEventDrivenCooldownHours',
  'tracerouteDailyCap',
  // 'auto' or the slot (0-7) traceroutes go out on (#6954) — per source
  'tracerouteChannel',
  'tracerouteNodeFilterEnabled',
  'tracerouteFilterChannels',
  'tracerouteFilterRoles',
  'tracerouteFilterHwModels',
  'tracerouteFilterNameRegex',
  'tracerouteFilterNodesEnabled',
  'tracerouteFilterChannelsEnabled',
  'tracerouteFilterRolesEnabled',
  'tracerouteFilterHwModelsEnabled',
  'tracerouteFilterRegexEnabled',
  // Per-filter combine mode ('or' | 'and') — #5230. Absent/invalid reads as
  // 'or', which is the behaviour every install had before the setting existed.
  'tracerouteFilterNodesMode',
  'tracerouteFilterChannelsMode',
  'tracerouteFilterRolesMode',
  'tracerouteFilterHwModelsMode',
  'tracerouteFilterRegexMode',
  'tracerouteExpirationHours',
  'tracerouteSortByHops',
  'tracerouteFilterLastHeardEnabled',
  'tracerouteFilterLastHeardHours',
  'tracerouteFilterHopsEnabled',
  'tracerouteFilterHopsMin',
  'tracerouteFilterHopsMax',
  // Remote LocalStats automation (issue #3398)
  'remoteLocalStatsIntervalMinutes',
  'remoteLocalStatsScheduleEnabled',
  'remoteLocalStatsScheduleStart',
  'remoteLocalStatsScheduleEnd',
  'remoteLocalStatsFilterEnabled',
  'remoteLocalStatsFilterNodes',
  'remoteLocalStatsFilterNodesEnabled',
  'remoteLocalStatsFilterRoles',
  'remoteLocalStatsFilterRolesEnabled',
  'remoteLocalStatsFilterFavoriteEnabled',
  'remoteLocalStatsFilterNameRegex',
  'remoteLocalStatsFilterRegexEnabled',
  'remoteLocalStatsFilterLastHeardEnabled',
  'remoteLocalStatsFilterLastHeardHours',
  // Scheduled-telemetry retry burst + cooldown (#6033). Per-source, POSTable,
  // shared by the MeshCore remote-telemetry scheduler and the Meshtastic
  // remote-LocalStats scheduler (each reads them for its own source).
  'telemetryRetryDelaySeconds',
  'telemetryRetryMaxAttempts',
  'telemetryRetryCooldownMinutes',
  // Server-managed Meshtastic remote-LocalStats retry/cooldown state (#6033).
  // JSON map keyed by nodeNum, written ONLY by meshtasticManager — see
  // PER_SOURCE_KEYS_NOT_POSTABLE.
  'remoteLocalStatsRetryState',
  // Server-managed time of the last auto traceroute (epoch ms), written ONLY
  // by meshtasticManager — see PER_SOURCE_KEYS_NOT_POSTABLE.
  'autoTracerouteLastSentAt',
  // Server-managed time of the last remote LocalStats request (epoch ms),
  // written ONLY by meshtasticManager — see PER_SOURCE_KEYS_NOT_POSTABLE.
  'remoteLocalStatsLastSentAt',
  // Server-managed time of the last completed auto-delete-by-distance cycle
  // (epoch ms), written ONLY by autoDeleteByDistanceService — see
  // PER_SOURCE_KEYS_NOT_POSTABLE.
  'autoDeleteByDistanceLastRunAt',
  // Coverage Report MQTT gateway-reception recording (#5277 P2). Per-source,
  // MQTT sources only, default off. Read via coverageMqttSettings.ts.
  'coverage_mqtt_enabled',
  // #5156: anonymous-viewer filter for nodes that declined ok_to_mqtt.
  // Per-source, POSTable, default off. Read via mqttConsentVisibility.ts.
  'anonHideMqttNoConsent',
  // #4305: MQTT-native send. Per-source, MQTT sources only, default off.
  // Written only by PUT /api/sources/:id/mqtt/native (see
  // PER_SOURCE_KEYS_NOT_POSTABLE); read via services/mqttNative/mqttNativeConfig.ts.
  'mqttNativeSendEnabled',
  'mqttNativeHopLimit',
  'mqttNativeMaxPerMinute',
  'mqttNativeMaxPerHour',
  'mqttNativeLongName',
  'mqttNativeShortName',
  'mqttNativeRootTopic',
  'mqttNativeAnnounceChannelId',
] as const;

export type PerSourceSettingKey = typeof PER_SOURCE_SETTINGS_KEYS[number];

/**
 * Settings that are meaningless inside a `source:{id}:` namespace. Dropped (and
 * reported as `ignoredKeys`) by POST /api/settings?sourceId= so a global-only key
 * cannot be written where nothing will ever read it.
 *
 * DENY-LIST, deliberately (see PER_SOURCE_NODE_DISPLAY_PHASE1_SPEC §2.2): the
 * per-source filter is VALID_SETTINGS_KEYS minus this set. A key that belongs here
 * but is missing costs one junk row nobody reads; an over-eager entry silently
 * stops a user setting from persisting. The asymmetry is why this is a deny-list.
 *
 * TWO TESTS BOTH MUST PASS BEFORE ADDING A KEY:
 *   1. No server code reads it per-source — grep for getSettingForSource /
 *      getSettingForSourceSync / getSourceSettings with that key.
 *   2. No frontend code POSTs it to /api/settings with a ?sourceId= query — grep
 *      src/components, src/pages, src/hooks, src/contexts. This is the test that
 *      catches the Dashboard/useFavorites class of key (#4412 Phase 1 audit).
 * If you cannot satisfy BOTH, leave the key out. Omission is safe; a wrong entry
 * is silent data loss.
 */
export const GLOBAL_ONLY_SETTINGS_KEYS = new Set<string>([
  // #6365: install-wide layout defaults; only ever read globally.
  'defaultLayout',
  'offerWorkspaceBanner',
  // One origin per install, read via getSetting by securityDigestService (#4437).
  // getSettingForSource does NOT fall back to the global row (removed in
  // #2839/#2840), so a per-source value here would be stored and never read.
  'externalUrl',
  // Deployment-wide Carto basemap API key (#4934). One key per install, applied
  // to Carto tiles for every client incl. anonymous embed viewers. It is a
  // publishable, domain-restricted token (NOT a secret) so it is deliberately
  // absent from SECRET_SETTINGS_KEYS — clients must receive it.
  'cartoApiKey',
  // Documented "global" in this file's own inline comments:
  'pkiDmDecryptionGloballyEnabled',         // :82 master switch, gates every source
  // Reliable PKI default (#5691). A source overrides it with reliablePkiSourceMode,
  // so a per-source copy of this key would be stored and never read.
  'reliablePkiMode',
  'position_estimation_enabled',            // :141 global batch job (#3271)
  'position_estimation_frequency_hours',    // :141
  'position_estimation_lookback_hours',     // :141
  'position_estimation_max_uncertainty_km', // :145
  'autoEnrichmentEnabled',                  // global scheduler (#5287)
  'autoEnrichmentScheduleType',             // "
  'autoEnrichmentIntervalMinutes',          // "
  'autoEnrichmentCron',                     // "
  'autoEnrichmentPushToNodeDb',             // "
  'meshwarsEnabled',                        // global forwarder
  'meshwarsSourceId',                       // "
  'meshwarsBaseUrl',                        // "
  'meshwars_api_token',                     // "
  'mesh_issues_enabled',                    // global batch job (#4964)
  'mesh_issues_frequency_hours',            // "
  'mesh_issues_lookback_hours',             // "
  'mesh_issues_pair_bucket_hours',          // "
  'mesh_issues_last_run',                   // "
  'mesh_issues_tier_a_enabled',             // global batch job (#4964 Phase 3)
  'mesh_issues_tier_b_enabled',             // "
  'mesh_issues_tier_c_enabled',             // "
  'mesh_issues_b7_enabled',                 // "
  'mesh_issues_air_util_tx_pct',            // "
  'mesh_issues_channel_util_pct',           // "
  'mesh_issues_mobile_span_meters',         // "
  'mesh_issues_snr_asymmetry_db',           // "
  'mesh_issues_over_broadcast_seconds',     // "
  'mesh_issues_auto_close_runs',            // global batch job (#4964 post-epic follow-up)
  'mesh_issues_stale_hours_meshtastic',     // global batch job (#6279 node health)
  'mesh_issues_stale_hours_meshcore',       // "
  'mesh_issues_low_battery_pct',            // "
  'mesh_issues_low_battery_mv',             // "
  'mesh_issues_disabled_rules',             // global batch job (#4964 report reorg)
  'mesh_issues_last_run_summary',           // "
  'linkPreviewsEnabled',                    // :175 global privacy toggle (#3416)
  'discardInvalidPositions',                // :178 global ingest gate
  'noIndexEnabled',                         // :184 global robots gate (#4202)
  'publicInstanceModeEnabled',              // global public-instance mode (#5156)
  'publicInstanceHideLongNames',            // global public-instance mode (#5156)
  'publicInstanceHidePublicKeys',           // global public-instance mode (#5156)
  'publicInstanceRoundTimestamps',          // global public-instance mode (#5156)
  'publicInstanceHideMessageText',          // global public-instance mode (#5156)
  'allowAnonymousSend',                     // global anonymous-send opt-in (#6499)
  'nodeNameSanitizeEnabled',                // global ingest rewrite (#6382)
  'nodeNameSanitizeBuiltins',               // "
  'nodeNameSanitizeCustomPatterns',         // "
  'nodeNameSanitizePlaceholder',            // "
  'privacyPolicyUrl',                       // global disclosure link (#5156)
  'termsOfServiceUrl',                      // "
  'contactUrl',                             // "
  'meshcoreChannelRetryEnabled',            // :189 global opt-in (#3979)
  'meshcoreReactionsAckOnReceive',          // global opt-in: Auto-Ack may answer reactions (#5759)
  'meshcoreCrossSourceHopResolution',       // global opt-in: cross-source hop names (#5909)
  'meshcoreCliTimeoutSeconds',              // :195 global CLI reply timeout (#4027)
  'adminRetryAttempts',                     // :201 global admin retry count (#4487)
  'elevationEnabled',                       // :305 "Global (not per-source)" (#4111)
  'elevationSourceUrl',                     // :305, also SECRET_SETTINGS_KEYS
  'ductingOverlayEnabled',                  // global outbound service (#5734), read via getSetting
  'mqttRootDirectoryRefreshEnabled',        // global outbound service (#6337), read via getSetting
  'defaultMeshtasticSourceId',              // one install-wide default source (#5245), read via getSetting
  'adsbMatchEnabled',                       // global outbound service (#5374), read via getSetting
  'adsbFeed',                               // "
  'adsb_api_token',                         // ", secret via the _token pattern
  'adsb_opensky_client_id',                 // " (#5877), secret via SECRET_SETTINGS_KEYS
  'adsb_opensky_client_secret',             // " (#5877), secret via the _secret pattern
  // Solar Monitoring (#6258 D5, #6523): read via bare getSetting by
  // openMeteoSolarService, which covers every source's nodes; edited in
  // Global Settings only. Grid size in degrees, refresh in hours; the API key
  // (paid plans only, blank = free tier) is server-only via the `_token` suffix.
  'solarMonitoringEnabled',
  'solarMonitoringGridSize',
  'solarMonitoringRefreshHours',
  'solar_open_meteo_api_token',
  // Global singletons driven only by the global POST branch:
  'cotFeedEnabled',                         // settingsRoutes.ts:900-911 — "global singleton"
  'cotFeedPort',                            // "
  'customTilesets',                         // :725-728 refreshTileHostnameCache (global CSP cache)
  'analyticsProvider',                      // :730-733 invalidateHtmlCache (global HTML)
  'analyticsConfig',                        // "
  'appriseApiServerUrl',                    // :632-647 "(global; #3012)"
  // Global retention sweep (#5277), read via getSettingAsync by
  // coverageRetentionService — no per-source variant to read.
  'coverage_retention_days',
  // #6829: one purge window per install; the purge reads the bare key.
  'telemetryRetentionDays',
  // Global retention sweep (#6210), read via getSettingAsync by
  // directRfContactsRetentionService.
  'direct_rf_contacts_retention_days',
  // User-interface preferences (#5558). SettingsTab saves them only on the
  // unscoped POST (they live in GLOBAL_SETTINGS_SECTIONS: appearance, units,
  // sorting) and the server reads them only via getSetting. A source copy used
  // to win on the sourced GET, so per-source pages showed one theme while the
  // landing page and Global Settings showed another. The sourced GET now
  // ignores source copies of every key in this set, and migration 189 removed
  // the stale rows (its key list is frozen; do not import this set there).
  'theme',
  'appearanceMode',
  'darkTheme',
  'lightTheme',
  'iconStyle',
  'mapPinStyle',
  'mapPinColorMode',
  'nodeListStyle',
  'defaultLandingPage',
  'temperatureUnit',
  'distanceUnit',
  'timeFormat',
  'dateFormat',
  // #7019: one zone for every source's schedules; read via getSetting only.
  'scheduleTimezone',
  'preferredSortField',
  'preferredSortDirection',
  'preferredDashboardSortOption',
  // Translation settings (global provider and default config). Per-provider
  // fields come from the provider descriptors (#5518).
  'translationEnabled',
  'translationProvider',
  'translationDefaultLanguage',
  'translationDefaultOutgoingLanguage',
  ...TRANSLATION_PROVIDER_SETTING_KEYS,
  // Virtual Node message replay (#6160). One switch + one exclude list for the
  // install, read by the VirtualNodeServer via getSetting — no per-source
  // variant to read, so a source copy would be stored and never used.
  'virtualNodeReplayEnabled',
  'virtualNodeReplayExcludeIps',
  // AI channel summaries (#6566): one endpoint for the install.
  'aiSummaryBaseUrl',
  'aiSummaryModel',
  'ai_summary_api_token',
]);

/**
 * PER_SOURCE_SETTINGS_KEYS entries that intentionally are NOT in
 * VALID_SETTINGS_KEYS, because they are written exclusively by a dedicated route
 * or by the server itself — never through POST /api/settings.
 *
 * This set exists so `settings.allowlist.test.ts` can assert EXACT equality
 * rather than a vacuous subset check: adding a per-source key that is missing
 * from VALID_SETTINGS_KEYS fails the build unless you consciously classify it
 * here, and a key that later gains a POST path fails until it is removed.
 *
 * Each entry MUST carry a comment naming the route/service that writes it.
 */
export const PER_SOURCE_KEYS_NOT_POSTABLE = new Set<string>([
  // ── Written by a dedicated route ────────────────────────────────────────
  // POST /api/settings/timesync → databaseService.setTimeSyncFilterSettingsAsync
  // (settingsRoutes.ts:1554; setters at services/database.ts:4699,4707)
  'autoTimeSyncEnabled',
  'autoTimeSyncIntervalMinutes',
  // POST /api/settings/traceroute-nodes → setTracerouteFilterSettingsAsync
  // (settingsRoutes.ts:1321; setters at services/database.ts:2358-2571, 2665)
  'tracerouteNodeFilterEnabled',
  'tracerouteFilterChannels',
  'tracerouteFilterRoles',
  'tracerouteFilterHwModels',
  'tracerouteFilterNameRegex',
  'tracerouteFilterNodesEnabled',
  'tracerouteFilterChannelsEnabled',
  'tracerouteFilterRolesEnabled',
  'tracerouteFilterHwModelsEnabled',
  'tracerouteFilterRegexEnabled',
  // Per-filter combine mode ('or' | 'and') — #5230. Absent/invalid reads as
  // 'or', which is the behaviour every install had before the setting existed.
  'tracerouteFilterNodesMode',
  'tracerouteFilterChannelsMode',
  'tracerouteFilterRolesMode',
  'tracerouteFilterHwModelsMode',
  'tracerouteFilterRegexMode',
  'tracerouteExpirationHours',
  'tracerouteSortByHops',
  // ── Server-managed bookkeeping, never user-set ──────────────────────────
  'autoFavoriteNodes',      // favoritesService.ts:301,342,419; nodesRoutes.ts:443,569
  'lastAnnouncementTime',   // announceRoutes.ts:15,17; autoAnnounceService.ts:242,244
  'localNodeNum',           // meshtasticManager.ts:4688,4748
  'transportTrafficCheckpoint', // transportTrafficService.ts checkpointAll/restoreAndRecover (#5101 P3 WP3)
  'meshcoreLastFloodAdvertAt', // meshcoreManager.ts recordFloodAdvert (automated flood-advert floor)
  'meshcoreAutoFloodSendTimes', // meshcoreAutoFloodBudget.ts claimAutoFloodSlot (#6748; persisted rolling 24 h flood budget, so a restart or save cannot reset it)
  'reticulumLastAnnounceAt', // reticulumManager.ts recordAnnounce (#6011; announce cooldown + periodic timer, persisted so a restart or save cannot reset them)
  'autoFavoriteAircraftStrikes', // favoritesService.ts autoFavoriteSweep (#5364/#5365 D19 two-strike rule)
  'aircraftAgeOutLastRunAt',  // aircraftAgeOutService.ts runSweep (#5364/#5365 Phase 2; persisted so a restart is not a run)
  'lookupRetentionLastRunAt',  // lookupOnlyRetentionScheduler.ts sweepSource (#6800; persisted so a restart or save is not a run)
  'aircraftPositionRequestStarts',  // aircraftPositionRequestService.ts (#5704; persisted hourly cap, so a restart or save cannot reset it)
  'statusMessageLastVerified',  // deviceAdminService.ts rememberVerifiedStatusMessage (#5745; last Status Message a read-back confirmed on the node)
  'tracePathScheduleState',  // tracePathScheduleService.ts (#5723; persisted per-path intervals and hourly cap)
  'meshcoreMentionNotifyState',  // meshcoreMentionNotificationService.ts (persisted per-sender mention cooldown, never client-writable)
  'newNodeAlertLearnUntil',  // newNodeAlertGate.ts (#6306; persisted learning-window end, only a purge re-arms it)
  'newNodeAlertRate',  // newNodeAlertGate.ts (#6306; persisted hourly alert counter, so a restart or save cannot reopen the hour)
  'remoteLocalStatsRetryState',  // meshtasticManager.ts remote-LocalStats scheduler (#6033; persisted per-node miss counter + cooldown, so a restart/save cannot re-arm or clear it)
  'autoTracerouteLastSentAt',  // meshtasticManager.ts auto-traceroute scheduler (persisted last send, so a restart/save cannot send before last + interval)
  'remoteLocalStatsLastSentAt',  // meshtasticManager.ts remote-LocalStats scheduler (persisted last send, so a restart/save cannot send before last + interval)
  'autoDeleteByDistanceLastRunAt',  // autoDeleteByDistanceService.ts runDeleteCycle (#6365; persisted last run, so a restart/save cannot run before last + interval)
  'aircraftAgeOutLastResult', // aircraftAgeOutService.ts runSweep (#5364/#5365 Phase 2; JSON counts for the settings status line)
  // POST /api/sources/:id/forwarding (forwardingRoutes.ts, #5446) — gated on
  // per-source `automation` write, so the generic `settings` POST must not
  // reach it.
  'forwardingRules',
  // PUT /api/sources/:id/forwarding/enabled (#5537) — same gate as the rules.
  'forwardingEnabled',
  // PUT /api/sources/:id/meshcore/config/sender-names (#6282): the per-source
  // sender-name allowlist. A generic POST must not be able to widen it.
  'meshcoreSenderNameOverride',
  // PUT /api/sources/:id/mqtt/native (mqttNativeRoutes.ts, #4305) — gated on
  // `sources:write`. The route clamps hop limit to 0-7 and the send caps to
  // at most 6/min and 60/h; a generic POST must not be able to raise them or
  // turn the transmit path on.
  'mqttNativeSendEnabled',
  'mqttNativeHopLimit',
  'mqttNativeMaxPerMinute',
  'mqttNativeMaxPerHour',
  'mqttNativeLongName',
  'mqttNativeShortName',
  'mqttNativeRootTopic',
  'mqttNativeAnnounceChannelId',
]);

/**
 * Settings keys whose values are secret and must never be returned to
 * non-admin callers from `GET /api/settings`. The plain VAPID public key
 * is intentionally NOT included — browsers need it to subscribe.
 *
 * Auto-generated VAPID material lives under `vapid_*` keys (see
 * `pushNotificationService`). Other historical keys live alongside the
 * regular allowlist (e.g. `securityDigestAppriseUrl`, `analyticsConfig`).
 */
export const SECRET_SETTINGS_KEYS = new Set<string>([
  'vapid_private_key',
  'securityDigestAppriseUrl',
  'analyticsConfig',
  // May embed an API key; server-only (all elevation fetches are
  // server-proxied, so no frontend consumer ever needs the raw URL).
  'elevationSourceUrl',
  // OpenSky client id (#5877). Not secret alone, but half of a credential
  // pair; the secret half is caught by the `_secret` suffix.
  'adsb_opensky_client_id',
  // Walkabout host GPS (#6604): a per-source host:port or device path. Not a
  // credential, but it maps the host; written only by the admin-only
  // /walkabout/host-gps route (not in VALID_SETTINGS_KEYS, so the generic
  // settings POST cannot write it).
  'walkaboutHostGps',
  // One API key per translation provider (#5518): every `kind: 'secret'`
  // field in the provider descriptors.
  ...TRANSLATION_PROVIDER_SECRET_SETTING_KEYS,
  // Message Forwarding rules (#5446). Not a secret, but readable only with
  // per-source `automation` read via GET /api/sources/:id/forwarding. The
  // generic GET /api/settings is public (optionalAuth), so keep the rules out
  // of it for non-admins; admins already hold every permission.
  'forwardingRules',
  // Forwarding master switch (#5537) — same reasoning as the rules.
  'forwardingEnabled',
  // Sender-name allowlist (#6282): the names a source may post as. Readable
  // only through the dedicated per-source `configuration` route.
  'meshcoreSenderNameOverride',
  // CoreScope URL (#7015): per source, and may name a private host. Read and
  // written only by the `/meshcore/corescope` route, for `settings:write`. Not
  // in VALID_SETTINGS_KEYS, so the generic settings POST cannot write it.
  'meshcore_corescope_url',
  // Default Meshtastic source (#5245). Not a secret, but it names a source a
  // non-admin viewer may not be able to read, and only admins can change it.
  'defaultMeshtasticSourceId',
]);

/**
 * Settings only an admin may write. A non-admin `settings:write` save drops
 * them (the same way it drops secret keys), so a Settings page save by a
 * non-admin carries the stored value through untouched.
 *
 * `ductingOverlayEnabled` (#5734): turning it on lets every map viewer make
 * the server contact NOAA, so the maintainer reserved it for admins.
 */
export const ADMIN_ONLY_SETTINGS_KEYS = new Set<string>([
  // #6365: writes only; reads stay open so the layout gate can resolve them.
  'defaultLayout',
  'offerWorkspaceBanner',
  'ductingOverlayEnabled',
  // #6337: turning it on lets any finder user make the server contact
  // api.meshtastic.org.
  'mqttRootDirectoryRefreshEnabled',
  // #5245: picks the radio every source-less send goes out on.
  'defaultMeshtasticSourceId',
  // #6064: the analytics provider + config inject a <script> into the HTML
  // <head> served to EVERY visitor, and the `custom` provider is intentional
  // arbitrary-script injection. The Settings UI already gates this section on
  // isAdmin; without this the server let any `settings:write` grantee (not just
  // an admin) POST a stored XSS that runs in an admin's browser — a privilege
  // escalation. Restricting the write to admins matches the UI and closes it.
  'analyticsProvider',
  'analyticsConfig',
  // MeshWars forwarder: sends the radio's position to a third-party server.
  'meshwarsEnabled',
  // #6523: solar monitoring sends every active node's rounded position to
  // Open-Meteo; grid and refresh set how many calls that costs.
  'solarMonitoringEnabled',
  'solarMonitoringGridSize',
  'solarMonitoringRefreshHours',
  'solar_open_meteo_api_token',
  'meshwarsSourceId',
  'meshwarsBaseUrl',
  'meshwars_api_token',
  // #6382: rewrites every stored node name; the Settings UI is admin-only too.
  'nodeNameSanitizeEnabled',
  'nodeNameSanitizeBuiltins',
  'nodeNameSanitizeCustomPatterns',
  'nodeNameSanitizePlaceholder',
  // #6566: the server sends channel messages to this endpoint.
  'aiSummaryBaseUrl',
  'aiSummaryModel',
  'ai_summary_api_token',
  // #6647: the one-click script update installs code from these URLs. The
  // dedicated PUT /scripts/:filename/source route is admin-only; this closes
  // the same write through the generic settings POST.
  'scriptUpdateSources',
  // #6647: database maintenance is global. It purges every source's rows and
  // the audit log, so a single-source operator must not set the schedule or
  // the retention windows.
  'maintenanceEnabled',
  'maintenanceTime',
  'messageRetentionDays',
  'tracerouteRetentionDays',
  'routeSegmentRetentionDays',
  'neighborInfoRetentionDays',
  'auditLogRetentionDays',
  'meshcoreCliHistoryRetentionDays',
  // #6647 follow-up: the packet-log, ok_to_mqtt violation and MeshCore trail
  // sweeps read these bare keys and trim every source's rows. (The coverage
  // and direct-RF windows are in GLOBAL_ONLY_SETTINGS_KEYS, which already
  // drops them from a non-admin save.)
  'packet_log_max_count',
  'packet_log_max_age_hours',
  'mqtt_packet_log_max_count',
  'mqtt_packet_log_max_age_hours',
  'mqtt_oktomqtt_violation_retention_days',
  'mqtt_oktomqtt_violation_max_count',
  'meshcore_packet_log_max_count',
  'meshcore_mqtt_packet_log_max_count',
  'meshcore_packet_log_max_age_hours',
  'meshcore_position_history_retention_days',
]);

/**
 * Per-source keys that `GET /api/settings?sourceId=X` never back-fills from
 * the global row. The server reads each of them from the source's own row
 * only, with no global fallback, so a back-filled global value would show a
 * setting the source does not use. They come back only when the source has
 * its own row.
 *
 * - The Settings tab per-source keys (#4412 Phase 3 D5, #5376).
 * - The remote admin scanner keys (#6365): applyManagerSettings reads them
 *   per source, so a back-filled interval showed the scanner on while it was
 *   off, and saving the section wrote it back and started probes.
 */
export const NO_GLOBAL_BACKFILL_SETTINGS_KEYS = new Set<string>([
  ...SETTINGS_TAB_PER_SOURCE_KEYS,
  'remoteAdminScannerIntervalMinutes',
  'remoteAdminScannerExpirationHours',
]);

/**
 * Per-source keys that `GET /api/settings?sourceId=X` merges for a caller
 * WITHOUT `settings:read` on X (#6647). Such a caller gets the global map with
 * only these source rows on top. They are the display preferences the map,
 * node list, dashboard and message views read for any viewer of the source;
 * automation config (trigger URLs, script args, auto-ack text, ...) stays
 * behind `settings:read`. A key missing here falls back to its global value
 * for such a viewer, so add new viewer-facing per-source keys here.
 */
export const VIEWER_PER_SOURCE_SETTINGS_KEYS = new Set<string>([
  ...SETTINGS_TAB_PER_SOURCE_KEYS,
  // Map preferences read by SettingsContext. (Global-only UI prefs such as
  // units and theme never come from a source row, so they are not listed.)
  'defaultMapCenterLat',
  'defaultMapCenterLon',
  'defaultMapCenterZoom',
  'mapCenterTargetZoom',
  'mapClusteringEnabled',
  'mapZoomGateThreshold',
  'mapTileset',
  'mapTilesetDark',
  'mapTilesetLight',
  'neighborInfoMinZoom',
  'positionHistoryLineStyle',
  'telemetryVisualizationHours',
  'favoriteTelemetryStorageDays',
  // Dashboard layout (useDashboardData / useFavorites).
  'telemetryFavorites',
  'telemetryCustomOrder',
  'dashboardWidgets',
  'dashboardChartYRange',
  'dashboardSolarVisibility',
  // Walkabout hex-map colour bands (useWalkaboutSnrBands).
  'walkaboutSnrBands',
  // MeshCore "heard by" resend hint in the channel and DM views.
  'meshcoreRequiredRepeaters',
  'meshcoreRequiredRepeaterMode',
  'meshcoreRequiredRepeater',
]);

/**
 * Tail-pattern denylist used in addition to the explicit set above so that
 * future secret-bearing keys are stripped by default. Anything matching
 * `*_private_key`, `*_secret`, or `*_token` (case-insensitive) is dropped.
 */
export const SECRET_SETTINGS_KEY_PATTERN = /(_private_key|_secret|_token)$/i;

/** True for a key `stripSecretSettings` hides from non-admins. */
export function isSecretSettingKey(key: string): boolean {
  return SECRET_SETTINGS_KEYS.has(key) || SECRET_SETTINGS_KEY_PATTERN.test(key);
}

/**
 * Strip secret-bearing keys from a settings map. Admins receive the
 * unmodified map; everyone else (including unauthenticated callers) gets
 * the secret keys removed.
 */
export function stripSecretSettings<T extends Record<string, unknown>>(
  settings: T,
  isAdmin: boolean
): Partial<T> {
  if (isAdmin) return settings;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (isSecretSettingKey(k)) continue;
    out[k] = v;
  }
  return out as Partial<T>;
}

/** P7a (#6254): allowed range for the per-source `securityDeadNodeDays` setting (whole days). */
export const SECURITY_DEAD_NODE_DAYS_RANGE = { min: 1, max: 365 } as const;

/** P7a (#6254): protocol defaults for `securityDeadNodeDays`. Applied by the reader, never stored. */
export const SECURITY_DEAD_NODE_DAYS_DEFAULTS = { meshtastic: 7, meshcore: 14 } as const;

/** True when `raw` is a whole number of days inside {@link SECURITY_DEAD_NODE_DAYS_RANGE}. */
export function isValidSecurityDeadNodeDays(raw: unknown): boolean {
  const s = typeof raw === 'number' ? String(raw) : raw;
  if (typeof s !== 'string' || !/^\d+$/.test(s.trim())) return false;
  const n = Number(s);
  return n >= SECURITY_DEAD_NODE_DAYS_RANGE.min && n <= SECURITY_DEAD_NODE_DAYS_RANGE.max;
}

/**
 * Resolve the effective dead-node threshold in days from the stored per-source
 * value (null/unset/invalid falls back to the protocol default).
 */
export function resolveSecurityDeadNodeDays(raw: string | null | undefined, isMeshCore: boolean): number {
  if (raw != null && isValidSecurityDeadNodeDays(raw)) return Number(String(raw).trim());
  return isMeshCore ? SECURITY_DEAD_NODE_DAYS_DEFAULTS.meshcore : SECURITY_DEAD_NODE_DAYS_DEFAULTS.meshtastic;
}
