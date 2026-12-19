/**
 * MeshCore Virtual Node message replay (#6868), end to end over a real socket:
 * per-source opt-in, first-contact cursor, ordered backlog via SyncNextMessage,
 * confirm-on-next-pull, interrupted replays, live/backlog de-duplication.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import { Socket } from 'net';
import { MeshCoreVirtualNodeServer, type MeshCoreVirtualNodeManager } from './meshcoreVirtualNodeServer.js';
import { CommandCodes, ResponseCodes, PushCodes, FRAME_APP_TO_NODE, FRAME_NODE_TO_APP } from './meshcoreCompanionCodec.js';
import type { MeshCoreNode, MeshCoreMessage } from './meshcoreManager.js';
import type { DbMeshCoreMessage } from '../db/repositories/meshcore.js';
import type { VnReplayDeps } from './meshcoreVnReplay.js';

vi.mock('../services/database.js', () => ({
  default: {
    auditLogAsync: vi.fn().mockResolvedValue(undefined),
    settings: { getSetting: vi.fn().mockResolvedValue(null) },
  },
}));

// The test client connects from 127.0.0.1, which replay always excludes, so the
// target check is stubbed; `normalizeClientIp` stays real.
const target = vi.hoisted(() => ({ allowed: true }));
vi.mock('./utils/vnReplayTargets.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./utils/vnReplayTargets.js')>()),
  getVnReplayExcludedIps: vi.fn().mockResolvedValue([]),
  isVnReplayTarget: () => target.allowed,
}));

const LOCAL_NODE = {
  publicKey: 'a1'.repeat(32),
  name: 'Replay Node',
} as MeshCoreNode;
const REMOTE_KEY = 'b1'.repeat(32);
const CURSOR_KEY = 'meshcoreVirtualNode.replayCursors.src-1';
const IP = '127.0.0.1';

class StubManager extends EventEmitter {
  readonly sourceId = 'src-1';
  getLocalNode() { return LOCAL_NODE; }
  isConnected() { return true; }
  isReceiveOnly() { return false; }
  getContacts() { return []; }
  getSendPathHashSize() { return 1 as const; }
}

function frameCommand(payload: number[]): Buffer {
  const header = Buffer.alloc(3);
  header[0] = FRAME_APP_TO_NODE;
  header.writeUInt16LE(payload.length, 1);
  return Buffer.concat([header, Buffer.from(payload)]);
}

class TestClient {
  private socket = new Socket();
  private buffer = Buffer.alloc(0);
  private waiters: Array<(payload: Buffer) => void> = [];
  private queued: Buffer[] = [];

  async connect(port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.connect(port, '127.0.0.1', () => resolve());
    });
    this.socket.on('data', (data) => {
      this.buffer = Buffer.concat([this.buffer, data]);
      while (this.buffer.length >= 3) {
        if (this.buffer[0] !== FRAME_NODE_TO_APP) { this.buffer = this.buffer.subarray(1); continue; }
        const len = this.buffer.readUInt16LE(1);
        if (this.buffer.length < 3 + len) break;
        const payload = Buffer.from(this.buffer.subarray(3, 3 + len));
        this.buffer = this.buffer.subarray(3 + len);
        const w = this.waiters.shift();
        if (w) w(payload); else this.queued.push(payload);
      }
    });
  }

  next(): Promise<Buffer> {
    const q = this.queued.shift();
    if (q) return Promise.resolve(q);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  request(payload: number[]): Promise<Buffer> {
    const p = this.next();
    this.socket.write(frameCommand(payload));
    return p;
  }

  close(): void { this.socket.destroy(); }
}

const row = (id: string, createdAt: number, extra: Partial<DbMeshCoreMessage> = {}): DbMeshCoreMessage => ({
  id,
  fromPublicKey: 'channel-1',
  fromName: 'alice',
  toPublicKey: null,
  text: id,
  timestamp: createdAt,
  messageType: 'text',
  sourceId: 'src-1',
  createdAt,
  ...extra,
} as DbMeshCoreMessage);

/** In-memory replay storage: a settings map plus a fixed message table. */
function makeDeps(rows: DbMeshCoreMessage[], ignoredNames: string[] = []) {
  const settings = new Map<string, string>();
  const deps: VnReplayDeps = {
    getSetting: async (k) => settings.get(k) ?? null,
    setSetting: async (k, v) => { settings.set(k, v); },
    getMessagesForVnReplay: vi.fn(async (_s: string, at: number, id: string, limit: number) =>
      rows
        .filter((r) => r.createdAt > at || (r.createdAt === at && r.id > id))
        .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
        .slice(-limit)),
    annotate: (_s: string, msgs: MeshCoreMessage[]) =>
      msgs.map((m) => (m.fromName && ignoredNames.includes(m.fromName) ? { ...m, filtered: 'ignore' as const } : m)),
  };
  const cursor = () => {
    const raw = settings.get(CURSOR_KEY);
    return raw ? JSON.parse(raw)[IP] : undefined;
  };
  return { deps, settings, cursor };
}

/** The text of a ChannelMsgRecv frame ("Name: body" is how channel text rides). */
const channelText = (frame: Buffer): string => frame.subarray(frame.length - 64).toString('utf8').split('\u0000').pop()!;

describe('MeshCoreVirtualNodeServer — message replay (#6868)', () => {
  let server: MeshCoreVirtualNodeServer;
  let manager: StubManager;
  let clients: TestClient[];

  async function start(replayMessages: boolean, deps: VnReplayDeps): Promise<void> {
    manager = new StubManager();
    server = new MeshCoreVirtualNodeServer({
      port: 0,
      manager: manager as unknown as MeshCoreVirtualNodeManager,
      replayMessages,
      replayDeps: deps,
      databaseService: { channels: { getAllChannels: async () => [] } },
    });
    await server.start();
  }

  async function connect(): Promise<TestClient> {
    const c = new TestClient();
    await c.connect(server.getListeningPort()!);
    clients.push(c);
    const deadline = Date.now() + 2000;
    while (server.getClientCount() < clients.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    return c;
  }

  async function appStart(c: TestClient): Promise<void> {
    const selfInfo = await c.request([CommandCodes.AppStart, 1, 0, 0, 0, 0, 0, 0]);
    expect(selfInfo[0]).toBe(ResponseCodes.SelfInfo);
  }

  async function disconnect(c: TestClient): Promise<void> {
    c.close();
    clients = clients.filter((x) => x !== c);
    const deadline = Date.now() + 2000;
    while (server.getClientCount() > clients.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  }

  /** Pull until NoMoreMessages; returns the texts in order. */
  async function drain(c: TestClient): Promise<string[]> {
    const out: string[] = [];
    for (;;) {
      const f = await c.request([CommandCodes.SyncNextMessage]);
      if (f[0] === ResponseCodes.NoMoreMessages) return out;
      out.push(f[0] === ResponseCodes.ChannelMsgRecv ? channelText(f) : f.toString('utf8'));
    }
  }

  beforeEach(() => {
    clients = [];
    target.allowed = true;
  });
  afterEach(async () => {
    for (const c of clients) c.close();
    await server?.stop();
  });

  it('does nothing when the source has replay off (the default)', async () => {
    const { deps, settings } = makeDeps([row('m1', 100)]);
    await start(false, deps);
    const c = await connect();
    await appStart(c);
    expect(await drain(c)).toEqual([]);
    expect(deps.getMessagesForVnReplay).not.toHaveBeenCalled();
    expect(settings.size).toBe(0);
  });

  it('first connection from an IP starts its cursor and replays nothing', async () => {
    const { deps, cursor } = makeDeps([row('m1', 100)]);
    await start(true, deps);
    const c = await connect();
    await appStart(c);
    await vi.waitFor(() => expect(cursor()).toBeDefined());
    expect(await drain(c)).toEqual([]);
    expect(deps.getMessagesForVnReplay).not.toHaveBeenCalled();
    expect(cursor().at).toBeGreaterThan(1_000_000);
  });

  it('replays the backlog after the cursor in order, then confirms the last one on the empty pull', async () => {
    const { deps, settings, cursor } = makeDeps([row('old', 100), row('m1', 200), row('m2', 300)]);
    settings.set(CURSOR_KEY, JSON.stringify({ [IP]: { at: 100, id: 'old', seen: Date.now() } }));
    await start(true, deps);
    const c = await connect();
    const push = (async () => { await appStart(c); return c.next(); })();
    expect((await push)[0]).toBe(PushCodes.MsgWaiting);
    expect(await drain(c)).toEqual(['alice: m1', 'alice: m2']);
    await disconnect(c);
    await vi.waitFor(() => expect(cursor()).toMatchObject({ at: 300, id: 'm2' }));
  });

  it('an interrupted replay resumes at the first unconfirmed message', async () => {
    const { deps, settings, cursor } = makeDeps([row('m1', 200), row('m2', 300), row('m3', 400)]);
    settings.set(CURSOR_KEY, JSON.stringify({ [IP]: { at: 100, id: '', seen: Date.now() } }));
    await start(true, deps);

    const c1 = await connect();
    await appStart(c1);
    await c1.next(); // MsgWaiting
    await c1.request([CommandCodes.SyncNextMessage]); // m1
    await c1.request([CommandCodes.SyncNextMessage]); // m2, confirms m1
    await disconnect(c1); // m2 never confirmed
    await vi.waitFor(() => expect(cursor()).toMatchObject({ at: 200, id: 'm1' }));

    const c2 = await connect();
    await appStart(c2);
    await c2.next();
    expect(await drain(c2)).toEqual(['alice: m2', 'alice: m3']);
  });

  it('skips our own DMs, our channel echo, and senders on the ignore list', async () => {
    const { deps, settings } = makeDeps([
      row('own-dm', 200, { fromPublicKey: LOCAL_NODE.publicKey, toPublicKey: REMOTE_KEY, fromName: null }),
      row('echo', 210, { fromName: LOCAL_NODE.name }),
      row('spam', 220, { fromName: 'spammer' }),
      row('own-channel', 230, { fromPublicKey: LOCAL_NODE.publicKey, toPublicKey: 'channel-1', fromName: LOCAL_NODE.name }),
      row('keep', 240),
    ], ['spammer']);
    settings.set(CURSOR_KEY, JSON.stringify({ [IP]: { at: 100, id: '', seen: Date.now() } }));
    await start(true, deps);
    const c = await connect();
    await appStart(c);
    await c.next();
    expect(await drain(c)).toEqual(['Replay Node: own-channel', 'alice: keep']);
  });

  it('a live message already queued is not delivered twice', async () => {
    const { deps, settings } = makeDeps([row('m1', 200), row('live', 300)]);
    settings.set(CURSOR_KEY, JSON.stringify({ [IP]: { at: 100, id: '', seen: Date.now() } }));
    await start(true, deps);
    const c = await connect();
    const livePush = c.next();
    manager.emit('message', {
      id: 'live', fromPublicKey: 'channel-1', fromName: 'alice', text: 'live', timestamp: 300, receivedAt: 300,
    } satisfies MeshCoreMessage);
    await livePush;
    await appStart(c);
    await c.next();
    expect(await drain(c)).toEqual(['alice: m1', 'alice: live']);
  });

  it('never replays to an excluded client', async () => {
    target.allowed = false;
    const { deps, settings } = makeDeps([row('m1', 200)]);
    settings.set(CURSOR_KEY, JSON.stringify({ [IP]: { at: 100, id: '', seen: Date.now() } }));
    await start(true, deps);
    const c = await connect();
    await appStart(c);
    expect(await drain(c)).toEqual([]);
    expect(deps.getMessagesForVnReplay).not.toHaveBeenCalled();
  });
});
