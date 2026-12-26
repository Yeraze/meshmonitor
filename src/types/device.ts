export interface DeviceInfo {
  nodeNum: number;
  user?: {
    id: string;
    longName?: string;
    shortName?: string;
    hwModel?: number;
    role?: string;
    publicKey?: string;
    // #4244: the Copy NodeInfo modal diffs all eight NODE_INFO_FIELDS. These
    // three were absent from this type, so its "Current" column rendered them
    // as "—" no matter what was stored — making macaddr look copyable when the
    // server would then refuse to overwrite the real value.
    macaddr?: string | null;
    hasPKC?: boolean | null;
    firmwareVersion?: string | null;
  };
  position?: {
    latitude: number;
    longitude: number;
    altitude?: number;
  };
  deviceMetrics?: {
    batteryLevel?: number;
    voltage?: number;
    channelUtilization?: number;
    airUtilTx?: number;
    uptimeSeconds?: number;
    /** Radio noise floor in dBm, from LocalStats telemetry (#3396). */
    noiseFloor?: number;
  };
  /**
   * Latest device uptime in seconds, enriched onto the node list from telemetry
   * by the /api/nodes route (#4814). Not a node column — lives only in
   * device-metrics telemetry — so it is attached at serialization time to back
   * the "Sort: Uptime" option. Undefined when the node has never reported it.
   */
  uptimeSeconds?: number;
  /**
   * Epoch **milliseconds** of the most recent device-metrics telemetry sample
   * from this node (#5033). Attached at serialization time from the same
   * grouped query that supplies `uptimeSeconds`, so it costs no extra round
   * trip. Undefined when the node has never reported device telemetry.
   *
   * Distinct from `lastHeard` (any packet, in seconds) and `positionTimestamp`
   * (position only, in ms) — this is what tells the UI that a node is still
   * talking but its telemetry module has gone quiet.
   */
  telemetryTimestamp?: number;
  hopsAway?: number;
  /** #4818 Status Message: the node's self-broadcast status (NODE_STATUS_APP), max 80 chars. Absent when unset. */
  nodeStatus?: string;
  /**
   * Epoch **milliseconds** when nodeStatus was last received (server clock).
   * NOTE: this is ms, unlike `lastHeard` which is Unix **seconds** — a
   * "status updated X ago" display must not mix the two units.
   */
  nodeStatusUpdatedAt?: number;
  lastMessageHops?: number; // Hops from most recent packet (hopStart - hopLimit)
  viaMqtt?: boolean;
  /**
   * Most-recent meshtastic.MeshPacket.TransportMechanism this node was
   * heard via. Map filters (Show RF / UDP / MQTT) classify markers off
   * this column. 0=INTERNAL, 1=LORA, 2-4=LORA_ALT*, 5=MQTT,
   * 6=MULTICAST_UDP, 7=API. Migration 066 adds the column + backfills
   * MQTT(5) for `viaMqtt=true` rows and LORA(1) for the rest.
   */
  transportMechanism?: number | null;
  /**
   * #4240: unix seconds this node was last heard over each transport (NULL =
   * never). Map visibility ORs these against the Show RF/UDP/MQTT toggles and
   * applies the user's active window, so a node reachable both ways stays
   * visible under either toggle and a transport that goes quiet decays out.
   * Prefer these over `transportMechanism`, which is last-wins and gets
   * overwritten by MQTT echoes.
   */
  transportLastRf?: number | null;
  transportLastMqtt?: number | null;
  transportLastUdp?: number | null;
  isStoreForwardServer?: boolean;
  lastHeard?: number;
  /** #5390: earliest reception on this source, Unix SECONDS (like lastHeard). Absent = unknown. */
  firstHeard?: number;
  /** #6950: a radio verified an XEdDSA signature from this node (firmware 2.8+). */
  hasXeddsaSigned?: boolean;
  /** #6950: last signed packet received live, Unix seconds. */
  lastSignedAt?: number;
  snr?: number;
  rssi?: number;
  firmwareVersion?: string;
  /** Effective mobility: the heuristic `mobile` column OR the asset flag (#5354). */
  isMobile?: boolean;
  mobile?: number; // Database field: 0 = not mobile, 1 = mobile (moved >100m)
  /** Tracked asset (#5354): present when the operator flagged this physical node. */
  asset?: { retentionDays: number };
  isFavorite?: boolean;
  favoriteLocked?: boolean;
  isIgnored?: boolean;
  hideFromMap?: boolean; // #3549: suppress this node's marker on maps only
  channelLocked?: boolean; // #5923: admin-pinned channel; traffic does not change it
  notes?: string; // #3921: free-text per-node MeshMonitor-local annotation
  isUnmessagable?: boolean; // #3684: User.is_unmessagable — node won't receive DMs
  /** #5317: set when the row came from an imported contact URL and the node has not been heard yet. */
  importedAt?: number | null;
  isLicensed?: boolean; // #3684: User.is_licensed — amateur-radio licensed operator
  keyIsLowEntropy?: boolean;
  duplicateKeyDetected?: boolean;
  keyMismatchDetected?: boolean;
  keySecurityIssueDetails?: string;
  channel?: number;
  // Position precision fields
  positionPrecisionBits?: number; // Position precision (0-32 bits, higher = more precise)
  positionGpsAccuracy?: number; // GPS accuracy in meters
  /**
   * Server rx time of the last position update, in **milliseconds** (#4662).
   * Distinct from `lastHeard` (which reflects any packet type from this node,
   * in seconds) — this lets the UI show "position updated 3h ago" even when
   * the node is still chatty on telemetry or text. Absent when no position
   * has been received or when the caller lacks channel access to it.
   */
  positionTimestamp?: number;
  // Meshtastic Position.location_source (LocSource): 0=UNSET, 1=MANUAL,
  // 2=INTERNAL GPS, 3=EXTERNAL GPS (#4176)
  positionLocationSource?: number;
  // Position override fields
  positionOverrideEnabled?: boolean;
  latitudeOverride?: number;
  longitudeOverride?: number;
  altitudeOverride?: number;
  positionOverrideIsPrivate?: boolean;
  positionIsOverride?: boolean;
  /**
   * True when `position` holds a trilaterated estimate from the global
   * `estimated_positions` table rather than a device-reported GPS fix (#4432).
   * Mutually exclusive with `positionIsOverride` — an override wins outright.
   */
  positionIsEstimated?: boolean;
  /** Radius of the estimate in km, when known. Only set with `positionIsEstimated`. */
  positionEstimateUncertaintyKm?: number;
  /**
   * #5363: `position` was moved to the mirror point because the reported fix
   * looks sign-flipped (display only; the stored fix is unchanged). The
   * reported coordinates ride along so the UI can show them.
   */
  positionSignFlipCorrected?: boolean;
  reportedLatitude?: number;
  reportedLongitude?: number;
  // Remote admin discovery
  hasRemoteAdmin?: boolean;
  lastRemoteAdminCheck?: number;
  remoteAdminMetadata?: string;
  /**
   * Likely-aircraft classification (#5364/#5365). Absent = never classified
   * / unknown / detection off for this source.
   */
  likelyAircraft?: boolean;
  /** `'agl' | 'msl' | 'unknown'`. */
  aircraftBasis?: 'agl' | 'msl' | 'unknown';
  /** DEM metres at the classified point. */
  groundElevation?: number;
  /** `altitude − groundElevation`, signed. Only set when `aircraftBasis === 'agl'`. */
  heightAboveGround?: number;
  /**
   * ms epoch when the aircraft age-out sweep ignored this node (#5364/#5365
   * Phase 2). Set only while that ignore stands; null/absent otherwise.
   */
  aircraftAgedOutAt?: number | null;
  /** ms epoch when the node was reclassified as fixed (sticky mark); null/absent = no mark. */
  aircraftFixedAt?: number | null;
  /** Manual aircraft mark (#5715): 'not_aircraft' | 'aircraft'; absent = none. */
  aircraftManualMark?: 'not_aircraft' | 'aircraft' | null;
  /** ms epoch the manual mark was set. */
  aircraftManualMarkAt?: number | null;
  /** users.id of who set the manual mark. */
  aircraftManualMarkBy?: number | null;
}

export interface Channel {
  id: number;
  name: string;
  /**
   * User-facing channel name with the modem-preset / "Primary" fallback
   * applied by `transformChannel` on the server. For slot 0 with an empty
   * `name` column this surfaces the firmware-derived label (e.g.
   * `"MediumFast"`, `"LongFast"`) so per-source views match the unified
   * picker and the label MQTT gateways publish under. Always present on
   * server-projected channel rows; clients should prefer this over `name`
   * for display purposes. Falls back to `"Primary"` if the source's modem
   * preset hasn't been received yet.
   */
  displayName?: string;
  /**
   * Raw base64 PSK. Only populated by the API for admins or callers with
   * `channel_${id}:write` permission for this channel (MM-SEC-2 / #2951).
   * Read-only consumers should rely on `encryptionStatus` / `pskSet` instead.
   */
  psk?: string | null;
  /** Server-derived: whether a PSK is configured (safe for all viewers). */
  pskSet?: boolean;
  /** Server-derived encryption status (safe for all viewers). */
  encryptionStatus?: 'none' | 'default' | 'secure';
  role?: number; // 0=Disabled, 1=Primary, 2=Secondary
  roleName?: string;
  uplinkEnabled: boolean;
  downlinkEnabled: boolean;
  positionPrecision?: number; // Location precision bits (0-32)
  /** ChannelSettings.use_aead (#5248): AES-CCM authenticated encryption. Read-only in the UI. */
  useAead?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

/**
 * Local node info from device configuration
 */
export interface LocalNodeInfo {
  nodeId: string;
  longName?: string;
  shortName?: string;
}

/**
 * Basic node user info - common subset used across components
 */
export interface NodeUser {
  id: string;
  longName?: string;
  shortName?: string;
  hwModel?: number;
  role?: number | string;
}

/**
 * Basic node info for UI components (lists, modals, etc.)
 */
export interface BasicNodeInfo {
  nodeNum: number;
  user?: NodeUser;
  /** Tracked asset (#5354); drives the delete warning. */
  asset?: { retentionDays: number };
}

/**
 * Extended node info with telemetry-related fields
 */
export interface TelemetryNodeInfo extends BasicNodeInfo {
  lastHeard?: number;
  hopsAway?: number;
  snr?: number;
  rssi?: number;
  position?: {
    latitude?: number;
    longitude?: number;
    altitude?: number;
  };
}

/**
 * Node info with position data for map-related components
 */
export interface MapNodeInfo extends TelemetryNodeInfo {
  position?: {
    latitudeI?: number;
    longitudeI?: number;
    latitude?: number;
    longitude?: number;
  };
}

/**
 * Database node type with additional fields
 */
export interface DbNode extends Partial<DeviceInfo> {
  nodeId?: string;
  longName?: string;
  shortName?: string;
  macaddr?: string;
  latitude?: number;
  longitude?: number;
  altitude?: number;
  batteryLevel?: number;
  voltage?: number;
  channelUtilization?: number;
  airUtilTx?: number;
  channel?: number;
  mobile?: number; // 0 = not mobile, 1 = mobile (moved >100m)
  createdAt?: number;
  updatedAt?: number;
  lastTracerouteRequest?: number;
  // Position override fields (stored in database)
  positionOverrideEnabled?: boolean;
  latitudeOverride?: number;
  longitudeOverride?: number;
  altitudeOverride?: number;
  positionOverrideIsPrivate?: boolean;
  // Remote admin discovery
  hasRemoteAdmin?: boolean;
  lastRemoteAdminCheck?: number;
  remoteAdminMetadata?: string;
}
