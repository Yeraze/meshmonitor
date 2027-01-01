/**
 * MeshCore Timer Triggers — last-run bookkeeping.
 *
 * runTimerTrigger used to read the trigger list before the send and write that
 * copy back afterwards. Two timers firing in the same second then erased one
 * another's lastRun/lastResult, and timer edits saved while a run was in
 * progress were reverted. The result is now written onto a fresh read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { logger } from '../utils/logger.js';

let seq = 0;

/** A companion whose sends wait until release() is called. */
function gatedCompanion(sourceId: string) {
  const m = new MeshCoreManager(sourceId);
  (m as any).deviceType = MeshCoreDeviceType.COMPANION;
  (m as any).connected = true;
  const waiting: Array<() => void> = [];
  (m as any).sendMessage = vi.fn(() => new Promise<boolean>((resolve) => { waiting.push(() => resolve(true)); }));
  const until = async (n: number) => { while (waiting.length < n) await new Promise((r) => setImmediate(r)); };
  const release = () => { while (waiting.length) waiting.shift()!(); };
  return { manager: m, until, release };
}

const timer = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  enabled: true,
  scheduleType: 'cron',
  cronExpression: '*/5 * * * *',
  responseType: 'text',
  response: `hello ${id}`,
  destination: 'channel',
  channelIndexes: [1],
  ...over,
});

describe('MeshCore timer last-run bookkeeping', () => {
  let sourceId: string;

  beforeEach(() => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
    sourceId = `timer-lastrun-${++seq}`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const save = (triggers: unknown[]) =>
    databaseService.settings.setSourceSetting(sourceId, 'meshcoreTimerTriggers', JSON.stringify(triggers));
  const load = async () =>
    JSON.parse((await databaseService.settings.getSettingForSource(sourceId, 'meshcoreTimerTriggers')) || '[]');

  it('two timers firing together both keep their result', async () => {
    const { manager, until, release } = gatedCompanion(sourceId);
    await save([timer('a'), timer('b')]);

    const runs = Promise.all([manager.runTimerTrigger('a'), manager.runTimerTrigger('b')]);
    await until(2);
    release();
    const results = await runs;

    expect(results.every((r) => r.ok)).toBe(true);
    const stored = await load();
    expect(stored.map((t: any) => [t.id, t.lastResult, typeof t.lastRun])).toEqual([
      ['a', 'success', 'number'],
      ['b', 'success', 'number'],
    ]);
  });

  it('timer edits saved during a run are not reverted', async () => {
    const { manager, until, release } = gatedCompanion(sourceId);
    await save([timer('a')]);

    const run = manager.runTimerTrigger('a');
    await until(1);
    await save([timer('a', { name: 'renamed' }), timer('c')]);
    release();
    await run;

    const stored = await load();
    expect(stored.map((t: any) => t.id)).toEqual(['a', 'c']);
    expect(stored[0].name).toBe('renamed');
    expect(stored[0].lastResult).toBe('success');
    expect(stored[1].lastRun).toBeUndefined();
  });

  it('a timer deleted during its run is not added back', async () => {
    const { manager, until, release } = gatedCompanion(sourceId);
    await save([timer('a'), timer('b')]);

    const run = manager.runTimerTrigger('a');
    await until(1);
    await save([timer('b')]);
    release();
    await run;

    expect((await load()).map((t: any) => t.id)).toEqual(['b']);
  });
});
