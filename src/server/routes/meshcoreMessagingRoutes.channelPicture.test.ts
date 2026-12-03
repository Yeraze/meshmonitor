/**
 * POST /sources/:id/meshcore/messages/send with one MCOimg picture on a
 * channel (#6680): held to the 165-byte group-data budget when the radio has
 * CMD_SEND_CHANNEL_DATA, to the text cap otherwise. Real auth
 * (createRouteTestApp); the manager is a stub. No RF.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import meshcoreRoutes from './meshcoreRoutes.js';
import databaseService from '../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { base91Encode } from '../../utils/mcoImage/base91.js';

const { stubs } = vi.hoisted(() => ({ stubs: new Map<string, any>() }));

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: (sourceId: string) => stubs.get(sourceId),
    getAllManagers: () => Array.from(stubs.values()),
  },
}));

const body = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff);
/** About 183 chars of text (over the 155-byte cap for "Bob"), 150 bytes of group data. */
const DATA_ONLY_PIC = `im4:${base91Encode(body(145))}`;
/** Too big either way: 205 bytes of group data. */
const HUGE_PIC = `im4:${base91Encode(body(200))}`;
/** Fits as text too. */
const SMALL_PIC = `im4:${base91Encode(body(40))}`;

describe('meshcore send route: channel pictures (#6680)', () => {
  let h: RouteTestHarness;
  let channelData = true;
  const url = (id: string) => `/sources/${id}/meshcore/messages/send`;
  const mk = (sourceId: string) => ({
    sourceId,
    sourceType: 'meshcore' as const,
    isReceiveOnly: () => false,
    canTransmit: () => true,
    getLocalNode: () => ({ name: 'Bob' }),
    supportsChannelData: vi.fn(async () => channelData),
    sendMessage: vi.fn(async () => true),
    sendRoomPost: vi.fn(async () => true),
    sendChannelMessageAs: vi.fn(async () => ({ ok: true, message: { id: 'raw-1', scopeName: null } })),
  });

  beforeEach(async () => {
    channelData = true;
    h = await createRouteTestApp({ mount: (app) => app.use('/sources/:id/meshcore', meshcoreRoutes) });
    stubs.clear();
    stubs.set(h.sourceA, mk(h.sourceA));
    vi.spyOn(databaseService, 'auditLogAsync').mockResolvedValue(undefined as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await h.cleanup();
  });

  it('accepts a picture that fits only as group data when the radio can send it', async () => {
    expect(DATA_ONLY_PIC.length).toBeGreaterThan(155);
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(url(h.sourceA)).send({ text: DATA_ONLY_PIC, channelIdx: 1 });
    expect(res.status).toBe(200);
    expect(stubs.get(h.sourceA).sendMessage).toHaveBeenCalledWith(DATA_ONLY_PIC, undefined, 1, undefined);
  });

  it('refuses a picture over 165 bytes of group data', async () => {
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(url(h.sourceA)).send({ text: HUGE_PIC, channelIdx: 1 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PICTURE_TOO_LARGE');
    expect(stubs.get(h.sourceA).sendMessage).not.toHaveBeenCalled();
  });

  it('refuses a group-data-only picture on a radio without channel data, with a clear code', async () => {
    channelData = false;
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(url(h.sourceA)).send({ text: DATA_ONLY_PIC, channelIdx: 1 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CHANNEL_DATA_UNSUPPORTED');
    expect(res.body.error).toMatch(/1\.15/);
    expect(stubs.get(h.sourceA).sendMessage).not.toHaveBeenCalled();
  });

  it('sends a picture that fits as text on an old radio (im3/im4 text fallback)', async () => {
    channelData = false;
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(url(h.sourceA)).send({ text: SMALL_PIC, channelIdx: 1 });
    expect(res.status).toBe(200);
  });

  it('keeps the text cap for a picture DM', async () => {
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(url(h.sourceA)).send({ text: `im4:${base91Encode(body(150))}`, toPublicKey: 'ab'.repeat(32) });
    expect(res.status).toBe(400);
    expect(stubs.get(h.sourceA).supportsChannelData).not.toHaveBeenCalled();
  });

  it('keeps the text cap for ordinary long channel text', async () => {
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(url(h.sourceA)).send({ text: 'x'.repeat(170), channelIdx: 1 });
    expect(res.status).toBe(400);
  });
});
