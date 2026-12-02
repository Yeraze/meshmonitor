/**
 * safeFetch redirect + DNS-rebind behaviour (#6645).
 *
 * A real HTTP server on 127.0.0.1 stands in for the target. DNS is mocked, so
 * the fake host names below resolve to whatever each test says, both for the
 * pre-flight check and for the connect-time lookup hook.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';
import { safeFetch, SsrfBlockedError, ResponseTooLargeError } from './ssrfGuard.js';

const mockedLookup = lookup as unknown as ReturnType<typeof vi.fn>;

let server: http.Server;
let port: number;

/** Fake DNS: every name resolves to loopback unless a test overrides it. */
function resolveAllTo(address: string, family = 4) {
  mockedLookup.mockImplementation(async () => [{ address, family }]);
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    switch (url.pathname) {
      case '/ok':
        res.end('ok');
        return;
      case '/echo-auth':
        res.end(req.headers.authorization ?? 'none');
        return;
      case '/echo-method':
        res.end(req.method);
        return;
      case '/redirect': {
        res.writeHead(Number(url.searchParams.get('status') ?? 302), { location: url.searchParams.get('to') ?? '/ok' });
        res.end();
        return;
      }
      case '/loop':
        res.writeHead(302, { location: '/loop' });
        res.end();
        return;
      case '/big':
        res.end('x'.repeat(5000));
        return;
      case '/gzip':
        res.writeHead(200, { 'content-encoding': 'gzip' });
        res.end(zlib.gzipSync('compressed hello'));
        return;
      case '/slow':
        setTimeout(() => res.end('late'), 2000);
        return;
      default:
        res.writeHead(404);
        res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  mockedLookup.mockReset();
  resolveAllTo('127.0.0.1');
});

const LOOPBACK_OK = { allowLoopback: true };

describe('safeFetch (#6645)', () => {
  it('fetches through the checked lookup hook', async () => {
    const res = await safeFetch(`http://tiles.test:${port}/ok`, {}, LOOPBACK_OK);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('blocks a DNS rebind: the connect-time lookup is checked too', async () => {
    // The pre-flight check sees a public address, the connect sees loopback.
    mockedLookup
      .mockResolvedValueOnce([{ address: '203.0.113.5', family: 4 }])
      .mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(safeFetch(`http://rebind.test:${port}/ok`)).rejects.toMatchObject({
      name: 'SsrfBlockedError',
      reason: 'loopback',
    });
  });

  it('re-checks every redirect target (metadata)', async () => {
    const to = encodeURIComponent('http://169.254.169.254/latest/meta-data/');
    await expect(
      safeFetch(`http://127.0.0.1:${port}/redirect?to=${to}`, {}, LOOPBACK_OK),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('re-checks redirect targets with the caller\'s strict option', async () => {
    const to = encodeURIComponent('http://10.1.2.3/admin');
    await expect(
      safeFetch(`http://127.0.0.1:${port}/redirect?to=${to}`, {}, { strict: true, allowLoopback: true }),
    ).rejects.toMatchObject({ reason: 'private' });
  });

  it('re-checks a redirect to a host name that resolves to a private address', async () => {
    mockedLookup.mockImplementation(async (host: string) =>
      host === 'intranet.test' ? [{ address: '192.168.1.10', family: 4 }] : [{ address: '127.0.0.1', family: 4 }],
    );
    const to = encodeURIComponent('http://intranet.test/');
    await expect(
      safeFetch(`http://tiles.test:${port}/redirect?to=${to}`, {}, { strict: true, allowLoopback: true }),
    ).rejects.toMatchObject({ reason: 'private' });
  });

  it('still follows a legitimate redirect', async () => {
    const to = encodeURIComponent(`http://other.test:${port}/ok`);
    const res = await safeFetch(`http://tiles.test:${port}/redirect?to=${to}`, {}, LOOPBACK_OK);
    expect(await res.text()).toBe('ok');
  });

  it('returns the 3xx untouched with redirect: manual', async () => {
    const res = await safeFetch(`http://tiles.test:${port}/redirect?to=/ok`, { redirect: 'manual' }, LOOPBACK_OK);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/ok');
  });

  it('throws on a redirect with redirect: error', async () => {
    await expect(
      safeFetch(`http://tiles.test:${port}/redirect?to=/ok`, { redirect: 'error' }, LOOPBACK_OK),
    ).rejects.toThrow(/redirect/);
  });

  it('stops after maxRedirects hops', async () => {
    await expect(
      safeFetch(`http://tiles.test:${port}/loop`, {}, { ...LOOPBACK_OK, maxRedirects: 3 }),
    ).rejects.toThrow(/more than 3 redirects/);
  });

  it('turns POST into GET on a 303', async () => {
    const res = await safeFetch(
      `http://tiles.test:${port}/redirect?status=303&to=/echo-method`,
      { method: 'POST', body: 'a=1' },
      LOOPBACK_OK,
    );
    expect(await res.text()).toBe('GET');
  });

  it('drops Authorization on a cross-origin redirect but keeps it same-origin', async () => {
    const cross = encodeURIComponent(`http://other.test:${port}/echo-auth`);
    const crossRes = await safeFetch(
      `http://tiles.test:${port}/redirect?to=${cross}`,
      { headers: { Authorization: 'Bearer secret' } },
      LOOPBACK_OK,
    );
    expect(await crossRes.text()).toBe('none');

    const sameRes = await safeFetch(
      `http://tiles.test:${port}/redirect?to=/echo-auth`,
      { headers: { Authorization: 'Bearer secret' } },
      LOOPBACK_OK,
    );
    expect(await sameRes.text()).toBe('Bearer secret');
  });

  it('caps the response body', async () => {
    const res = await safeFetch(`http://tiles.test:${port}/big`, {}, { ...LOOPBACK_OK, maxResponseBytes: 1000 });
    await expect(res.text()).rejects.toBeInstanceOf(ResponseTooLargeError);
  });

  it('decodes a gzip body', async () => {
    const res = await safeFetch(`http://tiles.test:${port}/gzip`, {}, LOOPBACK_OK);
    expect(await res.text()).toBe('compressed hello');
  });

  it('rejects with AbortError when the signal fires', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    await expect(
      safeFetch(`http://tiles.test:${port}/slow`, { signal: controller.signal }, LOOPBACK_OK),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('still blocks loopback by default', async () => {
    await expect(safeFetch(`http://127.0.0.1:${port}/ok`)).rejects.toMatchObject({ reason: 'loopback' });
  });
});
