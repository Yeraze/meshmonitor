/**
 * meshcoreObserverPublisher — refusing-broker teardown (edc3f777 wedge).
 *
 * A broker that rejects auth (CONNACK 4/5, "Not authorized") is not connected.
 * `stop()` used to await a graceful offline publish on it unconditionally;
 * mqtt.js queues that QoS-0 publish offline and never calls back, so stop()
 * hung before `disconnect()`: the refusing client kept retrying as an orphan,
 * the publisher stop hung, and a source-config save that hot-swaps the
 * observer hung with every broker down.
 *
 * Same harness as `meshcoreObserverPublisher.multiBroker.test.ts`: the 'mqtt'
 * module is mocked, the REAL `MqttBrokerClient` runs underneath, and only the
 * credential seams are injected. Mocked clients only — no real network.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockedFunction } from 'vitest';
import { EventEmitter } from 'events';

type SubscribeCallback = (
  err: Error | null,
  granted: Array<{ topic: string; qos: number }>,
  packet: unknown,
) => void;
type PublishCallback = (err?: Error) => void;
type EndCallback = () => void;
type PublishOpts = { qos: number; retain: boolean };
type SubscribeOpts = { qos: number };
type EndOpts = Record<string, never>;

interface FakeMqttClient extends EventEmitter {
  subscribe: MockedFunction<(topics: string[], opts: SubscribeOpts, cb?: SubscribeCallback) => void>;
  publish: MockedFunction<(topic: string, payload: Buffer, opts: PublishOpts, cb?: PublishCallback) => void>;
  end: MockedFunction<(force: boolean, opts: EndOpts, cb?: EndCallback) => void>;
  reconnect: MockedFunction<() => void>;
}

function makeFakeClient(): FakeMqttClient {
  const c = new EventEmitter() as FakeMqttClient;
  c.subscribe = vi.fn((_topics: string[], _opts: SubscribeOpts, cb?: SubscribeCallback) => {
    cb?.(null, [], {});
  }) as FakeMqttClient['subscribe'];
  c.publish = vi.fn((_topic: string, _payload: Buffer, _opts: PublishOpts, cb?: PublishCallback) => {
    cb?.();
  }) as FakeMqttClient['publish'];
  c.end = vi.fn((_force: boolean, _opts: EndOpts, cb?: EndCallback) => {
    cb?.();
  }) as FakeMqttClient['end'];
  c.reconnect = vi.fn() as FakeMqttClient['reconnect'];
  return c;
}

vi.mock('mqtt', () => ({
  connect: vi.fn(() => makeFakeClient()),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { connect } from 'mqtt';
import {
  MeshCoreObserverPublisher,
  OFFLINE_PUBLISH_TIMEOUT_MS,
  type MeshCoreObserverPublisherOptions,
} from './meshcoreObserverPublisher.js';
import type { ObserverToken, ObserverTokenResult } from './meshcoreObserverToken.js';
import type { NormalizedObserverBroker } from '../meshcoreConfig.js';

const mockConnect = connect as MockedFunction<typeof connect>;
const fakeClientAt = (i: number): FakeMqttClient => mockConnect.mock.results[i]!.value as FakeMqttClient;

const SOURCE_ID = 'src-observer-wedge';
const IATA = 'TEST';

function pubkeyFor(label: string): string {
  return label.repeat(64).slice(0, 64).toUpperCase();
}

function makeToken(overrides: Partial<ObserverToken> = {}): ObserverToken {
  const nowSeconds = Math.floor(Date.now() / 1000);
  return {
    token: 'headerpart1234567890abcdef.payloadpart1234567890abcdef.' + 'a'.repeat(128),
    publicKey: pubkeyFor('AB'),
    issuedAt: nowSeconds,
    expiresAt: nowSeconds + 86_400,
    ...overrides,
  };
}

function broker(overrides: Partial<NormalizedObserverBroker> & { url: string }): NormalizedObserverBroker {
  return {
    key: overrides.url.toLowerCase(),
    authMode: 'token',
    legacy: false,
    ...overrides,
  };
}

function makeConfig(brokers: NormalizedObserverBroker[]): MeshCoreObserverPublisherOptions['config'] {
  return {
    enabled: true,
    iataCode: IATA,
    brokers,
    authMode: brokers[0]?.authMode ?? 'token',
    brokerUrl: brokers[0]?.url ?? 'mqtt://unused.test:1883',
    ...(brokers[0]?.tokenAudience ? { tokenAudience: brokers[0].tokenAudience } : {}),
  };
}

function makeDevice(): MeshCoreObserverPublisherOptions['device'] {
  return () => ({ origin: 'MyNode', model: 'ModelX', firmwareVersion: 'v1.16.1', radio: '915,250,7,5' });
}

function makeMintTokenByAudience(
  tokensByAudience: Record<string, ObserverToken>,
): MockedFunction<(sourceId: string, audience: string) => Promise<ObserverTokenResult>> {
  return vi.fn(async (_sourceId: string, audience: string): Promise<ObserverTokenResult> => {
    const token = tokensByAudience[audience];
    return token ? { kind: 'ok', token } : { kind: 'mint_failed', message: 'no token for audience' };
  });
}

async function flushMicrotasks(times = 30): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

/**
 * Races a promise against a REAL-timer deadline so a hang on the unfixed code
 * is an assertion failure ('hung'), not a vitest timeout.
 */
async function settlesWithin(p: Promise<unknown>, ms = 300): Promise<'done' | 'hung'> {
  return Promise.race([p.then(() => 'done' as const), new Promise<'hung'>((r) => setTimeout(() => r('hung'), ms))]);
}

const BROKER_A = broker({ url: 'wss://mqtt-a.test:443', tokenAudience: 'aud-a' });
const BROKER_B = broker({ url: 'wss://mqtt-b.test:443', tokenAudience: 'aud-b' });
const TOKEN_A = makeToken({ publicKey: pubkeyFor('AA'), token: 'tokA.payload.' + 'a'.repeat(128) });
const TOKEN_B = makeToken({ publicKey: pubkeyFor('BB'), token: 'tokB.payload.' + 'b'.repeat(128) });

function makePublisher(): MeshCoreObserverPublisher {
  return new MeshCoreObserverPublisher({
    sourceId: SOURCE_ID,
    config: makeConfig([BROKER_A, BROKER_B]),
    device: makeDevice(),
    mintToken: makeMintTokenByAudience({ 'aud-a': TOKEN_A, 'aud-b': TOKEN_B }),
  });
}

/**
 * Starts a two-broker publisher where A's client refuses auth: its `publish`
 * never calls back (like mqtt.js's offline queue) and it emits a CONNACK 5
 * error — never `connect`. B's client connects normally.
 */
async function startWithRefusingA(
  publisher: MeshCoreObserverPublisher,
  baseIndex: number,
): Promise<{ refusing: FakeMqttClient; good: FakeMqttClient }> {
  const startPromise = publisher.start();
  await flushMicrotasks();
  const refusing = fakeClientAt(baseIndex);
  const good = fakeClientAt(baseIndex + 1);
  refusing.publish.mockImplementation(() => {
    // Never invokes its callback — mqtt.js holds a QoS-0 publish offline.
  });
  refusing.emit('error', Object.assign(new Error('Connection refused: Not authorized'), { code: 5 }));
  good.emit('connect');
  await startPromise;
  await flushMicrotasks();
  return { refusing, good };
}

describe('MeshCoreObserverPublisher — a broker refusing auth must not wedge stop / hot-swap (edc3f777)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('(a) a refusing broker does not stop the others from coming back after a save', async () => {
    const publisher = makePublisher();
    const { refusing } = await startWithRefusingA(publisher, 0);
    expect(refusing.publish).not.toHaveBeenCalled();

    expect(await settlesWithin(publisher.stop())).toBe('done');

    // What a source-config save does: a brand-new publisher with the same config.
    const replacement = makePublisher();
    const baseIndex = mockConnect.mock.calls.length;
    const startPromise = replacement.start();
    await flushMicrotasks();
    const newRefusing = fakeClientAt(baseIndex);
    const newGood = fakeClientAt(baseIndex + 1);
    newRefusing.publish.mockImplementation(() => {});
    newRefusing.emit('error', Object.assign(new Error('Connection refused: Not authorized'), { code: 5 }));
    newGood.emit('connect');
    await startPromise;
    await flushMicrotasks();

    // Both brokers got a NEW client (the refusing one plus the good one).
    expect(mockConnect).toHaveBeenCalledTimes(4);
    expect(newGood).not.toBe(refusing);
    expect(replacement.getStatus().brokers[1]!.connected).toBe(true);
    expect(replacement.getStatus().brokers[0]!.connected).toBe(false);
    expect(await settlesWithin(replacement.stop())).toBe('done');
  });

  it('(b) stop() resolves promptly while a broker is refusing auth', async () => {
    const publisher = makePublisher();
    const { refusing, good } = await startWithRefusingA(publisher, 0);
    good.publish.mockClear();

    expect(await settlesWithin(publisher.stop())).toBe('done');

    // No offline publish to a disconnected client.
    expect(refusing.publish).not.toHaveBeenCalled();
    // The connected broker's retained offline status was published.
    expect(good.publish).toHaveBeenCalledTimes(1);
    const [topic, payload, opts] = good.publish.mock.calls[0]!;
    expect(topic).toBe(`meshcore/test/${TOKEN_B.publicKey}/status`);
    expect(opts.retain).toBe(true);
    expect(JSON.parse(payload.toString()).status).toBe('offline');
  });

  it('(c) stop() tears down the refusing broker\'s client, so no orphan keeps retrying', async () => {
    const publisher = makePublisher();
    const { refusing, good } = await startWithRefusingA(publisher, 0);

    expect(await settlesWithin(publisher.stop())).toBe('done');

    expect(refusing.end).toHaveBeenCalledTimes(1);
    expect(good.end).toHaveBeenCalledTimes(1);
  });

  it('(d) a connected broker that never acknowledges the offline publish cannot hold stop() up', async () => {
    vi.useFakeTimers();
    const publisher = makePublisher();
    const startPromise = publisher.start();
    await vi.advanceTimersByTimeAsync(0);
    const clientA = fakeClientAt(0);
    const clientB = fakeClientAt(1);
    // B connects, then never calls its publish callback. A stays connected too
    // (only B is needed for the bound, but A's connect makes the test explicit).
    clientA.emit('connect');
    clientB.emit('connect');
    await startPromise;
    await vi.advanceTimersByTimeAsync(0);

    // Both connected clients now silently drop every publish callback.
    clientA.publish.mockImplementation(() => {});
    clientB.publish.mockImplementation(() => {});
    clientA.publish.mockClear();
    clientB.publish.mockClear();

    let stopped = false;
    const stopPromise = publisher.stop().then(() => {
      stopped = true;
    });

    await vi.advanceTimersByTimeAsync(OFFLINE_PUBLISH_TIMEOUT_MS);

    expect(stopped).toBe(true);
    await stopPromise;
    expect(clientA.publish).toHaveBeenCalledTimes(1);
    expect(clientB.publish).toHaveBeenCalledTimes(1);
    expect(clientA.end).toHaveBeenCalledTimes(1);
    expect(clientB.end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
