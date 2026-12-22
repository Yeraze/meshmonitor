/**
 * Tests for the per-source auto-delete-by-distance scheduler (issue #3901).
 *
 * The scheduler reads a SINGLE source's enabled/interval settings via
 * getSettingForSource and drives autoDeleteByDistanceService.runDeleteCycle
 * with that source's id — never a global all-sources scan.
 *
 * #6365: the next run is placed from the persisted last run
 * (`autoDeleteByDistanceLastRunAt`), so neither a restart nor a settings save
 * brings a run forward. At process start with no last run, or an overdue one,
 * the first run comes 2 minutes later. Saving does not start a run, including
 * a save that turns the feature on: the next run is one interval after the
 * last one, or one interval after the save if none ran in the last interval.
 * A reconnect is not a process start: it neither brings a run forward nor
 * postpones one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const getSettingForSource = vi.fn();

vi.mock('../../services/database.js', () => ({
  default: {
    settings: {
      getSettingForSource: (...args: unknown[]) => getSettingForSource(...args),
    },
  },
}));

import { DistanceDeleteScheduler, __resetDistanceDeleteProcessStateForTests } from './distanceDeleteScheduler.js';
import { autoDeleteByDistanceService } from './autoDeleteByDistanceService.js';

const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

describe('DistanceDeleteScheduler (#3901)', () => {
  let runSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    getSettingForSource.mockReset();
    // Each test is a fresh process: no source has started yet.
    __resetDistanceDeleteProcessStateForTests();
    runSpy = vi.spyOn(autoDeleteByDistanceService, 'runDeleteCycle').mockResolvedValue({ deletedCount: 0 });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    runSpy.mockRestore();
  });

  function settings(map: Record<string, string | null>) {
    getSettingForSource.mockImplementation((sourceId: string, key: string) =>
      Promise.resolve(map[key] ?? null));
  }

  it('schedules delete cycles scoped to its own sourceId when enabled', async () => {
    settings({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: '6' });
    const scheduler = new DistanceDeleteScheduler('source-A');

    await scheduler.start();
    expect(scheduler.running).toBe(true);
    // Reads the per-source key, not the global one.
    expect(getSettingForSource).toHaveBeenCalledWith('source-A', 'autoDeleteByDistanceEnabled');
    expect(getSettingForSource).toHaveBeenCalledWith('source-A', 'autoDeleteByDistanceLastRunAt');
    // Nothing runs until the 2-minute initial delay elapses.
    expect(runSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(120_000);
    expect(runSpy).toHaveBeenCalledWith('source-A');

    runSpy.mockClear();
    await vi.advanceTimersByTimeAsync(6 * HOUR_MS);
    expect(runSpy).toHaveBeenCalledWith('source-A');
    expect(runSpy).toHaveBeenCalledTimes(1);

    scheduler.stop();
  });

  it('does not schedule anything when the source has the feature disabled', async () => {
    settings({ autoDeleteByDistanceEnabled: 'false' });
    const scheduler = new DistanceDeleteScheduler('source-B');

    await scheduler.start();
    expect(scheduler.running).toBe(false);

    await vi.advanceTimersByTimeAsync(48 * HOUR_MS);
    expect(runSpy).not.toHaveBeenCalled();
  });

  it('defaults to a 24h interval when none is configured', async () => {
    settings({ autoDeleteByDistanceEnabled: 'true' }); // no interval key
    const scheduler = new DistanceDeleteScheduler('source-C');

    await scheduler.start();
    await vi.advanceTimersByTimeAsync(120_000);
    runSpy.mockClear();

    // No cycle before 24h…
    await vi.advanceTimersByTimeAsync(23 * HOUR_MS);
    expect(runSpy).not.toHaveBeenCalled();
    // …one at 24h.
    await vi.advanceTimersByTimeAsync(1 * HOUR_MS);
    expect(runSpy).toHaveBeenCalledWith('source-C');

    scheduler.stop();
  });

  it('stop() halts further cycles', async () => {
    settings({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: '1' });
    const scheduler = new DistanceDeleteScheduler('source-D');

    await scheduler.start();
    scheduler.stop();
    expect(scheduler.running).toBe(false);

    await vi.advanceTimersByTimeAsync(5 * HOUR_MS);
    expect(runSpy).not.toHaveBeenCalled();
  });

  it('a stop() while start() is still reading settings arms nothing', async () => {
    settings({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: '6' });
    const scheduler = new DistanceDeleteScheduler('source-D2');

    const starting = scheduler.start();
    scheduler.stop();
    await starting;
    expect(scheduler.running).toBe(false);

    await vi.advanceTimersByTimeAsync(7 * HOUR_MS);
    expect(runSpy).not.toHaveBeenCalled();
  });

  it('restart via start() clears the previous timer (no double-scheduling)', async () => {
    settings({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: '6' });
    const scheduler = new DistanceDeleteScheduler('source-E');

    await scheduler.start();
    await scheduler.start(); // restart
    await vi.advanceTimersByTimeAsync(120_000);
    await vi.advanceTimersByTimeAsync(6 * HOUR_MS);

    // Only one live schedule, so exactly one cycle per interval tick.
    expect(runSpy).toHaveBeenCalledTimes(2); // initial + one interval
    expect(runSpy).toHaveBeenCalledWith('source-E');

    scheduler.stop();
  });

  // A stored interval past ~596 h overflows the timer delay, and NaN reaches
  // setInterval as NaN; Node runs both every 1 ms. Clamped to the UI's 6–48 h.
  it.each([
    ['999999', 48],
    ['2', 6],
    ['garbage', 24],
  ])('clamps a stored interval of %s hours to %i', async (stored, expectedHours) => {
    settings({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: stored });
    const scheduler = new DistanceDeleteScheduler('source-F');

    await scheduler.start();

    // The 2-minute first run, then nothing until a full clamped interval later.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runSpy).toHaveBeenCalledTimes(1);
    runSpy.mockClear();
    await vi.advanceTimersByTimeAsync(expectedHours * HOUR_MS - 1000);
    expect(runSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(runSpy).toHaveBeenCalledTimes(1);

    scheduler.stop();
  });

  describe('persisted last run (#6365)', () => {
    it('at startup, a recent last run places the first run at last run + interval', async () => {
      settings({
        autoDeleteByDistanceEnabled: 'true',
        autoDeleteByDistanceIntervalHours: '6',
        autoDeleteByDistanceLastRunAt: String(Date.now() - 1 * HOUR_MS),
      });
      const scheduler = new DistanceDeleteScheduler('source-G');

      await scheduler.start();
      expect(scheduler.running).toBe(true);
      await vi.advanceTimersByTimeAsync(5 * HOUR_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);

      // …then every interval after that run.
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS);
      expect(runSpy).toHaveBeenCalledTimes(2);
      scheduler.stop();
    });

    it('at startup, an overdue last run keeps the 2-minute first run', async () => {
      settings({
        autoDeleteByDistanceEnabled: 'true',
        autoDeleteByDistanceIntervalHours: '6',
        autoDeleteByDistanceLastRunAt: String(Date.now() - 7 * HOUR_MS),
      });
      const scheduler = new DistanceDeleteScheduler('source-H');

      await scheduler.start('startup');
      await vi.advanceTimersByTimeAsync(120_000 - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a save with no last run waits a full interval', async () => {
      settings({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: '6' });
      const scheduler = new DistanceDeleteScheduler('source-I');

      await scheduler.start('settingsSaved');
      expect(scheduler.running).toBe(true);
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a save with an overdue last run waits a full interval', async () => {
      settings({
        autoDeleteByDistanceEnabled: 'true',
        autoDeleteByDistanceIntervalHours: '6',
        autoDeleteByDistanceLastRunAt: String(Date.now() - 30 * HOUR_MS),
      });
      const scheduler = new DistanceDeleteScheduler('source-J');

      await scheduler.start('settingsSaved');
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a save with a recent last run keeps last run + interval', async () => {
      settings({
        autoDeleteByDistanceEnabled: 'true',
        autoDeleteByDistanceIntervalHours: '6',
        autoDeleteByDistanceLastRunAt: String(Date.now() - 2 * HOUR_MS),
      });
      const scheduler = new DistanceDeleteScheduler('source-K');

      await scheduler.start('settingsSaved');
      await vi.advanceTimersByTimeAsync(4 * HOUR_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('saving every 3 minutes for 2 hours never runs a cycle by itself', async () => {
      settings({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: '6' });
      const scheduler = new DistanceDeleteScheduler('source-L');

      for (let i = 0; i < 40; i++) {
        await scheduler.start('settingsSaved');
        await vi.advanceTimersByTimeAsync(3 * MIN_MS);
      }
      expect(runSpy).not.toHaveBeenCalled();
      scheduler.stop();
    });

    it('a last run stamped in the future waits no more than one interval', async () => {
      settings({
        autoDeleteByDistanceEnabled: 'true',
        autoDeleteByDistanceIntervalHours: '6',
        autoDeleteByDistanceLastRunAt: String(Date.now() + 100 * HOUR_MS),
      });
      const scheduler = new DistanceDeleteScheduler('source-M');

      await scheduler.start();
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('ignores an unreadable last run (treated as none)', async () => {
      settings({
        autoDeleteByDistanceEnabled: 'true',
        autoDeleteByDistanceIntervalHours: '6',
        autoDeleteByDistanceLastRunAt: 'garbage',
      });
      const scheduler = new DistanceDeleteScheduler('source-N');

      await scheduler.start();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });
  });
  describe('turning it on, process start and reconnects (#6365)', () => {
    const ON = { autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceIntervalHours: '6' };

    it('a save that turns it on with no last run waits one full interval', async () => {
      settings({ autoDeleteByDistanceEnabled: 'false' });
      const scheduler = new DistanceDeleteScheduler('src-turn-on');
      await scheduler.start('startup'); // process start, with it off

      settings(ON);
      await scheduler.start('settingsSaved'); // the save that turned it on
      await vi.advanceTimersByTimeAsync(2 * MIN_MS);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 2 * MIN_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      expect(runSpy).toHaveBeenCalledWith('src-turn-on');
      scheduler.stop();
    });

    it('a save that turns it on with an overdue last run waits one full interval', async () => {
      settings({ autoDeleteByDistanceEnabled: 'false' });
      const scheduler = new DistanceDeleteScheduler('src-turn-on-overdue');
      await scheduler.start('startup'); // process start, with it off

      settings({ ...ON, autoDeleteByDistanceLastRunAt: String(Date.now() - 30 * HOUR_MS) });
      await scheduler.start('settingsSaved');
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a reconnect after a save turned it on does not bring the run forward', async () => {
      settings({ autoDeleteByDistanceEnabled: 'false' });
      const scheduler = new DistanceDeleteScheduler('src-turn-on-flap');
      await scheduler.start('startup'); // process start, with it off

      settings(ON);
      await scheduler.start('settingsSaved');
      await vi.advanceTimersByTimeAsync(1 * MIN_MS);
      scheduler.stop(); // TCP flap
      await scheduler.start('startup');
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 1 * MIN_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a reconnect with an overdue last run does not run (only process start catches up)', async () => {
      settings({ ...ON, autoDeleteByDistanceLastRunAt: String(Date.now() - 7 * HOUR_MS) });
      const scheduler = new DistanceDeleteScheduler('src-flap-1');

      await scheduler.start('startup'); // process start: catches up
      await vi.advanceTimersByTimeAsync(2 * MIN_MS);
      expect(runSpy).toHaveBeenCalledTimes(1);

      // The stored last run is still overdue (the cycle is mocked); a flap
      // must not bring another run in.
      scheduler.stop();
      await scheduler.start('startup');
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(2);
      scheduler.stop();
    });

    it('a reconnect with no last run does not run when process start had it off', async () => {
      settings({ autoDeleteByDistanceEnabled: 'false' });
      const scheduler = new DistanceDeleteScheduler('src-flap-2');
      await scheduler.start('startup');

      // Turned on in the database without going through a save (e.g. a
      // restore); the next connect is a reconnect, not a process start.
      settings(ON);
      await scheduler.start('startup');
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a link that drops more often than the interval does not postpone the run', async () => {
      settings({ autoDeleteByDistanceEnabled: 'false' });
      const scheduler = new DistanceDeleteScheduler('src-flaky');
      await scheduler.start('startup'); // process start, with it off
      settings(ON);
      await scheduler.start('settingsSaved');

      // The cycle is mocked, so no last run is ever stored.
      for (let h = 5; h <= 30; h += 5) {
        await vi.advanceTimersByTimeAsync(5 * HOUR_MS);
        scheduler.stop();
        await scheduler.start('startup');
      }
      // Runs at 6, 16 (wait restarted at 10) and 26 h (restarted at 20).
      expect(runSpy).toHaveBeenCalledTimes(3);
      scheduler.stop();
    });

    it('a wait that ran out while disconnected runs 2 minutes after the reconnect', async () => {
      settings({ autoDeleteByDistanceEnabled: 'false' });
      const scheduler = new DistanceDeleteScheduler('src-offline');
      await scheduler.start('startup');
      settings(ON);
      await scheduler.start('settingsSaved');
      scheduler.stop();
      await vi.advanceTimersByTimeAsync(7 * HOUR_MS);

      await scheduler.start('startup');
      await vi.advanceTimersByTimeAsync(2 * MIN_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a save that shortens the interval below the time waited does not run', async () => {
      settings({ autoDeleteByDistanceEnabled: 'false' });
      const scheduler = new DistanceDeleteScheduler('src-shorten');
      await scheduler.start('startup');
      settings({ ...ON, autoDeleteByDistanceIntervalHours: '24' });
      await scheduler.start('settingsSaved');
      await vi.advanceTimersByTimeAsync(10 * HOUR_MS);

      settings(ON); // 6 h
      await scheduler.start('settingsSaved');
      await vi.advanceTimersByTimeAsync(6 * HOUR_MS - 1000);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a flap inside the 2-minute catch-up window still runs the catch-up once', async () => {
      settings({ ...ON, autoDeleteByDistanceLastRunAt: String(Date.now() - 7 * HOUR_MS) });
      const scheduler = new DistanceDeleteScheduler('src-flap-3');

      await scheduler.start('startup');
      await vi.advanceTimersByTimeAsync(1 * MIN_MS);
      scheduler.stop();
      await scheduler.start('startup');
      await vi.advanceTimersByTimeAsync(2 * MIN_MS);
      expect(runSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1 * HOUR_MS);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });

    it('a scheduler re-created for the same source is not a process start', async () => {
      settings({ ...ON, autoDeleteByDistanceLastRunAt: String(Date.now() - 7 * HOUR_MS) });
      const first = new DistanceDeleteScheduler('src-recreate');
      await first.start('startup');
      await vi.advanceTimersByTimeAsync(2 * MIN_MS);
      expect(runSpy).toHaveBeenCalledTimes(1);
      first.stop();

      const second = new DistanceDeleteScheduler('src-recreate');
      await second.start('startup');
      await vi.advanceTimersByTimeAsync(1 * HOUR_MS);
      expect(runSpy).toHaveBeenCalledTimes(1);
      second.stop();
    });

    it('a save that finds it off drops an owed process-start catch-up', async () => {
      settings(ON);
      const scheduler = new DistanceDeleteScheduler('src-off');
      await scheduler.start('startup'); // process start, no last run: catch-up owed
      settings({ autoDeleteByDistanceEnabled: 'false' });
      await scheduler.start('settingsSaved'); // turned off inside the 2 minutes
      settings(ON);
      await scheduler.start('settingsSaved'); // and on again
      await vi.advanceTimersByTimeAsync(1 * HOUR_MS);
      expect(runSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5 * HOUR_MS);
      expect(runSpy).toHaveBeenCalledTimes(1);
      scheduler.stop();
    });
  });
});
