import { Server, Socket } from 'net';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { logger } from '../utils/logger.js';
import meshtasticProtobufService from './meshtasticProtobufService.js';
import protobufService from './protobufService.js';
import { MeshtasticManager } from './meshtasticManager.js';
import databaseService from '../services/database.js';
import type { MeshPacket } from './protobufLoader.js';
import type { DbMessage } from '../db/types.js';
import { getEffectiveDbNodePosition } from './utils/nodeEnhancer.js';
import { MODEM_PRESET_CHANNEL_NAMES } from '../utils/loraFrequency.js';
import { getMaxNodeAgeHours } from './services/nodeDisplaySettings.js';
import { PortNum } from './constants/meshtastic.js';
import { safeJson } from './utils/redactSecrets.js';

const require = createRequire(import.meta.url);
const packageJson = require('../../package.json');

export interface VirtualNodeServerOptions {
  port: number;
  meshtasticManager: MeshtasticManager;
  allowAdminCommands?: boolean; // Allow admin commands through virtual node (default: false for security)
}

/**
 * Per-source virtual node configuration stored inside sources.config.virtualNode
 * for meshtastic_tcp sources. Combined with a MeshtasticManager reference at
 * construction time to form VirtualNodeServerOptions.
 */
export interface VirtualNodeConfig {
  enabled: boolean;
  port: number;
  allowAdminCommands: boolean;
  /**
   * Announce this Virtual Node over mDNS (#6010). Absent means "on unless
   * admin commands are allowed"; see isVirtualNodeAnnounceEnabled().
   */
  announce?: boolean;
}

/**
 * Map LoRa modem preset enum value -> CamelCase preset name used by firmware
 * as the topic-channel-name fallback when slot 0 has no explicit name.
 *
 * Meshtastic firmware emits MQTT topics like `…/MediumFast/!nodeId` for the
 * primary channel when its `settings.name` is empty. mqtt-proxy clients then
 * look up the topic-channel-name in the channel list they were sent during
 * config; if it's not present, they default `uplink_enabled=false` and drop
 * the packet. We mirror the firmware fallback here so VN-supplied channels
 * carry a name that matches the topic.
 *
 * Canonical copy lives in src/utils/loraFrequency.ts (verified against
 * firmware DisplayFormatters.cpp); re-exported here for VN consumers/tests.
 */
export { MODEM_PRESET_CHANNEL_NAMES };

export function getPrimaryChannelNameFallback(modemPreset: unknown): string | undefined {
  if (typeof modemPreset !== 'number') return undefined;
  return MODEM_PRESET_CHANNEL_NAMES[modemPreset];
}

interface ConnectedClient {
  socket: Socket;
  id: string;
  buffer: Buffer;
  connectedAt: Date;
  lastActivity: Date;
  lastConfigSentAt?: Date;
  lastConfigId?: number;
  /**
   * This client has sent a ToRadio.mqttClientProxyMessage on this connection,
   * so it is carrying MQTT for the node (the MQTT Proxy sidecar, or a phone
   * app in proxy mode). See hasMqttProxyClient().
   */
  sentMqttProxy?: boolean;
  // ── Message replay (#6160) ────────────────────────────────────────────────
  /** True once this client qualifies for replay (not loopback/excluded). Set
   *  when its first replay runs; only then may it advance the shared mark. */
  replayTarget?: boolean;
  /** Replay window start (ms), captured when the replay for this client runs. */
  replaySince?: number;
  /** This client's replay finished sending. Gates mark advancement. */
  replayDone?: boolean;
  /** A replay is in flight for this client — guards against double-fire. */
  replayRunning?: boolean;
  /** Settle-delay timer armed after config_complete; reset by a follow-up. */
  replayTimer?: NodeJS.Timeout | null;
}

interface QueuedMessage {
  clientId: string;
  data: Uint8Array;
  timestamp: Date;
}

/**
 * Virtual Node Server
 *
 * Acts as a virtual Meshtastic node, allowing multiple mobile apps to connect
 * simultaneously. Serves cached data from the database and queues outgoing
 * messages to the physical node.
 *
 * Features:
 * - Multi-client TCP server on configurable port
 * - Serves cached node/channel/config data from database
 * - Queues and serializes outbound messages to physical node
 * - Blocks admin commands and config changes (security)
 * - Broadcasts incoming messages to all connected clients
 */
export class VirtualNodeServer extends EventEmitter {
  private config: VirtualNodeServerOptions;
  private allowAdminCommands: boolean;
  private server: Server | null = null;
  private clients: Map<string, ConnectedClient> = new Map();
  private messageQueue: QueuedMessage[] = [];
  private isProcessingQueue = false;
  private nextClientId = 1;
  private cleanupTimer: NodeJS.Timeout | null = null;

  // Protocol constants (same as Meshtastic TCP)
  private readonly START1 = 0x94;
  private readonly START2 = 0xc3;
  private readonly MAX_PACKET_SIZE = 512;
  private readonly QUEUE_MAX_SIZE = 100;

  // Client timeout and cleanup constants
  private readonly CLIENT_TIMEOUT_MS = 300000; // 5 minutes of inactivity before disconnect
  private readonly CLEANUP_INTERVAL_MS = 60000; // Check for inactive clients every minute

  // Admin portnums to block (security). Waypoints and NodeInfo are user
  // traffic and pass through.
  private readonly BLOCKED_PORTNUMS: readonly number[] = [PortNum.ADMIN_APP];

  // ── Message replay (#6160) ──────────────────────────────────────────────
  // Android freezes the Meshtastic app and MeshMonitor drops idle VN clients
  // after 5 min, so text messages stored meanwhile never reach the app. After
  // the config handshake we re-send stored text messages since the app's last
  // sign of life; the app's own packet-id dedup absorbs the overlap. Opt-in
  // (off by default), confirmed limits below (issue #6160). No LoRa airtime —
  // replay only travels the local TCP link to the app.
  private readonly REPLAY_FIRST_TIME_MS = 24 * 60 * 60 * 1000; // no mark yet: last 24 h
  private readonly REPLAY_MARGIN_MS = 10 * 60 * 1000;          // re-send from lastSeen − 10 min
  private readonly REPLAY_MAX_MESSAGES = 2000;                 // cap per connection, keep newest
  private readonly REPLAY_SETTLE_MS = 3000;                    // wait for a follow-up want_config
  private readonly REPLAY_GAP_MS = 50;                         // pacing between messages
  private readonly REPLAY_SAVE_EVERY_MS = 60000;               // throttle the persisted mark write
  // Env-var fallback for the exclude list (scripts, loggers). The typed
  // `virtualNodeReplayExcludeIps` setting overrides it when non-empty.
  private readonly REPLAY_ENV_EXCLUDE_IPS = (process.env.VN_REPLAY_EXCLUDE_IPS ?? '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  // Shared across all target clients (same phone shows up on LAN/VPN with
  // different IPs). ms; null until the first replay completes. Persisted per
  // source so it survives restarts.
  private replayLastSeen: number | null = null;
  private replayLastSaved = 0;

  constructor(config: VirtualNodeServerOptions) {
    super();
    this.config = config;
    this.allowAdminCommands = config.allowAdminCommands ?? false; // Default to false for security
  }

  /**
   * Check if a connected client is from localhost (container-internal).
   * Localhost clients are trusted (e.g. scripts executed by MeshMonitor itself).
   */
  private isLocalhostClient(client: ConnectedClient): boolean {
    const remoteAddress = client.socket.remoteAddress;
    return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
  }

  /**
   * Start the virtual node server
   */
  async start(): Promise<void> {
    if (this.server) {
      logger.warn('Virtual node server already started');
      return;
    }

    // #6160: kick off the replay-mark load but do NOT await it here. start()
    // must create the server synchronously — issue #4000's listen-error
    // recovery (and its test) relies on `new Server()` running in the same
    // tick as the start() call. The mark is only read after a client finishes
    // its config handshake (≥ the settle delay later), so this floating load
    // always resolves well before the first replay.
    void this.loadReplayMark().catch((error) => {
      logger.warn('Virtual node: failed to load replay mark:', error);
    });

    return new Promise((resolve, reject) => {
      this.server = new Server((socket) => this.handleNewClient(socket));

      this.server.on('error', (error) => {
        const failed = this.server;
        this.server = null; // allow a future start() to retry instead of no-op'ing
        failed?.close();
        logger.error('Virtual node server error:', error);
        // EventEmitter throws synchronously when 'error' is emitted with no
        // listeners attached — no caller currently listens for it on a
        // VirtualNodeServer instance, so an unconditional emit here would
        // turn a recoverable bind failure (e.g. EADDRINUSE) into an
        // uncaught exception. Only emit if someone is actually listening.
        if (this.listenerCount('error') > 0) {
          this.emit('error', error);
        }
        reject(error);
      });

      this.server.listen(this.config.port, () => {
        logger.info(`🌐 Virtual node server listening on port ${this.config.port}`);

        // Start cleanup timer
        this.cleanupTimer = setInterval(() => {
          this.cleanupInactiveClients();
        }, this.CLEANUP_INTERVAL_MS);

        this.emit('listening');
        resolve();
      });
    });
  }

  /**
   * Stop the virtual node server
   */
  async stop(): Promise<void> {
    if (!this.server) {
      return;
    }

    // Stop cleanup timer
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    // Disconnect all clients
    for (const client of this.clients.values()) {
      if (client.replayTimer) {
        clearTimeout(client.replayTimer);
        client.replayTimer = null;
      }
      client.socket.destroy();
    }
    this.clients.clear();

    // Close server
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          logger.info('🛑 Virtual node server stopped');
          this.server = null;
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  /**
   * Handle new client connection
   */
  private handleNewClient(socket: Socket): void {
    const clientId = `vn-${this.nextClientId++}`;
    const now = new Date();
    const client: ConnectedClient = {
      socket,
      id: clientId,
      buffer: Buffer.alloc(0),
      connectedAt: now,
      lastActivity: now,
    };

    this.clients.set(clientId, client);
    logger.debug(`📱 Virtual node client connected: ${clientId} (${this.clients.size} total)`);

    // Audit log the connection (fire-and-forget async)
    databaseService.auditLogAsync(
      null, // system event
      'virtual_node_connect',
      'virtual_node',
      JSON.stringify({ clientId, ip: socket.remoteAddress || 'unknown' }),
      socket.remoteAddress || null
    ).catch(error => {
      logger.error('Failed to audit log virtual node connection:', error);
    });

    socket.on('data', (data: Buffer) => this.handleClientData(clientId, data));
    socket.on('close', () => this.handleClientDisconnect(clientId));
    socket.on('error', (error) => {
      logger.error(`Virtual node client ${clientId} error:`, error.message);
      this.handleClientDisconnect(clientId);
    });

    // Client will request config via wantConfigId message
    // We wait for their request instead of sending unsolicited config

    this.emit('client-connected', clientId);
  }

  /**
   * Handle client disconnect
   */
  private handleClientDisconnect(clientId: string): void {
    const client = this.clients.get(clientId);
    if (client) {
      this.clients.delete(clientId);
      // #6160: tear down any pending settle timer. Advance the shared mark to
      // this client's last activity ONLY if its replay actually finished — a
      // client that left mid-replay keeps the mark put, so the next connect
      // replays the whole set again.
      if (client.replayTimer) {
        clearTimeout(client.replayTimer);
        client.replayTimer = null;
      }
      if (client.replayTarget && client.replayDone) {
        void this.saveReplayMark(client.lastActivity.getTime(), true);
      }
      logger.debug(`📱 Virtual node client disconnected: ${clientId} (${this.clients.size} remaining)`);

      // Audit log the disconnection (fire-and-forget async)
      databaseService.auditLogAsync(
        null, // system event
        'virtual_node_disconnect',
        'virtual_node',
        JSON.stringify({ clientId, ip: client.socket.remoteAddress || 'unknown' }),
        client.socket.remoteAddress || null
      ).catch(error => {
        logger.error('Failed to audit log virtual node disconnection:', error);
      });

      this.emit('client-disconnected', clientId);
    }
  }

  /**
   * Handle data from client
   */
  private handleClientData(clientId: string, data: Buffer): void {
    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    // Update last activity timestamp
    client.lastActivity = new Date();

    // #6160: the app is alive, so keep the shared replay mark current — but
    // only once this client's own replay has finished. Until then the mark
    // stays put so a mid-replay write cannot skip the rest of the backlog.
    if (client.replayTarget && client.replayDone) {
      void this.saveReplayMark(client.lastActivity.getTime());
    }

    // Append to client's buffer
    client.buffer = Buffer.concat([client.buffer, data]);

    // Process all complete frames
    while (client.buffer.length >= 4) {
      const result = this.parseFrame(client.buffer);

      if (result.type === 'incomplete') {
        // Wait for more data
        break;
      }

      if (result.type === 'invalid') {
        // Skip invalid data
        client.buffer = result.remaining;
        continue;
      }

      if (result.type === 'complete') {
        // Process the message
        void this.handleClientMessage(clientId, result.payload);
        client.buffer = result.remaining;
      }
    }
  }

  /**
   * Parse a frame from the buffer
   */
  private parseFrame(buffer: Buffer):
    | { type: 'incomplete' }
    | { type: 'invalid'; remaining: Buffer }
    | { type: 'complete'; payload: Uint8Array; remaining: Buffer } {

    // Look for frame start
    const startIndex = this.findFrameStart(buffer);

    if (startIndex === -1) {
      // No valid frame start found
      return { type: 'invalid', remaining: Buffer.alloc(0) };
    }

    // Remove data before frame start
    if (startIndex > 0) {
      buffer = buffer.subarray(startIndex);
    }

    // Need at least 4 bytes for header
    if (buffer.length < 4) {
      return { type: 'incomplete' };
    }

    // Read length from header
    const lengthMSB = buffer[2];
    const lengthLSB = buffer[3];
    const payloadLength = (lengthMSB << 8) | lengthLSB;

    // Validate payload length
    if (payloadLength > this.MAX_PACKET_SIZE) {
      logger.warn(`Invalid payload length ${payloadLength}, skipping frame`);
      return { type: 'invalid', remaining: buffer.subarray(1) };
    }

    // Wait for complete frame
    const frameLength = 4 + payloadLength;
    if (buffer.length < frameLength) {
      return { type: 'incomplete' };
    }

    // Extract payload
    const payload = new Uint8Array(buffer.subarray(4, frameLength));
    const remaining = buffer.subarray(frameLength);

    return { type: 'complete', payload, remaining };
  }

  /**
   * Find frame start marker in buffer
   */
  private findFrameStart(buffer: Buffer): number {
    for (let i = 0; i < buffer.length - 1; i++) {
      if (buffer[i] === this.START1 && buffer[i + 1] === this.START2) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Handle parsed message from client
   */
  private async handleClientMessage(clientId: string, payload: Uint8Array): Promise<void> {
    try {
      logger.trace(`Virtual node: Received ${payload.length} bytes from ${clientId}`);

      // Parse the ToRadio message
      const toRadio = await meshtasticProtobufService.parseToRadio(payload);

      if (!toRadio) {
        logger.warn(`Virtual node: Unable to parse message from ${clientId}`);
        return;
      }

      logger.trace(`Virtual node: Parsed message from ${clientId}:`, safeJson(toRadio, 2));

      // Handle different message types
      if (toRadio.packet) {
        // Check if this is a blocked portnum (admin commands)
        const portnum = toRadio.packet.decoded?.portnum;
        // Normalize portnum to handle both string and number enum values
        const normalizedPortNum = meshtasticProtobufService.normalizePortNum(portnum);
        const isSelfAddressed = toRadio.packet.from === toRadio.packet.to;

        // ── Issue #2602: ack-and-drop removeByNodenum ──────────────────────
        // The Meshtastic mobile app exposes a "delete node" gesture that
        // ships an AdminMessage with `removeByNodenum`. If we forward that
        // to the physical node it either (a) succeeds and deletes a real
        // node from the device's NodeDB or (b) fails because the node never
        // lived on the device (which is the bug in #2602 — synthetic /
        // restamped MeshMonitor entries that the app sees as "real").
        //
        // In either case the user wants the deletion to come from
        // MeshMonitor's UI, not from the embedded Meshtastic app. Intercept
        // these requests at the boundary, ack them with errorReason=NONE so
        // the app doesn't hang, and drop them silently. This applies
        // *regardless* of allowAdminCommands — the global guidance from
        // #2602 is "deletion is a MeshMonitor-only operation."
        if (normalizedPortNum === PortNum.ADMIN_APP) {
          const earlyAdminPayload = toRadio.packet.decoded?.payload;
          if (earlyAdminPayload) {
            try {
              const adminMsg = protobufService.decodeAdminMessage(
                earlyAdminPayload instanceof Uint8Array ? earlyAdminPayload : new Uint8Array(earlyAdminPayload)
              );
              if (adminMsg && adminMsg.removeByNodenum !== undefined && adminMsg.removeByNodenum !== null) {
                const targetNodeNum = Number(adminMsg.removeByNodenum);
                logger.warn(`🛡️  Virtual node: Intercepted removeByNodenum for node ${targetNodeNum} from ${clientId} — ack-and-drop (issue #2602; deletions must go through MeshMonitor UI)`);

                // Fabricate a routing ACK so the requesting client doesn't
                // wait forever. Only send it back to the originating
                // client — never broadcast (other clients shouldn't see a
                // ghost ack for a request they didn't make).
                const requestId = Number(toRadio.packet.id) >>> 0;
                const localNodeInfo = this.config.meshtasticManager.getLocalNodeInfo();
                const ackFromNodeNum = localNodeInfo?.nodeNum ?? targetNodeNum;
                const requesterNodeNum = Number(toRadio.packet.from) || ackFromNodeNum;

                const ackBytes = await meshtasticProtobufService.createFakeRoutingAck(
                  requestId,
                  requesterNodeNum,
                  ackFromNodeNum,
                );
                if (ackBytes) {
                  await this.sendToClient(clientId, ackBytes);
                  logger.debug(`Virtual node: Sent fake routing ack (requestId=${requestId}) to ${clientId} after dropping removeByNodenum`);
                } else {
                  logger.warn(`Virtual node: Could not fabricate routing ack for dropped removeByNodenum from ${clientId}`);
                }
                return;
              }
            } catch (decodeError) {
              // Don't fail open here — if we can't decode an ADMIN_APP
              // packet we let the existing block-or-allow logic below
              // handle it the same way it always has.
              logger.debug(`Virtual node: removeByNodenum probe could not decode admin message; falling through (${(decodeError as Error).message})`);
            }
          }
        }
        // ────────────────────────────────────────────────────────────────────

        // Only enforce blocking if allowAdminCommands is false (default)
        if (!this.allowAdminCommands && normalizedPortNum && this.BLOCKED_PORTNUMS.includes(normalizedPortNum)) {
          // Universal check: block addContact from ALL clients (including localhost)
          // addContact can corrupt the physical node's PKI key store (fixes #1487)
          if (normalizedPortNum === PortNum.ADMIN_APP) {
            const adminPayloadForContactCheck = toRadio.packet.decoded?.payload;
            if (adminPayloadForContactCheck) {
              try {
                const adminMsg = protobufService.decodeAdminMessage(
                  adminPayloadForContactCheck instanceof Uint8Array ? adminPayloadForContactCheck : new Uint8Array(adminPayloadForContactCheck)
                );
                if (adminMsg && adminMsg.addContact !== undefined && adminMsg.addContact !== null) {
                  logger.warn(`Virtual node: Blocked addContact admin message from ${clientId} - this would corrupt PKI keys on the physical node`);
                  // Ack-and-drop (issue #6163): the Android app awaits a routing ack
                  // for add_contact before sending a DM and otherwise stalls ~30 s.
                  const requestId = Number(toRadio.packet.id) >>> 0;
                  const ackFromNodeNum = this.config.meshtasticManager.getLocalNodeInfo()?.nodeNum ?? Number(toRadio.packet.to);
                  const requesterNodeNum = Number(toRadio.packet.from) || ackFromNodeNum;
                  const ackBytes = await meshtasticProtobufService.createFakeRoutingAck(requestId, requesterNodeNum, ackFromNodeNum);
                  if (ackBytes) {
                    await this.sendToClient(clientId, ackBytes);
                  }
                  return;
                }
              } catch (decodeError) {
                // If we can't decode, continue with other checks
                logger.debug(`Virtual node: Could not decode admin message for addContact check, continuing`);
              }
            }
          }

          // Localhost bypass: scripts running inside the container connect through
          // the Virtual Node and need admin command access (fixes #1766)
          const client = this.clients.get(clientId);
          if (client && this.isLocalhostClient(client)) {
            logger.debug(`Virtual node: Allowing admin command from localhost client ${clientId} (portnum ${normalizedPortNum}/${meshtasticProtobufService.getPortNumName(normalizedPortNum)})`);
            // Fall through to queue the message
          } else if (isSelfAddressed) {
            // Self-addressed blocked portnum - allow through (self-addressed admin
            // queries like getConfig are safe; addContact was already blocked above)
            logger.debug(`Virtual node: Allowing self-addressed command from ${clientId} (portnum ${normalizedPortNum}/${meshtasticProtobufService.getPortNumName(normalizedPortNum)})`);
          } else {
            // Check if this is a favorite/unfavorite command - these should be intercepted
            // and processed locally to update the database (fixes #1000)
            const adminPayload = toRadio.packet.decoded?.payload;
            if (adminPayload) {
              try {
                const adminMsg = protobufService.decodeAdminMessage(
                  adminPayload instanceof Uint8Array ? adminPayload : new Uint8Array(adminPayload)
                );

                if (adminMsg) {
                  // Handle setFavoriteNode
                  if (adminMsg.setFavoriteNode !== undefined && adminMsg.setFavoriteNode !== null) {
                    const targetNodeNum = Number(adminMsg.setFavoriteNode);
                    logger.debug(`⭐ Virtual node: Intercepted setFavoriteNode for node ${targetNodeNum} from ${clientId}`);

                    await databaseService.nodes.setNodeFavorite(targetNodeNum, true, this.config.meshtasticManager.sourceId);
                    logger.debug(`✅ Virtual node: Updated database - node ${targetNodeNum} is now favorite`);

                    // Don't block - let the command through to the physical node
                    // Continue to queueMessage below
                  }
                  // Handle removeFavoriteNode
                  else if (adminMsg.removeFavoriteNode !== undefined && adminMsg.removeFavoriteNode !== null) {
                    const targetNodeNum = Number(adminMsg.removeFavoriteNode);
                    logger.debug(`☆ Virtual node: Intercepted removeFavoriteNode for node ${targetNodeNum} from ${clientId}`);

                    await databaseService.nodes.setNodeFavorite(targetNodeNum, false, this.config.meshtasticManager.sourceId);
                    logger.debug(`✅ Virtual node: Updated database - node ${targetNodeNum} is no longer favorite`);

                    // Don't block - let the command through to the physical node
                    // Continue to queueMessage below
                  }
                  else {
                    // Other admin commands - block them
                    logger.warn(`Virtual node: Blocked admin command from ${clientId} (portnum ${normalizedPortNum}/${meshtasticProtobufService.getPortNumName(normalizedPortNum)})`);
                    logger.warn(`Virtual node: Blocked packet details:`, safeJson({
                      from: toRadio.packet.from,
                      to: toRadio.packet.to,
                      wantAck: toRadio.packet.wantAck,
                      portnum: normalizedPortNum,
                      portnumName: meshtasticProtobufService.getPortNumName(normalizedPortNum),
                      originalPortnum: portnum,
                      decoded: toRadio.packet.decoded,
                    }, 2));
                    // Silently drop the message
                    return;
                  }
                } else {
                  // Couldn't decode admin message - block it to be safe
                  logger.warn(`Virtual node: Blocked undecodable admin command from ${clientId}`);
                  return;
                }
              } catch (decodeError) {
                // Failed to decode admin message - block it to be safe
                logger.warn(`Virtual node: Failed to decode admin message from ${clientId}, blocking:`, decodeError);
                return;
              }
            } else {
              // Admin packet with no payload - block it
              logger.warn(`Virtual node: Blocked admin command from ${clientId} (portnum ${normalizedPortNum}/${meshtasticProtobufService.getPortNumName(normalizedPortNum)})`);
              logger.warn(`Virtual node: Blocked packet details:`, safeJson({
                from: toRadio.packet.from,
                to: toRadio.packet.to,
                wantAck: toRadio.packet.wantAck,
                portnum: normalizedPortNum,
                portnumName: meshtasticProtobufService.getPortNumName(normalizedPortNum),
                originalPortnum: portnum,
                decoded: toRadio.packet.decoded,
              }, 2));
              // Silently drop the message
              return;
            }
          }
        } else if (this.allowAdminCommands && normalizedPortNum && this.BLOCKED_PORTNUMS.includes(normalizedPortNum)) {
          // Admin commands are explicitly allowed via configuration
          logger.debug(`Virtual node: Allowing admin command from ${clientId} (portnum ${normalizedPortNum}/${meshtasticProtobufService.getPortNumName(normalizedPortNum)}) - this source allows admin commands`);
        }

        // Process the packet locally so it appears in the web UI
        // Create a FromRadio message wrapping this MeshPacket
        try {
          // Fix for issue #626: Android clients send packets with from=0
          // We need to populate the from field for local storage so messages
          // are correctly attributed in the UI (otherwise shows as !00000000)

          let overrideFrom: number | undefined = undefined;

          if (!toRadio.packet.from || toRadio.packet.from === 0 || toRadio.packet.from === '0') {
            const localNodeInfo = this.config.meshtasticManager.getLocalNodeInfo();
            if (localNodeInfo) {
              logger.trace(`Virtual node: Populating missing 'from' field for local storage with ${localNodeInfo.nodeId} (${localNodeInfo.nodeNum})`);
              overrideFrom = localNodeInfo.nodeNum;
            } else {
              logger.warn(`Virtual node: Cannot populate 'from' field - local node info not available yet`);
            }
          }

          const fromRadioMessage = await meshtasticProtobufService.createFromRadioWithPacket(toRadio.packet, overrideFrom);
          if (fromRadioMessage) {
            logger.trace(`Virtual node: Processing outgoing message locally from ${clientId} (portnum: ${normalizedPortNum}/${meshtasticProtobufService.getPortNumName(normalizedPortNum)})`);
            // Process locally through MeshtasticManager to store in database
            // Pass context to prevent broadcast loop and preserve the packet ID as requestId for ACK matching
            // The packet.id is the client-generated message ID that will be returned in ACK packets
            await this.config.meshtasticManager.processIncomingData(fromRadioMessage, {
              skipVirtualNodeBroadcast: true,
              virtualNodeRequestId: toRadio.packet.id // Preserve for ACK matching
            });
            logger.debug(`Virtual node: Stored outgoing message in database with requestId: ${toRadio.packet.id}`);

            // Issue #6436: mirror an outgoing text message to the OTHER connected
            // clients, the same way a message sent from the web UI is relayed to
            // every client. Without this, a message typed in one app never shows
            // up in the other apps sharing this virtual node. The sender is
            // excluded so its own app does not show the message twice. This is a
            // local TCP write only: nothing extra goes over the air, and the
            // receiving apps only display the packet (they do not resend it).
            if (normalizedPortNum === PortNum.TEXT_MESSAGE_APP) { // (replies and reactions included)
              const mirror = await this.buildClientMirrorFrame(toRadio.packet, overrideFrom, fromRadioMessage);
              await this.broadcastToClients(mirror, clientId);
            }
          }
        } catch (error) {
          logger.error(`Virtual node: Failed to process outgoing message locally:`, error);
          // Continue anyway - we still want to forward to physical node
        }

        // Queue the message to be sent to the physical node
        // Fix for issue #626: Strip PKI encryption from packets with from=0
        // Android clients send PKI-encrypted packets with from=0, which fail validation
        // at the physical node when relayed through the Virtual Node Server proxy.
        // We strip the PKI encryption so these packets can be processed as non-encrypted messages.
        const strippedPayload = await meshtasticProtobufService.stripPKIEncryption(payload);
        logger.trace(`Virtual node: Queueing message from ${clientId} (portnum: ${portnum})`);
        this.queueMessage(clientId, strippedPayload);
      } else if (toRadio.wantConfigId) {
        // Client is requesting config with a specific ID
        // Rate limit: ignore rapid-fire config requests with the same ID (prevents reconnect loops)
        // Allow requests with a different wantConfigId (legitimate follow-up from Android clients)
        const client = this.clients.get(clientId);
        const CONFIG_COOLDOWN_MS = 5000;
        const isSameConfigId = client?.lastConfigId === toRadio.wantConfigId;
        if (isSameConfigId && client?.lastConfigSentAt && (Date.now() - client.lastConfigSentAt.getTime()) < CONFIG_COOLDOWN_MS) {
          logger.warn(`Virtual node: Ignoring duplicate config request from ${clientId} (ID: ${toRadio.wantConfigId}) - config was sent ${Date.now() - client.lastConfigSentAt.getTime()}ms ago (cooldown: ${CONFIG_COOLDOWN_MS}ms)`);
        } else {
          logger.debug(`Virtual node: Client ${clientId} requesting config with ID ${toRadio.wantConfigId}`);
          await this.sendInitialConfig(clientId, toRadio.wantConfigId);
        }
      } else if (toRadio.heartbeat) {
        // Handle heartbeat locally - don't forward to physical node
        // iOS clients expect a response packet within a timeout window or they disconnect
        // Send a QueueStatus response to keep the connection alive
        logger.debug(`Virtual node: Received heartbeat from ${clientId}, sending QueueStatus response`);
        const queueStatusResponse = await meshtasticProtobufService.createQueueStatus({
          res: 0,
          free: 32,
          maxlen: 32,
          meshPacketId: 0,
        });
        if (queueStatusResponse) {
          await this.sendToClient(clientId, queueStatusResponse);
        }
      } else if (toRadio.mqttClientProxyMessage) {
        // MQTT Proxy message: decode ServiceEnvelope locally for Server Channel Database decryption
        // Then forward to physical radio as normal
        const proxyMsg = toRadio.mqttClientProxyMessage;
        const proxyData = proxyMsg.data;
        const proxyClient = this.clients.get(clientId);
        if (proxyClient) proxyClient.sentMqttProxy = true;

        if (proxyData && proxyData.length > 0) {
          try {
            const envelope = meshtasticProtobufService.decodeServiceEnvelope(
              proxyData instanceof Uint8Array ? proxyData : new Uint8Array(proxyData)
            );

            if (envelope && envelope.packet) {
              // Mark as MQTT-sourced for UI display
              envelope.packet.viaMqtt = true;

              // Wrap in FromRadio using existing helper and process locally
              const fromRadioMessage = await meshtasticProtobufService.createFromRadioWithPacket(envelope.packet);
              if (fromRadioMessage) {
                logger.trace(`Virtual node: Processing MQTT proxy message locally from ${clientId} (channel: ${envelope.channelId || 'unknown'}, gateway: ${envelope.gatewayId || 'unknown'})`);
                await this.config.meshtasticManager.processIncomingData(fromRadioMessage, {
                  skipVirtualNodeBroadcast: true,
                  // #5923: never touched our radio, so its channel field says
                  // nothing about which of our channels the sender is on.
                  fromMqttProxy: true,
                });
              }
            } else {
              logger.warn(`Virtual node: MQTT proxy message from ${clientId} has no decodable packet, forwarding to radio only`);
            }
          } catch (error) {
            logger.error(`Virtual node: Failed to process MQTT proxy message locally from ${clientId}:`, error);
            // Continue - still forward to physical node
          }
        } else {
          logger.warn(`Virtual node: MQTT proxy message from ${clientId} has no data payload`);
        }

        // Always forward to physical radio regardless of local processing result
        logger.trace(`Virtual node: Forwarding MQTT proxy message from ${clientId} to physical node`);
        this.queueMessage(clientId, payload);
      } else if (toRadio.disconnect) {
        // Handle disconnect request locally - don't forward to physical node
        logger.debug(`Virtual node: Client ${clientId} requested disconnect`);
        // The socket close will be handled by the 'close' event handler
      } else {
        // Forward other message types to physical node only if they require it
        // Log the message type for debugging
        const messageType = Object.keys(toRadio).filter(k => k !== 'payloadVariant' && toRadio[k as keyof typeof toRadio] !== undefined);
        logger.trace(`Virtual node: Forwarding message type [${messageType.join(', ')}] from ${clientId} to physical node`);
        this.queueMessage(clientId, payload);
      }
    } catch (error) {
      logger.error(`Virtual node: Error handling message from ${clientId}:`, error);
    }
  }

  /**
   * Queue a message to be sent to the physical node
   */
  private queueMessage(clientId: string, data: Uint8Array): void {
    if (this.messageQueue.length >= this.QUEUE_MAX_SIZE) {
      logger.warn(`Virtual node: Message queue full (${this.QUEUE_MAX_SIZE}), dropping message from ${clientId}`);
      return;
    }

    this.messageQueue.push({
      clientId,
      data,
      timestamp: new Date(),
    });

    logger.trace(`Virtual node: Queued message from ${clientId} (queue size: ${this.messageQueue.length})`);

    // Start processing queue if not already
    if (!this.isProcessingQueue) {
      void this.processQueue();
    }
  }

  /**
   * Process queued messages (one at a time)
   */
  private async processQueue(): Promise<void> {
    if (this.isProcessingQueue) {
      return;
    }

    this.isProcessingQueue = true;

    while (this.messageQueue.length > 0) {
      const message = this.messageQueue.shift();
      if (!message) {
        break;
      }

      try {
        // Forward to physical node via MeshtasticManager
        await this.config.meshtasticManager.sendRawMessage(message.data);
        logger.trace(`Virtual node: Forwarded message from ${message.clientId} to physical node`);
      } catch (error) {
        logger.error(`Virtual node: Failed to forward message from ${message.clientId}:`, error);
      }

      // Small delay between messages to avoid overwhelming the physical node
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    this.isProcessingQueue = false;
  }

  /**
   * Send initial config data to a client using hybrid approach:
   * - Rebuild dynamic data (MyNodeInfo, NodeInfo) from database for freshness
   * - Use cached static data (config, channels, metadata) for performance
   */
  /**
   * Rebuild channel messages from the database.
   * Channels are rebuilt from DB rather than sent from cache because the physical
   * radio often sends channels with empty name strings. All 8 channel slots
   * (including disabled ones with role=0) are sent to match real firmware behavior.
   */
  private async sendChannelsFromDb(clientId: string): Promise<{ sent: number; disconnected: boolean }> {
    const sourceId = this.config.meshtasticManager.sourceId;
    const dbChannels = await databaseService.channels.getAllChannels(sourceId);

    // When slot 0 has an empty name in our DB, the firmware uses the LoRa
    // modem preset (e.g. "MediumFast") as the MQTT topic channel name.
    // Mirror that fallback so mqtt-proxy clients can match topics to
    // channel entries (otherwise uplink_enabled defaults to false and every
    // packet is dropped).
    const deviceConfig = this.config.meshtasticManager.getActualDeviceConfig?.();
    let presetFallback = getPrimaryChannelNameFallback(deviceConfig?.lora?.modemPreset);

    // getActualDeviceConfig() is in-memory only: handleDisconnected() nulls it
    // on every physical-node disconnect until the device re-sends LoRa config
    // on reconnect. A client requesting config during that window would
    // otherwise get slot 0 with no name at all, which the Meshtastic app
    // renders as the placeholder "Channel 0" (#4037). Fall back to the durable
    // per-source `lora.preset.<sourceId>` setting written by
    // persistModemPreset() (same fallback channelRoutes.ts, unifiedRoutes.ts,
    // and sourceDashboardData.ts already use).
    if (!presetFallback) {
      try {
        const raw = await databaseService.settings.getSetting(`lora.preset.${sourceId}`);
        const n = raw != null ? Number(raw) : NaN;
        if (Number.isFinite(n)) presetFallback = getPrimaryChannelNameFallback(n);
      } catch (err) {
        logger.debug(`Virtual node: Failed to load persisted modem preset for source ${sourceId}:`, err);
      }
    }

    let sent = 0;
    for (const ch of dbChannels) {
      const client = this.clients.get(clientId);
      if (!client || client.socket.destroyed) {
        return { sent, disconnected: true };
      }

      const effectiveName = ch.name || (ch.id === 0 ? presetFallback : undefined);

      const channelMessage = await meshtasticProtobufService.createChannel({
        index: ch.id,
        settings: {
          name: effectiveName,
          psk: ch.psk ? Buffer.from(ch.psk, 'base64') : undefined,
          uplinkEnabled: ch.uplinkEnabled ? true : undefined,
          downlinkEnabled: ch.downlinkEnabled ? true : undefined,
          positionPrecision: ch.positionPrecision,
          // #5248: tell VN clients the real flag, so an app that edits the
          // channel and sends set_channel back does not turn AEAD off.
          useAead: ch.useAead ? true : undefined,
        },
        role: ch.role ?? (ch.id === 0 ? 1 : 2),
      });

      if (channelMessage) {
        await this.sendToClient(clientId, channelMessage);
        sent++;
        logger.debug(`Virtual node: Sent rebuilt channel ${ch.id} (${effectiveName || 'unnamed'}) role=${ch.role}`);
      }
    }
    return { sent, disconnected: false };
  }

  /**
   * Send NodeInfo entries from the database to a client.
   *
   * Issue #2602: We must NOT ship the broadcast pseudo-node (`!ffffffff`,
   * nodeNum 0xFFFFFFFF) or any other synthetic placeholder rows to the
   * Meshtastic client. Those rows exist only as FK targets for messages
   * (broadcast) or as topology breadcrumbs (NeighborInfo / traceroute hops);
   * they are not real radio peers and the connected app would render them as
   * zombies on its node list and map. Filter them here.
   *
   * We also scope the active-node query to this manager's sourceId so a
   * multi-source MeshMonitor doesn't bleed nodes from one source into another
   * source's virtual node clients.
   */
  private async sendNodeInfosFromDb(clientId: string): Promise<{ sent: number; disconnected: boolean }> {
    const sourceId = this.config.meshtasticManager.sourceId;
    const maxNodeAgeHours = await getMaxNodeAgeHours(databaseService.settings, sourceId);
    // maxNodeAgeHours 0 = "unlimited" (#4947, #5376): replay every node,
    // matching what the MeshMonitor Nodes list shows.
    const allNodes = maxNodeAgeHours > 0
      ? await databaseService.nodes.getActiveNodes(maxNodeAgeHours / 24, sourceId)
      : await databaseService.nodes.getHeardNodes(sourceId);
    let sent = 0;

    // Broadcast pseudo-node — see issue #2602. Existing installations may
    // already have this row stamped with `lastHeard` from before the fix in
    // meshtasticManager.processTextMessageProtobuf, so we cannot rely on the
    // activity filter alone to keep it out.
    const BROADCAST_NODE_NUM = 4294967295;

    for (const node of allNodes) {
      // Defensive filter: never ship synthetic / pseudo-nodes to the client.
      if (node.nodeNum === BROADCAST_NODE_NUM || node.nodeId === '!ffffffff') {
        continue;
      }

      const client = this.clients.get(clientId);
      if (!client || client.socket.destroyed) {
        return { sent, disconnected: true };
      }

      // Surface the effective position (override if enabled) so virtual node
      // clients see the user-set custom location instead of stale device GPS
      // (issue #2847).
      const effPos = getEffectiveDbNodePosition(node);
      // Flags only the radio knows (#5921). A node the radio did not list was
      // still heard by this source, so it counts as heard on LoRa unless MQTT
      // brought it; absent, Android 2.8.x badges it "unheard".
      const flags = this.config.meshtasticManager.getDeviceNodeFlags(node.nodeNum);
      const nodeInfoMessage = await meshtasticProtobufService.createNodeInfo({
        nodeNum: node.nodeNum,
        user: {
          id: node.nodeId,
          longName: node.longName || 'Unknown',
          shortName: node.shortName || '????',
          hwModel: node.hwModel || 0,
          role: node.role ?? undefined,
          publicKey: node.publicKey ?? undefined,
          // User flags (#6575). The radio's own value for is_unmessagable wins,
          // because the DB stores "unset" as false; without it, only a stored
          // true is sent and an unset field stays unset.
          isLicensed: node.isLicensed ? true : false,
          isUnmessagable: flags?.isUnmessagable ?? (node.isUnmessagable ? true : undefined),
        },
        position: (effPos.latitude != null && effPos.longitude != null) ? {
          latitude: effPos.latitude,
          longitude: effPos.longitude,
          altitude: effPos.altitude ?? 0,
          time: node.lastHeard || Math.floor(Date.now() / 1000),
        } : undefined,
        deviceMetrics: (node.batteryLevel != null || node.voltage != null ||
                       node.channelUtilization != null || node.airUtilTx != null) ? {
          batteryLevel: node.batteryLevel ?? undefined,
          voltage: node.voltage ?? undefined,
          channelUtilization: node.channelUtilization ?? undefined,
          airUtilTx: node.airUtilTx ?? undefined,
        } : undefined,
        snr: node.snr ?? undefined,
        lastHeard: node.lastHeard ?? undefined,
        hopsAway: node.hopsAway ?? undefined,
        viaMqtt: node.viaMqtt ? true : false,
        isFavorite: node.isFavorite ? true : false,
        isKeyManuallyVerified: flags?.isKeyManuallyVerified,
        isMuted: flags?.isMuted,
        hasXeddsaSigned: flags?.hasXeddsaSigned,
        heardOnCurrentLora: flags?.heardOnCurrentLora ?? !node.viaMqtt,
      });

      if (nodeInfoMessage) {
        await this.sendToClient(clientId, nodeInfoMessage);
        sent++;
      }
    }
    return { sent, disconnected: false };
  }

  private async sendInitialConfig(clientId: string, configId?: number): Promise<void> {
    // Meshtastic firmware config state machine order (from PhoneAPI.cpp):
    //   "the client apps ASSUME THIS SEQUENCE, DO NOT CHANGE IT"
    //   1. MyNodeInfo  2. OwnNodeInfo  3. Metadata  4. Channels
    //   5. Config (×8)  6. ModuleConfig (×16)  7. OtherNodeInfos  8. ConfigComplete
    //
    // Special nonce values:
    //   69420 (NONCE_ONLY_CONFIG): skips OtherNodeInfos (step 7)
    //   69421 (NONCE_ONLY_DB):    skips Channels/Config/ModuleConfig (steps 4-6),
    //                             jumps from OwnNodeInfo to OtherNodeInfos
    //   Any other value:          full sequence (all 8 steps)
    const NONCE_ONLY_CONFIG = 69420;
    const NONCE_ONLY_DB = 69421;
    const isDbOnlyRequest = configId === NONCE_ONLY_DB;
    const isConfigOnly = configId === NONCE_ONLY_CONFIG;

    logger.debug(`Virtual node: Starting to send ${isDbOnlyRequest ? 'DB-only' : isConfigOnly ? 'config-only' : 'full'} config to ${clientId}${configId ? ` (ID: ${configId})` : ''}`);
    try {
      // Check if config capture is complete before sending anything
      if (!this.config.meshtasticManager.isInitConfigCaptureComplete()) {
        logger.warn(`Virtual node: Config capture not yet complete, cannot send config to ${clientId}`);
        logger.warn(`Virtual node: Physical node may be restarting - client should retry after initialization completes`);
        return;
      }

      const cachedMessages = this.config.meshtasticManager.getCachedInitConfig();
      if (cachedMessages.length === 0) {
        logger.warn(`Virtual node: No cached init config available yet, cannot send config to ${clientId}`);
        return;
      }

      let sentCount = 0;

      // === DB-ONLY REQUEST (69421): OtherNodeInfos + ConfigComplete ===
      // Firmware skips channels, config, and moduleConfig for this nonce.
      if (isDbOnlyRequest) {
        logger.debug(`Virtual node: DB-only config request - sending NodeInfo + ConfigComplete`);

        const nodeResult = await this.sendNodeInfosFromDb(clientId);
        sentCount += nodeResult.sent;
        if (nodeResult.disconnected) {
          logger.warn(`Virtual node: Client ${clientId} disconnected during DB-only NodeInfo send`);
          return;
        }
        logger.debug(`Virtual node: ✓ Sent ${nodeResult.sent} NodeInfo entries for DB-only request`);

        const configComplete = await meshtasticProtobufService.createConfigComplete(configId || 1);
        if (configComplete) {
          await this.sendToClient(clientId, configComplete);
          sentCount++;
        }

        logger.debug(`Virtual node: ✅ DB-only config sent to ${clientId} (${sentCount} messages)`);

        const client = this.clients.get(clientId);
        if (client) {
          client.lastConfigSentAt = new Date();
          client.lastConfigId = configId;
          this.scheduleReplay(clientId); // #6160
        }
        return;
      }

      // === CONFIG REPLAY (69420 or full/random) ===
      // Matches firmware order: MyNodeInfo → Metadata → Channels → Config → ModuleConfig
      //   → OtherNodeInfos (only for full/random, skipped for 69420) → ConfigComplete

      // --- STEP 1: MyNodeInfo (rebuilt from DB) ---
      const localNodeInfo = this.config.meshtasticManager.getLocalNodeInfo();
      if (localNodeInfo) {
        const localNode = await databaseService.nodes.getNode(localNodeInfo.nodeNum, this.config.meshtasticManager.sourceId);

        let firmwareVersion = (localNodeInfo as any).firmwareVersion;
        if (!firmwareVersion && localNode?.firmwareVersion) {
          firmwareVersion = localNode.firmwareVersion;
        }
        if (!firmwareVersion) {
          firmwareVersion = '2.6.0';
        }

        const vnFirmwareVersion = `${firmwareVersion}-MM${packageJson.version}`;
        logger.debug(`Virtual node: Sending MyNodeInfo with nodeNum=${localNodeInfo.nodeNum} (${localNodeInfo.nodeId}) fw=${vnFirmwareVersion} to ${clientId}`);

        const myNodeInfoMessage = await meshtasticProtobufService.createMyNodeInfo({
          myNodeNum: localNodeInfo.nodeNum,
          numBands: 13,
          firmwareVersion: vnFirmwareVersion,
          rebootCount: localNode?.rebootCount || 0,
          bitrate: 17.24,
          messageTimeoutMsec: 300000,
          minAppVersion: 20200,
          maxChannels: 8,
        });

        if (myNodeInfoMessage) {
          await this.sendToClient(clientId, myNodeInfoMessage);
          sentCount++;
          logger.debug(`Virtual node: ✓ Sent MyNodeInfo`);
        }
      } else {
        logger.warn(`Virtual node: No local node info available, skipping MyNodeInfo`);
      }

      // --- STEP 2: Metadata (from cache, with firmware version rewrite) ---
      for (const message of cachedMessages) {
        if (message.type !== 'metadata') continue;

        const client = this.clients.get(clientId);
        if (!client || client.socket.destroyed) {
          logger.warn(`Virtual node: Client ${clientId} disconnected during metadata send`);
          return;
        }

        const rewritten = await meshtasticProtobufService.rewriteMetadataFirmwareVersion(
          message.data,
          `-MM${packageJson.version}`
        );
        await this.sendToClient(clientId, rewritten || message.data);
        sentCount++;
        logger.debug(`Virtual node: ✓ Sent metadata`);
      }

      // --- STEP 3: Channels (rebuilt from DB) ---
      const channelResult = await this.sendChannelsFromDb(clientId);
      sentCount += channelResult.sent;
      if (channelResult.disconnected) {
        logger.warn(`Virtual node: Client ${clientId} disconnected during channel send`);
        return;
      }
      logger.debug(`Virtual node: ✓ Sent ${channelResult.sent} channels from database`);

      // --- STEP 4: Config + ModuleConfig (from cache) ---
      let staticCount = 0;
      for (const message of cachedMessages) {
        if (message.type === 'myInfo' || message.type === 'nodeInfo' ||
            message.type === 'channel' || message.type === 'configComplete' ||
            message.type === 'metadata' || message.type === 'fromRadio') {
          continue;
        }

        const client = this.clients.get(clientId);
        if (!client || client.socket.destroyed) {
          logger.warn(`Virtual node: Client ${clientId} disconnected during config replay (sent ${sentCount} messages)`);
          return;
        }

        await this.sendToClient(clientId, message.data);
        sentCount++;
        staticCount++;
      }
      logger.debug(`Virtual node: ✓ Sent ${staticCount} cached static messages (config, moduleConfig)`);

      // --- STEP 5: OtherNodeInfos (only for full/random, skipped for 69420) ---
      if (!isConfigOnly) {
        const nodeResult = await this.sendNodeInfosFromDb(clientId);
        sentCount += nodeResult.sent;
        if (nodeResult.disconnected) {
          logger.warn(`Virtual node: Client ${clientId} disconnected during NodeInfo send`);
          return;
        }
        logger.debug(`Virtual node: ✓ Sent ${nodeResult.sent} NodeInfo entries from database`);
      }

      // --- STEP 6: ConfigComplete ---
      const useConfigId = configId || 1;
      const configComplete = await meshtasticProtobufService.createConfigComplete(useConfigId);
      if (configComplete) {
        await this.sendToClient(clientId, configComplete);
        sentCount++;
        logger.debug(`Virtual node: ✓ ConfigComplete sent (ID: ${useConfigId})`);
      }

      logger.debug(`Virtual node: ✅ ${isConfigOnly ? 'Config-only' : 'Full'} config sent to ${clientId} (${sentCount} messages)`);

      const client = this.clients.get(clientId);
      if (client) {
        client.lastConfigSentAt = new Date();
        client.lastConfigId = configId;
        this.scheduleReplay(clientId); // #6160
      }
    } catch (error) {
      logger.error(`Virtual node: Error sending initial config to ${clientId}:`, error);
    }
  }

  /**
   * Send a message to a specific client
   */
  private async sendToClient(clientId: string, data: Uint8Array): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    // Check if socket is still writable
    if (client.socket.destroyed || !client.socket.writable) {
      logger.debug(`Virtual node: Socket ${clientId} not writable, skipping send`);
      return;
    }

    const frame = this.createFrame(data);
    return new Promise((resolve, reject) => {
      client.socket.write(frame, (error) => {
        if (error) {
          logger.error(`Virtual node: Failed to send to ${clientId}:`, error.message);
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * Broadcast a message to all connected clients, optionally skipping one
   * (the client the message came from, #6436).
   */
  public async broadcastToClients(data: Uint8Array, excludeClientId?: string): Promise<void> {
    const frame = this.createFrame(data);
    const promises: Promise<void>[] = [];

    for (const [clientId, client] of this.clients.entries()) {
      if (clientId === excludeClientId) continue;
      // Skip clients with destroyed sockets
      if (client.socket.destroyed || !client.socket.writable) {
        logger.debug(`Virtual node: Skipping broadcast to ${clientId} (socket not writable)`);
        continue;
      }

      const promise = new Promise<void>((resolve) => {
        try {
          client.socket.write(frame, (error) => {
            if (error) {
              logger.error(`Virtual node: Failed to broadcast to ${clientId}:`, error.message);
            }
            resolve();
          });
        } catch (error) {
          logger.error(`Virtual node: Exception broadcasting to ${clientId}:`, error);
          resolve();
        }
      });
      promises.push(promise);
    }

    await Promise.all(promises);
    if (this.clients.size > 0) {
      logger.debug(`Virtual node: Broadcasted message to ${promises.length}/${this.clients.size} clients`);
    }
  }

  /**
   * Send a message to a single "proxy delegate" client instead of all clients.
   *
   * Used for FromRadio.mqttClientProxyMessage frames (#4037 follow-up): the
   * device asks its client to publish the payload to the MQTT broker. A
   * physical node only ever has one BLE client, so firmware assumes exactly
   * one proxy. Broadcasting the frame to every connected app would make each
   * of them publish the same envelope — duplicate publishes on the broker.
   * Mirror the physical-node behavior by delegating to the most recently
   * connected client with a live, writable socket (newest wins). Clients that
   * have identified as the MQTT proxy (`sentMqttProxy`, #5013) take precedence,
   * so a non-proxy client connecting later doesn't steal the uplink (#5927).
   */
  public async broadcastToProxyDelegate(data: Uint8Array): Promise<void> {
    let delegateId: string | null = null;
    let delegateConnectedAt = 0;
    let delegateIsProxy = false;
    for (const [clientId, client] of this.clients.entries()) {
      if (client.socket.destroyed || !client.socket.writable) {
        continue;
      }
      const isProxy = client.sentMqttProxy === true;
      const connectedAt = client.connectedAt.getTime();
      if (
        !delegateId ||
        (isProxy && !delegateIsProxy) ||
        (isProxy === delegateIsProxy && connectedAt > delegateConnectedAt)
      ) {
        delegateId = clientId;
        delegateConnectedAt = connectedAt;
        delegateIsProxy = isProxy;
      }
    }

    if (!delegateId) {
      logger.debug('Virtual node: No writable client available as MQTT proxy delegate, dropping frame');
      return;
    }

    logger.debug(`Virtual node: Sending MQTT proxy frame to delegate ${delegateId} (newest of ${this.clients.size} clients)`);
    try {
      await this.sendToClient(delegateId, data);
    } catch (error) {
      // sendToClient rejects on write error; swallow it so this method stays
      // self-contained like broadcastToClients — a failed delegate write must
      // never throw into the packet-processing path.
      logger.error(`Virtual node: Failed to send proxy frame to ${delegateId}:`, (error as Error).message);
    }
  }

  // ── Message replay for the owner's app (#6160) ─────────────────────────────
  // A phone app is closed/frozen to save battery; on reconnect a real node
  // hands it the queue it missed. MeshMonitor stores every text message, so
  // after the config handshake we re-send the ones stored since the app's last
  // sign of life (minus a 10-min margin). Each goes out with its ORIGINAL
  // packet id and sender, so the app drops duplicates by itself. The mark is
  // shared across all target clients (one phone, many IPs on LAN/VPN).

  /** Opt-in master switch (global setting, default off). */
  private async isReplayEnabled(): Promise<boolean> {
    try {
      const raw = await databaseService.settings.getSetting('virtualNodeReplayEnabled');
      return raw === '1' || raw === 'true';
    } catch (error) {
      logger.warn('Virtual node replay: could not read the enable flag:', error);
      return false;
    }
  }

  /** Excluded IPs (scripts, loggers). The typed setting wins over the env var
   *  when it has any entry; otherwise the env var fallback applies. */
  private async getReplayExcludedIps(): Promise<string[]> {
    try {
      const raw = await databaseService.settings.getSetting('virtualNodeReplayExcludeIps');
      const fromSetting = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      return fromSetting.length > 0 ? fromSetting : this.REPLAY_ENV_EXCLUDE_IPS;
    } catch (error) {
      logger.warn('Virtual node replay: could not read the exclude list:', error);
      return this.REPLAY_ENV_EXCLUDE_IPS;
    }
  }

  /** Any client except localhost and the excluded IPs (scripts, loggers). */
  private isReplayTarget(remoteAddress: string | undefined, excludedIps: string[]): boolean {
    const ip = (remoteAddress || '').replace(/^::ffff:/, '');
    if (!ip || ip === '127.0.0.1' || ip === '::1') {
      return false;
    }
    return !excludedIps.includes(ip);
  }

  private replayMarkKey(): string {
    return `virtualNode.replayLastSeen.${this.config.meshtasticManager.sourceId}`;
  }

  private async loadReplayMark(): Promise<void> {
    try {
      const raw = await databaseService.settings.getSetting(this.replayMarkKey());
      const n = raw != null ? Number(raw) : NaN;
      if (Number.isFinite(n) && n > 0) {
        this.replayLastSeen = n;
        this.replayLastSaved = n;
      }
      logger.info(`📬 Virtual node replay: last sign of life ${this.replayLastSeen ? new Date(this.replayLastSeen).toISOString() : 'none (first replay sends the last 24 h)'}`);
    } catch (error) {
      logger.warn('Virtual node replay: could not load the mark:', error);
    }
  }

  /** Advance the shared mark; written to the DB at most once a minute unless forced. */
  private async saveReplayMark(ms: number, force = false): Promise<void> {
    if (ms > (this.replayLastSeen ?? 0)) {
      this.replayLastSeen = ms;
    }
    const pending = (this.replayLastSeen ?? 0) - this.replayLastSaved;
    if (pending <= 0 || (!force && pending < this.REPLAY_SAVE_EVERY_MS)) {
      return;
    }
    this.replayLastSaved = this.replayLastSeen ?? 0;
    try {
      await databaseService.settings.setSetting(this.replayMarkKey(), String(this.replayLastSeen));
    } catch (error) {
      logger.warn('Virtual node replay: could not save the mark:', error);
    }
  }

  private computeReplaySince(): number {
    return this.replayLastSeen
      ? this.replayLastSeen - this.REPLAY_MARGIN_MS
      : Date.now() - this.REPLAY_FIRST_TIME_MS;
  }

  /**
   * Called after each ConfigComplete. Waits a settle delay in case the app
   * asks for config again, so we do not replay twice; a follow-up resets it.
   */
  private scheduleReplay(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client || client.replayDone) {
      return;
    }
    if (client.replayTimer) {
      clearTimeout(client.replayTimer);
    }
    client.replayTimer = setTimeout(() => {
      client.replayTimer = null;
      void this.replayToClient(clientId);
    }, this.REPLAY_SETTLE_MS);
  }

  /** Stored text messages only (TEXT_MESSAGE_APP, reactions/replies included); skip
   *  MeshMonitor's own notes and the app's own sends; DMs only when they
   *  involve the local node. */
  private isReplayableMessage(m: DbMessage, localNodeNum: number): boolean {
    if (Number(m.portnum) !== PortNum.TEXT_MESSAGE_APP) { // reactions and replies included
      return false;
    }
    if (!String(m.id).includes('_')) {
      return false; // MeshMonitor's own notes (e.g. "User info exchange requested"), not mesh packets
    }
    const from = Number(m.fromNodeNum) >>> 0;
    const to = Number(m.toNodeNum) >>> 0;
    if (from === localNodeNum && m.sourcePath === 'tcp_radio') {
      return false; // the app already stored its own send
    }
    const channel = Number(m.channel);
    if (channel === -1) {
      return from === localNodeNum || to === localNodeNum; // DM must involve the local node
    }
    return channel >= 0 && channel <= 7;
  }

  /**
   * Issue #6595: the copy of a client's text message that is mirrored to the
   * other virtual-node clients (#6436) must look like the packet the radio
   * actually sends. A client such as termtastic hands the radio a plain
   * decoded DM and lets the firmware PKI-encrypt it, so `pki_encrypted` is
   * unset on the packet we receive. The Android app files PKI DMs under
   * PKC_CHANNEL_INDEX and everything else under the packet's channel, so the
   * mirrored copy landed in a different conversation from the peer's replies
   * (which arrive PKI-encrypted). When the DM goes to a peer with a known public
   * key and no key mismatch, re-encode the mirror with `pki_encrypted = true`,
   * matching the web-UI path (#6162). Channel messages and broadcasts are
   * returned unchanged.
   */
  private async buildClientMirrorFrame(
    packet: (MeshPacket & { pkiEncrypted?: boolean }) | undefined,
    overrideFrom: number | undefined,
    fallback: Uint8Array,
  ): Promise<Uint8Array> {
    try {
      if (!packet || packet.pkiEncrypted) {
        return fallback;
      }
      const to = Number(packet.to) >>> 0;
      if (!to || to === 0xffffffff) {
        return fallback; // broadcast / channel message
      }
      const localNodeNum = this.config.meshtasticManager.getLocalNodeInfo()?.nodeNum;
      if (localNodeNum !== undefined && to === Number(localNodeNum) >>> 0) {
        return fallback; // addressed to ourselves, never PKI-encrypted
      }
      const node = await databaseService.nodes.getNode(to, this.config.meshtasticManager.sourceId);
      if (!node?.publicKey || node.keyMismatchDetected) {
        return fallback;
      }
      const marked: MeshPacket & { pkiEncrypted: boolean } = { ...packet, pkiEncrypted: true };
      const rebuilt = await meshtasticProtobufService.createFromRadioWithPacket(marked, overrideFrom);
      return rebuilt ?? fallback;
    } catch (error) {
      logger.debug('Virtual node: could not mark mirrored DM as PKI-encrypted, sending as received:', error);
      return fallback;
    }
  }

  /**
   * A DM is PKI-encrypted when it involves the local node, the peer has a
   * public key, and no key mismatch is flagged for that peer. #6166 only set
   * this on the live broadcast copy; the replay rebuilds each packet from the
   * stored row, so recompute it here — otherwise Android files replayed DMs
   * under channel 0 (#6162). Cached per peer for the duration of one run.
   */
  private async computePkiEncrypted(
    m: DbMessage,
    localNodeNum: number,
    pkiCache: Map<number, boolean>,
  ): Promise<boolean> {
    if (Number(m.channel) !== -1) {
      return false; // channel messages are never PKI-encrypted DMs
    }
    const from = Number(m.fromNodeNum) >>> 0;
    const to = Number(m.toNodeNum) >>> 0;
    if (from !== localNodeNum && to !== localNodeNum) {
      return false; // not a DM with the local node
    }
    const peer = from === localNodeNum ? to : from;
    if (!pkiCache.has(peer)) {
      const node = await databaseService.nodes.getNode(peer, this.config.meshtasticManager.sourceId);
      pkiCache.set(peer, !!node?.publicKey && !node.keyMismatchDetected);
    }
    return pkiCache.get(peer) ?? false;
  }

  /** Replay the stored backlog to one client, paced 50 ms apart. */
  private async replayToClient(clientId: string): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client || client.replayDone || client.replayRunning) {
      return;
    }

    // Opt-in: do nothing (and never touch the mark) unless the operator turned
    // it on. Read fresh so a runtime toggle takes effect without a restart.
    if (!(await this.isReplayEnabled())) {
      return;
    }

    // Loopback and excluded IPs are never replay targets and never move the mark.
    const excludedIps = await this.getReplayExcludedIps();
    client.replayTarget = this.isReplayTarget(client.socket.remoteAddress, excludedIps);
    if (!client.replayTarget) {
      return;
    }

    client.replayRunning = true;
    try {
      const manager = this.config.meshtasticManager;
      const localNodeInfo = manager.getLocalNodeInfo();
      if (!localNodeInfo) {
        logger.warn(`Virtual node replay: no local node info yet, nothing replayed to ${clientId}`);
        return;
      }
      const localNodeNum = Number(localNodeInfo.nodeNum) >>> 0;
      const since = this.computeReplaySince();
      client.replaySince = since;

      const rows = await databaseService.messages.getMessagesAfterTimestamp(since, manager.sourceId);
      let selected = rows.filter((m) => this.isReplayableMessage(m, localNodeNum));
      if (selected.length > this.REPLAY_MAX_MESSAGES) {
        selected = selected.slice(-this.REPLAY_MAX_MESSAGES); // keep the newest, preserve order
      }

      const pkiCache = new Map<number, boolean>();
      let sent = 0;
      for (const m of selected) {
        const current = this.clients.get(clientId);
        if (!current || current.socket.destroyed) {
          logger.warn(`Virtual node replay: ${clientId} left after ${sent}/${selected.length} messages; the mark is kept for next time`);
          return; // replayDone stays false, so the mark is not advanced
        }
        const pkiEncrypted = await this.computePkiEncrypted(m, localNodeNum, pkiCache);
        const data = await meshtasticProtobufService.createFromRadioTextMessage({
          id: m.id, // original packet id = last '_' segment (#6168)
          fromNodeNum: Number(m.fromNodeNum) >>> 0,
          toNodeNum: Number(m.toNodeNum) >>> 0,
          text: m.text || '',
          channel: Number(m.channel), // DM (-1) maps to channel 0 inside
          timestamp: Number(m.timestamp),
          rxTime: m.rxTime ?? null,
          rxSnr: m.rxSnr ?? null,
          rxRssi: m.rxRssi ?? null,
          hopLimit: m.hopLimit ?? null,
          hopStart: m.hopStart ?? null, // so the app can show the hop count
          viaMqtt: m.viaMqtt ?? null,
          replyId: m.replyId ?? null,
          emoji: m.emoji ?? null,
          pkiEncrypted,
          isAutomation: m.isAutomation ?? null,
        });
        if (data) {
          await this.sendToClient(clientId, data);
          sent++;
        }
        await new Promise((resolve) => setTimeout(resolve, this.REPLAY_GAP_MS));
      }

      client.replayDone = true;
      void this.saveReplayMark(client.lastActivity.getTime(), true);
      logger.info(`📬 Virtual node replay: sent ${sent} message(s) stored since ${new Date(since).toISOString()} to ${clientId} (${client.socket.remoteAddress})`);
    } catch (error) {
      logger.error(`Virtual node replay: failed for ${clientId}:`, error);
    } finally {
      client.replayRunning = false;
    }
  }

  /**
   * Create a framed message (4-byte header + payload)
   */
  private createFrame(data: Uint8Array): Buffer {
    const length = data.length;
    const header = Buffer.from([
      this.START1,
      this.START2,
      (length >> 8) & 0xff, // MSB
      length & 0xff,         // LSB
    ]);
    return Buffer.concat([header, Buffer.from(data)]);
  }

  /**
   * Clean up inactive clients that haven't sent data within the timeout period
   */
  private cleanupInactiveClients(): void {
    const now = Date.now();
    const clientsToRemove: string[] = [];

    for (const [clientId, client] of this.clients.entries()) {
      const inactiveMs = now - client.lastActivity.getTime();
      if (inactiveMs > this.CLIENT_TIMEOUT_MS) {
        logger.debug(`Virtual node: Client ${clientId} inactive for ${Math.floor(inactiveMs / 1000)}s, disconnecting`);
        clientsToRemove.push(clientId);
      }
    }

    // Disconnect inactive clients
    for (const clientId of clientsToRemove) {
      const client = this.clients.get(clientId);
      if (client) {
        client.socket.destroy();
        this.handleClientDisconnect(clientId);
      }
    }
  }

  /**
   * Get connected client count
   */
  /**
   * True when a connected client has injected MQTT proxy traffic on its
   * current connection (#5013). It is the only sign MeshMonitor has of the
   * MQTT Proxy sidecar: nothing in the TCP handshake names a client. False
   * does not mean "no sidecar" — one attached to a quiet broker has sent
   * nothing yet.
   */
  public hasMqttProxyClient(): boolean {
    for (const client of this.clients.values()) {
      if (client.sentMqttProxy && !client.socket.destroyed) return true;
    }
    return false;
  }

  public getClientCount(): number {
    return this.clients.size;
  }

  /**
   * Re-send initial config to all connected clients.
   * Called after the physical node reconnects and config capture completes,
   * so clients get fresh channel/config data through the proper sendInitialConfig()
   * flow rather than via raw broadcast (which can cause "Channel Name" bug #1567).
   */
  public async refreshAllClients(): Promise<void> {
    const clientIds = Array.from(this.clients.keys());
    if (clientIds.length === 0) {
      logger.debug('Virtual node: No connected clients to refresh');
      return;
    }

    logger.debug(`Virtual node: Refreshing config for ${clientIds.length} connected client(s) after physical node reconnection`);
    for (const clientId of clientIds) {
      const client = this.clients.get(clientId);
      if (client && !client.socket.destroyed) {
        try {
          await this.sendInitialConfig(clientId);
          logger.debug(`Virtual node: Refreshed config for client ${clientId}`);
        } catch (error) {
          logger.error(`Virtual node: Failed to refresh config for client ${clientId}:`, error);
        }
      }
    }
  }

  /**
   * Get queue size
   */
  public getQueueSize(): number {
    return this.messageQueue.length;
  }

  /**
   * Get detailed client information
   */
  public getClientDetails(): Array<{
    id: string;
    ip: string;
    connectedAt: Date;
    lastActivity: Date;
  }> {
    const details: Array<{
      id: string;
      ip: string;
      connectedAt: Date;
      lastActivity: Date;
    }> = [];

    for (const [clientId, client] of this.clients.entries()) {
      details.push({
        id: clientId,
        ip: client.socket.remoteAddress || 'unknown',
        connectedAt: client.connectedAt,
        lastActivity: client.lastActivity,
      });
    }

    return details;
  }

  /**
   * Check if server is running
   */
  public isRunning(): boolean {
    return this.server !== null;
  }

  /**
   * TCP port this virtual node listens on. Used by the remote-admin CLI
   * console to point the `meshtastic` CLI at the VN loopback endpoint
   * instead of opening a second connection to the physical radio.
   */
  public getPort(): number {
    return this.config.port;
  }

  public isAdminCommandsAllowed(): boolean {
    return this.allowAdminCommands;
  }
}
