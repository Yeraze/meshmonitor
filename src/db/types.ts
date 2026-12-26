/**
 * Shared Database Types
 * These types are used by SQLite, PostgreSQL, and MySQL implementations
 * and match the existing DbNode, DbMessage, etc. interfaces in database.ts
 */

// Re-export types from existing database.ts for compatibility
// These will eventually be moved here as the source of truth

export type DatabaseType = 'sqlite' | 'postgres' | 'mysql';

/**
 * Database configuration
 */
export interface DatabaseConfig {
  type: DatabaseType;
  // SQLite specific
  sqlitePath?: string;
  // PostgreSQL specific
  postgresUrl?: string;
  postgresMaxConnections?: number;
  postgresSsl?: boolean | { rejectUnauthorized: boolean };
  // MySQL/MariaDB specific
  mysqlUrl?: string;
  mysqlMaxConnections?: number;
}

/**
 * Unified node type matching DbNode interface
 */
export interface DbNode {
  nodeNum: number;
  nodeId: string;
  longName: string | null;
  shortName: string | null;
  hwModel: number | null;
  role?: number | null;
  hopsAway?: number | null;
  lastMessageHops?: number | null;
  viaMqtt?: boolean | null;
  /** meshtastic.MeshPacket.TransportMechanism (0=INTERNAL, 1=LORA,
   *  5=MQTT, 6=MULTICAST_UDP, 7=API). Drives the map's per-class
   *  visibility toggles (#3112). Migration 066. */
  transportMechanism?: number | null;
  /** #4240: unix seconds this node was last heard over each transport.
   *  NULL = never. Migration 126. Map visibility ORs these and applies the
   *  user's active window, so classification decays on its own. */
  transportLastRf?: number | null;
  transportLastMqtt?: number | null;
  transportLastUdp?: number | null;
  /** #5156: ok_to_mqtt bit of the latest MQTT-delivered packet we could read; null = unknown. */
  mqttOkToMqtt?: boolean | null;
  /** #5156: unix seconds when mqttOkToMqtt was read. */
  mqttOkToMqttAt?: number | null;
  /** #5156: unix seconds last heard over LoRa with via_mqtt clear. */
  rfDirectLastHeard?: number | null;
  isStoreForwardServer?: boolean | null;
  macaddr?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  altitude?: number | null;
  batteryLevel?: number | null;
  voltage?: number | null;
  channelUtilization?: number | null;
  airUtilTx?: number | null;
  /** #6675: latest device-metrics uptime, seconds. Outlives the telemetry purge. */
  uptimeSeconds?: number | null;
  /** #6950: this source's radio verified an XEdDSA signature from the node (2.8+). Never cleared. */
  hasXeddsaSigned?: boolean | null;
  /** #6950: last signed packet received live, Unix SECONDS. */
  lastSignedAt?: number | null;
  lastHeard?: number | null;
  /** #5390: earliest reception on this source, Unix SECONDS (like lastHeard). Set once. */
  firstHeard?: number | null;
  snr?: number | null;
  rssi?: number | null;
  lastTracerouteRequest?: number | null;
  firmwareVersion?: string | null;
  channel?: number | null;
  isFavorite?: boolean | null;
  favoriteLocked?: boolean | null;
  isIgnored?: boolean | null;
  mobile?: number | null;
  rebootCount?: number | null;
  publicKey?: string | null;
  hasPKC?: boolean | null;
  lastPKIPacket?: number | null;
  keyIsLowEntropy?: boolean | null;
  duplicateKeyDetected?: boolean | null;
  keyMismatchDetected?: boolean | null;
  lastMeshReceivedKey?: string | null;
  keySecurityIssueDetails?: string | null;
  welcomedAt?: number | null;
  /** #4818 Status Message: node's self-broadcast status (NODE_STATUS_APP), max 80 chars; null when cleared. */
  nodeStatus?: string | null;
  /** Epoch milliseconds (Date.now) — NOT seconds like lastHeard. */
  nodeStatusUpdatedAt?: number | null;
  positionChannel?: number | null;
  positionPrecisionBits?: number | null;
  positionGpsAccuracy?: number | null;
  positionHdop?: number | null;
  positionTimestamp?: number | null;
  positionLocationSource?: number | null;
  positionOverrideEnabled?: boolean | null;
  latitudeOverride?: number | null;
  longitudeOverride?: number | null;
  altitudeOverride?: number | null;
  positionOverrideIsPrivate?: boolean | null;
  /** #6523: per-node IANA Timezone Override; null = automatic. Only the timezone route writes it. */
  timezoneOverride?: string | null;
  // Map visibility — #3549: suppress this node's marker on maps only
  hideFromMap?: boolean | null;
  channelLocked?: boolean | null; // #5923
  // Free-text per-node notes — #3921: MeshMonitor-local annotation, never synced
  notes?: string | null;
  // User capability flags from the node's User protobuf — #3684
  isUnmessagable?: boolean | null;
  isLicensed?: boolean | null;
  // Spam detection
  isExcessivePackets?: boolean | null;
  packetRatePerHour?: number | null;
  packetRateLastChecked?: number | null;
  // Time offset detection
  isTimeOffsetIssue?: boolean | null;
  timeOffsetSeconds?: number | null;
  // Time sync
  lastTimeSync?: number | null;
  // Remote admin discovery
  hasRemoteAdmin?: boolean | null;
  lastRemoteAdminCheck?: number | null;
  remoteAdminMetadata?: string | null;
  /**
   * Set when the row was created by importing a Meshtastic contact URL rather
   * than by hearing the node (#5317). Milliseconds, like `createdAt`. NULL for
   * every normally-discovered node.
   */
  importedAt?: number | null;
  /**
   * Likely-aircraft classification (#5364/#5365, migration 175). `true` =
   * likely aircraft, `false` = classified as not, `null` = never classified /
   * unknown / detection off for this source.
   */
  likelyAircraft?: boolean | null;
  /** `'agl' | 'msl' | 'unknown'`, null when unclassified. */
  aircraftBasis?: string | null;
  /** DEM metres at the classified point; null if not sampled. */
  groundElevation?: number | null;
  /** `altitude − groundElevation`, signed; null unless basis is `'agl'`. */
  heightAboveGround?: number | null;
  /** Epoch ms of the last classification write; the backfill key. */
  aircraftClassifiedAt?: number | null;
  /** Epoch ms the age-out sweep ignored this node (#5364/#5365 Phase 2); null when not aged out. */
  aircraftAgedOutAt?: number | null;
  /** Epoch ms the "confirmed fixed" rule fired (Phase 2 D4); null when not marked. */
  aircraftFixedAt?: number | null;
  /** Anchor of the fixed mark; null when not marked. */
  aircraftFixedLatitude?: number | null;
  aircraftFixedLongitude?: number | null;
  /**
   * Manual aircraft mark (#5715): 'not_aircraft' | 'aircraft'; null when none.
   * A 'not_aircraft' mark keeps its anchor in aircraftFixed*.
   */
  aircraftManualMark?: string | null;
  /** Epoch ms the manual mark was set. */
  aircraftManualMarkAt?: number | null;
  /** users.id of who set the manual mark. */
  aircraftManualMarkBy?: number | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * Unified message type matching DbMessage interface
 */
export interface DbMessage {
  id: string;
  fromNodeNum: number;
  toNodeNum: number;
  fromNodeId: string;
  toNodeId: string;
  text: string;
  channel: number;
  portnum?: number | null;
  requestId?: number | null;
  timestamp: number;
  rxTime?: number | null;
  hopStart?: number | null;
  hopLimit?: number | null;
  relayNode?: number | null;
  replyId?: number | null;
  emoji?: number | null;
  viaMqtt?: boolean | null;
  viaStoreForward?: boolean | null;
  /** Broadcast carried a verified XEdDSA signature (firmware 2.8+). NULL for pre-migration rows / unsigned traffic. */
  xeddsaSigned?: boolean | null;
  /** Data.bitfield bit 2 (#6449): sender flagged this as sent by an automation. NULL = bitfield absent / unknown. */
  isAutomation?: boolean | null;
  /**
   * `meshtastic.MeshPacket.AckProofStatus` number (#5279) from the ack/nak that
   * settled this outbound DM. NULL = no status reported.
   */
  ackProofStatus?: number | null;
  /**
   * `meshtastic.MeshPacket.TransportMechanism` the message arrived on (#5101).
   * NULL = pre-migration row -> classify by `viaMqtt`. Outbound sends store
   * INTERNAL (0).
   */
  transportMechanism?: number | null;
  rxSnr?: number | null;
  rxRssi?: number | null;
  ackFailed?: boolean | null;
  routingErrorReceived?: boolean | null;
  deliveryState?: string | null;
  wantAck?: boolean | null;
  ackFromNode?: number | null;
  /** Exact numeric Meshtastic RoutingError reason on a failed send (#4816 Phase 2). NULL = not recorded (pre-migration row or a success, which never writes this column). */
  routingErrorCode?: number | null;
  createdAt: number;
  decryptedBy?: 'node' | 'server' | null;
  /** Client IP for HTTP-injected sends (honors X-Forwarded-For when trust proxy is configured). NULL for non-HTTP sources. */
  sourceIp?: string | null;
  /** Categorical message ingress path. NULL for pre-migration rows. */
  sourcePath?: 'http_api' | 'tcp_radio' | 'mqtt_bridge' | 'system' | null;
  /** Impersonation flag (#2584): message claims from == our local node but arrived over RF and wasn't sent by us. */
  spoofSuspected?: boolean | null;
}

/**
 * Unified channel type matching DbChannel interface
 */
export interface DbChannel {
  id: number;
  /** Source this row belongs to. Present on every row read from the table. */
  sourceId?: string | null;
  name: string;
  psk?: string;
  role?: number; // 0=Disabled, 1=Primary, 2=Secondary
  uplinkEnabled: boolean;
  downlinkEnabled: boolean;
  positionPrecision?: number; // Location precision bits (0-32)
  scope?: string | null; // MeshCore region/scope tag (#3667); null = inherit default/unscoped
  useAead?: boolean; // ChannelSettings.use_aead (#5248): AES-CCM authenticated encryption
  createdAt: number;
  updatedAt: number;
}

/**
 * Unified telemetry type matching DbTelemetry interface
 */
export interface DbTelemetry {
  id?: number;
  nodeId: string;
  nodeNum: number;
  telemetryType: string;
  timestamp: number;
  value: number;
  unit?: string | null;
  createdAt: number;
  packetTimestamp?: number | null;
  packetId?: number | null;
  channel?: number | null;
  precisionBits?: number | null;
  gpsAccuracy?: number | null;
  // Per-position-fix receive metadata (issue #3492): SNR + hop info of the
  // packet a position fix arrived in. Only populated for position rows.
  rxSnr?: number | null;
  hopStart?: number | null;
  hopLimit?: number | null;
}

/**
 * Unified traceroute type matching DbTraceroute interface
 */
export interface DbTraceroute {
  id?: number;
  fromNodeNum: number;
  toNodeNum: number;
  fromNodeId: string;
  toNodeId: string;
  route: string | null;
  routeBack: string | null;
  snrTowards: string | null;
  snrBack: string | null;
  routePositions?: string | null;
  channel?: number | null;
  packetId?: number | null;
  /**
   * `meshtastic.MeshPacket.TransportMechanism` of the packet that carried the
   * route data (#5097). NULL on every pre-migration-160 row and on any packet
   * that reported no mechanism — read it through `classifyNodeTransport`,
   * which falls back to `'rf'`, so legacy traceroutes stay visible under the
   * map's default toggles.
   */
  transportMechanism?: number | null;
  timestamp: number;
  createdAt: number;
}

/**
 * Unified route segment type matching DbRouteSegment interface
 */
export interface DbRouteSegment {
  id?: number;
  fromNodeNum: number;
  toNodeNum: number;
  fromNodeId: string;
  toNodeId: string;
  distanceKm: number;
  isRecordHolder: boolean | null;
  /**
   * Effective `meshtastic.MeshPacket.TransportMechanism` of this hop (#5101):
   * the traceroute record's mechanism, or MQTT (5) when the hop's arrival SNR
   * was the unknown-SNR sentinel. NULL = pre-migration row -> RF.
   */
  transportMechanism?: number | null;
  timestamp: number;
  createdAt: number;
}

/**
 * Unified neighbor info type matching DbNeighborInfo interface
 */
export interface DbNeighborInfo {
  id?: number;
  nodeNum: number;
  neighborNodeNum: number;
  snr?: number | null;
  lastRxTime?: number | null;
  timestamp: number;
  createdAt: number;
  sourceId?: string | null;
}

/**
 * Automated Remote Favorites Management — per-source, per-target config (#2608)
 */
export interface DbAutoFavoriteTarget {
  id?: number;
  sourceId: string;
  targetNodeNum: number;
  enabled: boolean;
  useNeighborInfo: boolean;
  useTraceroutes: boolean;
  intervalHours: number;
  maxNewPerCycle: number;
  maxRefavoritePerCycle: number;
  /** Reuse an on-file NeighborInfo record newer than this (hours) instead of re-requesting. */
  maxNeighborAgeHours: number;
  /** JSON array of eligible Meshtastic role numbers, e.g. "[2,11,12]" */
  eligibleRoles: string;
  lastRunAt?: number | null;
  lastNeighborRequestAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * Tracking ledger of favorites assigned to a remote target (#2608)
 */
export interface DbAutoFavoriteAssignment {
  id?: number;
  sourceId: string;
  targetNodeNum: number;
  favoriteNodeNum: number;
  discoverySource?: string | null;
  firstAssignedAt: number;
  lastAssignedAt: number;
  /** Routing-ACK result of the last favorite command: 'confirmed' | 'timeout' | routing error name. */
  lastAckStatus?: string | null;
  lastAckAt?: number | null;
}

/**
 * A stored Dead Drop / Mailbox message ("mesh voicemail"). Per-source.
 */
export interface DbDeadDropMessage {
  id?: number;
  sourceId: string;
  /** 4-char user-facing code, unique per source; used by `inbox delete <id>`. */
  shortId: string;
  /** Recipient name as typed by the sender, normalized to lowercase. */
  recipientName: string;
  senderNodeNum: number;
  senderShortName: string;
  senderLongName: string;
  body: string;
  createdAt: number;
  /** Set when delivered via `inbox play`; null while pending. */
  playedAt?: number | null;
  /** Soft-delete timestamp; null while visible. */
  deletedAt?: number | null;
}

/**
 * Unified push subscription type matching DbPushSubscription interface
 */
export interface DbPushSubscription {
  id?: number;
  userId?: number | null;
  sourceId?: string | null;
  endpoint: string;
  p256dhKey: string;
  authKey: string;
  userAgent?: string | null;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number | null;
}

/**
 * Unified packet log type matching DbPacketLog interface
 */
export interface DbPacketLog {
  id?: number;
  packet_id?: number | null;
  timestamp: number;
  from_node: number;
  from_node_id?: string | null;
  from_node_longName?: string | null;
  to_node?: number | null;
  to_node_id?: string | null;
  to_node_longName?: string | null;
  channel?: number | null;
  portnum: number;
  portnum_name?: string | null;
  encrypted: boolean;
  snr?: number | null;
  rssi?: number | null;
  hop_limit?: number | null;
  hop_start?: number | null;
  relay_node?: number | null;
  payload_size?: number | null;
  want_ack?: boolean | null;
  priority?: number | null;
  payload_preview?: string | null;
  metadata?: string | null;
  direction?: 'rx' | 'tx' | null;
  created_at?: number | null;
  decrypted_by?: 'node' | 'server' | null;
  decrypted_channel_id?: number | null;
  transport_mechanism?: number | null;
  /** Firmware 2.8 XEdDSA signature verified (#3923). NULL/undefined = unknown (pre-2.8 packet or feature). */
  xeddsa_signed?: boolean | null;
  /** Data.bitfield bit 2 (#6449): sender flagged this as sent by an automation. NULL = bitfield absent / unknown. */
  is_automation?: boolean | null;
  sourceId?: string | null;
  /** Impersonation flag (#2584): packet claims from == our local node but arrived over RF and wasn't sent by us. */
  spoof_suspected?: boolean | null;
}

/**
 * Packet count grouped by node
 */
export interface DbPacketCountByNode {
  from_node: number;
  from_node_id: string | null;
  from_node_longName: string | null;
  count: number;
}

/**
 * Distinct relay node with matching node info
 */
export interface DbDistinctRelayNode {
  relay_node: number;
  matching_nodes: Array<{ longName: string | null; shortName: string | null }>;
}

/**
 * Packet count grouped by portnum
 */
export interface DbPacketCountByPortnum {
  portnum: number;
  portnum_name: string;
  count: number;
}

/**
 * Unified custom theme type matching DbCustomTheme interface
 */
export interface DbCustomTheme {
  id?: number;
  name: string;
  slug: string;
  definition: string;
  is_builtin: boolean | number | null;
  created_by?: number | null;
  created_at: number;
  updated_at: number;
}

/**
 * Settings key-value pair
 */
export interface DbSetting {
  key: string;
  value: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Channel Database entry for server-side decryption
 * Stores channel configurations beyond the device's 8 slots
 */
/** Which mesh protocol a `channel_database` row's key belongs to (#5552). */
export type ChannelDatabaseProtocol = 'meshtastic' | 'meshcore';

export interface DbChannelDatabase {
  id?: number;
  name: string;
  psk: string; // Base64-encoded PSK
  pskLength: number; // 16 for AES-128, 32 for AES-256
  /** 'meshtastic' (default) or 'meshcore' (#5552): a 16-byte MeshCore channel secret. */
  protocol: ChannelDatabaseProtocol;
  // Observed Meshtastic 1-byte channel hash (0-255) for passive (no-PSK) MQTT
  // rows; null for enabled rows (computable from name + psk).
  channelHash?: number | null;
  description?: string | null;
  isEnabled: boolean;
  enforceNameValidation: boolean;
  /** AES-CCM (AEAD) channel, firmware 2.8.1+ (#5248). */
  useAead: boolean;
  sortOrder: number; // Order for decryption priority (lower = tried first)
  decryptedPacketCount: number;
  lastDecryptedAt?: number | null;
  createdBy?: number | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * Channel Database Permission for per-user read access
 */
export interface DbChannelDatabasePermission {
  id?: number;
  userId: number;
  channelDatabaseId: number;
  canViewOnMap: boolean;
  canRead: boolean;
  grantedBy?: number | null;
  grantedAt: number;
}
