import { toKnownPolicy } from '../../utils/packetSignaturePolicy';
import { useReducer, useCallback } from 'react';
import { decodePositionFlags } from '../../utils/positionFlags';

/**
 * Consolidated state management for AdminCommandsTab
 * Reduces 90+ useState calls to organized reducer-based state
 */

// LoRa Config State
export interface LoRaConfigState {
  usePreset: boolean;
  modemPreset: number;
  bandwidth: number;
  spreadFactor: number;
  codingRate: number;
  frequencyOffset: number;
  overrideFrequency: number;
  region: number;
  hopLimit: number;
  txPower: number;
  channelNum: number;
  femLnaMode: number;
  sx126xRxBoostedGain: boolean;
  ignoreMqtt: boolean;
  configOkToMqtt: boolean;
  txEnabled: boolean;
  overrideDutyCycle: boolean;
  paFanDisabled: boolean;
}

// Position Config State
export interface PositionConfigState {
  positionBroadcastSecs: number;
  positionSmartEnabled: boolean;
  fixedPosition: boolean;
  fixedLatitude: number;
  fixedLongitude: number;
  fixedAltitude: number;
  gpsUpdateInterval: number;
  rxGpio?: number;
  txGpio?: number;
  gpsEnGpio?: number;
  broadcastSmartMinimumDistance: number;
  broadcastSmartMinimumIntervalSecs: number;
  gpsMode: number;
  positionFlags: {
    altitude: boolean;
    altitudeMsl: boolean;
    geoidalSeparation: boolean;
    dop: boolean;
    hvdop: boolean;
    satinview: boolean;
    seqNo: boolean;
    timestamp: boolean;
    heading: boolean;
    speed: boolean;
  };
}

// MQTT Config State
export interface MQTTConfigState {
  enabled: boolean;
  address: string;
  username: string;
  password: string;
  encryptionEnabled: boolean;
  jsonEnabled: boolean;
  root: string;
  tlsEnabled: boolean;
  proxyToClientEnabled: boolean;
  mapReportingEnabled: boolean;
  // MapReportSettings. 0 means "firmware default" for both numbers.
  mapPublishIntervalSecs: number;
  mapPositionPrecision: number;
  mapShouldReportLocation: boolean;
  // Firmware replaces the whole MQTT struct on save, so a save built from a
  // form that was never loaded writes defaults over the node. Save is allowed
  // only when this matches the selected node (same rule as security, #4736).
  loadedForNodeNum: number | null;
  // The root the node reported on load. The server refuses a CHANGED root
  // that breaks the root rules (#6338), so Save is blocked on the same test.
  loadedRoot?: string;
}

// Security Config State
export interface SecurityConfigState {
  adminKeys: string[];
  isManaged: boolean;
  serialEnabled: boolean;
  debugLogApiEnabled: boolean;
  adminChannelEnabled: boolean;

  // --- Packet signature policy (#5612) ---
  //
  // `loadedPacketSignaturePolicy` is what the node holds, `packetSignaturePolicy`
  // what the form shows; null = not read from this node. The save carries the
  // policy only when the two differ, and the server keeps the node's own
  // value otherwise. `firmwareVersion` is the version the server holds for the
  // node (null = not known), which gates the picker.
  packetSignaturePolicy: number | null;
  loadedPacketSignaturePolicy: number | null;
  firmwareVersion: string | null;

  // --- Load gate (#4736) ---
  //
  // The node's keypair is deliberately NOT held here. Firmware
  // wholesale-replaces the security struct and mints a new keypair when the
  // incoming private key is absent, so it must survive a save — but it is
  // merged SERVER-side from a fresh read of the
  // node, so a remote node's PRIVATE KEY never reaches the browser. That also
  // keeps the #4632 guard intact: a client-supplied private key aimed at a
  // remote node stays rejected, because an honest echo and an identity hijack
  // are indistinguishable at the server.
  //
  // What the UI still owes the user is the editable half. adminKeys and the
  // flags below are sent wholesale, so saving without having LOADED them would
  // overwrite admin keys the user never saw.

  loadedForNodeNum: number | null;
}

// Bluetooth Config State
export interface BluetoothConfigState {
  enabled: boolean;
  mode: number;
  fixedPin: number;
}

// Network Config State
export interface NetworkConfigState {
  wifiEnabled: boolean;
  wifiSsid: string;
  wifiPsk: string;
  ntpServer: string;
  addressMode: number;
  ipv4Address: string;
  ipv4Gateway: string;
  ipv4Subnet: string;
  ipv4Dns: string;
}

// NeighborInfo Config State
export interface NeighborInfoConfigState {
  enabled: boolean;
  updateInterval: number;
  transmitOverLora: boolean;
}

// Owner Config State
export interface OwnerConfigState {
  longName: string;
  shortName: string;
  isUnmessagable: boolean;
  isLicensed: boolean;
}

// Device Config State
export interface DeviceConfigState {
  role: number;
  nodeInfoBroadcastSecs: number;
  rebroadcastMode: number;
  tzdef: string;
  doubleTapAsButtonPress: boolean;
  disableTripleClick: boolean;
  ledHeartbeatDisabled: boolean;
  buzzerMode: number;
  buttonGpio: number;
  buzzerGpio: number;
}

// Telemetry Config State
export interface TelemetryConfigState {
  deviceUpdateInterval: number;
  deviceTelemetryEnabled: boolean;
  environmentUpdateInterval: number;
  environmentMeasurementEnabled: boolean;
  environmentScreenEnabled: boolean;
  environmentDisplayFahrenheit: boolean;
  airQualityEnabled: boolean;
  airQualityInterval: number;
  powerMeasurementEnabled: boolean;
  powerUpdateInterval: number;
  powerScreenEnabled: boolean;
  healthMeasurementEnabled: boolean;
  healthUpdateInterval: number;
  healthScreenEnabled: boolean;
}

// Status Message Config State
export interface StatusMessageConfigState {
  nodeStatus: string;
}

// Traffic Management Config State (v2.8 "non-zero implies enabled" schema).
// Protobufs commit d4f7ddb1 removed the nine bool toggles and
// position_precision_bits and reserved their tags; every knob left is a uint32
// that the firmware treats as enabled when non-zero (#5123).
/** TAK team colour + member role (#5613), firmware 2.8.0+. */
export interface TAKConfigState {
  team: number;
  role: number;
}

export interface TrafficManagementConfigState {
  positionMinIntervalSecs: number;
  nodeinfoDirectResponseMaxHops: number;
  rateLimitWindowSecs: number;
  rateLimitMaxPackets: number;
  unknownPacketThreshold: number;
}

/**
 * One entry of the repeated `broadcast_targets` list
 * (`MeshBeaconConfig.BroadcastTarget`, module_config.proto). The broadcaster
 * transmits one beacon copy per target, each on its own radio settings.
 * `preset`/`channelIndex` are `optional` on the wire (null = fall back to the
 * running config); `region` is a plain enum where 0/UNSET means "use the
 * running config region".
 *
 * `channelIndex` names a slot in the node's own channel table — the firmware
 * needs that channel's key to encrypt, so a slot the node does not have is not
 * a valid target (issue #5062).
 */
export interface BroadcastTarget {
  /** Config.LoRaConfig.ModemPreset, or null to use the running config preset. */
  preset: number | null;
  /** Config.LoRaConfig.RegionCode; 0 = UNSET (use running config region). */
  region: number;
  /** Channel-table slot (0..MAX_NUM_CHANNELS-1), or null for the preset default. */
  channelIndex: number | null;
  /** Frequency slot, 1-based, or null to derive it (firmware 2.8.2+, #6910). */
  frequencySlot: number | null;
}

/**
 * nanopb caps `broadcast_targets` at `max_count:4`
 * (`meshtastic/module_config.options`). A fifth entry does not decode, and
 * nanopb drops the **entire** ModuleConfig without an error or a log line — the
 * user just sees settings that never saved. Enforced in the editor and again
 * server-side (issue #5062).
 */
export const MESH_BEACON_MAX_TARGETS = 4;

/**
 * nanopb size caps, without the NUL terminator. Same silent whole-config drop as
 * the target cap above. The message cap was 100 until firmware 2.8.2 (#6911); we
 * hold every node to 60. Mirrors src/server/constants/meshtastic.ts.
 */
export const MESH_BEACON_MESSAGE_MAX_BYTES = 60;
export const MESH_BEACON_OFFER_NAME_MAX_BYTES = 11;
export const MESH_BEACON_OFFER_PSK_MAX_BYTES = 32;

/** Byte sizes of the capped fields as a save would send them, and whether any is over. */
export function measureMeshBeacon(
  beacon: Pick<MeshBeaconConfigState, 'broadcastMessage' | 'broadcastOfferChannelName' | 'broadcastOfferChannelPsk'>
): { messageBytes: number; nameBytes: number; pskBytes: number; tooLong: boolean } {
  const utf8 = (text: string) => new TextEncoder().encode(text).length;
  const messageBytes = utf8(beacon.broadcastMessage);
  // A blank name sends no offer channel at all (buildMeshBeaconConfigPayload).
  const offered = beacon.broadcastOfferChannelName.trim().length > 0;
  const nameBytes = offered ? utf8(beacon.broadcastOfferChannelName) : 0;
  const pskBytes = offered
    ? Math.floor((beacon.broadcastOfferChannelPsk.replace(/[^A-Za-z0-9+/_-]/g, '').length * 3) / 4)
    : 0;
  return {
    messageBytes,
    nameBytes,
    pskBytes,
    tooLong:
      messageBytes > MESH_BEACON_MESSAGE_MAX_BYTES
      || nameBytes > MESH_BEACON_OFFER_NAME_MAX_BYTES
      || pskBytes > MESH_BEACON_OFFER_PSK_MAX_BYTES,
  };
}

// MeshBeacon Config State (firmware 2.8+, #3854).
//
// The wire message packs listen/broadcast/legacy-split into a single `flags`
// bitfield (MeshBeaconConfig.Flags). We keep them as three booleans here so the
// UI can bind a checkbox each, and pack/unpack at the save/load boundary —
// see MESH_BEACON_FLAGS below.
export interface MeshBeaconConfigState {
  listenEnabled: boolean;
  broadcastEnabled: boolean;
  legacySplit: boolean;
  broadcastMessage: string;
  /** Name of the channel advertised in offer_channel; '' = advertise none. */
  broadcastOfferChannelName: string;
  /** Base64 PSK for the advertised channel. */
  broadcastOfferChannelPsk: string;
  /** The advertised channel uses AES-CCM (#6945). */
  broadcastOfferChannelUseAead: boolean;
  /** Config.LoRaConfig.RegionCode; 0 = UNSET. */
  broadcastOfferRegion: number;
  /**
   * Config.LoRaConfig.ModemPreset, or null to advertise no preset. The proto
   * field is `optional`, so null and 0 (LONG_FAST) are genuinely different.
   */
  broadcastOfferPreset: number | null;
  /** Frequency slot to advertise, 1-based, or null so receivers derive it (firmware 2.8.2+, #6910). */
  broadcastOfferFrequencySlot: number | null;
  /**
   * How often to broadcast, in seconds. Firmware enforces a 3600s (1h) minimum
   * and defaults to 3600; the UI mirrors that floor (see MESH_BEACON_MIN_INTERVAL_SECS).
   */
  broadcastIntervalSecs: number;
  /**
   * Broadcast destination list — the only way to name a transmit destination
   * since firmware consolidated the single `broadcast_on_*` fields onto it
   * (protobufs #1048 / firmware #11646, issue #5062). When non-empty the device
   * sends one beacon per entry, each on that entry's preset/region/channel; when
   * empty it sends a single beacon on the running preset/region over the primary
   * channel. Capped at MESH_BEACON_MAX_TARGETS entries by nanopb.
   */
  broadcastTargets: BroadcastTarget[];
}

/** Firmware minimum for broadcast_interval_secs (module_config.proto:920-923). */
export const MESH_BEACON_MIN_INTERVAL_SECS = 3600;

/** MeshBeaconConfig.Flags bit values (module_config.proto). */
export const MESH_BEACON_FLAGS = {
  NONE: 0,
  LISTEN_ENABLED: 1,
  BROADCAST_ENABLED: 2,
  LEGACY_SPLIT: 4,
} as const;

/** Pack the three booleans back into the wire `flags` bitfield. */
export function packMeshBeaconFlags(
  state: Pick<MeshBeaconConfigState, 'listenEnabled' | 'broadcastEnabled' | 'legacySplit'>
): number {
  return (state.listenEnabled ? MESH_BEACON_FLAGS.LISTEN_ENABLED : 0)
    | (state.broadcastEnabled ? MESH_BEACON_FLAGS.BROADCAST_ENABLED : 0)
    | (state.legacySplit ? MESH_BEACON_FLAGS.LEGACY_SPLIT : 0);
}

/** Unpack a wire `flags` bitfield into the three booleans. */
export function unpackMeshBeaconFlags(
  flags: number | undefined
): Pick<MeshBeaconConfigState, 'listenEnabled' | 'broadcastEnabled' | 'legacySplit'> {
  const f = flags ?? 0;
  return {
    listenEnabled: (f & MESH_BEACON_FLAGS.LISTEN_ENABLED) !== 0,
    broadcastEnabled: (f & MESH_BEACON_FLAGS.BROADCAST_ENABLED) !== 0,
    legacySplit: (f & MESH_BEACON_FLAGS.LEGACY_SPLIT) !== 0,
  };
}

/**
 * Normalise a `bytes` PSK from a decoded module config into base64 for display.
 *
 * The generic load-config route hands back the decoded protobuf object verbatim
 * (unlike the channel routes, which base64 it server-side), so the same field
 * can arrive as an already-base64 string, a JSON-serialised Uint8Array
 * (`{"0":1,"1":2,…}`), or a JSON-serialised Buffer (`{type:'Buffer',data:[…]}`).
 * Returns '' for absent/unrecognised input rather than throwing — a malformed
 * PSK should render as empty, not break the whole config load.
 */
export function pskToBase64(psk: unknown): string {
  if (!psk) return '';
  if (typeof psk === 'string') return psk;

  let bytes: number[] | null = null;
  if (Array.isArray(psk)) {
    bytes = psk as number[];
  } else if (psk instanceof Uint8Array) {
    bytes = Array.from(psk);
  } else if (typeof psk === 'object') {
    const obj = psk as Record<string, unknown>;
    if (Array.isArray(obj.data)) {
      bytes = obj.data as number[]; // {type:'Buffer', data:[…]}
    } else {
      // JSON-serialised Uint8Array: numeric keys in index order.
      const keys = Object.keys(obj);
      if (keys.length > 0 && keys.every((k) => /^\d+$/.test(k))) {
        bytes = keys
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => Number(obj[k]));
      }
    }
  }

  if (!bytes || bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) return '';
  return btoa(String.fromCharCode(...bytes));
}

/**
 * Build the wire config object sent to `setModuleConfig('meshbeacon', ...)` from
 * the editor state. Shared by the local (ConfigurationTab) and remote-admin
 * (AdminCommandsTab) surfaces so the omit-logic lives in exactly one place.
 *
 * The omit rules mirror the proto semantics:
 * - `offer_channel` is a whole ChannelSettings sub-message: sent only when a
 *   name is present. A blank name means "no channel", not a nameless one.
 * - `offer_preset` is `optional`: null is omitted so the device reads "no
 *   preset", which differs from sending 0 (LONG_FAST).
 * - a target's `preset` / `channelIndex` are `optional`: null is dropped so the
 *   device falls back to the running config for that field.
 * - both frequency slots are `optional` and 1-based: null and 0 are dropped, since
 *   the proto forbids sending 0.
 * - `broadcast_targets` is always included (even when empty) so removing every
 *   target actually clears the list on the device rather than leaving stale rows.
 */
export function buildMeshBeaconConfigPayload(
  beacon: MeshBeaconConfigState
): Record<string, unknown> {
  const config: Record<string, unknown> = {
    // The three checkboxes are one bitfield on the wire.
    flags: packMeshBeaconFlags(beacon),
    broadcastMessage: beacon.broadcastMessage,
    broadcastOfferRegion: beacon.broadcastOfferRegion,
    broadcastIntervalSecs: beacon.broadcastIntervalSecs,
    broadcastTargets: beacon.broadcastTargets.map((target) => {
      const entry: Record<string, unknown> = { region: target.region };
      if (target.preset !== null) entry.preset = target.preset;
      if (target.channelIndex !== null) entry.channelIndex = target.channelIndex;
      if (target.frequencySlot) entry.frequencySlot = target.frequencySlot;
      return entry;
    }),
  };

  if (beacon.broadcastOfferChannelName.trim().length > 0) {
    config.broadcastOfferChannel = {
      name: beacon.broadcastOfferChannelName,
      ...(beacon.broadcastOfferChannelPsk ? { psk: beacon.broadcastOfferChannelPsk } : {}),
      ...(beacon.broadcastOfferChannelUseAead ? { useAead: true } : {}),
    };
  }

  // `optional` field: omit to advertise no preset. Sending 0 would mean
  // LONG_FAST, a different statement.
  if (beacon.broadcastOfferPreset !== null) {
    config.broadcastOfferPreset = beacon.broadcastOfferPreset;
  }

  if (beacon.broadcastOfferFrequencySlot) {
    config.broadcastOfferFrequencySlot = beacon.broadcastOfferFrequencySlot;
  }

  return config;
}

/**
 * Parse a decoded MeshBeacon module config (as returned by the load-config
 * route) into editor state. Shared by both surfaces. Uses `??`, not `||`, so a
 * genuine 0 (e.g. UNSET region) survives, and keeps `optional` presets as null
 * when absent rather than collapsing them to LONG_FAST.
 */
export function parseMeshBeaconConfig(
  config: Record<string, unknown> | null | undefined
): Partial<MeshBeaconConfigState> {
  if (!config) return {};
  // The decoded protobuf is loosely typed; narrow each field rather than
  // reaching through `any`. A number survives (0 included); anything else falls
  // back to the default / null.
  const num = (value: unknown, fallback: number): number =>
    typeof value === 'number' ? value : fallback;
  const numOrNull = (value: unknown): number | null =>
    typeof value === 'number' ? value : null;
  const str = (value: unknown): string => (typeof value === 'string' ? value : '');
  const asRecord = (value: unknown): Record<string, unknown> =>
    (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;

  const offerChannel = asRecord(config.broadcastOfferChannel);
  const rawTargets: unknown[] = Array.isArray(config.broadcastTargets) ? config.broadcastTargets : [];
  return {
    ...unpackMeshBeaconFlags(num(config.flags, 0)),
    broadcastMessage: str(config.broadcastMessage),
    broadcastOfferChannelName: str(offerChannel.name),
    broadcastOfferChannelPsk: pskToBase64(offerChannel.psk),
    broadcastOfferChannelUseAead: offerChannel.useAead === true,
    broadcastOfferRegion: num(config.broadcastOfferRegion, 0),
    // `optional` — absent means "advertise no preset", not LONG_FAST.
    broadcastOfferPreset: numOrNull(config.broadcastOfferPreset),
    broadcastOfferFrequencySlot: numOrNull(config.broadcastOfferFrequencySlot) || null,
    // Firmware default/minimum is 3600; absence reads as that rather than 0.
    broadcastIntervalSecs: num(config.broadcastIntervalSecs, 0) || MESH_BEACON_MIN_INTERVAL_SECS,
    broadcastTargets: rawTargets.map((raw) => {
      const target = asRecord(raw);
      return {
        preset: numOrNull(target.preset),
        region: num(target.region, 0),
        channelIndex: numOrNull(target.channelIndex),
        frequencySlot: numOrNull(target.frequencySlot) || null,
      };
    }),
  };
}

// Combined Admin Commands State
export interface AdminCommandsState {
  lora: LoRaConfigState;
  position: PositionConfigState;
  mqtt: MQTTConfigState;
  security: SecurityConfigState;
  bluetooth: BluetoothConfigState;
  network: NetworkConfigState;
  neighborInfo: NeighborInfoConfigState;
  owner: OwnerConfigState;
  device: DeviceConfigState;
  telemetry: TelemetryConfigState;
  statusMessage: StatusMessageConfigState;
  trafficManagement: TrafficManagementConfigState;
  tak: TAKConfigState;
  meshBeacon: MeshBeaconConfigState;
}

// Action types
type AdminCommandsAction =
  | { type: 'SET_LORA_CONFIG'; payload: Partial<LoRaConfigState> }
  | { type: 'SET_POSITION_CONFIG'; payload: Partial<PositionConfigState> }
  | { type: 'SET_POSITION_FLAGS'; payload: Partial<PositionConfigState['positionFlags']> }
  | { type: 'SET_MQTT_CONFIG'; payload: Partial<MQTTConfigState> }
  | { type: 'SET_SECURITY_CONFIG'; payload: Partial<SecurityConfigState> }
  | { type: 'SET_BLUETOOTH_CONFIG'; payload: Partial<BluetoothConfigState> }
  | { type: 'SET_NETWORK_CONFIG'; payload: Partial<NetworkConfigState> }
  | { type: 'SET_NEIGHBORINFO_CONFIG'; payload: Partial<NeighborInfoConfigState> }
  | { type: 'SET_OWNER_CONFIG'; payload: Partial<OwnerConfigState> }
  | { type: 'SET_DEVICE_CONFIG'; payload: Partial<DeviceConfigState> }
  | { type: 'SET_TELEMETRY_CONFIG'; payload: Partial<TelemetryConfigState> }
  | { type: 'SET_STATUSMESSAGE_CONFIG'; payload: Partial<StatusMessageConfigState> }
  | { type: 'SET_TRAFFICMANAGEMENT_CONFIG'; payload: Partial<TrafficManagementConfigState> }
  | { type: 'SET_TAK_CONFIG'; payload: Partial<TAKConfigState> }
  | { type: 'SET_MESHBEACON_CONFIG'; payload: Partial<MeshBeaconConfigState> }
  | { type: 'SET_ADMIN_KEY'; payload: { index: number; value: string } }
  | { type: 'ADD_ADMIN_KEY' }
  | { type: 'REMOVE_ADMIN_KEY'; payload: number }
  | { type: 'RESET_ALL' };

const initialState: AdminCommandsState = {
  lora: {
    usePreset: true,
    modemPreset: 0,
    bandwidth: 250,
    spreadFactor: 11,
    codingRate: 8,
    frequencyOffset: 0,
    overrideFrequency: 0,
    region: 0,
    hopLimit: 3,
    txPower: 0,
    channelNum: 0,
    femLnaMode: 0, // FEM_LNA_Mode DISABLED (proto3 zero/default; firmware >= v2.7.20)
    sx126xRxBoostedGain: false,
    ignoreMqtt: false,
    configOkToMqtt: false,
    txEnabled: true,  // Default to true - never accidentally disable transmission
    overrideDutyCycle: false,
    paFanDisabled: false,
  },
  position: {
    positionBroadcastSecs: 900,
    positionSmartEnabled: true,
    fixedPosition: false,
    fixedLatitude: 0,
    fixedLongitude: 0,
    fixedAltitude: 0,
    gpsUpdateInterval: 30,
    rxGpio: undefined,
    txGpio: undefined,
    gpsEnGpio: undefined,
    broadcastSmartMinimumDistance: 50,
    broadcastSmartMinimumIntervalSecs: 30,
    gpsMode: 1,
    positionFlags: {
      altitude: false,
      altitudeMsl: false,
      geoidalSeparation: false,
      dop: false,
      hvdop: false,
      satinview: false,
      seqNo: false,
      timestamp: false,
      heading: false,
      speed: false,
    },
  },
  mqtt: {
    enabled: false,
    address: '',
    username: '',
    password: '',
    encryptionEnabled: true,
    jsonEnabled: false,
    root: '',
    tlsEnabled: false,
    proxyToClientEnabled: false,
    mapReportingEnabled: false,
    mapPublishIntervalSecs: 0,
    mapPositionPrecision: 0,
    mapShouldReportLocation: false,
    loadedForNodeNum: null,
    loadedRoot: '',
  },
  security: {
    adminKeys: [''],
    isManaged: false,
    serialEnabled: false,
    debugLogApiEnabled: false,
    adminChannelEnabled: false,
    packetSignaturePolicy: null,
    loadedPacketSignaturePolicy: null,
    firmwareVersion: null,
    loadedForNodeNum: null,
  },
  bluetooth: {
    enabled: false,
    mode: 0,
    fixedPin: 0,
  },
  network: {
    wifiEnabled: false,
    wifiSsid: '',
    wifiPsk: '',
    ntpServer: '',
    addressMode: 0,
    ipv4Address: '',
    ipv4Gateway: '',
    ipv4Subnet: '',
    ipv4Dns: '',
  },
  neighborInfo: {
    enabled: false,
    updateInterval: 14400,
    transmitOverLora: false,
  },
  owner: {
    longName: '',
    shortName: '',
    isUnmessagable: false,
    isLicensed: false,
  },
  device: {
    role: 0,
    nodeInfoBroadcastSecs: 3600,
    rebroadcastMode: 0,
    tzdef: '',
    doubleTapAsButtonPress: false,
    disableTripleClick: false,
    ledHeartbeatDisabled: false,
    buzzerMode: 0,
    buttonGpio: 0,
    buzzerGpio: 0,
  },
  telemetry: {
    deviceUpdateInterval: 900,
    deviceTelemetryEnabled: false,
    environmentUpdateInterval: 900,
    environmentMeasurementEnabled: false,
    environmentScreenEnabled: false,
    environmentDisplayFahrenheit: false,
    airQualityEnabled: false,
    airQualityInterval: 900,
    powerMeasurementEnabled: false,
    powerUpdateInterval: 900,
    powerScreenEnabled: false,
    healthMeasurementEnabled: false,
    healthUpdateInterval: 900,
    healthScreenEnabled: false,
  },
  statusMessage: {
    nodeStatus: '',
  },
  trafficManagement: {
    positionMinIntervalSecs: 0,
    nodeinfoDirectResponseMaxHops: 0,
    rateLimitWindowSecs: 0,
    rateLimitMaxPackets: 0,
    unknownPacketThreshold: 0,
  },
  tak: {
    team: 0,
    role: 0,
  },
  meshBeacon: {
    listenEnabled: false,
    broadcastEnabled: false,
    legacySplit: false,
    broadcastMessage: '',
    broadcastOfferChannelName: '',
    broadcastOfferChannelPsk: '',
    broadcastOfferChannelUseAead: false,
    broadcastOfferRegion: 0,
    broadcastOfferPreset: null,
    broadcastOfferFrequencySlot: null,
    broadcastIntervalSecs: MESH_BEACON_MIN_INTERVAL_SECS,
    broadcastTargets: [],
  },
};

function adminCommandsReducer(state: AdminCommandsState, action: AdminCommandsAction): AdminCommandsState {
  switch (action.type) {
    case 'SET_LORA_CONFIG':
      return {
        ...state,
        lora: { ...state.lora, ...action.payload },
      };
    case 'SET_POSITION_CONFIG':
      return {
        ...state,
        position: { ...state.position, ...action.payload },
      };
    case 'SET_POSITION_FLAGS':
      return {
        ...state,
        position: {
          ...state.position,
          positionFlags: { ...state.position.positionFlags, ...action.payload },
        },
      };
    case 'SET_MQTT_CONFIG':
      return {
        ...state,
        mqtt: { ...state.mqtt, ...action.payload },
      };
    case 'SET_SECURITY_CONFIG':
      return {
        ...state,
        security: { ...state.security, ...action.payload },
      };
    case 'SET_BLUETOOTH_CONFIG':
      return {
        ...state,
        bluetooth: { ...state.bluetooth, ...action.payload },
      };
    case 'SET_NETWORK_CONFIG':
      return {
        ...state,
        network: { ...state.network, ...action.payload },
      };
    case 'SET_NEIGHBORINFO_CONFIG':
      return {
        ...state,
        neighborInfo: { ...state.neighborInfo, ...action.payload },
      };
    case 'SET_OWNER_CONFIG':
      return {
        ...state,
        owner: { ...state.owner, ...action.payload },
      };
    case 'SET_DEVICE_CONFIG':
      return {
        ...state,
        device: { ...state.device, ...action.payload },
      };
    case 'SET_TELEMETRY_CONFIG':
      return {
        ...state,
        telemetry: { ...state.telemetry, ...action.payload },
      };
    case 'SET_STATUSMESSAGE_CONFIG':
      return {
        ...state,
        statusMessage: { ...state.statusMessage, ...action.payload },
      };
    case 'SET_TRAFFICMANAGEMENT_CONFIG':
      return {
        ...state,
        trafficManagement: { ...state.trafficManagement, ...action.payload },
      };
    case 'SET_TAK_CONFIG':
      return {
        ...state,
        tak: { ...state.tak, ...action.payload },
      };
    case 'SET_MESHBEACON_CONFIG':
      return {
        ...state,
        meshBeacon: { ...state.meshBeacon, ...action.payload },
      };
    case 'SET_ADMIN_KEY':
      const newKeys = [...state.security.adminKeys];
      newKeys[action.payload.index] = action.payload.value;
      return {
        ...state,
        security: { ...state.security, adminKeys: newKeys },
      };
    case 'ADD_ADMIN_KEY':
      if (state.security.adminKeys.length < 3) {
        return {
          ...state,
          security: { ...state.security, adminKeys: [...state.security.adminKeys, ''] },
        };
      }
      return state;
    case 'REMOVE_ADMIN_KEY':
      if (state.security.adminKeys.length > 1) {
        const keys = state.security.adminKeys.filter((_, i) => i !== action.payload);
        return {
          ...state,
          security: { ...state.security, adminKeys: keys },
        };
      }
      return state;
    case 'RESET_ALL':
      return initialState;
    default:
      return state;
  }
}

/**
 * Hook to manage admin commands state with useReducer
 * Consolidates 50+ useState calls into organized state management
 */
/**
 * Build the security-config state updates from a loaded remote config.
 *
 * Extracted in #5077. The payload was applied from two places — the "load all"
 * sequence and the per-section Load button — as near-identical inline copies.
 * The #4736 `loadedForNodeNum` stamp was added to the first only, so a
 * per-section security load populated the fields while leaving the Save gate
 * closed: the config could be edited and never saved to the node.
 *
 * `loadedForNodeNum` is ALWAYS stamped, including when the device reported no
 * recognised fields. The gate answers "which node did the values on screen come
 * from", which is a fact about the load, not about how many fields it carried.
 *
 * @param config    Decoded security config from the admin response.
 * @param forNodeNum The node the values were loaded from; stamped onto the gate.
 * @returns `adminKeys` when present (applied separately), and the flag updates.
 */
export function buildSecurityConfigUpdates(
  config: Record<string, unknown>,
  forNodeNum: number | null,
): { adminKeys?: string[]; updates: Record<string, unknown> } {
  const result: { adminKeys?: string[]; updates: Record<string, unknown> } = { updates: {} };

  if (Array.isArray(config.adminKeys)) {
    const keys = config.adminKeys as string[];
    result.adminKeys = keys.length === 0
      ? ['']
      : (keys.length < 3 ? [...keys, ''] : keys.slice(0, 3));
  }

  for (const field of ['isManaged', 'serialEnabled', 'debugLogApiEnabled', 'adminChannelEnabled'] as const) {
    if (config[field] !== undefined) result.updates[field] = config[field];
  }

  // #5612: always stamped, like the gate below. A load that carried no policy
  // (or one this code does not know) must read as "unknown", not keep the
  // previous node's value on screen.
  const policy = toKnownPolicy(config.packetSignaturePolicy);
  result.updates.packetSignaturePolicy = policy;
  result.updates.loadedPacketSignaturePolicy = policy;
  result.updates.firmwareVersion = typeof config.firmwareVersion === 'string' ? config.firmwareVersion : null;

  result.updates.loadedForNodeNum = forNodeNum;
  return result;
}

export function useAdminCommandsState() {
  const [state, dispatch] = useReducer(adminCommandsReducer, initialState);

  // LoRa config actions
  const setLoRaConfig = useCallback((config: Partial<LoRaConfigState>) => {
    dispatch({ type: 'SET_LORA_CONFIG', payload: config });
  }, []);

  // Position config actions
  const setPositionConfig = useCallback((config: Partial<PositionConfigState>) => {
    dispatch({ type: 'SET_POSITION_CONFIG', payload: config });
  }, []);

  const setPositionFlags = useCallback((flags: Partial<PositionConfigState['positionFlags']>) => {
    dispatch({ type: 'SET_POSITION_FLAGS', payload: flags });
  }, []);

  // Helper to load position config from API response
  const loadPositionConfig = useCallback((config: any) => {
    const positionConfig: Partial<PositionConfigState> = {};
    if (config.positionBroadcastSecs !== undefined) positionConfig.positionBroadcastSecs = config.positionBroadcastSecs;
    if (config.positionBroadcastSmartEnabled !== undefined) positionConfig.positionSmartEnabled = config.positionBroadcastSmartEnabled;
    if (config.fixedPosition !== undefined) positionConfig.fixedPosition = config.fixedPosition;
    if (config.fixedLatitude !== undefined) positionConfig.fixedLatitude = config.fixedLatitude;
    if (config.fixedLongitude !== undefined) positionConfig.fixedLongitude = config.fixedLongitude;
    if (config.fixedAltitude !== undefined) positionConfig.fixedAltitude = config.fixedAltitude;
    if (config.gpsUpdateInterval !== undefined) positionConfig.gpsUpdateInterval = config.gpsUpdateInterval;
    if (config.rxGpio !== undefined) positionConfig.rxGpio = config.rxGpio;
    if (config.txGpio !== undefined) positionConfig.txGpio = config.txGpio;
    if (config.gpsEnGpio !== undefined) positionConfig.gpsEnGpio = config.gpsEnGpio;
    if (config.broadcastSmartMinimumDistance !== undefined) positionConfig.broadcastSmartMinimumDistance = config.broadcastSmartMinimumDistance;
    if (config.broadcastSmartMinimumIntervalSecs !== undefined) positionConfig.broadcastSmartMinimumIntervalSecs = config.broadcastSmartMinimumIntervalSecs;
    if (config.gpsMode !== undefined) positionConfig.gpsMode = config.gpsMode;
    if (config.positionFlags !== undefined) {
      const decodedFlags = decodePositionFlags(config.positionFlags);
      positionConfig.positionFlags = decodedFlags;
    }
    setPositionConfig(positionConfig);
  }, [setPositionConfig]);

  // MQTT config actions
  const setMQTTConfig = useCallback((config: Partial<MQTTConfigState>) => {
    dispatch({ type: 'SET_MQTT_CONFIG', payload: config });
  }, []);

  // Security config actions
  const setSecurityConfig = useCallback((config: Partial<SecurityConfigState>) => {
    dispatch({ type: 'SET_SECURITY_CONFIG', payload: config });
  }, []);

  const setAdminKey = useCallback((index: number, value: string) => {
    dispatch({ type: 'SET_ADMIN_KEY', payload: { index, value } });
  }, []);

  const addAdminKey = useCallback(() => {
    dispatch({ type: 'ADD_ADMIN_KEY' });
  }, []);

  const removeAdminKey = useCallback((index: number) => {
    dispatch({ type: 'REMOVE_ADMIN_KEY', payload: index });
  }, []);

  // Bluetooth config actions
  const setBluetoothConfig = useCallback((config: Partial<BluetoothConfigState>) => {
    dispatch({ type: 'SET_BLUETOOTH_CONFIG', payload: config });
  }, []);

  // Network config actions
  const setNetworkConfig = useCallback((config: Partial<NetworkConfigState>) => {
    dispatch({ type: 'SET_NETWORK_CONFIG', payload: config });
  }, []);

  // NeighborInfo config actions
  const setNeighborInfoConfig = useCallback((config: Partial<NeighborInfoConfigState>) => {
    dispatch({ type: 'SET_NEIGHBORINFO_CONFIG', payload: config });
  }, []);

  // Owner config actions
  const setOwnerConfig = useCallback((config: Partial<OwnerConfigState>) => {
    dispatch({ type: 'SET_OWNER_CONFIG', payload: config });
  }, []);

  // Device config actions
  const setDeviceConfig = useCallback((config: Partial<DeviceConfigState>) => {
    dispatch({ type: 'SET_DEVICE_CONFIG', payload: config });
  }, []);

  // Telemetry config actions
  const setTelemetryConfig = useCallback((config: Partial<TelemetryConfigState>) => {
    dispatch({ type: 'SET_TELEMETRY_CONFIG', payload: config });
  }, []);

  // StatusMessage config actions
  const setStatusMessageConfig = useCallback((config: Partial<StatusMessageConfigState>) => {
    dispatch({ type: 'SET_STATUSMESSAGE_CONFIG', payload: config });
  }, []);

  // TrafficManagement config actions
  const setTrafficManagementConfig = useCallback((config: Partial<TrafficManagementConfigState>) => {
    dispatch({ type: 'SET_TRAFFICMANAGEMENT_CONFIG', payload: config });
  }, []);

  // TAK config actions (firmware 2.8+, #5613)
  const setTAKConfig = useCallback((config: Partial<TAKConfigState>) => {
    dispatch({ type: 'SET_TAK_CONFIG', payload: config });
  }, []);

  // MeshBeacon config actions (firmware 2.8+, #3854)
  const setMeshBeaconConfig = useCallback((config: Partial<MeshBeaconConfigState>) => {
    dispatch({ type: 'SET_MESHBEACON_CONFIG', payload: config });
  }, []);

  // Reset all configs
  const resetAll = useCallback(() => {
    dispatch({ type: 'RESET_ALL' });
  }, []);

  return {
    state,
    // LoRa
    setLoRaConfig,
    // Position
    setPositionConfig,
    setPositionFlags,
    loadPositionConfig,
    // MQTT
    setMQTTConfig,
    // Security
    setSecurityConfig,
    setAdminKey,
    addAdminKey,
    removeAdminKey,
    // Bluetooth
    setBluetoothConfig,
    // Network
    setNetworkConfig,
    // NeighborInfo
    setNeighborInfoConfig,
    // Owner
    setOwnerConfig,
    // Device
    setDeviceConfig,
    // Telemetry
    setTelemetryConfig,
    // StatusMessage
    setStatusMessageConfig,
    // TrafficManagement
    setTrafficManagementConfig,
    // TAK
    setTAKConfig,
    // MeshBeacon
    setMeshBeaconConfig,
    // Reset
    resetAll,
  };
}

