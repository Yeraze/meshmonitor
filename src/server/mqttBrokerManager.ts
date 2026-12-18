/**
 * MQTT broker source manager.
 *
 * Hosts an embedded MQTT broker (Aedes) on a configured TCP port. Local
 * Meshtastic devices connect and publish ServiceEnvelope-wrapped
 * MeshPackets; this manager decodes them and persists nodes / messages /
 * positions / telemetry under its own `sourceId`.
 *
 * Emits a `local-packet` event so MqttBridgeManager instances can pick
 * up locally-originated traffic and forward it upstream.
 */

import { EventEmitter } from 'events';
import { MqttBroker, type MqttBrokerPublish } from './transports/mqttBroker.js';
import { MqttPacketFilter, type ServiceEnvelopeShape } from './mqttPacketFilter.js';
import { ingestServiceEnvelope, bootstrapMqttChannelDatabase } from './mqttIngestion.js';
import { parseGatewayNodeNum } from './utils/okToMqtt.js';
import meshtasticProtobufService from './meshtasticProtobufService.js';
import { channelDecryptionService } from './services/channelDecryptionService.js';
import type { ISourceManager, SourceStatus } from './sourceManagerRegistry.js';
import type { Source } from '../db/repositories/sources.js';
import { loadAllNodesAsDeviceInfo } from './utils/dbNodeMapper.js';
import type { DeviceInfo } from './meshtasticManager.js';
import { DistanceDeleteScheduler, type DistanceDeleteStartReason } from './services/distanceDeleteScheduler.js';
import { MAX_HOP_LIMIT } from './constants/meshtastic.js';
import {
  applyHopLimitPolicy,
  resolveHopLimitPolicy,
  type HopLimitPolicy,
  type StoredHopLimitPolicy,
} from './mqttHopLimitPolicy.js';
import { logger } from '../utils/logger.js';
import type { MqttNativeReadiness } from './services/mqttNative/mqttNativeSendService.js';

export interface MqttBrokerSourceConfig {
  listener: { port: number; host?: string };
  auth: { username: string; password: string };
  gateway: {
    nodeNum: number;
    nodeId: string;
    longName: string;
    shortName: string;
  };
  rootTopic?: string;
  /**
   * Legacy zero-hop toggle (issue #3084). Superseded by
   * `downlinkHopLimitOverride` (#4081) but still honored so stored configs
   * written before 4.14 keep clamping to 0 without a data migration:
   * `true` with no numeric override is equivalent to
   * `downlinkHopLimitOverride: 0`. The override always wins when both are
   * present. New saves from the UI write only the numeric field, so a source
   * migrates itself the next time it is edited.
   */
  zeroHopInjection?: boolean;
  /**
   * When set (0–7), rewrite `hop_limit` to this value on Meshtastic
   * ServiceEnvelopes the broker forwards back to its connected MQTT clients
   * (issue #4081). `0` reproduces the public Meshtastic broker's behavior —
   * devices receiving an MQTT-bridged packet won't re-flood it over RF. A
   * nonzero value deliberately does the opposite: packets pulled in from
   * MQTT get re-injected with that many hops left, so every node in RF range
   * may rebroadcast them. That is an airtime/flood risk on a busy mesh and
   * is opt-in for a reason.
   *
   * The transform runs on delivery to each subscriber; the original payload
   * still drives our ingestion and uplink-bridge paths, so persisted hop
   * diagnostics and upstream re-publishes stay accurate. Undefined (with no
   * legacy `zeroHopInjection`) means pass through unchanged.
   */
  downlinkHopLimitOverride?: number;
  /**
   * Raise / clamp hop-limit policy (#5188, #5190) — the successor to the
   * blunt `downlinkHopLimitOverride` "set" above. Both halves are opt-in and
   * off by default. When present and enabling at least one half it wins
   * outright; when absent the legacy fields are mapped onto their raise+clamp
   * equivalent so pre-4.17 configs keep behaving identically. See
   * `mqttHopLimitPolicy.ts` for the evaluation order and the `hop_start`
   * rationale.
   */
  hopLimitPolicy?: StoredHopLimitPolicy;
}

/**
 * Protocol max for `hop_limit`. Re-exported from `constants/meshtastic.ts`,
 * which is the canonical home; kept here so existing importers (sourceRoutes)
 * keep working.
 */
export { MAX_HOP_LIMIT };

export interface MqttBrokerStatus extends SourceStatus {
  listening: boolean;
  clientCount: number;
  packetsIn: number;
  packetsIngested: number;
  packetsDropped: number;
  lastError: string | null;
}

export interface MqttBrokerLocalPacket {
  topic: string;
  payload: Buffer;
  retained: boolean;
  envelope: ServiceEnvelopeShape;
  clientId: string | null;
}

/**
 * Events emitted on the MqttBrokerManager EventEmitter:
 * - 'local-packet' (p: MqttBrokerLocalPacket)
 * - 'client-connected' (clientId: string)
 * - 'client-disconnected' (clientId: string)
 */
/** #5708: how long a skip-raise mark lasts, and how many may be held. */
const SKIP_RAISE_TTL_MS = 60_000;
const SKIP_RAISE_MAX_ENTRIES = 5_000;

/**
 * #5791: the portnum of a channel-encrypted packet, read with the channel
 * keys MeshMonitor already holds, or null when none of them fits. A phone's
 * MQTT client proxy uplinks encrypted unless the channel is unencrypted, so
 * without this a "raise text messages" policy never matched a phone's text.
 *
 * Only the portnum is read. `hop_limit` sits in the MeshPacket header, outside
 * the encrypted bytes, so a raise re-encodes the envelope around the same
 * ciphertext and nothing is re-encrypted.
 */
function peekEncryptedPortnum(packet: {
  from?: number;
  to?: number;
  id?: number;
  channel?: number;
  encrypted?: Uint8Array;
}): number | null {
  if (!packet.encrypted || packet.encrypted.length === 0) return null;
  if (typeof packet.from !== 'number' || typeof packet.id !== 'number') return null;
  return channelDecryptionService.peekPortnum(
    packet.encrypted,
    packet.id >>> 0,
    packet.from >>> 0,
    typeof packet.channel === 'number' ? packet.channel : undefined,
    typeof packet.to === 'number' ? packet.to >>> 0 : undefined,
  );
}

export class MqttBrokerManager extends EventEmitter implements ISourceManager {
  readonly sourceId: string;
  readonly sourceType: Source['type'] = 'mqtt_broker';
  private readonly sourceName: string;
  private readonly config: MqttBrokerSourceConfig;
  private broker: MqttBroker | null = null;
  private packetsIn = 0;
  private packetsIngested = 0;
  private packetsDropped = 0;
  private readonly filter: MqttPacketFilter;
  private readonly distanceDeleteScheduler: DistanceDeleteScheduler;
  private readonly hopLimitPolicy: HopLimitPolicy | null;
  private readonly rootTopicPrefix: string;

  constructor(sourceId: string, sourceName: string, config: MqttBrokerSourceConfig) {
    super();
    this.sourceId = sourceId;
    this.sourceName = sourceName;
    this.config = config;
    this.filter = new MqttPacketFilter({});
    this.distanceDeleteScheduler = new DistanceDeleteScheduler(sourceId);
    this.rootTopicPrefix = (config.rootTopic ?? 'msh') + '/';
    this.hopLimitPolicy = resolveHopLimitPolicy(config);
  }

  /** Start this source's per-source auto-delete-by-distance scheduler (#3901). */
  async startDistanceDeleteScheduler(reason?: DistanceDeleteStartReason): Promise<void> {
    await this.distanceDeleteScheduler.start(reason);
  }

  /** Stop this source's per-source auto-delete-by-distance scheduler (#3901). */
  stopDistanceDeleteScheduler(): void {
    this.distanceDeleteScheduler.stop();
  }

  async start(): Promise<void> {
    if (this.broker) return;
    await bootstrapMqttChannelDatabase(this.sourceId);
    // #5791: the forward hook reads encrypted portnums from the cached channel
    // keys and cannot load them itself, so load them before the first packet.
    if (this.hopLimitPolicy?.raise) void channelDecryptionService.refreshChannelCache();
    this.broker = new MqttBroker({
      port: this.config.listener.port,
      host: this.config.listener.host,
      auth: this.config.auth,
      brokerId: `meshmonitor-${this.sourceId}`,
      forwardTransform: this.hopLimitPolicy !== null
        ? (topic, payload) => this.transformForwardedPayload(topic, payload)
        : undefined,
    });

    this.broker.on('publish', (msg) => this.handlePublish(msg));
    this.broker.on('client-connected', (id) => this.emit('client-connected', id));
    this.broker.on('client-disconnected', (id) => this.emit('client-disconnected', id));
    this.broker.on('error', (err) => {
      logger.error(`MqttBrokerManager ${this.sourceId} error: ${err.message}`);
    });

    await this.broker.start();
    logger.info(
      `MQTT broker source ${this.sourceId} listening on ${this.config.listener.host ?? '0.0.0.0'}:${this.config.listener.port}`,
    );

    // Per-source auto-delete-by-distance (#3901) — scoped to this broker's
    // own nodes/settings, not the old global all-sources singleton. Background
    // concern: a settings-read hiccup must not stop the broker from listening.
    this.distanceDeleteScheduler.start().catch((err) =>
      logger.error(`Failed to start distance-delete scheduler for source ${this.sourceId}:`, err));
  }

  async stop(): Promise<void> {
    if (!this.broker) return;
    this.distanceDeleteScheduler.stop();
    await this.broker.stop();
    this.broker = null;
  }

  getStatus(): MqttBrokerStatus {
    const s = this.broker?.getStatus();
    return {
      sourceId: this.sourceId,
      sourceName: this.sourceName,
      sourceType: this.sourceType,
      connected: s?.listening ?? false,
      nodeNum: this.config.gateway.nodeNum,
      nodeId: this.config.gateway.nodeId,
      listening: s?.listening ?? false,
      clientCount: s?.clientCount ?? 0,
      packetsIn: this.packetsIn,
      packetsIngested: this.packetsIngested,
      packetsDropped: this.packetsDropped,
      lastError: s?.lastError ?? null,
    };
  }

  getLocalNodeInfo() {
    return {
      nodeNum: this.config.gateway.nodeNum,
      nodeId: this.config.gateway.nodeId,
      longName: this.config.gateway.longName,
      shortName: this.config.gateway.shortName,
    };
  }

  /**
   * Meshtastic-shaped connection status, used by /api/poll and /api/connection
   * when scoped to this source. The embedded broker is the "device" here, so
   * `connected` tracks the listener and `nodeResponsive` follows it (the
   * dashboard shouldn't fall into the "node-offline" UX while the broker is up).
   * Mirrors MqttBridgeManager.getConnectionStatus.
   */
  async getConnectionStatus(): Promise<{
    connected: boolean;
    nodeResponsive: boolean;
    configuring: boolean;
    nodeIp: string;
    userDisconnected?: boolean;
  }> {
    const connected = this.broker?.getStatus()?.listening ?? false;
    return {
      connected,
      nodeResponsive: connected,
      configuring: false,
      nodeIp: '',
      userDisconnected: false,
    };
  }

  /**
   * DB-backed node list, scoped to this broker's source. Mirrors
   * MeshtasticManager/MqttBridgeManager.getAllNodesAsync so the consolidated
   * /api/poll endpoint doesn't have to special-case the manager type.
   * (Without this, /api/poll threw `getAllNodesAsync is not a function` and
   * 500'd for broker sources, so the dashboard/map showed no nodes — #issue.)
   */
  async getAllNodesAsync(sourceId?: string): Promise<DeviceInfo[]> {
    return loadAllNodesAsDeviceInfo(sourceId);
  }

  /**
   * The embedded broker has no local LoRa device, so there is no device config
   * to query. Used by /api/device/tx-status — return null like the bridge so
   * the UI doesn't gate features on a config that will never arrive.
   */
  async getDeviceConfig(): Promise<any> {
    return null;
  }

  /**
   * No device-resident NodeDB for a broker source.
   */
  getDeviceNodeNums(): number[] {
    return [];
  }

  /**
   * Broker sources have no PKI keypair of their own.
   */
  getSecurityKeys(): { publicKey: string | null; privateKey: string | null } {
    return { publicKey: null, privateKey: null };
  }

  /**
   * Whether MQTT-native send (#4305) may publish into this embedded broker.
   * Its connected gateways downlink what they receive. Only a stopped broker
   * refuses.
   */
  getNativePublishReadiness(): MqttNativeReadiness {
    if (!this.broker) return { ok: false, code: 'NOT_CONNECTED', reason: 'This MQTT broker is not running.' };
    return { ok: true };
  }

  /**
   * No hint: `rootTopic` here is only the prefix filter (usually `msh`), not
   * the region root the gateways use, so the admin sets it (#4305).
   */
  getNativeRootTopicHint(): string | null {
    return null;
  }

  /** Publish a raw payload to a topic on this broker. */
  async publish(topic: string, payload: Buffer, retained = false): Promise<void> {
    if (!this.broker) throw new Error('Broker not started');
    await this.broker.publish(topic, payload, retained);
  }

  /**
   * Apply this broker's hop-limit policy (#5188/#5190) to one Meshtastic
   * ServiceEnvelope on its way to a radio, returning the re-encoded payload or
   * null when nothing changes.
   *
   * Public because there are two egress paths to a radio and they must agree:
   * Aedes `authorizeForward` for a radio subscribed as an MQTT client, and
   * `MeshtasticManager.handleLinkedBrokerLocalPacket()` for a TCP-connected
   * device fed through `ToRadio.mqttClientProxyMessage`. The `local-packet`
   * event that drives the second path carries the untransformed payload on
   * purpose — ingestion and the uplink bridge must see the wire bytes as they
   * arrived — so that caller applies the transform itself.
   */
  /**
   * #5708: packets (by sender + packet id) that a bridge with `skipRaise`
   * republished into this broker. Both radio egress paths call
   * {@link transformForwardedPayload}, so one lookup there covers both. An
   * entry lives {@link SKIP_RAISE_TTL_MS}: long enough for every subscriber
   * and the mqttLink path to see the packet, short enough not to leak.
   */
  private readonly skipRaiseUntil = new Map<string, number>();

  markSkipRaise(fromNum: number, packetId: number): void {
    const now = Date.now();
    if (this.skipRaiseUntil.size >= SKIP_RAISE_MAX_ENTRIES) {
      for (const [k, until] of this.skipRaiseUntil) if (until <= now) this.skipRaiseUntil.delete(k);
      // Still full of live entries: drop the oldest (Map keeps insertion order).
      while (this.skipRaiseUntil.size >= SKIP_RAISE_MAX_ENTRIES) {
        const oldest = this.skipRaiseUntil.keys().next().value;
        if (oldest === undefined) break;
        this.skipRaiseUntil.delete(oldest);
      }
    }
    this.skipRaiseUntil.set(`${fromNum >>> 0}:${packetId >>> 0}`, now + SKIP_RAISE_TTL_MS);
  }

  /**
   * #5013: packets (by sender + packet id) a bridge brought down from its
   * upstream and republished into this broker, mapped to that bridge's source
   * id. Every other bridge on this broker sees the republish as a local packet,
   * and without this it would uplink upstream A's traffic to upstream B. A
   * bridge asks {@link bridgeOriginOf} before it uplinks. Same lifetime and
   * bound as the skip-raise marks.
   */
  private readonly bridgeOrigin = new Map<string, { bridgeId: string; until: number }>();

  markBridgeOrigin(bridgeId: string, fromNum: number, packetId: number): void {
    const now = Date.now();
    if (this.bridgeOrigin.size >= SKIP_RAISE_MAX_ENTRIES) {
      for (const [k, v] of this.bridgeOrigin) if (v.until <= now) this.bridgeOrigin.delete(k);
      while (this.bridgeOrigin.size >= SKIP_RAISE_MAX_ENTRIES) {
        const oldest = this.bridgeOrigin.keys().next().value;
        if (oldest === undefined) break;
        this.bridgeOrigin.delete(oldest);
      }
    }
    this.bridgeOrigin.set(`${fromNum >>> 0}:${packetId >>> 0}`, { bridgeId, until: now + SKIP_RAISE_TTL_MS });
  }

  /** The bridge that brought this packet in within the last minute, or null. */
  bridgeOriginOf(fromNum: number | null | undefined, packetId: number | null | undefined): string | null {
    if (fromNum === null || fromNum === undefined || packetId === null || packetId === undefined) return null;
    const entry = this.bridgeOrigin.get(`${fromNum >>> 0}:${packetId >>> 0}`);
    return entry !== undefined && entry.until > Date.now() ? entry.bridgeId : null;
  }

  private shouldSkipRaise(fromNum: number | undefined, packetId: number | undefined): boolean {
    if (fromNum === undefined || packetId === undefined) return false;
    const until = this.skipRaiseUntil.get(`${fromNum >>> 0}:${packetId >>> 0}`);
    return until !== undefined && until > Date.now();
  }

  transformForwardedPayload(topic: string, payload: Buffer): Buffer | null {
    const policy = this.hopLimitPolicy;
    if (!policy) return null;
    if (!topic.startsWith(this.rootTopicPrefix)) return null;
    const decoded = meshtasticProtobufService.decodeServiceEnvelope(payload, { quiet: true });
    if (!decoded || !decoded.packet) return null;
    const packet = decoded.packet as {
      from?: number;
      id?: number;
      channel?: number;
      hopLimit?: number;
      hopStart?: number;
      decoded?: { portnum?: number };
      encrypted?: Uint8Array;
    };
    const portnum = typeof packet.decoded?.portnum === 'number'
      ? packet.decoded.portnum
      : peekEncryptedPortnum(packet);
    // proto3 omits zero on the wire, so an absent field means hop_limit 0.
    const arrived = packet.hopLimit ?? 0;
    // #5708: a packet from a skip-raise bridge is clamped but never raised.
    const effective = policy.raise && this.shouldSkipRaise(packet.from, packet.id)
      ? { ...policy, raise: undefined }
      : policy;
    const next = applyHopLimitPolicy(effective, portnum, arrived);
    if (next === arrived) return null;
    packet.hopLimit = next;
    // hop_start is deliberately left alone — see mqttHopLimitPolicy.ts.
    const reencoded = meshtasticProtobufService.encodeServiceEnvelope({
      packet: decoded.packet,
      channelId: decoded.channelId,
      gatewayId: decoded.gatewayId,
    });
    if (!reencoded) return null;
    return Buffer.from(reencoded);
  }

  private handlePublish(msg: MqttBrokerPublish): void {
    this.packetsIn++;

    // Skip MQTT control / system topics — only handle Meshtastic ServiceEnvelopes.
    if (msg.topic.startsWith('$SYS/') || !msg.topic.startsWith((this.config.rootTopic ?? 'msh') + '/')) {
      this.packetsDropped++;
      return;
    }

    const decoded = meshtasticProtobufService.decodeServiceEnvelope(msg.payload);
    if (!decoded) {
      this.packetsDropped++;
      return;
    }
    const envelope: ServiceEnvelopeShape = decoded as ServiceEnvelopeShape;

    ingestServiceEnvelope({
      sourceId: this.sourceId,
      envelope,
      filter: this.filter,
      topic: msg.topic,
      // Self-echo guard (#4114, §2(f.1)): this source's own gateway node
      // number, so a local publish is never mistaken for a relayed copy of
      // someone else's packet.
      localGatewayNodeNum: parseGatewayNodeNum(this.config.gateway.nodeId),
    })
      .then((result) => {
        if (result.ingested) this.packetsIngested++;
        else this.packetsDropped++;
      })
      .catch((err) => {
        this.packetsDropped++;
        const m = err instanceof Error ? err.message : String(err);
        logger.warn(`MQTT broker ${this.sourceId} ingest failed: ${m}`);
      });

    // Always emit, even if not ingested — bridges may want encrypted or
    // unsupported-portnum packets for uplink. They apply their own filter.
    this.emit('local-packet', {
      topic: msg.topic,
      payload: msg.payload,
      retained: msg.retained,
      envelope,
      clientId: msg.clientId,
    });
  }
}
