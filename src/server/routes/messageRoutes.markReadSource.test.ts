/**
 * `POST /api/messages/mark-read` with a `sourceId` marks that source's DMs and
 * checks permissions on it. Without it the handler falls back to the primary
 * source, which is what Classic's "Mark all as read" used to hit on a
 * non-primary device.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import messageRoutes from './messageRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const LOCAL_A = { nodeNum: 0x0a000001, nodeId: '!0a000001' };
const LOCAL_B = { nodeNum: 0x0b000001, nodeId: '!0b000001' };
const PEER_A = { nodeNum: 0x0a000002, nodeId: '!0a000002' };
const PEER_B = { nodeNum: 0x0b000002, nodeId: '!0b000002' };
const PEER_A2 = { nodeNum: 0x0a000003, nodeId: '!0a000003' };

const nodesBySource: Record<string, Array<{ nodeNum: number; user: { id: string }; channel: number }>> = {};
const localBySource: Record<string, { nodeNum: number; nodeId: string } | null> = {};

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn((sourceId: string) => {
      if (!(sourceId in localBySource)) return null;
      return {
        sourceId,
        sourceType: 'meshtastic_tcp',
        getLocalNodeInfo: () => localBySource[sourceId],
        getAllNodesAsync: async () => nodesBySource[sourceId] ?? [],
      };
    }),
    getAllManagers: vi.fn(() => []),
    startManager: vi.fn(),
    stopManager: vi.fn(),
  },
}));

vi.mock('../meshtasticManager.js', () => ({
  MeshtasticManager: vi.fn(),
  fallbackManager: {
    getLocalNodeInfo: () => null,
    getAllNodesAsync: async () => [],
  },
}));

describe('POST /api/messages/mark-read sourceId scoping', () => {
  let harness: RouteTestHarness;

  const seedDm = async (
    sourceId: string,
    from: { nodeNum: number; nodeId: string },
    to: { nodeNum: number; nodeId: string },
    packetId: number,
  ) => {
    await harness.db.messages.insertMessage(
      {
        id: `${sourceId}_${from.nodeNum}_${packetId}`,
        fromNodeNum: from.nodeNum,
        toNodeNum: to.nodeNum,
        fromNodeId: from.nodeId,
        toNodeId: to.nodeId,
        text: 'hello',
        channel: -1,
        portnum: 1,
        timestamp: Date.now(),
        createdAt: Date.now(),
      } as never,
      sourceId,
    );
  };

  const seedNode = async (sourceId: string, n: { nodeNum: number; nodeId: string }) => {
    await harness.db.nodes.upsertNode(
      { nodeNum: n.nodeNum, nodeId: n.nodeId, channel: 0, lastHeard: Date.now() } as never,
      sourceId,
    );
  };

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => app.use('/', messageRoutes),
    });

    localBySource[harness.sourceA] = LOCAL_A;
    localBySource[harness.sourceB] = LOCAL_B;
    nodesBySource[harness.sourceA] = [
      { nodeNum: PEER_A.nodeNum, user: { id: PEER_A.nodeId }, channel: 0 },
    ];
    nodesBySource[harness.sourceB] = [
      { nodeNum: PEER_B.nodeNum, user: { id: PEER_B.nodeId }, channel: 0 },
    ];

    for (const n of [LOCAL_A, PEER_A]) await seedNode(harness.sourceA, n);
    for (const n of [LOCAL_B, PEER_B]) await seedNode(harness.sourceB, n);

    await seedDm(harness.sourceA, PEER_A, LOCAL_A, 1001);
    await seedDm(harness.sourceB, PEER_B, LOCAL_B, 2001);
  });

  afterEach(async () => {
    await harness.cleanup();
    for (const k of Object.keys(localBySource)) delete localBySource[k];
    for (const k of Object.keys(nodesBySource)) delete nodesBySource[k];
    vi.clearAllMocks();
  });

  const unread = async () => (await (await harness.loginAs(harness.admin)).get('/unread-by-source')).body.sources;

  it('allDMs on source B leaves source A unread', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/mark-read').send({ allDMs: true, sourceId: harness.sourceB });
    expect(res.status).toBe(200);
    expect(res.body.marked).toBe(1);

    const after = await unread();
    expect(after[harness.sourceB]).toBeUndefined();
    expect(after[harness.sourceA]).toEqual({ directMessages: 1 });
  });

  // Two sources can share one local node (a radio over TCP plus its MQTT
  // feed). allDMs on one must not mark the other's copies read.
  it('allDMs on source B leaves source A unread when both share a local node', async () => {
    localBySource[harness.sourceB] = LOCAL_A;
    await seedNode(harness.sourceB, LOCAL_A);
    await seedNode(harness.sourceB, PEER_A);
    nodesBySource[harness.sourceB] = [
      { nodeNum: PEER_A.nodeNum, user: { id: PEER_A.nodeId }, channel: 0 },
    ];
    await seedDm(harness.sourceB, PEER_A, LOCAL_A, 2002);

    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/mark-read').send({ allDMs: true, sourceId: harness.sourceB });
    expect(res.status).toBe(200);
    expect(res.body.marked).toBe(1);

    const after = await unread();
    expect(after[harness.sourceA]).toEqual({ directMessages: 1 });
    // The harness keeps message rows between tests; drop this one so later
    // tests that reuse the shared local node count only their own.
    await harness.db.messages.deleteMessage(`${harness.sourceB}_${PEER_A.nodeNum}_2002`);
  });

  it('a single DM conversation on source B leaves source A unread', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent
      .post('/mark-read')
      .send({ nodeId: PEER_B.nodeId, channelId: -1, sourceId: harness.sourceB });
    expect(res.status).toBe(200);
    expect(res.body.marked).toBe(1);

    const after = await unread();
    expect(after[harness.sourceB]).toBeUndefined();
    expect(after[harness.sourceA]).toEqual({ directMessages: 1 });
  });

  // Classic's DM click posts `{ channelId: -1, nodeId }`. Channel -1 is where
  // every DM is stored, so treating that as a channel mark-read marked every
  // DM conversation on the source read (#6365).
  it("Classic's { channelId: -1, nodeId } marks only that DM conversation", async () => {
    nodesBySource[harness.sourceA].push({ nodeNum: PEER_A2.nodeNum, user: { id: PEER_A2.nodeId }, channel: 0 });
    await seedNode(harness.sourceA, PEER_A2);
    await seedDm(harness.sourceA, PEER_A2, LOCAL_A, 1002);
    const agent = await harness.loginAs(harness.admin);
    const res = await agent
      .post('/mark-read')
      .send({ nodeId: PEER_A.nodeId, channelId: -1, sourceId: harness.sourceA });
    expect(res.status).toBe(200);
    expect(res.body.marked).toBe(1);

    const after = await unread();
    expect(after[harness.sourceA]).toEqual({ directMessages: 1 });
  });

  // One physical node reached over two sources: the same local/peer pair on
  // both. Opening the conversation on A leaves B's copy unread (#6365).
  it.each([
    ['Classic body', { channelId: -1 }],
    ['nodeId-only body', {}],
  ])('a DM mark-read (%s) on source A leaves the same pair on source B unread', async (_label, extra) => {
    localBySource[harness.sourceB] = LOCAL_A;
    nodesBySource[harness.sourceB].push({ nodeNum: PEER_A.nodeNum, user: { id: PEER_A.nodeId }, channel: 0 });
    for (const n of [LOCAL_A, PEER_A]) await seedNode(harness.sourceB, n);
    await seedDm(harness.sourceB, PEER_A, LOCAL_A, 3001);
    const before = await unread();
    expect(before[harness.sourceB]).toEqual({ directMessages: 1 });

    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/mark-read').send({ nodeId: PEER_A.nodeId, ...extra, sourceId: harness.sourceA });
    expect(res.status).toBe(200);
    expect(res.body.marked).toBe(1);

    const after = await unread();
    expect(after[harness.sourceA]).toBeUndefined();
    expect(after[harness.sourceB]).toEqual({ directMessages: 1 });
  });

  // Every DM mark-read is gated on messages:read, whatever shape the body has.
  it.each([
    ['nodeId alone', () => ({ nodeId: PEER_A.nodeId })],
    ['nodeId with channelId -1', () => ({ nodeId: PEER_A.nodeId, channelId: -1 })],
    ['channelId -1 alone', () => ({ channelId: -1 })],
  ])('a DM mark-read by %s needs messages:read on the source', async (_label, body) => {
    const limited = await harness.loginAs(harness.limited);
    const denied = await limited.post('/mark-read').send({ ...body(), sourceId: harness.sourceA });
    expect(denied.status).toBe(403);
    expect(await unread()).toMatchObject({ [harness.sourceA]: { directMessages: 1 } });

    await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
    const allowed = await (await harness.loginAs(harness.limited))
      .post('/mark-read').send({ ...body(), sourceId: harness.sourceA });
    expect(allowed.status).toBe(200);
  });

  it('checks messages:read on the named source', async () => {
    await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceB);
    const limited = await harness.loginAs(harness.limited);

    expect((await limited.post('/mark-read').send({ allDMs: true, sourceId: harness.sourceA })).status).toBe(403);
    expect((await limited.post('/mark-read').send({ allDMs: true, sourceId: harness.sourceB })).status).toBe(200);
  });
});
