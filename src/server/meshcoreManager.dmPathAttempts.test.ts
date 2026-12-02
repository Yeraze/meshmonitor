/**
 * DM path-attempt log (#6634): every DM attempt records the route it used and
 * settles to delivered (ack) or timeout (retry timer), so the path suggester
 * can learn which links work. The #3977 flood retry resets the path first, so
 * that attempt is logged as a flood. The log must never affect delivery.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import databaseService from '../services/database.js';

const PUBKEY = 'bob'.padEnd(64, '0');

function makeManager(contact: Record<string, unknown>) {
  const m = new MeshCoreManager('test-source');
  (m as any).deviceType = MeshCoreDeviceType.COMPANION;
  (m as any).connected = true;
  (m as any).contacts = new Map([[PUBKEY, { publicKey: PUBKEY, advName: 'Bob', ...contact }]]);
  const crcs = [111, 222, 333, 444];
  let i = 0;
  (m as any).sendBridgeCommand = async (cmd: string, params: Record<string, unknown>) => {
    if (cmd === 'send_message' && params.to) {
      const ackCrc = crcs[Math.min(i++, crcs.length - 1)];
      return { id: '1', success: true, data: { expectedAckCrc: ackCrc, estTimeout: 8000 } };
    }
    return { id: '1', success: true, data: {} };
  };
  vi.spyOn(databaseService, 'channels', 'get').mockReturnValue({
    getChannelById: vi.fn(async () => null),
    updateChannelScope: vi.fn(async () => {}),
    upsertChannel: vi.fn(async () => {}),
    getAllChannels: vi.fn(async () => []),
    deleteChannel: vi.fn(async () => {}),
  } as any);
  vi.spyOn(databaseService, 'settings', 'get').mockReturnValue({
    getSettingForSource: vi.fn(async () => null),
    setSourceSetting: vi.fn(async () => {}),
  } as any);
  const repo = {
    insertPending: vi.fn(async () => {}),
    resolve: vi.fn(async () => 1),
    deleteOlderThan: vi.fn(async () => {}),
  };
  vi.spyOn(databaseService, 'meshcoreDmPathAttempts', 'get').mockReturnValue(repo as any);
  return { manager: m, repo };
}

function sendConfirmed(m: MeshCoreManager, ackCode: number): void {
  // @ts-expect-error - exercising private method
  m.handleBridgeEvent({ event_type: 'send_confirmed', data: { ack_code: ackCode, round_trip_ms: 500 } });
}

describe('MeshCoreManager — DM path-attempt log (#6634)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('logs the cached path and settles it delivered on the ack', async () => {
    const { manager, repo } = makeManager({ outPath: 'a3,7f', pathLen: 2 });
    const res = await manager.sendMessageWithResult('hello', PUBKEY);
    expect(repo.insertPending).toHaveBeenCalledTimes(1);
    expect(repo.insertPending.mock.calls[0][0]).toMatchObject({
      sourceId: 'test-source', messageId: res.message?.id, contactPublicKey: PUBKEY, attempt: 0, pathHex: 'a3,7f', hashBytes: 1,
    });
    sendConfirmed(manager, 111);
    await vi.advanceTimersByTimeAsync(0);
    expect(repo.resolve).toHaveBeenCalledWith('test-source', res.message?.id, 0, 'delivered', expect.any(Number));
  });

  it('logs a direct contact as an empty path and an unknown one as a flood', async () => {
    const direct = makeManager({ outPath: '', pathLen: 0 });
    await direct.manager.sendMessageWithResult('hi', PUBKEY);
    expect(direct.repo.insertPending.mock.calls[0][0]).toMatchObject({ pathHex: '', hashBytes: null });
    vi.restoreAllMocks();
    const flood = makeManager({ outPath: null, pathLen: null });
    await flood.manager.sendMessageWithResult('hi', PUBKEY);
    expect(flood.repo.insertPending.mock.calls[0][0]).toMatchObject({ pathHex: null, hashBytes: null });
  });

  it('settles each timed-out attempt and logs the flood retry as a flood', async () => {
    const { manager, repo } = makeManager({ outPath: 'a3', pathLen: 1 });
    const res = await manager.sendMessageWithResult('hello', PUBKEY);
    await vi.advanceTimersByTimeAsync(10_000); // same-path #1
    await vi.advanceTimersByTimeAsync(10_000); // same-path #2
    await vi.advanceTimersByTimeAsync(10_000); // flood (path reset first)
    const inserts = repo.insertPending.mock.calls.map((c: any[]) => c[0]);
    expect(inserts.map((r: any) => r.attempt)).toEqual([0, 1, 2, 3]);
    expect(inserts.slice(0, 3).every((r: any) => r.pathHex === 'a3')).toBe(true);
    expect(inserts[3].pathHex).toBeNull();
    const timeouts = repo.resolve.mock.calls.filter((c: any[]) => c[3] === 'timeout').map((c: any[]) => c[2]);
    expect(timeouts).toEqual([0, 1, 2]);
    sendConfirmed(manager, 444);
    await vi.advanceTimersByTimeAsync(0);
    expect(repo.resolve).toHaveBeenLastCalledWith('test-source', res.message?.id, 3, 'delivered', expect.any(Number));
  });

  it('never blocks the send when the log is unavailable', async () => {
    const { manager } = makeManager({ outPath: 'a3', pathLen: 1 });
    vi.spyOn(databaseService, 'meshcoreDmPathAttempts', 'get').mockImplementation(() => {
      throw new Error('Database not initialized');
    });
    const res = await manager.sendMessageWithResult('hello', PUBKEY);
    expect(res.ok).toBe(true);
    expect((manager as any).pendingDmRetries.size).toBe(1);
  });
});
