import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import databaseService from '../../services/database.js';
import { formatDate, formatTime } from '../../utils/datetime.js';
import { MeshCoreDeviceType, MeshCoreManager } from '../meshcoreManager.js';
import { CronOrIntervalScheduler } from '../services/cronOrIntervalScheduler.js';
import * as cron from './cronScheduler.js';
import { getScheduleTimezone } from './scheduleTimezone.js';

const setZone = (zone: string) => databaseService.settings.setSetting('scheduleTimezone', zone);

describe('schedule time zone (#7019)', () => {
  beforeEach(async () => { await databaseService.waitForReady?.(); });
  afterEach(async () => {
    vi.restoreAllMocks();
    await setZone('');
  });

  it('is undefined when blank or unknown, so schedules keep the process zone', async () => {
    await setZone('');
    expect(await getScheduleTimezone()).toBeUndefined();
    await setZone('Mars/Olympus');
    expect(await getScheduleTimezone()).toBeUndefined();
  });

  it('formats {DATE} and {TIME} in the zone, across a date line', () => {
    const at = new Date('2026-01-01T02:30:00Z');
    expect(formatDate(at, 'YYYY-MM-DD', 'America/New_York')).toBe('2025-12-31');
    expect(formatDate(at, 'DD/MM/YYYY', 'Asia/Tokyo')).toBe('01/01/2026');
    expect(formatTime(at, '24', 'America/New_York')).toBe('21:30');
  });

  it('arms a cron in the zone: 08:00 in New York is 13:00 UTC in January', () => {
    const spy = vi.spyOn(cron, 'scheduleCron');
    const scheduler = new CronOrIntervalScheduler({
      label: 'test',
      mode: { kind: 'cron', expression: '0 8 * * *', timezone: 'America/New_York' },
      onTick: () => undefined,
    });
    expect(scheduler.start()).toBe(true);
    const job = spy.mock.results[0].value as cron.CronJob;
    expect(job.nextRun(new Date('2026-01-10T00:00:00Z'))?.toISOString()).toBe('2026-01-10T13:00:00.000Z');
    scheduler.stop();
  });

  it('a zone change moves MeshCore cron timers, leaves interval timers armed, and sends nothing', async () => {
    const m = new MeshCoreManager('schedule-tz');
    (m as any).deviceType = MeshCoreDeviceType.COMPANION;
    (m as any).connected = true;
    const send = vi.spyOn(m, 'sendMessage').mockResolvedValue(true as never);
    const base = { enabled: true, responseType: 'text', response: 'x', destination: 'channel', channelIndexes: [1] };
    await databaseService.settings.setSourceSetting('schedule-tz', 'meshcoreTimerTriggers', JSON.stringify([
      { ...base, id: 'c', name: 'c', scheduleType: 'cron', cronExpression: '0 8 * * *' },
      { ...base, id: 'i', name: 'i', scheduleType: 'interval', intervalMinutes: 60 },
    ]));
    await m.startTimerTriggers();
    const intervalBefore = (m as any).timerTriggerIntervals.get('i');
    const cronBefore = (m as any).timerTriggerCrons.get('c');

    await setZone('America/New_York');
    await m.applyScheduleTimezone();

    const cronAfter = (m as any).timerTriggerCrons.get('c');
    expect(cronBefore.isStopped()).toBe(true);
    expect(cronAfter.nextRun(new Date('2026-01-10T00:00:00Z')).toISOString()).toBe('2026-01-10T13:00:00.000Z');
    expect((m as any).timerTriggerIntervals.get('i')).toBe(intervalBefore);
    expect(send).not.toHaveBeenCalled();
    m.stopTimerTriggers();
  });
});
