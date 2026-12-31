/**
 * OIDC flow cookie (#7010)
 *
 * Holds the state, PKCE code verifier and nonce between `/oidc/login` and
 * `/oidc/callback`. They used to live in the session, but any response sent
 * for an older session replaces the session cookie, and the callback then
 * arrived without them. Nothing else ever sets this cookie, so no other
 * request in flight can disturb a login that has started.
 *
 * The value is sealed (AES-256-GCM, key derived from SESSION_SECRET): the
 * browser can neither read the code verifier nor change any of it.
 */
import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import { getEnvironmentConfig } from '../config/environment.js';

/** How long the user has to finish signing in at the identity provider. */
export const OIDC_FLOW_MAX_AGE_MS = 60 * 60 * 1000;

const KDF_INFO = 'oidc-flow-cookie-aead-v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface OidcFlow {
  state: string;
  codeVerifier: string;
  nonce: string;
}

/**
 * Derived from the session cookie name, so instances that share a host name
 * stay apart. Must not contain that name: `/auth/status` and `requireAuth`
 * look for it as a substring of the Cookie header.
 */
export function oidcFlowCookieName(): string {
  const suffix = crypto.createHash('sha256').update(getEnvironmentConfig().sessionCookieName).digest('hex').slice(0, 8);
  return `meshmonitor.oidc.${suffix}`;
}

function sealingKey(): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', getEnvironmentConfig().sessionSecret, Buffer.alloc(32), KDF_INFO, 32),
  );
}

function cookieOptions(): CookieOptions {
  const env = getEnvironmentConfig();
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    // The callback is a navigation from the identity provider's site, and a
    // 'strict' cookie is not sent with one.
    sameSite: env.cookieSameSite === 'none' ? 'none' : 'lax',
    path: '/',
  };
}

export function setOidcFlowCookie(res: Response, flow: OidcFlow): void {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', sealingKey(), iv, { authTagLength: TAG_BYTES });
  const plain = JSON.stringify({ ...flow, expiresAt: Date.now() + OIDC_FLOW_MAX_AGE_MS });
  const sealed = Buffer.concat([iv, cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  res.cookie(oidcFlowCookieName(), sealed.toString('base64url'), {
    ...cookieOptions(),
    maxAge: OIDC_FLOW_MAX_AGE_MS,
  });
}

/** The login in progress, or null when the cookie is missing, altered or expired. */
export function readOidcFlowCookie(req: Request): OidcFlow | null {
  const prefix = `${oidcFlowCookieName()}=`;
  const value = req.headers.cookie
    ?.split(';')
    .map(part => part.trim())
    .find(part => part.startsWith(prefix))
    ?.slice(prefix.length);
  if (!value) return null;

  try {
    const sealed = Buffer.from(value, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', sealingKey(), sealed.subarray(0, IV_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    const plain = Buffer.concat([decipher.update(sealed.subarray(IV_BYTES, -TAG_BYTES)), decipher.final()]);
    const { state, codeVerifier, nonce, expiresAt } = JSON.parse(plain.toString('utf8'));
    if (!state || !codeVerifier || !nonce || !(expiresAt > Date.now())) return null;
    return { state, codeVerifier, nonce };
  } catch {
    // Altered, truncated, or sealed under another SESSION_SECRET.
    return null;
  }
}

export function clearOidcFlowCookie(res: Response): void {
  res.clearCookie(oidcFlowCookieName(), cookieOptions());
}
