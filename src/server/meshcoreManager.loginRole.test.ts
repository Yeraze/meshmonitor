/**
 * The role a node granted on login (#6682): MeshCore 1.19 adds a read-only
 * password, so a successful login is no longer "admin or guest". The role
 * comes from the LoginSuccess ACL byte; a non-admin login is never stored as
 * an admin session.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('./services/meshcoreCredentialStore.js', () => ({
  getMeshCoreCredentialStore: () => ({ load: vi.fn() }),
}));

import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { MeshCoreAdminSessionsRepository } from '../db/repositories/meshcoreAdminSessions.js';
import { createTestDb } from './test-helpers/testDb.js';

const SOURCE = 'src-role';
const TARGET = 'd'.repeat(64);
const SELF = 'e'.repeat(64);

function makeManager(loginData: Record<string, unknown>) {
  const m = new MeshCoreManager(SOURCE) as any;
  m.deviceType = MeshCoreDeviceType.COMPANION;
  m.connected = true;
  m.localNode = { publicKey: SELF, name: 'local', advType: MeshCoreDeviceType.COMPANION };
  m.requireTransmit = () => {};
  m.sendWithDefaultScope = (fn: () => unknown) => fn();
  m.sendBridgeCommand = vi.fn(async () => ({ success: true, data: loginData }));
  return m;
}

let t: ReturnType<typeof createTestDb>;
let savedRepo: unknown;

beforeEach(() => {
  t = createTestDb();
  savedRepo = (databaseService as any).meshcoreAdminSessionsRepo;
  (databaseService as any).meshcoreAdminSessionsRepo = new MeshCoreAdminSessionsRepository(t.db, 'sqlite');
});

afterEach(() => {
  (databaseService as any).meshcoreAdminSessionsRepo = savedRepo;
  t.sqlite.close();
});

describe('MeshCoreManager login role (#6682)', () => {
  it('remembers the role from the ACL byte after a login', async () => {
    const m = makeManager({ is_admin: 0, acl_permissions: 1, firmware_ver_level: 2 });
    const { result, outcome } = await m.loginToNodeWithOutcome(TARGET, 'ro-pw');
    expect(outcome).toBe('ok');
    expect(result.aclPermissions).toBe(1);
    expect(m.getLoginRole(TARGET)).toBe('read_only');
    expect(m.getLoginRole(TARGET.toUpperCase())).toBe('read_only');
  });

  it('a later admin login replaces it, and Log out forgets it', async () => {
    const m = makeManager({ is_admin: 0, acl_permissions: 1 });
    await m.loginToNodeWithOutcome(TARGET, 'ro-pw');
    m.sendBridgeCommand = vi.fn(async () => ({ success: true, data: { is_admin: 1, acl_permissions: 3 } }));
    await m.loginToNodeWithOutcome(TARGET, 'admin-pw');
    expect(m.getLoginRole(TARGET)).toBe('admin');
    m.forgetLoginRole(TARGET);
    expect(m.getLoginRole(TARGET)).toBeNull();
  });

  it('legacy firmware (no ACL byte) leaves the role unknown', async () => {
    const m = makeManager({ is_admin: 0 });
    await m.loginToNodeWithOutcome(TARGET, 'pw');
    expect(m.getLoginRole(TARGET)).toBeNull();
  });

  it('a read-only login is not an admin session, and clears an old one', async () => {
    const m = makeManager({});
    await m.recordAdminSession(TARGET, { isAdmin: true, aclPermissions: 3 });
    expect((await m.getAdminSession(TARGET)).active).toBe(true);
    await m.recordAdminSession(TARGET, { isAdmin: false, aclPermissions: 1 });
    expect((await m.getAdminSession(TARGET)).active).toBe(false);
  });

  it('the ACL byte wins over the is_admin byte (a room answers 2 for a zero-permission client)', async () => {
    const m = makeManager({});
    await m.recordAdminSession(TARGET, { isAdmin: true, aclPermissions: 0 });
    expect((await m.getAdminSession(TARGET)).active).toBe(false);
  });
});
