/**
 * #6748: Auto-Pathfinding must not flood contacts that already have a path,
 * must stop after one unanswered discovery until the contact is heard again,
 * and must stay inside the per-source daily flood budget.
 *
 * Uses the singleton's in-memory SQLite (real settings + pathfinding-state
 * tables) and fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import { logger } from '../utils/logger.js';
import databaseService from '../services/database.js';
import {
  AUTO_FLOOD_BUDGET_SETTING_KEY,
  AUTO_FLOOD_SEND_TIMES_SETTING_KEY,
} from '../utils/meshcoreAutoFloodBudget.js';

let sourceSeq = 0;
const key = (n: number) => n.toString(16).padStart(2, '0').repeat(32);

async function setupSettings(sourceId: string, over: Record<string, string> = {}) {
  const base: Record<string, string> = {
    meshcoreAutoPathfindingEnabled: 'true',
    meshcoreAutoPathfindingPathDiscoveryEnabled: 'true',
    meshcoreAutoPathfindingNeighborsEnabled: 'false',
    meshcoreAutoPathfindingIntervalMinutes: '3',
    meshcoreAutoPathfindingRepeatHours: '24',
    [AUTO_FLOOD_SEND_TIMES_SETTING_KEY]: '[]',
    ...over,
  };
  for (const [k, v] of Object.entries(base)) await databaseService.settings.setSourceSetting(sourceId, k, v);
}

function companion(n: number, pathLen: number | null) {
  return { publicKey: key(n), advName: `C${n}`, advType: MeshCoreDeviceType.COMPANION, pathLen };
}

function makeManager(sourceId: string, contacts: Array<Record<string, unknown>>) {
  const m = new MeshCoreManager(sourceId);
  (m as any).connected = true;
  (m as any).canTransmit = vi.fn().mockReturnValue(true);
  for (const c of contacts) (m as any).contacts.set(c.publicKey, c);
  const discoverContactPath = vi.fn().mockResolvedValue({ suggestedTimeoutMs: 0, discoveryTimeoutMs: 30_000 });
  (m as any).discoverContactPath = discoverContactPath;
  return { m, discoverContactPath };
}

/** Run one full sweep: fire the jitter, then step through every inter-target sleep. */
async function runSweep(m: MeshCoreManager, targets: number) {
  await m.startAutoPathfinding();
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < targets; i++) await vi.advanceTimersByTimeAsync(3 * 60_000);
  m.stopAutoPathfinding();
}

describe('Auto-Pathfinding flood limits (#6748)', () => {
  let sourceId: string;

  beforeEach(() => {
    sourceId = `pf-limits-${++sourceSeq}`;
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(databaseService, 'getMeshcorePathfindingFilterSettingsAsync').mockResolvedValue({
      enabled: false, targetKeys: [], contactsEnabled: false, regexEnabled: false, nameRegex: '.*',
      lastHeardEnabled: false, lastHeardHours: 168, hopsEnabled: false, hopsMin: 0, hopsMax: 10,
      signalEnabled: false, rssiMin: -200, snrMin: -100,
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('floods only companions with no known path', async () => {
    await setupSettings(sourceId);
    const { m, discoverContactPath } = makeManager(sourceId, [companion(1, 2), companion(2, null), companion(3, 0)]);
    await runSweep(m, 3);
    expect(discoverContactPath.mock.calls.map(c => c[0])).toEqual([key(2)]);
    expect(discoverContactPath).toHaveBeenCalledWith(key(2), { automatic: true });
    const stats = await m.getAutoFloodStats();
    expect(stats.skipped.pathKnown).toBe(2);
    expect(stats.sent.pathDiscovery).toBe(1);
  });

  it('gives up on a contact after a single miss and skips it', async () => {
    await setupSettings(sourceId);
    await databaseService.meshcorePathfindingState.recordMiss(sourceId, key(4));
    // key(5) answered its last discovery: still a target.
    await databaseService.meshcorePathfindingState.recordAnswered(sourceId, key(5));
    const { m, discoverContactPath } = makeManager(sourceId, [companion(4, null), companion(5, null)]);
    await runSweep(m, 2);
    expect(discoverContactPath.mock.calls.map(c => c[0])).toEqual([key(5)]);
    const stats = await m.getAutoFloodStats();
    expect(stats.gaveUpContacts).toBe(1);
    expect(stats.skipped.gaveUp).toBe(1);
    expect(stats.floodCandidates).toBe(1);
  });

  it('counts a timed-out automatic discovery as a miss and an answer as a reset', async () => {
    await setupSettings(sourceId);
    const m = new MeshCoreManager(sourceId);
    (m as any).armAutoDiscoveryMissTimer(key(6), 30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(async () => {
      expect((await databaseService.meshcorePathfindingState.get(sourceId, key(6)))?.consecutiveMisses).toBe(1);
    });

    (m as any).armAutoDiscoveryMissTimer(key(6), 30_000);
    (m as any).notePathDiscoveryAnswered(key(6));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(async () => {
      const row = await databaseService.meshcorePathfindingState.get(sourceId, key(6));
      expect(row?.consecutiveMisses).toBe(0);
      expect(row?.lastAnsweredAt).not.toBeNull();
    });
  });

  it.each([
    ['an advert', (pk: string) => ({ event_type: 'contact_advertised', data: { public_key: pk, adv_name: 'Back', adv_type: 1 } })],
    ['a learned path', (pk: string) => ({ event_type: 'contact_path_updated', data: { public_key: pk } })],
  ])('hearing the contact again (%s) clears its misses', async (_label, makeEvent) => {
    await setupSettings(sourceId, { meshcoreAutoPathfindingEnabled: 'false' });
    for (let i = 0; i < 3; i++) await databaseService.meshcorePathfindingState.recordMiss(sourceId, key(7));
    const { m } = makeManager(sourceId, [companion(7, null)]);
    vi.spyOn(m as any, 'schedulePathRefresh').mockImplementation(() => undefined);
    await m.startAutoPathfinding(); // loads the missed-key set even while disabled
    await vi.waitFor(() => expect((m as any).pathfindingMissedKeys.has(key(7))).toBe(true));

    (m as any).handleBridgeEvent(makeEvent(key(7)));
    await vi.waitFor(async () => {
      expect((await databaseService.meshcorePathfindingState.get(sourceId, key(7)))?.consecutiveMisses).toBe(0);
    });
  });

  it('a DM from the contact clears its misses', async () => {
    await setupSettings(sourceId, { meshcoreAutoPathfindingEnabled: 'false' });
    for (let i = 0; i < 3; i++) await databaseService.meshcorePathfindingState.recordMiss(sourceId, key(8));
    const { m } = makeManager(sourceId, [companion(8, null)]);
    await m.startAutoPathfinding();
    await vi.waitFor(() => expect((m as any).pathfindingMissedKeys.has(key(8))).toBe(true));
    const heard = vi.spyOn(m as any, 'notePathfindingHeard');
    try {
      (m as any).handleBridgeEvent({ event_type: 'contact_message', data: { pubkey_prefix: key(8).substring(0, 12), text: 'hi', path_len: 0xff } });
    } catch {
      // Downstream message handling is out of scope here.
    }
    expect(heard).toHaveBeenCalledWith(key(8));
    await vi.waitFor(async () => {
      expect((await databaseService.meshcorePathfindingState.get(sourceId, key(8)))?.consecutiveMisses).toBe(0);
    });
  });

  it('stops at the daily budget and persists it across a restart', async () => {
    await setupSettings(sourceId, { [AUTO_FLOOD_BUDGET_SETTING_KEY]: '2' });
    const contacts = [companion(10, null), companion(11, null), companion(12, null)];
    const first = makeManager(sourceId, contacts);
    await runSweep(first.m, 3);
    expect(first.discoverContactPath).toHaveBeenCalledTimes(2);
    expect((await first.m.getAutoFloodStats()).skipped.budget).toBeGreaterThanOrEqual(1);

    // A new manager (restart) reads the same window and sends nothing.
    const second = makeManager(sourceId, contacts);
    await runSweep(second.m, 3);
    expect(second.discoverContactPath).not.toHaveBeenCalled();
  });

  it('budget 0 sends no automatic floods', async () => {
    await setupSettings(sourceId, { [AUTO_FLOOD_BUDGET_SETTING_KEY]: '0' });
    const { m, discoverContactPath } = makeManager(sourceId, [companion(13, null)]);
    await runSweep(m, 1);
    expect(discoverContactPath).not.toHaveBeenCalled();
  });

  it('a direct-routed neighbour request is not counted; a flooded one is', async () => {
    await setupSettings(sourceId);
    const m = new MeshCoreManager(sourceId);
    (m as any).contacts.set(key(14), { publicKey: key(14), advType: MeshCoreDeviceType.REPEATER, pathLen: 1 });
    expect(await m.claimAutomaticFloodSlot(key(14), 'neighbours')).toEqual({ allowed: true, flood: false });
    expect(await m.claimAutomaticFloodSlot(key(15), 'neighbours')).toEqual({ allowed: true, flood: true });
    // Path discovery always floods, even with a known path.
    expect(await m.claimAutomaticFloodSlot(key(14), 'path_discovery')).toEqual({ allowed: true, flood: true });
    expect((await m.getAutoFloodStats()).sent).toMatchObject({ total: 2, neighbours: 1, pathDiscovery: 1 });
  });

  it('a manual path discovery is not counted against the budget', async () => {
    await setupSettings(sourceId);
    const m = new MeshCoreManager(sourceId);
    (m as any).connected = true;
    (m as any).deviceType = MeshCoreDeviceType.COMPANION;
    (m as any).requireTransmit = vi.fn();
    (m as any).sendBridgeCommand = vi.fn().mockResolvedValue({ success: true, data: { suggested_timeout_ms: 5000 } });
    await m.discoverContactPath(key(16));
    expect((await m.getAutoFloodStats()).sent.total).toBe(0);
    // ...and arms no miss timer.
    expect((m as any).autoDiscoveryMissTimers.size).toBe(0);
  });
});

describe('Per-packet flood accounting (#6748)', () => {
  let sourceId: string;

  beforeEach(() => {
    sourceId = `pf-packets-${++sourceSeq}`;
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function companionManager() {
    const m = new MeshCoreManager(sourceId);
    (m as any).connected = true;
    (m as any).deviceType = MeshCoreDeviceType.COMPANION;
    (m as any).requireTransmit = vi.fn();
    return m;
  }

  it('each login attempt passes the gate; a refusal stops before sending', async () => {
    const m = companionManager();
    const send = vi.fn().mockResolvedValue({ result: null, outcome: 'no_reply' });
    (m as any).loginToNodeWithOutcome = send;
    let left = 2;
    const floodGate = vi.fn(async () => left-- > 0);
    const p = m.loginToNodeWithRetry(key(20), 'pw', { floodGate });
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await p;
    expect(send).toHaveBeenCalledTimes(2);
    expect(floodGate).toHaveBeenCalledTimes(3);
    expect(res.outcome).toBe('cancelled');
  });

  it('getNeighbours gates the login, the request and a stale-session retry', async () => {
    const m = companionManager();
    const floodGate = vi.fn(async () => true);
    const ensure = vi.spyOn(m, 'ensureSavedLoginDetailed').mockResolvedValue('resumed');
    const retry = vi.spyOn(m as any, 'retryAfterStaleSession').mockResolvedValue(true);
    (m as any).sendBridgeCommand = vi.fn()
      .mockResolvedValueOnce({ success: false, error: 'timeout' })
      .mockResolvedValueOnce({ success: true, data: { total: 0, neighbours: [] } });
    await m.getNeighbours(key(21), { floodGate });
    expect(ensure).toHaveBeenCalledWith(key(21), { floodGate });
    expect(retry).toHaveBeenCalledWith(key(21), floodGate);
    // The first request and the retried request.
    expect(floodGate).toHaveBeenCalledTimes(2);
  });

  it('getNeighbours sends no request when the gate refuses it', async () => {
    const m = companionManager();
    vi.spyOn(m, 'ensureSavedLoginDetailed').mockResolvedValue('logged_in');
    const sendBridge = vi.fn();
    (m as any).sendBridgeCommand = sendBridge;
    expect(await m.getNeighbours(key(22), { floodGate: async () => false })).toBeNull();
    expect(sendBridge).not.toHaveBeenCalled();
  });

  it('automaticFloodGate counts a flooded packet and lets a direct one through free', async () => {
    await setupSettings(sourceId, { [AUTO_FLOOD_BUDGET_SETTING_KEY]: '1' });
    const m = new MeshCoreManager(sourceId);
    (m as any).contacts.set(key(23), { publicKey: key(23), pathLen: 2 });
    const direct = m.automaticFloodGate(key(23), 'neighbours');
    expect(await direct()).toBe(true);
    expect(await direct()).toBe(true);
    const flood = m.automaticFloodGate(key(24), 'neighbours');
    expect(await flood()).toBe(true);
    expect(await flood()).toBe(false);
    expect((await m.getAutoFloodStats()).sent.neighbours).toBe(1);
  });

  it('Auto-Pathfinding neighbour requests carry the gate', async () => {
    await setupSettings(sourceId, {
      meshcoreAutoPathfindingPathDiscoveryEnabled: 'false',
      meshcoreAutoPathfindingNeighborsEnabled: 'true',
    });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(databaseService, 'getMeshcorePathfindingFilterSettingsAsync').mockResolvedValue({
      enabled: false, targetKeys: [], contactsEnabled: false, regexEnabled: false, nameRegex: '.*',
      lastHeardEnabled: false, lastHeardHours: 168, hopsEnabled: false, hopsMin: 0, hopsMax: 10,
      signalEnabled: false, rssiMin: -200, snrMin: -100,
    });
    const m = new MeshCoreManager(sourceId);
    (m as any).connected = true;
    (m as any).canTransmit = vi.fn().mockReturnValue(true);
    (m as any).contacts.set(key(25), { publicKey: key(25), advType: MeshCoreDeviceType.REPEATER, pathLen: null });
    const getNeighbours = vi.fn().mockResolvedValue(null);
    (m as any).getNeighbours = getNeighbours;
    await m.startAutoPathfinding();
    await vi.advanceTimersByTimeAsync(0);
    m.stopAutoPathfinding();
    expect(getNeighbours).toHaveBeenCalledTimes(1);
    expect(typeof getNeighbours.mock.calls[0][1].floodGate).toBe('function');
  });
});

describe('Minimum flood cost before a login-gated job (#6748)', () => {
  let sourceId: string;

  beforeEach(() => {
    sourceId = `pf-mincost-${++sourceSeq}`;
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('costs 0 on a known path, 1 with a session open, 2 without', async () => {
    const m = new MeshCoreManager(sourceId);
    (m as any).contacts.set(key(30), { publicKey: key(30), pathLen: 1 });
    const session = vi.spyOn(m, 'getAdminSession');
    expect(await m.minAutoFloodCost(key(30))).toBe(0);
    session.mockResolvedValue({ active: true, loggedInAt: 1, isAdmin: false });
    expect(await m.minAutoFloodCost(key(31))).toBe(1);
    session.mockResolvedValue({ active: false, loggedInAt: null, isAdmin: null, reason: 'none' });
    expect(await m.minAutoFloodCost(key(31))).toBe(2);
  });

  it('is covered only when the remaining budget pays for login + request', async () => {
    await setupSettings(sourceId, { [AUTO_FLOOD_BUDGET_SETTING_KEY]: '1' });
    const m = new MeshCoreManager(sourceId);
    vi.spyOn(m, 'getAdminSession').mockResolvedValue({ active: false, loggedInAt: null, isAdmin: null, reason: 'none' });
    expect(await m.autoFloodMinCostCovered(key(32))).toBe(false);
    await databaseService.settings.setSourceSetting(sourceId, AUTO_FLOOD_BUDGET_SETTING_KEY, '2');
    expect(await m.autoFloodMinCostCovered(key(32))).toBe(true);
  });

  it('Auto-Pathfinding skips a neighbour request up front, sending nothing, when only one slot is left and no session is open', async () => {
    await setupSettings(sourceId, {
      meshcoreAutoPathfindingPathDiscoveryEnabled: 'false',
      meshcoreAutoPathfindingNeighborsEnabled: 'true',
      [AUTO_FLOOD_BUDGET_SETTING_KEY]: '1',
    });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(databaseService, 'getMeshcorePathfindingFilterSettingsAsync').mockResolvedValue({
      enabled: false, targetKeys: [], contactsEnabled: false, regexEnabled: false, nameRegex: '.*',
      lastHeardEnabled: false, lastHeardHours: 168, hopsEnabled: false, hopsMin: 0, hopsMax: 10,
      signalEnabled: false, rssiMin: -200, snrMin: -100,
    });
    const m = new MeshCoreManager(sourceId);
    (m as any).connected = true;
    (m as any).canTransmit = vi.fn().mockReturnValue(true);
    vi.spyOn(m, 'getAdminSession').mockResolvedValue({ active: false, loggedInAt: null, isAdmin: null, reason: 'none' });
    (m as any).contacts.set(key(33), { publicKey: key(33), advType: MeshCoreDeviceType.REPEATER, pathLen: null });
    const getNeighbours = vi.fn().mockResolvedValue(null);
    (m as any).getNeighbours = getNeighbours;
    const claimTx = vi.spyOn(m, 'tryClaimMeshTxSlot');
    await m.startAutoPathfinding();
    await vi.advanceTimersByTimeAsync(0);
    m.stopAutoPathfinding();
    expect(getNeighbours).not.toHaveBeenCalled();
    expect(claimTx).not.toHaveBeenCalled();
    expect((await m.getAutoFloodStats()).skipped.budget).toBe(1);
  });
});
