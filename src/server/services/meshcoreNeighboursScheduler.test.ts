/**
 * MeshCoreNeighboursScheduler tests (#4618).
 *
 * Covers the pure helpers (`isNodeEligible`, `pickMostOverdue`) and
 * `tickOneManager`: the receive-only (#4547) skip, the SHARED per-source 60s
 * mesh-TX floor (the guarantee that a neighbours poll never collides with a
 * telemetry poll — both read `getLastMeshTxAt`), and the pre-stamp ordering
 * (`markNeighborsRequested` + `recordMeshTx` BEFORE the RF query).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MeshCoreNeighboursScheduler,
  isNodeEligible,
  pickMostOverdue,
  type NeighboursSchedulerDatabase,
} from './meshcoreNeighboursScheduler.js';
import type { DbMeshCoreNode } from '../../db/repositories/meshcore.js';
import type { MeshCoreManager } from '../meshcoreManager.js';
import type { SourceManagerRegistry } from '../sourceManagerRegistry.js';

function node(over: Partial<DbMeshCoreNode>): DbMeshCoreNode {
  return {
    publicKey: 'pk-x',
    neighborsEnabled: true,
    neighborsIntervalMinutes: 60,
    lastNeighborsRequestAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  } as unknown as DbMeshCoreNode;
}

describe('isNodeEligible', () => {
  it('rejects disabled nodes', () => {
    expect(isNodeEligible(node({ neighborsEnabled: false }), 0)).toBe(false);
  });

  it('rejects a non-positive interval', () => {
    expect(isNodeEligible(node({ neighborsIntervalMinutes: 0 }), 1_000_000)).toBe(false);
  });

  it('accepts a node never polled before', () => {
    expect(isNodeEligible(node({ lastNeighborsRequestAt: null }), 100_000_000)).toBe(true);
  });

  it('rejects a node still inside its interval', () => {
    const now = 100_000_000;
    expect(isNodeEligible(node({ neighborsIntervalMinutes: 60, lastNeighborsRequestAt: now - 30 * 60_000 }), now)).toBe(false);
  });

  it('accepts a node past its interval', () => {
    const now = 100_000_000;
    expect(isNodeEligible(node({ neighborsIntervalMinutes: 60, lastNeighborsRequestAt: now - 61 * 60_000 }), now)).toBe(true);
  });
});

describe('pickMostOverdue', () => {
  it('returns undefined when nothing is eligible', () => {
    expect(pickMostOverdue([node({ neighborsEnabled: false })], 1_000_000)).toBeUndefined();
  });

  it('picks the most overdue eligible node, publicKey as tiebreaker', () => {
    const now = 100_000_000;
    const a = node({ publicKey: 'aaa', lastNeighborsRequestAt: now - 70 * 60_000 });
    const b = node({ publicKey: 'bbb', lastNeighborsRequestAt: now - 120 * 60_000 });
    expect(pickMostOverdue([a, b], now)?.publicKey).toBe('bbb');
  });
});

// ============ tickOneManager ============

interface FakeState {
  sourceId: string;
  connected: boolean;
  receiveOnly: boolean;
  /** A manual action holds the next mesh-TX slot (#6493). */
  reserved: boolean;
  lastMeshTxAt: number;
  polledFor: string[];
  pollResult: { total: number; written: number } | null;
  /** #6748: keys with a known out path (direct, no flood). */
  knownPaths: string[];
  /** #6748: automatic floods left in the daily budget. */
  floodBudget: number;
  /** #6748: flood slots claimed, by key. */
  floodClaims: string[];
  /** #6748: flooded packets one fetch sends (login attempts + pages). */
  packets: number;
  /** #6748: keys with a remembered login session (no login packet needed). */
  sessions: string[];
}

function makeFakeManager(init: Partial<FakeState>): MeshCoreManager & { _state: FakeState } {
  const state: FakeState = {
    sourceId: 'src-a',
    connected: true,
    receiveOnly: false,
    reserved: false,
    lastMeshTxAt: 0,
    polledFor: [],
    pollResult: { total: 2, written: 2 },
    knownPaths: [],
    floodBudget: 100,
    floodClaims: [],
    packets: 1,
    sessions: [],
    ...init,
  };
  const m: any = {
    sourceId: state.sourceId,
    sourceType: 'meshcore',
    isConnected: () => state.connected,
    isReceiveOnly: () => state.receiveOnly,
    hasManualMeshReservation: () => state.reserved,
    tryClaimMeshTxSlot: (now: number = Date.now(), floorMs: number = 60_000) => {
      if (state.reserved) return false;
      if (state.lastMeshTxAt > 0 && now - state.lastMeshTxAt < floorMs) return false;
      state.lastMeshTxAt = now;
      return true;
    },
    getLastMeshTxAt: () => state.lastMeshTxAt,
    hasKnownOutPath: (pk: string) => state.knownPaths.includes(pk),
    getAutoFloodBudgetRemaining: async () => state.floodBudget,
    autoFloodMinCostCovered: async (pk: string) =>
      state.knownPaths.includes(pk) || state.floodBudget >= (state.sessions.includes(pk) ? 1 : 2),
    noteAutoFloodSkip: () => undefined,
    claimAutomaticFloodSlot: async (pk: string) => {
      if (state.knownPaths.includes(pk)) return { allowed: true, flood: false };
      if (state.floodBudget <= 0) return { allowed: false, flood: true };
      state.floodBudget--;
      state.floodClaims.push(pk);
      return { allowed: true, flood: true };
    },
    recordMeshTx: (when: number = Date.now()) => { state.lastMeshTxAt = when; },
    pollNeighborsAndStore: async (publicKey: string, opts?: { floodGate?: () => Promise<boolean> }) => {
      // Each packet of the fetch passes the gate, like the real login + page path.
      for (let i = 0; i < state.packets; i++) {
        if (opts?.floodGate && !(await opts.floodGate())) return null;
      }
      state.polledFor.push(publicKey);
      return state.pollResult;
    },
    automaticFloodGate: (pk: string) => async () => (await m.claimAutomaticFloodSlot(pk)).allowed,
    _state: state,
  };
  return m as MeshCoreManager & { _state: FakeState };
}

function makeRegistry(managers: MeshCoreManager[]): SourceManagerRegistry {
  return { getAllManagers: () => managers } as unknown as SourceManagerRegistry;
}

function makeDb(nodes: DbMeshCoreNode[]): {
  db: NeighboursSchedulerDatabase;
  getEnabled: ReturnType<typeof vi.fn>;
  mark: ReturnType<typeof vi.fn>;
  markHeard: ReturnType<typeof vi.fn>;
} {
  const getEnabled = vi.fn().mockResolvedValue(nodes);
  const mark = vi.fn().mockResolvedValue(undefined);
  const markHeard = vi.fn().mockResolvedValue(undefined);
  return {
    db: {
      meshcore: {
        getNeighborsEnabledNodes: getEnabled,
        markNeighborsRequested: mark,
        markHeard,
      },
    },
    getEnabled,
    mark,
    markHeard,
  };
}

describe('MeshCoreNeighboursScheduler.tickOneManager', () => {
  it('skips a receive-only manager before the enabled-nodes DB read', async () => {
    const manager = makeFakeManager({ receiveOnly: true });
    const { db, getEnabled } = makeDb([node({ publicKey: 'pk-a' })]);
    const scheduler = new MeshCoreNeighboursScheduler({
      registry: makeRegistry([manager]),
      database: db,
      now: () => 10_000_000,
    });

    await (scheduler as any).tickOneManager(manager);

    expect(getEnabled).not.toHaveBeenCalled();
    expect(manager._state.polledFor).toEqual([]);
  });

  it('polls the most-overdue node and pre-stamps mark + recordMeshTx', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ lastMeshTxAt: 0 });
    const { db, mark } = makeDb([node({ publicKey: 'pk-a', lastNeighborsRequestAt: null })]);
    const scheduler = new MeshCoreNeighboursScheduler({
      registry: makeRegistry([manager]),
      database: db,
      now: () => now,
    });

    await (scheduler as any).tickOneManager(manager);

    expect(mark).toHaveBeenCalledWith('src-a', 'pk-a', now);
    expect(manager._state.lastMeshTxAt).toBe(now); // recordMeshTx pre-stamp
    expect(manager._state.polledFor).toEqual(['pk-a']);
  });

  it('honours the shared 60s floor — a recent telemetry TX blocks a neighbours poll', async () => {
    const now = 10_000_000;
    // lastMeshTxAt was set 30s ago (e.g. by the telemetry scheduler on the
    // same source). The neighbours scheduler must back off, so the two never
    // transmit within 60s of each other.
    const manager = makeFakeManager({ lastMeshTxAt: now - 30_000 });
    const { db, getEnabled } = makeDb([node({ publicKey: 'pk-a' })]);
    const scheduler = new MeshCoreNeighboursScheduler({
      registry: makeRegistry([manager]),
      database: db,
      now: () => now,
    });

    await (scheduler as any).tickOneManager(manager);

    expect(getEnabled).not.toHaveBeenCalled();
    expect(manager._state.polledFor).toEqual([]);
  });

  it('allows a poll once 60s has elapsed since the last mesh TX', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ lastMeshTxAt: now - 61_000 });
    const { db } = makeDb([node({ publicKey: 'pk-a' })]);
    const scheduler = new MeshCoreNeighboursScheduler({
      registry: makeRegistry([manager]),
      database: db,
      now: () => now,
    });

    await (scheduler as any).tickOneManager(manager);

    expect(manager._state.polledFor).toEqual(['pk-a']);
  });

  it('does nothing when no node is enabled', async () => {
    const manager = makeFakeManager({});
    const { db } = makeDb([]);
    const scheduler = new MeshCoreNeighboursScheduler({
      registry: makeRegistry([manager]),
      database: db,
      now: () => 10_000_000,
    });

    await (scheduler as any).tickOneManager(manager);
    expect(manager._state.polledFor).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #5131 follow-up — a neighbours reply proves the node answered us, so it is
// as much evidence of life as a telemetry round-trip. Without this a node that
// answers every neighbours poll but adverts twice a day was still reported
// inactive.
// ---------------------------------------------------------------------------
describe('MeshCoreNeighboursScheduler — lastHeard stamping (#5131)', () => {
  it('marks the node heard when it returns neighbours', async () => {
    const target = node({ publicKey: 'rep-a', neighborsEnabled: true, lastNeighborsRequestAt: null });
    const { db, markHeard } = makeDb([target]);
    const manager = makeFakeManager({ pollResult: { total: 3, written: 3 } });

    await new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db })
      .tickOneManager(manager);

    expect(markHeard).toHaveBeenCalledWith('src-a', 'rep-a', expect.any(Number));
  });

  it('does NOT mark it heard when the poll fails or times out', async () => {
    // A null result is "failed/timeout/not a Companion source" — no evidence.
    const target = node({ publicKey: 'rep-a', neighborsEnabled: true, lastNeighborsRequestAt: null });
    const { db, markHeard } = makeDb([target]);
    const manager = makeFakeManager({ pollResult: null });

    await new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db })
      .tickOneManager(manager);

    expect(markHeard).not.toHaveBeenCalled();
  });

  it('a failing heard stamp does not break the tick', async () => {
    const target = node({ publicKey: 'rep-a', neighborsEnabled: true, lastNeighborsRequestAt: null });
    const { db, markHeard } = makeDb([target]);
    markHeard.mockRejectedValue(new Error('constraint failed'));
    const manager = makeFakeManager({ pollResult: { total: 1, written: 1 } });

    await expect(
      new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db })
        .tickOneManager(manager),
    ).resolves.toBeUndefined();
  });
});

describe('MeshCoreNeighboursScheduler — manual reservation (#6493)', () => {
  const now = 10_000_000;
  const mk = (manager: any, db: any) =>
    new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });

  it('skips the tick while a reservation is held: no read, no mark, no poll', async () => {
    const manager = makeFakeManager({ reserved: true });
    const { db, getEnabled, mark } = makeDb([node({ publicKey: 'pk-a', lastNeighborsRequestAt: null })]);
    await (mk(manager, db) as any).tickOneManager(manager);
    expect(getEnabled).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    expect(manager._state.polledFor).toEqual([]);
  });

  it('a reservation that appears during the DB read blocks the claim: no mark, no poll', async () => {
    const manager = makeFakeManager({});
    const { db, getEnabled, mark } = makeDb([node({ publicKey: 'pk-a', lastNeighborsRequestAt: null })]);
    getEnabled.mockImplementation(async () => {
      manager._state.reserved = true;
      return [node({ publicKey: 'pk-a', lastNeighborsRequestAt: null })];
    });
    await (mk(manager, db) as any).tickOneManager(manager);
    expect(mark).not.toHaveBeenCalled();
    expect(manager._state.polledFor).toEqual([]);
    expect(manager._state.lastMeshTxAt).toBe(0);
  });
});

describe('MeshCoreNeighboursScheduler flood budget (#6748)', () => {
  const now = 100_000_000;
  const overdue = (pk: string, minsAgo: number) => node({ publicKey: pk, lastNeighborsRequestAt: now - minsAgo * 60_000 });

  it('claims a flood slot for a target with no known path', async () => {
    const manager = makeFakeManager({ floodBudget: 5 });
    const { db } = makeDb([overdue('pk-flood', 120)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.polledFor).toEqual(['pk-flood']);
    expect(manager._state.floodClaims).toEqual(['pk-flood']);
    expect(manager._state.floodBudget).toBe(4);
  });

  it('does not count a direct-routed target against the budget', async () => {
    const manager = makeFakeManager({ floodBudget: 5, knownPaths: ['pk-direct'] });
    const { db } = makeDb([overdue('pk-direct', 120)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.polledFor).toEqual(['pk-direct']);
    expect(manager._state.floodClaims).toEqual([]);
    expect(manager._state.floodBudget).toBe(5);
  });

  it('when the budget is spent, skips flood targets and polls a direct one instead', async () => {
    const manager = makeFakeManager({ floodBudget: 0, knownPaths: ['pk-direct'] });
    const { db, mark } = makeDb([overdue('pk-flood', 300), overdue('pk-direct', 90)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.polledFor).toEqual(['pk-direct']);
    expect(mark).toHaveBeenCalledWith('src-a', 'pk-direct', now);
  });

  it('sends nothing and takes no TX slot when only flood targets remain and the budget is 0', async () => {
    const manager = makeFakeManager({ floodBudget: 0 });
    const { db, mark } = makeDb([overdue('pk-flood', 300)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.polledFor).toEqual([]);
    expect(mark).not.toHaveBeenCalled();
    expect(manager._state.lastMeshTxAt).toBe(0);
  });

  it('counts every flooded packet of the fetch (login + page)', async () => {
    const manager = makeFakeManager({ floodBudget: 5, packets: 2 });
    const { db } = makeDb([overdue('pk-flood', 120)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.floodClaims).toEqual(['pk-flood', 'pk-flood']);
    expect(manager._state.floodBudget).toBe(3);
  });

  it('skips a fetch up front when the budget cannot cover login + request', async () => {
    const manager = makeFakeManager({ floodBudget: 1, packets: 2 });
    const { db, mark } = makeDb([overdue('pk-flood', 120)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.floodClaims).toEqual([]);
    expect(manager._state.polledFor).toEqual([]);
    expect(mark).not.toHaveBeenCalled();
    expect(manager._state.lastMeshTxAt).toBe(0);
  });

  it('with a session open, one slot covers the request', async () => {
    const manager = makeFakeManager({ floodBudget: 1, packets: 1, sessions: ['pk-flood'] });
    const { db } = makeDb([overdue('pk-flood', 120)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.polledFor).toEqual(['pk-flood']);
    expect(manager._state.floodBudget).toBe(0);
  });

  it('a retry can still stop part-way', async () => {
    const manager = makeFakeManager({ floodBudget: 1, packets: 3, sessions: ['pk-flood'] });
    const { db } = makeDb([overdue('pk-flood', 120)]);
    const scheduler = new MeshCoreNeighboursScheduler({ registry: makeRegistry([manager]), database: db, now: () => now });
    await scheduler.tickOneManager(manager);
    expect(manager._state.floodClaims).toEqual(['pk-flood']);
    expect(manager._state.polledFor).toEqual([]);
  });
});
