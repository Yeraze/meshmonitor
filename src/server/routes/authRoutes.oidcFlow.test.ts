/**
 * OIDC login survives a replaced session cookie (#7010).
 *
 * The state, code verifier and nonce used to live in the session, so a late
 * response for an older session (which sets that session's cookie) lost them
 * and the callback answered "Invalid session state".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

const mocks = vi.hoisted(() => ({ handleOIDCCallback: vi.fn() }));

vi.mock('../auth/oidcAuth.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../auth/oidcAuth.js')>()),
  isOIDCEnabled: () => true,
  generateAuthorizationUrl: async (_redirect: string, state: string, verifier: string, nonce: string) =>
    `https://idp.example.com/auth?${new URLSearchParams({ state, verifier, nonce })}`,
  handleOIDCCallback: mocks.handleOIDCCallback,
}));

import authRoutes from './authRoutes.js';
import { OIDC_FLOW_MAX_AGE_MS, oidcFlowCookieName } from '../auth/oidcFlowCookie.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const CALLBACK = '/api/auth/oidc/callback?code=c&state=s';

function cookieFrom(res: request.Response, name: string): string | undefined {
  const all = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
  return all.find(c => c.startsWith(`${name}=`));
}
const pair = (setCookie: string) => setCookie.split(';')[0];

describe('OIDC login flow cookie (#7010)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: app => app.use('/api/auth', authRoutes) });
    mocks.handleOIDCCallback.mockReset().mockResolvedValue({ ...harness.limited });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await harness.cleanup();
  });

  async function startLogin() {
    const res = await request(harness.app).get('/api/auth/oidc/login').expect(200);
    const setCookie = cookieFrom(res, oidcFlowCookieName())!;
    const sent = Object.fromEntries(new URL(res.body.authUrl).searchParams);
    return { setCookie, sent };
  }

  it('completes when the session cookie was replaced after the login started', async () => {
    const { setCookie, sent } = await startLogin();
    const other = await request(harness.app).post('/__test__/login').send({});
    const otherSession = cookieFrom(other, 'meshmonitor.sid');

    const res = await request(harness.app)
      .get(CALLBACK)
      .set('Cookie', [otherSession ? pair(otherSession) : 'meshmonitor.sid=s%3Astale.sig', pair(setCookie)].join('; '));

    expect(res.status).toBe(302);
    expect(mocks.handleOIDCCallback).toHaveBeenCalledWith(expect.any(URL), sent.state, sent.verifier, sent.nonce);
    expect(cookieFrom(res, oidcFlowCookieName())).toMatch(/Expires=Thu, 01 Jan 1970/);

    const status = await request(harness.app)
      .get('/api/auth/status')
      .set('Cookie', pair(cookieFrom(res, 'meshmonitor.sid')!));
    expect(status.body.user.username).toBe(harness.limited.username);
  });

  it('seals the values in an HttpOnly, SameSite=Lax cookie', async () => {
    const { setCookie, sent } = await startLogin();
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    const raw = Buffer.from(pair(setCookie).split('=')[1], 'base64url').toString('latin1');
    expect(raw).not.toContain(sent.verifier);
    // /auth/status and requireAuth look for the session cookie by substring.
    expect(setCookie).not.toContain('meshmonitor.sid');
  });

  it('refuses a missing, altered or truncated cookie', async () => {
    const { setCookie } = await startLogin();
    const [name, value] = pair(setCookie).split('=');
    const altered = (value[20] === 'A' ? 'B' : 'A');
    const bad = [
      'x=y',
      `${name}=${value.slice(0, 20)}${altered}${value.slice(21)}`,
      `${name}=${value.slice(0, 10)}`,
    ];
    for (const cookie of bad) {
      const res = await request(harness.app).get(CALLBACK).set('Cookie', cookie);
      expect(res.status).toBe(400);
      expect(res.text).toBe('Invalid session state');
    }
    expect(mocks.handleOIDCCallback).not.toHaveBeenCalled();
  });

  it('refuses an expired login even if the browser still sends the cookie', async () => {
    const { setCookie } = await startLogin();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + OIDC_FLOW_MAX_AGE_MS + 1000 });
    const res = await request(harness.app).get(CALLBACK).set('Cookie', pair(setCookie));
    expect(res.status).toBe(400);
  });
});
