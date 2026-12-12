/**
 * Meshtastic Protobuf Service
 *
 * This service provides proper protobuf parsing using the official Meshtastic
 * protobuf definitions and protobufjs library.
 */
import type { WireWaypoint } from './services/waypointGeofence.js';
import { loadProtobufDefinitions, getProtobufRoot, type FromRadio, type MeshPacket } from './protobufLoader.js';
import { logger } from '../utils/logger.js';
import { PortNum, DEFAULT_HOP_LIMIT, resolveHopLimit, WANT_CONFIG_NONCE_FULL, DATA_BITFIELD_IS_AUTOMATION } from './constants/meshtastic.js';
import { decodeTakV2Payload, takV2Variant, takV2DictName, TAK_V2_UNCOMPRESSED } from './takV2Decoder.js';
import { safeJson } from './utils/redactSecrets.js';

/**
 * `Data.bitfield` fields for a client-built packet (#6449). An automation send
 * sets `is_automation` (bit 2); a manual send leaves `bitfield` absent so its
 * wire bytes are unchanged. Firmware ORs its own bits in with `|=`.
 */
export function automationBitfield(isAutomation?: boolean): { bitfield?: number } {
  return isAutomation ? { bitfield: DATA_BITFIELD_IS_AUTOMATION } : {};
}

/**
 * Hand-encode `ToRadio { want_config_id: nonce }` (field 3, varint) for when
 * the protobuf definitions are unavailable.
 */
function encodeWantConfigFallback(nonce: number): Uint8Array {
  const bytes = [0x18];
  let v = nonce >>> 0;
  while (v > 0x7f) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return new Uint8Array(bytes);
}

export class MeshtasticProtobufService {
  private static instance: MeshtasticProtobufService;
  private isInitialized = false;

  private constructor() {}

  static getInstance(): MeshtasticProtobufService {
    if (!MeshtasticProtobufService.instance) {
      MeshtasticProtobufService.instance = new MeshtasticProtobufService();
    }
    return MeshtasticProtobufService.instance;
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;

    try {
      logger.debug('🔧 Initializing Meshtastic Protobuf Service...');
      await loadProtobufDefinitions();
      this.isInitialized = true;
      logger.debug('✅ Meshtastic Protobuf Service initialized');
    } catch (error) {
      logger.error('❌ Failed to initialize protobuf service:', error);
      throw error;
    }
  }

  /**
   * Create a ToRadio message with want_config_id using proper protobuf encoding
   */
  createWantConfigRequest(nonce: number = WANT_CONFIG_NONCE_FULL): Uint8Array {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return encodeWantConfigFallback(nonce);
    }

    try {
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      // WANT_CONFIG_NONCE_FULL asks for config plus the whole NodeDB;
      // WANT_CONFIG_NONCE_ONLY_CONFIG asks for config only (#5974).
      const toRadio = ToRadio.create({
        wantConfigId: nonce
      });

      return ToRadio.encode(toRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create want_config_id request:', error);
      return encodeWantConfigFallback(nonce);
    }
  }

  /**
   * Create a traceroute request ToRadio using proper protobuf encoding.
   *
   * @param hopLimit - pass the local node's configured hop limit
   *   (`MeshtasticManager.getConfiguredHopLimit()`). The firmware sends a
   *   client-built packet at whatever hop_limit it carries — it does not
   *   substitute or cap it at `lora.hop_limit` — so this used to go out at a
   *   hardcoded 7 regardless of the node's setting, flooding further (and
   *   spending more airtime) than any other traffic the node originates.
   *   Meshtastic Python resolves traceroute hops the same way, from
   *   `localConfig.lora.hop_limit`.
   */
  createTracerouteMessage(destination: number, channel?: number, hopLimit: number = DEFAULT_HOP_LIMIT, packetId?: number, isAutomation: boolean = false): Uint8Array {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return new Uint8Array();
    }

    try {
      // Create the RouteDiscovery message (empty for request)
      const RouteDiscovery = root.lookupType('meshtastic.RouteDiscovery');
      const routeDiscovery = RouteDiscovery.create({
        route: []
      });

      // Encode the RouteDiscovery as payload
      const payload = RouteDiscovery.encode(routeDiscovery).finish();

      // Create the Data message with TRACEROUTE_APP portnum
      const Data = root.lookupType('meshtastic.Data');
      const dataMessage = Data.create({
        portnum: PortNum.TRACEROUTE_APP,
        payload: payload,
        dest: destination,
        wantResponse: true,
        ...automationBitfield(isAutomation),
      });

      // Create the MeshPacket
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const meshPacket = MeshPacket.create({
        to: destination,
        channel: channel || 0,
        decoded: dataMessage,
        wantAck: false, // Traceroute doesn't need ack
        hopLimit: resolveHopLimit(hopLimit),
        // Left unset by default so the firmware assigns one. A caller that has
        // to recognise the packet later (automation tagging, #5414) passes its own.
        ...(packetId ? { id: packetId >>> 0 } : {}),
      });

      // Create the ToRadio message
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.create({
        packet: meshPacket
      });

      return ToRadio.encode(toRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create traceroute message:', error);
      return new Uint8Array();
    }
  }

  /**
   * Create a position request ToRadio: an EMPTY Position with wantResponse=true.
   *
   * The request never carries our own coordinates (#6047). A request with
   * lat/lon goes through Traffic Management position dedup on relays, which
   * can drop it silently (no NAK), while an empty request is never deduped.
   * The target's reply does not depend on the request's contents, and our
   * own position still reaches the mesh through normal position broadcasts.
   */
  createPositionRequestMessage(
    destination: number,
    channel?: number,
    hopLimit: number = DEFAULT_HOP_LIMIT,
    isAutomation: boolean = false
  ): { data: Uint8Array; packetId: number; requestId: number } {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }

    try {
      // Generate a unique packet ID (Meshtastic uses 32-bit unsigned integers)
      const packetId = Math.floor(Math.random() * 0xffffffff);
      const requestId = Math.floor(Math.random() * 0xffffffff);

      // Empty Position payload: a pure request (#6047).
      const Position = root.lookupType('meshtastic.Position');
      const payload = Position.encode(Position.create({})).finish();

      // For broadcast (0xFFFFFFFF), don't request response or ACK — just broadcast position
      const isBroadcast = destination === 0xFFFFFFFF;

      // Create the Data message with POSITION_APP portnum
      const Data = root.lookupType('meshtastic.Data');
      const dataMessage = Data.create({
        portnum: PortNum.POSITION_APP,
        payload: payload,
        dest: destination,
        wantResponse: !isBroadcast, // Only request position exchange for unicast
        requestId: requestId,
        ...automationBitfield(isAutomation),
      });

      // Create the MeshPacket with explicit ID
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const meshPacket = MeshPacket.create({
        id: packetId,
        to: destination,
        channel: channel || 0,
        decoded: dataMessage,
        wantAck: !isBroadcast, // Broadcast packets don't get ACKed
        hopLimit: resolveHopLimit(hopLimit) // Caller passes the node's configured hop limit
      });

      // Create the ToRadio message
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.create({
        packet: meshPacket
      });

      return { data: ToRadio.encode(toRadio).finish(), packetId, requestId };
    } catch (error) {
      logger.error('❌ Failed to create position exchange message:', error);
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }
  }

  /**
   * Create a NodeInfo request ToRadio using proper protobuf encoding
   * This sends a User message with wantResponse=true to request the destination node's user info
   * Similar to "Exchange Node Info" feature in mobile apps - triggers key exchange
   */
  createNodeInfoRequestMessage(
    destination: number,
    channel?: number,
    userInfo?: { id: string; longName: string; shortName: string; hwModel?: number; role?: number; publicKey?: Uint8Array },
    hopLimit: number = DEFAULT_HOP_LIMIT,
    isAutomation: boolean = false
  ): { data: Uint8Array; packetId: number; requestId: number } {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }

    try {
      // Generate a unique packet ID (Meshtastic uses 32-bit unsigned integers)
      const packetId = Math.floor(Math.random() * 0xffffffff);
      const requestId = Math.floor(Math.random() * 0xffffffff);

      // Create User message for nodeinfo exchange
      // According to Meshtastic protocol: send your user info with wantResponse=true to exchange user info
      const User = root.lookupType('meshtastic.User');
      const userData: any = {};

      if (userInfo) {
        // Send actual user info for exchange
        userData.id = userInfo.id;
        userData.longName = userInfo.longName;
        userData.shortName = userInfo.shortName;
        if (userInfo.hwModel !== undefined) {
          userData.hwModel = userInfo.hwModel;
        }
        if (userInfo.role !== undefined) {
          userData.role = userInfo.role;
        }
        // NOTE: a DB-cached publicKey is never sent. Broadcasting a stale key
        // would teach other nodes the wrong identity (#2275). The one exception
        // is a Reliable PKI priming send (#5691), whose whole purpose is to give
        // the node our key: the caller passes the key the radio itself reported
        // in its security config on this connection, and only a 32-byte one.
        if (userInfo.publicKey && userInfo.publicKey.length === 32) {
          userData.publicKey = userInfo.publicKey;
        }
      }
      // If no user info provided, send empty user (fallback behavior)

      const userMessage = User.create(userData);

      // Encode the User as payload
      const payload = User.encode(userMessage).finish();

      // Create the Data message with NODEINFO_APP portnum
      const Data = root.lookupType('meshtastic.Data');
      const dataMessage = Data.create({
        portnum: PortNum.NODEINFO_APP,
        payload: payload,
        dest: destination,
        wantResponse: true, // Request nodeinfo exchange from destination
        requestId: requestId,
        ...automationBitfield(isAutomation),
      });

      // Create the MeshPacket with explicit ID
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const meshPacket = MeshPacket.create({
        id: packetId,
        to: destination,
        channel: channel || 0,
        decoded: dataMessage,
        wantAck: true, // We want to know if the message was delivered
        hopLimit: resolveHopLimit(hopLimit) // Caller passes the node's configured hop limit
      });

      // Create the ToRadio message
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.create({
        packet: meshPacket
      });

      return { data: ToRadio.encode(toRadio).finish(), packetId, requestId };
    } catch (error) {
      logger.error('❌ Failed to create nodeinfo exchange message:', error);
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }
  }

  /**
   * Create a telemetry request ToRadio to request LocalStats from a node
   * This sends an empty telemetry packet with wantResponse=true to request stats
   */
  createTelemetryRequestMessage(
    destination: number,
    channel?: number,
    telemetryType?: 'device' | 'environment' | 'airQuality' | 'power' | 'localStats',
    hopLimit: number = DEFAULT_HOP_LIMIT,
    isAutomation: boolean = false
  ): { data: Uint8Array; packetId: number; requestId: number } {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }

    try {
      // Generate unique IDs
      const packetId = Math.floor(Math.random() * 0xffffffff);
      const requestId = Math.floor(Math.random() * 0xffffffff);

      // Create Telemetry message with appropriate variant based on telemetryType
      const Telemetry = root.lookupType('meshtastic.Telemetry');
      let telemetryPayload: { deviceMetrics?: object; environmentMetrics?: object; airQualityMetrics?: object; powerMetrics?: object; localStats?: object } = {};

      // Set the appropriate empty variant to request that telemetry type
      switch (telemetryType) {
        case 'device': {
          const DeviceMetrics = root.lookupType('meshtastic.DeviceMetrics');
          telemetryPayload = { deviceMetrics: DeviceMetrics.create({}) };
          break;
        }
        case 'environment': {
          const EnvironmentMetrics = root.lookupType('meshtastic.EnvironmentMetrics');
          telemetryPayload = { environmentMetrics: EnvironmentMetrics.create({}) };
          break;
        }
        case 'airQuality': {
          const AirQualityMetrics = root.lookupType('meshtastic.AirQualityMetrics');
          telemetryPayload = { airQualityMetrics: AirQualityMetrics.create({}) };
          break;
        }
        case 'power': {
          const PowerMetrics = root.lookupType('meshtastic.PowerMetrics');
          telemetryPayload = { powerMetrics: PowerMetrics.create({}) };
          break;
        }
        case 'localStats': {
          // The firmware reply echoes the request variant, so to receive LocalStats
          // from a remote node we must request the local_stats variant explicitly
          // (an empty body — only the variant tag matters). See issue #3398.
          const LocalStats = root.lookupType('meshtastic.LocalStats');
          telemetryPayload = { localStats: LocalStats.create({}) };
          break;
        }
        default: {
          // No type specified - request general telemetry (device metrics by default)
          const DeviceMetrics = root.lookupType('meshtastic.DeviceMetrics');
          telemetryPayload = { deviceMetrics: DeviceMetrics.create({}) };
        }
      }

      const telemetryMessage = Telemetry.create(telemetryPayload);

      // Encode the Telemetry as payload
      const payload = Telemetry.encode(telemetryMessage).finish();

      // Create Data message with TELEMETRY_APP portnum
      const Data = root.lookupType('meshtastic.Data');
      const dataMessage = Data.create({
        portnum: PortNum.TELEMETRY_APP,
        payload: payload,
        dest: destination,
        wantResponse: true, // Request telemetry from destination
        requestId: requestId,
        ...automationBitfield(isAutomation),
      });

      // Create MeshPacket with explicit ID
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const meshPacket = MeshPacket.create({
        id: packetId,
        to: destination,
        channel: channel || 0,
        decoded: dataMessage,
        wantAck: true, // Want delivery confirmation
        hopLimit: resolveHopLimit(hopLimit) // Caller passes the configured hop limit, or sizes it to the target's distance
      });

      // Create ToRadio message
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.create({
        packet: meshPacket
      });

      return { data: ToRadio.encode(toRadio).finish(), packetId, requestId };
    } catch (error) {
      logger.error('❌ Failed to create telemetry request message:', error);
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }
  }

  /**
   * Create a neighbor info request ToRadio to request NeighborInfo from a remote node
   * This sends an empty NeighborInfo packet with wantResponse=true to request neighbor data
   * Note: Target node must have NeighborInfo module enabled; firmware rate-limits responses to 1 per 3 minutes
   */
  createNeighborInfoRequestMessage(
    destination: number,
    channel?: number,
    hopLimit: number = DEFAULT_HOP_LIMIT,
    isAutomation: boolean = false
  ): { data: Uint8Array; packetId: number; requestId: number } {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }

    try {
      // Generate unique IDs
      const packetId = Math.floor(Math.random() * 0xffffffff);
      const requestId = Math.floor(Math.random() * 0xffffffff);

      // Create empty NeighborInfo message (request format)
      const NeighborInfo = root.lookupType('meshtastic.NeighborInfo');
      const neighborInfoMessage = NeighborInfo.create({});

      // Encode the NeighborInfo as payload
      const payload = NeighborInfo.encode(neighborInfoMessage).finish();

      // Create Data message with NEIGHBORINFO_APP portnum
      const Data = root.lookupType('meshtastic.Data');
      const dataMessage = Data.create({
        portnum: PortNum.NEIGHBORINFO_APP,
        payload: payload,
        dest: destination,
        wantResponse: true, // Request neighbor info from destination
        requestId: requestId,
        ...automationBitfield(isAutomation),
      });

      // Create MeshPacket with explicit ID
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const meshPacket = MeshPacket.create({
        id: packetId,
        to: destination,
        channel: channel || 0,
        decoded: dataMessage,
        wantAck: true, // Want delivery confirmation
        hopLimit: resolveHopLimit(hopLimit) // Caller passes the node's configured hop limit
      });

      // Create ToRadio message
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.create({
        packet: meshPacket
      });

      return { data: ToRadio.encode(toRadio).finish(), packetId, requestId };
    } catch (error) {
      logger.error('❌ Failed to create neighbor info request message:', error);
      return { data: new Uint8Array(), packetId: 0, requestId: 0 };
    }
  }

  /**
   * Create a text message ToRadio using proper protobuf encoding
   */
  createTextMessage(text: string, destination?: number, channel?: number, replyId?: number, emoji?: number, pkiEncrypted?: boolean, hopLimit?: number, isAutomation: boolean = false): { data: Uint8Array; messageId: number } {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return { data: new Uint8Array(), messageId: 0 };
    }

    try {
      // Create the Data message with text payload
      const Data = root.lookupType('meshtastic.Data');
      const dataMessage = Data.create({
        portnum: PortNum.TEXT_MESSAGE_APP,
        payload: new TextEncoder().encode(text),
        replyId: replyId,
        emoji: emoji,
        ...automationBitfield(isAutomation),
      });

      // Generate a unique message ID so we can track this message
      const messageId = Math.floor(Math.random() * 0xFFFFFFFF);

      // Create the MeshPacket
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      // Ensure channel is valid (0-7) for Meshtastic, default to 0 if invalid
      const validChannel = (channel !== undefined && channel >= 0 && channel <= 7) ? channel : 0;
      const meshPacketFields: any = {
        id: messageId,
        to: destination || 0xFFFFFFFF, // Broadcast if no destination
        channel: validChannel,
        decoded: dataMessage,
        wantAck: true,
      };
      if (pkiEncrypted) {
        meshPacketFields.pkiEncrypted = true;
      }
      // Hop-limit override (#5121). Undefined leaves hop_limit unset so the
      // firmware applies the node's own lora.hop_limit. Zero has to drop
      // want_ack: Router.cpp rewrites hop_limit 0 on a want_ack packet from the
      // phone API to the node default, so a zero-hop send with an ACK request
      // would silently go out at full reach.
      if (hopLimit !== undefined) {
        meshPacketFields.hopLimit = hopLimit;
        if (hopLimit === 0) meshPacketFields.wantAck = false;
      }
      const meshPacket = MeshPacket.create(meshPacketFields);

      logger.debug(`📤 Creating MeshPacket - ID: ${messageId}, to: ${(meshPacket as any).to.toString(16)}, channel: ${validChannel}, wantAck: ${(meshPacket as any).wantAck}`);

      // Create the ToRadio message
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.create({
        packet: meshPacket
      });

      return { data: ToRadio.encode(toRadio).finish(), messageId };
    } catch (error) {
      logger.error('❌ Failed to create text message:', error);
      return { data: new Uint8Array(), messageId: 0 };
    }
  }

  /**
   * Create a Waypoint ToRadio using proper protobuf encoding.
   *
   * Caller passes already-validated waypoint fields. To send a delete
   * tombstone, use a non-zero past epoch (e.g. `expire = 1`) — that matches
   * the Meshtastic-Apple convention. `expire = 0` means "no expiration" and
   * is NOT treated as a delete by other clients.
   *
   * `options.hopLimit` is the already-resolved wire value (the caller clamps it
   * to the node's configured limit, #5482). Omitted, the packet leaves
   * `hop_limit` unset and the firmware applies the node's own value. A DM sent
   * with hop limit 0 goes out without `want_ack`: the firmware rewrites hop 0 to
   * the node default on want_ack packets from the phone API (#5121).
   */
  createWaypointMessage(waypoint: WireWaypoint, options?: { destination?: number; channel?: number; hopLimit?: number; isAutomation?: boolean }): { data: Uint8Array; packetId: number } {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return { data: new Uint8Array(), packetId: 0 };
    }

    try {
      const Waypoint = root.lookupType('meshtastic.Waypoint');
      const waypointPayload: any = {
        id: waypoint.id,
        latitudeI: Math.round(waypoint.latitude * 1e7),
        longitudeI: Math.round(waypoint.longitude * 1e7),
        expire: waypoint.expire,
        lockedTo: waypoint.lockedTo ?? 0,
        name: waypoint.name ?? '',
        description: waypoint.description ?? '',
        icon: waypoint.icon ?? 0,
      };
      // Geofence fields 9-13 (#5922). Only set when present, so a waypoint
      // without a geofence encodes exactly as it did before.
      if (waypoint.geofenceRadiusM && waypoint.geofenceRadiusM > 0) {
        waypointPayload.geofenceRadius = Math.round(waypoint.geofenceRadiusM);
      }
      if (waypoint.boundingBox) {
        waypointPayload.boundingBox = {
          longitudeWestI: Math.round(waypoint.boundingBox.west * 1e7),
          latitudeSouthI: Math.round(waypoint.boundingBox.south * 1e7),
          longitudeEastI: Math.round(waypoint.boundingBox.east * 1e7),
          latitudeNorthI: Math.round(waypoint.boundingBox.north * 1e7),
        };
      }
      if (waypoint.notifyOnEnter) waypointPayload.notifyOnEnter = true;
      if (waypoint.notifyOnExit) waypointPayload.notifyOnExit = true;
      if (waypoint.notifyFavoritesOnly) waypointPayload.notifyFavoritesOnly = true;
      const wpMessage = Waypoint.create(waypointPayload);
      const payload = Waypoint.encode(wpMessage).finish();

      const Data = root.lookupType('meshtastic.Data');
      const dataMessage = Data.create({
        portnum: PortNum.WAYPOINT_APP,
        payload,
        ...automationBitfield(options?.isAutomation),
      });

      const packetId = Math.floor(Math.random() * 0xffffffff);
      const destination = options?.destination ?? 0xffffffff;
      const validChannel = (options?.channel !== undefined && options.channel >= 0 && options.channel <= 7) ? options.channel : 0;
      const isBroadcast = destination === 0xffffffff;

      const hopLimit = options?.hopLimit;
      const hasHopLimit = hopLimit !== undefined && Number.isInteger(hopLimit) && hopLimit >= 0 && hopLimit <= 7;
      const zeroHop = hasHopLimit && hopLimit === 0;

      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const packetFields: Record<string, unknown> = {
        id: packetId,
        to: destination,
        channel: validChannel,
        decoded: dataMessage,
        wantAck: !isBroadcast && !zeroHop,
      };
      if (hasHopLimit) packetFields.hopLimit = hopLimit;
      const meshPacket = MeshPacket.create(packetFields);

      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.create({ packet: meshPacket });
      return { data: ToRadio.encode(toRadio).finish(), packetId };
    } catch (error) {
      logger.error('❌ Failed to create waypoint message:', error);
      return { data: new Uint8Array(), packetId: 0 };
    }
  }

  /**
   * Parse multiple concatenated FromRadio messages from a buffer
   *
   * The HTTP API returns concatenated FromRadio messages without message-level length prefixes.
   * We need to manually parse each message by reading the protobuf wire format.
   */
  async parseMultipleMessages(data: Uint8Array): Promise<Array<{ type: string; data: any }>> {
    const messages: Array<{ type: string; data: any }> = [];

    if (data.length === 0) return messages;

    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return messages;
    }

    try {
      const FromRadio = root.lookupType('meshtastic.FromRadio');
      const { default: protobufjs } = await import('protobufjs');

      let offset = 0;

      while (offset < data.length) {
        try {
          // Create a reader for the remaining data
          const remainingData = data.subarray(offset);
          const reader = protobufjs.Reader.create(remainingData);

          // Track initial position
          const initialPos = reader.pos;
          let lastValidPos = initialPos;
          const seenFields = new Set<number>();

          // Read fields until we can't read anymore or hit a repeated field
          while (reader.pos < reader.len) {
            const posBeforeTag = reader.pos;
            const tag = reader.uint32();
            const fieldNumber = tag >>> 3;
            const wireType = tag & 7;

            // Check if this is a valid FromRadio field (fields 1-16)
            if (fieldNumber < 1 || fieldNumber > 16) {
              reader.pos = lastValidPos;
              break;
            }

            // KEY INSIGHT: If we see a field number we've already seen, this is a NEW message!
            // FromRadio fields are all optional and NOT repeated
            if (seenFields.has(fieldNumber)) {
              logger.debug(`🔍 Field ${fieldNumber} repeated at offset ${offset + posBeforeTag} - new message starts here`);
              // Rewind to before this tag
              reader.pos = posBeforeTag;
              break;
            }

            seenFields.add(fieldNumber);
            lastValidPos = reader.pos;

            // Skip the field data
            try {
              reader.skipType(wireType);
              lastValidPos = reader.pos;
            } catch (_skipError) {
              logger.debug(`⚠️ Error skipping field ${fieldNumber} at offset ${offset + posBeforeTag}`);
              reader.pos = lastValidPos;
              break;
            }
          }

          // Now decode the message properly from the identified range
          const messageLength = lastValidPos - initialPos;
          if (messageLength > 0) {
            const messageData = remainingData.subarray(0, messageLength);
            const messageReader = protobufjs.Reader.create(messageData);
            const decodedMessage = FromRadio.decode(messageReader) as FromRadio;

            logger.debug(`📦 Decoded FromRadio at offset ${offset}, length ${messageLength}, next offset ${offset + messageLength}`);

            // Extract the actual message
            if (decodedMessage.packet) {
              // Check if decoded is Uint8Array and manually decode it as a Data message
              if (decodedMessage.packet.decoded && decodedMessage.packet.decoded instanceof Uint8Array) {
                try {
                  const Data = root.lookupType('meshtastic.Data');
                  const decodedData = Data.decode(decodedMessage.packet.decoded);
                  (decodedMessage.packet as any).decoded = decodedData;
                } catch (e) {
                  logger.error('❌ Failed to manually decode Data:', e);
                }
              }

              messages.push({ type: 'meshPacket', data: decodedMessage.packet });
            } else if (decodedMessage.myInfo) {
              messages.push({ type: 'myInfo', data: decodedMessage.myInfo });
            } else if (decodedMessage.nodeInfo) {
              messages.push({ type: 'nodeInfo', data: decodedMessage.nodeInfo });
            } else if (decodedMessage.config) {
              messages.push({ type: 'config', data: decodedMessage.config });
            } else if (decodedMessage.channel) {
              messages.push({ type: 'channel', data: decodedMessage.channel });
            } else if (decodedMessage.metadata) {
              messages.push({ type: 'metadata', data: decodedMessage.metadata });
            } else {
              messages.push({ type: 'fromRadio', data: decodedMessage });
            }

            offset += messageLength;
          } else {
            logger.debug(`⚠️ No valid message data at offset ${offset}`);
            break;
          }
        } catch (error) {
          logger.debug(`⚠️ Error decoding message at offset ${offset}:`, (error as Error).message);
          break;
        }
      }

      logger.debug(`✅ Successfully parsed ${messages.length} FromRadio messages`);
    } catch (error) {
      logger.error('❌ Error parsing multiple messages:', error);
    }

    return messages;
  }

  /**
   * Parse any incoming data and attempt to decode as various message types
   */
  parseIncomingData(data: Uint8Array): {
    type: string;
    data: any;
  } | null {
    logger.debug('🔍 Parsing incoming data with Meshtastic protobuf service');

    if (data.length === 0) return null;

    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      // Try to decode as FromRadio message first
      const FromRadio = root.lookupType('meshtastic.FromRadio');
      const fromRadio = FromRadio.decode(data) as FromRadio;

      logger.debug('📦 Decoded FromRadio message:', {
        id: fromRadio.id,
        hasPacket: !!fromRadio.packet,
        hasMyInfo: !!fromRadio.myInfo,
        hasNodeInfo: !!fromRadio.nodeInfo,
        hasConfig: !!fromRadio.config,
        hasChannel: !!fromRadio.channel,
        hasMetadata: !!fromRadio.metadata,
        hasModuleConfig: !!fromRadio.moduleConfig,
        configCompleteId: fromRadio.configCompleteId,
        hasClientNotification: !!(fromRadio as any).clientNotification,
        hasLogRecord: !!(fromRadio as any).logRecord,
        hasQueueStatus: !!(fromRadio as any).queueStatus,
        hasFileInfo: !!(fromRadio as any).fileInfo
      });

      // Debug: dump all keys of fromRadio for genuinely unknown messages. Exclude
      // clientNotification (handled below) so it doesn't trigger the JSON.stringify.
      if (!fromRadio.packet && !fromRadio.myInfo && !fromRadio.nodeInfo && !fromRadio.config &&
          !fromRadio.channel && !fromRadio.metadata && !fromRadio.moduleConfig && !fromRadio.configCompleteId &&
          !(fromRadio as any).clientNotification) {
        logger.debug('🔍 DEBUG: All FromRadio keys:', Object.keys(fromRadio));
        logger.debug('🔍 DEBUG: Full FromRadio object:', safeJson(fromRadio, 2));
      }

      if (fromRadio.packet) {
        if (fromRadio.packet.decoded && fromRadio.packet.decoded instanceof Uint8Array) {
          try {
            const Data = root.lookupType('meshtastic.Data');
            const decodedData = Data.decode(fromRadio.packet.decoded);
            (fromRadio.packet as any).decoded = decodedData;
            logger.debug('✅ Manually decoded Data message in parseIncomingData');
          } catch (e) {
            logger.error('❌ Failed to manually decode Data in parseIncomingData:', e);
          }
        }

        return {
          type: 'meshPacket',
          data: fromRadio.packet
        };
      } else if (fromRadio.myInfo) {
        return {
          type: 'myInfo',
          data: fromRadio.myInfo
        };
      } else if (fromRadio.nodeInfo) {
        return {
          type: 'nodeInfo',
          data: fromRadio.nodeInfo
        };
      } else if (fromRadio.metadata) {
        return {
          type: 'metadata',
          data: fromRadio.metadata
        };
      } else if (fromRadio.config) {
        return {
          type: 'config',
          data: fromRadio.config
        };
      } else if (fromRadio.channel) {
        return {
          type: 'channel',
          data: fromRadio.channel
        };
      } else if (fromRadio.moduleConfig) {
        return {
          type: 'moduleConfig',
          data: fromRadio.moduleConfig
        };
      } else if (fromRadio.configCompleteId) {
        return {
          type: 'configComplete',
          data: { configCompleteId: fromRadio.configCompleteId }
        };
      } else if ((fromRadio as any).mqttClientProxyMessage) {
        const m = (fromRadio as any).mqttClientProxyMessage;
        return {
          type: 'mqttClientProxyMessage',
          data: {
            topic: typeof m.topic === 'string' ? m.topic : '',
            data: m.data instanceof Uint8Array ? m.data : (m.data ? new Uint8Array(m.data) : new Uint8Array()),
            text: typeof m.text === 'string' ? m.text : undefined,
            retained: !!m.retained,
          },
        };
      } else if ((fromRadio as any).clientNotification) {
        // FromRadio.ClientNotification (field 16): a message from the connected
        // node about its own operation (duty-cycle limits, config errors,
        // duplicate-key warnings, and — on firmware 2.8 — favorite/ignore cap
        // refusals). Surfaced to the UI by the manager. See clientNotificationPolicy.
        const cn = (fromRadio as any).clientNotification;
        return {
          type: 'clientNotification',
          data: {
            level: typeof cn.level === 'number' ? cn.level : 0,
            message: typeof cn.message === 'string' ? cn.message : '',
            replyId: cn.replyId ?? undefined,
            time: cn.time ?? undefined,
            // Key-verification handshake variants (payload_variant 11–13) are an
            // interactive flow we don't implement — flag so they aren't toasted.
            isKeyVerification: !!(
              cn.keyVerificationNumberInform ||
              cn.keyVerificationNumberRequest ||
              cn.keyVerificationFinal
            ),
          },
        };
      } else {
        return {
          type: 'fromRadio',
          data: fromRadio
        };
      }
    } catch (error) {
      logger.debug('⚠️ Failed to decode as FromRadio, trying as MeshPacket:', (error as Error).message);

      try {
        // Try to decode directly as MeshPacket
        const MeshPacket = root.lookupType('meshtastic.MeshPacket');
        const meshPacket = MeshPacket.decode(data) as MeshPacket;

        logger.debug('📦 Decoded MeshPacket directly:', {
          from: meshPacket.from,
          to: meshPacket.to,
          id: meshPacket.id,
          channel: meshPacket.channel,
          hasDecoded: !!meshPacket.decoded
        });

        return {
          type: 'meshPacket',
          data: meshPacket
        };
      } catch (meshPacketError) {
        logger.debug('⚠️ Failed to decode as MeshPacket:', (meshPacketError as Error).message);
        return null;
      }
    }
  }


  /**
   * Process payload based on port number using protobuf definitions
   */
  processPayload(portnum: number, payload: Uint8Array): any {
    logger.debug(`🔍 Processing payload for port ${portnum} (${this.getPortNumName(portnum)})`);

    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return payload;
    }

    try {
      switch (portnum) {
        case PortNum.TEXT_MESSAGE_APP:
          return new TextDecoder('utf-8').decode(payload);

        case PortNum.POSITION_APP:
          const Position = root.lookupType('meshtastic.Position');
          const position = Position.decode(payload);
          return position;

        case PortNum.NODEINFO_APP:
          const User = root.lookupType('meshtastic.User');
          const user = User.decode(payload);
          return user;

        case PortNum.ROUTING_APP:
          const Routing = root.lookupType('meshtastic.Routing');
          const routing = Routing.decode(payload);
          return routing;

        case PortNum.PAXCOUNTER_APP:
          const Paxcount = root.lookupType('meshtastic.Paxcount');
          const paxcount = Paxcount.decode(payload);
          return paxcount;

        case PortNum.TELEMETRY_APP:
          const Telemetry = root.lookupType('meshtastic.Telemetry');
          const telemetry = Telemetry.decode(payload);
          return telemetry;

        case PortNum.TRACEROUTE_APP:
          const RouteDiscovery = root.lookupType('meshtastic.RouteDiscovery');
          const routeDiscovery = RouteDiscovery.decode(payload);
          return routeDiscovery;

        case PortNum.NEIGHBORINFO_APP:
          const NeighborInfo = root.lookupType('meshtastic.NeighborInfo');
          const neighborInfo = NeighborInfo.decode(payload);
          return neighborInfo;

        case PortNum.STORE_FORWARD_APP:
          const StoreAndForward = root.lookupType('meshtastic.StoreAndForward');
          const sfMsg = StoreAndForward.decode(payload);
          return sfMsg;

        case PortNum.WAYPOINT_APP:
          const Waypoint = root.lookupType('meshtastic.Waypoint');
          const waypoint = Waypoint.decode(payload);
          return waypoint;

        case PortNum.MESH_BEACON_APP: {
          // MeshBeacon (firmware 2.8+, #3854): beacon-mode broadcast carrying a
          // text message plus an optional channel/region/preset "offer".
          const MeshBeacon = root.lookupType('meshtastic.MeshBeacon');
          return MeshBeacon.decode(payload);
        }

        case PortNum.MAP_REPORT_APP: {
          // MapReport (#6799): a gateway's own unencrypted report on `<root>/2/map/`.
          const MapReport = root.lookupType('meshtastic.MapReport');
          return MapReport.decode(payload);
        }

        case PortNum.NODE_STATUS_APP: {
          // StatusMessage (firmware 2.7.20+/2.8, #4818): the node's self-set
          // status string (max 80 chars), broadcast on change and ~every 12h.
          const StatusMessage = root.lookupType('meshtastic.StatusMessage');
          return StatusMessage.decode(payload);
        }

        case PortNum.ATAK_PLUGIN: {
          // TAKPacket (ATAK plugin, portnum 72): oneof PLI/GeoChat/detail payload_variant.
          const TAKPacket = root.lookupType('meshtastic.TAKPacket');
          return TAKPacket.decode(payload); // throws are caught by the outer try/catch → returns raw payload
        }

        case PortNum.ATAK_PLUGIN_V2: {
          // TAKPacketV2 (portnum 78, #4317): wire is [1 flags byte][zstd body
          // with magic stripped] against a shared dictionary, or [0xFF][raw
          // protobuf]. decodeTakV2Payload returns null on any failure
          // (missing dictionary/native module, corrupt frame, unknown dict
          // ID) → return the raw payload, the same contract as an
          // undecodable port.
          return decodeTakV2Payload(payload, root) ?? payload;
        }

        default:
          logger.debug(`⚠️ Unhandled port number: ${portnum}`);
          return payload;
      }
    } catch (error) {
      logger.error(`❌ Failed to decode payload for port ${portnum}:`, error);
      return payload;
    }
  }

  /**
   * Normalize portnum to a number, handling both numeric and string enum values
   * protobufjs can return enums as either numbers or strings depending on configuration
   */
  normalizePortNum(portnum: number | string | undefined): number | undefined {
    if (portnum === undefined || portnum === null) {
      return undefined;
    }

    // If it's already a number, return it
    if (typeof portnum === 'number') {
      return portnum;
    }

    // If it's a string, map it to the numeric value
    if (typeof portnum === 'string') {
      const portNumMap: { [key: string]: number } = {
        'UNKNOWN_APP': 0,
        'TEXT_MESSAGE_APP': 1,
        'REMOTE_HARDWARE_APP': 2,
        'POSITION_APP': 3,
        'NODEINFO_APP': 4,
        'ROUTING_APP': 5,
        'ADMIN_APP': 6,
        'TEXT_MESSAGE_COMPRESSED_APP': 7,
        'WAYPOINT_APP': 8,
        'AUDIO_APP': 9,
        'DETECTION_SENSOR_APP': 10,
        'ALERT_APP': 11,
        'KEY_VERIFICATION_APP': 12,
        'REPLY_APP': 32,
        'IP_TUNNEL_APP': 33,
        'PAXCOUNTER_APP': 34,
        'STORE_FORWARD_PLUSPLUS_APP': 35,
        'NODE_STATUS_APP': 36,
        'MESH_BEACON_APP': 37,
        'SERIAL_APP': 64,
        'STORE_FORWARD_APP': 65,
        'RANGE_TEST_APP': 66,
        'TELEMETRY_APP': 67,
        'ZPS_APP': 68,
        'SIMULATOR_APP': 69,
        'TRACEROUTE_APP': 70,
        'NEIGHBORINFO_APP': 71,
        'ATAK_PLUGIN': 72,
        'MAP_REPORT_APP': 73,
        'POWERSTRESS_APP': 74,
        'LORAWAN_BRIDGE': 75,
        'RETICULUM_TUNNEL_APP': 76,
        'CAYENNE_APP': 77,
        'ATAK_PLUGIN_V2': 78,
        'LORA_OTA_APP': 79,
        'GROUPALARM_APP': 112,
        'PRIVATE_APP': 256,
        'ATAK_FORWARDER': 257,
        'MAX': 511
      };

      const normalized = portNumMap[portnum];
      if (normalized !== undefined) {
        logger.debug(`🔄 Normalized portnum string "${portnum}" to number ${normalized}`);
        return normalized;
      }

      logger.warn(`⚠️ Unknown portnum string value: "${portnum}"`);
      return undefined;
    }

    logger.warn(`⚠️ Unexpected portnum type: ${typeof portnum}, value: ${portnum}`);
    return undefined;
  }

  /**
   * Get human-readable port number name
   */
  getPortNumName(portnum: number | string | undefined): string {
    // Normalize the portnum first
    const normalizedPortNum = this.normalizePortNum(portnum);
    if (normalizedPortNum === undefined) {
      return `UNKNOWN_${portnum}`;
    }
    // Port numbers from official Meshtastic protobuf definitions
    // https://github.com/meshtastic/protobufs/blob/master/meshtastic/portnums.proto
    const portNames: { [key: number]: string } = {
      0: 'UNKNOWN_APP',
      1: 'TEXT_MESSAGE_APP',
      2: 'REMOTE_HARDWARE_APP',
      3: 'POSITION_APP',
      4: 'NODEINFO_APP',
      5: 'ROUTING_APP',
      6: 'ADMIN_APP',
      7: 'TEXT_MESSAGE_COMPRESSED_APP',
      8: 'WAYPOINT_APP',
      9: 'AUDIO_APP',
      10: 'DETECTION_SENSOR_APP',
      11: 'ALERT_APP',
      12: 'KEY_VERIFICATION_APP',
      32: 'REPLY_APP',
      33: 'IP_TUNNEL_APP',
      34: 'PAXCOUNTER_APP',
      35: 'STORE_FORWARD_PLUSPLUS_APP',
      36: 'NODE_STATUS_APP',
      37: 'MESH_BEACON_APP',
      64: 'SERIAL_APP',
      65: 'STORE_FORWARD_APP',
      66: 'RANGE_TEST_APP',
      67: 'TELEMETRY_APP',
      68: 'ZPS_APP',
      69: 'SIMULATOR_APP',
      70: 'TRACEROUTE_APP',
      71: 'NEIGHBORINFO_APP',
      72: 'ATAK_PLUGIN',
      73: 'MAP_REPORT_APP',
      74: 'POWERSTRESS_APP',
      75: 'LORAWAN_BRIDGE',
      76: 'RETICULUM_TUNNEL_APP',
      77: 'CAYENNE_APP',
      78: 'ATAK_PLUGIN_V2',
      79: 'LORA_OTA_APP',
      112: 'GROUPALARM_APP',
      256: 'PRIVATE_APP',
      257: 'ATAK_FORWARDER',
      511: 'MAX'
    };

    return portNames[normalizedPortNum] || `UNKNOWN_${normalizedPortNum}`;
  }

  /**
   * Convert integer coordinates to decimal degrees
   */
  convertCoordinates(latitudeI: number, longitudeI: number): { latitude: number; longitude: number } {
    return {
      latitude: latitudeI / 10000000,  // Convert from int32 * 1e7 to decimal degrees
      longitude: longitudeI / 10000000
    };
  }

  /**
   * Convert decimal degrees to integer coordinates
   */
  convertCoordinatesToInt(latitude: number, longitude: number): { latitudeI: number; longitudeI: number } {
    return {
      latitudeI: Math.round(latitude * 10000000),
      longitudeI: Math.round(longitude * 10000000)
    };
  }

  /**
   * Parse ToRadio message from mobile app client
   */
  async parseToRadio(data: Uint8Array): Promise<any | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const toRadio = ToRadio.decode(data);
      return toRadio;
    } catch (error) {
      logger.error('❌ Failed to parse ToRadio:', error);
      return null;
    }
  }

  /**
   * Create MyNodeInfo FromRadio message
   */
  async createMyNodeInfo(info: {
    myNodeNum: number;
    numBands?: number;
    firmwareVersion?: string;
    rebootCount?: number;
    bitrate?: number;
    messageTimeoutMsec?: number;
    minAppVersion?: number;
    maxChannels?: number;
  }): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const MyNodeInfo = root.lookupType('meshtastic.MyNodeInfo');
      const FromRadio = root.lookupType('meshtastic.FromRadio');

      const myInfo = MyNodeInfo.create({
        myNodeNum: info.myNodeNum,
        numBands: info.numBands || 13,
        firmwareVersion: info.firmwareVersion || '2.0.0',
        rebootCount: info.rebootCount || 0,
        bitrate: info.bitrate || 17.24,
        messageTimeoutMsec: info.messageTimeoutMsec || 300000,
        minAppVersion: info.minAppVersion || 20200,
        maxChannels: info.maxChannels || 8,
      });

      const fromRadio = FromRadio.create({
        myInfo: myInfo,
      });

      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create MyNodeInfo:', error);
      return null;
    }
  }

  /**
   * Create NodeInfo FromRadio message
   */
  async createNodeInfo(info: {
    nodeNum: number;
    user: {
      id: string;
      longName: string;
      shortName: string;
      hwModel?: number;
      role?: number;
      publicKey?: string;
      isLicensed?: boolean;
      isUnmessagable?: boolean;
    };
    position?: {
      latitude: number;
      longitude: number;
      altitude: number;
      time: number;
    };
    deviceMetrics?: {
      batteryLevel?: number;
      voltage?: number;
      channelUtilization?: number;
      airUtilTx?: number;
    };
    snr?: number;
    lastHeard?: number;
    hopsAway?: number;
    viaMqtt?: boolean;
    isFavorite?: boolean;
    isIgnored?: boolean;
    isKeyManuallyVerified?: boolean;
    isMuted?: boolean;
    hasXeddsaSigned?: boolean;
    heardOnCurrentLora?: boolean;
  }): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const NodeInfo = root.lookupType('meshtastic.NodeInfo');
      const User = root.lookupType('meshtastic.User');
      const Position = root.lookupType('meshtastic.Position');
      const DeviceMetrics = root.lookupType('meshtastic.DeviceMetrics');
      const FromRadio = root.lookupType('meshtastic.FromRadio');

      // Convert base64 publicKey to Uint8Array if present
      // Note: Public keys are stored as base64 in the database
      let publicKeyBytes: Uint8Array | undefined;
      if (info.user.publicKey && info.user.publicKey.length > 0) {
        try {
          // Decode base64 string to bytes
          publicKeyBytes = new Uint8Array(Buffer.from(info.user.publicKey, 'base64'));
        } catch (error) {
          logger.warn(`Failed to convert publicKey to bytes for node ${info.user.id}:`, error);
        }
      }

      const user = User.create({
        id: info.user.id,
        longName: info.user.longName,
        shortName: info.user.shortName,
        hwModel: info.user.hwModel || 0,
        role: info.user.role !== undefined ? info.user.role : 0,
        publicKey: publicKeyBytes,
        // #6575: Android 2.8.5 opens a DM to a keyless node only when the
        // local node is licensed, and reads is_unmessagable before the role.
        isLicensed: info.user.isLicensed === true,
        // Optional field: leave it unset unless known, so the client can fall
        // back to the role the way it would against the radio.
        ...(typeof info.user.isUnmessagable === 'boolean'
          ? { isUnmessagable: info.user.isUnmessagable }
          : {}),
      });

      let position = undefined;
      if (info.position) {
        const coords = this.convertCoordinatesToInt(info.position.latitude, info.position.longitude);
        position = Position.create({
          latitudeI: coords.latitudeI,
          longitudeI: coords.longitudeI,
          altitude: info.position.altitude,
          time: info.position.time,
        });
      }

      let deviceMetrics = undefined;
      if (info.deviceMetrics && (
        info.deviceMetrics.batteryLevel !== undefined ||
        info.deviceMetrics.voltage !== undefined ||
        info.deviceMetrics.channelUtilization !== undefined ||
        info.deviceMetrics.airUtilTx !== undefined
      )) {
        deviceMetrics = DeviceMetrics.create({
          batteryLevel: info.deviceMetrics.batteryLevel,
          voltage: info.deviceMetrics.voltage,
          channelUtilization: info.deviceMetrics.channelUtilization,
          airUtilTx: info.deviceMetrics.airUtilTx,
        });
      }

      const nodeInfo = NodeInfo.create({
        num: info.nodeNum,
        user: user,
        position: position,
        deviceMetrics: deviceMetrics,
        snr: info.snr,
        lastHeard: info.lastHeard,
        hopsAway: info.hopsAway,
        viaMqtt: info.viaMqtt,
        isFavorite: info.isFavorite,
        isIgnored: info.isIgnored,
        isKeyManuallyVerified: info.isKeyManuallyVerified,
        isMuted: info.isMuted,
        hasXeddsaSigned: info.hasXeddsaSigned,
        heardOnCurrentLora: info.heardOnCurrentLora,
      });

      const fromRadio = FromRadio.create({
        nodeInfo: nodeInfo,
      });

      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create NodeInfo:', error);
      return null;
    }
  }

  /**
   * Create Channel FromRadio message
   */
  async createChannel(channelData: {
    index: number;
    settings: {
      name?: string;
      psk?: Buffer;
      uplinkEnabled?: boolean;
      downlinkEnabled?: boolean;
      positionPrecision?: number | null;
      useAead?: boolean;
    };
    role: number;
  }): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const Channel = root.lookupType('meshtastic.Channel');
      const ChannelSettings = root.lookupType('meshtastic.ChannelSettings');
      const ModuleSettings = root.lookupType('meshtastic.ModuleSettings');
      const FromRadio = root.lookupType('meshtastic.FromRadio');

      // Build settings to match what the physical radio sends:
      // - Only include non-default values (proto3 omits defaults on the wire)
      // - Include moduleSettings.positionPrecision when available
      // - Include PSK only when non-empty (empty = no encryption / red lock)
      const settingsData: Record<string, any> = {};

      if (channelData.settings.psk && channelData.settings.psk.length > 0) {
        settingsData.psk = channelData.settings.psk;
      }
      if (channelData.settings.name) {
        settingsData.name = channelData.settings.name;
      }
      // Only include uplink/downlink if true (false is proto3 default, radio omits it)
      if (channelData.settings.uplinkEnabled) {
        settingsData.uplinkEnabled = true;
      }
      if (channelData.settings.downlinkEnabled) {
        settingsData.downlinkEnabled = true;
      }
      if (channelData.settings.useAead) {
        settingsData.useAead = true;
      }
      // Include moduleSettings with positionPrecision when available
      if (channelData.settings.positionPrecision != null && channelData.settings.positionPrecision > 0) {
        settingsData.moduleSettings = ModuleSettings.create({
          positionPrecision: channelData.settings.positionPrecision,
        });
      }

      const settings = ChannelSettings.create(settingsData);

      // Only include non-default values in the Channel message
      // (index=0 and role=DISABLED=0 are proto3 defaults)
      const channelFields: Record<string, any> = { settings };
      if (channelData.index !== 0) {
        channelFields.index = channelData.index;
      }
      if (channelData.role !== 0) {
        channelFields.role = channelData.role;
      }
      const channel = Channel.create(channelFields);

      const fromRadio = FromRadio.create({
        channel: channel,
      });

      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create Channel:', error);
      return null;
    }
  }

  /**
   * Create ConfigComplete FromRadio message
   */
  async createConfigComplete(configId: number): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const FromRadio = root.lookupType('meshtastic.FromRadio');

      const fromRadio = FromRadio.create({
        configCompleteId: configId,
      });

      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create ConfigComplete:', error);
      return null;
    }
  }

  /**
   * Rewrite the firmware_version in a cached DeviceMetadata FromRadio message.
   * Decodes the raw FromRadio bytes, appends a suffix to the firmware_version
   * in the metadata field, and re-encodes.
   * Returns the modified bytes, or null if the message isn't a metadata message.
   */
  async rewriteMetadataFirmwareVersion(rawFromRadio: Uint8Array, suffix: string): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const FromRadio = root.lookupType('meshtastic.FromRadio');
      const decoded = FromRadio.decode(rawFromRadio) as any;

      if (!decoded.metadata) {
        return null;
      }

      // Append suffix to firmware version
      const original = decoded.metadata.firmwareVersion || '';
      decoded.metadata.firmwareVersion = original + suffix;
      logger.debug(`Virtual node: Rewrote firmware version: "${original}" → "${decoded.metadata.firmwareVersion}"`);

      return FromRadio.encode(decoded).finish();
    } catch (error) {
      logger.error('❌ Failed to rewrite metadata firmware version:', error);
      return null;
    }
  }

  /**
   * Create QueueStatus FromRadio message
   * Used as a heartbeat response to keep iOS clients connected
   */
  async createQueueStatus(options?: {
    res?: number;
    free?: number;
    maxlen?: number;
    meshPacketId?: number;
  }): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const FromRadio = root.lookupType('meshtastic.FromRadio');
      const QueueStatus = root.lookupType('meshtastic.QueueStatus');

      const queueStatus = QueueStatus.create({
        res: options?.res ?? 0,
        free: options?.free ?? 32,
        maxlen: options?.maxlen ?? 32,
        meshPacketId: options?.meshPacketId ?? 0,
      });

      const fromRadio = FromRadio.create({
        queueStatus: queueStatus,
      });

      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create QueueStatus:', error);
      return null;
    }
  }

  /**
   * Create FromRadio message wrapping a MeshPacket
   * Used for processing outgoing messages locally so they appear in the web UI
   *
   * @param meshPacket - The MeshPacket to wrap
   * @param overrideFrom - Optional node number to use for 'from' field (fixes Android client issue #626)
   */
  async createFromRadioWithPacket(meshPacket: MeshPacket, overrideFrom?: number): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const FromRadio = root.lookupType('meshtastic.FromRadio');
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');

      let packetToEncode: any = meshPacket;

      // If overrideFrom is provided, create a modified copy of the packet
      // This is used to fix issue #626 where Android clients send from=0
      if (overrideFrom !== undefined) {
        const packetObj: any = MeshPacket.toObject(meshPacket as any);
        packetObj.from = overrideFrom;
        packetToEncode = MeshPacket.create(packetObj);
        logger.debug(`📦 Created MeshPacket copy with from=${overrideFrom} for local storage`);
      }

      const fromRadio = FromRadio.create({
        packet: packetToEncode,
      });

      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create FromRadio with packet:', error);
      return null;
    }
  }

  /**
   * Fabricate a routing-ack FromRadio response for a request that we
   * intentionally swallowed inside MeshMonitor. The Meshtastic client
   * sees this as if the physical radio acknowledged the request with
   * `errorReason=NONE`, so its UI doesn't hang waiting for an ACK.
   *
   * Used by virtualNodeServer to ack-and-drop admin commands that we
   * deliberately don't forward to the device — see issue #2602
   * (`removeByNodenum` from a connected app must not delete nodes from
   *  MeshMonitor's view of the mesh).
   *
   * @param requestId - the `id` field of the original request packet that
   *                    the client used as `wantAck` correlation
   * @param requesterNodeNum - the node that sent the request (becomes `to`)
   * @param ackFromNodeNum  - the node that "answered" (becomes `from`),
   *                          typically the local physical node
   */
  async createFakeRoutingAck(
    requestId: number,
    requesterNodeNum: number,
    ackFromNodeNum: number,
  ): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const FromRadio = root.lookupType('meshtastic.FromRadio');
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const Data = root.lookupType('meshtastic.Data');
      const Routing = root.lookupType('meshtastic.Routing');

      // errorReason = NONE (0)
      const routing = Routing.create({ errorReason: 0 });
      const routingBytes = Routing.encode(routing).finish();

      const data = Data.create({
        portnum: PortNum.ROUTING_APP,
        payload: routingBytes,
        requestId: requestId,
      });

      const meshPacket = MeshPacket.create({
        from: ackFromNodeNum,
        to: requesterNodeNum,
        id: Math.floor(Math.random() * 0xffffffff),
        decoded: data,
        // Direct (channel 0 is fine — routing replies travel on the same
        // channel slot the client used and the client only matches on
        // requestId anyway).
        channel: 0,
        rxTime: Math.floor(Date.now() / 1000),
      });

      const fromRadio = FromRadio.create({ packet: meshPacket });
      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create fake routing ack:', error);
      return null;
    }
  }

  /**
   * Create a FromRadio message containing a text message MeshPacket
   * Used to replay historical messages to virtual node clients
   *
   * @param message - Message data from database
   * @returns Encoded FromRadio bytes or null on failure
   */
  async createFromRadioTextMessage(message: {
    id?: string;  // Database message ID (format: "${sourceId}_${fromNum}_${packetId}"; packet id is the last segment) - used to extract original packet ID
    fromNodeNum: number;
    toNodeNum: number;
    text: string;
    channel: number;
    timestamp: number;
    requestId?: number | null;
    hopLimit?: number | null;
    /** Original hop_start; with it, clients show hops away = hopStart - hopLimit */
    hopStart?: number | null;
    /** The packet reached us over MQTT */
    viaMqtt?: boolean | null;
    rxTime?: number | null;
    rxSnr?: number | null;
    rxRssi?: number | null;
    replyId?: number | null;
    emoji?: number | null;
    /** Mark the packet pki_encrypted so clients (Android) file the DM under the PKC channel, not channel 0 */
    pkiEncrypted?: boolean;
    /** Sender set Data.bitfield is_automation (#6449); carried through so the app sees it too */
    isAutomation?: boolean | null;
  }): Promise<Uint8Array | null> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    try {
      const FromRadio = root.lookupType('meshtastic.FromRadio');
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');
      const Data = root.lookupType('meshtastic.Data');

      // Create the Data payload with the text message
      // Include replyId and emoji for tapbacks/reactions to display correctly
      const textBytes = new TextEncoder().encode(message.text);

      // Build data message fields - only include replyId/emoji if they have valid values
      // This ensures tapbacks are properly associated with their original messages
      const dataFields: Record<string, unknown> = {
        portnum: PortNum.TEXT_MESSAGE_APP,
        payload: textBytes,
        ...automationBitfield(message.isAutomation === true),
      };

      // Add replyId if present (links this message/reaction to another message)
      if (message.replyId && message.replyId > 0) {
        dataFields.replyId = message.replyId;
      }

      // Add emoji flag if present (indicates this is a tapback/reaction, not a regular message)
      if (message.emoji && message.emoji > 0) {
        dataFields.emoji = message.emoji;
      }

      const dataMessage = Data.create(dataFields);

      // Generate a packet ID - prefer the original packet ID if available
      // Message IDs are stored as "${sourceId}_${fromNodeNum}_${packetId}" (older rows may be
      // "fromNum_packetId"), so the packet id is always the last segment (#6164)
      // This is critical for tapbacks to link correctly to their original messages
      let packetId = message.requestId;
      if (!packetId && message.id) {
        const idParts = message.id.split('_');
        if (idParts.length > 1) {
          const extractedId = parseInt(idParts[idParts.length - 1], 10);
          if (!isNaN(extractedId) && extractedId > 0) {
            packetId = extractedId;
          }
        }
      }
      // Fallback to timestamp-based ID if no packet ID found
      if (!packetId) {
        packetId = message.timestamp & 0xffffffff;
      }

      // Convert timestamp from milliseconds (database format) to seconds (Meshtastic protocol)
      // The database stores timestamps as milliseconds since epoch, but MeshPacket.rxTime
      // expects Unix seconds. Without this conversion, the 13-digit ms timestamp overflows
      // 32-bit integers and wraps to dates in the 1960s on iOS clients.
      const rxTimeSeconds = Math.floor((message.rxTime || message.timestamp) / 1000);

      // Create the MeshPacket
      const meshPacket = MeshPacket.create({
        from: message.fromNodeNum,
        to: message.toNodeNum,
        channel: message.channel >= 0 ? message.channel : 0, // Use 0 for DMs
        decoded: dataMessage,
        id: packetId,
        rxTime: rxTimeSeconds,
        rxSnr: message.rxSnr || 0,
        rxRssi: message.rxRssi || 0,
        // With hop_start the clients show hops away = hopStart - hopLimit, so the
        // stored hopLimit is kept as is (0 included). Without it, keep the old default.
        ...(Number(message.hopStart) > 0
          ? { hopStart: Number(message.hopStart), hopLimit: Number(message.hopLimit ?? 0) }
          : { hopLimit: message.hopLimit || 3 }),
        ...(message.viaMqtt ? { viaMqtt: true } : {}),
        ...(message.pkiEncrypted ? { pkiEncrypted: true } : {}),
      });

      // Wrap in FromRadio
      const fromRadio = FromRadio.create({
        packet: meshPacket,
      });

      return FromRadio.encode(fromRadio).finish();
    } catch (error) {
      logger.error('❌ Failed to create FromRadio text message:', error);
      return null;
    }
  }

  /**
   * Strip PKI encryption from a ToRadio packet with from=0
   * This is needed because Android clients send PKI-encrypted packets with from=0,
   * which fail validation at the physical node when relayed through Virtual Node Server
   *
   * @param toRadioBytes - The original ToRadio packet bytes
   * @returns Modified ToRadio packet bytes without PKI encryption, or original bytes if stripping fails
   */
  async stripPKIEncryption(toRadioBytes: Uint8Array): Promise<Uint8Array> {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return toRadioBytes;
    }

    try {
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const MeshPacket = root.lookupType('meshtastic.MeshPacket');

      // Decode the ToRadio message
      const toRadio: any = ToRadio.decode(toRadioBytes);

      if (!toRadio.packet) {
        return toRadioBytes; // Not a packet message, return unchanged
      }

      // Convert packet to object to modify it
      const packetObj: any = MeshPacket.toObject(toRadio.packet);

      // Only strip PKI if from=0 and pkiEncrypted=true
      if ((packetObj.from === 0 || !packetObj.from) && packetObj.pkiEncrypted) {
        logger.debug(`🔓 Stripping PKI encryption from packet with from=0 (pkiEncrypted=${packetObj.pkiEncrypted})`);

        // Remove PKI-related fields
        delete packetObj.pkiEncrypted;
        delete packetObj.publicKey;

        // Recreate the packet without PKI encryption
        const newPacket = MeshPacket.create(packetObj);
        const newToRadio = ToRadio.create({
          packet: newPacket,
        });

        logger.debug(`✅ Successfully stripped PKI encryption from packet`);
        return ToRadio.encode(newToRadio).finish();
      }

      // No modification needed
      return toRadioBytes;
    } catch (error) {
      logger.error('❌ Failed to strip PKI encryption:', error);
      return toRadioBytes; // Return original on error
    }
  }

  /**
   * Decode a ServiceEnvelope from raw bytes (typically from mqttClientProxyMessage.data).
   * Returns the decoded envelope with its MeshPacket, or null if decoding fails or packet is missing.
   */
  decodeServiceEnvelope(
    data: Uint8Array,
    opts?: { quiet?: boolean },
  ): { packet: any; channelId?: string; gatewayId?: string } | null {
    const quiet = opts?.quiet === true;
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }

    if (!data || data.length === 0) {
      if (!quiet) logger.warn('⚠️ Empty data passed to decodeServiceEnvelope');
      return null;
    }

    try {
      const ServiceEnvelope = root.lookupType('meshtastic.ServiceEnvelope');
      const decoded = ServiceEnvelope.decode(data) as any;

      if (!decoded.packet) {
        if (!quiet) logger.warn('⚠️ ServiceEnvelope has no packet field');
        return null;
      }

      return {
        packet: decoded.packet,
        channelId: decoded.channelId || undefined,
        gatewayId: decoded.gatewayId || undefined,
      };
    } catch (error) {
      if (!quiet) logger.warn('⚠️ Failed to decode ServiceEnvelope:', error);
      return null;
    }
  }

  /**
   * Encode a ToRadio carrying an MqttClientProxyMessage. Used to inject
   * an MQTT broker message into the device when a Meshtastic source is
   * linked to an embedded broker via `mqttLink` (issue #3003 follow-up).
   * The device's firmware MQTT module unpacks this as if it had been
   * received directly from a broker.
   */
  encodeToRadioMqttClientProxyMessage(input: {
    topic: string;
    data: Uint8Array;
    retained?: boolean;
  }): Uint8Array | null {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }
    try {
      const Mcpm = root.lookupType('meshtastic.MqttClientProxyMessage');
      const ToRadio = root.lookupType('meshtastic.ToRadio');
      const mcpm = Mcpm.create({
        topic: input.topic,
        data: input.data,
        retained: !!input.retained,
      });
      const toRadio = ToRadio.create({ mqttClientProxyMessage: mcpm });
      return ToRadio.encode(toRadio).finish();
    } catch (error) {
      logger.warn('⚠️ Failed to encode ToRadio.mqttClientProxyMessage:', error);
      return null;
    }
  }

  /**
   * Encode a ServiceEnvelope wrapping an existing MeshPacket. Used when
   * bridging packets from an upstream MQTT broker back into the local
   * embedded broker so connected devices see the same wire format.
   */
  encodeServiceEnvelope(input: {
    packet: any;
    channelId?: string;
    gatewayId?: string;
  }): Uint8Array | null {
    const root = getProtobufRoot();
    if (!root) {
      logger.error('❌ Protobuf definitions not loaded');
      return null;
    }
    try {
      const ServiceEnvelope = root.lookupType('meshtastic.ServiceEnvelope');
      const message = ServiceEnvelope.create({
        packet: input.packet,
        channelId: input.channelId ?? '',
        gatewayId: input.gatewayId ?? '',
      });
      return ServiceEnvelope.encode(message).finish();
    } catch (error) {
      logger.warn('⚠️ Failed to encode ServiceEnvelope:', error);
      return null;
    }
  }

}

/** Human-readable one-line preview for a decoded TAKPacket (Packet Monitor). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- #3691 decoded protobuf oneof shape (TAKPacket | raw Uint8Array); no generated TS type for protobufjs decode() output here
export function formatTakPreview(tak: any, payloadSize: number): string {
  // Guard: decode failed upstream → processPayload returned the raw Uint8Array.
  if (!tak || typeof tak !== 'object' || tak instanceof Uint8Array) {
    return `[ATAK packet, ${payloadSize} bytes (undecodable)]`;
  }
  const compressed = tak.isCompressed ?? tak.is_compressed ?? false;
  const callsign = tak.contact?.callsign ?? tak.contact?.device_callsign ?? tak.contact?.deviceCallsign;
  const who = callsign ? ` ${callsign}` : '';

  // oneof payload_variant — protobufjs exposes only the set field as an own property.
  const pli = tak.pli;
  const chat = tak.chat;
  const detail = tak.detail;

  if (pli) {
    // PLI ints are valid even when is_compressed=true (only string fields are unishox2'd).
    const lat = Number(pli.latitudeI ?? pli.latitude_i ?? 0) / 1e7;
    const lon = Number(pli.longitudeI ?? pli.longitude_i ?? 0) / 1e7;
    return `[ATAK PLI${who}: ${lat.toFixed(5)}°, ${lon.toFixed(5)}°]`;
  }
  if (chat) {
    const receiptType = Number(chat.receiptType ?? chat.receipt_type ?? 0);
    if (receiptType !== 0 || chat.receiptForUid || chat.receipt_for_uid) {
      return `[ATAK GeoChat receipt${who}]`;
    }
    if (compressed) return `[ATAK GeoChat${who} (compressed)]`;
    const msg = typeof chat.message === 'string' ? chat.message.substring(0, 80) : '';
    return `[ATAK GeoChat${who}: "${msg}"]`;
  }
  if (detail) {
    const n = detail.length ?? 0;
    return `[ATAK detail${who}: ${n} bytes]`;
  }
  return `[ATAK packet${who}]`;
}

/**
 * Human-readable one-line preview for an ATAK V2 packet (Packet Monitor,
 * #4317). `v2` is the processPayload result: a decoded TAKPacketV2, or the
 * raw Uint8Array wire payload when decode fell back (missing dictionary,
 * corrupt frame). `rawPayload` is always the wire payload — its first byte
 * is the flags byte, used to label undecoded packets by dictionary.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- #4317 decoded protobuf oneof shape (TAKPacketV2 | raw Uint8Array); no generated TS type for protobufjs decode() output here
export function formatTakV2Preview(v2: any, rawPayload: Uint8Array): string {
  const size = rawPayload?.length ?? 0;

  // Decode fell back to the raw payload — label with the dictionary the
  // sender used so an operator can tell "dictionary missing" from garbage.
  if (!v2 || typeof v2 !== 'object' || v2 instanceof Uint8Array) {
    if (size < 1) return `[ATAK V2, ${size} bytes (not decoded)]`;
    const flags = rawPayload[0];
    if (flags === TAK_V2_UNCOMPRESSED) {
      return `[ATAK V2 uncompressed, ${size} bytes (not decoded)]`;
    }
    return `[ATAK V2, ${takV2DictName(flags & 0x3f)}, ${size} bytes (not decoded)]`;
  }

  const callsign = v2.callsign || v2.deviceCallsign || v2.device_callsign;
  const who = callsign ? ` ${callsign}` : '';
  const variant = takV2Variant(v2);

  switch (variant) {
    case undefined: {
      // No payload_variant = implicit PLI (position report).
      const lat = Number(v2.latitudeI ?? v2.latitude_i ?? 0) / 1e7;
      const lon = Number(v2.longitudeI ?? v2.longitude_i ?? 0) / 1e7;
      return `[ATAK V2 PLI${who}: ${lat.toFixed(5)}°, ${lon.toFixed(5)}°]`;
    }
    case 'chat': {
      const chat = v2.chat;
      const receiptType = Number(chat.receiptType ?? chat.receipt_type ?? 0);
      if (receiptType !== 0 || chat.receiptForUid || chat.receipt_for_uid) {
        return `[ATAK V2 GeoChat receipt${who}]`;
      }
      const msg = typeof chat.message === 'string' ? chat.message.substring(0, 80) : '';
      return `[ATAK V2 GeoChat${who}: "${msg}"]`;
    }
    case 'aircraft':
      return `[ATAK V2 aircraft track${who}]`;
    case 'shape':
      return `[ATAK V2 drawn shape${who}]`;
    case 'marker':
      return `[ATAK V2 marker${who}]`;
    case 'rab':
      return `[ATAK V2 range & bearing${who}]`;
    case 'route':
      return `[ATAK V2 route${who}]`;
    case 'casevac':
      return `[ATAK V2 CASEVAC${who}]`;
    case 'emergency':
      return `[ATAK V2 EMERGENCY${who}]`;
    case 'task':
      return `[ATAK V2 task${who}]`;
    case 'taktalk': {
      const msg = typeof v2.taktalk?.message === 'string' ? v2.taktalk.message.substring(0, 60) : '';
      return msg ? `[ATAK V2 TAKTALK${who}: "${msg}"]` : `[ATAK V2 TAKTALK${who}]`;
    }
    case 'taktalkRoom':
      return `[ATAK V2 TAKTALK room${who}]`;
    case 'rawDetail': {
      const bytes = v2.rawDetail ?? v2.raw_detail;
      return `[ATAK V2 detail${who}: ${bytes?.length ?? 0} bytes]`;
    }
    default:
      return `[ATAK V2 ${variant}${who}]`;
  }
}

// Export singleton instance
export default MeshtasticProtobufService.getInstance();