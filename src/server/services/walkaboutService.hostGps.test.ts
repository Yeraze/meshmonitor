/**
 * Walkabout host GPS sessions (#6604). The repository and the feed are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const repo = vi.hoisted(() => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  getOpenSession: vi.fn(),
  getOpenSessionsAllSources: vi.fn(),
  endSession: vi.fn(),
  deleteSession: vi.fn(),
  insertSample: vi.fn(),
  getLatestSample: vi.fn(),
  recordReception: vi.fn(),
  getCounts: vi.fn(),
}));
const getSettingForSource = vi.hoisted(() => vi.fn());
const getManager = vi.hoisted(() => vi.fn());
type FixCb = (fix: { latitude: number; longitude: number; accuracyM: number }, at: number) => void;
const feeds = vi.hoisted(() => [] as Array<{ cfg: unknown; onFix: FixCb; stop: ReturnType<typeof vi.fn> }>);

vi.mock('../../services/database.js', () => ({
  default: { coverageWalkabout: repo, settings: { getSettingForSource }, nodes: { getAllNodes: vi.fn() }, meshcore: { getNodesBySource: vi.fn() } },
}));
vi.mock('../sourceManagerRegistry.js', () => ({ sourceManagerRegistry: { getManager } }));
vi.mock('@michaelhart/meshcore-decoder', () => ({ Ed25519SignatureVerifier: { verifyAdvertisementSignature: vi.fn() } }));
vi.mock('./walkaboutHostGps.js', () => ({
  createHostGpsFeed: (cfg: unknown, onFix: FixCb) => {
    const f = { cfg, onFix, stop: vi.fn() };
    feeds.push(f);
    return {
      stop: f.stop,
      status: () => ({ provider: 'gpsd', state: 'connected', lastFixAt: null, accuracyM: null, error: null }),
    };
  },
}));

import { WalkaboutService } from './walkaboutService.js';

const NOW = 1_760_000_000_000;
const CAP = 2 * 3_600_000;
const SRC = 'src-a';
const USER = 7;
const GPSD = JSON.stringify({ provider: 'gpsd', host: 'localhost', port: 2947 });
const tick = () => new Promise((r) => setImmediate(r));

const sessionRow = (over: Record<string, unknown> = {}) => ({
  id: 'sess-1', sourceId: SRC, name: null, startedAt: NOW, endedAt: null, endReason: null, startedBy: USER,
  createdAt: NOW, updatedAt: NOW, importId: null, positionSource: null, ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  feeds.length = 0;
  getManager.mockReturnValue({ sourceType: 'meshtastic_tcp' });
  getSettingForSource.mockResolvedValue(GPSD);
  repo.getOpenSessionsAllSources.mockResolvedValue([]);
  repo.getOpenSession.mockResolvedValue(null);
  repo.createSession.mockImplementation(async (p: any) => sessionRow({ id: p.id, startedAt: p.startedAt, positionSource: p.positionSource ?? null }));
  repo.getSession.mockImplementation(async (_s: string, id: string) => sessionRow({ id, positionSource: 'host' }));
  repo.endSession.mockResolvedValue(true);
  repo.deleteSession.mockResolvedValue(true);
  repo.insertSample.mockImplementation(async (r: any) => ({ id: 42, ...r }));
  repo.getLatestSample.mockResolvedValue(null);
  repo.getCounts.mockResolvedValue({ samples: 1, receptions: 0, nodes: 0, lastSampleAt: NOW });
});
afterEach(() => vi.useRealTimers());

async function ready(): Promise<WalkaboutService> {
  const svc = new WalkaboutService();
  await svc.init(NOW);
  return svc;
}

describe('host GPS sessions', () => {
  it('a host start with no host GPS set up is refused and leaves nothing behind', async () => {
    getSettingForSource.mockResolvedValue(null);
    const svc = await ready();
    await expect(svc.startSession(SRC, USER, null, NOW, 'host')).rejects.toMatchObject({ code: 'WALKABOUT_HOST_GPS_UNCONFIGURED' });
    expect(repo.createSession).not.toHaveBeenCalled();
    getSettingForSource.mockResolvedValue(JSON.stringify({ provider: 'browser' }));
    await expect(svc.startSession(SRC, USER, null, NOW, 'host')).rejects.toMatchObject({ code: 'WALKABOUT_HOST_GPS_UNCONFIGURED' });
    await expect(svc.startSession(SRC, USER, null, NOW)).resolves.toBeTruthy();
    expect(feeds).toHaveLength(0);
  });

  it('a host start stores positionSource and opens one feed with the source config', async () => {
    const svc = await ready();
    const row = await svc.startSession(SRC, USER, null, NOW, 'host');
    expect(repo.createSession).toHaveBeenCalledWith(expect.objectContaining({ positionSource: 'host' }));
    expect(feeds).toHaveLength(1);
    expect(feeds[0].cfg).toEqual({ provider: 'gpsd', host: 'localhost', port: 2947 });
    expect(svc.getHostStatus(SRC, row.id)).toMatchObject({ state: 'connected' });
  });

  it('a fix from the feed goes through the sample filters with server time and age 0', async () => {
    const svc = await ready();
    const row = await svc.startSession(SRC, USER, null, NOW, 'host');
    feeds[0].onFix({ latitude: 30, longitude: -97, accuracyM: 4 }, NOW + 1000);
    await tick();
    expect(repo.insertSample).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: row.id, latitude: 30, longitude: -97, accuracyM: 4, deviceFixAt: NOW + 1000, fixAt: NOW + 1000,
    }));
    // Over the 100 m limit: dropped like a browser fix.
    feeds[0].onFix({ latitude: 30, longitude: -97, accuracyM: 150 }, NOW + 7000);
    await tick();
    expect(repo.insertSample).toHaveBeenCalledTimes(1);
  });

  it('a browser post to a host session is refused', async () => {
    const svc = await ready();
    const row = await svc.startSession(SRC, USER, null, NOW, 'host');
    await expect(svc.addSamples(SRC, row.id, USER, [{ latitude: 30, longitude: -97, accuracyM: 5, deviceFixAt: NOW, ageMs: 0 }], NOW))
      .rejects.toMatchObject({ code: 'WALKABOUT_HOST_GPS_SESSION' });
  });

  it('stop and delete close the feed; a fix after stop stores nothing', async () => {
    const svc = await ready();
    const row = await svc.startSession(SRC, USER, null, NOW, 'host');
    await svc.stopSession(SRC, row.id, NOW + 1000);
    expect(feeds[0].stop).toHaveBeenCalled();
    feeds[0].onFix({ latitude: 30, longitude: -97, accuracyM: 4 }, NOW + 2000);
    await tick();
    expect(repo.insertSample).not.toHaveBeenCalled();

    const again = await svc.startSession(SRC, USER, null, NOW + 3000, 'host');
    await svc.deleteSession(SRC, again.id);
    expect(feeds[1].stop).toHaveBeenCalled();
  });

  it('a fix past the cap ends the session at startedAt + cap and closes the feed', async () => {
    const svc = await ready();
    const row = await svc.startSession(SRC, USER, null, NOW, 'host');
    feeds[0].onFix({ latitude: 30, longitude: -97, accuracyM: 4 }, NOW + CAP + 1);
    await tick();
    expect(repo.endSession).toHaveBeenCalledWith(SRC, row.id, NOW + CAP, 'cap');
    expect(feeds[0].stop).toHaveBeenCalled();
    expect(repo.insertSample).not.toHaveBeenCalled();
  });

  it('a restart resumes the feed of an in-cap host session; a browser session gets none', async () => {
    repo.getOpenSessionsAllSources.mockResolvedValue([
      sessionRow({ id: 'h', positionSource: 'host', startedAt: NOW - 60_000 }),
      sessionRow({ id: 'b', sourceId: 'src-b', startedAt: NOW - 60_000 }),
    ]);
    const svc = await ready();
    expect(feeds).toHaveLength(1);
    expect(svc.getHostStatus(SRC, 'h')).toMatchObject({ state: 'connected' });
    expect(svc.getHostStatus('src-b', 'b')).toBeNull();
  });

  it('a restart with the setting removed keeps the session live and reports why it has no fixes', async () => {
    getSettingForSource.mockResolvedValue(null);
    repo.getOpenSessionsAllSources.mockResolvedValue([sessionRow({ id: 'h', positionSource: 'host', startedAt: NOW - 60_000 })]);
    const svc = await ready();
    expect(feeds).toHaveLength(0);
    expect(svc.getHostStatus(SRC, 'h')).toMatchObject({ provider: null, state: 'error', error: expect.stringMatching(/not configured/) });
  });

  it('reloadHostGps swaps the feed of a live host session for the new config', async () => {
    const svc = await ready();
    await svc.startSession(SRC, USER, null, NOW, 'host');
    getSettingForSource.mockResolvedValue(JSON.stringify({ provider: 'serial', path: '/dev/ttyAMA0', baud: 9600 }));
    await svc.reloadHostGps(SRC);
    expect(feeds[0].stop).toHaveBeenCalled();
    expect(feeds[1].cfg).toEqual({ provider: 'serial', path: '/dev/ttyAMA0', baud: 9600 });
  });

  it('forgetSource closes the feed', async () => {
    const svc = await ready();
    await svc.startSession(SRC, USER, null, NOW, 'host');
    svc.forgetSource(SRC);
    expect(feeds[0].stop).toHaveBeenCalled();
  });
});
