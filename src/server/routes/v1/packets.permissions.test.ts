/**
 * v1 packets honour channel and DM grants (#6648).
 *
 * The v1 list and get-by-id returned every packet on the source to any token
 * holding packetmonitor:read, so decrypted channel and DM packets leaked to a
 * token without channel_N:read / messages:read. They now apply the Packet
 * Monitor rule (`filterPacketsByPermissions`), judged on the named source.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

vi.mock('../../meshtasticManager.js', () => ({}));
vi.mock('../../meshcoreManager.js', () => ({ default: {} }));
vi.mock('../../sourceManagerRegistry.js', () => ({ sourceManagerRegistry: { getManager: vi.fn() } }));
vi.mock('../../messageQueueService.js', () => ({ messageQueueService: {} }));

import databaseService from '../../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../../test-helpers/routeTestApp.js';
import { attachSource } from './sourceParam.js';
import packetsRouter from './packets.js';
import { PortNum } from '../../constants/meshtastic.js';
import type { DbPacketLog } from '../../../db/types.js';

describe('v1 packets — channel/DM permission filtering (#6648)', () => {
  let h: RouteTestHarness;
  let nextId = 1;

  async function seed(sourceId: string, marker: string, opts: { dmTo?: number; channel?: number; encrypted?: boolean } = {}) {
    await databaseService.insertPacketLogAsync({
      packet_id: nextId++,
      timestamp: Date.now(),
      from_node: 500,
      to_node: opts.dmTo ?? 4294967295,
      channel: opts.channel ?? 0,
      portnum: PortNum.TEXT_MESSAGE_APP,
      portnum_name: 'TEXT_MESSAGE_APP',
      encrypted: opts.encrypted ?? false,
      payload_preview: marker,
      direction: 'rx',
      sourceId,
    } as Omit<DbPacketLog, 'id' | 'created_at'>);
  }

  const markers = (body: { data: Array<{ payload_preview: string }> }) => body.data.map((p) => p.payload_preview).sort();

  beforeEach(async () => {
    h = await createRouteTestApp({
      useOptionalAuth: false,
      mount: (app) => {
        app.use((req: any, _res: any, next: any) => { req.user = h.limited; next(); });
        app.use('/v1/sources/:sourceId/packets', attachSource('packetmonitor', 'read'), packetsRouter);
      },
    });
    databaseService.setSetting('packet_log_enabled', '1');
    await seed(h.sourceA, 'chan0-text');
    await seed(h.sourceA, 'dm-text', { dmTo: 777 });
    await seed(h.sourceA, 'cipher', { encrypted: true, channel: 3 });
    await seed(h.sourceB, 'b-chan0-text');
    await h.grant(h.limited.id, 'packetmonitor', 'read', h.sourceA);
  });

  afterEach(async () => {
    await databaseService.packetLog.clearPacketLogs(h.sourceA);
    await databaseService.packetLog.clearPacketLogs(h.sourceB);
    await h.cleanup();
  });

  it('packetmonitor:read alone shows only encrypted packets', async () => {
    const res = await request(h.app).get(`/v1/sources/${h.sourceA}/packets`).expect(200);
    expect(markers(res.body)).toEqual(['cipher']);
    expect(res.body.total).toBe(1);
  });

  it('channel_0:read opens channel 0 but not the DM; messages:read opens the DM', async () => {
    await h.grant(h.limited.id, 'channel_0', 'read', h.sourceA);
    let res = await request(h.app).get(`/v1/sources/${h.sourceA}/packets`).expect(200);
    expect(markers(res.body)).toEqual(['chan0-text', 'cipher']);

    await h.grant(h.limited.id, 'messages', 'read', h.sourceA);
    res = await request(h.app).get(`/v1/sources/${h.sourceA}/packets`).expect(200);
    expect(markers(res.body)).toEqual(['chan0-text', 'cipher', 'dm-text']);
  });

  it('a channel grant on another source does not count', async () => {
    await h.grant(h.limited.id, 'channel_0', 'read', h.sourceB);
    await h.grant(h.limited.id, 'messages', 'read', h.sourceB);
    const res = await request(h.app).get(`/v1/sources/${h.sourceA}/packets`).expect(200);
    expect(markers(res.body)).toEqual(['cipher']);
    expect((await request(h.app).get(`/v1/sources/${h.sourceB}/packets`)).status).toBe(403);
  });

  it('GET /:id refuses a packet whose content the caller may not read', async () => {
    const admin = await databaseService.packetLog.getPacketLogs({ sourceId: h.sourceA, limit: 10 });
    const dm = admin.find((p) => p.payload_preview === 'dm-text')!;
    const res = await request(h.app).get(`/v1/sources/${h.sourceA}/packets/${dm.id}`);
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain('dm-text');

    await h.grant(h.limited.id, 'messages', 'read', h.sourceA);
    const ok = await request(h.app).get(`/v1/sources/${h.sourceA}/packets/${dm.id}`).expect(200);
    expect(ok.body.data.payload_preview).toBe('dm-text');
  });
});
