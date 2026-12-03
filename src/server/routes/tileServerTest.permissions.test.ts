/**
 * Tile-server test/autodetect access control (#6646 N24).
 *
 * Both routes make the server fetch a URL or open a TCP socket for the caller.
 * They used to run for anonymous callers; they now need `settings:write`, the
 * permission that saving a custom tileset already needs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import tileServerRoutes, { isAutodetectPortAllowed } from './tileServerTest.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const { safeFetchMock, assertSafeHostMock } = vi.hoisted(() => ({
  safeFetchMock: vi.fn(),
  assertSafeHostMock: vi.fn(),
}));

vi.mock('../utils/ssrfGuard.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ssrfGuard.js')>()),
  safeFetch: safeFetchMock,
  assertSafeHost: assertSafeHostMock,
}));

describe('tile-server routes — access control', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    safeFetchMock.mockReset();
    safeFetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    assertSafeHostMock.mockReset();
    harness = await createRouteTestApp({
      mount: (app) => app.use('/api/tile-server', tileServerRoutes),
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  const body = { url: 'http://tiles.example.com/{z}/{x}/{y}.png' };

  it('rejects anonymous callers on /test without fetching', async () => {
    const agent = await harness.loginAs(null);
    const res = await agent.post('/api/tile-server/test').send(body);
    expect(res.status).toBe(401);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it('rejects anonymous callers on /autodetect without resolving', async () => {
    const agent = await harness.loginAs(null);
    const res = await agent.post('/api/tile-server/autodetect').send({ baseUrl: 'tiles.example.com:8080' });
    expect(res.status).toBe(401);
    expect(assertSafeHostMock).not.toHaveBeenCalled();
  });

  it('rejects a user with only settings:read', async () => {
    await harness.grant(harness.limited.id, 'settings', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post('/api/tile-server/test').send(body);
    expect(res.status).toBe(403);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it('allows a user with settings:write', async () => {
    await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post('/api/tile-server/test').send(body);
    expect(res.status).toBe(200);
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows an admin', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/api/tile-server/test').send(body);
    expect(res.status).toBe(200);
  });

  it('refuses to autodetect on a privileged non-web port', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/api/tile-server/autodetect').send({ baseUrl: 'tiles.example.com:22' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.errors.join(' ')).toMatch(/Port not allowed/);
    expect(assertSafeHostMock).not.toHaveBeenCalled();
  });
});

describe('isAutodetectPortAllowed', () => {
  it('allows web defaults and unprivileged ports', () => {
    for (const p of [80, 443, 1024, 8080, 65535]) expect(isAutodetectPortAllowed(p)).toBe(true);
  });
  it('blocks other privileged ports and junk', () => {
    for (const p of [0, 22, 25, 53, 445, 1023, 65536, NaN]) expect(isAutodetectPortAllowed(p)).toBe(false);
  });
});
