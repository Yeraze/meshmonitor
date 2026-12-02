/**
 * OIDC first-login account linking (#6652).
 *
 * A first-time OIDC login (no account with that `sub`) may take over an
 * existing local account only by an email the IdP marks verified, and never a
 * local admin. preferred_username and unverified email are user-editable on
 * many IdPs, so linking on them handed local accounts (and admin) to anyone.
 * The first-OIDC-user-is-admin bootstrap (#2749) is unchanged.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

let claims: Record<string, unknown> = {};

vi.mock('openid-client', () => ({
  discovery: vi.fn().mockResolvedValue({}),
  ClientSecretPost: vi.fn(),
  authorizationCodeGrant: vi.fn(async () => ({ claims: () => claims })),
}));

vi.mock('../config/environment.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../config/environment.js')>();
  return {
    ...actual,
    getEnvironmentConfig: () => ({
      ...actual.getEnvironmentConfig(),
      oidcEnabled: true,
      oidcIssuer: 'https://idp.example.com',
      oidcClientId: 'client',
      oidcClientSecret: 'secret',
      oidcAutoCreateUsers: true,
      oidcGroupsClaim: 'groups',
      oidcAdminGroups: [],
      oidcAllowedGroups: [],
    }),
  };
});

import databaseService from '../../services/database.js';
import { initializeOIDC, handleOIDCCallback } from './oidcAuth.js';

let n = 0;
const uniq = (s: string) => `${s}-${Date.now()}-${++n}`;

async function login(c: Record<string, unknown>) {
  claims = c;
  const url = new URL('https://mm.example.com/api/auth/oidc/callback?code=x&state=s');
  return handleOIDCCallback(url, 's', 'verifier', 'nonce');
}

async function makeLocal(opts: { username: string; email: string; isAdmin: boolean }) {
  return databaseService.auth.createUser({
    username: opts.username,
    email: opts.email,
    passwordHash: 'x',
    authMethod: 'local',
    isAdmin: opts.isAdmin,
    isActive: true,
    createdAt: Date.now(),
  });
}

describe('OIDC first-login account linking (#6652)', () => {
  beforeAll(async () => {
    await databaseService.waitForReady();
    expect(await initializeOIDC()).toBe(true);
  });

  beforeEach(async () => {
    // Make sure the first-OIDC-user bootstrap is already spent, so a test that
    // gets admin can only have got it by linking.
    await login({ sub: uniq('bootstrap'), preferred_username: uniq('bootstrap') });
  });

  it('does not link a local admin by preferred_username', async () => {
    const name = uniq('admin');
    const adminId = await makeLocal({ username: name, email: `${name}@example.com`, isAdmin: true });

    const user = await login({ sub: uniq('attacker'), preferred_username: name });

    expect(user.id).not.toBe(adminId);
    expect(user.isAdmin).toBe(false);
    expect(user.username).toBe(`${name}-oidc`);
    const admin = await databaseService.auth.getUserById(adminId);
    expect(admin?.authMethod).toBe('local');
    expect(admin?.oidcSubject).toBeFalsy();
  });

  it('does not link by an unverified email', async () => {
    const name = uniq('local');
    const email = `${name}@example.com`;
    const localId = await makeLocal({ username: name, email, isAdmin: false });

    const user = await login({ sub: uniq('sub'), preferred_username: uniq('other'), email });
    const userWithFalse = await login({ sub: uniq('sub'), preferred_username: uniq('other'), email, email_verified: false });

    expect(user.id).not.toBe(localId);
    expect(userWithFalse.id).not.toBe(localId);
    expect((await databaseService.auth.getUserById(localId))?.authMethod).toBe('local');
  });

  it('does not link a local admin even by a verified email', async () => {
    const name = uniq('admin');
    const email = `${name}@example.com`;
    const adminId = await makeLocal({ username: name, email, isAdmin: true });

    const user = await login({ sub: uniq('sub'), preferred_username: uniq('other'), email, email_verified: true });

    expect(user.id).not.toBe(adminId);
    expect(user.isAdmin).toBe(false);
    expect((await databaseService.auth.getUserById(adminId))?.authMethod).toBe('local');
  });

  it('links a non-admin local account by a verified email', async () => {
    const name = uniq('local');
    const email = `${name}@example.com`;
    const localId = await makeLocal({ username: name, email, isAdmin: false });
    const sub = uniq('sub');

    const user = await login({ sub, preferred_username: uniq('other'), email, email_verified: true });

    expect(user.id).toBe(localId);
    const row = await databaseService.auth.getUserById(localId);
    expect(row?.authMethod).toBe('oidc');
    expect(row?.oidcSubject).toBe(sub);

    // Later logins match on the subject.
    expect((await login({ sub, email, email_verified: true })).id).toBe(localId);
  });

  it('keeps the first-OIDC-user admin bootstrap (#2749)', async () => {
    const oidcUsers = (await databaseService.auth.getAllUsers()).filter(u => u.authMethod === 'oidc');
    for (const u of oidcUsers) await databaseService.auth.updateUser(u.id, { authMethod: 'local' });

    const user = await login({ sub: uniq('first'), preferred_username: uniq('first') });
    expect(user.isAdmin).toBe(true);
  });
});
