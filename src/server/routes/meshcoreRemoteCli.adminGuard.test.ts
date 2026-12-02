/**
 * Route test — POST /sources/:id/meshcore/admin/cli admin guard (#6649).
 *
 * The remote CLI console is `remote_admin:write`. The local console (/cli)
 * 403s a non-admin for the verbs behind the admin-only dedicated routes
 * (power-off, factory reset, private-key import / export) plus `erase` and
 * `start ota`; the remote console must do the same, with or without
 * `confirm`. Commands holding a control character are refused.
 *
 * Uses `createRouteTestApp()`: real session + auth + permission rows. Only the
 * source manager registry is stubbed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import meshcoreRoutes from './meshcoreRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const KEY = 'ab'.repeat(32);

function makeStubManager(sourceId: string) {
  return {
    sourceId,
    sourceType: 'meshcore' as const,
    isReceiveOnly: () => false,
    canTransmit: () => true,
    isConnected: () => true,
    getConnectionStatus: () => ({ connected: true, deviceType: 1, config: null }),
    getLocalNode: () => null,
    getContacts: () => [],
    getContact: () => null,
    sendCliCommand: vi.fn(async (_key: string, command: string) => ({ reply: `ok:${command}`, elapsedMs: 1 })),
  };
}

type StubManager = ReturnType<typeof makeStubManager>;
const managers = new Map<string, StubManager>();

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: (sourceId: string) => managers.get(sourceId),
    getAllManagers: () => Array.from(managers.values()),
  },
}));

describe('POST /admin/cli — admin-only verbs and control characters (#6649)', () => {
  let harness: RouteTestHarness;
  let mgrA: StubManager;
  let mgrB: StubManager;
  const url = (sid = harness.sourceA) => `/sources/${sid}/meshcore/admin/cli`;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => app.use('/sources/:id/meshcore', meshcoreRoutes),
    });
    mgrA = makeStubManager(harness.sourceA);
    mgrB = makeStubManager(harness.sourceB);
    managers.set(harness.sourceA, mgrA);
    managers.set(harness.sourceB, mgrB);
    await harness.grant(harness.limited.id, 'remote_admin', 'write', harness.sourceA);
  });

  afterEach(async () => {
    managers.clear();
    await harness.cleanup();
  });

  it.each([
    'factory reset',
    'poweroff',
    'shutdown',
    'erase',
    'set prv.key ' + 'a'.repeat(128),
    'get prv.key',
    'start ota',
    'SET  PRV.KEY abc',
  ])('403s a non-admin remote_admin writer for %s even with confirm', async (command) => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(url()).send({ publicKey: KEY, command, confirm: true });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ success: false, code: 'FORBIDDEN_ADMIN' });
    expect(mgrA.sendCliCommand).not.toHaveBeenCalled();
  });

  it('lets an admin run an admin-only verb with confirm', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post(url()).send({ publicKey: KEY, command: 'start ota', confirm: true });
    expect(res.status).toBe(200);
    expect(mgrA.sendCliCommand).toHaveBeenCalledWith(KEY, 'start ota', expect.anything());
  });

  it('still asks an admin for confirm on an admin-only danger verb', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post(url()).send({ publicKey: KEY, command: 'factory reset' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('DANGER_CONFIRM_REQUIRED');
    expect(mgrA.sendCliCommand).not.toHaveBeenCalled();
  });

  it('keeps remote reboot open to a remote_admin writer, with confirm', async () => {
    const agent = await harness.loginAs(harness.limited);
    const blocked = await agent.post(url()).send({ publicKey: KEY, command: 'reboot' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.code).toBe('DANGER_CONFIRM_REQUIRED');
    const ok = await agent.post(url()).send({ publicKey: KEY, command: 'reboot', confirm: true });
    expect(ok.status).toBe(200);
    expect(mgrA.sendCliCommand).toHaveBeenCalledWith(KEY, 'reboot', expect.anything());
  });

  it('lets a remote_admin writer run ordinary commands', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(url()).send({ publicKey: KEY, command: 'get name' });
    expect(res.status).toBe(200);
    expect(mgrA.sendCliCommand).toHaveBeenCalledWith(KEY, 'get name', expect.anything());
  });

  it('checks remote_admin:write on THIS source', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(url(harness.sourceB)).send({ publicKey: KEY, command: 'get name' });
    expect(res.status).toBe(403);
    expect(mgrB.sendCliCommand).not.toHaveBeenCalled();
  });

  it.each(['ver\npoweroff', 'ver\rfactory reset', 'get name\r\nstart ota', 'ver\u0000'])(
    '400s a command holding a control character: %j',
    async (command) => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url()).send({ publicKey: KEY, command, confirm: true });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, code: 'CLI_COMMAND_INVALID' });
      expect(mgrA.sendCliCommand).not.toHaveBeenCalled();
    },
  );
});
