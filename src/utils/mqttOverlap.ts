/**
 * MQTT overlap and loop warnings (#5794 Phase 3).
 *
 * Advisory only: nothing here blocks a save. The server runs the detection
 * (GET /api/mqtt/overlaps) because two inputs live only there: each source's
 * full config, and each node's MQTT module config and channel flags as the
 * device last reported them. The browser only renders the result.
 *
 * Five rules:
 *
 *   shared_broker       two bridges or MeshCore MQTT sources reach the same
 *                       broker (host and port) with topic filters that overlap.
 *   node_direct         a node's own MQTT module connects straight to a broker
 *                       a bridge also uses, on overlapping topics, with uplink
 *                       or downlink on for at least one channel.
 *   multiple_downlinks  one embedded broker gets downlink from two bridges to
 *                       different servers on overlapping topics, or two linked
 *                       nodes with Downlink Enabled share one broker or bridge.
 *   bridge_loop         traffic a bridge sends can come back to where it
 *                       started, through other bridges and embedded brokers.
 *   node_unverified     a node's MQTT settings are not loaded, or the viewer
 *                       may not read them, so the node checks could not run.
 *                       Never read this as "no conflict".
 *
 * Visibility: the caller passes `canReadSource`. Every other source is dropped
 * before any rule runs, so a warning can only name sources the viewer may
 * read. A loop or overlap that runs through a hidden source is not reported.
 * A warning carries source ids, names and at most one topic filter. It never
 * carries a host, a URL, a username or a password.
 */
import {
  MESHTASTIC_DEFAULT_SERVER,
  defaultMqttPort,
  normalizeBrokerUrl,
  splitDeviceAddress,
} from './mqttBrokerEndpoint.js';

export type MqttOverlapKind =
  | 'shared_broker'
  | 'node_direct'
  | 'multiple_downlinks'
  | 'bridge_loop'
  | 'node_unverified';

export type NodeMqttUnavailable = 'not_loaded' | 'no_permission';

export interface MqttOverlapWarning {
  kind: MqttOverlapKind;
  /** `info` only for `node_unverified` and linked-node downlink counts. */
  severity: 'warning' | 'info';
  /** The sources the warning is about, in a stable order. */
  sources: Array<{ id: string; name: string }>;
  /** One overlapping topic filter, when the rule is about topics. */
  topic?: string;
  /** `node_unverified` only: why the node could not be checked. */
  reason?: NodeMqttUnavailable;
  /** Set by GET /api/mqtt/overlaps when someone dismissed this warning (#6753). */
  dismissed?: boolean;
}

/**
 * Identity of a warning for dismissal (#6753): kind, the source ids and the
 * topic. A config change that makes a new overlap makes a new key, so the
 * warning comes back.
 */
export function overlapWarningKey(w: MqttOverlapWarning): string {
  return [w.kind, w.sources.map((s) => s.id).join(','), w.topic ?? ''].join('|');
}

/**
 * "Could not check" clears itself once the node's config loads, and hiding it
 * would read as a clean result, so it cannot be dismissed.
 */
export function isDismissableOverlapWarning(w: MqttOverlapWarning): boolean {
  return w.kind !== 'node_unverified';
}

/** The slice of a source row the rules read. */
export interface OverlapSource {
  id: string;
  name: string;
  type: string;
  /** Only an explicit `false` means off. */
  enabled?: boolean | null;
  config?: unknown;
}

/** A node's MQTT module config and channel flags, as the device reported them. */
export interface NodeMqttState {
  enabled: boolean;
  proxyToClient: boolean;
  address: string;
  tlsEnabled: boolean;
  root: string;
  /** Active channels with Uplink Enabled. */
  uplinkChannels: number;
  /** Active channels with Downlink Enabled. */
  downlinkChannels: number;
}

export interface OverlapInput {
  sources: readonly OverlapSource[];
  /** May the viewer read this source? Everything else is dropped first. */
  canReadSource: (sourceId: string) => boolean;
  /** A node source's MQTT state, or why it is unavailable. */
  nodeMqtt: (sourceId: string) => NodeMqttState | NodeMqttUnavailable;
  /**
   * Host names that reach this MeshMonitor instance, besides loopback. A
   * bridge whose upstream is one of these, on an embedded broker's port,
   * points back into that broker.
   */
  localHosts?: readonly string[];
}

// ---------------------------------------------------------------------------
// Topic filters
// ---------------------------------------------------------------------------

/**
 * Could one topic match both MQTT filters? `#` matches any number of levels
 * (including none, so `a/#` matches `a`), `+` exactly one. A wildcard in the
 * first level never matches a topic starting with `$` (MQTT 3.1.1 §4.7.2).
 */
export function topicFiltersOverlap(a: string, b: string): boolean {
  const left = a.trim().split('/');
  const right = b.trim().split('/');
  for (let i = 0; ; i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined && y === undefined) return true;
    if (x === '#' || y === '#' || x === '+' || y === '+') {
      const other = x === '#' || x === '+' ? y : x;
      if (i === 0 && other !== undefined && other.startsWith('$')) return false;
      if (x === '#' || y === '#') return true;
      // `+` needs a level on the other side.
      if (x === undefined || y === undefined) return false;
      continue;
    }
    if (x === undefined || y === undefined) return false;
    if (x !== y) return false;
  }
}

/** The first pair of filters that overlap, or null. */
function firstOverlap(a: readonly string[], b: readonly string[]): string | null {
  for (const x of a) {
    for (const y of b) {
      if (topicFiltersOverlap(x, y)) return x.length >= y.length ? x : y;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Broker endpoints
// ---------------------------------------------------------------------------

const SCHEME_PORTS: Record<string, number> = {
  mqtt: 1883,
  tcp: 1883,
  mqtts: 8883,
  tls: 8883,
  ssl: 8883,
  ws: 80,
  wss: 443,
};

const URL_RE = /^([a-z]+):\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d+))?/i;

function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  h = h.replace(/\.$/, '');
  if (h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h)) return 'localhost';
  return h;
}

function isWildcardHost(host: string): boolean {
  return host === '' || host === '0.0.0.0' || host === '::';
}

/**
 * `host:port` for a broker URL, as the MQTT client reads it: case and a
 * trailing dot do not matter, loopback names are one host, and a missing
 * port is the scheme's default (1883, 8883 for TLS, 80/443 for WebSockets).
 * Credentials, path and query are ignored. Null when it is not a URL.
 */
export function brokerKey(url: unknown): string | null {
  if (typeof url !== 'string' || url.trim() === '') return null;
  const trimmed = url.trim();
  const m = URL_RE.exec(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : normalizeBrokerUrl(trimmed));
  if (!m) return null;
  const port = m[3] ? Number(m[3]) : SCHEME_PORTS[m[1].toLowerCase()];
  const host = normalizeHost(m[2]);
  if (!port || host === '') return null;
  return `${host}:${port}`;
}

/**
 * `host:port` for a node's MQTT module, as firmware reads it: an empty address
 * is the public Meshtastic server, and no port is the mode's default.
 */
export function deviceBrokerKey(address: string, tlsEnabled: boolean): string | null {
  const { host, port } = splitDeviceAddress(address);
  if (Number.isNaN(port)) return null;
  return `${normalizeHost(host === '' ? MESHTASTIC_DEFAULT_SERVER : host)}:${port ?? defaultMqttPort(tlsEnabled)}`;
}

// ---------------------------------------------------------------------------
// Source config readers
// ---------------------------------------------------------------------------

function field(obj: unknown, key: string): unknown {
  return obj && typeof obj === 'object' ? (obj as Record<string, unknown>)[key] : undefined;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

type BridgeMode = 'bidirectional' | 'publish_only' | 'subscribe_only';

function bridgeMode(bridge: OverlapSource): BridgeMode {
  const mode = field(bridge.config, 'mode');
  return mode === 'publish_only' || mode === 'subscribe_only' ? mode : 'bidirectional';
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

function brokerRoot(broker: OverlapSource | undefined): string {
  return nonEmptyString(field(broker?.config, 'rootTopic')) ?? 'msh';
}

/** The `mqttLink` target of a node source, or null when the link is off. */
function linkTarget(node: OverlapSource): string | null {
  const link = field(node.config, 'mqttLink');
  return field(link, 'enabled') === true ? nonEmptyString(field(link, 'mqttBrokerSourceId')) : null;
}

/** A source that reaches an outside broker, with the topics it uses there. */
interface BrokerClient {
  source: OverlapSource;
  key: string;
  topics: string[];
}

/**
 * A bridge's topics on its upstream server: what it subscribes to, plus what
 * it publishes (its parent broker's root) unless it is subscribe-only.
 */
function bridgeTopics(bridge: OverlapSource, parent: OverlapSource | undefined): string[] {
  const topics = strings(field(bridge.config, 'subscriptions'));
  if (parent && bridgeMode(bridge) !== 'subscribe_only') topics.push(`${brokerRoot(parent)}/#`);
  return topics;
}

/** The MeshCore observer topics, as `meshcoreMqttIngestPacket.ts` builds them. */
function meshcoreTopics(source: OverlapSource): string[] {
  const region = typeof field(source.config, 'region') === 'string'
    ? (field(source.config, 'region') as string).trim().toUpperCase()
    : '';
  return [`meshcore/${region}/+/packets`, `meshcore/${region}/+/status`];
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

function ref(s: OverlapSource): { id: string; name: string } {
  return { id: s.id, name: s.name };
}

function byName(a: OverlapSource, b: OverlapSource): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

interface Edge {
  bridge: OverlapSource;
  kind: 'up' | 'down';
  from: string;
  to: string;
}

/**
 * Loops through bridges and embedded brokers.
 *
 * Graph nodes are brokers: `mm:<id>` for an embedded broker, `ext:<host:port>`
 * for anything else. A bridge with a parent broker adds an `up` edge (parent
 * to upstream) unless subscribe-only, and a `down` edge (upstream to parent)
 * unless publish-only. A bridge whose upstream is an embedded broker's own
 * listener connects that broker as an ordinary client.
 *
 * One edge may follow another when it starts where the first ends, belongs to
 * a different bridge (a bridge never re-sends its own traffic), and, after a
 * `down` edge, is not an `up` edge of a bridge with "Relay traffic from other
 * bridges" off: bridges do not relay each other by default. A cycle in that
 * edge graph is a loop.
 */
function detectLoops(
  bridges: readonly OverlapSource[],
  brokers: ReadonlyMap<string, OverlapSource>,
  localHosts: ReadonlySet<string>,
): MqttOverlapWarning[] {
  const out: MqttOverlapWarning[] = [];

  const embeddedFor = (key: string): OverlapSource | undefined => {
    const [host, portText] = [key.slice(0, key.lastIndexOf(':')), key.slice(key.lastIndexOf(':') + 1)];
    const port = Number(portText);
    for (const broker of brokers.values()) {
      const listener = field(broker.config, 'listener');
      if (Number(field(listener, 'port')) !== port) continue;
      const listenHost = typeof field(listener, 'host') === 'string'
        ? normalizeHost(field(listener, 'host') as string)
        : '';
      if (localHosts.has(host) || (!isWildcardHost(listenHost) && listenHost === host)) return broker;
    }
    return undefined;
  };

  const edges: Edge[] = [];
  for (const bridge of bridges) {
    const parent = brokers.get(nonEmptyString(field(bridge.config, 'brokerSourceId')) ?? '');
    const key = brokerKey(field(field(bridge.config, 'upstream'), 'url'));
    if (!parent || !key) continue;
    const target = embeddedFor(key);
    if (target?.id === parent.id) {
      // Its upstream is its own parent: everything it publishes comes back.
      out.push({ kind: 'bridge_loop', severity: 'warning', sources: [ref(bridge), ref(parent)] });
      continue;
    }
    const upstreamNode = target ? `mm:${target.id}` : `ext:${key}`;
    const parentNode = `mm:${parent.id}`;
    const mode = bridgeMode(bridge);
    if (mode !== 'subscribe_only') edges.push({ bridge, kind: 'up', from: parentNode, to: upstreamNode });
    if (mode !== 'publish_only') edges.push({ bridge, kind: 'down', from: upstreamNode, to: parentNode });
  }

  const next = (e: Edge): number[] =>
    edges.flatMap((f, j) => {
      if (f.from !== e.to || f.bridge.id === e.bridge.id) return [];
      if (e.kind === 'down' && f.kind === 'up' && field(f.bridge.config, 'relayOtherBridges') !== true) return [];
      return [j];
    });

  // Tarjan's strongly connected components over the edge graph. Any
  // component with two or more edges holds a cycle.
  const index = new Array<number>(edges.length).fill(-1);
  const low = new Array<number>(edges.length).fill(0);
  const onStack = new Array<boolean>(edges.length).fill(false);
  const stack: number[] = [];
  let counter = 0;
  const seen = new Set<string>();
  const strongConnect = (v: number): void => {
    index[v] = low[v] = counter++;
    stack.push(v);
    onStack[v] = true;
    for (const w of next(edges[v])) {
      if (index[w] === -1) {
        strongConnect(w);
        low[v] = Math.min(low[v], low[w]);
      } else if (onStack[w]) {
        low[v] = Math.min(low[v], index[w]);
      }
    }
    if (low[v] !== index[v]) return;
    const component: number[] = [];
    let w: number;
    do {
      w = stack.pop()!;
      onStack[w] = false;
      component.push(w);
    } while (w !== v);
    if (component.length < 2) return;
    const members = new Map<string, OverlapSource>();
    for (const i of component) members.set(edges[i].bridge.id, edges[i].bridge);
    const sorted = [...members.values()].sort(byName);
    const id = sorted.map((s) => s.id).join('\u0000');
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ kind: 'bridge_loop', severity: 'warning', sources: sorted.map(ref) });
  };
  for (let v = 0; v < edges.length; v++) if (index[v] === -1) strongConnect(v);

  return out;
}

/** Run every rule over the sources the viewer may read. */
export function detectMqttOverlaps(input: OverlapInput): MqttOverlapWarning[] {
  const visible = input.sources.filter((s) => s.enabled !== false && input.canReadSource(s.id));
  const brokers = new Map(visible.filter((s) => s.type === 'mqtt_broker').map((s) => [s.id, s] as const));
  const bridges = visible.filter((s) => s.type === 'mqtt_bridge').sort(byName);
  const nodes = visible.filter((s) => s.type === 'meshtastic_tcp').sort(byName);
  const localHosts = new Set(['localhost', ...(input.localHosts ?? []).map(normalizeHost)]);
  const parentOf = (bridge: OverlapSource) =>
    brokers.get(nonEmptyString(field(bridge.config, 'brokerSourceId')) ?? '');

  const warnings: MqttOverlapWarning[] = [];

  // shared_broker
  const clients: BrokerClient[] = [];
  for (const bridge of bridges) {
    const key = brokerKey(field(field(bridge.config, 'upstream'), 'url'));
    if (key) clients.push({ source: bridge, key, topics: bridgeTopics(bridge, parentOf(bridge)) });
  }
  for (const s of visible.filter((x) => x.type === 'meshcore_mqtt').sort(byName)) {
    const key = brokerKey(field(s.config, 'brokerUrl'));
    if (key) clients.push({ source: s, key, topics: meshcoreTopics(s) });
  }
  for (let i = 0; i < clients.length; i++) {
    for (let j = i + 1; j < clients.length; j++) {
      const a = clients[i];
      const b = clients[j];
      if (a.key !== b.key) continue;
      const topic = firstOverlap(a.topics, b.topics);
      if (topic) {
        warnings.push({ kind: 'shared_broker', severity: 'warning', sources: [ref(a.source), ref(b.source)], topic });
      }
    }
  }

  // node_direct and node_unverified
  const nodeStates = new Map<string, NodeMqttState>();
  const hasMqttSide = bridges.length > 0 || brokers.size > 0;
  for (const node of nodes) {
    const state = input.nodeMqtt(node.id);
    if (typeof state === 'string') {
      if (hasMqttSide) {
        warnings.push({ kind: 'node_unverified', severity: 'info', sources: [ref(node)], reason: state });
      }
      continue;
    }
    nodeStates.set(node.id, state);
    if (!state.enabled || state.proxyToClient) continue;
    if (state.uplinkChannels + state.downlinkChannels === 0) continue;
    const key = deviceBrokerKey(state.address, state.tlsEnabled);
    const nodeTopics = [`${state.root.trim() || 'msh'}/#`];
    for (const c of clients) {
      if (c.source.type !== 'mqtt_bridge' || c.key !== key) continue;
      const topic = firstOverlap(nodeTopics, c.topics);
      if (topic) {
        warnings.push({ kind: 'node_direct', severity: 'warning', sources: [ref(node), ref(c.source)], topic });
      }
    }
  }

  // multiple_downlinks: one broker fed by bridges to different servers.
  for (const broker of [...brokers.values()].sort(byName)) {
    const feeding = clients.filter(
      (c) => c.source.type === 'mqtt_bridge' && parentOf(c.source)?.id === broker.id && bridgeMode(c.source) !== 'publish_only',
    );
    for (let i = 0; i < feeding.length; i++) {
      for (let j = i + 1; j < feeding.length; j++) {
        const a = feeding[i];
        const b = feeding[j];
        // Same server: shared_broker already covers it.
        if (a.key === b.key) continue;
        const topic = firstOverlap(
          strings(field(a.source.config, 'subscriptions')),
          strings(field(b.source.config, 'subscriptions')),
        );
        if (topic) {
          warnings.push({
            kind: 'multiple_downlinks',
            severity: 'warning',
            sources: [ref(a.source), ref(b.source), ref(broker)],
            topic,
          });
        }
      }
    }
  }

  // multiple_downlinks: two linked nodes with Downlink Enabled on one target.
  // MeshMonitor cannot see RF range, so this is a note, not a warning.
  const byTarget = new Map<string, OverlapSource[]>();
  for (const node of nodes) {
    const target = linkTarget(node);
    const state = nodeStates.get(node.id);
    if (!target || !state || !state.enabled || !state.proxyToClient || state.downlinkChannels === 0) continue;
    const targetSource = visible.find((s) => s.id === target);
    if (!targetSource || (targetSource.type !== 'mqtt_broker' && targetSource.type !== 'mqtt_bridge')) continue;
    byTarget.set(target, [...(byTarget.get(target) ?? []), node]);
  }
  for (const [target, linked] of byTarget) {
    if (linked.length < 2) continue;
    const targetSource = visible.find((s) => s.id === target)!;
    warnings.push({
      kind: 'multiple_downlinks',
      severity: 'info',
      sources: [...linked.map(ref), ref(targetSource)],
    });
  }

  warnings.push(...detectLoops(bridges, brokers, localHosts));
  return warnings;
}

/** The warnings that name one source. */
export function warningsForSource(
  warnings: readonly MqttOverlapWarning[],
  sourceId: string,
): MqttOverlapWarning[] {
  return warnings.filter((w) => w.sources.some((s) => s.id === sourceId));
}
