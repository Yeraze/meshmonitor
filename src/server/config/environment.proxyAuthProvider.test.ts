/**
 * PROXY_AUTH_PROVIDER parsing (#6652).
 *
 * Unset must stay 'auto' (today's behaviour, so existing proxy deployments keep
 * working); a known value pins one header family; anything else falls back to
 * 'auto' with a warning, like every other enum setting.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { resetEnvironmentConfig, getEnvironmentConfig } from './environment.js';

describe('PROXY_AUTH_PROVIDER', () => {
  const original = process.env.PROXY_AUTH_PROVIDER;

  afterEach(() => {
    if (original !== undefined) process.env.PROXY_AUTH_PROVIDER = original;
    else delete process.env.PROXY_AUTH_PROVIDER;
    resetEnvironmentConfig();
  });

  const read = (value: string | undefined) => {
    if (value === undefined) delete process.env.PROXY_AUTH_PROVIDER;
    else process.env.PROXY_AUTH_PROVIDER = value;
    resetEnvironmentConfig();
    const c = getEnvironmentConfig();
    return { value: c.proxyAuthProvider, provided: c.proxyAuthProviderProvided };
  };

  it('defaults to auto', () => {
    expect(read(undefined)).toEqual({ value: 'auto', provided: false });
  });

  it.each(['cloudflare', 'oauth2-proxy', 'generic', 'auto'] as const)('accepts %s', v => {
    expect(read(v)).toEqual({ value: v, provided: true });
  });

  it('ignores case and surrounding spaces', () => {
    expect(read('  OAuth2-Proxy ').value).toBe('oauth2-proxy');
  });

  it('falls back to auto on an unknown value', () => {
    expect(read('traefik')).toEqual({ value: 'auto', provided: false });
  });
});
