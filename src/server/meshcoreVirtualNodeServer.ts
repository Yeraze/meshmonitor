import { Server, Socket } from 'net';
import { EventEmitter } from 'events';
import { randomBytes } from 'crypto';
import { logger } from '../utils/logger.js';
import databaseService from '../services/database.js';
import { recordMeshcoreCliHistory, cliErrorOutcome } from './services/meshcoreCliHistoryService.js';
import type { MeshCoreCliOutcome } from '../db/repositories/meshcoreCliHistory.js';
import type {
  MeshCoreNode,
  TelemetryMode,
  MeshCoreContact,
  MeshCoreMessage,
  MeshCoreStatus,
  MeshCoreLoginResult,
  ShareContactResult,
  MeshCoreStatsCore,
  MeshCoreStatsRadio,
  MeshCoreStatsPackets,
} from './meshcoreManager.js';
import type { MeshCoreAdvertMode } from '../types/meshcoreAdvert.js';
import {
  CommandCodes,
  ErrorCodes,
  SUPPORTED_COMPANION_PROTOCOL_VERSION,
  parseAppFrames,
  frameNodeToApp,
  encodeSelfInfo,
  encodeCurrTime,
  encodeDeviceInfo,
  encodeContactsStart,
  encodeContact,
  encodeEndOfContacts,
  encodeChannelInfo,
  encodeBatteryVoltage,
  encodeContactMsgRecv,
  encodeChannelMsgRecv,
  encodeMsgWaitingPush,
  encodeLogRxData,
  encodeSent,
  encodeSendConfirmed,
  encodeLoginSuccessPush,
  encodeTraceDataPush,
  encodeTelemetryResponsePush,
  encodeNoMoreMessages,
  encodeOk,
  encodeErr,
  encodePrivateKey,
  encodeDisabled,
  packTelemetryMode,
  pubKeyHexToBytes,
  hexToBytes,
  degreesToFixed,
  toEpochSeconds,
  mhzToWireFreq,
  khzToWireBw,
  parseSetAdvertName,
  parseSetRadioParams,
  parseSetTxPower,
  parseSetAdvertLatLon,
  parseSetChannel,
  parseSetOtherParams,
  parseSendLogin,
  parseSendTracePath,
  parseSendTelemetryReq,
  parseSendStatusReq,
  encodeStatusResponsePush,
  encodeRepeaterStatusData,
  TxtType,
  BinaryRequestTypes,
  parseSendBinaryReq,
  parseGetNeighboursReq,
  encodeBinaryResponsePush,
  encodeNeighboursPayload,
  encodeExportContact,
  encodeStatsCore,
  encodeStatsRadio,
  encodeStatsPackets,
  StatsTypes,
  parseContactKeyCommand,
  parseExportContact,
  parseImportContact,
  parseAddUpdateContact,
  storedOutPathToWire,
  parseReboot,
  parseGetStats,
  type ParsedCommand,
  type SendBinaryReqCmd,
} from './meshcoreCompanionCodec.js';
import { OUT_PATH_UNKNOWN, encodeOutPathLen } from './meshcoreNativeBackend.js';
import {
  VN_REPLAY_MAX_MESSAGES,
  cursorOf,
  defaultVnReplayDeps,
  selectReplayMessages,
  type VnReplayDeps,
} from './meshcoreVnReplay.js';
import { VnReplayCursorStore, type VnReplayCursor } from './vnReplayCursorStore.js';
import { getVnReplayExcludedIps, isVnReplayTarget, normalizeClientIp } from './utils/vnReplayTargets.js';

/**
 * Minimal surface the virtual node server needs from a MeshCoreManager. Kept as
 * a narrow interface (rather than importing the whole manager) so the server is
 * unit-testable with a fake and so we avoid a runtime import cycle — the manager
 * imports this module to construct the server.
 */
export interface MeshCoreVirtualNodeManager {
  readonly sourceId: string;
  isConnected(): boolean;
  getLocalNode(): MeshCoreNode | null;
  getContacts(): MeshCoreContact[];
  /**
   * True when this source is configured strictly receive-only (#4547). Sync and
   * cached on the manager — no DB read on the command path. The server refuses
   * the 9 TX-causing companion commands while this is true.
   */
  isReceiveOnly(): boolean;
  /**
   * Hop-hash width (1-3 bytes) the node stamps on its own floods, or null while
   * unknown (#6441). Lets a channel message MeshMonitor sent go to the app as
   * "0 hops at this width" instead of the 0xFF fallback the app reads as
   * "63 hops, 4-byte". Optional so test fakes and older managers need not
   * implement it; absent behaves as unknown.
   */
  getSendPathHashSize?(): 1 | 2 | 3 | null;
  /** Send a text message to the real node: channel (by index) or DM (full key). */
  sendMessage(text: string, toPublicKey?: string, channelIdx?: number): Promise<boolean>;
  /**
   * Send a DM and return the firmware-assigned `expectedAckCrc`/`estTimeout` so
   * the bridge can put the real CRC in the `Sent` response and later correlate
   * the `send_confirmed` push to it (#3869).
   */
  sendMessageWithResult(
    text: string,
    toPublicKey?: string,
    channelIdx?: number,
  ): Promise<{ ok: boolean; expectedAckCrc?: number; estTimeout?: number }>;
  // Config mutations forwarded to the real node when `allowAdminCommands` is on
  // (issue #3904). Units match the manager's own methods: freq MHz, bw kHz,
  // lat/lon decimal degrees. Return false / throw on failure.
  setName(name: string): Promise<boolean>;
  setRadio(freq: number, bw: number, sf: number, cr: number): Promise<boolean>;
  setTxPower(power: number): Promise<boolean>;
  setCoords(lat: number, lon: number): Promise<boolean>;
  setChannel(idx: number, name: string, secretHex: string, scope?: string | null): Promise<void>;
  setOtherParams(params: {
    manualAddContacts: number;
    telemetryModeBase: number;
    telemetryModeLoc: number;
    telemetryModeEnv: number;
    advLocPolicy: number;
  }): Promise<boolean>;
  /** Broadcast a self-advertisement from the physical node with the given reach. */
  sendAdvert(mode: MeshCoreAdvertMode): Promise<boolean>;
  /**
   * Read the physical node's Ed25519 private key as a 128-char hex string, or
   * null when the node refused / is disconnected / its firmware was built
   * without `ENABLE_PRIVATE_KEY_EXPORT`. Only reached when the VN's
   * `allowPkiExport` flag is on.
   */
  exportPrivateKey(): Promise<string | null>;
  /**
   * Replace the physical node's identity with a 128-char hex Ed25519 private
   * key. Returns false when the node refused (invalid key, firmware built
   * without ENABLE_PRIVATE_KEY_IMPORT), is disconnected, or is not a Companion.
   * Only reached when the VN's `allowPkiImport` flag is on.
   */
  importPrivateKey(hexKey: string): Promise<boolean>;
  /**
   * Log in to a remote node with a password (issue #3904). Resolves a
   * `MeshCoreLoginResult` (carrying the remote's admin flag + firmware version
   * level on firmware >= 1.16, #4094) when the remote acknowledged the login,
   * or `null` on timeout/failure. An empty password is a valid guest login.
   */
  loginToNode(publicKey: string, password: string): Promise<MeshCoreLoginResult | null>;
  /**
   * Trace an explicit path (raw hop hashes) and return the raw SNR results, or
   * null on failure. `lastSnr` is in dB (already /4). Used to relay the app's
   * SendTracePath (issue #3904).
   */
  tracePathRaw(
    path: Uint8Array,
  ): Promise<{ pathSnrs: number[]; lastSnr: number; pathLen: number; flags: number } | null>;
  /**
   * Request LPP telemetry from a remote node and return the RAW Cayenne-LPP
   * bytes (not decoded), or null on failure. Used to relay the app's
   * SendTelemetryReq (issue #3904).
   */
  requestRemoteTelemetryRaw(publicKey: string): Promise<Buffer | null>;
  /**
   * Request operational status from a remote node (repeater/room server) and
   * return the parsed stats, or null on failure. Used to relay the app's
   * SendStatusReq (issue #3904); the parsed fields are re-serialized to the
   * wire status blob for the StatusResponse push.
   */
  requestNodeStatus(publicKey: string): Promise<MeshCoreStatus | null>;
  /**
   * Query the neighbour list from a remote repeater (issue #3904). Returns the
   * total known count and the requested page of entries (pubkey-prefix hex,
   * last-heard age in seconds, dB SNR), or null on failure / non-repeater /
   * disconnected. Used to relay the app's SendBinaryReq→GetNeighbours.
   */
  getNeighbours(
    publicKey: string,
    opts?: { count?: number; offset?: number; orderBy?: number },
  ): Promise<{
    total: number;
    neighbours: { publicKeyPrefix: string; heardSecondsAgo: number; snr: number }[];
  } | null>;
  /**
   * Send a CLI/admin command to a remote node the app has already logged into
   * and return its text reply (issue #4106). Used to relay the app's
   * SendTxtMsg(txtType=CliData) — distinct from a plain chat DM, which uses
   * `sendMessageWithResult` instead. Rejects if the local device isn't a
   * Companion or the command times out; `handleSendCliTxtMsg` catches this
   * and simply pushes nothing further (mirrors a real node's silence on a
   * failed CLI round-trip). `opts.timeoutMs` lets the caller honor the
   * operator's configurable CLI timeout (#4027) instead of the built-in 15s.
   */
  sendCliCommand(
    publicKey: string,
    command: string,
    opts?: { timeoutMs?: number },
  ): Promise<{ reply: string; elapsedMs: number }>;
  // Contact-table and device commands relayed for the companion app (#5350).
  // Units and semantics match the MeshCoreManager methods of the same name.
  /** Remove a contact from the device's saved contact table. */
  removeContact(publicKey: string): Promise<boolean>;
  /** Clear a contact's cached route (firmware CMD_RESET_PATH). */
  resetContactPath(publicKey: string): Promise<boolean>;
  /** Rename a contact in the device's saved contact table. */
  setContactName(publicKey: string, name: string): Promise<boolean>;
  /** Set/clear MeshMonitor's favourite (authoritative) and push it to the device bit. */
  setNodeFavorite(publicKey: string, isFavorite: boolean): Promise<void>;
  /** Re-broadcast a contact's advert as one zero-hop packet (transmits). */
  shareContact(publicKey: string): Promise<ShareContactResult>;
  /** Signed advert bytes for a contact, or for the local node when null. */
  exportContact(publicKey: string | null): Promise<number[] | null>;
  /** Add a contact from a signed advert blob. */
  importContact(advertBytes: number[]): Promise<boolean>;
  /** Reboot the physical companion. */
  rebootDevice(): Promise<boolean>;
  /** Local-node counters (serial reads, no RF). */
  getStatsCore(): Promise<MeshCoreStatsCore | null>;
  getStatsRadio(): Promise<MeshCoreStatsRadio | null>;
  getStatsPackets(): Promise<MeshCoreStatsPackets | null>;
  /** EventEmitter surface — the manager emits 'message' with a MeshCoreMessage. */
  on(event: 'message', listener: (msg: MeshCoreMessage) => void): unknown;
  off(event: 'message', listener: (msg: MeshCoreMessage) => void): unknown;
  /** The manager emits 'send_confirmed' when a sent DM is acked (#3869). */
  on(event: 'send_confirmed', listener: (data: { ackCode: number; roundTripMs: number }) => void): unknown;
  off(event: 'send_confirmed', listener: (data: { ackCode: number; roundTripMs: number }) => void): unknown;
  /**
   * The manager emits 'ota_packet' for every raw OTA packet the node receives
   * (independent of the packet-monitor setting), so the server can bridge it to
   * apps as a LogRxData(0x88) push for packet-feed / channel-finder tools (#3963).
   */
  on(event: 'ota_packet', listener: (data: OtaPacketEvent) => void): unknown;
  off(event: 'ota_packet', listener: (data: OtaPacketEvent) => void): unknown;
}

/**
 * Raw OTA packet the manager surfaces on its 'ota_packet' event. Fields mirror
 * the native backend's bridge payload (snake_case). `raw_hex` is the ENTIRE OTA
 * frame (header + path + payload); `snr` is dB, `rssi` is dBm.
 */
export interface OtaPacketEvent {
  snr?: number | null;
  rssi?: number | null;
  raw_hex?: string | null;
}

/**
 * Thrown from a `handleConfigCommand` apply callback to refuse a command with a
 * specific companion error code (e.g. NotFound for an unknown contact) instead
 * of the generic IllegalArg / BadState mapping.
 */
class VnCommandError extends Error {
  constructor(readonly errCode: number, message: string) {
    super(message);
    this.name = 'VnCommandError';
  }
}

/**
 * DeviceInfo capacities before the real node's DeviceQuery is cached (#5916):
 * the companion firmware's stock MAX_GROUP_CHANNELS and MAX_CONTACTS.
 */
const DEFAULT_MAX_CHANNELS = 8;
const DEFAULT_MAX_CONTACTS = 100;

/** Reverse map of command codes → names, for human-readable command logging. */
const COMMAND_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(CommandCodes).map(([name, code]) => [code, name]),
);

/** Minimal channels-repo surface the server needs (subset of DbChannel). */
interface ChannelRow {
  id: number;
  name: string;
  psk?: string; // base64-encoded 16-byte secret
}
interface ChannelsDb {
  channels: { getAllChannels(sourceId?: string): Promise<ChannelRow[]> };
  /**
   * Optional so injected test doubles don't have to stub it. Used only to
   * record private-key exports served over the VN port; a missing
   * implementation degrades to "no audit row", never to a failed export.
   */
  auditLogAsync?(
    userId: number | null,
    action: string,
    resource: string,
    details: string,
    ip: string | null,
  ): Promise<unknown>;
}

export interface MeshCoreVirtualNodeServerOptions {
  port: number;
  manager: MeshCoreVirtualNodeManager;
  /** Allow config-mutating commands through to the real node (default false). */
  allowAdminCommands?: boolean;
  /**
   * Allow ExportPrivateKey(23) to be served over this port (default false).
   * Separate from `allowAdminCommands` because the risk is different in kind:
   * admin commands change the node, key export hands out its identity.
   */
  allowPkiExport?: boolean;
  /**
   * Allow ImportPrivateKey(24) to be relayed to the node (default false). Its
   * own flag, separate from `allowPkiExport` and `allowAdminCommands`: an
   * import permanently REPLACES the node's identity with a key the client
   * chose, and the VN port has no per-client auth (#5350).
   */
  allowPkiImport?: boolean;
  /** Injectable channels source; defaults to the real DatabaseService facade. */
  databaseService?: ChannelsDb;
  /**
   * Replay messages stored while the app was away when it reconnects (#6868).
   * Per source, default false. See meshcoreVnReplay.ts.
   */
  replayMessages?: boolean;
  /** Injectable replay storage (tests); defaults to the real database. */
  replayDeps?: VnReplayDeps;
}

/**
 * Per-source virtual node config persisted in `sources.config.virtualNode` for
 * meshcore sources. Mirrors the Meshtastic `VirtualNodeConfig` shape.
 */
export interface MeshCoreVirtualNodeConfig {
  enabled: boolean;
  port: number;
  allowAdminCommands: boolean;
  allowPkiExport: boolean;
  allowPkiImport: boolean;
  /** Replay missed messages to a reconnecting app (#6868). Default false. */
  replayMessages?: boolean;
}

interface ConnectedClient {
  socket: Socket;
  id: string;
  buffer: Buffer;
  connectedAt: Date;
  lastActivity: Date;
  /**
   * Per-client inbound message queue. Seeded empty at connect (mirroring a
   * freshly-synced device) and filled with LIVE messages as they arrive, so
   * the app's local history isn't duplicated on every reconnect. Drained one
   * at a time by SyncNextMessage.
   */
  pendingMessages: MeshCoreMessage[];
  /** Replay (#6868): the client IP whose cursor this client advances, or null when untracked. */
  replayIp: string | null;
  /** Replay runs at most once per connection (first AppStart). */
  replayStarted: boolean;
  /** True while the backlog is being read; SyncNextMessage answers "empty" until it is queued. */
  replayLoading: boolean;
  /** Cursor of the message last handed out; confirmed when the app asks for the next one. */
  inFlight: VnReplayCursor | null;
}

/**
 * MeshCore Virtual Node Server — Phase 0 (handshake).
 *
 * Acts as the *device end* of the MeshCore companion protocol over TCP, letting
 * the MeshCore mobile app connect to MeshMonitor over WiFi and see the real
 * node (which MeshMonitor already holds the companion slot on) as if it were
 * local. See docs/internal/dev-notes/MESHCORE_VIRTUAL_NODE_DESIGN.md.
 *
 * Phase 0 brings the app to "connected, identity shown, empty mailbox":
 *   AppStart→SelfInfo, GetDeviceTime→CurrTime, DeviceQuery→DeviceInfo,
 *   GetContacts→(empty), SyncNextMessage→NoMoreMessages.
 * Reads are synthesized from the manager's local-node state; nothing is
 * forwarded to the real node yet (that arrives in Phase 2). Structure mirrors
 * src/server/virtualNodeServer.ts (the proven Meshtastic equivalent).
 *
 * Receive-only mode (#4547 Phase 3): when `manager.isReceiveOnly()` is true,
 * the 9 TX-causing companion commands (self-advert, login, trace-path,
 * telemetry/status/neighbour requests, channel/DM sends incl. the CLI relay)
 * are refused with `Err(BadState)` via `refuseIfReceiveOnly()`, before any
 * frame is written. Every read path and the live push feed keep working.
 */
export class MeshCoreVirtualNodeServer extends EventEmitter {
  private readonly options: MeshCoreVirtualNodeServerOptions;
  private readonly allowAdminCommands: boolean;
  private readonly allowPkiExport: boolean;
  private readonly allowPkiImport: boolean;
  private readonly replayMessages: boolean;
  private readonly replayDeps: VnReplayDeps;
  private readonly replayCursors: VnReplayCursorStore;
  private readonly db: ChannelsDb;
  private server: Server | null = null;
  private clients: Map<string, ConnectedClient> = new Map();
  private nextClientId = 1;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private readonly onManagerMessage = (msg: MeshCoreMessage) => this.handleIncomingMessage(msg);
  private readonly onManagerSendConfirmed = (data: { ackCode: number; roundTripMs: number }) =>
    this.handleSendConfirmed(data);
  private readonly onManagerOtaPacket = (data: OtaPacketEvent) => this.handleOtaPacket(data);
  /**
   * Pending DM acks: `expectedAckCrc` → clientId of the companion that sent it.
   * Populated when a client sends a DM, consumed when the matching
   * `send_confirmed` arrives so we push the SendConfirmed(0x82) to that client
   * only (#3869). The manager's `send_confirmed` is source-global, so without
   * this map a second companion would see another's confirmation.
   */
  private readonly pendingAcks = new Map<number, string>();

  /**
   * Channel sends this server forwarded on behalf of a specific client, so the
   * manager's resulting self-originated `message` event can be attributed back
   * to its originator (#4535).
   *
   * The manager stamps EVERY outbound message with our own identity, whether it
   * came from MeshMonitor's web UI or was relayed here from a companion. That
   * makes "the app's own send, echoed back" and "a message the app has never
   * seen" byte-identical at the event boundary — which is why the old blanket
   * self-origin skip silently dropped UI-originated messages.
   *
   * Correlation is by content rather than message id because the manager mints
   * the id internally and emits DURING the `sendMessage()` call, so the id does
   * not exist on our side until after the event has already fired. An entry is
   * registered immediately BEFORE that call and consumed by the first matching
   * event; unmatched entries expire so a send that never round-trips (node
   * offline, message dropped) cannot suppress an unrelated later message.
   */
  private readonly recentClientChannelSends: Array<{
    key: string;
    clientId: string;
    expiresAt: number;
  }> = [];

  /**
   * How long a forwarded channel send stays attributable to its originating
   * client. The manager emits synchronously inside `sendMessage()`, so this only
   * needs to cover that round-trip; it is generous purely so a slow serial write
   * cannot mis-attribute. Kept short so a repeat of the same text in the same
   * channel gets its own attribution rather than matching a stale entry.
   */
  private readonly SEND_ATTRIBUTION_TTL_MS = 30000;

  private readonly MAX_FRAME_BYTES = 4096;
  private readonly CLIENT_TIMEOUT_MS = 300000; // 5 min inactivity
  private readonly CLEANUP_INTERVAL_MS = 60000;

  constructor(options: MeshCoreVirtualNodeServerOptions) {
    super();
    this.options = options;
    this.allowAdminCommands = options.allowAdminCommands ?? false;
    this.allowPkiExport = options.allowPkiExport ?? false;
    this.allowPkiImport = options.allowPkiImport ?? false;
    this.db = options.databaseService ?? (databaseService as unknown as ChannelsDb);
    this.replayMessages = options.replayMessages ?? false;
    this.replayDeps = options.replayDeps ?? defaultVnReplayDeps;
    this.replayCursors = new VnReplayCursorStore(
      `meshcoreVirtualNode.replayCursors.${options.manager.sourceId}`,
      this.replayDeps,
    );
  }

  get sourceId(): string {
    return this.options.manager.sourceId;
  }

  async start(): Promise<void> {
    if (this.server) {
      logger.warn(`[MeshCore VN ${this.sourceId}] already started`);
      return;
    }

    return new Promise((resolve, reject) => {
      this.server = new Server((socket) => this.handleNewClient(socket));

      this.server.on('error', (error) => {
        logger.error(`[MeshCore VN ${this.sourceId}] server error:`, error);
        this.emit('error', error);
        reject(error);
      });

      this.server.listen(this.options.port, () => {
        logger.info(`🌐 [MeshCore VN ${this.sourceId}] listening on port ${this.options.port}`);
        this.cleanupTimer = setInterval(() => this.cleanupInactiveClients(), this.CLEANUP_INTERVAL_MS);
        // Relay live incoming mesh messages to connected app clients.
        this.options.manager.on('message', this.onManagerMessage);
        // Forward DM delivery acks back to the originating companion (#3869).
        this.options.manager.on('send_confirmed', this.onManagerSendConfirmed);
        // Bridge the raw OTA packet feed to apps as LogRxData(0x88) pushes so
        // packet-feed / channel-finder tools work through the virtual node (#3963).
        this.options.manager.on('ota_packet', this.onManagerOtaPacket);
        this.emit('listening');
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;

    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    this.options.manager.off('message', this.onManagerMessage);
    this.options.manager.off('send_confirmed', this.onManagerSendConfirmed);
    this.options.manager.off('ota_packet', this.onManagerOtaPacket);
    this.pendingAcks.clear();
    this.recentClientChannelSends.length = 0;

    for (const client of this.clients.values()) {
      client.socket.destroy();
    }
    this.clients.clear();
    // Clearing the map first means the close handlers find no client to flush for.
    if (this.replayMessages) await this.replayCursors.flush();

    return new Promise((resolve) => {
      this.server?.close(() => {
        logger.info(`🛑 [MeshCore VN ${this.sourceId}] stopped`);
        this.server = null;
        resolve();
      });
    });
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  getClientCount(): number {
    return this.clients.size;
  }

  /**
   * Close every connected app, keeping the server listening (#5379). Used after
   * an on-device channel reorder: the companion protocol has no "channels
   * changed" push, so an app only re-reads its channel list on a fresh
   * connection. Returns how many clients were closed.
   */
  disconnectAllClients(reason: string): number {
    const count = this.clients.size;
    for (const client of this.clients.values()) {
      client.socket.destroy();
    }
    if (count > 0) {
      logger.info(`[MeshCore VN ${this.sourceId}] closed ${count} client(s): ${reason}`);
    }
    return count;
  }

  /** Actual listening port (useful when started on port 0 in tests). */
  getListeningPort(): number | null {
    const addr = this.server?.address();
    return addr && typeof addr === 'object' ? addr.port : null;
  }

  isAdminCommandsAllowed(): boolean {
    return this.allowAdminCommands;
  }

  isPkiExportAllowed(): boolean {
    return this.allowPkiExport;
  }

  isPkiImportAllowed(): boolean {
    return this.allowPkiImport;
  }

  /**
   * Per-client detail for the virtual-node status endpoint. Shape must match
   * the Meshtastic `VirtualNodeServer.getClientDetails()` — `statusRoutes`
   * calls it on whichever VN a manager exposes, and the Info tab renders both
   * through the same component. Its absence here meant
   * `GET /api/status/virtual-node/status` threw for any MeshCore source with a
   * VN enabled, and the route's catch turned that into a blanket 500.
   */
  getClientDetails(): Array<{
    id: string;
    ip: string;
    connectedAt: Date;
    lastActivity: Date;
  }> {
    return Array.from(this.clients.entries()).map(([clientId, client]) => ({
      id: clientId,
      ip: client.socket.remoteAddress || 'unknown',
      connectedAt: client.connectedAt,
      lastActivity: client.lastActivity,
    }));
  }

  // ───────────────────────── client lifecycle ─────────────────────────

  private handleNewClient(socket: Socket): void {
    const clientId = `mcvn-${this.nextClientId++}`;
    const now = new Date();
    this.clients.set(clientId, {
      socket,
      id: clientId,
      buffer: Buffer.alloc(0),
      connectedAt: now,
      lastActivity: now,
      pendingMessages: [],
      replayIp: null,
      replayStarted: false,
      replayLoading: false,
      inFlight: null,
    });
    logger.info(`📱 [MeshCore VN ${this.sourceId}] client connected: ${clientId} (${this.clients.size} total)`);

    databaseService.auditLogAsync(
      null,
      'meshcore_virtual_node_connect',
      'meshcore_virtual_node',
      JSON.stringify({ clientId, sourceId: this.sourceId, ip: socket.remoteAddress || 'unknown' }),
      socket.remoteAddress || null,
    ).catch((error) => logger.error(`[MeshCore VN ${this.sourceId}] audit log (connect) failed:`, error));

    socket.on('data', (data: Buffer) => this.handleClientData(clientId, data));
    socket.on('close', () => this.handleClientDisconnect(clientId));
    socket.on('error', (error) => {
      logger.error(`[MeshCore VN ${this.sourceId}] client ${clientId} error:`, error.message);
      this.handleClientDisconnect(clientId);
    });

    this.emit('client-connected', clientId);
  }

  private handleClientDisconnect(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;
    this.clients.delete(clientId);
    // Drop any unconfirmed DM acks this client was awaiting so the map doesn't
    // leak entries for acks that will never be claimed (#3869).
    for (const [crc, owner] of this.pendingAcks) {
      if (owner === clientId) this.pendingAcks.delete(crc);
    }
    // Same for its in-flight send attributions (#4535). Leaving them would only
    // cost memory until they expire — the id is never reused — but a departing
    // client should take all of its state with it.
    for (let i = this.recentClientChannelSends.length - 1; i >= 0; i--) {
      if (this.recentClientChannelSends[i].clientId === clientId) {
        this.recentClientChannelSends.splice(i, 1);
      }
    }
    // Persist the replay cursor now rather than on the next throttled write. The
    // message still in flight was never confirmed, so it is re-sent next time.
    if (client.replayIp) void this.replayCursors.flush();
    logger.info(`📱 [MeshCore VN ${this.sourceId}] client disconnected: ${clientId} (${this.clients.size} remaining)`);

    databaseService.auditLogAsync(
      null,
      'meshcore_virtual_node_disconnect',
      'meshcore_virtual_node',
      JSON.stringify({ clientId, sourceId: this.sourceId, ip: client.socket.remoteAddress || 'unknown' }),
      client.socket.remoteAddress || null,
    ).catch((error) => logger.error(`[MeshCore VN ${this.sourceId}] audit log (disconnect) failed:`, error));

    this.emit('client-disconnected', clientId);
  }

  private handleClientData(clientId: string, data: Buffer): void {
    const client = this.clients.get(clientId);
    if (!client) return;
    client.lastActivity = new Date();
    client.buffer = Buffer.concat([client.buffer, data]);

    // Guard against an unbounded buffer from a misbehaving / non-protocol peer.
    if (client.buffer.length > this.MAX_FRAME_BYTES * 4) {
      logger.warn(`[MeshCore VN ${this.sourceId}] ${clientId} buffer overflow, dropping`);
      client.socket.destroy();
      return;
    }

    const { commands, rest } = parseAppFrames(client.buffer);
    client.buffer = rest;
    for (const command of commands) {
      this.dispatchCommand(clientId, command);
    }
  }

  // ───────────────────────── command dispatch ─────────────────────────

  private dispatchCommand(clientId: string, command: ParsedCommand): void {
    // Per-command trace — useful when debugging app behaviour, but too chatty
    // for production, so keep it at debug.
    logger.debug(
      `[MeshCore VN ${this.sourceId}] ◀ cmd ${command.code} (${COMMAND_NAMES[command.code] ?? 'unknown'}) ` +
        `from ${clientId} [${command.payload.length}B]`,
    );
    try {
      switch (command.code) {
        case CommandCodes.AppStart:
          this.handleAppStart(clientId, command);
          break;
        case CommandCodes.GetDeviceTime:
          this.send(clientId, encodeCurrTime(Math.floor(Date.now() / 1000)));
          break;
        case CommandCodes.SetDeviceTime:
          // Phase 0: accept but no-op (the real node keeps its own clock).
          this.send(clientId, encodeOk());
          break;
        case CommandCodes.DeviceQuery:
          void this.handleDeviceQuery(clientId);
          break;
        case CommandCodes.GetContacts:
          this.handleGetContacts(clientId);
          break;
        case CommandCodes.GetChannel:
          void this.handleGetChannel(clientId, command.channelIdx ?? 0);
          break;
        case CommandCodes.GetBatteryVoltage:
          this.handleGetBatteryVoltage(clientId);
          break;
        case CommandCodes.SyncNextMessage:
          this.handleSyncNextMessage(clientId);
          break;
        case CommandCodes.SendChannelTxtMsg:
          void this.handleSendChannelTxtMsg(clientId, command);
          break;
        case CommandCodes.SendTxtMsg:
          void this.handleSendTxtMsg(clientId, command);
          break;
        case CommandCodes.SetFloodScope:
          // Read-only phase: acknowledge but don't apply (avoids the app
          // treating an Err as a fatal handshake failure). Phase 3 forwards it.
          this.send(clientId, encodeOk());
          break;
        case CommandCodes.SendSelfAdvert:
          // Broadcasting a self-advert is a normal (non-admin) operation on a
          // real node — like sending a message — so it is NOT gated on
          // allowAdminCommands (issue #3904 follow-up). Forward to the physical
          // node and ack, honouring the app's type byte like real firmware:
          // 1 = flood, anything else (or absent) = zero-hop.
          void this.handleSendSelfAdvert(clientId, command.payload.length >= 2 && command.payload[1] === 1 ? 'flood' : 'zero_hop');
          break;
        case CommandCodes.SendLogin:
          // Remote-node authentication (issue #3904). Not gated on
          // allowAdminCommands — logging in is a normal read/unlock step (the
          // real node always accepts it); the *config* commands the app may
          // send afterwards are what the flag gates.
          void this.handleSendLogin(clientId, command);
          break;
        case CommandCodes.SendTracePath:
          // Path trace (issue #3904). Read-only diagnostic — not gated.
          void this.handleSendTracePath(clientId, command);
          break;
        case CommandCodes.SendTelemetryReq:
          // Remote telemetry request (issue #3904). Read-only — not gated.
          void this.handleSendTelemetryReq(clientId, command);
          break;
        case CommandCodes.SendStatusReq:
          // Remote status/owner-info request (issue #3904). Read-only follow-up
          // to a login — not gated on allowAdminCommands (the real node answers
          // a status request based on the session, not on our admin flag).
          void this.handleSendStatusReq(clientId, command);
          break;
        case CommandCodes.SendBinaryReq:
          // Generic binary request (issue #3904); dispatched on an inner sub-type.
          // Implemented sub-types (e.g. GetNeighbours) are read-only follow-ups to
          // a login, so — like SendTelemetryReq/SendStatusReq — NOT gated on
          // allowAdminCommands (the real node answers based on the session).
          void this.handleSendBinaryReq(clientId, command);
          break;
        case CommandCodes.ExportPrivateKey:
          // Reading the node's identity key. Gated on its OWN flag, not
          // allowAdminCommands — see handleExportPrivateKey.
          void this.handleExportPrivateKey(clientId);
          break;
        // Config-mutating commands (issue #3904): forwarded to the real node
        // only when `allowAdminCommands` is enabled; otherwise the app gets an
        // explicit Err (UnsupportedCmd) instead of a silent hang.
        case CommandCodes.SetAdvertName:
          void this.handleConfigCommand(clientId, command, () => {
            const { name } = parseSetAdvertName(command.payload);
            return this.options.manager.setName(name);
          });
          break;
        case CommandCodes.SetRadioParams:
          void this.handleConfigCommand(clientId, command, () => {
            const { freq, bw, sf, cr } = parseSetRadioParams(command.payload);
            return this.options.manager.setRadio(freq, bw, sf, cr);
          });
          break;
        case CommandCodes.SetTxPower:
          void this.handleConfigCommand(clientId, command, () => {
            const { power } = parseSetTxPower(command.payload);
            return this.options.manager.setTxPower(power);
          });
          break;
        case CommandCodes.SetAdvertLatLon:
          void this.handleConfigCommand(clientId, command, () => {
            const { lat, lon } = parseSetAdvertLatLon(command.payload);
            return this.options.manager.setCoords(lat, lon);
          });
          break;
        case CommandCodes.SetChannel:
          void this.handleConfigCommand(clientId, command, () => {
            const { idx, name, secretHex } = parseSetChannel(command.payload);
            // No scope in the wire frame — pass undefined so the DB scope the
            // user set in MeshMonitor is left untouched (see MESHCORE scope trap).
            return this.options.manager.setChannel(idx, name, secretHex);
          });
          break;
        case CommandCodes.SetOtherParams:
          void this.handleConfigCommand(clientId, command, () =>
            this.options.manager.setOtherParams(parseSetOtherParams(command.payload)),
          );
          break;
        // Contact-table mutations (#5350). These edit the companion's saved
        // contact list, which MeshMonitor shares with every user of this
        // source (RemoveContact also deletes the meshcore_nodes row). The VN
        // port has no per-client auth, so they sit behind allowAdminCommands
        // with the Set* commands above.
        case CommandCodes.RemoveContact:
          void this.handleConfigCommand(clientId, command, () => {
            const key = this.requireKnownContact(parseContactKeyCommand(command.payload, 'RemoveContact').publicKey);
            return this.options.manager.removeContact(key);
          });
          break;
        case CommandCodes.ResetPath:
          void this.handleConfigCommand(clientId, command, () => {
            const key = this.requireKnownContact(parseContactKeyCommand(command.payload, 'ResetPath').publicKey);
            return this.options.manager.resetContactPath(key);
          });
          break;
        case CommandCodes.ImportContact:
          void this.handleConfigCommand(clientId, command, () => {
            const { advertBytes } = parseImportContact(command.payload);
            return this.options.manager.importContact(Array.from(advertBytes));
          });
          break;
        case CommandCodes.AddUpdateContact:
          void this.handleConfigCommand(clientId, command, () => this.applyAddUpdateContact(command));
          break;
        case CommandCodes.Reboot:
          // Restarts the physical node, which drops MeshMonitor's own link and
          // every other VN client until it reconnects. Same gate as the other
          // device-level admin commands. Firmware sends nothing on success, so
          // we reply only on refusal / failure (see handleReboot).
          void this.handleReboot(clientId, command);
          break;
        // Read-only relays (#5350): no state change, no RF. Not gated.
        case CommandCodes.ExportContact:
          void this.handleExportContact(clientId, command);
          break;
        case CommandCodes.GetStats:
          void this.handleGetStats(clientId, command);
          break;
        case CommandCodes.ShareContact:
          // One zero-hop advert per request, the same class of action as
          // SendSelfAdvert, so not gated on allowAdminCommands; receive-only
          // mode still refuses it.
          void this.handleShareContact(clientId, command);
          break;
        case CommandCodes.ImportPrivateKey:
          // Replacing the node's identity. Gated on its OWN flag, not
          // allowAdminCommands — see handleImportPrivateKey.
          void this.handleImportPrivateKey(clientId, command);
          break;
        case CommandCodes.SendRawData:
          // Arbitrary raw-packet injection onto the mesh. No manager path exists
          // and MeshMonitor has no way to vet the payload, so it is refused
          // explicitly (#5350) rather than falling through to the default.
          logger.debug(`[MeshCore VN ${this.sourceId}] SendRawData refused from ${clientId} (not offered over VN)`);
          this.send(clientId, encodeErr(ErrorCodes.UnsupportedCmd));
          break;
        default:
          logger.debug(`[MeshCore VN ${this.sourceId}] unsupported command ${command.code} from ${clientId}`);
          this.send(clientId, encodeErr(ErrorCodes.UnsupportedCmd));
          break;
      }
    } catch (error) {
      logger.error(`[MeshCore VN ${this.sourceId}] error handling command ${command.code} from ${clientId}:`, error);
    }
  }

  /**
   * ExportPrivateKey(23): hand the connected app the physical node's Ed25519
   * private key. Some MeshCore tooling (e.g. Remote-Terminal's community MQTT
   * bridge) authenticates by signing with the node's own identity key, so it
   * asks the "radio" it is connected to for that key. Without this case the
   * command fell through to `Err(UnsupportedCmd)` and such tools reported that
   * they were talking to a proxy that doesn't forward key export.
   *
   * Gated on its own `allowPkiExport` flag rather than `allowAdminCommands`,
   * because the exposure is different in kind: admin commands let a client
   * *change* the node, whereas the private key lets a client *become* it, on
   * any mesh, forever, with no way to tell the copies apart. The VN port has no
   * per-client authentication, so this must be an explicit, separate opt-in.
   *
   * Responses:
   *   - flag off        → Disabled(15), byte-identical to firmware built
   *                       without ENABLE_PRIVATE_KEY_EXPORT, so apps show an
   *                       accurate "key export unavailable" rather than hanging
   *   - key unavailable → Err(BadState) (node disconnected, or its own firmware
   *                       refuses export — we can only relay what it gives us)
   *   - success         → PrivateKey(14) + 64 raw key bytes
   */
  private async handleExportPrivateKey(clientId: string): Promise<void> {
    if (!this.allowPkiExport) {
      logger.debug(
        `[MeshCore VN ${this.sourceId}] ExportPrivateKey blocked from ${clientId} (allowPkiExport off)`,
      );
      this.send(clientId, encodeDisabled());
      return;
    }
    let hex: string | null;
    try {
      hex = await this.options.manager.exportPrivateKey();
    } catch (err) {
      logger.warn(
        `[MeshCore VN ${this.sourceId}] ExportPrivateKey from ${clientId} failed: ${(err as Error).message}`,
      );
      this.send(clientId, encodeErr(ErrorCodes.BadState));
      return;
    }
    let frame: Buffer;
    try {
      // Throws on a malformed/short key rather than shipping a truncated one —
      // meshcore.js reads a fixed 64 bytes with no length check.
      frame = encodePrivateKey(hex ?? '');
    } catch {
      logger.warn(
        `[MeshCore VN ${this.sourceId}] ExportPrivateKey from ${clientId}: node returned no usable key`,
      );
      this.send(clientId, encodeErr(ErrorCodes.BadState));
      return;
    }
    // Handing out the node identity is worth an audit row even though the VN
    // port has no user session to attribute it to (userId null, client IP).
    this.auditPkiExport(clientId);
    logger.info(
      `[MeshCore VN ${this.sourceId}] ExportPrivateKey served to ${clientId} (allowPkiExport on)`,
    );
    this.send(clientId, frame);
  }

  /**
   * ImportPrivateKey(24): replace the physical node's Ed25519 identity with the
   * 64-byte key the app sends (`[24][key:64]`, meshcore.js
   * `sendCommandImportPrivateKey`). The node then IS whoever holds that key, on
   * every mesh, and its old identity is gone unless someone kept a copy.
   *
   * Gated on its own `allowPkiImport` flag (#5350), independent of
   * `allowPkiExport` and `allowAdminCommands`: the VN port has no per-client
   * authentication, so this must be an explicit, separate opt-in.
   *
   * Responses:
   *   - flag off         → Disabled(15), byte-identical to firmware built without
   *                        ENABLE_PRIVATE_KEY_IMPORT (meshcore.js rejects "disabled")
   *   - short frame      → Err(IllegalArg)  (firmware requires len >= 65)
   *   - node refused / threw → Err(BadState)  (invalid key, node firmware lacks
   *                        import support, disconnected: the manager's boolean
   *                        cannot tell these apart)
   *   - success          → Ok, plus an audit row
   * A local serial write with no RF, so receive-only mode does not block it.
   */
  private async handleImportPrivateKey(clientId: string, command: ParsedCommand): Promise<void> {
    if (!this.allowPkiImport) {
      logger.debug(`[MeshCore VN ${this.sourceId}] ImportPrivateKey blocked from ${clientId} (allowPkiImport off)`);
      this.send(clientId, encodeDisabled());
      return;
    }
    if (command.payload.length < 1 + 64) {
      logger.warn(`[MeshCore VN ${this.sourceId}] ImportPrivateKey bad payload from ${clientId}: short frame`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    const hexKey = command.payload.subarray(1, 65).toString('hex');
    try {
      const ok = await this.options.manager.importPrivateKey(hexKey);
      if (!ok) {
        logger.warn(`[MeshCore VN ${this.sourceId}] ImportPrivateKey from ${clientId} not accepted by node`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
        return;
      }
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] ImportPrivateKey from ${clientId} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
      return;
    }
    this.auditVnAction(clientId, 'meshcore_vn_import_private_key');
    logger.info(`[MeshCore VN ${this.sourceId}] ImportPrivateKey applied for ${clientId}: node identity replaced (allowPkiImport on)`);
    this.send(clientId, encodeOk());
  }

  /** Fire-and-forget audit row for a served key export. Never throws. */
  private auditPkiExport(clientId: string): void {
    this.auditVnAction(clientId, 'meshcore_vn_export_private_key');
  }

  /** Fire-and-forget audit row for a sensitive VN-client action. Never throws. */
  private auditVnAction(clientId: string, action: string): void {
    try {
      const ip = this.clients.get(clientId)?.socket.remoteAddress ?? null;
      void this.db
        .auditLogAsync?.(
          null,
          action,
          'configuration',
          JSON.stringify({ sourceId: this.sourceId, clientId }),
          ip,
        )
        ?.catch((err: unknown) =>
          logger.error(`[MeshCore VN ${this.sourceId}] audit write failed:`, err),
        );
    } catch (err) {
      logger.error(`[MeshCore VN ${this.sourceId}] audit write failed:`, err);
    }
  }

  /**
   * Receive-only refusal for the 9 TX-causing companion commands (#4547 Phase 3).
   * Returns true when it has ALREADY replied and the caller must return —
   * same contract as `rejectIfReceiveOnly()` in routes/meshcoreRouteShared.ts.
   *
   * MUST be called before the handler writes anything, in particular before
   * the `Sent(6)` that six of these handlers emit up front: meshcore.js drops
   * its `Err` listener the instant `Sent` arrives (connection.js:1641, :2373),
   * so an error written afterwards is silently discarded and the client waits
   * out its estimated timeout instead.
   *
   * Replies Err(BadState) — the only refusal every meshcore.js command wrapper
   * terminates on. Disabled(15) is listened for by exportPrivateKey() alone
   * (connection.js:1576) and would hang the untimed send/advert promises
   * forever.
   *
   * Fails CLOSED: a manager that cannot answer is treated as receive-only, in
   * line with `isRfBridgeCommand()`'s fail-closed default (constants/meshcoreTx.ts).
   *
   * Logged at debug, matching the sibling `allowAdminCommands` refusal — a
   * companion app retries sends on its own schedule, so an info-level line
   * here would be a log flood. The operator-facing signal is the single
   * state-change info line from `MeshCoreManager.setReceiveOnly()`.
   */
  private refuseIfReceiveOnly(clientId: string, commandName: string): boolean {
    let receiveOnly: boolean;
    try {
      receiveOnly = this.options.manager.isReceiveOnly() !== false;
    } catch (err) {
      logger.warn(
        `[MeshCore VN ${this.sourceId}] receive-only check threw, refusing ${commandName}: ${(err as Error).message}`,
      );
      receiveOnly = true;
    }
    if (!receiveOnly) return false;
    logger.debug(
      `[MeshCore VN ${this.sourceId}] ${commandName} refused from ${clientId} (receive-only mode)`,
    );
    this.send(clientId, encodeErr(ErrorCodes.BadState));
    return true;
  }

  /**
   * Shared path for config-mutating commands (issue #3904). Gates on
   * `allowAdminCommands`, runs `apply()` (which parses the payload and calls the
   * matching MeshCoreManager method against the real node), and translates the
   * outcome into a companion response:
   *   - admin disabled          → Err(UnsupportedCmd) (explicit, not a silent hang)
   *   - parse failure (throws)  → Err(IllegalArg)
   *   - VnCommandError (throws)  → Err(its errCode), e.g. NotFound for an unknown contact
   *   - manager returns false    → Err(BadState)
   *   - manager throws           → Err(BadState)
   *   - success                  → Ok
   * `apply` returns boolean (most setters) or void (setChannel) — void resolves
   * are treated as success.
   */
  private async handleConfigCommand(
    clientId: string,
    command: ParsedCommand,
    apply: () => Promise<boolean | void>,
  ): Promise<void> {
    const name = COMMAND_NAMES[command.code] ?? String(command.code);
    if (!this.allowAdminCommands) {
      logger.debug(
        `[MeshCore VN ${this.sourceId}] ${name} blocked from ${clientId} (allowAdminCommands off)`,
      );
      this.send(clientId, encodeErr(ErrorCodes.UnsupportedCmd));
      return;
    }
    let applied: Promise<boolean | void>;
    try {
      // Payload parsing happens synchronously inside apply() before the manager
      // promise is returned, so a malformed frame throws HERE (→ IllegalArg).
      // Invariant: the parseSet* helpers must stay synchronous, or a parse error
      // would escape this catch and be mis-reported as BadState below.
      applied = apply();
    } catch (parseErr) {
      if (parseErr instanceof VnCommandError) {
        logger.debug(`[MeshCore VN ${this.sourceId}] ${name} from ${clientId} refused: ${parseErr.message}`);
        this.send(clientId, encodeErr(parseErr.errCode));
        return;
      }
      logger.warn(`[MeshCore VN ${this.sourceId}] ${name} bad payload from ${clientId}: ${(parseErr as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    try {
      const ok = await applied;
      if (ok === false) {
        logger.warn(`[MeshCore VN ${this.sourceId}] ${name} from ${clientId} not applied by node`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
        return;
      }
      logger.debug(`[MeshCore VN ${this.sourceId}] ${name} from ${clientId} forwarded to node`);
      this.send(clientId, encodeOk());
    } catch (err) {
      if (err instanceof VnCommandError) {
        logger.debug(`[MeshCore VN ${this.sourceId}] ${name} from ${clientId} refused: ${err.message}`);
        this.send(clientId, encodeErr(err.errCode));
        return;
      }
      logger.warn(`[MeshCore VN ${this.sourceId}] ${name} from ${clientId} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  /**
   * SendSelfAdvert(7): broadcast a self-advertisement from the physical node.
   * Unlike the config setters this is a normal, non-admin operation (a real
   * node accepts it unconditionally), so it is not gated on
   * `allowAdminCommands`. Replies Ok when the node accepted the advert,
   * Err(BadState) if the manager reported failure or threw (issue #3904).
   */
  private async handleSendSelfAdvert(clientId: string, mode: MeshCoreAdvertMode): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendSelfAdvert')) return;
    try {
      // A client app's advert is a manual send, so the automated flood floor
      // does not apply (sendAdvert still stamps the flood time).
      const ok = await this.options.manager.sendAdvert(mode);
      if (!ok) {
        logger.warn(`[MeshCore VN ${this.sourceId}] SendSelfAdvert from ${clientId} not sent by node`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
        return;
      }
      logger.debug(`[MeshCore VN ${this.sourceId}] SendSelfAdvert from ${clientId} forwarded to node`);
      this.send(clientId, encodeOk());
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendSelfAdvert from ${clientId} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  // ───────────────────── contact / device commands (#5350) ─────────────────────

  /**
   * Resolve a full 64-hex public key from an app frame to the key the manager
   * stores it under. Throws VnCommandError(NotFound) for a contact this node
   * does not hold, which is the firmware's own reply for an unknown key.
   */
  private requireKnownContact(publicKeyHex: string): string {
    const key = this.resolveContactKey(publicKeyHex);
    if (!key) throw new VnCommandError(ErrorCodes.NotFound, `unknown contact ${publicKeyHex.substring(0, 12)}…`);
    return key;
  }

  /**
   * AddUpdateContact(9) apply step, run inside handleConfigCommand (so it is
   * already behind allowAdminCommands). A real node overwrites the whole
   * contact record from the frame. We cannot relay it verbatim: MeshMonitor
   * owns the favourite bit (reconcileDeviceFavorites), and the route the app
   * echoes back is our mirror of the device's path, which can lag the device.
   * Writing the frame as-is could silently corrupt the route or drop a
   * favourite.
   *
   * So the frame is diffed against the contact as this VN advertised it, and
   * only the edits the app UI actually makes are applied, each through the
   * manager method that already handles it safely:
   *   - name changed              → setContactName (rename)
   *   - favourite bit changed     → setNodeFavorite (MeshMonitor + device bit)
   *   - route set to UNKNOWN (0xFF) → resetContactPath
   * type / coords / advert time are app echoes and are ignored. A manual route
   * or a telemetry-permission change is not relayed: if that is the ONLY
   * change, reply Err(UnsupportedCmd) rather than claim an edit we did not
   * make; alongside a supported edit it is skipped and logged.
   *
   * Unknown contacts get Err(NotFound). Adding a brand-new contact from the
   * app is not relayed here; ImportContact (signed advert) is the supported
   * add path, and MeshMonitor's own "Add to radio" owns the table-full policy.
   *
   * Parsing and the diff run synchronously so a malformed frame throws before
   * any await (→ IllegalArg) and a refusal throws a VnCommandError.
   */
  private applyAddUpdateContact(command: ParsedCommand): Promise<boolean> {
    const req = parseAddUpdateContact(command.payload);
    const key = this.requireKnownContact(req.publicKey);
    const contact = this.options.manager.getContacts().find((c) => c.publicKey === key);
    if (!contact) throw new VnCommandError(ErrorCodes.NotFound, `unknown contact ${key.substring(0, 12)}…`);

    const currentName = contact.advName || contact.name || '';
    const rename = req.advName !== currentName ? req.advName : undefined;
    if (rename !== undefined && Buffer.byteLength(rename, 'utf8') > 31) {
      throw new VnCommandError(ErrorCodes.IllegalArg, 'contact name longer than 31 bytes');
    }

    const currentFlags = contact.flags ?? (contact.deviceFavorite ? 0x01 : 0);
    const currentFav = contact.deviceFavorite ?? (currentFlags & 0x01) === 0x01;
    const wantFav = (req.flags & 0x01) === 0x01;
    const favorite = wantFav !== currentFav ? wantFav : undefined;
    const permsChanged = contact.flags !== undefined && (req.flags & ~0x01 & 0xff) !== (currentFlags & ~0x01 & 0xff);

    // Diff against exactly what handleGetContacts sent: the packed
    // out_path_len byte and the path bytes it frames. The parser reads the
    // byte signed, so unsign it first — a 3-byte-hash path is negative there.
    const advertised = storedOutPathToWire(contact.outPath, contact.pathLen);
    const reqLen = req.outPathLen & 0xff;
    const resetPath = reqLen === OUT_PATH_UNKNOWN && advertised.outPathLen !== OUT_PATH_UNKNOWN;
    const routeChanged =
      reqLen !== OUT_PATH_UNKNOWN &&
      (reqLen !== advertised.outPathLen ||
        !req.outPath.subarray(0, advertised.outPath.length).equals(advertised.outPath));

    const unsupported = [routeChanged && 'manual route', permsChanged && 'telemetry permissions'].filter(Boolean);
    const hasEdit = rename !== undefined || favorite !== undefined || resetPath;
    if (!hasEdit) {
      if (unsupported.length > 0) {
        throw new VnCommandError(ErrorCodes.UnsupportedCmd, `${unsupported.join(' + ')} edits are not relayed`);
      }
      // No relayable edit: name, favourite and route match what we advertised.
      // Differences in type / coords / advert time are app echoes we ignore on
      // purpose (see above), so ack as a real node would for an identical record.
      return Promise.resolve(true);
    }
    if (unsupported.length > 0) {
      logger.debug(
        `[MeshCore VN ${this.sourceId}] AddUpdateContact ${key.substring(0, 12)}…: ignoring ${unsupported.join(' + ')} change`,
      );
    }

    const manager = this.options.manager;
    return (async () => {
      if (rename !== undefined && !(await manager.setContactName(key, rename))) return false;
      if (favorite !== undefined) await manager.setNodeFavorite(key, favorite);
      if (resetPath && !(await manager.resetContactPath(key))) return false;
      return true;
    })();
  }

  /**
   * Reboot(19): restart the physical companion. Gated on allowAdminCommands
   * like the other device-level admin commands; the frame must carry the
   * firmware's "reboot" confirmation string (else IllegalArg). Firmware writes
   * nothing on success (the device just restarts, and meshcore.js resolves
   * after 1s without an Err), so we reply only on refusal or failure.
   */
  private async handleReboot(clientId: string, command: ParsedCommand): Promise<void> {
    if (!this.allowAdminCommands) {
      logger.debug(`[MeshCore VN ${this.sourceId}] Reboot blocked from ${clientId} (allowAdminCommands off)`);
      this.send(clientId, encodeErr(ErrorCodes.UnsupportedCmd));
      return;
    }
    try {
      parseReboot(command.payload);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] Reboot bad payload from ${clientId}: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    try {
      const ok = await this.options.manager.rebootDevice();
      if (!ok) {
        logger.warn(`[MeshCore VN ${this.sourceId}] Reboot from ${clientId} not accepted by node`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
        return;
      }
      // Operator-visible: this drops MeshMonitor's link to the node.
      this.auditVnAction(clientId, 'meshcore_vn_reboot');
      logger.info(`[MeshCore VN ${this.sourceId}] Reboot requested by VN client ${clientId} (allowAdminCommands on)`);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] Reboot from ${clientId} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  /**
   * ExportContact(17): hand back a signed advert for a contact (or for the
   * local node when the frame carries no key) as ExportContact(11). Read-only,
   * no RF, not gated: the self advert is what the node broadcasts anyway.
   *   - unknown contact → Err(NotFound)   (firmware parity)
   *   - node gave nothing / threw → Err(BadState)
   */
  private async handleExportContact(clientId: string, command: ParsedCommand): Promise<void> {
    const { publicKey } = parseExportContact(command.payload);
    let key: string | null = null;
    if (publicKey) {
      const resolved = this.resolveContactKey(publicKey);
      if (!resolved) {
        this.send(clientId, encodeErr(ErrorCodes.NotFound));
        return;
      }
      key = resolved;
    }
    try {
      const bytes = await this.options.manager.exportContact(key);
      if (!bytes || bytes.length === 0) {
        logger.debug(`[MeshCore VN ${this.sourceId}] ExportContact from ${clientId}: node returned nothing`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
        return;
      }
      this.send(clientId, encodeExportContact(bytes));
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] ExportContact from ${clientId} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  /**
   * GetStats(56): relay the local node's core / radio / packet counters as a
   * Stats(24) response. Serial reads only, no RF, not gated.
   *   - short frame or unknown sub-type → Err(IllegalArg)  (firmware parity)
   *   - node gave nothing / threw       → Err(BadState)
   */
  private async handleGetStats(clientId: string, command: ParsedCommand): Promise<void> {
    let statsType: number;
    try {
      ({ statsType } = parseGetStats(command.payload));
    } catch {
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    const m = this.options.manager;
    try {
      let frame: Buffer | null = null;
      if (statsType === StatsTypes.Core) {
        const s = await m.getStatsCore();
        frame = s ? encodeStatsCore(s) : null;
      } else if (statsType === StatsTypes.Radio) {
        const s = await m.getStatsRadio();
        frame = s ? encodeStatsRadio(s) : null;
      } else if (statsType === StatsTypes.Packets) {
        const s = await m.getStatsPackets();
        frame = s ? encodeStatsPackets(s) : null;
      } else {
        this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
        return;
      }
      this.send(clientId, frame ?? encodeErr(ErrorCodes.BadState));
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] GetStats(${statsType}) from ${clientId} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  /**
   * ShareContact(16): re-broadcast a saved contact's advert as ONE zero-hop
   * packet so nearby nodes can add it. Transmits, so receive-only mode refuses
   * it first; otherwise ungated, like SendSelfAdvert.
   *   - unknown contact → Err(NotFound)   (firmware parity)
   *   - node refused / threw → Err(BadState)
   */
  private async handleShareContact(clientId: string, command: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'ShareContact')) return;
    let key: string;
    try {
      key = this.requireKnownContact(parseContactKeyCommand(command.payload, 'ShareContact').publicKey);
    } catch (err) {
      this.send(clientId, encodeErr(err instanceof VnCommandError ? err.errCode : ErrorCodes.IllegalArg));
      return;
    }
    try {
      const result = await this.options.manager.shareContact(key);
      if (!result.ok) {
        logger.warn(`[MeshCore VN ${this.sourceId}] ShareContact from ${clientId} failed: ${result.error ?? 'unknown'}`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
        return;
      }
      this.send(clientId, encodeOk());
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] ShareContact from ${clientId} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  /** App wait budgets (ms) for round-trip relays before the app gives up. */
  private readonly LOGIN_EST_TIMEOUT_MS = 12000;
  private readonly TRACE_EST_TIMEOUT_MS = 30000;
  private readonly TELEMETRY_EST_TIMEOUT_MS = 30000;
  private readonly STATUS_EST_TIMEOUT_MS = 30000;
  private readonly NEIGHBOURS_EST_TIMEOUT_MS = 30000;

  /**
   * SendLogin(26): authenticate the physical node to a remote node with a
   * password, then relay the result to the app (issue #3904). The app's flow is
   * Sent → LoginSuccess push (correlated by the remote's 6-byte pubkey prefix),
   * so we:
   *   1. reply Sent immediately (arms the app's own timeout via estTimeout),
   *   2. run manager.loginToNode against the real node,
   *   3. on success push LoginSuccess(0x85); on failure emit nothing and let
   *      the app fall back to its estTimeout (mirrors real-node behaviour,
   *      where a failed login simply never produces a success push).
   * Not gated on allowAdminCommands — logging in is a normal unlock step.
   *
   * One attempt only, via loginToNode, not loginToNodeWithRetry (#5400): the
   * app retries on its own, exactly as it would against real firmware, and a
   * hidden retry here would double the packets per app attempt. It still gets
   * the longer per-attempt wait, so a slow multi-hop reply is relayed. The
   * call is fire-and-forget from the command switch, so the wait never blocks
   * other Virtual Node traffic.
   */
  private async handleSendLogin(clientId: string, command: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendLogin')) return;
    let parsed;
    try {
      parsed = parseSendLogin(command.payload);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendLogin bad payload from ${clientId}: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    const keyShort = parsed.publicKey.substring(0, 12);
    // Ack first so the app arms its login timeout, then do the round-trip.
    this.send(clientId, encodeSent(0, 0, this.LOGIN_EST_TIMEOUT_MS));
    try {
      const result = await this.options.manager.loginToNode(parsed.publicKey, parsed.password);
      if (!result) {
        logger.debug(`[MeshCore VN ${this.sourceId}] SendLogin to ${keyShort}… from ${clientId} did not succeed`);
        return;
      }
      // Relay the remote's admin flag and firmware version level (firmware
      // >= 1.16, #4094) so the app grants admin access and unlocks the
      // version-gated neighbours / owner-info features instead of falling back
      // to guest + "Firmware update required". Legacy firmware leaves these
      // undefined and the legacy 8-byte frame is emitted.
      const prefix = pubKeyHexToBytes(parsed.publicKey).subarray(0, 6);
      this.send(clientId, encodeLoginSuccessPush(prefix, {
        isAdmin: result.isAdmin,
        firmwareVerLevel: result.firmwareVerLevel,
        serverTimestamp: result.serverTimestamp,
        aclPermissions: result.aclPermissions,
      }));
      logger.debug(`[MeshCore VN ${this.sourceId}] SendLogin to ${keyShort}… from ${clientId} succeeded (admin=${result.isAdmin ?? 'legacy'}, fwLevel=${result.firmwareVerLevel ?? 'legacy'})`);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendLogin to ${keyShort}… from ${clientId} failed: ${(err as Error).message}`);
    }
  }

  /**
   * SendTracePath(36): trace an explicit path and relay the result (issue
   * #3904). The app's flow is Sent → TraceData push correlated by the `tag`
   * the app itself assigned, so we reply Sent, run the trace against the real
   * node, then echo the app's tag/auth/path back in a TraceData(0x89) push
   * alongside the measured SNRs. On failure we emit nothing (app times out).
   */
  private async handleSendTracePath(clientId: string, command: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendTracePath')) return;
    let parsed;
    try {
      parsed = parseSendTracePath(command.payload);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendTracePath bad payload from ${clientId}: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    this.send(clientId, encodeSent(0, parsed.tag, this.TRACE_EST_TIMEOUT_MS));
    try {
      const result = await this.options.manager.tracePathRaw(parsed.path);
      if (!result) {
        logger.debug(`[MeshCore VN ${this.sourceId}] SendTracePath from ${clientId} got no result`);
        return;
      }
      this.send(clientId, encodeTraceDataPush({
        tag: parsed.tag,
        authCode: parsed.auth,
        flags: parsed.flags,
        pathHashes: parsed.path,
        pathSnrs: result.pathSnrs,
        lastSnr: result.lastSnr,
      }));
      logger.debug(`[MeshCore VN ${this.sourceId}] SendTracePath from ${clientId} → ${result.pathSnrs.length} hops, lastSnr=${result.lastSnr}`);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendTracePath from ${clientId} failed: ${(err as Error).message}`);
    }
  }

  /**
   * SendTelemetryReq(39): request LPP telemetry from a remote node and relay it
   * (issue #3904). The app's flow is Sent → TelemetryResponse push correlated by
   * the remote's 6-byte pubkey prefix, so we reply Sent, fetch the RAW LPP bytes
   * from the real node, then push them verbatim. On failure we emit nothing.
   */
  private async handleSendTelemetryReq(clientId: string, command: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendTelemetryReq')) return;
    let parsed;
    try {
      parsed = parseSendTelemetryReq(command.payload);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendTelemetryReq bad payload from ${clientId}: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    const keyShort = parsed.publicKey.substring(0, 12);
    this.send(clientId, encodeSent(0, 0, this.TELEMETRY_EST_TIMEOUT_MS));
    try {
      const lpp = await this.options.manager.requestRemoteTelemetryRaw(parsed.publicKey);
      if (!lpp) {
        logger.debug(`[MeshCore VN ${this.sourceId}] SendTelemetryReq to ${keyShort}… from ${clientId} got no data`);
        return;
      }
      const prefix = pubKeyHexToBytes(parsed.publicKey).subarray(0, 6);
      this.send(clientId, encodeTelemetryResponsePush(prefix, lpp));
      logger.debug(`[MeshCore VN ${this.sourceId}] SendTelemetryReq to ${keyShort}… from ${clientId} → ${lpp.length}B LPP`);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendTelemetryReq to ${keyShort}… from ${clientId} failed: ${(err as Error).message}`);
    }
  }

  /**
   * SendStatusReq(27): request operational status (repeater stats / owner info)
   * from a remote node and relay it (issue #3904). The app's flow — verified
   * against ripplebiz/MeshCore firmware — is Sent → StatusResponse(0x87) push
   * correlated by the remote's 6-byte pubkey prefix, so we reply Sent, fetch the
   * status from the real node, then re-serialize it into the wire status blob and
   * push it. On failure we emit nothing and let the app time out (mirrors real-
   * node behaviour, where a failed status request produces no push).
   *
   * Not gated on allowAdminCommands — this is a read-only follow-up to login,
   * like SendTelemetryReq; the real node answers based on the session, not our
   * admin flag.
   *
   * Note on the status blob: `manager.requestNodeStatus` returns the parsed
   * `MeshCoreStatus`, which we re-encode to the 48-byte `RepeaterStats` layout
   * the app's decoder reads (meshcore.js `getStatus`). Firmware ≥1.16 appends
   * two extra counters (total_rx_air_time_secs, n_recv_errors → 56 bytes) that
   * the companion-protocol status view does not parse, so the 48-byte prefix is
   * exactly what the app renders.
   */
  private async handleSendStatusReq(clientId: string, command: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendStatusReq')) return;
    let parsed;
    try {
      parsed = parseSendStatusReq(command.payload);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendStatusReq bad payload from ${clientId}: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    const keyShort = parsed.publicKey.substring(0, 12);
    this.send(clientId, encodeSent(0, 0, this.STATUS_EST_TIMEOUT_MS));
    try {
      const status = await this.options.manager.requestNodeStatus(parsed.publicKey);
      if (!status) {
        logger.debug(`[MeshCore VN ${this.sourceId}] SendStatusReq to ${keyShort}… from ${clientId} got no status`);
        return;
      }
      const prefix = pubKeyHexToBytes(parsed.publicKey).subarray(0, 6);
      this.send(clientId, encodeStatusResponsePush(prefix, status));
      logger.debug(`[MeshCore VN ${this.sourceId}] SendStatusReq to ${keyShort}… from ${clientId} → status relayed`);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendStatusReq to ${keyShort}… from ${clientId} failed: ${(err as Error).message}`);
    }
  }

  /**
   * SendBinaryReq(50): the app's GENERIC binary-request command (issue #3904).
   * Frame: `[50][targetPubkey:32][reqData…]` where `reqData[0]` is a
   * `BinaryRequestTypes` sub-type. We parse the envelope, then dispatch on the
   * sub-type. GetNeighbours(0x06) is implemented (repeater neighbour list);
   * every other sub-type gets an explicit Err(UnsupportedCmd) so future ones are
   * obvious rather than silently dropped.
   *
   * A malformed envelope (can't read pubkey/sub-type) → Err(IllegalArg) with no
   * Sent, mirroring the sibling req handlers.
   */
  private async handleSendBinaryReq(clientId: string, command: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendBinaryReq')) return;
    let parsed: SendBinaryReqCmd;
    try {
      parsed = parseSendBinaryReq(command.payload);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] SendBinaryReq bad payload from ${clientId}: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    switch (parsed.reqType) {
      case BinaryRequestTypes.GetNeighbours:
        await this.handleGetNeighboursReq(clientId, parsed);
        break;
      case BinaryRequestTypes.GetStatus:
      case BinaryRequestTypes.GetTelemetryData:
        await this.handleStatusOrTelemetryBinaryReq(clientId, parsed);
        break;
      default:
        logger.debug(
          `[MeshCore VN ${this.sourceId}] SendBinaryReq unknown sub-type 0x${parsed.reqType.toString(16)} from ${clientId}`,
        );
        this.send(clientId, encodeErr(ErrorCodes.UnsupportedCmd));
        break;
    }
  }

  /**
   * GetNeighbours(0x06) sub-request of SendBinaryReq: relay a remote repeater's
   * neighbour list (issue #3904 — the final gap; the neighbours protocol is
   * SendBinaryReq(50)/GetNeighbours(0x06), NOT SendRawData(25) as the issue
   * inferred). Flow mirrors the sibling req handlers: reply Sent, fetch from the
   * real node via `manager.getNeighbours`, then push a BinaryResponse(0x8C).
   *
   * Tag correlation (verified against meshcore.js `sendBinaryRequest`): the
   * client matches the push to its request by comparing the push's `tag` to the
   * `expectedAckCrc` of the preceding Sent(6) — NOT the request's random_tag. We
   * echo the request's random_tag as BOTH the Sent `expectedAckCrc` AND the
   * BinaryResponse `tag`, so either interpretation matches.
   *
   * Graceful handling: a null result (non-repeater / no session / disconnected)
   * resolves the app's request cleanly with an EMPTY neighbour list
   * (total=0/count=0) rather than a timeout — the client tolerates it. An
   * unexpected throw logs and emits nothing (the app times out, matching the
   * sibling handlers and real-node behaviour). A malformed inner blob →
   * Err(IllegalArg) with no Sent.
   */
  private async handleGetNeighboursReq(clientId: string, parsed: SendBinaryReqCmd): Promise<void> {
    let req;
    try {
      req = parseGetNeighboursReq(parsed.reqData);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] GetNeighbours bad payload from ${clientId}: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.IllegalArg));
      return;
    }
    const keyShort = parsed.publicKey.substring(0, 12);
    // Echo the request's random_tag as the Sent expectedAckCrc — the client
    // stores it and later matches the BinaryResponse push's tag against it.
    this.send(clientId, encodeSent(0, req.tag, this.NEIGHBOURS_EST_TIMEOUT_MS));
    try {
      const result = await this.options.manager.getNeighbours(parsed.publicKey, {
        count: req.count,
        offset: req.offset,
        orderBy: req.orderBy,
      });
      const total = result?.total ?? 0;
      const neighbours = result?.neighbours ?? [];
      const payload = encodeNeighboursPayload(total, neighbours, req.pubkeyPrefixLen);
      this.send(clientId, encodeBinaryResponsePush(req.tag, payload));
      logger.debug(
        `[MeshCore VN ${this.sourceId}] GetNeighbours to ${keyShort}… from ${clientId} → ${neighbours.length}/${total} neighbours`,
      );
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] GetNeighbours to ${keyShort}… from ${clientId} failed: ${(err as Error).message}`);
    }
  }

  /**
   * GetStatus(0x01) / GetTelemetryData(0x03) sub-requests of SendBinaryReq. These
   * carry no app-supplied tag, so we mint one, echo it as the Sent expectedAckCrc,
   * and use it as the BinaryResponse tag (same correlation as GetNeighbours).
   * Failure emits nothing (the app times out, like the sibling handlers).
   */
  private async handleStatusOrTelemetryBinaryReq(clientId: string, parsed: SendBinaryReqCmd): Promise<void> {
    const isStatus = parsed.reqType === BinaryRequestTypes.GetStatus;
    const label = isStatus ? 'STATUS' : 'TELEMETRY';
    const keyShort = parsed.publicKey.substring(0, 12);
    const tag = randomBytes(4).readUInt32LE(0);
    this.send(clientId, encodeSent(0, tag, isStatus ? this.STATUS_EST_TIMEOUT_MS : this.TELEMETRY_EST_TIMEOUT_MS));
    try {
      let payload: Buffer | null;
      if (isStatus) {
        const status = await this.options.manager.requestNodeStatus(parsed.publicKey);
        payload = status ? encodeRepeaterStatusData(status, true) : null;
      } else {
        payload = await this.options.manager.requestRemoteTelemetryRaw(parsed.publicKey);
      }
      if (!payload) {
        logger.debug(`[MeshCore VN ${this.sourceId}] Binary ${label} to ${keyShort}… from ${clientId} got no data`);
        return;
      }
      this.send(clientId, encodeBinaryResponsePush(tag, payload));
      logger.debug(`[MeshCore VN ${this.sourceId}] Binary ${label} to ${keyShort}… from ${clientId} → relayed`);
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] Binary ${label} to ${keyShort}… from ${clientId} failed: ${(err as Error).message}`);
    }
  }

  private handleAppStart(clientId: string, command: ParsedCommand): void {
    const localNode = this.options.manager.getLocalNode();
    if (!localNode || !this.options.manager.isConnected()) {
      logger.warn(`[MeshCore VN ${this.sourceId}] AppStart from ${clientId} but local node not ready — replying BadState`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
      return;
    }

    logger.info(
      `[MeshCore VN ${this.sourceId}] AppStart from ${clientId}` +
        `${command.appName ? ` (app "${command.appName}")` : ''} → SelfInfo for "${localNode.name}"`,
    );
    this.send(clientId, encodeSelfInfo(this.buildSelfInfo(localNode)));

    const client = this.clients.get(clientId);
    if (this.replayMessages && client && !client.replayStarted) {
      client.replayStarted = true;
      client.replayLoading = true;
      void this.startReplay(clientId).finally(() => {
        const c = this.clients.get(clientId);
        if (!c) return;
        c.replayLoading = false;
        if (c.pendingMessages.length > 0) this.send(clientId, encodeMsgWaitingPush());
      });
    }
  }

  /** Replay status for the status route. */
  isReplayEnabled(): boolean {
    return this.replayMessages;
  }

  /**
   * Queue the messages stored since this client's IP last confirmed one
   * (#6868). Runs once per connection, after AppStart. While it reads, the
   * client's SyncNextMessage is answered "empty" so nothing newer is handed
   * out first; the backlog then goes to the FRONT of the queue, ahead of any
   * live messages that arrived meanwhile, which keeps delivery in cursor order.
   */
  private async startReplay(clientId: string): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;
    try {
      const excluded = await getVnReplayExcludedIps();
      if (!isVnReplayTarget(client.socket.remoteAddress, excluded)) {
        logger.debug(`[MeshCore VN ${this.sourceId}] replay: ${clientId} is localhost or excluded, skipping`);
        return;
      }
      const ip = normalizeClientIp(client.socket.remoteAddress);
      const cursor = await this.replayCursors.get(ip);
      if (!this.clients.has(clientId)) return;
      client.replayIp = ip;
      if (!cursor) {
        // First time this IP is seen: its history is unknown, so replaying would
        // only duplicate. Start its cursor now; later reconnects catch up.
        await this.replayCursors.advance(ip, { at: Date.now(), id: '' }, true);
        logger.info(`📬 [MeshCore VN ${this.sourceId}] replay: first connection from ${ip}, cursor started (nothing replayed)`);
        return;
      }
      const rows = await this.replayDeps.getMessagesForVnReplay(this.sourceId, cursor.at, cursor.id, VN_REPLAY_MAX_MESSAGES);
      if (!this.clients.has(clientId)) return;
      const local = this.options.manager.getLocalNode();
      const backlog = selectReplayMessages(rows, {
        sourceId: this.sourceId,
        selfKey: local?.publicKey ?? null,
        selfName: local?.name ?? null,
        pathHashSize: this.options.manager.getSendPathHashSize?.() ?? null,
        annotate: this.replayDeps.annotate,
      });
      const queued = new Set(client.pendingMessages.map((m) => m.id));
      const fresh = backlog.filter((m) => !queued.has(m.id));
      client.pendingMessages.unshift(...fresh);
      logger.info(
        `📬 [MeshCore VN ${this.sourceId}] replay: ${fresh.length} message(s) queued for ${clientId} (${ip})` +
          `${rows.length >= VN_REPLAY_MAX_MESSAGES ? ` — capped at the newest ${VN_REPLAY_MAX_MESSAGES}` : ''}`,
      );
    } catch (err) {
      logger.warn(`[MeshCore VN ${this.sourceId}] replay for ${clientId} failed: ${(err as Error).message}`);
    }
  }

  private async handleDeviceQuery(clientId: string): Promise<void> {
    const localNode = this.options.manager.getLocalNode();
    // Intentionally does NOT gate on isConnected()/localNode (unlike
    // handleAppStart, which replies BadState): the app sends DeviceQuery
    // *before* AppStart, so we must reply even with a cold manager — display
    // fields just fall back to safe defaults below.
    //
    // The version byte is always SUPPORTED_COMPANION_PROTOCOL_VERSION, never
    // the proxied node's real firmwareVer: clients read it as a feature level,
    // and leaking the real value made meshcore-flutter drop the handshake
    // (issue #3705). The firmware version string stays '' for the same reason,
    // since MeshCore One also reads features from it. Build date and model are
    // display strings and stay real so the app shows a faithful identity.
    //
    // Capacities come from the real node's DeviceQuery once the poller has
    // cached them. MeshCore One syncs only `maxChannels` slots and offers no
    // free slot when it reads 0 (#5916), so a cold cache falls back to enough
    // slots for every synced channel.
    let channels: ChannelRow[] = [];
    if (!localNode?.maxChannels) {
      try {
        channels = await this.db.channels.getAllChannels(this.sourceId);
      } catch (err) {
        logger.warn(`[MeshCore VN ${this.sourceId}] DeviceQuery: channel count unavailable: ${(err as Error).message}`);
      }
    }
    const maxContacts = localNode?.maxContacts
      || Math.max(DEFAULT_MAX_CONTACTS, this.options.manager.getContacts().length);
    this.send(clientId, encodeDeviceInfo({
      firmwareVer: SUPPORTED_COMPANION_PROTOCOL_VERSION,
      maxContacts,
      maxChannels: this.getReportedMaxChannels(localNode, channels),
      blePin: 0,
      firmwareBuildDate: localNode?.firmwareBuild ?? '',
      manufacturerModel: localNode?.model || 'MeshMonitor Virtual Node',
      firmwareVersion: '',
    }));
  }

  /** GetContacts → ContactsStart(N) · N×Contact · EndOfContacts. */
  private handleGetContacts(clientId: string): void {
    const contacts = this.options.manager.getContacts();
    this.send(clientId, encodeContactsStart(contacts.length));
    let mostRecentLastMod = 0;
    for (const c of contacts) {
      const lastAdvert = toEpochSeconds(c.lastAdvert ?? c.lastSeen);
      const lastMod = toEpochSeconds(c.lastSeen ?? c.lastAdvert);
      mostRecentLastMod = Math.max(mostRecentLastMod, lastMod);
      this.send(clientId, encodeContact({
        publicKey: pubKeyHexToBytes(c.publicKey),
        type: c.advType ?? 1,
        // The device's real flags byte (bit 0 = favourite, bits 1..7 =
        // telemetry permissions) so an app that echoes it back in
        // AddUpdateContact sees the true state (#5350).
        flags: c.flags ?? (c.deviceFavorite ? 0x01 : 0),
        // The packed out_path_len byte (hash width + hop count, 0xFF = no
        // route) and the path bytes it frames, as firmware sends them.
        ...storedOutPathToWire(c.outPath, c.pathLen),
        advName: c.advName || c.name || '',
        lastAdvert,
        advLat: degreesToFixed(c.latitude),
        advLon: degreesToFixed(c.longitude),
        lastMod,
      }));
    }
    this.send(clientId, encodeEndOfContacts(mostRecentLastMod));
    logger.debug(`[MeshCore VN ${this.sourceId}] ▶ ${contacts.length} contacts to ${clientId}`);
  }

  /** Keep GetChannel's empty-slot boundary identical to DeviceInfo's wire capacity (#5933). */
  private getReportedMaxChannels(localNode: MeshCoreNode | null, channels: ChannelRow[]): number {
    let maxChannels = localNode?.maxChannels;
    if (!maxChannels) {
      maxChannels = DEFAULT_MAX_CHANNELS;
      for (const ch of channels) maxChannels = Math.max(maxChannels, ch.id + 1);
    }
    // DeviceInfo carries the capacity in one unsigned byte.
    return Math.max(0, Math.min(255, maxChannels | 0));
  }

  /** GetChannel(idx) → ChannelInfo (including empty slots), or Err(NotFound) beyond capacity. */
  private async handleGetChannel(clientId: string, channelIdx: number): Promise<void> {
    try {
      const channels = await this.db.channels.getAllChannels(this.sourceId);
      const row = channels.find((ch) => ch.id === channelIdx);
      if (!row) {
        // Firmware returns an empty ChannelInfo for every unused in-range slot.
        // Pipelined clients count only ChannelInfo, so NotFound stalls their sync.
        const maxChannels = this.getReportedMaxChannels(this.options.manager.getLocalNode(), channels);
        this.send(clientId, channelIdx < maxChannels
          ? encodeChannelInfo(channelIdx, '', Buffer.alloc(16))
          : encodeErr(ErrorCodes.NotFound));
        return;
      }
      const secret = row.psk ? Buffer.from(row.psk, 'base64') : Buffer.alloc(16);
      this.send(clientId, encodeChannelInfo(channelIdx, row.name || '', secret));
      logger.debug(`[MeshCore VN ${this.sourceId}] ▶ channel ${channelIdx} ("${row.name}") to ${clientId}`);
    } catch (err) {
      logger.error(`[MeshCore VN ${this.sourceId}] GetChannel ${channelIdx} failed: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.NotFound));
    }
  }

  /** GetBatteryVoltage → BatteryVoltage from the local node's last telemetry. */
  private handleGetBatteryVoltage(clientId: string): void {
    const mv = this.options.manager.getLocalNode()?.batteryMv ?? 0;
    this.send(clientId, encodeBatteryVoltage(mv));
  }

  /** SyncNextMessage → next queued incoming message, or NoMoreMessages. */
  private handleSyncNextMessage(clientId: string): void {
    const client = this.clients.get(clientId);
    // The app asking again means it took the previous message: confirm it.
    if (client?.inFlight) {
      if (client.replayIp) void this.replayCursors.advance(client.replayIp, client.inFlight);
      client.inFlight = null;
    }
    // While the replay backlog loads, nothing is handed out; a MsgWaiting push
    // follows once it is queued.
    const msg = client && !client.replayLoading ? client.pendingMessages.shift() : undefined;
    if (!msg) {
      this.send(clientId, encodeNoMoreMessages());
      return;
    }
    if (client?.replayIp) client.inFlight = cursorOf(msg);
    this.send(clientId, this.encodeIncomingMessage(msg));
  }

  /** Default delivery-timeout hint (ms) returned in Sent responses. */
  private readonly SEND_EST_TIMEOUT_MS = 8000;

  /** SendChannelTxtMsg → forward to the real node on the given channel, reply Sent. */
  private async handleSendChannelTxtMsg(clientId: string, cmd: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendChannelTxtMsg')) return;
    const text = cmd.text ?? '';
    const channelIdx = cmd.channelIdx ?? 0;
    try {
      // Registered BEFORE the send: the manager emits its self-originated
      // `message` event from inside this call, and the attribution has to exist
      // by then or this client sees its own message echoed back (#4535).
      this.rememberClientChannelSend(clientId, channelIdx, text);
      const ok = await this.options.manager.sendMessage(text, undefined, channelIdx);
      if (ok) {
        logger.debug(`[MeshCore VN ${this.sourceId}] ▶ forwarded channel ${channelIdx} msg from ${clientId} (${text.length} chars)`);
        // A channel send is a fire-and-forget broadcast — the app's
        // sendChannelTextMessage awaits Ok(0), NOT Sent(6) (which is the
        // DM-with-ack response). Replying Sent here leaves the app's send
        // promise pending forever (the message never shows as sent).
        this.send(clientId, encodeOk());
      } else {
        this.forgetClientChannelSend(clientId, channelIdx, text);
        logger.warn(`[MeshCore VN ${this.sourceId}] channel send from ${clientId} failed at the node`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
      }
    } catch (err) {
      this.forgetClientChannelSend(clientId, channelIdx, text);
      logger.error(`[MeshCore VN ${this.sourceId}] channel send from ${clientId} threw: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  /**
   * SendTxtMsg → resolve the 6-byte prefix to a contact, forward a DM, reply
   * Sent. A `txtType=CliData` frame is a CLI/admin command to a node the app
   * has already logged into (issue #4106) — routed to `handleSendCliTxtMsg`
   * instead of the plain-DM path, since a normal chat send never reaches the
   * remote's CLI handler and the app would just time out waiting for a reply.
   */
  private async handleSendTxtMsg(clientId: string, cmd: ParsedCommand): Promise<void> {
    if (this.refuseIfReceiveOnly(clientId, 'SendTxtMsg')) return;
    const text = cmd.text ?? '';
    const prefixHex = (cmd.pubKeyPrefix ?? Buffer.alloc(0)).toString('hex');
    const fullKey = this.resolveContactKey(prefixHex);
    if (!fullKey) {
      const kind = cmd.txtType === TxtType.CliData ? 'CLI command' : 'DM';
      logger.warn(`[MeshCore VN ${this.sourceId}] ${kind} from ${clientId} to unknown contact prefix ${prefixHex}`);
      this.send(clientId, encodeErr(ErrorCodes.NotFound));
      return;
    }
    if (cmd.txtType === TxtType.CliData) {
      await this.handleSendCliTxtMsg(clientId, fullKey, text);
      return;
    }
    try {
      const result = await this.options.manager.sendMessageWithResult(text, fullKey);
      if (result.ok) {
        logger.debug(`[MeshCore VN ${this.sourceId}] ▶ forwarded DM from ${clientId} to ${prefixHex}… (${text.length} chars)`);
        // Carry the firmware's real ack CRC in the Sent response and remember it
        // so the matching send_confirmed pushes a SendConfirmed(0x82) to THIS
        // client — otherwise the app waits for an ack it never gets, retransmits,
        // and marks the DM Failed despite delivery (#3869).
        if (result.expectedAckCrc !== undefined) {
          this.pendingAcks.set(result.expectedAckCrc >>> 0, clientId);
        }
        this.send(
          clientId,
          encodeSent(0, result.expectedAckCrc ?? 0, result.estTimeout ?? this.SEND_EST_TIMEOUT_MS),
        );
      } else {
        logger.warn(`[MeshCore VN ${this.sourceId}] DM from ${clientId} failed at the node`);
        this.send(clientId, encodeErr(ErrorCodes.BadState));
      }
    } catch (err) {
      logger.error(`[MeshCore VN ${this.sourceId}] DM from ${clientId} threw: ${(err as Error).message}`);
      this.send(clientId, encodeErr(ErrorCodes.BadState));
    }
  }

  /**
   * Fallback reply-timeout hint (ms) for CLI commands when the operator hasn't
   * configured `meshcoreCliTimeoutSeconds` (#4027). Matches
   * `MeshCoreManager.sendCliCommand`'s own default `timeoutMs` (15_000). The
   * effective value flows through `resolveCliReplyTimeoutMs()` into BOTH the
   * Sent response's estimate AND the `sendCliCommand` call, so a reply can
   * never arrive after the app has stopped waiting on the estimate.
   */
  private readonly CLI_REPLY_EST_TIMEOUT_MS = 15_000;

  /**
   * Resolve the effective CLI reply-timeout (ms), honoring the operator's
   * global `meshcoreCliTimeoutSeconds` setting (#4027) — the same setting the
   * remote-admin console routes respect via `resolveCliTimeoutMs`. Clamped to
   * 1..60s; any unset/out-of-range/invalid value (or a settings read failure)
   * falls back to the built-in 15s default so the pre-#4027 behavior is
   * preserved. The app doesn't send a per-call override on this path, so only
   * the global setting is consulted.
   */
  private async resolveCliReplyTimeoutMs(): Promise<number> {
    try {
      const raw = await databaseService.settings.getSetting('meshcoreCliTimeoutSeconds');
      const seconds = raw == null ? NaN : parseInt(raw, 10);
      if (Number.isFinite(seconds) && seconds >= 1 && seconds <= 60) {
        return seconds * 1000;
      }
    } catch (err) {
      logger.debug(`[MeshCore VN ${this.sourceId}] CLI timeout setting read failed, using default: ${(err as Error).message}`);
    }
    return this.CLI_REPLY_EST_TIMEOUT_MS;
  }

  /** Monotonic counter for synthetic CLI-reply message IDs (avoids a same-millisecond collision). */
  private nextCliReplyId = 1;

  /**
   * SendTxtMsg(txtType=CliData) → relay a CLI/admin command to a remote node
   * the app has already logged into, and push its text reply back (issue
   * #4106). Gated on `allowAdminCommands` like the local Set* config commands
   * (issue #3904) — a CLI string can mutate remote config (`set name`,
   * `reboot`, `setperm`, …), and MeshMonitor's admin toggle is the single
   * point of control over whether Virtual Node clients can issue ANY
   * mutating command through this instance, independent of what the remote's
   * own ACL would otherwise allow.
   *
   * On success the reply is queued exactly like an incoming DM (MsgWaiting +
   * SyncNextMessage) rather than pushed directly, mirroring how a real node
   * delivers a CLI reply — same ContactMsgRecv frame, `txtType=CliData`
   * instead of `Plain` so the app renders it in the CLI console, not the chat
   * thread. On failure/timeout we emit nothing further, mirroring
   * SendStatusReq/SendTelemetryReq: a real node that never got a CLI reply
   * doesn't push anything either, so the app's own timeout takes over.
   *
   * Receive-only (#4547 Phase 3): NOT separately guarded here. This method is
   * `private` with exactly one caller, `handleSendTxtMsg`, which already calls
   * `refuseIfReceiveOnly()` before dispatching to CliData vs. plain-DM — a
   * second guard here would be unreachable.
   */
  private async handleSendCliTxtMsg(clientId: string, targetPublicKey: string, command: string): Promise<void> {
    if (!this.allowAdminCommands) {
      logger.debug(`[MeshCore VN ${this.sourceId}] CLI command blocked from ${clientId} (allowAdminCommands off)`);
      this.recordCliHistory(clientId, targetPublicKey, command, { outcome: 'blocked', error: 'ADMIN_COMMANDS_DISABLED' });
      this.send(clientId, encodeErr(ErrorCodes.UnsupportedCmd));
      return;
    }
    const keyShort = targetPublicKey.substring(0, 12);
    const timeoutMs = await this.resolveCliReplyTimeoutMs();
    this.send(clientId, encodeSent(0, 0, timeoutMs));
    try {
      const { reply, elapsedMs } = await this.options.manager.sendCliCommand(targetPublicKey, command, { timeoutMs });
      this.recordCliHistory(clientId, targetPublicKey, command, { outcome: 'ok', reply, elapsedMs });
      const client = this.clients.get(clientId);
      if (!client) return; // client disconnected while the CLI round-trip was in flight
      client.pendingMessages.push({
        id: `cli-${targetPublicKey}-${this.nextCliReplyId++}`,
        fromPublicKey: targetPublicKey,
        text: reply,
        timestamp: Math.floor(Date.now() / 1000),
        messageType: 'cli_reply',
      });
      this.send(clientId, encodeMsgWaitingPush());
      logger.debug(`[MeshCore VN ${this.sourceId}] CLI reply from ${keyShort}… queued for ${clientId} (${reply.length} chars)`);
    } catch (err) {
      const message = (err as Error).message;
      this.recordCliHistory(clientId, targetPublicKey, command, { outcome: cliErrorOutcome(message), error: message });
      logger.warn(`[MeshCore VN ${this.sourceId}] CLI command to ${keyShort}… from ${clientId} failed: ${message}`);
    }
  }

  /**
   * Record a CLI command a phone app sent through this Virtual Node (#5892).
   * There is no MeshMonitor user, so the row names the VN client and its IP.
   */
  private recordCliHistory(
    clientId: string,
    targetPublicKey: string,
    command: string,
    result: { outcome: MeshCoreCliOutcome; reply?: string; error?: string; elapsedMs?: number },
  ): void {
    const contact = this.options.manager.getContacts().find((c) => c.publicKey === targetPublicKey);
    void recordMeshcoreCliHistory({
      sourceId: this.sourceId,
      targetKind: 'remote',
      targetPublicKey,
      targetName: contact?.advName ?? contact?.name ?? null,
      origin: 'vn',
      userId: null,
      username: `vn:${clientId}`,
      ipAddress: this.clients.get(clientId)?.socket.remoteAddress ?? null,
      command,
      ...result,
    });
  }

  /**
   * A DM this node sent was acked by the mesh. Push a SendConfirmed(0x82) to the
   * companion that originated it (matched by ack CRC) so the app marks the
   * message delivered instead of retrying to failure (#3869). The manager's
   * `send_confirmed` is source-global, so we act only on a CRC we recorded for a
   * client send; an unknown CRC (e.g. a DM MeshMonitor itself sent, or one whose
   * client has disconnected) is ignored.
   */
  private handleSendConfirmed(data: { ackCode: number; roundTripMs: number }): void {
    const key = data.ackCode >>> 0;
    const clientId = this.pendingAcks.get(key);
    if (clientId === undefined) return;
    this.pendingAcks.delete(key);
    if (!this.clients.has(clientId)) return; // originating client has gone away
    this.send(clientId, encodeSendConfirmed(data.ackCode, data.roundTripMs));
    logger.debug(
      `[MeshCore VN ${this.sourceId}] ◀ ack confirmed to ${clientId} (crc=${key}, rtt=${data.roundTripMs}ms)`,
    );
  }

  /**
   * Bridge a raw OTA packet to every connected app as a LogRxData(0x88) push —
   * the diagnostic "packet feed" that channel-finder / packet-cracker tools
   * (e.g. Remote-Terminal-for-MeshCore) consume (#3963). The whole OTA frame is
   * forwarded verbatim; the SNR/RSSI ride the push header. A client with no
   * packet-feed UI simply ignores the frame. Unlike text-message delivery this
   * fans out unconditionally (no self-origin filtering): the feed is meant to
   * mirror everything the radio heard, exactly as a real companion would.
   */
  private handleOtaPacket(data: OtaPacketEvent): void {
    if (this.clients.size === 0) return;
    const raw = hexToBytes(data.raw_hex);
    if (raw.length === 0) return; // nothing to forward (missing/blank raw_hex)
    const frame = encodeLogRxData({ snr: data.snr, rssi: data.rssi, raw });
    for (const clientId of this.clients.keys()) {
      this.send(clientId, frame);
    }
  }

  /** Resolve a (≥6-byte) public-key prefix to a full contact key, or null. */
  private resolveContactKey(prefixHex: string): string | undefined {
    if (!prefixHex) return undefined;
    const lc = prefixHex.toLowerCase();
    return this.options.manager.getContacts().find((c) => c.publicKey?.toLowerCase().startsWith(lc))?.publicKey;
  }

  /** Attribution key for a channel send — the fields the manager echoes back. */
  private channelSendKey(channelIdx: number, text: string): string {
    return `${channelIdx} ${text}`;
  }

  /**
   * Remember that `clientId` asked us to transmit `text` on `channelIdx`, so the
   * self-originated event it produces can be suppressed for that client only
   * (#4535). Called before the manager send so the entry is in place when the
   * event fires.
   */
  private rememberClientChannelSend(clientId: string, channelIdx: number, text: string): void {
    this.pruneSendAttributions();
    this.recentClientChannelSends.push({
      key: this.channelSendKey(channelIdx, text),
      clientId,
      expiresAt: Date.now() + this.SEND_ATTRIBUTION_TTL_MS,
    });
  }

  /**
   * Drop an attribution whose send never happened (node refused, or the write
   * threw). The manager emits nothing in that case, so leaving the entry would
   * let it match an unrelated later message with the same text on the same
   * channel and wrongly hide it from this client.
   */
  private forgetClientChannelSend(clientId: string, channelIdx: number, text: string): void {
    const key = this.channelSendKey(channelIdx, text);
    const idx = this.recentClientChannelSends.findIndex((e) => e.key === key && e.clientId === clientId);
    if (idx !== -1) this.recentClientChannelSends.splice(idx, 1);
  }

  /** Drop attribution entries that have aged out (see SEND_ATTRIBUTION_TTL_MS). */
  private pruneSendAttributions(now = Date.now()): void {
    for (let i = this.recentClientChannelSends.length - 1; i >= 0; i--) {
      if (this.recentClientChannelSends[i].expiresAt <= now) {
        this.recentClientChannelSends.splice(i, 1);
      }
    }
  }

  /**
   * Consume the attribution for a self-originated channel message and return the
   * originating client id, or undefined when MeshMonitor itself originated it
   * (web UI, automation, auto-responder — nothing on the VN port sent it).
   *
   * Consuming on match keeps repeats honest: sending the same text twice
   * registers two entries, and each event claims exactly one.
   */
  private claimChannelSendOrigin(channelIdx: number, text: string): string | undefined {
    this.pruneSendAttributions();
    const key = this.channelSendKey(channelIdx, text);
    const idx = this.recentClientChannelSends.findIndex((e) => e.key === key);
    if (idx === -1) return undefined;
    return this.recentClientChannelSends.splice(idx, 1)[0].clientId;
  }

  /**
   * Fan a newly-arrived mesh message out to connected app clients: enqueue it
   * and nudge the app with a MsgWaiting push so it drains via SyncNextMessage.
   *
   * "Newly-arrived" covers both directions. A message MeshMonitor sent is just
   * as new to a companion that didn't send it as one that arrived over RF — the
   * app has no other way to learn about it, since the physical node's companion
   * slot is held by MeshMonitor. Delivery is therefore per-client: everyone gets
   * it except the one client that asked us to transmit it (which already shows
   * it optimistically and would otherwise render it twice) — issue #4535.
   *
   * Direct messages we sent are the one case that stays undeliverable. The
   * companion protocol has no outbound-message frame: ContactMsgRecv(7) means
   * "received FROM this contact", so a self-sent DM could only be encoded as
   * either from ourselves (which no real node ever emits) or from its recipient
   * (which would fabricate a reply they never sent). Neither is honest, so we
   * keep skipping those and document the gap rather than push a misleading
   * frame. Channel messages have no such problem — ChannelMsgRecv(8) carries the
   * originator inline in the body, exactly as a peer node would have heard it.
   */
  private handleIncomingMessage(msg: MeshCoreMessage): void {
    const local = this.options.manager.getLocalNode();
    const selfKey = local?.publicKey?.toLowerCase();
    const selfOriginated = !!selfKey && msg.fromPublicKey?.toLowerCase() === selfKey;
    // Our own channel transmission heard back over the air. A received channel
    // packet carries the synthetic `channel-N` marker in fromPublicKey (not our
    // key), so it is identified by name — and it is a genuine duplicate of
    // something every client has already been given, so it is dropped outright.
    if (this.isChannelMessage(msg) && !selfOriginated && local?.name && msg.fromName === local.name) return;

    let skipClientId: string | undefined;
    if (selfOriginated) {
      const channelIdx = this.sentChannelIndex(msg);
      // A self-sent DM (no channel marker) has no representable frame — see above.
      if (channelIdx === undefined) return;
      skipClientId = this.claimChannelSendOrigin(channelIdx, msg.text);
    }

    let delivered = 0;
    for (const [clientId, client] of this.clients.entries()) {
      if (clientId === skipClientId) continue;
      client.pendingMessages.push(msg);
      this.send(clientId, encodeMsgWaitingPush());
      delivered++;
    }
    if (selfOriginated) {
      // Says who originated it and who it reached — the two facts you need to
      // tell "correctly suppressed for the sender" from "wrongly dropped".
      logger.debug(
        `[MeshCore VN ${this.sourceId}] ◀ self-originated channel msg → ${delivered} client(s)` +
          `${skipClientId ? `, skipped originator ${skipClientId}` : ' (originated in MeshMonitor)'}`,
      );
    }
  }

  /**
   * Channel index of a message WE sent, or undefined when it isn't one. Outgoing
   * channel messages carry the `channel-N` marker in toPublicKey (incoming ones
   * carry it in fromPublicKey) — the same split `encodeIncomingMessage` relies on.
   */
  private sentChannelIndex(msg: MeshCoreMessage): number | undefined {
    const match = /^channel-(\d+)$/.exec(msg.toPublicKey ?? '');
    return match ? Number(match[1]) : undefined;
  }

  /** True when the message belongs to a channel (marker in either key field). */
  private isChannelMessage(msg: MeshCoreMessage): boolean {
    return /^channel-\d+$/.test(msg.fromPublicKey ?? '') || /^channel-\d+$/.test(msg.toPublicKey ?? '');
  }

  /** Map a stored MeshCoreMessage to the right recv frame (channel vs direct). */
  private encodeIncomingMessage(msg: MeshCoreMessage): Buffer {
    const senderTimestamp = toEpochSeconds(msg.timestamp);
    // Forward the real packed path_len byte (0xff = direct) so the companion
    // shows the actual hop count instead of always "direct" (#3871). The value
    // is the raw byte the device reported; the app decodes the hop count the
    // same way MeshMonitor does. Falls back to 0xff (direct) when unknown.
    let wirePathLen = msg.pathLen ?? 0xff;
    // The `channel-N` marker lands in toPublicKey for messages we sent and in
    // fromPublicKey for messages we received — check both.
    const sentChannelIdx = this.sentChannelIndex(msg);
    const channelMatch =
      /^channel-(\d+)$/.exec(msg.toPublicKey ?? '') ?? /^channel-(\d+)$/.exec(msg.fromPublicKey ?? '');
    // A channel message we sent was never received, so it has no pathLen. The
    // 0xFF fallback is read by the app as width bits `11` + 63 hops ("63 hops,
    // 4-byte", #6441). Send "0 hops" at the width the node floods with instead;
    // keep 0xFF only while that width is unknown.
    if (sentChannelIdx !== undefined && (msg.pathLen === null || msg.pathLen === undefined)) {
      const size = this.options.manager.getSendPathHashSize?.() ?? null;
      if (size !== null) wirePathLen = encodeOutPathLen(0, size);
    }
    if (channelMatch) {
      // Channel packets carry the sender's name inline; reconstruct it so the
      // app renders the originator the way the firmware would deliver it.
      const text = msg.fromName ? `${msg.fromName}: ${msg.text}` : msg.text;
      return encodeChannelMsgRecv({
        channelIdx: Number(channelMatch[1]),
        pathLen: wirePathLen,
        txtType: TxtType.Plain,
        senderTimestamp,
        text,
      });
    }
    return encodeContactMsgRecv({
      pubKeyPrefix: hexToBytes(msg.fromPublicKey).subarray(0, 6),
      pathLen: wirePathLen,
      // A CLI reply we queued ourselves (issue #4106) must round-trip as
      // CliData, not Plain, so the app routes it to the CLI console instead
      // of the chat thread — mirroring how a real node tags the reply.
      txtType: msg.messageType === 'cli_reply' ? TxtType.CliData : TxtType.Plain,
      senderTimestamp,
      text: msg.text,
    });
  }

  /** Map MeshMonitor's local-node record to the SelfInfo wire structure. */
  private buildSelfInfo(node: MeshCoreNode): Parameters<typeof encodeSelfInfo>[0] {
    return {
      type: node.advType ?? 1,
      txPower: node.txPower ?? 0,
      maxTxPower: node.maxTxPower ?? 0,
      publicKey: pubKeyHexToBytes(node.publicKey),
      advLat: degreesToFixed(node.latitude),
      advLon: degreesToFixed(node.longitude),
      multiAcks: 0,
      advLocPolicy: node.advLocPolicy ?? 0,
      telemetryMode: packTelemetryMode(
        this.telemetryModeToWire(node.telemetryModeBase),
        this.telemetryModeToWire(node.telemetryModeLoc),
        this.telemetryModeToWire(node.telemetryModeEnv),
      ),
      manualAddContacts: node.manualAddContacts ?? 0,
      radioFreq: mhzToWireFreq(node.radioFreq),
      radioBw: khzToWireBw(node.radioBw),
      radioSf: node.radioSf ?? 0,
      radioCr: node.radioCr ?? 0,
      name: node.name ?? '',
    };
  }

  /** Map MeshMonitor's string telemetry mode back to the wire's 2-bit value. */
  private telemetryModeToWire(mode?: TelemetryMode): number {
    switch (mode) {
      case 'device': return 1;
      case 'always': return 2;
      default: return 0; // 'never' / undefined
    }
  }

  // ───────────────────────── io ─────────────────────────

  private send(clientId: string, payload: Uint8Array): void {
    const client = this.clients.get(clientId);
    if (!client || client.socket.destroyed || !client.socket.writable) return;
    client.socket.write(frameNodeToApp(payload), (error) => {
      if (error) logger.error(`[MeshCore VN ${this.sourceId}] failed to send to ${clientId}:`, error.message);
    });
  }

  private cleanupInactiveClients(): void {
    const now = Date.now();
    for (const [clientId, client] of this.clients.entries()) {
      if (now - client.lastActivity.getTime() > this.CLIENT_TIMEOUT_MS) {
        logger.info(`[MeshCore VN ${this.sourceId}] ${clientId} inactive, disconnecting`);
        client.socket.destroy();
        this.handleClientDisconnect(clientId);
      }
    }
  }
}
