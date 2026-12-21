/**
 * MqttBroker.stop() with live clients (#5264).
 *
 * `net.Server.close(cb)` stops accepting new connections at once but only
 * calls back when every EXISTING connection has ended. An MQTT client — a
 * radio, a bridge, a TCP-linked device — holds its socket open indefinitely,
 * so a stop() that awaited `server.close` before tearing down the clients
 * never resolved. The source PUT awaits stop(), so saving a broker hung until
 * the browser gave up, port 1883 was already refusing connections, and each
 * retry stacked another `close` listener on the same Server until Node's
 * MaxListenersExceededWarning fired.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { connect, type MqttClient } from 'mqtt';
import { createServer } from 'net';

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MqttBroker, MAX_SUBSCRIPTIONS_PER_CLIENT } from './mqttBroker.js';

const AUTH = { username: 'mm', password: 's3cret' };

async function ephemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('no address'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function connectClient(port: number, clientId: string): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const c = connect(`mqtt://127.0.0.1:${port}`, { ...AUTH, clientId, reconnectPeriod: 0 });
    c.once('connect', () => resolve(c));
    c.once('error', reject);
  });
}

/** Resolve with 'timeout' if `p` has not settled within `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))]);
}

describe('MqttBroker.stop() with connected clients (#5264)', () => {
  const brokers: MqttBroker[] = [];
  const clients: MqttClient[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) c.end(true);
    for (const b of brokers.splice(0)) await within(b.stop(), 2000);
  });

  async function startBroker(port: number): Promise<MqttBroker> {
    const b = new MqttBroker({ port, host: '127.0.0.1', auth: AUTH, brokerId: `t-${port}` });
    brokers.push(b);
    await b.start();
    return b;
  }

  it('resolves promptly while a client is still connected', async () => {
    const port = await ephemeralPort();
    const broker = await startBroker(port);
    clients.push(await connectClient(port, 'radio'));

    expect(await within(broker.stop(), 3000)).not.toBe('timeout');
    expect(broker.getStatus().listening).toBe(false);
  });

  it('disconnects the clients it was serving', async () => {
    const port = await ephemeralPort();
    const broker = await startBroker(port);
    const client = await connectClient(port, 'radio');
    clients.push(client);
    const closed = new Promise<void>((r) => client.once('close', () => r()));

    await within(broker.stop(), 3000);

    expect(await within(closed, 3000)).not.toBe('timeout');
  });

  it('frees the port so a restarted broker can listen on it again', async () => {
    const port = await ephemeralPort();
    const first = await startBroker(port);
    clients.push(await connectClient(port, 'radio'));
    await within(first.stop(), 3000);

    const second = await startBroker(port);
    expect(second.getStatus().listening).toBe(true);
    const again = await connectClient(port, 'radio-again');
    clients.push(again);
    expect(again.connected).toBe(true);
  });

  it('is safe to call repeatedly — no stacked close listeners, every call resolves', async () => {
    const port = await ephemeralPort();
    const broker = await startBroker(port);
    clients.push(await connectClient(port, 'radio'));
    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(w.name);
    process.on('warning', onWarning);
    try {
      const calls = Array.from({ length: 15 }, () => broker.stop());
      expect(await within(Promise.all(calls), 3000)).not.toBe('timeout');
      // Let any deferred warning emit.
      await new Promise((r) => setTimeout(r, 50));
      expect(warnings).not.toContain('MaxListenersExceededWarning');
    } finally {
      process.off('warning', onWarning);
    }
  });

  it("a restart during a slow teardown does not let the old teardown destroy the new server's clients", async () => {
    const port = await ephemeralPort();
    const broker = await startBroker(port);
    clients.push(await connectClient(port, 'old-radio'));

    // Hold the old Aedes close open so the restart and the new client connect
    // land squarely inside the old teardown, before it destroys its sockets.
    const oldAedes = (broker as unknown as { aedes: { close: (cb: () => void) => void } }).aedes;
    const realClose = oldAedes.close.bind(oldAedes);
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    oldAedes.close = (cb) => { void held.then(() => realClose(cb)); };

    // Do not await: start the next lifecycle while the old teardown is running.
    const stopping = broker.stop();
    await broker.start();
    const fresh = await connectClient(port, 'new-radio');
    clients.push(fresh);
    release();
    await within(stopping, 3000);

    // Give any stray destroy a moment to land.
    await new Promise((r) => setTimeout(r, 100));
    expect(fresh.connected).toBe(true);
    expect(broker.getStatus().listening).toBe(true);
  });

  it('can be started again after stopping', async () => {
    const port = await ephemeralPort();
    const broker = await startBroker(port);
    clients.push(await connectClient(port, 'radio'));
    await within(broker.stop(), 3000);

    await broker.start();
    expect(broker.getStatus().listening).toBe(true);
  });
});

describe('MqttBroker subscription cap (GHSA-7rcr-g932-x8pv)', () => {
  it('refuses topics past the cap and keeps the client connected', async () => {
    const port = await ephemeralPort();
    const broker = new MqttBroker({ port, host: '127.0.0.1', auth: AUTH, brokerId: `cap-${port}` });
    await broker.start();
    const client = await connectClient(port, 'greedy');
    try {
      const subscribe = (topics: string[]) =>
        new Promise<void>((resolve, reject) => {
          client.subscribe(topics, (err) => (err ? reject(err) : resolve()));
        });
      const topics = Array.from({ length: MAX_SUBSCRIPTIONS_PER_CLIENT }, (_, i) => `msh/t/${i}`);
      await subscribe(topics);
      // mqtt.js turns a refused topic (SUBACK failure code) into an error.
      await expect(subscribe(['msh/t/one-too-many'])).rejects.toThrow(/Subscribe error/);
      expect(client.connected).toBe(true);
    } finally {
      client.end(true);
      await within(broker.stop(), 2000);
    }
  });
});
