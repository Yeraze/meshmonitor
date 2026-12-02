/**
 * Packet Monitor source isolation (#6648).
 *
 * With no `sourceId`, `/api/packets`, `/export` and `/relay-nodes` used to
 * return every source's rows, and the channel check used the merged
 * permission set (a channel grant on A opened channel content on B).
 * `GET /:id` never compared the packet's source. Now a non-admin spans only
 * sources with packetmonitor:read, each judged by its own channel grants.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import packetRoutes from './packetRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { PortNum } from '../constants/meshtastic.js';
import type { DbPacketLog } from '../../db/types.js';

describe('packetRoutes — per-source isolation (#6648)', () => {
  let harness: RouteTestHarness;
  let nextId = 1;

  async function seed(sourceId: string, marker: string, opts: { relay?: number } = {}): Promise<void> {
    const packet: Omit<DbPacketLog, 'id' | 'created_at'> = {
      packet_id: nextId++,
      timestamp: Date.now(),
      from_node: 500,
      to_node: 4294967295,
      channel: 0,
      portnum: PortNum.TEXT_MESSAGE_APP,
      portnum_name: 'TEXT_MESSAGE_APP',
      encrypted: false,
      payload_preview: marker,
      relay_node: opts.relay ?? null,
      direction: 'rx',
      sourceId,
    } as Omit<DbPacketLog, 'id' | 'created_at'>;
    await harness.db.insertPacketLogAsync(packet);
  }

  async function idOf(marker: string): Promise<number> {
    const admin = await harness.loginAs(harness.admin);
    const res = await admin.get('/api/packets');
    const row = (res.body.packets as Array<{ id: number; payload_preview: string }>).find((p) => p.payload_preview === marker);
    if (!row) throw new Error(`no packet ${marker}`);
    return row.id;
  }

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/api/packets', packetRoutes) });
    harness.db.setSetting('packet_log_enabled', '1');
    await seed(harness.sourceA, 'alpha-text', { relay: 0x11 });
    await seed(harness.sourceB, 'bravo-text', { relay: 0x22 });
    await harness.db.nodes.upsertNode({ nodeNum: 0x0b000022, nodeId: '!0b000022', longName: 'BravoRelay', hopsAway: 0 }, harness.sourceB);
    await harness.db.nodes.upsertNode({ nodeNum: 0x0a000011, nodeId: '!0a000011', longName: 'AlphaRelay', hopsAway: 0 }, harness.sourceA);
  });

  afterEach(async () => {
    await harness.db.packetLog.clearPacketLogs(harness.sourceA);
    await harness.db.packetLog.clearPacketLogs(harness.sourceB);
    await harness.cleanup();
  });

  async function grantA(): Promise<void> {
    await harness.grant(harness.limited.id, 'packetmonitor', 'read', harness.sourceA);
    await harness.grant(harness.limited.id, 'channel_0', 'read', harness.sourceA);
  }

  it('GET / with no sourceId lists only permitted sources', async () => {
    await grantA();
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/api/packets');
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body.packets);
    expect(text).toContain('alpha-text');
    expect(text).not.toContain('bravo-text');
    expect(res.body.total).toBe(1);
  });

  it('a channel grant on A does not open channel content on B', async () => {
    await grantA();
    await harness.grant(harness.limited.id, 'packetmonitor', 'read', harness.sourceB);
    const agent = await harness.loginAs(harness.limited);
    const text = JSON.stringify((await agent.get('/api/packets')).body.packets);
    expect(text).toContain('alpha-text');
    expect(text).not.toContain('bravo-text');
    const exported = await agent.get('/api/packets/export');
    expect(exported.text).toContain('alpha-text');
    expect(exported.text).not.toContain('bravo-text');
  });

  it('GET /export with no sourceId exports only permitted sources', async () => {
    await grantA();
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/api/packets/export');
    expect(res.status).toBe(200);
    expect(res.text).toContain('alpha-text');
    expect(res.text).not.toContain('bravo-text');
  });

  it('GET /relay-nodes with no sourceId names only permitted sources\' relays', async () => {
    await grantA();
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/api/packets/relay-nodes');
    expect(res.status).toBe(200);
    const relays = (res.body.relayNodes as Array<{ relay_node: number }>).map((r) => r.relay_node);
    expect(relays).toEqual([0x11]);
    expect(JSON.stringify(res.body)).toContain('AlphaRelay');
    expect(JSON.stringify(res.body)).not.toContain('BravoRelay');
  });

  it('GET /relay-nodes for one source does not name another source\'s nodes', async () => {
    await seed(harness.sourceA, 'alpha-via-22', { relay: 0x22 });
    await grantA();
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`/api/packets/relay-nodes?sourceId=${harness.sourceA}`);
    expect(JSON.stringify(res.body)).not.toContain('BravoRelay');
  });

  it('GET /:id returns 404 for a packet on an unpermitted source, or a different named source', async () => {
    const bravoId = await idOf('bravo-text');
    const alphaId = await idOf('alpha-text');
    await grantA();
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.get(`/api/packets/${bravoId}`)).status).toBe(404);
    const own = await agent.get(`/api/packets/${alphaId}`);
    expect(own.status).toBe(200);
    expect(own.body.payload_preview).toBe('alpha-text');

    // Read access on B does not make A's packet readable under ?sourceId=B.
    await harness.grant(harness.limited.id, 'packetmonitor', 'read', harness.sourceB);
    await harness.grant(harness.limited.id, 'channel_0', 'read', harness.sourceB);
    expect((await agent.get(`/api/packets/${alphaId}?sourceId=${harness.sourceB}`)).status).toBe(404);
  });

  it('an admin with no sourceId still sees every source', async () => {
    const agent = await harness.loginAs(harness.admin);
    const text = JSON.stringify((await agent.get('/api/packets')).body.packets);
    expect(text).toContain('alpha-text');
    expect(text).toContain('bravo-text');
  });

  describe('stats endpoints (#6648 follow-up)', () => {
    it('GET /stats with no sourceId counts only permitted sources', async () => {
      await grantA();
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get('/api/packets/stats');
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.decoded).toBe(1);
      expect(res.body.encrypted).toBe(0);
    });

    it('GET /stats and /stats/distribution refuse a source without a grant', async () => {
      await grantA();
      const agent = await harness.loginAs(harness.limited);
      expect((await agent.get(`/api/packets/stats?sourceId=${harness.sourceB}`)).status).toBe(403);
      expect((await agent.get(`/api/packets/stats/distribution?sourceId=${harness.sourceB}`)).status).toBe(403);
      const own = await agent.get(`/api/packets/stats?sourceId=${harness.sourceA}`);
      expect(own.status).toBe(200);
      expect(own.body.total).toBe(1);
    });

    it('GET /stats/distribution with no sourceId counts only permitted sources', async () => {
      // The sender is named only on B; A's chart must not borrow B's name.
      await harness.db.nodes.upsertNode({ nodeNum: 500, nodeId: '!000001f4', longName: 'BravoOnlyName', hopsAway: 0 }, harness.sourceB);
      await grantA();
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get('/api/packets/stats/distribution');
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.byDevice).toEqual([expect.objectContaining({ from_node: 500, count: 1 })]);
      expect(res.body.byType).toEqual([expect.objectContaining({ portnum: PortNum.TEXT_MESSAGE_APP, count: 1 })]);
      expect(JSON.stringify(res.body)).not.toContain('BravoOnlyName');
    });

    it('GET /stats/distribution judges each source by its own channel grants', async () => {
      // packetmonitor:read on B but no channel_0 there: B's channel-0 text
      // must not count just because A grants channel 0.
      await grantA();
      await harness.grant(harness.limited.id, 'packetmonitor', 'read', harness.sourceB);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get('/api/packets/stats/distribution');
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
    });

    it('an admin with no sourceId still counts every source', async () => {
      const agent = await harness.loginAs(harness.admin);
      expect((await agent.get('/api/packets/stats')).body.total).toBe(2);
      expect((await agent.get('/api/packets/stats/distribution')).body.total).toBe(2);
    });
  });
});
