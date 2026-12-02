/**
 * SSRF guard utilities.
 *
 * Defense-in-depth wrapper around `fetch` that resolves the target host and rejects
 * requests pointed at ranges that should never be reachable from outbound HTTP
 * (cloud metadata services, loopback, link-local, multicast, broadcast, IPv6-mapped
 * loopback / link-local) — and optionally rejects RFC1918 private ranges.
 *
 * Two modes:
 *   - `strict: true`  — also blocks RFC1918 private networks (10/8, 172.16/12, 192.168/16)
 *                       and IPv6 ULA (fc00::/7). Use for endpoints that must only hit
 *                       public internet URLs (e.g. link previews).
 *   - `strict: false` — allows RFC1918 / ULA so admin-configured LAN targets
 *                       (self-hosted tile servers, internal webhooks) still work.
 *                       Still blocks metadata/loopback/link-local.
 *
 * `safeFetch` closes the two gaps a check-then-fetch leaves open (#6645):
 *   - Redirects are followed by hand (at most `maxRedirects` hops), and every
 *     `Location` goes through `assertSafeUrl` with the same options before it is
 *     requested. Global `fetch` would follow up to 20 hops with no check at all.
 *   - The socket connects to an address that passed the check. The request's
 *     DNS `lookup` hook resolves the host, classifies every address and hands
 *     only checked addresses to the socket, so a DNS rebind between the check
 *     and the connect cannot swap in a blocked address.
 * It also caps the response body (`maxResponseBytes`).
 *
 * `assertSafeUrl` / `assertSafeHost` on their own still only check: a caller
 * that connects afterwards must connect to the address they returned.
 */

import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { Readable, Transform, type TransformCallback } from 'node:stream';

const BLOCKED_HOSTS = new Set([
  '169.254.169.254', // AWS / GCP / Azure / DO instance metadata
  'metadata.google.internal',
  'metadata.goog',
]);

// IPs that are always blocked regardless of allow* flags. Cloud metadata services
// live on link-local IPs but must never be reachable from outbound HTTP, even
// when link-local as a range is otherwise permitted.
const ALWAYS_BLOCKED_IPS = new Set([
  '169.254.169.254',
  'fd00:ec2::254', // AWS IPv6 metadata
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const x = Number(p);
    if (!Number.isInteger(x) || x < 0 || x > 255) return null;
    n = (n << 8) + x;
  }
  return n >>> 0;
}

function inCidrV4(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const rangeInt = ipv4ToInt(range);
  const ipInt = ipv4ToInt(ip);
  if (rangeInt === null || ipInt === null) return false;
  const bits = Number(bitsStr);
  if (bits === 0) return true;
  const mask = (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (rangeInt & mask);
}

function classifyIPv4(ip: string): {
  loopback: boolean;
  linkLocal: boolean;
  private: boolean;
  multicast: boolean;
  broadcast: boolean;
  reserved: boolean;
} {
  return {
    loopback: inCidrV4(ip, '127.0.0.0/8'),
    linkLocal: inCidrV4(ip, '169.254.0.0/16'),
    private:
      inCidrV4(ip, '10.0.0.0/8') ||
      inCidrV4(ip, '172.16.0.0/12') ||
      inCidrV4(ip, '192.168.0.0/16'),
    multicast: inCidrV4(ip, '224.0.0.0/4'),
    broadcast: ip === '255.255.255.255',
    reserved:
      inCidrV4(ip, '0.0.0.0/8') ||
      inCidrV4(ip, '100.64.0.0/10') || // CGNAT
      inCidrV4(ip, '240.0.0.0/4'),
  };
}

/**
 * Extract the embedded IPv4 address from an IPv4-mapped IPv6 address, in BOTH
 * representations, or null if `ip` is not IPv4-mapped.
 *
 * The WHATWG URL parser (and Node's `net`/`dns` layers) normalize every
 * IPv4-mapped form to the hex-group representation — `::ffff:127.0.0.1` becomes
 * `::ffff:7f00:1` — before this guard ever sees the address. A regex that only
 * matched the dotted-decimal form was therefore dead code at runtime, letting
 * `http://[::ffff:7f00:1]/` (loopback) and `http://[::ffff:a9fe:a9fe]/`
 * (169.254.169.254 / cloud metadata) slip past classification entirely
 * (SSRF-01, issue #6060). Normalizing both forms here closes that bypass for
 * every caller of the guard.
 */
function ipv4FromMappedV6(ip: string): string | null {
  const lower = ip.toLowerCase();
  // Dotted-decimal form: ::ffff:127.0.0.1
  const dotted = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1];
  // Hex-group form: ::ffff:7f00:1 (what the URL/DNS layers actually emit).
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function classifyIPv6(ip: string): {
  loopback: boolean;
  linkLocal: boolean;
  private: boolean;
  multicast: boolean;
  reserved: boolean;
} {
  const lower = ip.toLowerCase();
  // Normalize IPv4-mapped (both ::ffff:127.0.0.1 and ::ffff:7f00:1) to the v4
  // portion and classify as IPv4.
  const mappedV4 = ipv4FromMappedV6(lower);
  if (mappedV4) {
    const v4 = classifyIPv4(mappedV4);
    return {
      loopback: v4.loopback,
      linkLocal: v4.linkLocal,
      private: v4.private,
      multicast: v4.multicast,
      reserved: v4.reserved || v4.broadcast,
    };
  }
  return {
    loopback: lower === '::1',
    linkLocal: lower.startsWith('fe80:') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb'),
    private: lower.startsWith('fc') || lower.startsWith('fd'), // fc00::/7 ULA
    multicast: lower.startsWith('ff'),
    reserved: lower === '::' || lower.startsWith('2001:db8:'),
  };
}

export interface SsrfCheckOptions {
  /** Allowed URL protocols. Defaults to ['http:', 'https:']. */
  protocols?: string[];
  /** When true, also rejects RFC1918 private ranges and IPv6 ULA. */
  strict?: boolean;
  /**
   * When true, permit loopback (127.0.0.0/8, ::1) targets. Used by features
   * whose legitimate default IS loopback — the bundled Apprise API server lives
   * on `http://localhost:8000` inside the Docker image, and a self-hosted
   * translation backend may run on the same host. Link-local, cloud-metadata,
   * multicast, broadcast and reserved ranges are still blocked regardless.
   */
  allowLoopback?: boolean;
}

export class SsrfBlockedError extends Error {
  constructor(message: string, public readonly reason: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

/**
 * Parse and validate a URL for SSRF safety.
 * Resolves the hostname and classifies the resulting IP. Throws SsrfBlockedError
 * if the destination is disallowed.
 *
 * Returns the parsed URL on success.
 */
export async function assertSafeUrl(
  rawUrl: string,
  opts: SsrfCheckOptions = {}
): Promise<URL> {
  const protocols = opts.protocols ?? ['http:', 'https:'];

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError('Invalid URL', 'invalid_url');
  }

  if (!protocols.includes(parsed.protocol)) {
    throw new SsrfBlockedError(
      `Protocol ${parsed.protocol} not allowed`,
      'bad_protocol'
    );
  }

  const host = parsed.hostname;
  if (!host) {
    throw new SsrfBlockedError('URL has no host', 'no_host');
  }

  await assertSafeHost(host, opts);

  return parsed;
}

/**
 * Resolve a bare host (hostname or IP literal, with or without IPv6 brackets)
 * and reject it if it points at a disallowed range. Throws SsrfBlockedError on
 * a block; resolves to the classified IP list on success.
 *
 * Shared by `assertSafeUrl` and by callers that only have a host/port pair
 * (e.g. the MeshCore TCP connect endpoint, which opens a raw socket rather than
 * an HTTP fetch).
 */
export async function assertSafeHost(
  rawHost: string,
  opts: SsrfCheckOptions = {}
): Promise<Array<{ address: string; family: number }>> {
  // URL.hostname keeps brackets for IPv6 literals (e.g. "[::1]"). Strip them
  // before passing to isIP() and for downstream comparisons.
  const host = rawHost.startsWith('[') && rawHost.endsWith(']')
    ? rawHost.slice(1, -1)
    : rawHost;

  if (!host) {
    throw new SsrfBlockedError('Host is empty', 'no_host');
  }

  if (BLOCKED_HOSTS.has(host.toLowerCase())) {
    throw new SsrfBlockedError('Target host is blocked', 'blocked_host');
  }

  // If host is already an IP literal, classify directly; otherwise resolve DNS.
  const literalIpFamily = isIP(host);
  let resolved: Array<{ address: string; family: number }>;
  if (literalIpFamily) {
    resolved = [{ address: host, family: literalIpFamily }];
  } else {
    try {
      resolved = await lookup(host, { all: true });
    } catch (err) {
      throw new SsrfBlockedError(
        `DNS lookup failed for ${host}`,
        'dns_failed'
      );
    }
  }

  assertSafeAddresses(resolved, opts);
  return resolved;
}

/**
 * Classify already-resolved addresses and throw SsrfBlockedError if any of
 * them is disallowed. Split out of `assertSafeHost` so the connect-time DNS
 * hook in `safeFetch` applies exactly the same rules.
 */
function assertSafeAddresses(
  resolved: ReadonlyArray<{ address: string; family: number }>,
  opts: SsrfCheckOptions,
): void {
  const strict = opts.strict ?? false;
  const allowLoopback = opts.allowLoopback ?? false;

  for (const { address, family } of resolved) {
    // Normalize an IPv4-mapped IPv6 literal (either textual form) to the v4
    // address before the always-blocked check so the hex-group cloud-metadata
    // form (::ffff:a9fe:a9fe) can never slip past it (SSRF-01, issue #6060).
    const normalized = ipv4FromMappedV6(address) ?? address;
    if (ALWAYS_BLOCKED_IPS.has(normalized.toLowerCase())) {
      throw new SsrfBlockedError('Cloud metadata target blocked', 'metadata');
    }
    if (family === 4) {
      const c = classifyIPv4(address);
      if (c.loopback && !allowLoopback) throw new SsrfBlockedError('Loopback target blocked', 'loopback');
      if (c.linkLocal) throw new SsrfBlockedError('Link-local target blocked', 'link_local');
      if (c.multicast) throw new SsrfBlockedError('Multicast target blocked', 'multicast');
      if (c.broadcast) throw new SsrfBlockedError('Broadcast target blocked', 'broadcast');
      if (c.reserved) throw new SsrfBlockedError('Reserved-range target blocked', 'reserved');
      if (strict && c.private) {
        throw new SsrfBlockedError('Private-network target blocked', 'private');
      }
    } else if (family === 6) {
      const c = classifyIPv6(address);
      if (c.loopback && !allowLoopback) throw new SsrfBlockedError('Loopback target blocked', 'loopback');
      if (c.linkLocal) throw new SsrfBlockedError('Link-local target blocked', 'link_local');
      if (c.multicast) throw new SsrfBlockedError('Multicast target blocked', 'multicast');
      if (c.reserved) throw new SsrfBlockedError('Reserved-range target blocked', 'reserved');
      if (strict && c.private) {
        throw new SsrfBlockedError('Private-network target blocked', 'private');
      }
    }
  }
}

/** Options for `safeFetch`: the SSRF rules plus redirect and size limits. */
export interface SafeFetchOptions extends SsrfCheckOptions {
  /** Redirect hops to follow (each one re-checked). Defaults to 5. */
  maxRedirects?: number;
  /** Largest response body to read, in bytes. Defaults to 32 MiB. Reading a
   *  bigger body rejects with `ResponseTooLargeError`. */
  maxResponseBytes?: number;
}

export const SAFE_FETCH_DEFAULT_MAX_REDIRECTS = 5;
export const SAFE_FETCH_DEFAULT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export class ResponseTooLargeError extends Error {
  constructor(public readonly limit: number) {
    super(`Response body exceeds ${limit} bytes`);
    this.name = 'ResponseTooLargeError';
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * A DNS `lookup` hook for http.request / net.connect / an https.Agent:
 * resolves the host, runs the same classification as `assertSafeHost`, and
 * only then gives the addresses to the socket. The socket can therefore only
 * ever connect to a checked address, which is what closes the DNS-rebind
 * window (#6645). IP-literal hosts skip `lookup` in Node, so check those with
 * `assertSafeUrl` / `assertSafeHost` first.
 */
export function createCheckedLookup(opts: SsrfCheckOptions): LookupFunction {
  const checked = (
    hostname: string,
    options: { family?: number | string; all?: boolean } | undefined,
    callback: (err: Error | null, address?: unknown, family?: number) => void,
  ): void => {
    const rawFamily = options?.family;
    const family = rawFamily === 'IPv4' ? 4 : rawFamily === 'IPv6' ? 6 : Number(rawFamily ?? 0) || 0;
    lookup(hostname, { all: true, family })
      .then((addresses) => {
        if (addresses.length === 0) {
          throw new SsrfBlockedError(`DNS lookup failed for ${hostname}`, 'dns_failed');
        }
        assertSafeAddresses(addresses, opts);
        if (options?.all) {
          callback(null, addresses);
        } else {
          callback(null, addresses[0].address, addresses[0].family);
        }
      })
      .catch((err: unknown) => {
        callback(err instanceof Error ? err : new Error(String(err)));
      });
  };
  return checked as unknown as LookupFunction;
}

/** Fails the stream once more than `limit` bytes have passed through. */
class ByteLimit extends Transform {
  private seen = 0;
  constructor(private readonly limit: number) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    this.seen += chunk.length;
    if (this.seen > this.limit) {
      cb(new ResponseTooLargeError(this.limit));
      return;
    }
    cb(null, chunk);
  }
}

function encodeBody(body: RequestInit['body'], headers: Headers): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') {
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
    return Buffer.from(body, 'utf-8');
  }
  if (body instanceof URLSearchParams) {
    if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    return Buffer.from(body.toString(), 'utf-8');
  }
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError('safeFetch: unsupported request body type');
}

function requestOnce(
  url: URL,
  method: string,
  headers: Headers,
  body: Buffer | undefined,
  signal: AbortSignal | undefined,
  opts: SsrfCheckOptions,
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const outgoing: Record<string, string> = {};
    headers.forEach((value, key) => {
      outgoing[key] = value;
    });
    if (body) outgoing['content-length'] = String(body.length);

    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, {
      method,
      headers: outgoing,
      signal,
      // No pooled sockets: a socket opened under one set of options must never
      // serve a request checked under another.
      agent: false,
      lookup: createCheckedLookup(opts),
    });
    req.once('response', resolve);
    req.once('error', reject);
    req.end(body);
  });
}

function toWebResponse(res: http.IncomingMessage, method: string, maxResponseBytes: number): Response {
  const status = res.statusCode ?? 0;
  if (status < 200 || status > 599) {
    res.resume();
    throw new TypeError(`safeFetch: unsupported HTTP status ${status}`);
  }

  const headers = new Headers();
  for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
    try {
      headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
    } catch {
      // A header the Fetch API refuses: drop it rather than fail the request.
    }
  }

  if (NULL_BODY_STATUSES.has(status) || method === 'HEAD') {
    res.resume();
    return new Response(null, { status, statusText: res.statusMessage, headers });
  }

  let stream: Readable = res;
  const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase().trim();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip' ? zlib.createGunzip()
      : encoding === 'deflate' ? zlib.createInflate()
        : encoding === 'br' ? zlib.createBrotliDecompress()
          : null;
  if (decoder) {
    res.once('error', (err) => decoder.destroy(err));
    stream = res.pipe(decoder);
    headers.delete('content-encoding');
    headers.delete('content-length');
  }
  const limiter = new ByteLimit(maxResponseBytes);
  stream.once('error', (err) => limiter.destroy(err));
  limiter.once('error', () => res.destroy());
  stream.pipe(limiter);

  return new Response(Readable.toWeb(limiter) as unknown as ReadableStream<Uint8Array>, {
    status,
    statusText: res.statusMessage,
    headers,
  });
}

/**
 * SSRF-guarded replacement for `fetch` (#6645).
 *
 * - Checks the URL with `assertSafeUrl` before every hop, including each
 *   redirect target, with the same `opts`.
 * - Connects only to addresses that passed the check (`createCheckedLookup`).
 * - Follows at most `maxRedirects` redirects. `init.redirect` keeps its fetch
 *   meaning: `'follow'` (default), `'manual'` (return the 3xx) or `'error'`.
 * - Caps the body at `maxResponseBytes`.
 *
 * Request bodies may be a string, URLSearchParams, ArrayBuffer or typed array.
 * The returned Response has an empty `url`; no server code reads it.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {}
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? SAFE_FETCH_DEFAULT_MAX_REDIRECTS;
  const maxResponseBytes = opts.maxResponseBytes ?? SAFE_FETCH_DEFAULT_MAX_RESPONSE_BYTES;
  const redirectMode = init.redirect ?? 'follow';
  const signal = init.signal ?? undefined;

  let method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (!headers.has('accept')) headers.set('accept', '*/*');
  if (!headers.has('user-agent')) headers.set('user-agent', 'MeshMonitor');
  headers.set('accept-encoding', 'gzip, deflate, br');
  let body = encodeBody(init.body, headers);

  let current = rawUrl;
  for (let hop = 0; ; hop++) {
    signal?.throwIfAborted();
    const url = await assertSafeUrl(current, opts);
    const res = await requestOnce(url, method, headers, body, signal, opts);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;

    if (!REDIRECT_STATUSES.has(status) || !location || redirectMode === 'manual') {
      return toWebResponse(res, method, maxResponseBytes);
    }

    res.resume();
    if (redirectMode === 'error') {
      throw new TypeError(`safeFetch: redirect refused (redirect: 'error')`);
    }
    if (hop >= maxRedirects) {
      throw new TypeError(`safeFetch: more than ${maxRedirects} redirects`);
    }

    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw new TypeError('safeFetch: invalid redirect location');
    }

    // Fetch's method rewrite: 303 turns anything but HEAD into GET; 301/302
    // turn POST into GET. 307/308 keep the method and body.
    if ((status === 303 && method !== 'GET' && method !== 'HEAD') ||
        ((status === 301 || status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
      headers.delete('content-type');
    }
    // Never carry credentials to another origin.
    if (next.origin !== url.origin) {
      headers.delete('authorization');
      headers.delete('cookie');
      headers.delete('proxy-authorization');
    }
    current = next.href;
  }
}
