/**
 * Tests for issue #2602 — virtual node "zombie" fixes.
 *
 * Covers two distinct VirtualNodeServer behaviors:
 *
 *   1. `sendNodeInfosFromDb` MUST NOT ship the broadcast pseudo-node row
 *      (`!ffffffff`, nodeNum 0xFFFFFFFF) or any other synthetic stub to a
 *      connected Meshtastic client, and it MUST scope its node query to the
 *      manager's `sourceId` so multi-source instances don't bleed nodes
 *      between sources.
 *
 *   2. `removeByNodenum` admin commands sent over the virtual node TCP
 *      channel MUST be acked-and-dropped: the requesting client gets a
 *      fabricated routing-ack with errorReason=NONE so its UI doesn't hang,
 *      and the command is NEVER queued out to the physical radio. This is
 *      enforced regardless of `allowAdminCommands`, because deletion is a
 *      MeshMonitor-only operation per the issue resolution.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';

// ────────────────────────────────────────────────────────────────────────────
// Module mocks — set up BEFORE the import of virtualNodeServer.js
// ────────────────────────────────────────────────────────────────────────────

// #4412 Phase 2: maxNodeAgeHours is resolved per-source via
// databaseService.settings.getSettingForSource, not the old global
// databaseService.getSettingAsync. getSettingForSourceMock is keyed on
// (sourceId, key) so per-source cases can differ from the default.
const { getActiveNodesMock, getHeardNodesMock, getSettingForSourceMock } = vi.hoisted(() => ({
  getHeardNodesMock: vi.fn().mockResolvedValue([]),
  getActiveNodesMock: vi.fn().mockResolvedValue([]),
  getSettingForSourceMock: vi.fn().mockResolvedValue('24'),
}));

vi.mock('../services/database.js', () => {
  const shared = {
    nodes: {
      getActiveNodes: getActiveNodesMock,
      getHeardNodes: getHeardNodesMock,
      setNodeFavorite: vi.fn().mockResolvedValue(undefined),
    },
    settings: {
      getSettingForSource: getSettingForSourceMock,
    },
    waitForReady: vi.fn().mockResolvedValue(undefined),
  };
  return { default: shared, databaseService: shared };
});

const {
  createNodeInfoMock,
  createFakeRoutingAckMock,
  parseToRadioMock,
  decodeAdminMessageMock,
  normalizePortNumMock,
} = vi.hoisted(() => ({
  createNodeInfoMock: vi.fn().mockResolvedValue(new Uint8Array([10, 20, 30])),
  createFakeRoutingAckMock: vi.fn().mockResolvedValue(new Uint8Array([0xa, 0xc, 0xc])),
  parseToRadioMock: vi.fn(),
  decodeAdminMessageMock: vi.fn(),
  normalizePortNumMock: vi.fn((n: any) => (typeof n === 'number' ? n : 0)),
}));

vi.mock('./meshtasticProtobufService.js', () => {
  const svc = {
    createNodeInfo: createNodeInfoMock,
    createFakeRoutingAck: createFakeRoutingAckMock,
    parseToRadio: parseToRadioMock,
    normalizePortNum: normalizePortNumMock,
    getPortNumName: (n: number) => `PORT_${n}`,
  };
  return { default: svc, meshtasticProtobufService: svc };
});

vi.mock('./protobufService.js', () => {
  const svc = {
    decodeAdminMessage: decodeAdminMessageMock,
  };
  return { default: svc, protobufService: svc };
});

import { VirtualNodeServer } from './virtualNodeServer.js';

// ────────────────────────────────────────────────────────────────────────────
// Test helpers
// ────────────────────────────────────────────────────────────────────────────

/**
 * Build a minimal MeshtasticManager-shaped stub for the VN constructor.
 * The VN never actually exercises any of these methods in the tests we run
 * here, but several call sites (incl. our removeByNodenum intercept) read
 * `getLocalNodeInfo()` and `sourceId`.
 */
function makeFakeManager(sourceId: string = 'src-1', localNodeNum: number = 0x11223344) {
  return {
    sourceId,
    getLocalNodeInfo: () => ({
      nodeNum: localNodeNum,
      nodeId: `!${localNodeNum.toString(16).padStart(8, '0')}`,
    }),
    processIncomingData: vi.fn().mockResolvedValue(undefined),
    getDeviceNodeFlags: vi.fn().mockReturnValue(undefined),
  } as any;
}

/**
 * Stub a connected client into the VN's internal map and capture writes
 * via a simple Uint8Array buffer recorder.
 */
function attachFakeClient(vn: VirtualNodeServer, clientId: string = 'client-1') {
  const writes: Uint8Array[] = [];
  const fakeSocket: any = {
    destroyed: false,
    writable: true,
    remoteAddress: '192.168.1.50',
    write: (chunk: Uint8Array, cb?: (err?: Error) => void) => {
      writes.push(chunk);
      if (cb) cb();
      return true;
    },
    end: vi.fn(),
    destroy: vi.fn(),
    on: vi.fn(),
  };

  const client = {
    socket: fakeSocket,
    id: clientId,
    buffer: Buffer.alloc(0),
    connectedAt: new Date(),
    lastActivity: new Date(),
  };

  // Reach into the private clients Map
  (vn as any).clients.set(clientId, client);
  return { writes, client };
}

// ────────────────────────────────────────────────────────────────────────────
// 1. sendNodeInfosFromDb filtering
// ────────────────────────────────────────────────────────────────────────────

describe('VirtualNodeServer.sendNodeInfosFromDb — issue #2602 zombie filtering', () => {
  beforeEach(() => {
    getActiveNodesMock.mockReset();
    getHeardNodesMock.mockReset();
    getSettingForSourceMock.mockReset();
    createNodeInfoMock.mockReset();
    createNodeInfoMock.mockResolvedValue(new Uint8Array([10, 20, 30]));
    getSettingForSourceMock.mockResolvedValue('24');
  });

  it('skips the broadcast pseudo-node !ffffffff', async () => {
    const realNode = {
      nodeNum: 0x11223344,
      nodeId: '!11223344',
      longName: 'Real',
      shortName: 'REAL',
      hwModel: 1,
      lastHeard: Math.floor(Date.now() / 1000),
    };
    const broadcastPseudo = {
      nodeNum: 0xffffffff,
      nodeId: '!ffffffff',
      longName: 'Broadcast',
      shortName: 'BCAST',
      hwModel: 0,
      // Even if a stale install has lastHeard stamped, the filter must drop it.
      lastHeard: Math.floor(Date.now() / 1000),
    };
    getActiveNodesMock.mockResolvedValue([realNode, broadcastPseudo]);

    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: makeFakeManager(),
    });
    attachFakeClient(vn);

    const result = await (vn as any).sendNodeInfosFromDb('client-1');

    expect(result.disconnected).toBe(false);
    expect(result.sent).toBe(1);
    expect(createNodeInfoMock).toHaveBeenCalledTimes(1);
    // The single createNodeInfo call must be for the real node, never broadcast.
    const call = createNodeInfoMock.mock.calls[0][0];
    expect(call.nodeNum).toBe(0x11223344);
  });

  it('skips any row whose nodeId is exactly !ffffffff even if nodeNum somehow differs', async () => {
    // Belt-and-suspenders: catch a hypothetical row where the textual
    // nodeId is '!ffffffff' but the integer nodeNum field has drifted
    // (e.g. signed/unsigned cast bugs in older migrations).
    getActiveNodesMock.mockResolvedValue([
      {
        nodeNum: -1,
        nodeId: '!ffffffff',
        longName: 'Broadcast',
        shortName: 'BCAST',
        hwModel: 0,
        lastHeard: Math.floor(Date.now() / 1000),
      },
    ]);

    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: makeFakeManager(),
    });
    attachFakeClient(vn);

    const result = await (vn as any).sendNodeInfosFromDb('client-1');
    expect(result.sent).toBe(0);
    expect(createNodeInfoMock).not.toHaveBeenCalled();
  });

  it('queries getActiveNodes scoped to the manager sourceId', async () => {
    getActiveNodesMock.mockResolvedValue([]);
    getSettingForSourceMock.mockResolvedValue('48'); // 48 hours → 2 days

    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: makeFakeManager('src-multi-A'),
    });
    attachFakeClient(vn);

    await (vn as any).sendNodeInfosFromDb('client-1');

    expect(getActiveNodesMock).toHaveBeenCalledTimes(1);
    const [days, sourceId] = getActiveNodesMock.mock.calls[0];
    expect(days).toBeCloseTo(2);
    expect(sourceId).toBe('src-multi-A');
    // maxNodeAgeHours must be read for THIS manager's source, not globally.
    expect(getSettingForSourceMock).toHaveBeenCalledWith('src-multi-A', 'maxNodeAgeHours');
  });

  it('falls back to default 24h when maxNodeAgeHours setting is unset', async () => {
    getActiveNodesMock.mockResolvedValue([]);
    getSettingForSourceMock.mockResolvedValue(null);

    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: makeFakeManager('src-default'),
    });
    attachFakeClient(vn);

    await (vn as any).sendNodeInfosFromDb('client-1');

    const [days] = getActiveNodesMock.mock.calls[0];
    // 24h / 24 == 1 day
    expect(days).toBeCloseTo(1);
  });

  it('#5376: maxNodeAgeHours 0 ("unlimited") replays every heard node, not none', async () => {
    const staleNode = {
      nodeNum: 0x33333333,
      nodeId: '!33333333',
      longName: 'Old Timer',
      shortName: 'OLD',
      hwModel: 1,
      lastHeard: Math.floor(Date.now() / 1000) - 90 * 24 * 3600,
    };
    getHeardNodesMock.mockResolvedValue([staleNode]);
    getSettingForSourceMock.mockResolvedValue('0');

    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: makeFakeManager('src-unlimited'),
    });
    attachFakeClient(vn);

    const result = await (vn as any).sendNodeInfosFromDb('client-1');

    // Before #5376 this called getActiveNodes(0) → cutoff = now → no nodes.
    expect(getActiveNodesMock).not.toHaveBeenCalled();
    expect(getHeardNodesMock).toHaveBeenCalledWith('src-unlimited');
    expect(result.sent).toBe(1);
  });

  it('#4412 Phase 2: two sources with different maxNodeAgeHours resolve to different windows', async () => {
    getActiveNodesMock.mockResolvedValue([]);
    getSettingForSourceMock.mockImplementation((sourceId: string | null, key: string) => {
      if (key !== 'maxNodeAgeHours') return Promise.resolve(null);
      if (sourceId === 'src-a') return Promise.resolve('1');
      if (sourceId === 'src-b') return Promise.resolve('168');
      return Promise.resolve(null);
    });

    const vnA = new VirtualNodeServer({ port: 4503, meshtasticManager: makeFakeManager('src-a') });
    attachFakeClient(vnA);
    await (vnA as any).sendNodeInfosFromDb('client-1');
    const [daysA] = getActiveNodesMock.mock.calls[0];

    getActiveNodesMock.mockClear();

    const vnB = new VirtualNodeServer({ port: 4504, meshtasticManager: makeFakeManager('src-b') });
    attachFakeClient(vnB);
    await (vnB as any).sendNodeInfosFromDb('client-1');
    const [daysB] = getActiveNodesMock.mock.calls[0];

    expect(daysA).toBeCloseTo(1 / 24);
    expect(daysB).toBeCloseTo(7);
    expect(daysA).not.toBe(daysB);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 2. removeByNodenum ack-and-drop
// ────────────────────────────────────────────────────────────────────────────

/**
 * Build a minimal toRadio object the way meshtasticProtobufService.parseToRadio
 * would return it for an ADMIN_APP packet carrying removeByNodenum. The
 * VN code only inspects: `packet`, `packet.id`, `packet.from`, `packet.to`,
 * `packet.decoded.portnum`, `packet.decoded.payload`.
 */
function makeRemoveByNodenumPacket(opts: {
  packetId?: number;
  fromNum?: number;
  toNum?: number;
} = {}) {
  return {
    packet: {
      id: opts.packetId ?? 0xdead_beef,
      from: opts.fromNum ?? 0xaa00aa00,
      to: opts.toNum ?? 0xff_ff_ff_ff,
      decoded: {
        portnum: 6, // ADMIN_APP
        payload: new Uint8Array([1, 2, 3, 4]),
      },
    },
  };
}

describe('VirtualNodeServer — removeByNodenum ack-and-drop (issue #2602)', () => {
  beforeEach(() => {
    parseToRadioMock.mockReset();
    decodeAdminMessageMock.mockReset();
    createFakeRoutingAckMock.mockReset();
    createFakeRoutingAckMock.mockResolvedValue(new Uint8Array([0xa, 0xc, 0xc]));
    normalizePortNumMock.mockClear();
    normalizePortNumMock.mockImplementation((n: any) => (typeof n === 'number' ? n : 0));
  });

  it('intercepts removeByNodenum and acks the requesting client when allowAdminCommands=false', async () => {
    parseToRadioMock.mockResolvedValue(makeRemoveByNodenumPacket({ packetId: 0xdead_beef, fromNum: 0xaa00aa00 }));
    decodeAdminMessageMock.mockReturnValue({ removeByNodenum: 0x66666666 });

    const fakeMgr = makeFakeManager('src-1', 0x11223344);
    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: fakeMgr,
      allowAdminCommands: false,
    });
    const { writes } = attachFakeClient(vn, 'client-1');

    // Drive the private message handler directly with arbitrary payload bytes;
    // parseToRadio is mocked so the bytes are irrelevant.
    await (vn as any).handleClientMessage('client-1', new Uint8Array([0]));

    // Routing ack helper called with original packet id, requester as `to`,
    // local node as `from`.
    expect(createFakeRoutingAckMock).toHaveBeenCalledTimes(1);
    const [requestId, requesterNodeNum, ackFromNodeNum] = createFakeRoutingAckMock.mock.calls[0];
    expect(requestId).toBe(0xdead_beef);
    expect(requesterNodeNum).toBe(0xaa00aa00);
    expect(ackFromNodeNum).toBe(0x11223344);

    // The fabricated ack must have been written to *this* client's socket.
    expect(writes.length).toBeGreaterThanOrEqual(1);

    // Critically: the request must NOT have been forwarded to the physical
    // node via the manager.
    expect((fakeMgr as Mock & any).processIncomingData).not.toHaveBeenCalled();
  });

  it('intercepts removeByNodenum even when allowAdminCommands=true', async () => {
    parseToRadioMock.mockResolvedValue(makeRemoveByNodenumPacket({ packetId: 42, fromNum: 0xbbbb0001 }));
    decodeAdminMessageMock.mockReturnValue({ removeByNodenum: 12345 });

    const fakeMgr = makeFakeManager('src-1', 0x77777777);
    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: fakeMgr,
      allowAdminCommands: true, // <-- the dangerous mode
    });
    const { writes } = attachFakeClient(vn);

    await (vn as any).handleClientMessage('client-1', new Uint8Array([0]));

    // Even in permissive mode, removeByNodenum must be intercepted before
    // reaching the queue.
    expect(createFakeRoutingAckMock).toHaveBeenCalledTimes(1);
    expect(writes.length).toBeGreaterThanOrEqual(1);
    expect((fakeMgr as Mock & any).processIncomingData).not.toHaveBeenCalled();
  });

  it('does NOT intercept other admin messages (e.g. setFavoriteNode)', async () => {
    parseToRadioMock.mockResolvedValue(makeRemoveByNodenumPacket({ packetId: 1 }));
    // setFavoriteNode is handled by the existing favorite/unfavorite intercept,
    // not by our new path. The new path must explicitly leave it alone.
    decodeAdminMessageMock.mockReturnValue({ setFavoriteNode: 999 });

    const fakeMgr = makeFakeManager();
    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: fakeMgr,
      allowAdminCommands: false,
    });
    attachFakeClient(vn);

    await (vn as any).handleClientMessage('client-1', new Uint8Array([0])).catch(() => {
      // The favorite intercept path may try to call other database methods
      // that aren't fully mocked here — that's fine, we only care that the
      // *new* removeByNodenum-specific path didn't fire a routing ack.
    });

    expect(createFakeRoutingAckMock).not.toHaveBeenCalled();
  });

  it('falls through (does not crash) when admin payload cannot be decoded', async () => {
    parseToRadioMock.mockResolvedValue(makeRemoveByNodenumPacket({ packetId: 1 }));
    decodeAdminMessageMock.mockImplementation(() => {
      throw new Error('mock decode failure');
    });

    const fakeMgr = makeFakeManager();
    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: fakeMgr,
      allowAdminCommands: false,
    });
    attachFakeClient(vn);

    // Should not throw — the catch in our intercept logs and falls through
    // to the existing block-or-allow logic. We don't care what happens
    // afterwards beyond "no routing ack was fabricated for this packet"
    // since we never confirmed it was a removeByNodenum.
    await (vn as any).handleClientMessage('client-1', new Uint8Array([0])).catch(() => {});

    expect(createFakeRoutingAckMock).not.toHaveBeenCalled();
  });
});

// ────────────────────────────────────────────────────────────────────────────
// 3. addContact ack-and-drop (issue #6163)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Build a minimal toRadio object the way meshtasticProtobufService.parseToRadio
 * would return it for an ADMIN_APP packet carrying addContact. Mirrors
 * makeRemoveByNodenumPacket above; only the admin payload semantics differ
 * (decodeAdminMessage is mocked, so these bytes are never actually parsed).
 */
function makeAddContactPacket(opts: {
  packetId?: number;
  fromNum?: number;
  toNum?: number;
} = {}) {
  return {
    packet: {
      id: opts.packetId ?? 0xdead_beef,
      from: opts.fromNum ?? 0xaa00aa00,
      to: opts.toNum ?? 0xff_ff_ff_ff,
      decoded: {
        portnum: 6, // ADMIN_APP
        payload: new Uint8Array([5, 6, 7, 8]),
      },
    },
  };
}

describe('VirtualNodeServer — addContact ack-and-drop (issue #6163)', () => {
  beforeEach(() => {
    parseToRadioMock.mockReset();
    decodeAdminMessageMock.mockReset();
    createFakeRoutingAckMock.mockReset();
    createFakeRoutingAckMock.mockResolvedValue(new Uint8Array([0xa, 0xc, 0xc]));
    normalizePortNumMock.mockClear();
    normalizePortNumMock.mockImplementation((n: any) => (typeof n === 'number' ? n : 0));
  });

  it('blocks addContact (never forwards to the physical node) and acks the requesting client', async () => {
    parseToRadioMock.mockResolvedValue(makeAddContactPacket({ packetId: 0xdead_beef, fromNum: 0xaa00aa00 }));
    // addContact carries a SharedContact protobuf; the exact shape is irrelevant
    // here — the guard only checks that `addContact` is neither undefined nor null.
    decodeAdminMessageMock.mockReturnValue({ addContact: { publicKey: new Uint8Array([1, 2, 3]) } });

    const fakeMgr = makeFakeManager('src-1', 0x11223344);
    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: fakeMgr,
      allowAdminCommands: false, // addContact is blocked in the default (secure) mode
    });
    const { writes } = attachFakeClient(vn, 'client-1');

    await (vn as any).handleClientMessage('client-1', new Uint8Array([0]));

    // A routing ack was fabricated for the requesting client so the app's
    // sendAdminAwait doesn't stall its full 30 s routing-ack timeout.
    expect(createFakeRoutingAckMock).toHaveBeenCalledTimes(1);
    const [requestId, requesterNodeNum, ackFromNodeNum] = createFakeRoutingAckMock.mock.calls[0];
    // The ack's requestId must match the original ToRadio packet id.
    expect(requestId).toBe(0xdead_beef);
    expect(requesterNodeNum).toBe(0xaa00aa00);
    expect(ackFromNodeNum).toBe(0x11223344);

    // The fabricated ack must have been written back to *this* client's socket.
    expect(writes.length).toBeGreaterThanOrEqual(1);

    // Critically: the PKI-corrupting addContact must NOT reach the physical node.
    expect((fakeMgr as Mock & any).processIncomingData).not.toHaveBeenCalled();
  });

  it('does NOT fabricate an ack for a non-addContact admin message (e.g. setFavoriteNode)', async () => {
    parseToRadioMock.mockResolvedValue(makeAddContactPacket({ packetId: 7 }));
    // setFavoriteNode is handled by the existing favorite intercept, not the
    // addContact ack-and-drop path. The new path must leave it alone.
    decodeAdminMessageMock.mockReturnValue({ setFavoriteNode: 999 });

    const fakeMgr = makeFakeManager();
    const vn = new VirtualNodeServer({
      port: 4503,
      meshtasticManager: fakeMgr,
      allowAdminCommands: false,
    });
    attachFakeClient(vn);

    await (vn as any).handleClientMessage('client-1', new Uint8Array([0])).catch(() => {
      // The favorite intercept path may touch database methods that aren't
      // fully mocked here — fine, we only assert the addContact path didn't fire.
    });

    expect(createFakeRoutingAckMock).not.toHaveBeenCalled();
  });
});

describe('VirtualNodeServer.sendNodeInfosFromDb — radio NodeDB flags (#5921)', () => {
  const now = Math.floor(Date.now() / 1000);
  const node = (nodeNum: number, extra: Record<string, unknown> = {}) => ({
    nodeNum, nodeId: `!${nodeNum.toString(16).padStart(8, '0')}`, longName: 'N', shortName: 'N', hwModel: 1, lastHeard: now, ...extra,
  });

  beforeEach(() => {
    getActiveNodesMock.mockReset();
    getSettingForSourceMock.mockReset();
    getSettingForSourceMock.mockResolvedValue('24');
    createNodeInfoMock.mockReset();
    createNodeInfoMock.mockResolvedValue(new Uint8Array([10, 20, 30]));
  });

  it('passes the radio flags on, and treats an unlisted RF node as heard on LoRa', async () => {
    getActiveNodesMock.mockResolvedValue([node(1), node(2), node(3, { viaMqtt: true })]);
    const mgr = makeFakeManager();
    mgr.getDeviceNodeFlags.mockImplementation((n: number) => n === 1
      ? { isKeyManuallyVerified: false, isMuted: false, hasXeddsaSigned: true, heardOnCurrentLora: false }
      : undefined);
    const vn = new VirtualNodeServer({ port: 4503, meshtasticManager: mgr });
    attachFakeClient(vn);

    await (vn as any).sendNodeInfosFromDb('client-1');

    const [listed, unlisted, mqtt] = createNodeInfoMock.mock.calls.map((c) => c[0]);
    expect(listed).toMatchObject({ hasXeddsaSigned: true, heardOnCurrentLora: false });
    expect(unlisted).toMatchObject({ hasXeddsaSigned: undefined, heardOnCurrentLora: true });
    expect(mqtt.heardOnCurrentLora).toBe(false);
  });

  it('sends a signature verified since the last NodeDB sync (#6992)', async () => {
    getActiveNodesMock.mockResolvedValue([
      node(1, { hasXeddsaSigned: true }),
      node(2, { hasXeddsaSigned: true }),
      node(3, { hasXeddsaSigned: null }),
    ]);
    const mgr = makeFakeManager();
    // Nodes 1 and 3: listed by the radio before it had verified a signature.
    // Node 2: not listed by the radio at all.
    mgr.getDeviceNodeFlags.mockImplementation((n: number) => n === 2
      ? undefined
      : { isKeyManuallyVerified: false, isMuted: false, hasXeddsaSigned: false, heardOnCurrentLora: true });
    const vn = new VirtualNodeServer({ port: 4505, meshtasticManager: mgr });
    attachFakeClient(vn);

    await (vn as any).sendNodeInfosFromDb('client-1');

    const [stale, unlisted, unsigned] = createNodeInfoMock.mock.calls.map((c) => c[0]);
    expect(stale.hasXeddsaSigned).toBe(true);
    expect(unlisted.hasXeddsaSigned).toBe(true);
    expect(unsigned.hasXeddsaSigned).toBeFalsy();
  });

  it('forwards is_licensed and is_unmessagable on the User (#6575)', async () => {
    getActiveNodesMock.mockResolvedValue([
      node(1, { isLicensed: true, isUnmessagable: false }),
      node(2, { isUnmessagable: true }),
      node(3, { isUnmessagable: false }),
      node(4, { isUnmessagable: true }),
    ]);
    const mgr = makeFakeManager();
    // Node 4: the radio explicitly reported "messageable", which beats the DB.
    mgr.getDeviceNodeFlags.mockImplementation((n: number) => n === 4
      ? { isKeyManuallyVerified: false, isMuted: false, hasXeddsaSigned: false, heardOnCurrentLora: true, isUnmessagable: false }
      : undefined);
    const vn = new VirtualNodeServer({ port: 4504, meshtasticManager: mgr });
    attachFakeClient(vn);

    await (vn as any).sendNodeInfosFromDb('client-1');

    const users = createNodeInfoMock.mock.calls.map((c) => c[0].user);
    expect(users[0]).toMatchObject({ isLicensed: true, isUnmessagable: undefined });
    expect(users[1]).toMatchObject({ isLicensed: false, isUnmessagable: true });
    // A stored false may mean "unset": leave it unset so the client uses the role.
    expect(users[2].isUnmessagable).toBeUndefined();
    expect(users[3].isUnmessagable).toBe(false);
  });
});
