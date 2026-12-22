/**
 * Auto-Enrichment scheduler (#5287).
 *
 * The limits here are mesh-impact policy (CLAUDE.md checklist), so each gets
 * an assertion: the one-hour schedule floor, the 25-per-run push cap, the 30 s
 * spacing, dropping failed pushes instead of retrying, and the timer rules —
 * enabling, saving and restarting must never count as a run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---- mocks -----------------------------------------------------------------

const store = new Map<string, string>();
vi.mock('../../services/database.js', () => ({
  default: {
    settings: {
      getSetting: vi.fn(async (key: string) => store.get(key) ?? null),
      setSetting: vi.fn(async (key: string, value: string) => { store.set(key, value); }),
      deleteSetting: vi.fn(async (key: string) => { store.delete(key); }),
    },
  },
}));

const analyzeEnrichment = vi.fn();
const applyEnrichment = vi.fn();
vi.mock('./nodeInfoEnrichmentService.js', () => ({
  analyzeEnrichment: (...args: unknown[]) => analyzeEnrichment(...args),
  applyEnrichment: (...args: unknown[]) => applyEnrichment(...args),
}));

const pushNodeInfoRequestForNode = vi.fn();
vi.mock('./nodeInfoCopyService.js', () => ({
  pushNodeInfoRequestForNode: (...args: unknown[]) => pushNodeInfoRequestForNode(...args),
}));

import {
  AutoEnrichmentScheduler,
  clampIntervalMinutes,
  cronFiresAtMostHourly,
  isAutoEnrichmentDue,
  DEFAULT_INTERVAL_MINUTES,
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
  PENDING_PUSH_CAP,
  PUSH_CAP_PER_RUN,
  PUSH_SPACING_MS,
} from './autoEnrichmentScheduler.js';

// ---- helpers ---------------------------------------------------------------

const HOUR = 60 * 60_000;

/** An analysis that fills `count` nodes on source B from source A. */
function stageFill(count: number, startNodeNum = 1000) {
  const nodes = Array.from({ length: count }, (_, i) => ({
    nodeNum: startNodeNum + i,
    targets: [{ targetSourceId: 'B', donorSourceId: 'A' }],
  }));
  analyzeEnrichment.mockResolvedValueOnce({ nodes, summary: {} });
  applyEnrichment.mockResolvedValueOnce({
    applied: nodes.map(n => ({
      nodeNum: n.nodeNum, targetSourceId: 'B', donorSourceId: 'A',
      copiedFields: ['longName'], pushedToDevice: false,
    })),
    totalFieldsCopied: count,
  });
}

function enable(extra: Record<string, string> = {}) {
  store.set('autoEnrichmentEnabled', 'true');
  store.set('autoEnrichmentScheduleType', 'interval');
  store.set('autoEnrichmentIntervalMinutes', '60');
  for (const [k, v] of Object.entries(extra)) store.set(k, v);
}

/** Wait for the background push phase of the current run to finish. */
async function settle(s: AutoEnrichmentScheduler) {
  const lock = (s as any).runLock as Promise<unknown> | null;
  if (lock) await lock.catch(() => {});
}

beforeEach(() => {
  store.clear();
  analyzeEnrichment.mockReset();
  applyEnrichment.mockReset();
  pushNodeInfoRequestForNode.mockReset().mockResolvedValue(true);
});

// ---- pure helpers ----------------------------------------------------------

describe('schedule floor', () => {
  it('clamps an interval into [1 hour, 7 days]', () => {
    expect(clampIntervalMinutes(5)).toBe(MIN_INTERVAL_MINUTES);
    expect(clampIntervalMinutes(99_999)).toBe(MAX_INTERVAL_MINUTES);
    expect(clampIntervalMinutes('360')).toBe(360);
    expect(clampIntervalMinutes('junk')).toBe(DEFAULT_INTERVAL_MINUTES);
  });

  it.each([
    ['0 * * * *', true],
    ['0 */6 * * *', true],
    ['15 3 * * *', true],
    ['* * * * *', false],
    ['*/30 * * * *', false],
    ['0,30 * * * *', false],
    ['not a cron', false],
    ['', false],
  ])('cron %s fires at most hourly: %s', (expr, expected) => {
    expect(cronFiresAtMostHourly(expr)).toBe(expected);
  });

  it('decides due-ness for interval and cron', () => {
    const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
    const interval = { type: 'interval' as const, intervalMinutes: 60, cron: '' };
    expect(isAutoEnrichmentDue(interval, t0, t0 + 59 * 60_000)).toBe(false);
    expect(isAutoEnrichmentDue(interval, t0, t0 + HOUR)).toBe(true);

    const cron = { type: 'cron' as const, intervalMinutes: 60, cron: '0 * * * *' };
    expect(isAutoEnrichmentDue(cron, t0 + 60_000, t0 + 30 * 60_000)).toBe(false);
    expect(isAutoEnrichmentDue(cron, t0 + 60_000, t0 + HOUR + 60_000)).toBe(true);

    // A too-frequent cron is never due, even if it would match.
    const tooFast = { type: 'cron' as const, intervalMinutes: 60, cron: '* * * * *' };
    expect(isAutoEnrichmentDue(tooFast, t0, t0 + 10 * HOUR)).toBe(false);
  });
});

// ---- timer safety ----------------------------------------------------------

describe('timer safety', () => {
  it('does nothing while disabled', async () => {
    const s = new AutoEnrichmentScheduler(async () => {});
    await s.checkAndRun(Date.now());
    expect(analyzeEnrichment).not.toHaveBeenCalled();
    expect(store.has('autoEnrichmentArmedAt')).toBe(false);
  });

  it('does not run on the tick that first sees it enabled', async () => {
    enable();
    const s = new AutoEnrichmentScheduler(async () => {});
    const t0 = Date.now();
    await s.checkAndRun(t0);
    expect(analyzeEnrichment).not.toHaveBeenCalled();
    expect(store.get('autoEnrichmentArmedAt')).toBe(String(t0));

    // One full period later it runs, and the armed-at stand-in is retired
    // now that a real last run exists.
    stageFill(0);
    await s.checkAndRun(t0 + HOUR);
    await settle(s);
    expect(analyzeEnrichment).toHaveBeenCalledTimes(1);
    expect(store.has('autoEnrichmentLastRunAt')).toBe(true);
    expect(store.has('autoEnrichmentArmedAt')).toBe(false);
  });

  it('a restart does not count as a run — the persisted last run is honoured', async () => {
    enable({ autoEnrichmentLastRunAt: String(Date.now() - 10 * 60_000) });
    const restarted = new AutoEnrichmentScheduler(async () => {});
    await restarted.checkAndRun(Date.now());
    expect(analyzeEnrichment).not.toHaveBeenCalled();
  });

  it('runNow refuses to overlap a run in progress', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const s = new AutoEnrichmentScheduler(() => gate);
    stageFill(2);
    await s.runNow('manual'); // resolves after the DB phase; pushes still pending
    await expect(s.runNow('manual')).rejects.toThrow(/in progress/);
    release();
    await settle(s);
  });
});

// ---- mesh impact -----------------------------------------------------------

describe('push limits', () => {
  it('fills the DB without pushing when pushToNodeDb is off, and clears any queue', async () => {
    enable({ autoEnrichmentPendingPushes: JSON.stringify([{ nodeNum: 1, targetSourceId: 'B' }]) });
    const s = new AutoEnrichmentScheduler(async () => {});
    stageFill(5);
    const summary = await s.runNow('manual');
    await settle(s);

    expect(applyEnrichment).toHaveBeenCalledWith(expect.any(Array));
    expect(summary.nodesFilled).toBe(5);
    expect(pushNodeInfoRequestForNode).not.toHaveBeenCalled();
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toEqual([]);
  });

  it(`pushes at most ${PUSH_CAP_PER_RUN} per run, ${PUSH_SPACING_MS / 1000}s apart, and queues the rest`, async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const sleep = vi.fn(async (_ms: number, _signal: { cancelled: boolean }) => {});
    const s = new AutoEnrichmentScheduler(sleep);
    stageFill(40);
    await s.runNow('manual');
    await settle(s);

    expect(pushNodeInfoRequestForNode).toHaveBeenCalledTimes(PUSH_CAP_PER_RUN);
    // One gap between each pair of sends, never before the first.
    expect(sleep).toHaveBeenCalledTimes(PUSH_CAP_PER_RUN - 1);
    for (const call of sleep.mock.calls) expect(call[0]).toBe(PUSH_SPACING_MS);
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toHaveLength(40 - PUSH_CAP_PER_RUN);

    // The next run drains the queue before anything new, still capped.
    pushNodeInfoRequestForNode.mockClear();
    stageFill(0);
    await s.runNow('manual');
    await settle(s);
    expect(pushNodeInfoRequestForNode).toHaveBeenCalledTimes(40 - PUSH_CAP_PER_RUN);
    expect(pushNodeInfoRequestForNode.mock.calls[0]).toEqual([1000 + PUSH_CAP_PER_RUN, 'B', 'automation']);
  });

  it('drops a failed push instead of retrying it', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    pushNodeInfoRequestForNode.mockResolvedValue(false);
    const s = new AutoEnrichmentScheduler(async () => {});
    stageFill(3);
    await s.runNow('manual');
    await settle(s);

    const summary = JSON.parse(store.get('autoEnrichmentLastRunSummary')!);
    expect(summary.pushesFailed).toBe(3);
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toEqual([]);
  });

  it(`bounds the pending queue at ${PENDING_PUSH_CAP}`, async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const s = new AutoEnrichmentScheduler(async () => {});
    stageFill(PENDING_PUSH_CAP + 200);
    await s.runNow('manual');
    await settle(s);

    const pending = JSON.parse(store.get('autoEnrichmentPendingPushes')!);
    expect(pending.length).toBeLessThanOrEqual(PENDING_PUSH_CAP);
  });

  it('does not queue a node twice across runs', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const s = new AutoEnrichmentScheduler(async () => {});
    // Stop before pushing so the queue is left intact between runs.
    s.stop();
    stageFill(30);
    await s.runNow('manual');
    await settle(s);
    const afterFirst = JSON.parse(store.get('autoEnrichmentPendingPushes')!).length;

    stageFill(30); // same nodes filled again
    await s.runNow('manual');
    await settle(s);
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!).length).toBe(afterFirst);
  });

  it('records the run time even when the push phase is cut short', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const s = new AutoEnrichmentScheduler(async () => {});
    s.stop();
    stageFill(5);
    const before = Date.now();
    await s.runNow('manual');
    await settle(s);
    expect(Number(store.get('autoEnrichmentLastRunAt'))).toBeGreaterThanOrEqual(before);
  });
});

// ---- manual Fix All pushes (#6365) -----------------------------------------
//
// A manual Fix All with push on used to send one NodeInfo request per item,
// back to back, with no cap. It now goes through the scheduler's pacing: at
// most PUSH_CAP_PER_RUN sent now, PUSH_SPACING_MS apart, the rest handed to the
// same pending queue (bounded at PENDING_PUSH_CAP, oldest dropped first).

describe('manual Fix All pushes are paced like the scheduled path', () => {
  const pushesFor = (count: number, targetSourceId: string, start = 5000) =>
    Array.from({ length: count }, (_, i) => ({ nodeNum: start + i, targetSourceId }));

  /** Records the fake clock at every send, for spacing assertions. */
  function recordSendTimes(): number[] {
    const times: number[] = [];
    pushNodeInfoRequestForNode.mockImplementation(async () => { times.push(Date.now()); return true; });
    return times;
  }

  function expectSpaced(times: number[]) {
    for (let i = 1; i < times.length; i++) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(PUSH_SPACING_MS);
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0));
    // The queue is used only when a scheduled run will drain it.
    enable({ autoEnrichmentPushToNodeDb: 'true' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it(`sends at most ${PUSH_CAP_PER_RUN} of 60, ${PUSH_SPACING_MS / 1000}s apart, and queues the rest`, async () => {
    const times = recordSendTimes();
    const s = new AutoEnrichmentScheduler(); // real sleep, on the fake clock

    const result = await s.sendPacedPushes(pushesFor(60, 'A'));
    expect(result).toEqual({ sentNow: PUSH_CAP_PER_RUN, queued: 60 - PUSH_CAP_PER_RUN, dropped: 0, notSent: 0 });

    // The response does not wait for the sends: at most the first has gone.
    expect(pushNodeInfoRequestForNode.mock.calls.length).toBeLessThanOrEqual(1);

    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
    expect(pushNodeInfoRequestForNode).toHaveBeenCalledTimes(PUSH_CAP_PER_RUN);
    expectSpaced(times);
    // A manual send is tagged manual, not automation.
    expect(pushNodeInfoRequestForNode.mock.calls[0]).toEqual([5000, 'A', 'manual']);

    const pending = JSON.parse(store.get('autoEnrichmentPendingPushes')!);
    expect(pending).toHaveLength(60 - PUSH_CAP_PER_RUN);
    // The remainder keeps its origin (#6365), so a later run still sends it as manual.
    expect(pending[0]).toEqual({ nodeNum: 5000 + PUSH_CAP_PER_RUN, targetSourceId: 'A', origin: 'manual' });
  });

  it(`drops the oldest queue entries past ${PENDING_PUSH_CAP} and says how many`, async () => {
    recordSendTimes();
    store.set('autoEnrichmentPendingPushes', JSON.stringify(pushesFor(PENDING_PUSH_CAP, 'B', 1)));
    const s = new AutoEnrichmentScheduler();

    const result = await s.sendPacedPushes(pushesFor(60, 'A'));
    const overflow = 60 - PUSH_CAP_PER_RUN;
    expect(result).toEqual({ sentNow: PUSH_CAP_PER_RUN, queued: overflow, dropped: overflow, notSent: 0 });

    const pending = JSON.parse(store.get('autoEnrichmentPendingPushes')!);
    expect(pending).toHaveLength(PENDING_PUSH_CAP);
    // Oldest first out, as the scheduler drops them.
    expect(pending[0]).toEqual({ nodeNum: 1 + overflow, targetSourceId: 'B', origin: 'automation' });
    expect(pending[pending.length - 1]).toEqual({ nodeNum: 5059, targetSourceId: 'A', origin: 'manual' });
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
  });

  it('never sends on another source, and never drains the queue itself', async () => {
    recordSendTimes();
    store.set('autoEnrichmentPendingPushes', JSON.stringify(pushesFor(10, 'B', 1)));
    const s = new AutoEnrichmentScheduler();

    await s.sendPacedPushes(pushesFor(3, 'A'));
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 10);

    expect(pushNodeInfoRequestForNode).toHaveBeenCalledTimes(3);
    for (const call of pushNodeInfoRequestForNode.mock.calls) expect(call[1]).toBe('A');
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toHaveLength(10);
  });

  it('a node sent now is taken out of the queue so it is not sent twice', async () => {
    recordSendTimes();
    store.set('autoEnrichmentPendingPushes', JSON.stringify([{ nodeNum: 5000, targetSourceId: 'A' }]));
    const s = new AutoEnrichmentScheduler();

    const result = await s.sendPacedPushes(pushesFor(1, 'A'));
    expect(result).toEqual({ sentNow: 1, queued: 0, dropped: 0, notSent: 0 });
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toEqual([]);
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS);
  });

  it('a node already waiting is not added again, and can be asked for again once sent', async () => {
    const s = new AutoEnrichmentScheduler();
    await s.sendPacedPushes(pushesFor(2, 'A')); // 5000 goes out at once, 5001 waits
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10; i++) {
      expect((await s.sendPacedPushes(pushesFor(1, 'A', 5001))).sentNow).toBe(1);
    }
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 20);
    expect(pushNodeInfoRequestForNode.mock.calls.map(c => c[0])).toEqual([5000, 5001]);

    await s.sendPacedPushes(pushesFor(1, 'A', 5001));
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 2);
    expect(pushNodeInfoRequestForNode.mock.calls.map(c => c[0])).toEqual([5000, 5001, 5001]);
  });

  it('two Fix Alls back to back keep the spacing between them', async () => {
    const times = recordSendTimes();
    const s = new AutoEnrichmentScheduler();

    await s.sendPacedPushes(pushesFor(3, 'A'));
    await s.sendPacedPushes(pushesFor(3, 'A', 6000));
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 10);

    expect(times).toHaveLength(6);
    expectSpaced(times);
  });

  it('a Fix All and a scheduled run that overlap share one spacing', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const times = recordSendTimes();
    const s = new AutoEnrichmentScheduler();

    stageFill(5);
    await s.runNow('schedule'); // DB phase done; its pushes start
    await s.sendPacedPushes(pushesFor(5, 'A'));
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 20);
    await settle(s);

    expect(times).toHaveLength(10);
    expectSpaced(times);
  });

  it('a Fix All queued during a scheduled push phase is not lost when that phase ends', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    recordSendTimes();
    const s = new AutoEnrichmentScheduler();

    stageFill(30); // 25 pushed by the run, 5 left queued
    await s.runNow('schedule');
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 3); // mid-phase
    const result = await s.sendPacedPushes(pushesFor(PUSH_CAP_PER_RUN + 4, 'A'));
    expect(result.queued).toBe(4);
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 3);
    await settle(s);

    const pending = JSON.parse(store.get('autoEnrichmentPendingPushes')!);
    expect(pending).toHaveLength(5 + 4);
    expect(pending.filter((p: { targetSourceId: string }) => p.targetSourceId === 'A')).toHaveLength(4);
  });

  it('sends nothing and queues nothing for an empty list', async () => {
    const s = new AutoEnrichmentScheduler();
    expect(await s.sendPacedPushes([])).toEqual({ sentNow: 0, queued: 0, dropped: 0, notSent: 0 });
    expect(pushNodeInfoRequestForNode).not.toHaveBeenCalled();
    expect(store.has('autoEnrichmentPendingPushes')).toBe(false);
  });
});

describe('a Fix All remainder is queued only when a scheduled run will send it', () => {
  const pushesFor = (count: number, targetSourceId: string, start = 5000) =>
    Array.from({ length: count }, (_, i) => ({ nodeNum: start + i, targetSourceId }));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it(`default config (Auto-Enrichment off): sends ${PUSH_CAP_PER_RUN} of 60 and reports the rest not sent, queueing nothing`, async () => {
    const s = new AutoEnrichmentScheduler();
    const result = await s.sendPacedPushes(pushesFor(60, 'A'));
    expect(result).toEqual({ sentNow: PUSH_CAP_PER_RUN, queued: 0, dropped: 0, notSent: 60 - PUSH_CAP_PER_RUN });

    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
    expect(pushNodeInfoRequestForNode).toHaveBeenCalledTimes(PUSH_CAP_PER_RUN);
    expect(store.has('autoEnrichmentPendingPushes')).toBe(false);
  });

  it('enabled with its push off: the rest is not queued and is reported not sent', async () => {
    enable(); // push setting left off
    const s = new AutoEnrichmentScheduler();
    const result = await s.sendPacedPushes(pushesFor(60, 'A'));
    expect(result).toEqual({ sentNow: PUSH_CAP_PER_RUN, queued: 0, dropped: 0, notSent: 60 - PUSH_CAP_PER_RUN });
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
    expect(store.has('autoEnrichmentPendingPushes')).toBe(false);
  });

  it('push on but Auto-Enrichment off: the rest is not queued', async () => {
    store.set('autoEnrichmentPushToNodeDb', 'true');
    const s = new AutoEnrichmentScheduler();
    const result = await s.sendPacedPushes(pushesFor(30, 'A'));
    expect(result).toEqual({ sentNow: PUSH_CAP_PER_RUN, queued: 0, dropped: 0, notSent: 5 });
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
    expect(store.has('autoEnrichmentPendingPushes')).toBe(false);
  });

  it('enabled with push on: the rest is queued, as before', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const s = new AutoEnrichmentScheduler();
    const result = await s.sendPacedPushes(pushesFor(60, 'A'));
    expect(result).toEqual({ sentNow: PUSH_CAP_PER_RUN, queued: 60 - PUSH_CAP_PER_RUN, dropped: 0, notSent: 0 });
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toHaveLength(60 - PUSH_CAP_PER_RUN);
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
  });

  it('a request whose own remainder overflows the cap counts its own dropped entries', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const s = new AutoEnrichmentScheduler();
    const total = PUSH_CAP_PER_RUN + PENDING_PUSH_CAP + 10;
    const result = await s.sendPacedPushes(pushesFor(total, 'A'));
    expect(result).toEqual({ sentNow: PUSH_CAP_PER_RUN, queued: PENDING_PUSH_CAP, dropped: 10, notSent: 0 });
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
  });
});

describe('a scheduled run picks its batch when its turn to send comes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not re-send a node a Fix All took out of the queue while the run waited its turn', async () => {
    enable({
      autoEnrichmentPushToNodeDb: 'true',
      autoEnrichmentPendingPushes: JSON.stringify([{ nodeNum: 7, targetSourceId: 'A' }]),
    });
    const s = new AutoEnrichmentScheduler();
    // An earlier Fix All is still sending, so the run below has to wait.
    await s.sendPacedPushes([{ nodeNum: 100, targetSourceId: 'A' }, { nodeNum: 101, targetSourceId: 'A' }]);
    stageFill(0);
    await s.runNow('schedule'); // its queue then held node 7
    // While the run waits, a Fix All fills node 7 again and takes it over.
    await s.sendPacedPushes([{ nodeNum: 7, targetSourceId: 'A' }]);
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 10);
    await settle(s);

    expect(pushNodeInfoRequestForNode.mock.calls.filter(c => c[0] === 7)).toHaveLength(1);
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toEqual([]);
  });
});

// ---- restart safety (#6365) ------------------------------------------------
//
// A restart (no stop(): the process just dies) must neither lose nor repeat a
// push. Each entry leaves its persisted list as it is sent: a scheduled run's
// from the pending queue, a manual push's from the persisted "sending" list,
// which the next process start resumes, still paced.

describe('a restart neither loses nor repeats a push', () => {
  /** A sleep on the fake clock that never returns after `n` calls: the process "dies" there. */
  function dyingSleep(n: number) {
    let calls = 0;
    return (ms: number) => {
      calls++;
      if (calls > n) return new Promise<void>(() => {});
      return new Promise<void>(resolve => setTimeout(resolve, ms));
    };
  }

  const pushesFor = (count: number, targetSourceId: string, start = 5000) =>
    Array.from({ length: count }, (_, i) => ({ nodeNum: start + i, targetSourceId }));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a manual batch cut short by a restart is resumed on the next start, paced, without repeats', async () => {
    const times: number[] = [];
    pushNodeInfoRequestForNode.mockImplementation(async () => { times.push(Date.now()); return true; });

    const before = new AutoEnrichmentScheduler(dyingSleep(1)); // sends 2, then dies
    await before.sendPacedPushes(pushesFor(5, 'A'));
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS + 1_000);
    expect(pushNodeInfoRequestForNode).toHaveBeenCalledTimes(2);

    // The new process starts 1 s after the last send: it must still wait out
    // the spacing (the last push time is persisted).
    const after = new AutoEnrichmentScheduler();
    after.start();
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 10);
    after.stop();

    const sent = pushNodeInfoRequestForNode.mock.calls.map(c => c[0]);
    expect(sent).toEqual([5000, 5001, 5002, 5003, 5004]);
    for (const call of pushNodeInfoRequestForNode.mock.calls) expect(call[2]).toBe('manual');
    // The 30 s spacing holds across the restart too.
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(PUSH_SPACING_MS);
    expect(JSON.parse(store.get('autoEnrichmentSendingPushes')!)).toEqual([]);
  });

  it('a start with nothing left over sends nothing', async () => {
    const s = new AutoEnrichmentScheduler();
    s.start();
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 4);
    s.stop();
    expect(pushNodeInfoRequestForNode).not.toHaveBeenCalled();
  });

  it('a scheduled batch cut short by a restart leaves only the unsent entries queued', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const before = new AutoEnrichmentScheduler(dyingSleep(2)); // sends 3, then dies
    stageFill(10);
    await before.runNow('schedule');
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 20);
    expect(pushNodeInfoRequestForNode).toHaveBeenCalledTimes(3);
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toHaveLength(7);

    // The next run (after the restart) sends the rest, and nothing twice.
    const after = new AutoEnrichmentScheduler();
    after.start();
    stageFill(0);
    await after.runNow('schedule');
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 20);
    await settle(after);
    after.stop();

    const sent = pushNodeInfoRequestForNode.mock.calls.map(c => c[0]);
    expect(sent).toHaveLength(10);
    expect(new Set(sent).size).toBe(10);
    expect(JSON.parse(store.get('autoEnrichmentPendingPushes')!)).toEqual([]);
  });

  it('a manual push leaves the sending list as it goes out', async () => {
    pushNodeInfoRequestForNode.mockResolvedValue(true);
    const s = new AutoEnrichmentScheduler();
    await s.sendPacedPushes(pushesFor(3, 'A'));
    // Persisted before anything is sent, so a restart cannot lose it.
    expect(JSON.parse(store.get('autoEnrichmentSendingPushes')!).map((p: { nodeNum: number }) => p.nodeNum))
      .toEqual(expect.arrayContaining([5001, 5002]));
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 4);
    expect(JSON.parse(store.get('autoEnrichmentSendingPushes')!)).toEqual([]);
  });
});

// ---- origin travels with a queued push (#6365) -----------------------------

describe('a queued push keeps who asked for it', () => {
  const pushesFor = (count: number, targetSourceId: string, start = 5000) =>
    Array.from({ length: count }, (_, i) => ({ nodeNum: start + i, targetSourceId }));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a Fix All remainder is drained by a scheduled run as manual, the run\'s own fills as automation', async () => {
    enable({ autoEnrichmentPushToNodeDb: 'true' });
    const s = new AutoEnrichmentScheduler();
    await s.sendPacedPushes(pushesFor(PUSH_CAP_PER_RUN + 2, 'A'));
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * PUSH_CAP_PER_RUN * 2);
    pushNodeInfoRequestForNode.mockClear();

    stageFill(1, 9000);
    await s.runNow('schedule');
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 10);
    await settle(s);

    expect(pushNodeInfoRequestForNode.mock.calls).toEqual([
      [5000 + PUSH_CAP_PER_RUN, 'A', 'manual'],
      [5001 + PUSH_CAP_PER_RUN, 'A', 'manual'],
      [9000, 'B', 'automation'],
    ]);
  });

  it('an entry persisted before origin was stored is drained as automation', async () => {
    enable({
      autoEnrichmentPushToNodeDb: 'true',
      autoEnrichmentPendingPushes: JSON.stringify([{ nodeNum: 7, targetSourceId: 'A' }]),
    });
    const s = new AutoEnrichmentScheduler();
    stageFill(0);
    await s.runNow('schedule');
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 2);
    await settle(s);
    expect(pushNodeInfoRequestForNode.mock.calls).toEqual([[7, 'A', 'automation']]);
  });
});
