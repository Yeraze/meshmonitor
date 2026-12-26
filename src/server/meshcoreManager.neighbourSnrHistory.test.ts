/**
 * MeshCoreManager.storeNeighbours keeps SNR history (#6948): only the rows a
 * read returned, on complete and partial reads, and a failed history write
 * never loses the neighbour set.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MeshCoreManager } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { NEIGHBOR_SNR_RETENTION_HOURS } from '../utils/meshcoreNeighborSnr.js';

const REP = 'a'.repeat(64);
const N1 = 'b'.repeat(64);
const N2 = 'c'.repeat(64);

describe('storeNeighbours SNR history (#6948)', () => {
  let manager: MeshCoreManager;
  const history = () => vi.mocked(databaseService.meshcoreNeighborSnr.insertReadings);
  const prune = () => vi.mocked(databaseService.meshcoreNeighborSnr.deleteOlderThan);
  const snapshot = () => vi.mocked(databaseService.meshcore.insertNeighborsBatch);
  const read = [{ publicKeyPrefix: N1.slice(0, 16), heardSecondsAgo: 30, snr: 6.5 }];

  beforeEach(() => {
    manager = new MeshCoreManager('src-1');
    vi.spyOn(manager, 'resolveNeighbours').mockImplementation((rows) =>
      rows.map((n) => ({ ...n, name: null, fullPublicKey: n.publicKeyPrefix.padEnd(64, n.publicKeyPrefix[0]) })));
    vi.spyOn(databaseService.meshcoreNeighborSnr, 'insertReadings').mockResolvedValue(undefined);
    vi.spyOn(databaseService.meshcoreNeighborSnr, 'deleteOlderThan').mockResolvedValue(undefined);
    vi.spyOn(databaseService.meshcore, 'insertNeighborsBatch').mockResolvedValue(undefined);
    vi.spyOn(databaseService.meshcore, 'getNeighborsForReporter').mockResolvedValue([
      { neighborPublicKey: N2, snr: 1, lastHeardSecs: 5, timestamp: Date.now() },
    ]);
  });
  afterEach(() => vi.restoreAllMocks());

  it('records a complete read', async () => {
    await manager.storeNeighbours(REP, read, 1, true);
    expect(history()).toHaveBeenCalledWith('src-1', REP, [{ neighborPublicKey: N1, snr: 6.5, lastHeardSecs: 30 }], expect.any(Number));
  });

  it('records only the fresh rows of a partial read, not the carried ones', async () => {
    await manager.storeNeighbours(REP, read, 2, false);
    expect(history().mock.calls[0][2].map((r) => r.neighborPublicKey)).toEqual([N1]);
    expect(snapshot().mock.calls[0][2].map((r) => r.neighborPublicKey)).toContain(N2);
  });

  it('prunes past the retention window at most once per interval', async () => {
    await manager.storeNeighbours(REP, read, 1, true);
    await manager.storeNeighbours(REP, read, 1, true);
    expect(prune()).toHaveBeenCalledTimes(1);
    const age = Date.now() - prune().mock.calls[0][1];
    expect(Math.round(age / 3_600_000)).toBe(NEIGHBOR_SNR_RETENTION_HOURS);
  });

  it('tries a failed prune again on the next read', async () => {
    prune().mockRejectedValueOnce(new Error('locked'));
    await manager.storeNeighbours(REP, read, 1, true);
    await manager.storeNeighbours(REP, read, 1, true);
    expect(prune()).toHaveBeenCalledTimes(2);
  });

  it('still stores the neighbour set when the history write fails', async () => {
    history().mockRejectedValueOnce(new Error('disk full'));
    await expect(manager.storeNeighbours(REP, read, 1, true)).resolves.toMatchObject({ stored: 'replaced' });
    expect(snapshot()).toHaveBeenCalledTimes(1);
  });
});
