import { describe, it, expect } from 'vitest';
import {
  brokerKey,
  detectMqttOverlaps,
  deviceBrokerKey,
  topicFiltersOverlap,
  warningsForSource,
  type NodeMqttState,
  type NodeMqttUnavailable,
  type OverlapInput,
  type OverlapSource,
} from './mqttOverlap';

describe('topicFiltersOverlap', () => {
  const cases: Array<[string, string, boolean]> = [
    ['msh/US/FL/#', 'msh/US/FL/#', true],
    ['msh/US/#', 'msh/US/FL/#', true],
    ['msh/US/FL/#', 'msh/US/GA/#', false],
    ['msh/#', 'msh', true], // `#` also matches the parent level
    ['msh/+', 'msh', false], // `+` needs a level
    ['msh/+/FL/#', 'msh/US/FL/2/e/LongFast', true],
    ['msh/+/FL/#', 'msh/US/GA/#', false],
    ['msh/+/+', 'msh/US', false],
    ['msh/+/+', 'msh/US/FL', true],
    ['+/US/#', 'msh/+/FL', true],
    ['#', 'anything/at/all', true],
    ['#', '$SYS/broker', false], // first-level wildcard never matches $ topics
    ['+/broker', '$SYS/broker', false],
    ['$SYS/#', '$SYS/broker/load', true],
    ['msh/US', 'msh/US', true],
    ['msh/US', 'msh/us', false], // topics are case-sensitive
    ['msh/US/FL', 'msh/US', false],
    ['meshcore/SEA/+/packets', 'meshcore/SEA/+/status', false],
    ['meshcore/#', 'meshcore/SEA/+/packets', true],
    [' msh/US/# ', 'msh/US/FL', true],
  ];
  it.each(cases)('%s vs %s -> %s', (a, b, expected) => {
    expect(topicFiltersOverlap(a, b)).toBe(expected);
    expect(topicFiltersOverlap(b, a)).toBe(expected);
  });
});

describe('brokerKey', () => {
  it('lowercases the host and fills the default port per scheme', () => {
    expect(brokerKey('mqtt://MQTT.Meshtastic.org')).toBe('mqtt.meshtastic.org:1883');
    expect(brokerKey('mqtts://mqtt.meshtastic.org')).toBe('mqtt.meshtastic.org:8883');
    expect(brokerKey('ws://h')).toBe('h:80');
    expect(brokerKey('wss://h/mqtt')).toBe('h:443');
    expect(brokerKey('tcp://h')).toBe('h:1883');
  });

  it('treats an explicit default port and a missing one as the same broker', () => {
    expect(brokerKey('mqtt://h:1883')).toBe(brokerKey('mqtt://h'));
    expect(brokerKey('mqtt://h:1884')).not.toBe(brokerKey('mqtt://h'));
  });

  it('reads a bare host the way the bridge does', () => {
    expect(brokerKey('h')).toBe('h:1883');
    expect(brokerKey('h:8883')).toBe('h:8883');
    expect(brokerKey('H:1883')).toBe('h:1883');
  });

  it('ignores credentials, path, query and a trailing dot', () => {
    expect(brokerKey('mqtt://user:secret@h.example.:1883/x?token=1')).toBe('h.example:1883');
  });

  it('merges loopback names and handles IPv6 brackets', () => {
    expect(brokerKey('mqtt://127.0.0.1:1883')).toBe('localhost:1883');
    expect(brokerKey('mqtt://[::1]:1883')).toBe('localhost:1883');
    expect(brokerKey('mqtt://LOCALHOST')).toBe('localhost:1883');
    expect(brokerKey('mqtt://[fe80::1]:1883')).toBe('fe80::1:1883');
  });

  it('returns null for anything that is not a broker URL', () => {
    expect(brokerKey('')).toBeNull();
    expect(brokerKey(undefined)).toBeNull();
    expect(brokerKey(42)).toBeNull();
    expect(brokerKey('http://h')).toBeNull();
  });
});

describe('deviceBrokerKey', () => {
  it('reads an empty address as the public server', () => {
    expect(deviceBrokerKey('', false)).toBe('mqtt.meshtastic.org:1883');
    expect(deviceBrokerKey('', true)).toBe('mqtt.meshtastic.org:8883');
  });
  it('splits host and port and lowercases', () => {
    expect(deviceBrokerKey('Broker.Lan:1884', false)).toBe('broker.lan:1884');
    expect(deviceBrokerKey('broker.lan', true)).toBe('broker.lan:8883');
  });
  it('returns null for a non-numeric port', () => {
    expect(deviceBrokerKey('broker.lan:abc', false)).toBeNull();
  });
});

// ---------------------------------------------------------------------------

function broker(id: string, config: Record<string, unknown> = {}): OverlapSource {
  return { id, name: `Broker ${id}`, type: 'mqtt_broker', config: { listener: { port: 1883 }, ...config } };
}
function bridge(id: string, config: Record<string, unknown>): OverlapSource {
  return { id, name: `Bridge ${id}`, type: 'mqtt_bridge', config };
}
function node(id: string, config: Record<string, unknown> = {}): OverlapSource {
  return { id, name: `Node ${id}`, type: 'meshtastic_tcp', config };
}
function nodeState(over: Partial<NodeMqttState> = {}): NodeMqttState {
  return {
    enabled: true,
    proxyToClient: false,
    address: '',
    tlsEnabled: false,
    root: 'msh',
    uplinkChannels: 1,
    downlinkChannels: 0,
    ...over,
  };
}

function run(
  sources: OverlapSource[],
  opts: {
    canRead?: (id: string) => boolean;
    nodes?: Record<string, NodeMqttState | NodeMqttUnavailable>;
    localHosts?: string[];
  } = {},
) {
  const input: OverlapInput = {
    sources,
    canReadSource: opts.canRead ?? (() => true),
    nodeMqtt: (id) => opts.nodes?.[id] ?? 'not_loaded',
    localHosts: opts.localHosts,
  };
  return detectMqttOverlaps(input);
}

const kinds = (ws: ReturnType<typeof run>) => ws.map((w) => w.kind);
const ids = (w: { sources: Array<{ id: string }> }) => w.sources.map((s) => s.id);

describe('detectMqttOverlaps: shared_broker', () => {
  it('flags two bridges on one server with overlapping subscriptions', () => {
    const ws = run([
      bridge('a', { upstream: { url: 'mqtt://mqtt.meshtastic.org' }, subscriptions: ['msh/US/#'] }),
      bridge('b', { upstream: { url: 'mqtt://MQTT.meshtastic.org:1883' }, subscriptions: ['msh/US/FL/#'] }),
    ]);
    expect(ws).toEqual([
      {
        kind: 'shared_broker',
        severity: 'warning',
        sources: [{ id: 'a', name: 'Bridge a' }, { id: 'b', name: 'Bridge b' }],
        topic: 'msh/US/FL/#',
      },
    ]);
  });

  it('stays quiet for disjoint topics on one server, or one topic on two servers', () => {
    expect(run([
      bridge('a', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/US/FL/#'] }),
      bridge('b', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/US/GA/#'] }),
    ])).toEqual([]);
    expect(run([
      bridge('a', { upstream: { url: 'mqtt://h1' }, subscriptions: ['msh/#'] }),
      bridge('b', { upstream: { url: 'mqtt://h2' }, subscriptions: ['msh/#'] }),
    ])).toEqual([]);
    // Same host, different port: different broker.
    expect(run([
      bridge('a', { upstream: { url: 'mqtt://h:1883' }, subscriptions: ['msh/#'] }),
      bridge('b', { upstream: { url: 'mqtt://h:1884' }, subscriptions: ['msh/#'] }),
    ])).toEqual([]);
  });

  it("counts what a bridge publishes: its parent broker's root", () => {
    const ws = run([
      broker('p', { rootTopic: 'msh' }),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://h' }, subscriptions: ['msh/US/FL/#'] }),
      bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://h' }, subscriptions: ['msh/US/GA/#'] }),
    ]);
    // Subscriptions alone are disjoint; the shared publish root overlaps.
    expect(kinds(ws)).toContain('shared_broker');
  });

  it('ignores a subscribe-only bridge for the publish side', () => {
    const ws = run([
      broker('p'),
      bridge('a', { brokerSourceId: 'p', mode: 'subscribe_only', upstream: { url: 'mqtt://h' }, subscriptions: ['msh/US/FL/#'] }),
      bridge('b', { brokerSourceId: 'p', mode: 'subscribe_only', upstream: { url: 'mqtt://h' }, subscriptions: ['msh/US/GA/#'] }),
    ]);
    expect(kinds(ws)).not.toContain('shared_broker');
  });

  it('flags MeshCore MQTT sources on one broker and region', () => {
    const ws = run([
      { id: 'm1', name: 'MC 1', type: 'meshcore_mqtt', config: { brokerUrl: 'wss://mc.example/mqtt', region: 'sea' } },
      { id: 'm2', name: 'MC 2', type: 'meshcore_mqtt', config: { brokerUrl: 'wss://MC.example:443', region: 'SEA' } },
      { id: 'm3', name: 'MC 3', type: 'meshcore_mqtt', config: { brokerUrl: 'wss://mc.example', region: 'PDX' } },
    ]);
    expect(ws).toHaveLength(1);
    expect(ids(ws[0])).toEqual(['m1', 'm2']);
    expect(ws[0].topic).toBe('meshcore/SEA/+/packets');
  });

  it('skips disabled sources', () => {
    const ws = run([
      bridge('a', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/#'] }),
      { ...bridge('b', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/#'] }), enabled: false },
    ]);
    expect(ws).toEqual([]);
  });
});

describe('detectMqttOverlaps: node_direct and node_unverified', () => {
  const upstreamBridge = bridge('b', { upstream: { url: 'mqtt://mqtt.meshtastic.org' }, subscriptions: ['msh/US/#'] });

  it('flags a node whose module goes straight to a bridged server', () => {
    const ws = run([node('n'), upstreamBridge], { nodes: { n: nodeState({ address: '', root: 'msh/US' }) } });
    expect(ws).toEqual([
      { kind: 'node_direct', severity: 'warning', sources: [{ id: 'n', name: 'Node n' }, { id: 'b', name: 'Bridge b' }], topic: 'msh/US/#' },
    ]);
  });

  it('does not flag a node in client-proxy mode, with MQTT off, or with no uplink/downlink channel', () => {
    expect(run([node('n'), upstreamBridge], { nodes: { n: nodeState({ proxyToClient: true }) } })).toEqual([]);
    expect(run([node('n'), upstreamBridge], { nodes: { n: nodeState({ enabled: false }) } })).toEqual([]);
    expect(run([node('n'), upstreamBridge], {
      nodes: { n: nodeState({ uplinkChannels: 0, downlinkChannels: 0 }) },
    })).toEqual([]);
  });

  it('does not flag a node on another server or another root', () => {
    expect(run([node('n'), upstreamBridge], { nodes: { n: nodeState({ address: 'other.example' }) } })).toEqual([]);
    expect(run([node('n'), upstreamBridge], { nodes: { n: nodeState({ root: 'msh/EU_868' }) } })).toEqual([]);
  });

  it('flags on downlink alone', () => {
    const ws = run([node('n'), upstreamBridge], {
      nodes: { n: nodeState({ uplinkChannels: 0, downlinkChannels: 2 }) },
    });
    expect(kinds(ws)).toEqual(['node_direct']);
  });

  it('reports "verification unavailable", never silence, when the node config is missing', () => {
    expect(run([node('n'), upstreamBridge])).toEqual([
      { kind: 'node_unverified', severity: 'info', sources: [{ id: 'n', name: 'Node n' }], reason: 'not_loaded' },
    ]);
    expect(run([node('n'), upstreamBridge], { nodes: { n: 'no_permission' } })[0]).toMatchObject({
      kind: 'node_unverified',
      reason: 'no_permission',
    });
  });

  it('says nothing about unverified nodes when there is no MQTT source to conflict with', () => {
    expect(run([node('n')])).toEqual([]);
  });
});

describe('detectMqttOverlaps: multiple_downlinks', () => {
  it('flags one broker fed by two servers on overlapping topics', () => {
    const ws = run([
      broker('p'),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://regional' }, subscriptions: ['msh/US/FL/#'] }),
      bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://mqtt.meshtastic.org' }, subscriptions: ['msh/US/#'] }),
    ]);
    expect(ws).toEqual([
      expect.objectContaining({ kind: 'multiple_downlinks', severity: 'warning', topic: 'msh/US/FL/#' }),
    ]);
    expect(ids(ws[0])).toEqual(['a', 'b', 'p']);
  });

  it('ignores publish-only bridges and disjoint subscriptions', () => {
    expect(run([
      broker('p'),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://r' }, subscriptions: ['msh/US/#'] }),
      bridge('b', { brokerSourceId: 'p', mode: 'publish_only', upstream: { url: 'mqtt://m' }, subscriptions: ['msh/US/#'] }),
    ])).toEqual([]);
    expect(run([
      broker('p'),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://r' }, subscriptions: ['msh/US/FL/#'] }),
      bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://m' }, subscriptions: ['msh/US/GA/#'] }),
    ])).toEqual([]);
  });

  it('notes two linked nodes with Downlink Enabled on one broker', () => {
    const link = { mqttLink: { enabled: true, mqttBrokerSourceId: 'p' } };
    const ws = run([broker('p'), node('n1', link), node('n2', link)], {
      nodes: {
        n1: nodeState({ proxyToClient: true, downlinkChannels: 1 }),
        n2: nodeState({ proxyToClient: true, downlinkChannels: 1 }),
      },
    });
    expect(ws).toEqual([
      expect.objectContaining({ kind: 'multiple_downlinks', severity: 'info' }),
    ]);
    expect(ids(ws[0])).toEqual(['n1', 'n2', 'p']);
  });

  it('does not count a linked node without Downlink Enabled', () => {
    const link = { mqttLink: { enabled: true, mqttBrokerSourceId: 'p' } };
    const ws = run([broker('p'), node('n1', link), node('n2', link)], {
      nodes: {
        n1: nodeState({ proxyToClient: true, downlinkChannels: 1 }),
        n2: nodeState({ proxyToClient: true, downlinkChannels: 0 }),
      },
    });
    expect(ws).toEqual([]);
  });
});

describe('detectMqttOverlaps: bridge_loop', () => {
  it("flags a bridge whose upstream is its own parent's listener", () => {
    const ws = run([
      broker('p', { listener: { port: 1883 } }),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://127.0.0.1:1883' }, subscriptions: ['msh/#'] }),
    ]);
    expect(ws).toEqual([
      { kind: 'bridge_loop', severity: 'warning', sources: [{ id: 'a', name: 'Bridge a' }, { id: 'p', name: 'Broker p' }] },
    ]);
  });

  it("flags two bridges that each point at the other's parent broker", () => {
    const ws = run([
      broker('p1', { listener: { port: 1883 } }),
      broker('p2', { listener: { port: 1884 } }),
      bridge('a', { brokerSourceId: 'p1', upstream: { url: 'mqtt://localhost:1884' }, subscriptions: ['x/#'] }),
      bridge('b', { brokerSourceId: 'p2', upstream: { url: 'mqtt://localhost:1883' }, subscriptions: ['y/#'] }),
    ]);
    expect(ws).toEqual([{ kind: 'bridge_loop', severity: 'warning', sources: [{ id: 'a', name: 'Bridge a' }, { id: 'b', name: 'Bridge b' }] }]);
  });

  it('matches a listener by its own host or a configured local host name', () => {
    const sources = [
      broker('p1', { listener: { port: 1883, host: '10.0.0.5' } }),
      broker('p2', { listener: { port: 1884 } }),
      bridge('a', { brokerSourceId: 'p1', upstream: { url: 'mqtt://meshmonitor.lan:1884' } }),
      bridge('b', { brokerSourceId: 'p2', upstream: { url: 'mqtt://10.0.0.5:1883' } }),
    ];
    // Without the local host name, a's upstream is just some outside broker.
    expect(kinds(run(sources))).toEqual([]);
    expect(kinds(run(sources, { localHosts: ['MeshMonitor.lan'] }))).toEqual(['bridge_loop']);
  });

  it('does not flag a chain that never comes back', () => {
    const ws = run([
      broker('p1', { listener: { port: 1883 } }),
      broker('p2', { listener: { port: 1884 } }),
      bridge('a', { brokerSourceId: 'p1', upstream: { url: 'mqtt://localhost:1884' } }),
      bridge('b', { brokerSourceId: 'p2', upstream: { url: 'mqtt://mqtt.meshtastic.org' } }),
    ]);
    expect(kinds(ws)).not.toContain('bridge_loop');
  });

  it('does not flag one broker with bridges to two servers (they do not relay each other)', () => {
    const ws = run([
      broker('p'),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://r' }, subscriptions: ['a/#'] }),
      bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://m' }, subscriptions: ['b/#'] }),
    ]);
    expect(kinds(ws)).not.toContain('bridge_loop');
  });

  it('flags two relaying bridges on one server', () => {
    const relay = { relayOtherBridges: true };
    const sources = [
      broker('p'),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://h' }, subscriptions: ['a/#'], ...relay }),
      bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://h' }, subscriptions: ['b/#'], ...relay }),
    ];
    expect(kinds(run(sources))).toContain('bridge_loop');
    // One relaying bridge is enough: b pulls the server in, a relays it back up.
    sources[2] = bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://h' }, subscriptions: ['b/#'] });
    expect(kinds(run(sources))).toContain('bridge_loop');
    // With relay off on both the loop cannot close.
    sources[1] = bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://h' }, subscriptions: ['a/#'] });
    sources[2] = bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://h' }, subscriptions: ['b/#'] });
    expect(kinds(run(sources))).not.toContain('bridge_loop');
  });

  it('flags two subscribe-only bridges pulling from each other (republishes reach client subscribers)', () => {
    const ws = run([
      broker('p1', { listener: { port: 1883 } }),
      broker('p2', { listener: { port: 1884 } }),
      bridge('a', { brokerSourceId: 'p1', mode: 'subscribe_only', upstream: { url: 'mqtt://localhost:1884' } }),
      bridge('b', { brokerSourceId: 'p2', mode: 'subscribe_only', upstream: { url: 'mqtt://localhost:1883' } }),
    ]);
    expect(kinds(ws)).toContain('bridge_loop');
  });

  it('does not flag two bridges that both carry traffic the same way', () => {
    // a publishes p1 into p2; b pulls p1 into p2. Nothing flows back to p1.
    const ws = run([
      broker('p1', { listener: { port: 1883 } }),
      broker('p2', { listener: { port: 1884 } }),
      bridge('a', { brokerSourceId: 'p1', mode: 'publish_only', upstream: { url: 'mqtt://localhost:1884' } }),
      bridge('b', { brokerSourceId: 'p2', mode: 'subscribe_only', upstream: { url: 'mqtt://localhost:1883' } }),
    ]);
    expect(kinds(ws)).not.toContain('bridge_loop');
  });
});

describe('detectMqttOverlaps: permission filtering', () => {
  it('never names, or reasons through, a source the viewer cannot read', () => {
    const sources = [
      bridge('a', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/#'] }),
      bridge('hidden', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/#'] }),
    ];
    expect(run(sources, { canRead: (id) => id !== 'hidden' })).toEqual([]);
    expect(run(sources)).toHaveLength(1);
  });

  it('does not close a loop through a hidden bridge', () => {
    const sources = [
      broker('p1', { listener: { port: 1883 } }),
      broker('p2', { listener: { port: 1884 } }),
      bridge('a', { brokerSourceId: 'p1', upstream: { url: 'mqtt://localhost:1884' } }),
      bridge('hidden', { brokerSourceId: 'p2', upstream: { url: 'mqtt://localhost:1883' } }),
    ];
    const ws = run(sources, { canRead: (id) => id !== 'hidden' });
    expect(ws.flatMap(ids)).not.toContain('hidden');
    expect(kinds(ws)).not.toContain('bridge_loop');
  });

  it('never puts a host, URL or credential in a warning', () => {
    const ws = run([
      broker('p'),
      bridge('a', { brokerSourceId: 'p', upstream: { url: 'mqtt://alice:s3cret@secret-host:1883', password: 'pw' }, subscriptions: ['msh/#'] }),
      bridge('b', { brokerSourceId: 'p', upstream: { url: 'mqtt://secret-host', username: 'bob' }, subscriptions: ['msh/#'] }),
    ]);
    expect(ws.length).toBeGreaterThan(0);
    const text = JSON.stringify(ws);
    for (const leak of ['secret-host', 's3cret', 'alice', 'bob', 'pw', 'mqtt://']) {
      expect(text).not.toContain(leak);
    }
  });
});

describe('warningsForSource', () => {
  it('returns the warnings that name the source', () => {
    const ws = run([
      bridge('a', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/#'] }),
      bridge('b', { upstream: { url: 'mqtt://h' }, subscriptions: ['msh/#'] }),
      bridge('c', { upstream: { url: 'mqtt://other' }, subscriptions: ['msh/#'] }),
    ]);
    expect(warningsForSource(ws, 'a')).toHaveLength(1);
    expect(warningsForSource(ws, 'c')).toEqual([]);
  });
});
