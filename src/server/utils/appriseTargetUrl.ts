/**
 * Checks for per-user Apprise target URLs (#6646 N46).
 *
 * The bundled Apprise API server delivers to these URLs from inside the
 * MeshMonitor container, so a user-supplied `json://127.0.0.1:3001/...` would
 * make it call MeshMonitor's own loopback API, and `json://169.254.169.254/`
 * the cloud metadata service. Apprise has 100+ schemes and most put a token,
 * not a host, where a URL has its host (`tgram://<bot token>/<chat id>`), so:
 *
 *  - the generic web schemes (json/xml/form and apprise forwarding), which send
 *    to whatever host they name, get the full host check, DNS included;
 *  - every other scheme gets the check only when its host part is an IP
 *    literal or `localhost`, which can only mean a network address.
 *
 * LAN addresses stay allowed (self-hosted ntfy/Gotify/webhooks are common);
 * loopback, link-local, metadata and reserved ranges are refused. Apprise opens
 * its own connections, so this is a save-time check: it cannot pin the address.
 */
import { isIP } from 'node:net';
import { assertSafeHost, SsrfBlockedError } from './ssrfGuard.js';

const GENERIC_HOST_SCHEMES = new Set([
  'json', 'jsons', 'xml', 'xmls', 'form', 'forms', 'apprise', 'apprises',
]);

const BANNED_SCHEMES = new Set(['file']);

function hostOf(authority: string): string {
  const at = authority.lastIndexOf('@');
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  if (hostPort.startsWith('[')) {
    const end = hostPort.indexOf(']');
    return end > 0 ? hostPort.slice(1, end) : '';
  }
  return hostPort.split(':')[0];
}

/** Throws SsrfBlockedError when an Apprise target URL points somewhere it must not. */
export async function assertSafeAppriseTargetUrl(raw: string): Promise<void> {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(raw.trim());
  if (!match) {
    throw new SsrfBlockedError('Not an Apprise URL', 'invalid_url');
  }
  const scheme = match[1].toLowerCase();
  if (BANNED_SCHEMES.has(scheme)) {
    throw new SsrfBlockedError(`Scheme ${scheme} not allowed`, 'bad_protocol');
  }

  let host: string;
  try {
    host = decodeURIComponent(hostOf(match[2]));
  } catch {
    throw new SsrfBlockedError('Invalid Apprise URL host', 'invalid_url');
  }
  const generic = GENERIC_HOST_SCHEMES.has(scheme);
  if (!host) {
    if (generic) throw new SsrfBlockedError('URL has no host', 'no_host');
    return;
  }
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    throw new SsrfBlockedError('Loopback target blocked', 'loopback');
  }
  if (generic || isIP(host)) {
    await assertSafeHost(host, { strict: false });
  }
}
