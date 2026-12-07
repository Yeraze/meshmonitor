/**
 * #6748: Auto-Pathfinding must not flood contacts that already have a path,
 * must stop after 3 unanswered discoveries until the contact is heard again,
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

  it('gives up on a contact after 3 misses and skips it', async () => {
    await setupSettings(sourceId);
    for (let i = 0; i < 3; i++) await databaseService.meshcorePathfindingState.recordMiss(sourceId, key(4));
    await databaseService.meshcorePathfindingState.recordMiss(sourceId, key(5));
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
