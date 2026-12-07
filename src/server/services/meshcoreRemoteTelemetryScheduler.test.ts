/**
 * MeshCoreRemoteTelemetryScheduler tests.
 *
 * Covers the three rules that have to hold for the scheduler to be
 * safe to run unattended:
 *
 *   1. Per-node eligibility honours `telemetryEnabled` AND the
 *      `(now - lastTelemetryRequestAt) >= intervalMinutes*60_000`
 *      window.
 *   2. Per-source minimum spacing: even with two eligible nodes, the
 *      scheduler issues at most one request per manager per tick, and
 *      a manager that emitted any mesh-op less than 60s ago is
 *      skipped entirely.
 *   3. LPP record → telemetry-row decoding produces finite values
 *      and explodes multi-component values into one row per axis.
 */
import { describe, it, expect, vi } from 'vitest';
import { dataEventEmitter } from './dataEventEmitter.js';
import {
  MeshCoreRemoteTelemetryScheduler,
  isNodeEligible,
  isInRetryBurst,
  pickMostOverdue,
  recordToTelemetryRows,
  statusToTelemetryRows,
  resolveRetryConfig,
  DEFAULT_RETRY_CONFIG,
  DEFAULT_RETRY_DELAY_SECONDS,
  DEFAULT_RETRY_MAX_ATTEMPTS,
  DEFAULT_RETRY_COOLDOWN_MINUTES,
  MIN_INTERVAL_BETWEEN_REQUESTS_MS,
} from './meshcoreRemoteTelemetryScheduler.js';
import type { DbMeshCoreNode } from '../../db/repositories/meshcore.js';
import type {
  MeshCoreManager,
  MeshCoreStatus,
  MeshCoreTelemetryRecord,
} from '../meshcoreManager.js';
import type { SourceManagerRegistry } from '../sourceManagerRegistry.js';

function makeNode(over: Partial<DbMeshCoreNode>): DbMeshCoreNode {
  return {
    publicKey: 'pk-x',
    sourceId: 'src-a',
    createdAt: 0,
    updatedAt: 0,
    telemetryEnabled: true,
    telemetryIntervalMinutes: 10,
    lastTelemetryRequestAt: null,
    ...over,
  };
}

describe('isNodeEligible', () => {
  it('rejects disabled nodes', () => {
    expect(isNodeEligible(makeNode({ telemetryEnabled: false }), 0)).toBe(false);
  });

  it('rejects nodes with zero / null interval', () => {
    expect(isNodeEligible(makeNode({ telemetryIntervalMinutes: 0 }), 1_000_000)).toBe(false);
    expect(isNodeEligible(makeNode({ telemetryIntervalMinutes: null }), 1_000_000)).toBe(false);
  });

  it('accepts nodes that have never been requested', () => {
    expect(isNodeEligible(makeNode({ lastTelemetryRequestAt: null }), 1_000_000)).toBe(true);
  });

  it('rejects nodes still inside their interval', () => {
    const now = 10_000_000;
    const fiveMinAgo = now - 5 * 60_000;
    const node = makeNode({ telemetryIntervalMinutes: 10, lastTelemetryRequestAt: fiveMinAgo });
    expect(isNodeEligible(node, now)).toBe(false);
  });

  it('accepts nodes past their interval', () => {
    const now = 10_000_000;
    const elevenMinAgo = now - 11 * 60_000;
    const node = makeNode({ telemetryIntervalMinutes: 10, lastTelemetryRequestAt: elevenMinAgo });
    expect(isNodeEligible(node, now)).toBe(true);
  });
});

describe('pickMostOverdue', () => {
  it('returns undefined when no eligible nodes', () => {
    const nodes = [makeNode({ publicKey: 'a', telemetryEnabled: false })];
    expect(pickMostOverdue(nodes, 1_000_000)).toBeUndefined();
  });

  it('picks the most overdue eligible node', () => {
    const now = 100_000_000;
    const a = makeNode({ publicKey: 'a', telemetryIntervalMinutes: 5, lastTelemetryRequestAt: now - 6 * 60_000 });
    const b = makeNode({ publicKey: 'b', telemetryIntervalMinutes: 5, lastTelemetryRequestAt: now - 60 * 60_000 });
    const c = makeNode({ publicKey: 'c', telemetryEnabled: false });
    const picked = pickMostOverdue([a, b, c], now);
    expect(picked?.publicKey).toBe('b');
  });

  it('uses publicKey as tiebreaker when overdue-by is equal', () => {
    const now = 100_000_000;
    const a = makeNode({ publicKey: 'aaa', lastTelemetryRequestAt: null });
    const b = makeNode({ publicKey: 'bbb', lastTelemetryRequestAt: null });
    expect(pickMostOverdue([b, a], now)?.publicKey).toBe('aaa');
  });
});

describe('recordToTelemetryRows', () => {
  const baseRec: MeshCoreTelemetryRecord = { channel: 1, type: 103, value: 21.5 };

  it('produces one row for a scalar value with the right type+unit', () => {
    const rows = recordToTelemetryRows(baseRec, 'pk', 1, 1_000);
    expect(rows).toHaveLength(1);
    expect(rows[0].telemetryType).toBe('mc_temperature_ch1');
    expect(rows[0].value).toBe(21.5);
    expect(rows[0].unit).toBe('°C');
    expect(rows[0].nodeId).toBe('pk');
    expect(rows[0].nodeNum).toBe(1);
    expect(rows[0].timestamp).toBe(1_000);
  });

  it('drops non-finite scalars instead of inserting NaN', () => {
    const rec: MeshCoreTelemetryRecord = { channel: 1, type: 103, value: 'not-a-number' };
    expect(recordToTelemetryRows(rec, 'pk', 1, 0)).toHaveLength(0);
  });

  it('explodes object values into one row per axis with _<key> suffix', () => {
    const rec: MeshCoreTelemetryRecord = {
      channel: 1,
      type: 136,
      value: { latitude: 30.1, longitude: -90.1, altitude: 10 },
    };
    const rows = recordToTelemetryRows(rec, 'pk', 1, 0);
    const types = rows.map((r) => r.telemetryType).sort();
    expect(types).toEqual([
      'mc_lpp_136_ch1_altitude',
      'mc_lpp_136_ch1_latitude',
      'mc_lpp_136_ch1_longitude',
    ]);
  });

  it('explodes array values into one row per index', () => {
    const rec: MeshCoreTelemetryRecord = { channel: 1, type: 113, value: [1, 2, 3] };
    const rows = recordToTelemetryRows(rec, 'pk', 1, 0);
    expect(rows.map((r) => r.telemetryType)).toEqual([
      'mc_lpp_113_ch1_0',
      'mc_lpp_113_ch1_1',
      'mc_lpp_113_ch1_2',
    ]);
  });

  it('falls back to mc_lpp_<type> when the LPP type is unknown', () => {
    const rec: MeshCoreTelemetryRecord = { channel: 1, type: 9999, value: 42 };
    const rows = recordToTelemetryRows(rec, 'pk', 1, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0].telemetryType).toBe('mc_lpp_9999_ch1');
  });

  // Regression for #3139: multiple LPP records of the same `type` on
  // different `channel` bytes must produce distinct telemetryType strings.
  // Before the fix, all four below collapsed onto `mc_battery_volts` and
  // were indistinguishable on the chart-per-type frontend.
  it('preserves the LPP channel byte in the telemetry type', () => {
    const recs: MeshCoreTelemetryRecord[] = [
      { channel: 1, type: 116, value: 4.10 }, // 116 = voltage → battery_volts in LPP_TYPE_NAMES
      { channel: 2, type: 116, value: 12.50 },
      { channel: 3, type: 116, value: 5.05 },
      { channel: 4, type: 116, value: 3.30 },
    ];
    const rows = recs.flatMap((r) => recordToTelemetryRows(r, 'pk', 1, 1_000));
    const types = rows.map((r) => r.telemetryType);
    expect(types).toEqual([
      'mc_battery_volts_ch1',
      'mc_battery_volts_ch2',
      'mc_battery_volts_ch3',
      'mc_battery_volts_ch4',
    ]);
    expect(rows.map((r) => r.value)).toEqual([4.10, 12.50, 5.05, 3.30]);
  });

  it('does not write the LPP channel into the row\'s mesh-channel column', () => {
    // The `channel` column on telemetry rows tracks the *mesh* channel slot
    // (used by maskTelemetryByChannel for per-channel permissions). LPP's
    // `channel` is a different concept — must not leak into that column.
    const rec: MeshCoreTelemetryRecord = { channel: 3, type: 103, value: 21.5 };
    const rows = recordToTelemetryRows(rec, 'pk', 1, 0);
    expect(rows[0].channel).toBeUndefined();
  });
});

// ============ Scheduler integration-ish tests ============

interface FakeManagerState {
  sourceId: string;
  connected: boolean;
  lastMeshTxAt: number;
  lastRequestedKey: string | null;
  recordsToReturn: MeshCoreTelemetryRecord[] | null;
  /** Status returned by `requestNodeStatus`. `null` simulates timeout. */
  statusToReturn: MeshCoreStatus | null;
  /** Public keys we've successfully guest-logged-into. */
  guestLoginCalledFor: string[];
  /** `ensureGuestLogin` resolves to this value. */
  guestLoginResult: boolean;
  /** Order of sub-call invocations within tickOneManager for ordering assertions. */
  callOrder: string[];
  /** #4547: strict receive-only flag. Defaults to false (transmit-allowed). */
  receiveOnly: boolean;
  /** A manual action holds the next mesh-TX slot (#6493). */
  reserved: boolean;
  /** #6748: keys with a known out path (direct, no flood). */
  knownPaths: string[];
  /** #6748: automatic floods left in the daily budget. */
  floodBudget: number;
  /** #6748: flood slots claimed: [key, count]. */
  floodClaims: Array<[string, number]>;
  /** #6748: keys with an open guest session (no login packet needed). */
  guestSessions: string[];
}

function makeFakeManager(init: Partial<FakeManagerState>): MeshCoreManager & { _state: FakeManagerState } {
  const state: FakeManagerState = {
    sourceId: 'src-a',
    connected: true,
    lastMeshTxAt: 0,
    lastRequestedKey: null,
    recordsToReturn: [{ channel: 1, type: 116, value: 3.7 }],
    statusToReturn: null,
    guestLoginCalledFor: [],
    guestLoginResult: true,
    callOrder: [],
    receiveOnly: false,
    reserved: false,
    knownPaths: [],
    floodBudget: 100,
    floodClaims: [],
    guestSessions: [],
    ...init,
  };
  const m: any = {
    sourceId: state.sourceId,
    hasKnownOutPath: (pk: string) => state.knownPaths.includes(pk),
    hasGuestSession: (pk: string) => state.guestSessions.includes(pk),
    getAutoFloodBudgetRemaining: async () => state.floodBudget,
    noteAutoFloodSkip: () => undefined,
    claimAutomaticFloodSlot: async (pk: string, _kind: string, count: number = 1) => {
      if (state.knownPaths.includes(pk)) return { allowed: true, flood: false };
      if (state.floodBudget < count) return { allowed: false, flood: true };
      state.floodBudget -= count;
      state.floodClaims.push([pk, count]);
      return { allowed: true, flood: true };
    },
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
    recordMeshTx: (when: number = Date.now()) => {
      state.lastMeshTxAt = when;
    },
    requestRemoteTelemetry: async (publicKey: string) => {
      state.callOrder.push('requestRemoteTelemetry');
      state.lastRequestedKey = publicKey;
      return state.recordsToReturn;
    },
    requestNodeStatus: async (_publicKey: string) => {
      state.callOrder.push('requestNodeStatus');
      return state.statusToReturn;
    },
    ensureGuestLogin: async (publicKey: string) => {
      state.callOrder.push('ensureGuestLogin');
      state.guestLoginCalledFor.push(publicKey);
      return state.guestLoginResult;
    },
    _state: state,
  };
  return m as MeshCoreManager & { _state: FakeManagerState };
}

function makeRegistry(managers: MeshCoreManager[]): SourceManagerRegistry {
  return { getAllManagers: () => managers } as unknown as SourceManagerRegistry;
}

describe('MeshCoreRemoteTelemetryScheduler.tickOneManager', () => {
  it('skips disconnected managers', async () => {
    const manager = makeFakeManager({ connected: false });
    const insertSpy = vi.fn().mockResolvedValue(0);
    const getNodes = vi.fn();
    const markRequested = vi.fn();
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: getNodes,
          markTelemetryRequested: markRequested,
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => 10_000_000,
    });
    await scheduler.tickOneManager(manager);
    expect(getNodes).not.toHaveBeenCalled();
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('skips managers whose lastMeshTxAt is within the global minimum', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ lastMeshTxAt: now - 30_000 }); // 30s ago, < 60s minimum
    const getNodes = vi.fn().mockResolvedValue([
      makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
    ]);
    const markRequested = vi.fn();
    const insertSpy = vi.fn().mockResolvedValue(0);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: { getTelemetryEnabledNodes: getNodes, markTelemetryRequested: markRequested, upsertNode: vi.fn().mockResolvedValue(undefined), markHeard: vi.fn().mockResolvedValue(undefined) },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      minIntervalMs: MIN_INTERVAL_BETWEEN_REQUESTS_MS,
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(getNodes).not.toHaveBeenCalled();
    expect((manager as any)._state.lastRequestedKey).toBeNull();
  });

  it('does not skip on first-ever tick (lastMeshTxAt=0)', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ lastMeshTxAt: 0 });
    const getNodes = vi.fn().mockResolvedValue([
      makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
    ]);
    const markRequested = vi.fn();
    const insertSpy = vi.fn().mockResolvedValue(1);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: { getTelemetryEnabledNodes: getNodes, markTelemetryRequested: markRequested, upsertNode: vi.fn().mockResolvedValue(undefined), markHeard: vi.fn().mockResolvedValue(undefined) },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect((manager as any)._state.lastRequestedKey).toBe('a');
    expect(insertSpy).toHaveBeenCalledTimes(1);
  });

  it('issues at most one request per tick even with multiple eligible nodes', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({});
    const getNodes = vi.fn().mockResolvedValue([
      makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
      makeNode({ publicKey: 'b', telemetryEnabled: true, lastTelemetryRequestAt: null }),
      makeNode({ publicKey: 'c', telemetryEnabled: true, lastTelemetryRequestAt: null }),
    ]);
    const markRequested = vi.fn();
    const insertSpy = vi.fn().mockResolvedValue(1);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: { getTelemetryEnabledNodes: getNodes, markTelemetryRequested: markRequested, upsertNode: vi.fn().mockResolvedValue(undefined), markHeard: vi.fn().mockResolvedValue(undefined) },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(markRequested).toHaveBeenCalledTimes(1);
    expect(insertSpy).toHaveBeenCalledTimes(1);
  });

  it('stamps the per-node lastTelemetryRequestAt before issuing the RF call', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({});
    const callOrder: string[] = [];
    const markRequested = vi.fn(async () => {
      callOrder.push('mark');
    });
    const originalRequest = manager.requestRemoteTelemetry;
    manager.requestRemoteTelemetry = vi.fn(async (pk: string) => {
      callOrder.push('request');
      return originalRequest.call(manager, pk);
    }) as typeof manager.requestRemoteTelemetry;

    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: markRequested,
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(callOrder).toEqual(['mark', 'request']);
  });

  it('emits stored readings to the automation engine (#6237)', async () => {
    const manager = makeFakeManager({
      recordsToReturn: [{ channel: 1, type: 116, value: 4.1 }],
    });
    const emitSpy = vi.spyOn(dataEventEmitter, 'emitTelemetry').mockImplementation(() => {});
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
          markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => 10_000_000,
    });
    await scheduler.tickOneManager(manager);
    expect(emitSpy).toHaveBeenCalled();
    expect(emitSpy.mock.calls[0][2]).toBe(manager.sourceId);
    emitSpy.mockRestore();
  });

  it('does NOT write telemetry rows when the RF response is empty', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ recordsToReturn: [] });
    const insertSpy = vi.fn().mockResolvedValue(0);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('does NOT call requestNodeStatus or ensureGuestLogin for a Companion target', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({});
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'companion-a', telemetryEnabled: true, advType: 1, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(manager._state.callOrder).toEqual(['requestRemoteTelemetry']);
    expect(manager._state.guestLoginCalledFor).toEqual([]);
  });

  it('also requests status from a Repeater target and writes status rows', async () => {
    const now = 10_000_000;
    const status: MeshCoreStatus = {
      batteryMv: 3700,
      uptimeSecs: 12_345,
      queueLen: 2,
      lastRssi: -82,
      lastSnr: 9,
      packetsRecv: 1000,
      packetsSent: 800,
    };
    const manager = makeFakeManager({
      statusToReturn: status,
      recordsToReturn: [], // no LPP payload — common for stock repeaters
    });
    const insertSpy = vi.fn().mockResolvedValue(7);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-a', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(insertSpy).toHaveBeenCalledTimes(1);
    const rows = insertSpy.mock.calls[0][0] as Array<{ telemetryType: string; value: number }>;
    const types = rows.map((r) => r.telemetryType).sort();
    expect(types).toContain('mc_status_battery_volts');
    expect(types).toContain('mc_status_uptime_secs');
    expect(types).toContain('mc_status_queue_len');
    expect(types).toContain('mc_status_last_rssi');
    expect(types).toContain('mc_status_last_snr');
    const battery = rows.find((r) => r.telemetryType === 'mc_status_battery_volts');
    expect(battery?.value).toBe(3.7); // mV → V
  });

  it('runs guest-login BEFORE the LPP request on a Repeater target', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      statusToReturn: { batteryMv: 3500 },
      recordsToReturn: [{ channel: 1, type: 103, value: 21.5 }],
    });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-a', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(2) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(manager._state.callOrder).toEqual([
      'requestNodeStatus',
      'ensureGuestLogin',
      'requestRemoteTelemetry',
    ]);
    expect(manager._state.guestLoginCalledFor).toEqual(['rep-a']);
  });

  it('still attempts the LPP request when guest-login fails', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      statusToReturn: null,
      recordsToReturn: [{ channel: 1, type: 116, value: 3.4 }],
      guestLoginResult: false,
    });
    const insertSpy = vi.fn().mockResolvedValue(1);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-a', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(manager._state.callOrder).toContain('requestRemoteTelemetry');
    expect(insertSpy).toHaveBeenCalledTimes(1);
  });

  it('treats Room Server (advType=3) the same as Repeater (advType=2)', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ statusToReturn: { batteryMv: 4100 }, recordsToReturn: [] });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'room-a', telemetryEnabled: true, advType: 3, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(manager._state.callOrder).toContain('requestNodeStatus');
    expect(manager._state.guestLoginCalledFor).toEqual(['room-a']);
  });

  // Regression for #3417: batteryMv from requestNodeStatus must be persisted
  // to meshcore_nodes so getLowVoltageNodes() can find low-battery devices.
  it('persists batteryMv to meshcore_nodes when requestNodeStatus returns it', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      statusToReturn: { batteryMv: 3700, uptimeSecs: 500 },
      recordsToReturn: [],
    });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-a', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(2) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(upsertNode).toHaveBeenCalledWith(
      expect.objectContaining({ publicKey: 'rep-a', batteryMv: 3700 }),
      'src-a',
    );
    // #5131: the batteryMv write and the heard stamp are separate calls —
    // confirm the latter also fires on this path. The stamp goes through
    // markHeard (not upsertNode) so it picks up the monotonic guard.
    expect(markHeard).toHaveBeenCalledWith('src-a', 'rep-a', now);
  });

  it('does not persist batteryMv when requestNodeStatus returns no battery voltage', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      statusToReturn: { uptimeSecs: 500 }, // no batteryMv
      recordsToReturn: [{ channel: 1, type: 103, value: 21.5 }],
    });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-a', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    // #5131: a status/LPP response is still a live round-trip, so lastHeard
    // is refreshed even though there's no battery voltage to persist.
    expect(markHeard).toHaveBeenCalledWith('src-a', 'rep-a', now);
    expect(upsertNode).not.toHaveBeenCalledWith(expect.objectContaining({ batteryMv: expect.anything() }), 'src-a');
  });

  it('persists GPS position to meshcore_nodes when LPP response includes type 136', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      recordsToReturn: [
        { channel: 0, type: 136, value: { latitude: 48.8566, longitude: 2.3522, altitude: 35 } },
        { channel: 1, type: 103, value: 22.0 },
      ],
    });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'companion-b', telemetryEnabled: true, advType: 1, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(4) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(upsertNode).toHaveBeenCalledWith(
      expect.objectContaining({
        publicKey: 'companion-b',
        latitude: 48.8566,
        longitude: 2.3522,
        // Tagged telemetry-sourced (#3908) so this fix takes precedence over
        // the static contact/advert position on subsequent writes.
        positionSource: 'telemetry',
      }),
      'src-a',
    );
  });

  it('does not persist GPS position when LPP type 136 value is Null Island (0,0)', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      recordsToReturn: [
        { channel: 0, type: 136, value: { latitude: 0, longitude: 0, altitude: 0 } },
      ],
    });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'companion-c', telemetryEnabled: true, advType: 1, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(3) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    // #5131: an LPP response is still a live round-trip, so lastHeard is
    // refreshed even though the Null Island fix itself is discarded.
    expect(markHeard).toHaveBeenCalledWith('src-a', 'companion-c', now);
    expect(upsertNode).not.toHaveBeenCalledWith(expect.objectContaining({ latitude: expect.anything() }), 'src-a');
  });

  it('does not persist GPS position when LPP type 136 value lacks lat/lon fields', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      recordsToReturn: [
        { channel: 0, type: 136, value: { altitude: 35 } }, // lat/lon missing
      ],
    });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'companion-d', telemetryEnabled: true, advType: 1, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    // #5131: an LPP response is still a live round-trip, so lastHeard is
    // refreshed even though there's no usable GPS fix to persist.
    expect(markHeard).toHaveBeenCalledWith('src-a', 'companion-d', now);
    expect(upsertNode).not.toHaveBeenCalledWith(expect.objectContaining({ latitude: expect.anything() }), 'src-a');
  });

  it('does not insert when both status and LPP are empty on a Repeater', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ statusToReturn: null, recordsToReturn: [] });
    const insertSpy = vi.fn().mockResolvedValue(0);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-a', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode: vi.fn().mockResolvedValue(undefined),
        markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  // Regression for #5131: a node that only ever answers telemetry polls (no
  // adverts, no messages) must still be considered "heard" — otherwise
  // inactiveNodeNotificationService flags it as inactive despite a live
  // round-trip minutes earlier.
  it('persists lastHeard when a status response is received, even with no LPP records', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      statusToReturn: { uptimeSecs: 500 },
      recordsToReturn: [],
    });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-e', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(markHeard).toHaveBeenCalledWith('src-a', 'rep-e', now);
  });

  it('persists lastHeard when LPP records are received, even with no status response', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({
      statusToReturn: null,
      recordsToReturn: [{ channel: 1, type: 103, value: 21.5 }],
    });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'companion-f', telemetryEnabled: true, advType: 1, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(markHeard).toHaveBeenCalledWith('src-a', 'companion-f', now);
  });

  it('does not persist lastHeard when both status and LPP are empty', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ statusToReturn: null, recordsToReturn: [] });
    const upsertNode = vi.fn().mockResolvedValue(undefined);
    const markHeard = vi.fn().mockResolvedValue(undefined);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue([
            makeNode({ publicKey: 'rep-g', telemetryEnabled: true, advType: 2, lastTelemetryRequestAt: null }),
          ]),
          markTelemetryRequested: vi.fn(),
          upsertNode,
          markHeard,
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(0) },
      },
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(upsertNode).not.toHaveBeenCalled();
    // #5131: an empty/timed-out round-trip is not evidence of anything, so
    // nothing is stamped as heard either.
    expect(markHeard).not.toHaveBeenCalled();
  });
});

describe('statusToTelemetryRows', () => {
  it('maps the headline operational fields with sensible units', () => {
    const status: MeshCoreStatus = {
      batteryMv: 3850,
      uptimeSecs: 7200,
      queueLen: 3,
      noiseFloor: -110,
      lastRssi: -75,
      lastSnr: 12,
      packetsRecv: 5000,
      packetsSent: 4200,
      airTimeSecs: 350,
      sentFlood: 100,
      sentDirect: 4100,
      recvFlood: 800,
      recvDirect: 4200,
      errors: 2,
      directDups: 7,
      floodDups: 11,
    };
    const rows = statusToTelemetryRows(status, 'pk', 99, 1_700_000_000);
    const byType = new Map(rows.map((r) => [r.telemetryType, r]));

    expect(byType.get('mc_status_battery_volts')?.value).toBe(3.85);
    expect(byType.get('mc_status_battery_volts')?.unit).toBe('V');
    expect(byType.get('mc_status_uptime_secs')?.value).toBe(7200);
    expect(byType.get('mc_status_uptime_secs')?.unit).toBe('s');
    expect(byType.get('mc_status_queue_len')?.value).toBe(3);
    expect(byType.get('mc_status_last_rssi')?.unit).toBe('dBm');
    expect(byType.get('mc_status_last_snr')?.unit).toBe('dB');
    expect(byType.get('mc_status_packets_recv')?.value).toBe(5000);
    expect(byType.get('mc_status_errors')?.value).toBe(2);
    expect(byType.get('mc_status_flood_dups')?.value).toBe(11);
    expect(rows.every((r) => r.nodeId === 'pk' && r.nodeNum === 99 && r.timestamp === 1_700_000_000)).toBe(true);
  });

  it('maps the RepeaterStats counters added by firmware v1.8 / v1.12 (#5125)', () => {
    const rows = statusToTelemetryRows(
      { rxAirTimeSecs: 456, recvErrors: 12 },
      'pk',
      1,
      1_700_000_000,
    );
    const byType = new Map(rows.map((r) => [r.telemetryType, r]));
    expect(byType.get('mc_status_rx_air_time_secs')?.value).toBe(456);
    expect(byType.get('mc_status_rx_air_time_secs')?.unit).toBe('s');
    expect(byType.get('mc_status_recv_errors')?.value).toBe(12);
  });

  it('emits no rows for the new counters on firmware that never sends them (#5125)', () => {
    const rows = statusToTelemetryRows({ batteryMv: 3700 }, 'pk', 1, 0);
    const types = rows.map((r) => r.telemetryType);
    expect(types).not.toContain('mc_status_rx_air_time_secs');
    expect(types).not.toContain('mc_status_recv_errors');
  });

  it('skips undefined fields rather than emitting NaN rows', () => {
    const rows = statusToTelemetryRows({ batteryMv: 3700 }, 'pk', 1, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0].telemetryType).toBe('mc_status_battery_volts');
  });

  it('preserves zero values (uptime starts at 0 and that is meaningful)', () => {
    const rows = statusToTelemetryRows({ uptimeSecs: 0, queueLen: 0 }, 'pk', 1, 0);
    const types = rows.map((r) => r.telemetryType).sort();
    expect(types).toEqual(['mc_status_queue_len', 'mc_status_uptime_secs']);
  });
});

// ============ Receive-only (#4547 WP3) ============

describe('MeshCoreRemoteTelemetryScheduler.tickOneManager — receive-only (#4547)', () => {
  it('returns before requestNodeStatus/ensureGuestLogin/requestRemoteTelemetry when receive-only', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ lastMeshTxAt: 0, receiveOnly: true });
    const getNodes = vi.fn().mockResolvedValue([
      makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
    ]);
    const markRequested = vi.fn();
    const insertSpy = vi.fn().mockResolvedValue(0);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: { getTelemetryEnabledNodes: getNodes, markTelemetryRequested: markRequested, upsertNode: vi.fn().mockResolvedValue(undefined), markHeard: vi.fn().mockResolvedValue(undefined) },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });

    await scheduler.tickOneManager(manager);

    // The skip fires before even reading eligible nodes — no DB read, no
    // stamp, no request of any kind.
    expect(getNodes).not.toHaveBeenCalled();
    expect(markRequested).not.toHaveBeenCalled();
    expect((manager as any)._state.callOrder).toEqual([]);
    expect((manager as any)._state.lastRequestedKey).toBeNull();
  });

  it('a connected, non-receive-only manager still ticks normally (non-vacuous negative)', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ lastMeshTxAt: 0, receiveOnly: false });
    const getNodes = vi.fn().mockResolvedValue([
      makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null }),
    ]);
    const markRequested = vi.fn().mockResolvedValue(undefined);
    const insertSpy = vi.fn().mockResolvedValue(1);
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: { getTelemetryEnabledNodes: getNodes, markTelemetryRequested: markRequested, upsertNode: vi.fn().mockResolvedValue(undefined), markHeard: vi.fn().mockResolvedValue(undefined) },
        telemetry: { insertTelemetryBatch: insertSpy },
      },
      now: () => now,
    });

    await scheduler.tickOneManager(manager);

    expect(getNodes).toHaveBeenCalled();
    expect((manager as any)._state.callOrder).toContain('requestRemoteTelemetry');
  });
});

// ============ Retry-burst / cooldown (#6033) ============

describe('resolveRetryConfig', () => {
  it('uses the approved defaults (90s / 5 / 30m) on absent values', () => {
    const cfg = resolveRetryConfig({});
    expect(cfg.retryDelayMs).toBe(DEFAULT_RETRY_DELAY_SECONDS * 1000);
    expect(cfg.maxAttempts).toBe(DEFAULT_RETRY_MAX_ATTEMPTS);
    expect(cfg.cooldownMs).toBe(DEFAULT_RETRY_COOLDOWN_MINUTES * 60_000);
    expect(cfg).toEqual(DEFAULT_RETRY_CONFIG);
  });

  it('parses and clamps per-source overrides', () => {
    const cfg = resolveRetryConfig({ delaySeconds: '120', maxAttempts: '3', cooldownMinutes: '10' });
    expect(cfg.retryDelayMs).toBe(120_000);
    expect(cfg.maxAttempts).toBe(3);
    expect(cfg.cooldownMs).toBe(10 * 60_000);
  });

  it('falls back to defaults on non-positive / garbage values', () => {
    const cfg = resolveRetryConfig({ delaySeconds: '0', maxAttempts: '-2', cooldownMinutes: 'x' });
    expect(cfg).toEqual(DEFAULT_RETRY_CONFIG);
  });
});

describe('isNodeEligible / isInRetryBurst — retry policy', () => {
  const now = 100_000_000;

  it('a node with a fresh miss is eligible again after the retry delay, not the full interval', () => {
    // interval 60min; one miss; last request 95s ago → inside interval but past 90s retry delay.
    const node = makeNode({
      telemetryIntervalMinutes: 60,
      telemetryMissCount: 1,
      lastTelemetryRequestAt: now - 95_000,
    });
    expect(isInRetryBurst(node, now)).toBe(true);
    expect(isNodeEligible(node, now)).toBe(true);
  });

  it('a freshly-missed node is NOT eligible before the retry delay elapses', () => {
    const node = makeNode({
      telemetryIntervalMinutes: 60,
      telemetryMissCount: 1,
      lastTelemetryRequestAt: now - 30_000, // only 30s ago, < 90s
    });
    expect(isNodeEligible(node, now)).toBe(false);
  });

  it('a node in an active cooldown is never eligible, regardless of interval', () => {
    const node = makeNode({
      telemetryIntervalMinutes: 1,
      telemetryMissCount: 0,
      lastTelemetryRequestAt: now - 10 * 60_000, // far past the 1-min interval
      telemetryCooldownUntil: now + 5 * 60_000, // 5 min of cooldown left
    });
    expect(isInRetryBurst(node, now)).toBe(false);
    expect(isNodeEligible(node, now)).toBe(false);
  });

  it('resumes the normal interval once the cooldown has expired', () => {
    const node = makeNode({
      telemetryIntervalMinutes: 10,
      telemetryMissCount: 0,
      lastTelemetryRequestAt: now - 11 * 60_000,
      telemetryCooldownUntil: now - 1000, // expired
    });
    expect(isNodeEligible(node, now)).toBe(true);
  });
});

describe('pickMostOverdue — due normal nodes take priority over retries', () => {
  const now = 100_000_000;

  it('prefers a normal-interval-due node over a retry-burst node', () => {
    const retryNode = makeNode({
      publicKey: 'retry',
      telemetryIntervalMinutes: 60,
      telemetryMissCount: 2,
      lastTelemetryRequestAt: now - 10 * 60_000, // long past the 90s retry delay
    });
    const normalNode = makeNode({
      publicKey: 'normal',
      telemetryIntervalMinutes: 5,
      telemetryMissCount: 0,
      lastTelemetryRequestAt: now - 6 * 60_000, // just past its interval
    });
    const picked = pickMostOverdue([retryNode, normalNode], now);
    expect(picked?.publicKey).toBe('normal');
  });

  it('falls back to a retry node when no normal node is due', () => {
    const retryNode = makeNode({
      publicKey: 'retry',
      telemetryIntervalMinutes: 60,
      telemetryMissCount: 2,
      lastTelemetryRequestAt: now - 10 * 60_000,
    });
    const notDue = makeNode({
      publicKey: 'notdue',
      telemetryIntervalMinutes: 60,
      telemetryMissCount: 0,
      lastTelemetryRequestAt: now - 60_000, // 1 min ago, not due
    });
    expect(pickMostOverdue([retryNode, notDue], now)?.publicKey).toBe('retry');
  });
});

describe('MeshCoreRemoteTelemetryScheduler — retry accounting', () => {
  function makeRetryDb(opts: {
    nodes: DbMeshCoreNode[];
    written: number;
    settings?: Record<string, string>;
  }) {
    const markTelemetrySuccess = vi.fn().mockResolvedValue(undefined);
    const setTelemetryRetryState = vi.fn().mockResolvedValue(undefined);
    const markTelemetryRequested = vi.fn().mockResolvedValue(undefined);
    const settingsMap = opts.settings ?? {};
    return {
      spies: { markTelemetrySuccess, setTelemetryRetryState, markTelemetryRequested },
      database: {
        meshcore: {
          getTelemetryEnabledNodes: vi.fn().mockResolvedValue(opts.nodes),
          markTelemetryRequested,
          markTelemetrySuccess,
          setTelemetryRetryState,
          upsertNode: vi.fn().mockResolvedValue(undefined),
          markHeard: vi.fn().mockResolvedValue(undefined),
        },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(opts.written) },
        settings: {
          getSettingForSource: vi.fn(async (_sourceId: string | null | undefined, key: string) =>
            key in settingsMap ? settingsMap[key] : null,
          ),
        },
      },
    };
  }

  it('records a miss (missCount=1, no cooldown) when the poll returns no rows', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ recordsToReturn: [] });
    const node = makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null, telemetryMissCount: 0 });
    const { spies, database } = makeRetryDb({ nodes: [node], written: 0 });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database,
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(spies.markTelemetrySuccess).not.toHaveBeenCalled();
    expect(spies.setTelemetryRetryState).toHaveBeenCalledWith(
      'src-a',
      'a',
      { missCount: 1, cooldownUntil: null },
      now,
    );
  });

  it('after the 5th miss, arms a 30-minute cooldown and resets the counter', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ recordsToReturn: [] });
    // 4 misses already recorded → this empty poll is the 5th.
    const node = makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null, telemetryMissCount: 4 });
    const { spies, database } = makeRetryDb({ nodes: [node], written: 0 });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database,
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(spies.setTelemetryRetryState).toHaveBeenCalledWith(
      'src-a',
      'a',
      { missCount: 0, cooldownUntil: now + DEFAULT_RETRY_COOLDOWN_MINUTES * 60_000 },
      now,
    );
  });

  it('a successful poll resets the counter via markTelemetrySuccess', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ recordsToReturn: [{ channel: 1, type: 116, value: 3.7 }] });
    const node = makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null, telemetryMissCount: 3 });
    const { spies, database } = makeRetryDb({ nodes: [node], written: 1 });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database,
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(spies.markTelemetrySuccess).toHaveBeenCalledWith('src-a', 'a', now);
    expect(spies.setTelemetryRetryState).not.toHaveBeenCalled();
  });

  it('honours a per-source retry-attempt override from settings', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({ recordsToReturn: [] });
    // maxAttempts overridden to 2; node already has 1 miss → this empty poll is the 2nd → cooldown.
    const node = makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null, telemetryMissCount: 1 });
    const { spies, database } = makeRetryDb({
      nodes: [node],
      written: 0,
      settings: { telemetryRetryMaxAttempts: '2', telemetryRetryCooldownMinutes: '10' },
    });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database,
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(spies.setTelemetryRetryState).toHaveBeenCalledWith(
      'src-a',
      'a',
      { missCount: 0, cooldownUntil: now + 10 * 60_000 },
      now,
    );
    // Confirms the scheduler read the PER-SOURCE key (#5080), not a bare global.
    expect(database.settings.getSettingForSource).toHaveBeenCalledWith('src-a', 'telemetryRetryMaxAttempts');
  });

  it('survives a restart: a persisted cooldown still blocks a fresh scheduler and is not reset', async () => {
    const now = 10_000_000;
    const manager = makeFakeManager({});
    // Simulate the DB row as it would be re-read after a process restart: a
    // cooldown written before the restart is still in the future.
    const node = makeNode({
      publicKey: 'a',
      telemetryEnabled: true,
      telemetryIntervalMinutes: 1,
      lastTelemetryRequestAt: now - 10 * 60_000,
      telemetryMissCount: 0,
      telemetryCooldownUntil: now + 20 * 60_000,
    });
    const { spies, database } = makeRetryDb({ nodes: [node], written: 1 });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database,
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    // No request issued, cooldown untouched, no re-arm.
    expect(spies.markTelemetryRequested).not.toHaveBeenCalled();
    expect(spies.setTelemetryRetryState).not.toHaveBeenCalled();
    expect(spies.markTelemetrySuccess).not.toHaveBeenCalled();
    expect((manager as any)._state.lastRequestedKey).toBeNull();
  });

  it('a retry-eligible node still respects the per-source 60s gate', async () => {
    const now = 10_000_000;
    // Manager transmitted 30s ago → under the 60s minimum, so even a
    // retry-eligible node must be skipped (airtime never exceeds the ceiling).
    const manager = makeFakeManager({ lastMeshTxAt: now - 30_000 });
    const node = makeNode({
      publicKey: 'a',
      telemetryEnabled: true,
      telemetryMissCount: 1,
      lastTelemetryRequestAt: now - 95_000, // past 90s retry delay
    });
    const { spies, database } = makeRetryDb({ nodes: [node], written: 0 });
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database,
      minIntervalMs: MIN_INTERVAL_BETWEEN_REQUESTS_MS,
      now: () => now,
    });
    await scheduler.tickOneManager(manager);
    expect(spies.markTelemetryRequested).not.toHaveBeenCalled();
    expect(spies.setTelemetryRetryState).not.toHaveBeenCalled();
  });
});

describe('MeshCoreRemoteTelemetryScheduler — manual reservation (#6493)', () => {
  const now = 10_000_000;
  function setup(manager: any, onGetNodes?: () => void) {
    const getNodes = vi.fn().mockImplementation(async () => {
      onGetNodes?.();
      return [makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null })];
    });
    const markRequested = vi.fn();
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: { getTelemetryEnabledNodes: getNodes, markTelemetryRequested: markRequested, upsertNode: vi.fn().mockResolvedValue(undefined), markHeard: vi.fn().mockResolvedValue(undefined) },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    return { scheduler, getNodes, markRequested };
  }

  it('skips the tick while a reservation is held: no read, no mark, no send', async () => {
    const manager = makeFakeManager({ lastMeshTxAt: 0, reserved: true });
    const { scheduler, getNodes, markRequested } = setup(manager);
    await scheduler.tickOneManager(manager);
    expect(getNodes).not.toHaveBeenCalled();
    expect(markRequested).not.toHaveBeenCalled();
    expect((manager as any)._state.lastRequestedKey).toBeNull();
  });

  it('a reservation that appears during the DB read blocks the claim: no mark, no send', async () => {
    const manager = makeFakeManager({ lastMeshTxAt: 0 });
    const { scheduler, markRequested } = setup(manager, () => { (manager as any)._state.reserved = true; });
    await scheduler.tickOneManager(manager);
    expect(markRequested).not.toHaveBeenCalled();
    expect((manager as any)._state.lastRequestedKey).toBeNull();
    expect((manager as any)._state.lastMeshTxAt).toBe(0);
  });

  it('with no reservation it claims, marks and sends as before', async () => {
    const manager = makeFakeManager({ lastMeshTxAt: 0 });
    const { scheduler, markRequested } = setup(manager);
    await scheduler.tickOneManager(manager);
    expect(markRequested).toHaveBeenCalledWith('src-a', 'a', now);
    expect((manager as any)._state.lastRequestedKey).toBe('a');
  });
});

describe('MeshCoreRemoteTelemetryScheduler — flood budget (#6748)', () => {
  const now = 10_000_000;
  function setup(manager: any, nodes: DbMeshCoreNode[]) {
    const markRequested = vi.fn();
    const scheduler = new MeshCoreRemoteTelemetryScheduler({
      registry: makeRegistry([manager]),
      database: {
        meshcore: { getTelemetryEnabledNodes: vi.fn().mockResolvedValue(nodes), markTelemetryRequested: markRequested, upsertNode: vi.fn().mockResolvedValue(undefined), markHeard: vi.fn().mockResolvedValue(undefined) },
        telemetry: { insertTelemetryBatch: vi.fn().mockResolvedValue(1) },
      },
      now: () => now,
    });
    return { scheduler, markRequested };
  }

  it('claims one flood slot for a companion with no known path', async () => {
    const manager = makeFakeManager({ floodBudget: 3 });
    const { scheduler } = setup(manager, [makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null })]);
    await scheduler.tickOneManager(manager);
    expect((manager as any)._state.floodClaims).toEqual([['a', 1]]);
    expect((manager as any)._state.lastRequestedKey).toBe('a');
  });

  it('a direct-routed target is not counted', async () => {
    const manager = makeFakeManager({ floodBudget: 3, knownPaths: ['a'] });
    const { scheduler } = setup(manager, [makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null })]);
    await scheduler.tickOneManager(manager);
    expect((manager as any)._state.floodClaims).toEqual([]);
    expect((manager as any)._state.lastRequestedKey).toBe('a');
  });

  it('with the budget spent, polls a direct target instead of the flood one', async () => {
    const manager = makeFakeManager({ floodBudget: 0, knownPaths: ['direct'] });
    const { scheduler, markRequested } = setup(manager, [
      makeNode({ publicKey: 'flood', telemetryEnabled: true, lastTelemetryRequestAt: null }),
      makeNode({ publicKey: 'direct', telemetryEnabled: true, telemetryIntervalMinutes: 60, lastTelemetryRequestAt: now - 2 * 60 * 60_000 }),
    ]);
    await scheduler.tickOneManager(manager);
    expect(markRequested).toHaveBeenCalledWith('src-a', 'direct', now);
    expect((manager as any)._state.lastRequestedKey).toBe('direct');
  });

  it('sends nothing when only flood targets remain and the budget is spent', async () => {
    const manager = makeFakeManager({ floodBudget: 0 });
    const { scheduler, markRequested } = setup(manager, [makeNode({ publicKey: 'a', telemetryEnabled: true, lastTelemetryRequestAt: null })]);
    await scheduler.tickOneManager(manager);
    expect(markRequested).not.toHaveBeenCalled();
    expect((manager as any)._state.lastRequestedKey).toBeNull();
    expect((manager as any)._state.lastMeshTxAt).toBe(0);
  });

  it('a repeater poll claims status + guest login + LPP up front (3)', async () => {
    const manager = makeFakeManager({ floodBudget: 10 });
    const { scheduler } = setup(manager, [makeNode({ publicKey: 'r', advType: 2, telemetryEnabled: true, lastTelemetryRequestAt: null })]);
    await scheduler.tickOneManager(manager);
    expect((manager as any)._state.floodClaims).toEqual([['r', 3]]);
  });

  it('a repeater with an open guest session claims status + LPP (2)', async () => {
    const manager = makeFakeManager({ floodBudget: 10, guestSessions: ['r'] });
    const { scheduler } = setup(manager, [makeNode({ publicKey: 'r', advType: 2, telemetryEnabled: true, lastTelemetryRequestAt: null })]);
    await scheduler.tickOneManager(manager);
    expect((manager as any)._state.floodClaims).toEqual([['r', 2]]);
  });

  it('sends nothing when the budget cannot cover the whole repeater poll', async () => {
    const manager = makeFakeManager({ floodBudget: 2 });
    const { scheduler, markRequested } = setup(manager, [makeNode({ publicKey: 'r', advType: 2, telemetryEnabled: true, lastTelemetryRequestAt: null })]);
    await scheduler.tickOneManager(manager);
    expect(markRequested).not.toHaveBeenCalled();
    expect((manager as any)._state.callOrder).toEqual([]);
  });
});
