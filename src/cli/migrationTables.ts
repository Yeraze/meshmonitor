/**
 * Table lists for the SQLite → PostgreSQL/MySQL migration CLI (migrate-db.ts).
 *
 * Extracted into a standalone module so migrationTables.test.ts can assert
 * these stay in sync with the Drizzle schema (issue #3337: TABLE_ORDER had
 * drifted — six 4.x tables were missing and one stale entry remained).
 */

// Table migration order (respects foreign key dependencies)
// Tables not in this list will be migrated at the end
export const TABLE_ORDER = [
  // 4.0 multi-source: sources MUST come first — every other data table either
  // FKs to it or carries a sourceId backfilled from the default source seeded
  // immediately after this table is migrated.
  'sources',
  // Core tables (no dependencies)
  'nodes',
  'channels',
  'settings',
  // Tables with node dependencies
  'messages',
  'telemetry',
  'neighbor_info',
  'traceroutes',
  'route_segments',
  // 4.0: ignored_nodes is per-source but has no FK to users.
  'ignored_nodes',
  // 4.x per-source data tables (no FK to users)
  'waypoints',
  'embed_profiles',
  'geofence_cooldowns',
  // MeshCore tables — nodes must precede messages/neighbors/packet log
  'meshcore_nodes',
  'meshcore_messages',
  'meshcore_neighbor_info',
  'meshcore_packet_log',
  'meshcore_position_history',
  'meshcore_heard_repeaters',
  // 4816 Phase 3: per-source message delivery event timeline, keyed by
  // (sourceId, messageId) with no FK. Migrated so timelines survive a backend
  // move (protocol-neutral: covers both Meshtastic and MeshCore messages).
  'message_events',
  // 5520: translation cache (global, hashed text) + per-source message links.
  // No FK either way; links only point at cache rows by key.
  'translation_cache',
  'message_translations',
  // 4816 Phase 4 WP1: Meshtastic Heard-By — repeaters that re-flooded our own
  // outgoing channel packet, keyed by (sourceId, messageId, relayByte).
  'meshtastic_heard_repeaters',
  // Auth tables (must come before channel_database — channel_database
  // FKs to users for createdBy and channel_database_permissions FKs to users
  // for userId/grantedBy).
  'users',
  'user_preferences',
  'permissions',
  'sessions',
  'audit_log',
  'api_tokens',
  'user_passkeys', // #5841, FK to users
  // 4.0 per-source tables that depend on users
  'channel_database',
  'channel_database_permissions',
  // Notification tables
  'push_subscriptions',
  'user_notification_preferences',
  // #4750: waypoint alert dedupe ledger. No FKs (userId is a plain int), so
  // its position here is only for readability.
  'waypoint_notifications',
  // Misc tables
  'read_messages',
  // 4607: per-user MeshCore last-read watermarks. No FKs (userId is a plain
  // int with 0 for anonymous), so ordering here is only for readability.
  'conversation_read_state',
  'news_cache',
  // user_news_status FKs to users (already migrated above)
  'user_news_status',
  'packet_log',
  // 4124: MQTT packet monitor reception log (per-gateway rows; sourceId, no FKs)
  'mqtt_packet_log',
  // 5277 P1: Coverage Report RF-reception log (per-path rows; sourceId, no FKs).
  // Ephemeral/regenerable like mqtt_packet_log above (not in BACKUP_TABLES,
  // per COVERAGE_P1_SPEC.md Decision D9), but migrated rather than skipped so
  // a backend move doesn't silently blank out an in-progress survey.
  'coverage_receptions',
  // 5891 P3: imported-file batches (per-source, no FKs, UUID PK).
  'coverage_imports',
  'coverage_walkabout_sessions',
  'coverage_walkabout_samples',
  'coverage_walkabout_receptions',
  // 5561: hourly cross-source "heard here" link aggregates (txSourceId +
  // rxSourceId, no single sourceId, no FKs). Regenerable, but migrated like
  // coverage_receptions so a backend move keeps the map edges.
  'cross_source_links',
  // 6210: daily per-source direct RF contact rollup (sourceId, no FKs).
  // Long-retention history the report reads, so migrate it with the data.
  'direct_rf_contacts',
  // 4114: durable ok_to_mqtt violation history (sourceId, no FKs). Deliberately
  // migrated — unlike the transient packet logs above, this table is long-retention
  // history (90d) that the Analysis report reads, so dropping it on a backend
  // migration would silently erase the record of every detected violation.
  'mqtt_ok_to_mqtt_violations',
  // 3691 Phase 2: per-source ATAK contact state (composite PK uid+sourceId, no FKs)
  'atak_contacts',
  // 4723: per-source MeshBeacon offers (composite PK sourceId+nodeNum, no FKs).
  // Migrated rather than skipped because the row carries the user's dismissal —
  // dropping it on a backend migration would resurrect every invitation the
  // user had already declined.
  'mesh_beacon_offers',
  // 5374: per-source ADS-B flight matches (composite PK sourceId+nodeNum, FK to
  // sources). Migrated so the per-flagging lookup cap survives a backend move.
  'aircraft_flight_matches',
  // 5408: per-source MeshCore Ignore / Block lists (FK to sources). Migrated
  // so an operator's block list survives a backend move.
  'meshcore_ignored_nodes',
  'meshcore_message_filters',
  // 3960 Phase 1a WP1: per-source Reticulum destinations + interfaces. Unique
  // on (sourceId, destinationHash) / (sourceId, interfaceName), no FKs.
  'reticulum_destinations',
  'reticulum_interfaces',
  'reticulum_messages',
  // 3960 Phase 4 WP1: per-source Reticulum path table snapshot. Unique on
  // (sourceId, destinationHash), no FKs — follows reticulum_messages.
  'reticulum_paths',
  // #6741: per-source hidden Reticulum conversations. Unique on
  // (sourceId, peerHash), no FKs.
  'reticulum_hidden_conversations',
  // #6743: per-source blocked Reticulum destinations. Unique on
  // (sourceId, destinationHash), no FKs.
  'reticulum_blocked_destinations',
  'backup_history',
  'custom_themes',
  'user_map_preferences',
  'auto_traceroute_log',
  'auto_traceroute_nodes',
  'auto_time_sync_nodes',
  'auto_distance_delete_log',
  'auto_key_repair_state',
  'auto_key_repair_log',
  // 5691: Reliable PKI per-node exchange state + persisted hourly priming timer.
  'pki_exchange_state',
  // #5686: local map markers (user planning data; never transmitted).
  'map_markers',
  // #5722: per-hop SNR history from MeshCore traces (reception history).
  'meshcore_hop_snr',
  // #6948: SNR history of a repeater's neighbours, one row per neighbour per read.
  'meshcore_neighbor_snr',
  // #6276: attempt log of MeshCore traces sent (answered, timeout, failed).
  'meshcore_trace_runs',
  'meshcore_telemetry_subscriptions',
  'meshcore_pathfinding_state',
  // MeshCore path links learned passively from received relay paths.
  'meshcore_path_links',
  // #6803: path-hash collision seen-state behind the collision triggers.
  'meshcore_path_hash_collisions',
  // #6800: per-broker public keys of lookup-only MQTT bridges (not secrets).
  'lookup_only_node_keys',
  // #6634: route + outcome of each MeshCore DM attempt (path suggester learning).
  'meshcore_dm_path_attempts',
  // #6274: per-repeater first-seen ledger for the confirmed new-neighbour alert.
  'meshcore_neighbor_watch',
  // #5862: node rename history (names the nodes broadcast).
  'node_name_history',
  // #5794: saved MQTT broker presets (global, admin-curated).
  'mqtt_broker_presets',
  // Saved MeshCore Analyzer Observer brokers (global, admin-curated, no secrets).
  'meshcore_observer_broker_presets',
  // #5892: MeshCore CLI command history (per-source, redacted).
  'meshcore_cli_history',
  // #5785: remembered MeshCore remote-admin logins (honoured only while the
  // source's companion key matches selfPublicKey).
  'meshcore_admin_sessions',
  // #6523: global Open-Meteo sunlight cache (no sourceId). Replaced the
  // forecast.solar `solar_estimates` table, which migration 246 drops.
  'solar_irradiance',
  'system_backup_history',
  // 3271: global estimated positions (no sourceId, no FK — one row per nodeNum)
  'estimated_positions',
  // 4609: the anchors behind each estimate. Global like its parent, and copied
  // after it so the rationale never lands without the estimate it explains.
  'estimated_position_anchors',
  // 4964: global mesh-health findings (no sourceId — keyed by issueType+subjectKey).
  // Derived data, but firstDetected history and dismissed state are worth keeping.
  'mesh_issues',
  // 5032: the node identity-merge audit + undo journal. Migrated rather than
  // skipped because a merge is otherwise irreversible: dropping this table on a
  // backend move would turn every past merge from "undoable" into permanent,
  // silently. Copied AFTER `nodes` (which it names but does not FK to) so the
  // history reads in order.
  'node_identity_merges',
  // 2608: per-source automated remote favorites management config + ledger
  'auto_favorite_targets',
  'auto_favorite_assignments',
  // 3441: per-source encrypted X25519 private key for PKI DM decryption
  'source_pki_keys',
  // 4457: per-source encrypted Ed25519 (orlp) signing key for the MeshCore
  // Analyzer Observer MQTT output. Same shape as source_pki_keys immediately
  // above (one row per source, no FK, sourceId is the PK) — placed right
  // after it for the same reason.
  'meshcore_observer_keys',
  // 4595: per-source encrypted STATIC MQTT username/password for Analyzer
  // brokers that don't verify the signed token. Same one-row-per-source shape
  // as meshcore_observer_keys above.
  'meshcore_observer_credentials',
  // Global script secrets: names in the clear, values as AES-256-GCM envelopes
  // keyed from SESSION_SECRET. No FKs.
  'script_secrets',
  // 6195: per-source encrypted Ed25519 device identity private key for MeshCore
  // Companion sources, used for server-side DM decryption (#6194 echo match).
  // Same one-row-per-source shape as meshcore_observer_keys above.
  'meshcore_source_pki_keys',
  // 4305: per-source generated Meshtastic identity (sealed X25519 key) and
  // persisted send state for MQTT-native send. One row per source.
  'mqtt_native_identities',
  // per-source async message store (Dead Drop / Mailbox)
  'dead_drop_messages',
  // 3653: global Automation Engine tables. No sourceId / no FK to users; the
  // run-log FKs to automations and variable values FK to automation_variables,
  // so parents precede children here. Home anchors (left-home trigger) are
  // keyed by automationId + nodeNum, so they follow automations.
  'automations',
  'automation_runs',
  'automation_variables',
  'automation_variable_values',
  'automation_home_anchors',
  'automation_fire_state',
  // 3770: global MeshCore saved-regions catalog. No sourceId / no FK.
  'meshcore_saved_regions',
  // 5277 P4b: global saved Coverage surveys (UUID PK, no sourceId, no FK).
  // User data, so migrated like the other global catalogs above.
  'coverage_surveys',
  // 5156: global operator-hosted privacy documents. No sourceId / no FK — the
  // policy describes the deployment, not a source.
  'privacy_documents',
  // 3195: global manual solar classification per physical node. No sourceId /
  // no FK — a solar panel belongs to the hardware, not a source.
  'solar_node_overrides',
  // 6600: global battery chemistry per physical node. No sourceId / no FK.
  'battery_chemistry_overrides',
  // 5354: global tracked-asset flag + retention per physical node. No sourceId /
  // no FK — the flag belongs to the hardware, not a source.
  'asset_nodes',
];

// Tables in the 4.0 schema that carry a `sourceId` column. When the source
// SQLite database is pre-4.0 the rows arrive without this column; we backfill
// it with the target's default source so the NOT NULL / FK constraints (e.g.
// nodes' composite PK) are satisfied. The `nodes` table is the strict-NOT-NULL
// case; the others tolerate NULL but populating them keeps source-scoped views
// working immediately on first boot.
export const SOURCE_SCOPED_TABLES = new Set([
  'nodes', 'messages', 'telemetry', 'traceroutes', 'route_segments',
  'channels', 'neighbor_info', 'packet_log', 'ignored_nodes', 'channel_database',
  'channel_database_permissions', 'push_subscriptions', 'user_notification_preferences',
  'auto_distance_delete_log', 'auto_key_repair_log', 'auto_time_sync_nodes',
  // 4.x-only tables: source rows always carry their own sourceId (the tables
  // didn't exist pre-4.0), so the backfill below is purely defensive.
  // NOTE: waypoints is source-scoped too but uses snake_case `source_id` in
  // every backend, so the `sourceId` backfill check never applies to it.
  'embed_profiles', 'meshcore_nodes', 'meshcore_messages',
  'meshcore_neighbor_info', 'meshcore_neighbor_snr', 'meshcore_packet_log',
  'meshcore_heard_repeaters', 'message_events', 'message_translations', 'meshtastic_heard_repeaters',
  'mqtt_packet_log', 'mqtt_ok_to_mqtt_violations', 'coverage_receptions', 'coverage_imports',
  'coverage_walkabout_sessions', 'coverage_walkabout_samples', 'coverage_walkabout_receptions',
  'atak_contacts', 'mesh_beacon_offers', 'aircraft_flight_matches',
  'meshcore_ignored_nodes', 'meshcore_message_filters',
  'auto_favorite_targets', 'auto_favorite_assignments',
  'dead_drop_messages',
  // 3960 Phase 1a WP1: per-source Reticulum destinations + interfaces.
  'reticulum_destinations', 'reticulum_interfaces', 'reticulum_messages',
  // 3960 Phase 4 WP1: per-source Reticulum path table snapshot.
  'reticulum_paths',
  // #6741: per-source hidden Reticulum conversations.
  'reticulum_hidden_conversations',
  // #6743: per-source blocked Reticulum destinations.
  'reticulum_blocked_destinations',
]);

// Tables to skip entirely during migration (incompatible schemas or non-essential)
export const SKIP_TABLES = new Set([
  'packet_log', // Debug logging - schema incompatible and data is transient
  'sqlite_sequence', // SQLite internal table
  'backup_history', // Schema mismatch - null filePath values
  'auto_traceroute_log', // Non-essential logging
  'auto_traceroute_nodes', // Non-essential
  'meshcore_pathfinding_targets', // Non-essential (re-selectable Auto-Pathfinding allowlist, mirrors auto_traceroute_nodes)
  'auto_key_repair_state', // Non-essential
  'auto_key_repair_log', // Non-essential logging
  'solar_estimates', // #6523: retired forecast.solar cache; migration 246 drops it
  'system_backup_history', // Non-essential
  'user_map_preferences', // Column mapping issues
]);
