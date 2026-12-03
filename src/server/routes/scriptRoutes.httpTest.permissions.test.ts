/**
 * POST /http/test access control (#6646 N23).
 *
 * The route fetches a LAN-reachable URL and echoes 500 bytes of the body, so a
 * read-only settings grant must not reach it. It needs settings:write, the
 * permission that saving an HTTP auto-responder trigger needs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import scriptRoutes from './scriptRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const { safeFetchMock } = vi.hoisted(() => ({ safeFetchMock: vi.fn() }));

vi.mock('../utils/ssrfGuard.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ssrfGuard.js')>()),
  safeFetch: safeFetchMock,
}));

describe('POST /http/test — access control', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    safeFetchMock.mockReset();
    safeFetchMock.mockResolvedValue(new Response('hello', { status: 200 }));
    harness = await createRouteTestApp({ mount: (app) => app.use('/api', scriptRoutes) });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  const body = { url: 'http://192.168.1.20/status' };

  it('rejects anonymous callers', async () => {
    const agent = await harness.loginAs(null);
    const res = await agent.post('/api/http/test').send(body);
    expect([401, 403]).toContain(res.status);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it('rejects a user with only settings:read', async () => {
    await harness.grant(harness.limited.id, 'settings', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post('/api/http/test').send(body);
    expect(res.status).toBe(403);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it('allows a user with settings:write', async () => {
    await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post('/api/http/test').send(body);
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('hello');
  });
});
