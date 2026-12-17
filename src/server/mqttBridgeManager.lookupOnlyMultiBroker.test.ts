/**
 * #6800 Phase 2B — a lookup-only bridge listens to its primary upstream plus
 * up to three more brokers. Every client is subscribe-only and ingests under
 * the same source, tagged with its broker id; a copy of a packet another
 * broker already delivered is passed to ingest as a duplicate.
 *
 * Runs the REAL `MqttBrokerClient` against a fake `mqtt.js` (as the auth-stop
 * tests do), with ingest mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';

vi.mock('../services/database.js', () => ({
  default: { ignoredNodes: { isIgnoredCached: () => false } },
}));
vi.mock('./sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: () => undefined,
    getAllManagers: () => [],
    on: vi.fn(),
    off: vi.fn(),
  },
}));
vi.mock('./mqttIngestion.js', () => ({
  bootstrapMqttChannelDatabase: vi.fn().mockResolvedValue(undefined),
  ingestServiceEnvelope: vi.fn().mockResolvedValue({ ingested: true }),
}));
vi.mock('./meshtasticProtobufService.js', () => ({
  default: {
    decodeServiceEnvelope: (payload: Buffer) => JSON.parse(payload.toString()),
    processPayload: vi.fn(),
  },
}));
vi.mock('./services/distanceDeleteScheduler.js', () => ({
  DistanceDeleteScheduler: class {
    start = vi.fn().mockResolvedValue(undefined);
    stop = vi.fn();
  },
}));
vi.mock('./services/mqttGeoSweepService.js', () => ({
  mqttGeoSweepService: { runSweep: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('mqtt', () => ({
  connect: vi.fn((url: string, opts: { clientId: string; username?: string; password?: string }) => {
    const c = new EventEmitter() as any;
    c.url = url;
    c.clientId = opts.clientId;
    c.username = opts.username;
    c.password = opts.password;
    c.subscribe = vi.fn((_t: string[], _o: unknown, cb?: any) => cb && cb(null, [], {}));
    c.publish = vi.fn((_t: string, _p: Buffer, _o: unknown, cb?: any) => cb && cb());
    c.end = vi.fn((_f: boolean, _o: unknown, cb?: any) => cb && cb());
    c.reconnect = vi.fn();
    return c;
  }),
}));

import { connect } from 'mqtt';
import { ingestServiceEnvelope } from './mqttIngestion.js';
import {
  MqttBridgeManager,
  resolveAdditionalUpstreams,
  type MqttBridgeSourceConfig,
} from './mqttBridgeManager.js';

const sockets = (): any[] => (connect as any).mock.results.map((r: any) => r.value);
const flush = () => vi.advanceTimersByTimeAsync(0);

const PRIMARY = 'mqtt://primary.example:1883';
const EXTRAS = [
  { url: 'mqtts://b.example:8883', username: 'ub', password: 'pb' },
  { url: 'mqtt://c.example', password: 'pc', clientId: '!0000cafe' },
  { url: 'wss://d.example/mqtt' },
  { url: 'mqtt://e.example' }, // fourth extra: over the cap
];

const config = (over: Partial<MqttBridgeSourceConfig> = {}): MqttBridgeSourceConfig => ({
  upstream: { url: PRIMARY, username: 'u', password: 'p' },
  subscriptions: ['msh/CA/#'],
  lookupOnly: true,
  additionalUpstreams: EXTRAS.slice(0, 2),
  ...over,
});

function message(sock: any, from: number, id?: number) {
  const packet: Record<string, unknown> = { from };
  if (id !== undefined) packet.id = id;
  sock.emit('message', 'msh/CA/2/e/LongFast/!0000ffff', Buffer.from(JSON.stringify({ gatewayId: '!0000ffff', packet })), { retain: false });
}

describe('MqttBridgeManager — lookup-only additional upstreams (#6800 Phase 2B)', () => {
  let bridge: MqttBridgeManager | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await bridge?.stop();
    bridge = null;
    vi.useRealTimers();
  });

  async function start(cfg: MqttBridgeSourceConfig) {
    bridge = new MqttBridgeManager('lookup-1', 'Feed', cfg);
    const starting = bridge.start();
    await flush();
    sockets()[0].emit('connect');
    await flush();
    for (const s of sockets().slice(1)) s.emit('connect');
    await starting;
    await flush();
  }

  it('resolveAdditionalUpstreams: only on lookup-only, blank URLs dropped, capped at 3', () => {
    expect(resolveAdditionalUpstreams({ lookupOnly: false, additionalUpstreams: EXTRAS })).toEqual([]);
    expect(resolveAdditionalUpstreams({ additionalUpstreams: EXTRAS })).toEqual([]);
    expect(resolveAdditionalUpstreams({ lookupOnly: true, additionalUpstreams: [{ url: ' ' }, ...EXTRAS] }))
      .toEqual(EXTRAS.slice(0, 3));
  });

  it('opens one subscribe-only client per extra broker, with its own login', async () => {
    await start(config());
    const socks = sockets();
    expect(socks.map((s) => s.url)).toEqual([PRIMARY, EXTRAS[0].url, 'mqtt://c.example']);
    expect(socks[1].username).toBe('ub');
    expect(socks[1].password).toBe('pb');
    expect(socks[2].clientId).toBe('!0000cafe');
    expect(socks[1].clientId).toMatch(/^mm-bridge-lookup-1-u1/);
    for (const s of socks) {
      expect(s.subscribe).toHaveBeenCalledWith(['msh/CA/#'], expect.anything(), expect.any(Function));
      expect(s.publish).not.toHaveBeenCalled();
    }
    const status = bridge!.getStatus();
    expect(status.additionalUpstreams).toEqual([
      { index: 0, connected: true, authStopped: false, evictionStopped: false },
      { index: 1, connected: true, authStopped: false, evictionStopped: false },
    ]);
    // The status is public: no broker URL rides along.
    expect(JSON.stringify(status.additionalUpstreams)).not.toContain('example');
  });

  it('caps at three extra brokers', async () => {
    await start(config({ additionalUpstreams: EXTRAS }));
    expect(sockets()).toHaveLength(4);
  });

  it('ignores additional upstreams on a normal bridge', async () => {
    await start(config({ lookupOnly: false }));
    expect(sockets()).toHaveLength(1);
    expect(bridge!.getStatus().additionalUpstreams).toEqual([]);
  });

  it('closes every client on stop', async () => {
    await start(config());
    const socks = sockets();
    await bridge!.stop();
    bridge = null;
    for (const s of socks) expect(s.end).toHaveBeenCalled();
  });

  it('tags ingest with the broker id and marks a second copy as a duplicate', async () => {
    await start(config());
    const [primary, b] = sockets();
    message(primary, 0x1234, 77);
    message(b, 0x1234, 77);
    await flush();
    const calls = (ingestServiceEnvelope as any).mock.calls.map((c: any[]) => c[0]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ sourceId: 'lookup-1', lookupOnly: true, lookupOnlyBroker: 'mqtt://primary.example:1883', lookupOnlyDuplicate: false });
    expect(calls[1]).toMatchObject({ sourceId: 'lookup-1', lookupOnly: true, lookupOnlyBroker: 'mqtts://b.example:8883', lookupOnlyDuplicate: true });
  });

  it('lets the copy through after the 10 minute window', async () => {
    await start(config());
    const [primary, b] = sockets();
    message(primary, 0x1234, 78);
    await vi.advanceTimersByTimeAsync(600_000);
    message(b, 0x1234, 78);
    await flush();
    const calls = (ingestServiceEnvelope as any).mock.calls.map((c: any[]) => c[0]);
    expect(calls.map((c: any) => c.lookupOnlyDuplicate)).toEqual([false, false]);
  });

  it('never dedupes a packet without an id', async () => {
    await start(config());
    const [primary, b] = sockets();
    message(primary, 0x1234);
    message(b, 0x1234);
    await flush();
    const calls = (ingestServiceEnvelope as any).mock.calls.map((c: any[]) => c[0]);
    expect(calls.map((c: any) => c.lookupOnlyDuplicate)).toEqual([false, false]);
  });

  it('a single-broker lookup-only source still tags its broker', async () => {
    await start(config({ additionalUpstreams: undefined }));
    message(sockets()[0], 0x42, 9);
    await flush();
    expect((ingestServiceEnvelope as any).mock.calls[0][0].lookupOnlyBroker).toBe('mqtt://primary.example:1883');
  });

  it('passes no broker fields on a normal bridge', async () => {
    await start(config({ lookupOnly: false }));
    message(sockets()[0], 0x42, 9);
    await flush();
    const input = (ingestServiceEnvelope as any).mock.calls[0][0];
    expect(input.lookupOnly).toBe(false);
    expect(input).not.toHaveProperty('lookupOnlyBroker');
    expect(input).not.toHaveProperty('lookupOnlyDuplicate');
  });
});
