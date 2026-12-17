/**
 * POST /api/v1/messages writes the same text-free send audit row as
 * POST /api/messages/send (#6499). Real auth and permission rows; the manager
 * is a stub, so nothing reaches a radio.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { stubs } = vi.hoisted(() => ({ stubs: new Map<string, any>() }));

vi.mock('../../meshtasticManager.js', () => ({
  MeshtasticManager: vi.fn(),
  fallbackManager: { sourceId: 'fallback' },
}));
vi.mock('../../meshcoreManager.js', () => ({ default: {} }));
vi.mock('../../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: (sourceId: string) => stubs.get(sourceId),
    getAllManagers: () => Array.from(stubs.values()),
  },
}));
vi.mock('../../messageQueueService.js', () => ({ messageQueueService: {} }));
vi.mock('../../middleware/rateLimiters.js', () => ({
  messageLimiter: (_req: any, _res: any, next: any) => next(),
  translateLimiter: (_req: any, _res: any, next: any) => next(),
}));

import databaseService from '../../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../../test-helpers/routeTestApp.js';
import v1Messages from './messages.js';
import { attachSource } from './sourceParam.js';

describe('v1 POST /messages audit (#6499)', () => {
  let h: RouteTestHarness;
  let audit: ReturnType<typeof vi.spyOn>;
  const rows = () => audit.mock.calls.filter((c) => c[1] === 'message_sent');

  beforeEach(async () => {
    h = await createRouteTestApp({
      useOptionalAuth: false,
      mount: (app) => {
        app.use((req: any, _res: any, next: any) => {
          req.user = h.admin;
          next();
        });
        app.use('/v1/sources/:sourceId/messages', attachSource('messages', 'write'), v1Messages);
      },
    });
    stubs.clear();
    stubs.set(h.sourceA, {
      sourceId: h.sourceA,
      sourceType: 'meshtastic_tcp',
      sendTextMessage: vi.fn(async () => 7),
    });
    audit = vi.spyOn(databaseService, 'auditLogAsync').mockResolvedValue(undefined as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await h.cleanup();
  });

  it('a send writes one message_sent row with via v1 and no text', async () => {
    const agent = await h.loginAs(h.admin);
    const res = await agent
      .post(`/v1/sources/${h.sourceA}/messages`)
      .send({ text: 'secret words', channel: 1, sourceId: h.sourceA, replyId: 5 });
    expect(res.status).toBe(201);
    expect(rows()).toHaveLength(1);
    expect(rows()[0][2]).toBe('messages');
    expect(JSON.parse(rows()[0][3] as string)).toEqual({
      sourceId: h.sourceA, kind: 'channel', channel: 1, destination: null, replyId: 5, tapback: false, via: 'v1',
    });
    expect(String(rows()[0][3])).not.toContain('secret words');
  });

  it('a DM records the destination', async () => {
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(`/v1/sources/${h.sourceA}/messages`).send({ text: 'hi', toNodeId: '!0a000002', sourceId: h.sourceA });
    expect(res.status).toBe(201);
    expect(JSON.parse(rows()[0][3] as string)).toMatchObject({ kind: 'dm', destination: '!0a000002', via: 'v1' });
  });

  it('a rejecting audit write still returns success', async () => {
    audit.mockRejectedValue(new Error('db down'));
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(`/v1/sources/${h.sourceA}/messages`).send({ text: 'hi', channel: 1, sourceId: h.sourceA });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
  });

  it('a failed send writes no row', async () => {
    stubs.get(h.sourceA).sendTextMessage.mockRejectedValueOnce(new Error('boom'));
    const agent = await h.loginAs(h.admin);
    const res = await agent.post(`/v1/sources/${h.sourceA}/messages`).send({ text: 'hi', channel: 1, sourceId: h.sourceA });
    expect(res.status).toBe(500);
    expect(rows()).toHaveLength(0);
  });

  describe('tapbacks (#6636)', () => {
    const send = async (body: Record<string, unknown>) => {
      const agent = await h.loginAs(h.admin);
      return agent.post(`/v1/sources/${h.sourceA}/messages`).send({ sourceId: h.sourceA, ...body });
    };

    it('emoji: 1 with replyId sends a tapback and audits it as one', async () => {
      const res = await send({ text: '👍', toNodeId: '!0a000002', replyId: 42, emoji: 1 });
      expect(res.status).toBe(201);
      const call = stubs.get(h.sourceA).sendTextMessage.mock.calls[0];
      expect(call[3]).toBe(42); // replyId
      expect(call[4]).toBe(1); // emoji flag
      expect(JSON.parse(rows()[0][3] as string)).toMatchObject({ replyId: 42, tapback: true });
    });

    it('without emoji a reply is still an ordinary reply', async () => {
      const res = await send({ text: 'ok', channel: 1, replyId: 42 });
      expect(res.status).toBe(201);
      expect(stubs.get(h.sourceA).sendTextMessage.mock.calls[0][4]).toBeUndefined();
    });

    it('emoji: 0 is accepted and sends a plain reply', async () => {
      const res = await send({ text: 'ok', channel: 1, replyId: 42, emoji: 0 });
      expect(res.status).toBe(201);
      expect(stubs.get(h.sourceA).sendTextMessage.mock.calls[0][4]).toBeUndefined();
    });

    it('rejects emoji without replyId', async () => {
      const res = await send({ text: '👍', channel: 1, emoji: 1 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_INPUT');
      expect(stubs.get(h.sourceA).sendTextMessage).not.toHaveBeenCalled();
    });

    it.each([2, '1', true])('rejects emoji %j', async (emoji) => {
      const res = await send({ text: '👍', channel: 1, replyId: 42, emoji });
      expect(res.status).toBe(400);
      expect(stubs.get(h.sourceA).sendTextMessage).not.toHaveBeenCalled();
    });

    it.each(['vroom', '👍👍', '7'])('rejects tapback text %j that is not one emoji (#6855)', async (text) => {
      const res = await send({ text, channel: 1, replyId: 42, emoji: 1 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_INPUT');
      expect(stubs.get(h.sourceA).sendTextMessage).not.toHaveBeenCalled();
    });

    it('accepts a multi-part ZWJ emoji as one tapback (#6855)', async () => {
      const res = await send({ text: '🧑‍🧑‍🧒‍🧒', channel: 1, replyId: 42, emoji: 1 });
      expect(res.status).toBe(201);
    });

    it('rejects a tapback too long for one packet instead of splitting it', async () => {
      const res = await send({ text: 'x'.repeat(400), channel: 1, replyId: 42, emoji: 1 });
      expect(res.status).toBe(400);
      expect(stubs.get(h.sourceA).sendTextMessage).not.toHaveBeenCalled();
    });
  });
});
