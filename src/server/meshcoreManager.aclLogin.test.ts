/**
 * Password-free (ACL) admin login (#6939).
 *
 * A node lets a client in its ACL log in with a blank password and keep its
 * permission. A blank login the user made that came back as admin is
 * remembered (our companion's key, no secret), and `ensureSavedLoginDetailed`
 * then logs in the same way when no password is saved. Real repositories on an
 * in-memory SQLite database built by the migration registry.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mockLoad = vi.fn();
vi.mock('./services/meshcoreCredentialStore.js', () => ({
  getMeshCoreCredentialStore: () => ({ load: mockLoad }),
}));

import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { MeshCoreAdminSessionsRepository } from '../db/repositories/meshcoreAdminSessions.js';
import { MeshCoreRepository } from '../db/repositories/meshcore.js';
import { createTestDb } from './test-helpers/testDb.js';

const SOURCE = 'src-a';
const OTHER_SOURCE = 'src-b';
const TARGET = 'a'.repeat(64);
const SELF = 'b'.repeat(64);
const ADMIN = { isAdmin: true, aclPermissions: 3 };
const GUEST = { isAdmin: false, aclPermissions: 0 };
const LEGACY = { isAdmin: false };
const TIMEOUT = new Error('CLI command timed out after 15000ms');

function makeManager(login: unknown = { result: ADMIN, outcome: 'ok', attempts: 1 }, self = SELF, sourceId = SOURCE) {
  const m = new MeshCoreManager(sourceId) as any;
  m.deviceType = MeshCoreDeviceType.COMPANION;
  m.connected = true;
  m.localNode = { publicKey: self, name: 'local', advType: MeshCoreDeviceType.COMPANION };
  m.loginToNodeWithRetry = vi.fn(async () => login);
  return m;
}

let t: ReturnType<typeof createTestDb>;
let sessions: MeshCoreAdminSessionsRepository;
let nodes: MeshCoreRepository;
let saved: { sessions: unknown; nodes: unknown };

beforeEach(async () => {
  t = createTestDb();
  sessions = new MeshCoreAdminSessionsRepository(t.db, 'sqlite');
  nodes = new MeshCoreRepository(t.db, 'sqlite');
  const db = databaseService as any;
  saved = { sessions: db.meshcoreAdminSessionsRepo, nodes: db.meshcoreRepo };
  db.meshcoreAdminSessionsRepo = sessions;
  db.meshcoreRepo = nodes;
  for (const s of [SOURCE, OTHER_SOURCE]) await nodes.upsertNode({ publicKey: TARGET, name: 'rep', advType: 2 }, s);
  mockLoad.mockReset();
  mockLoad.mockResolvedValue({ kind: 'none' });
});

afterEach(() => {
  (databaseService as any).meshcoreAdminSessionsRepo = saved.sessions;
  (databaseService as any).meshcoreRepo = saved.nodes;
  t.sqlite.close();
});

describe('what a blank login by the user records', () => {
  it('admin: remembers the companion key, for this source only', async () => {
    const m = makeManager();
    await m.recordAdminSession(TARGET, ADMIN, { guest: true });
    expect(await nodes.getAclLoginSelfKey(SOURCE, TARGET)).toBe(SELF);
    expect(await nodes.getAclLoginSelfKey(OTHER_SOURCE, TARGET)).toBeNull();
    expect(await m.hasAclLogin(TARGET)).toBe(true);
    expect(await sessions.get(SOURCE, TARGET)).not.toBeNull();
  });

  it('guest: remembers nothing, and forgets an earlier confirmation', async () => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    const m = makeManager();
    await m.recordAdminSession(TARGET, GUEST, { guest: true });
    expect(await m.hasAclLogin(TARGET)).toBe(false);
  });

  it('a password login never records one', async () => {
    const m = makeManager();
    await m.recordAdminSession(TARGET, ADMIN, { guest: false });
    expect(await m.hasAclLogin(TARGET)).toBe(false);
  });

  it('old firmware that reports no role: confirmed by the first CLI reply', async () => {
    const m = makeManager();
    await m.recordAdminSession(TARGET, LEGACY, { guest: true });
    expect(await m.hasAclLogin(TARGET)).toBe(false);

    m.runCliCommandLocked = vi.fn().mockRejectedValueOnce(TIMEOUT).mockResolvedValue({ reply: 'v1.15', elapsedMs: 5 });
    await expect(m.sendCliCommand(TARGET, 'ver')).rejects.toThrow('timed out');
    expect(await m.hasAclLogin(TARGET)).toBe(false);

    await m.sendCliCommand(TARGET, 'ver');
    expect(await m.hasAclLogin(TARGET)).toBe(true);
    expect((await m.getAdminSession(TARGET)).active).toBe(true);
  });

  it('a CLI reply after a password login confirms nothing', async () => {
    const m = makeManager();
    await m.recordAdminSession(TARGET, LEGACY, { guest: true });
    await m.recordAdminSession(TARGET, ADMIN, { guest: false });
    m.runCliCommandLocked = vi.fn().mockResolvedValue({ reply: 'v1.15', elapsedMs: 5 });
    await m.sendCliCommand(TARGET, 'ver');
    expect(await m.hasAclLogin(TARGET)).toBe(false);
  });
});

describe('ensureSavedLoginDetailed without a saved password', () => {
  it('never tries a blank login on a node the user did not confirm', async () => {
    const m = makeManager();
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('failed');
    expect(m.loginToNodeWithRetry).not.toHaveBeenCalled();
  });

  it('logs in blank on a confirmed node, passes the flood gate, and records the session', async () => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    const m = makeManager();
    const floodGate = async () => true;
    expect(await m.ensureSavedLoginDetailed(TARGET, { floodGate })).toBe('logged_in');
    expect(m.loginToNodeWithRetry).toHaveBeenCalledExactlyOnceWith(TARGET, '', { floodGate });
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('resumed');
  });

  it('prefers the saved password, and falls back when it is unreadable', async () => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    mockLoad.mockResolvedValueOnce({ kind: 'ok', password: 's3cret' });
    const m = makeManager();
    await m.ensureSavedLoginDetailed(TARGET, { fresh: true });
    expect(m.loginToNodeWithRetry.mock.calls[0][1]).toBe('s3cret');
    mockLoad.mockResolvedValueOnce({ kind: 'key_rotated', storedKid: 'x' });
    await m.ensureSavedLoginDetailed(TARGET, { fresh: true });
    expect(m.loginToNodeWithRetry.mock.calls[1][1]).toBe('');
  });

  it('a different companion radio sends nothing', async () => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    const m = makeManager(undefined, 'c'.repeat(64));
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('failed');
    expect(m.loginToNodeWithRetry).not.toHaveBeenCalled();
  });

  it('another source is not covered', async () => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    const m = makeManager(undefined, SELF, OTHER_SOURCE);
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('failed');
    expect(m.loginToNodeWithRetry).not.toHaveBeenCalled();
  });

  it.each([
    ['a guest grant', { result: GUEST, outcome: 'ok', attempts: 1 }],
    ['a refusal', { result: null, outcome: 'rejected', attempts: 1 }],
  ])('%s forgets it, so the next cycle sends nothing', async (_name, login) => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    const m = makeManager(login);
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('failed');
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('failed');
    expect(m.loginToNodeWithRetry).toHaveBeenCalledTimes(1);
  });

  it('no reply keeps it: the packet may just be lost', async () => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    const m = makeManager({ result: null, outcome: 'no_reply', attempts: 3 });
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('failed');
    expect(await m.hasAclLogin(TARGET)).toBe(true);
  });

  it('confirmed old firmware: a login that reports no role still counts as admin', async () => {
    await nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF);
    const m = makeManager({ result: LEGACY, outcome: 'ok', attempts: 1 });
    expect(await m.ensureSavedLoginDetailed(TARGET)).toBe('logged_in');
    expect((await m.getAdminSession(TARGET)).active).toBe(true);
  });
});

describe('the features that use it', () => {
  beforeEach(() => nodes.setAclLoginSelfKey(SOURCE, TARGET, SELF));

  it('time sync works, and recovers from a stale session with one blank login', async () => {
    const m = makeManager();
    m.sendCliCommand = vi.fn()
      .mockResolvedValueOnce({ reply: 'OK', elapsedMs: 5 })
      .mockRejectedValueOnce(TIMEOUT)
      .mockResolvedValueOnce({ reply: 'OK', elapsedMs: 5 });
    expect(await m.syncNodeTime(TARGET)).toMatchObject({ status: 'ok' });
    expect(m.loginToNodeWithRetry).toHaveBeenCalledTimes(1);
    expect(await m.syncNodeTime(TARGET)).toMatchObject({ status: 'ok' });
    expect(m.loginToNodeWithRetry).toHaveBeenCalledTimes(2);
    expect(m.sendCliCommand).toHaveBeenCalledTimes(3);
  });

  it('time sync sends no command when the node no longer grants admin', async () => {
    const m = makeManager({ result: GUEST, outcome: 'ok', attempts: 1 });
    m.sendCliCommand = vi.fn();
    expect(await m.syncNodeTime(TARGET)).toEqual({ status: 'no-credential' });
    expect(m.sendCliCommand).not.toHaveBeenCalled();
  });

  it('the neighbours fetch logs in blank first', async () => {
    const m = makeManager();
    m.sendBridgeCommand = vi.fn(async () => ({ id: '1', success: true, data: { total: 0, neighbours: [] } }));
    expect(await m.getNeighbours(TARGET)).toEqual({ total: 0, neighbours: [] });
    expect(m.loginToNodeWithRetry.mock.calls[0][1]).toBe('');
  });
});
