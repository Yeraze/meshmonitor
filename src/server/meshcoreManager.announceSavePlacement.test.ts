/**
 * MeshCore auto-announce: where a settings save puts the next interval tick.
 *
 * A save re-arms the scheduler. It must never send by itself, never place the
 * next announcement earlier than the persisted last run + interval, and must
 * not push an armed tick out by restarting the interval from the save.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MeshCoreManager } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { logger } from '../utils/logger.js';

const H = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
let n = 0;

async function setup(opts: { enabled?: boolean; intervalHours?: number; lastRunAt?: number | null } = {}) {
  const sourceId = `announce-save-${++n}`;
  const m = new MeshCoreManager(sourceId);
  const run = vi.spyOn(m, 'runAutoAnnounceCycle').mockResolvedValue({ sent: 1, total: 1 });
  const s = databaseService.settings;
  await s.setSourceSetting(sourceId, 'meshcoreAutoAnnounceEnabled', String(opts.enabled ?? true));
  await s.setSourceSetting(sourceId, 'meshcoreAutoAnnounceUseSchedule', 'false');
  await s.setSourceSetting(sourceId, 'meshcoreAutoAnnounceIntervalHours', String(opts.intervalHours ?? 6));
  if (opts.lastRunAt != null) {
    await s.setSourceSetting(sourceId, 'meshcoreAutoAnnounceLastRunAt', String(opts.lastRunAt));
  }
  return { m, run, sourceId };
}

const at = (ms: number) => vi.setSystemTime(ms);

describe('MeshCore auto-announce: save placement', () => {
  beforeEach(() => {
    for (const k of ['debug', 'info', 'warn', 'error'] as const) vi.spyOn(logger, k).mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    at(T0);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('startup still arms one interval from the start', async () => {
    const { m, run } = await setup({ lastRunAt: T0 - 5 * H });
    await m.startAutoAnnounce();
    await vi.advanceTimersByTimeAsync(6 * H - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('interval');
    m.stopAutoAnnounce();
  });

  it('a save keeps the armed tick instead of restarting the interval from the save', async () => {
    const { m, run } = await setup({ lastRunAt: T0 - 1 * H });
    await m.startAutoAnnounce(); // armed for T0 + 6 h
    await vi.advanceTimersByTimeAsync(2 * H);

    await m.startAutoAnnounce('settingsSaved');
    expect(run).not.toHaveBeenCalled();

    // Armed tick (T0 + 6 h) is later than last run + 6 h (T0 + 5 h): keep it.
    await vi.advanceTimersByTimeAsync(4 * H - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    // ...then every interval after that.
    await vi.advanceTimersByTimeAsync(6 * H);
    expect(run).toHaveBeenCalledTimes(2);
    m.stopAutoAnnounce();
  });

  it('never fires earlier than the persisted last run + interval', async () => {
    const { m, run, sourceId } = await setup();
    await m.startAutoAnnounce(); // armed for T0 + 6 h
    // A manual run at T0 + 3 h persisted its time.
    await vi.advanceTimersByTimeAsync(3 * H);
    await databaseService.settings.setSourceSetting(sourceId, 'meshcoreAutoAnnounceLastRunAt', String(T0 + 3 * H));
    await vi.advanceTimersByTimeAsync(1 * H);

    await m.startAutoAnnounce('settingsSaved');
    // Next tick = last run + 6 h = T0 + 9 h (not T0 + 6 h, not save + 6 h = T0 + 10 h).
    await vi.advanceTimersByTimeAsync(5 * H - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    m.stopAutoAnnounce();
  });

  it('a save with an overdue last run sends nothing at save time', async () => {
    const { m, run } = await setup({ lastRunAt: T0 - 30 * H });
    await m.startAutoAnnounce(); // armed for T0 + 6 h
    await vi.advanceTimersByTimeAsync(1 * H);

    await m.startAutoAnnounce('settingsSaved');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).not.toHaveBeenCalled();
    // The armed tick still fires on time.
    await vi.advanceTimersByTimeAsync(5 * H - 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    m.stopAutoAnnounce();
  });

  it('enabling by a save (nothing armed) waits one full interval from the save', async () => {
    const { m, run, sourceId } = await setup({ enabled: false, lastRunAt: T0 - 30 * H });
    await m.startAutoAnnounce();
    await vi.advanceTimersByTimeAsync(1 * H);

    await databaseService.settings.setSourceSetting(sourceId, 'meshcoreAutoAnnounceEnabled', 'true');
    await m.startAutoAnnounce('settingsSaved');
    await vi.advanceTimersByTimeAsync(6 * H - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    m.stopAutoAnnounce();
  });
});
