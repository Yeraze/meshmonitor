/**
 * Route test — POST /sources/:id/meshcore/cli admin guard (#6649).
 *
 * The local CLI console is `configuration:write`. Verbs that match the
 * admin-only dedicated routes (power-off, factory reset, private-key import /
 * export) and `erase` / `start ota` must 403 a non-admin even with
 * `confirm: true`. Commands holding CR/LF (several serial lines) are refused.
 *
 * Uses `createRouteTestApp()`: real session + auth + permission rows. Only the
 * source manager registry is stubbed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import meshcoreRoutes from './meshcoreRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

function makeStubManager(sourceId: string) {
  return {
    sourceId,
    sourceType: 'meshcore' as const,
    isReceiveOnly: () => false,
    canTransmit: () => true,
    isConnected: () => true,
    getConnectionStatus: () => ({ connected: true, deviceType: 2, config: null }),
    getLocalNode: () => null,
    getContacts: () => [],
    sendLocalCliCommand: vi.fn(async (command: string) => ({ reply: `ok:${command}`, elapsedMs: 1 })),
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

describe('POST /cli — admin-only verbs and control characters (#6649)', () => {
  let harness: RouteTestHarness;
  let mgr: StubManager;
  const url = () => `/sources/${harness.sourceA}/meshcore/cli`;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => app.use('/sources/:id/meshcore', meshcoreRoutes),
    });
    mgr = makeStubManager(harness.sourceA);
    managers.set(harness.sourceA, mgr);
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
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
  ])('403s a non-admin writer for %s even with confirm', async (command) => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(url()).send({ command, confirm: true });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ success: false, code: 'FORBIDDEN_ADMIN' });
    expect(mgr.sendLocalCliCommand).not.toHaveBeenCalled();
  });

  it('lets an admin run an admin-only verb with confirm', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post(url()).send({ command: 'poweroff', confirm: true });
    expect(res.status).toBe(200);
    expect(mgr.sendLocalCliCommand).toHaveBeenCalledWith('poweroff', expect.anything());
  });

  it('still asks an admin for confirm on an admin-only danger verb', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post(url()).send({ command: 'factory reset' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('DANGER_CONFIRM_REQUIRED');
  });

  it('keeps reboot open to a writer (matches /config/reboot), with confirm', async () => {
    const agent = await harness.loginAs(harness.limited);
    const blocked = await agent.post(url()).send({ command: 'reboot' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.code).toBe('DANGER_CONFIRM_REQUIRED');
    const ok = await agent.post(url()).send({ command: 'reboot', confirm: true });
    expect(ok.status).toBe(200);
  });

  it('lets a writer run ordinary commands', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(url()).send({ command: 'get name' });
    expect(res.status).toBe(200);
    expect(mgr.sendLocalCliCommand).toHaveBeenCalledWith('get name', expect.anything());
  });

  it.each(['ver\npoweroff', 'ver\rfactory reset', 'get name\r\nstart ota', 'ver\u0000'])(
    '400s a command holding a control character: %j',
    async (command) => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post(url()).send({ command, confirm: true });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, code: 'CLI_COMMAND_INVALID' });
      expect(mgr.sendLocalCliCommand).not.toHaveBeenCalled();
    },
  );
});
