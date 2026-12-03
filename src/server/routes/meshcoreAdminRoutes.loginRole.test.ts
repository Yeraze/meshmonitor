/**
 * Route tests — the role a MeshCore node granted on login (#6682).
 *
 *  - /admin/login and /admin/login-with-saved report `role` from the
 *    LoginSuccess ACL byte (absent on legacy firmware).
 *  - /admin/cli refuses with 403 REMOTE_SESSION_NOT_ADMIN, sending nothing,
 *    when the last login to that node granted less than admin (the node
 *    would drop the command with no reply).
 *  - Log out forgets the role.
 *
 * Real-middleware harness; only the source-manager registry and the
 * credential store are mocked (non-DB).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import meshcoreRoutes from './meshcoreRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const { retryMock, recordMock, clearMock, loadMock, roleMock, forgetRoleMock, cliMock } = vi.hoisted(() => ({
  retryMock: vi.fn(),
  recordMock: vi.fn(),
  clearMock: vi.fn(),
  loadMock: vi.fn(),
  roleMock: vi.fn(),
  forgetRoleMock: vi.fn(),
  cliMock: vi.fn(),
}));

vi.mock('../sourceManagerRegistry.js', () => {
  const stubFor = (sourceId: string) => ({
    sourceId,
    sourceType: 'meshcore' as const,
    loginToNodeWithRetry: retryMock,
    getAdminSession: vi.fn().mockResolvedValue({ active: false, loggedInAt: null, isAdmin: null, reason: 'none' }),
    recordAdminSession: recordMock,
    clearAdminSession: clearMock,
    getLoginRole: roleMock,
    forgetLoginRole: forgetRoleMock,
    sendCliCommand: cliMock,
    getContact: () => null,
    isReceiveOnly: () => false,
    canTransmit: () => true,
  });
  const managers = new Map([
    ['rt-source-a', stubFor('rt-source-a')],
    ['rt-source-b', stubFor('rt-source-b')],
  ]);
  return {
    sourceManagerRegistry: {
      getManager: (sourceId: string) => managers.get(sourceId),
      getAllManagers: () => Array.from(managers.values()),
    },
  };
});

vi.mock('../services/meshcoreCredentialStore.js', () => ({
  getMeshCoreCredentialStore: () => ({
    capability: { canRemember: true },
    store: vi.fn(),
    load: loadMock,
    clear: vi.fn(),
  }),
}));

const PK = '6682aa' + '33'.repeat(29);

describe('meshcore admin routes — granted login role (#6682)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    for (const m of [retryMock, recordMock, clearMock, loadMock, roleMock, forgetRoleMock, cliMock]) m.mockReset();
    roleMock.mockReturnValue(null);
    cliMock.mockResolvedValue({ reply: 'v1.19.0', elapsedMs: 900 });
    harness = await createRouteTestApp({
      mount: (app) => app.use('/sources/:id/meshcore', meshcoreRoutes),
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  const url = (path: string) => `/sources/${harness.sourceA}/meshcore${path}`;

  describe('login reports the role', () => {
    it('read-only password: role read_only, and no admin session', async () => {
      const result = { isAdmin: false, aclPermissions: 1 };
      retryMock.mockResolvedValue({ result, outcome: 'ok', attempts: 1 });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url('/admin/login')).send({ publicKey: PK, password: 'ro-pw' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: true, role: 'read_only' });
      // recordAdminSession reads the ACL byte itself and stores nothing for it.
      expect(recordMock).toHaveBeenCalledWith(PK, result, { guest: false });
    });

    it('admin password: role admin', async () => {
      retryMock.mockResolvedValue({ result: { isAdmin: true, aclPermissions: 3 }, outcome: 'ok', attempts: 1 });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url('/admin/login')).send({ publicKey: PK, password: 'admin-pw' });
      expect(res.body).toMatchObject({ success: true, role: 'admin' });
    });

    it('legacy firmware (no ACL byte): no role field', async () => {
      retryMock.mockResolvedValue({ result: { isAdmin: false }, outcome: 'ok', attempts: 1 });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url('/admin/login')).send({ publicKey: PK, password: 'pw' });
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('role');
    });

    it('login-with-saved reports it too', async () => {
      loadMock.mockResolvedValue({ kind: 'ok', password: 'saved' });
      retryMock.mockResolvedValue({ result: { isAdmin: false, aclPermissions: 0 }, outcome: 'ok', attempts: 1 });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url('/admin/login-with-saved')).send({ publicKey: PK });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: true, usedStored: true, role: 'guest' });
    });
  });

  describe('/admin/cli on a non-admin login', () => {
    it.each([['read_only'], ['guest'], ['read_write']])('refuses on %s and sends nothing', async (role) => {
      roleMock.mockReturnValue(role);
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url('/admin/cli')).send({ publicKey: PK, command: 'ver' });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ success: false, code: 'REMOTE_SESSION_NOT_ADMIN', role });
      expect(cliMock).not.toHaveBeenCalled();
      expect(roleMock).toHaveBeenCalledWith(PK);
    });

    it('sends on an admin login', async () => {
      roleMock.mockReturnValue('admin');
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url('/admin/cli')).send({ publicKey: PK, command: 'ver' });
      expect(res.status).toBe(200);
      expect(cliMock).toHaveBeenCalledTimes(1);
    });

    it('sends when the role is unknown (legacy firmware, or after a restart)', async () => {
      roleMock.mockReturnValue(null);
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url('/admin/cli')).send({ publicKey: PK, command: 'ver' });
      expect(res.status).toBe(200);
      expect(cliMock).toHaveBeenCalledTimes(1);
    });
  });

  it('Log out forgets the role', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.delete(url(`/admin/session/${PK}`));
    expect(res.status).toBe(200);
    expect(forgetRoleMock).toHaveBeenCalledWith(PK);
  });
});
