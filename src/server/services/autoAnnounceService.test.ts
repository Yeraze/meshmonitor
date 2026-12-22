/**
 * Unit tests for AutoAnnounceService (#3962 Phase 4.2a PR3 §4b).
 *
 * `AutoAnnounceService` is tested against a minimal fake implementing only
 * the narrow public surface it depends on (mirrors the real
 * MeshtasticManager accessors: `sourceId`/`isDeviceConnected`/
 * `isRebootMergeInProgress`/`isAutomationAirtimeGated`/
 * `replaceAnnouncementTokens`/`messageQueue.enqueue`/
 * `broadcastNodeInfoToChannels`) — same pattern as
 * `nodeDbMaintenanceService.test.ts`.
 *
 * Uses `vi.useFakeTimers()` for the scheduler-arming tests, following
 * `heartbeatScheduler.test.ts`'s style.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MeshtasticManager } from '../meshtasticManager.js';
import { SplitSequenceLock } from '../utils/automatedTextSplit.js';

const mockGetSettingForSource = vi.fn();
const mockGetSetting = vi.fn();
const mockSetSetting = vi.fn();
const mockSetSourceSetting = vi.fn();

vi.mock('../../services/database.js', () => ({
  default: {
    settings: {
      getSettingForSource: (...args: unknown[]) => mockGetSettingForSource(...args),
      getSetting: (...args: unknown[]) => mockGetSetting(...args),
      setSetting: (...args: unknown[]) => mockSetSetting(...args),
      setSourceSetting: (...args: unknown[]) => mockSetSourceSetting(...args),
    },
  },
}));

const mockValidateCron = vi.fn((_expr: string) => true);
const mockScheduleCron = vi.fn((_expr: string, _cb: () => void) => ({ stop: vi.fn() }));
vi.mock('../utils/cronScheduler.js', () => ({
  validateCron: (...args: unknown[]) => mockValidateCron(...(args as [string])),
  scheduleCron: (...args: unknown[]) => mockScheduleCron(...(args as [string, () => void])),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

import { AutoAnnounceService, announceFirstTickAfterSaveMs } from './autoAnnounceService.js';

// ---------------------------------------------------------------------------
// Fake manager
// ---------------------------------------------------------------------------

/** Queue ids the fake queue still holds (#6330 skip-if-still-queued). */
let queueSeq = 0;
const stillQueued = new Set<string>();

function makeFakeManager(overrides: Partial<{
  sourceId: string;
  deviceConnected: boolean;
  rebootMergeInProgress: boolean;
  automationAirtimeGated: boolean;
  txEnabled: boolean;
  /** #4394: `network.enabledProtocols & UDP_BROADCAST` — a LAN peer relays our sends. */
  udpRelayEnabled: boolean;
}> = {}) {
  const state = {
    sourceId: overrides.sourceId ?? 'test-source',
    deviceConnected: overrides.deviceConnected ?? true,
    rebootMergeInProgress: overrides.rebootMergeInProgress ?? false,
    automationAirtimeGated: overrides.automationAirtimeGated ?? false,
    txEnabled: overrides.txEnabled ?? true,
    udpRelayEnabled: overrides.udpRelayEnabled ?? false,
  };
  return {
    state,
    get sourceId() { return state.sourceId; },
    isDeviceConnected: vi.fn(() => state.deviceConnected),
    isRebootMergeInProgress: vi.fn(() => state.rebootMergeInProgress),
    isAutomationAirtimeGated: vi.fn(async () => state.automationAirtimeGated),
    isTxEnabled: vi.fn(() => state.txEnabled),
    isUdpBroadcastRelayEnabled: vi.fn(() => state.udpRelayEnabled),
    canTransmit: vi.fn(() => state.txEnabled || state.udpRelayEnabled),
    replaceAnnouncementTokens: vi.fn(async (message: string) => message.replace('{VERSION}', '9.9.9')),
    messageQueue: { enqueue: vi.fn(() => `q${++queueSeq}`), hasQueued: vi.fn((ids: Iterable<string>) => [...ids].some((id) => stillQueued.has(id))) },
    broadcastNodeInfoToChannels: vi.fn().mockResolvedValue(undefined),
    // The real shared split sender (#6330), run against this fake's queue.
    splitSequenceLock: new SplitSequenceLock(),
    sendAutomatedText(this: unknown, text: string, opts: unknown) {
      return (MeshtasticManager.prototype.sendAutomatedText as (...a: unknown[]) => unknown).call(this, text, opts);
    },
    // Real skip-if-still-queued bookkeeping (#6330).
    automationBacklog: new Map(),
    isAutomationBacklogged(this: unknown, key: string) {
      return (MeshtasticManager.prototype.isAutomationBacklogged as (...a: unknown[]) => unknown).call(this, key);
    },
    runAutomationFire(this: unknown, key: string, fn: () => Promise<unknown>) {
      return (MeshtasticManager.prototype.runAutomationFire as (...a: unknown[]) => unknown).call(this, key, fn);
    },
  };
}

/** Default DB-settings stub: auto-announce enabled, interval mode, no announce-on-start. */
function stubSettings(overrides: Record<string, string | null> = {}) {
  const defaults: Record<string, string | null> = {
    autoAnnounceEnabled: 'true',
    autoAnnounceUseSchedule: null,
    autoAnnounceIntervalHours: '6',
    autoAnnounceOnStart: null,
    autoAnnounceMessage: 'MeshMonitor {VERSION} online',
    autoAnnounceChannelIndexes: '[0]',
    autoAnnounceNodeInfoEnabled: null,
    lastAnnouncementTime: null,
  };
  const merged = { ...defaults, ...overrides };
  mockGetSettingForSource.mockImplementation((_sourceId: string, key: string) =>
    Promise.resolve(merged[key] ?? null));
}

describe('AutoAnnounceService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockValidateCron.mockReturnValue(true);
    stubSettings();
    // Each test is a fresh process for Announce on Start.
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  // ── Arming ─────────────────────────────────────────────────────────────

  describe('startAnnounceScheduler', () => {
    it('does not arm when auto-announce is disabled', async () => {
      stubSettings({ autoAnnounceEnabled: 'false' });
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.startAnnounceScheduler();

      expect(svc.running).toBe(false);
    });

    it('arms an interval-mode scheduler from autoAnnounceIntervalHours', async () => {
      stubSettings({ autoAnnounceIntervalHours: '4' });
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.startAnnounceScheduler();

      expect(svc.running).toBe(true);
    });

    // Nothing upstream bounds the stored hours, and above ~596 h the delay
    // overflows so setInterval would announce every 1 ms.
    it.each([
      ['999999', 24],
      ['1', 3],
      ['junk', 6],
    ])('clamps a stored interval of %s hours to %i', async (stored, expectedHours) => {
      stubSettings({ autoAnnounceIntervalHours: stored });
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      const svc = new AutoAnnounceService(makeFakeManager() as any);

      await svc.startAnnounceScheduler();

      const delays = setIntervalSpy.mock.calls.map((c) => c[1]);
      expect(delays).toContain(expectedHours * 60 * 60 * 1000);
      expect(delays.every((d) => typeof d === 'number' && d > 1 && d <= 2 ** 31 - 1)).toBe(true);
      svc.stop();
      setIntervalSpy.mockRestore();
    });

    it('arms a cron-mode scheduler when autoAnnounceUseSchedule is true', async () => {
      stubSettings({ autoAnnounceUseSchedule: 'true', autoAnnounceSchedule: '0 */6 * * *' });
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.startAnnounceScheduler();

      expect(svc.running).toBe(true);
      expect(mockValidateCron).toHaveBeenCalledWith('0 */6 * * *');
      expect(mockScheduleCron).toHaveBeenCalled();
    });

    it('does not arm when the cron expression is invalid', async () => {
      stubSettings({ autoAnnounceUseSchedule: 'true', autoAnnounceSchedule: 'not a cron' });
      mockValidateCron.mockReturnValue(false);
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.startAnnounceScheduler();

      expect(svc.running).toBe(false);
    });

    it('is stop-then-rearm: a second call replaces the first scheduler rather than stacking', async () => {
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.startAnnounceScheduler();
      expect(svc.running).toBe(true);

      await svc.startAnnounceScheduler();
      expect(svc.running).toBe(true);

      // Only one interval tick's worth of sends should ever be in flight —
      // verified indirectly via the onTick test below (calls sendAutoAnnouncement
      // exactly once per elapsed interval, not twice).
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('onTick calls sendAutoAnnouncement(true) once the interval elapses while connected', async () => {
      const mgr = makeFakeManager({ deviceConnected: true });
      const svc = new AutoAnnounceService(mgr as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(true);
    });

    it('onTick skips sendAutoAnnouncement when not connected (connected-gate)', async () => {
      const mgr = makeFakeManager({ deviceConnected: false });
      const svc = new AutoAnnounceService(mgr as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('onTick skips sendAutoAnnouncement when TX is disabled (#4294 WP3)', async () => {
      const mgr = makeFakeManager({ deviceConnected: true, txEnabled: false });
      const svc = new AutoAnnounceService(mgr as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

      expect(sendSpy).not.toHaveBeenCalled();
      // The scheduler itself stays armed so a later TX re-enable resumes automatically.
      expect(svc.running).toBe(true);
    });

    it('onTick resumes sendAutoAnnouncement once TX is re-enabled on a later tick (#4294 WP3)', async () => {
      const mgr = makeFakeManager({ deviceConnected: true, txEnabled: false });
      const svc = new AutoAnnounceService(mgr as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
      expect(sendSpy).not.toHaveBeenCalled();

      mgr.state.txEnabled = true;
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    // #4394: the radio is off, but UDP Broadcast puts the announcement on the LAN
    // where a peer relays it onto the mesh — the tick must not be skipped.
    it('onTick still announces when TX is off but UDP Broadcast relays (#4394)', async () => {
      const mgr = makeFakeManager({ deviceConnected: true, txEnabled: false, udpRelayEnabled: true });
      const svc = new AutoAnnounceService(mgr as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('announce-on-start: sends after a 30s delay when enabled and no prior announcement exists', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const mgr = makeFakeManager({ deviceConnected: true });
      const svc = new AutoAnnounceService(mgr as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      expect(sendSpy).not.toHaveBeenCalled(); // not yet — delayed

      await vi.advanceTimersByTimeAsync(30_000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(true);
    });

    it('announce-on-start: spam protection skips the startup send within 1h of the last announcement', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now() - 5 * 60 * 1000) });
      const mgr = makeFakeManager({ deviceConnected: true });
      const svc = new AutoAnnounceService(mgr as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sendSpy).not.toHaveBeenCalled();
    });
  });

  // ── Announce on Start: process start only (#6365) ─────────────────────

  describe('announce on start (each connect, persisted 1 h guard)', () => {
    const HOUR = 60 * 60 * 1000;

    function makeSvc(sourceId = 'test-source') {
      const svc = new AutoAnnounceService(makeFakeManager({ sourceId, deviceConnected: true }) as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);
      return { svc, sendSpy };
    }

    it('a connect with the last announcement over 1 h ago sends once after 30 s', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now() - 2 * HOUR) });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(29_999);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('two connects within 30 s send one announcement', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(10_000);
      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(60_000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a flap inside the 30 s window (stop, connect) still sends only one', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(10_000);
      svc.stop(); // disconnect clears the pending start timer
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sendSpy).not.toHaveBeenCalled();

      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a reconnect inside the hour after the start announcement sends nothing', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sendSpy).toHaveBeenCalledTimes(1);

      // The send persisted its time (mocked here); a reconnect 10 min later is inside the guard.
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now()) });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      svc.stop();
      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a reconnect after the 1 h guard has expired sends again', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now() - 5 * 60_000) });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(2 * HOUR); // inside the guard at connect; it has long expired now
      expect(sendSpy).not.toHaveBeenCalled();
      svc.stop();
      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a reconnect sends once auto-announce has been turned on since the first connect', async () => {
      stubSettings({ autoAnnounceEnabled: 'false', autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const { svc, sendSpy } = makeSvc();
      await svc.startAnnounceScheduler('startup');

      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      svc.stop();
      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a manager re-created for the same source follows the persisted guard', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now() - 10 * 60_000) });
      const again = makeSvc('src-a');
      await again.svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(again.sendSpy).not.toHaveBeenCalled();

      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now() - 2 * HOUR) });
      const later = makeSvc('src-a');
      await later.svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(later.sendSpy).toHaveBeenCalledTimes(1);
    });

    it('re-checks the 1 h guard when the timer fires', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      // An announcement went out between arming and firing.
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now()) });
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('does not send when Announce on Start was turned off before the timer fired', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      stubSettings({ autoAnnounceOnStart: 'false', lastAnnouncementTime: null });
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('a save inside the 30 s window neither cancels nor duplicates the start announcement', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const { svc, sendSpy } = makeSvc();

      await svc.startAnnounceScheduler('startup');
      await vi.advanceTimersByTimeAsync(10_000);
      await svc.startAnnounceScheduler('settingsSaved');
      await vi.advanceTimersByTimeAsync(60_000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
    });
  });

  // ── setAnnounceInterval / restartAnnounceScheduler ───────────────────────

  describe('setAnnounceInterval', () => {
    it('throws for an out-of-range interval', () => {
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      expect(() => svc.setAnnounceInterval(2)).toThrow('Announce interval must be between 3 and 24 hours');
      expect(() => svc.setAnnounceInterval(25)).toThrow('Announce interval must be between 3 and 24 hours');
    });

    it('re-arms the scheduler when connected', async () => {
      const mgr = makeFakeManager({ deviceConnected: true });
      const svc = new AutoAnnounceService(mgr as any);

      svc.setAnnounceInterval(6);
      // startAnnounceScheduler() is fired-and-forgotten (not awaited internally);
      // flush its microtasks.
      await vi.runOnlyPendingTimersAsync();
      await Promise.resolve();

      expect(svc.running).toBe(true);
    });

    it('does not arm when not connected', async () => {
      const mgr = makeFakeManager({ deviceConnected: false });
      const svc = new AutoAnnounceService(mgr as any);

      svc.setAnnounceInterval(6);
      await Promise.resolve();

      expect(svc.running).toBe(false);
    });
  });

  describe('restartAnnounceScheduler', () => {
    it('re-arms the scheduler when connected', async () => {
      const mgr = makeFakeManager({ deviceConnected: true });
      const svc = new AutoAnnounceService(mgr as any);

      svc.restartAnnounceScheduler();
      // restartAnnounceScheduler() fires startAnnounceScheduler() without
      // awaiting it; flush its microtask chain (several sequential awaited
      // DB reads) before asserting.
      await vi.runOnlyPendingTimersAsync();
      await Promise.resolve();

      expect(svc.running).toBe(true);
    });

    it('does not arm when not connected', async () => {
      const mgr = makeFakeManager({ deviceConnected: false });
      const svc = new AutoAnnounceService(mgr as any);

      svc.restartAnnounceScheduler();
      await Promise.resolve();

      expect(svc.running).toBe(false);
    });
  });

  // ── A settings save never sends (#6365) ───────────────────────────────

  describe('settings save (restartAnnounceScheduler)', () => {
    const HOUR = 60 * 60 * 1000;

    /** Restart the way a save does, and let the fire-and-forget arm settle. */
    async function save(svc: AutoAnnounceService): Promise<void> {
      svc.restartAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(0);
    }

    it('does not send an announce-on-start announcement after a save', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now() - 2 * HOUR) });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await save(svc);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

      expect(svc.running).toBe(true);
      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('process start still sends the announce-on-start announcement 30 s later', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: String(Date.now() - 2 * HOUR) });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(true);
    });

    it('interval mode, nothing armed: a save starts one interval from the save, even if the last announcement was recent', async () => {
      stubSettings({ autoAnnounceIntervalHours: '6', lastAnnouncementTime: String(Date.now() - 2 * HOUR) });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await save(svc);
      await vi.advanceTimersByTimeAsync(6 * HOUR - 1000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sendSpy).toHaveBeenCalledTimes(1);

      // Then one per interval.
      await vi.advanceTimersByTimeAsync(6 * HOUR);
      expect(sendSpy).toHaveBeenCalledTimes(2);
    });

    // Review round 1: a connect arms from connect time, so last + interval can
    // be just ahead of the save while the live timer is hours away.
    it('a save never pulls an armed announcement earlier (last announcement 5 h 59 m before the restart)', async () => {
      const t0 = Date.now();
      stubSettings({ autoAnnounceIntervalHours: '6', lastAnnouncementTime: String(t0 - (5 * HOUR + 59 * 60 * 1000)) });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler(); // connect at T0: armed for T0 + 6 h
      await vi.advanceTimersByTimeAsync(30_000);
      await save(svc);

      await vi.advanceTimersByTimeAsync(t0 + 6 * HOUR - Date.now() - 1000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a save with last + interval 1 ms ahead keeps the armed time', async () => {
      const t0 = Date.now();
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler(); // armed for T0 + 6 h
      await vi.advanceTimersByTimeAsync(HOUR);
      stubSettings({ autoAnnounceIntervalHours: '6', lastAnnouncementTime: String(Date.now() - 6 * HOUR + 1) });
      await save(svc);

      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(t0 + 6 * HOUR - Date.now() - 1000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('a save after a recent announcement moves an armed time later to last + interval', async () => {
      const t0 = Date.now();
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler(); // armed for T0 + 6 h
      await vi.advanceTimersByTimeAsync(HOUR);
      stubSettings({ autoAnnounceIntervalHours: '6', lastAnnouncementTime: String(Date.now()) }); // sent by hand at T0 + 1 h
      await save(svc);

      await vi.advanceTimersByTimeAsync(t0 + 7 * HOUR - Date.now() - 1000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('shortening the interval while armed never fires before the armed time', async () => {
      const t0 = Date.now();
      stubSettings({ autoAnnounceIntervalHours: '12', lastAnnouncementTime: String(t0 - 11 * HOUR) });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await svc.startAnnounceScheduler(); // armed for T0 + 12 h
      await vi.advanceTimersByTimeAsync(HOUR);
      stubSettings({ autoAnnounceIntervalHours: '3', lastAnnouncementTime: String(t0 - 11 * HOUR) });
      await save(svc);

      await vi.advanceTimersByTimeAsync(t0 + 12 * HOUR - Date.now() - 1000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      // Then the new 3 h interval.
      await vi.advanceTimersByTimeAsync(3 * HOUR);
      expect(sendSpy).toHaveBeenCalledTimes(2);
    });

    // The last-announcement time is an offset from "now", computed inside the
    // test (after the fake clock is installed), not when the table is built.
    it.each([
      ['overdue', 8 * HOUR],
      ['never announced', null],
    ])('interval mode, %s: the next announcement is one interval after the save', async (_label, agoMs) => {
      const last = agoMs === null ? null : String(Date.now() - agoMs);
      stubSettings({ autoAnnounceIntervalHours: '6', autoAnnounceOnStart: 'true', lastAnnouncementTime: last });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await save(svc);
      await vi.advanceTimersByTimeAsync(6 * HOUR - 1000);
      expect(sendSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('cron mode: a save sends nothing by itself; the next cron tick sends as normal', async () => {
      stubSettings({
        autoAnnounceUseSchedule: 'true',
        autoAnnounceSchedule: '0 */6 * * *',
        autoAnnounceOnStart: 'true',
        lastAnnouncementTime: String(Date.now() - 2 * HOUR),
      });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      await save(svc);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(sendSpy).not.toHaveBeenCalled();

      const cronTick = mockScheduleCron.mock.calls.at(-1)![1];
      cronTick();
      await vi.advanceTimersByTimeAsync(0);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('setAnnounceInterval is a save too: it never sends an announce-on-start announcement', async () => {
      stubSettings({ autoAnnounceOnStart: 'true', lastAnnouncementTime: null });
      const svc = new AutoAnnounceService(makeFakeManager() as any);
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);

      svc.setAnnounceInterval(6);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

      expect(svc.running).toBe(true);
      expect(sendSpy).not.toHaveBeenCalled();
    });
  });

  describe('announceFirstTickAfterSaveMs', () => {
    const HOUR = 60 * 60 * 1000;
    const now = 1_000_000_000_000;

    it('is one interval when nothing is armed, whatever the last announcement', () => {
      expect(announceFirstTickAfterSaveMs(null, now - 2 * HOUR, 6 * HOUR, now)).toBe(6 * HOUR);
      expect(announceFirstTickAfterSaveMs(null, null, 6 * HOUR, now)).toBe(6 * HOUR);
    });

    it('keeps the armed time when last + interval is earlier, due, overdue or missing', () => {
      const armed = now + 5 * HOUR;
      expect(announceFirstTickAfterSaveMs(armed, now - 6 * HOUR + 1, 6 * HOUR, now)).toBe(5 * HOUR);
      expect(announceFirstTickAfterSaveMs(armed, now - 8 * HOUR, 6 * HOUR, now)).toBe(5 * HOUR);
      expect(announceFirstTickAfterSaveMs(armed, null, 6 * HOUR, now)).toBe(5 * HOUR);
    });

    it('moves to last + interval when that is later than the armed time', () => {
      expect(announceFirstTickAfterSaveMs(now + HOUR, now - 2 * HOUR, 6 * HOUR, now)).toBe(4 * HOUR);
    });

    it('caps last + interval at one interval from now (a last announcement stamped in the future)', () => {
      expect(announceFirstTickAfterSaveMs(now + HOUR, now + 10 * HOUR, 6 * HOUR, now)).toBe(6 * HOUR);
    });

    it('never returns a negative delay for an armed time already passed', () => {
      expect(announceFirstTickAfterSaveMs(now - 5, null, 6 * HOUR, now)).toBe(0);
    });
  });

  // ── stop() ────────────────────────────────────────────────────────────

  describe('stop', () => {
    it('is a no-op when never started', () => {
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      expect(() => svc.stop()).not.toThrow();
      expect(svc.running).toBe(false);
    });

    it('disarms an active scheduler and is idempotent', async () => {
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.startAnnounceScheduler();
      expect(svc.running).toBe(true);

      svc.stop();
      expect(svc.running).toBe(false);

      // Second stop() must not throw.
      expect(() => svc.stop()).not.toThrow();

      // No orphaned timer: advancing well past the interval fires nothing.
      const sendSpy = vi.spyOn(svc, 'sendAutoAnnouncement').mockResolvedValue(undefined);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(sendSpy).not.toHaveBeenCalled();
    });
  });

  // ── sendAutoAnnouncement ──────────────────────────────────────────────

  describe('sendAutoAnnouncement', () => {
    it('skips entirely while a reboot merge is in progress', async () => {
      const mgr = makeFakeManager({ rebootMergeInProgress: true });
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      expect(mgr.replaceAnnouncementTokens).not.toHaveBeenCalled();
      expect(mgr.messageQueue.enqueue).not.toHaveBeenCalled();
    });

    it('skips automation-triggered sends when airtime-gated', async () => {
      const mgr = makeFakeManager({ automationAirtimeGated: true });
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      expect(mgr.messageQueue.enqueue).not.toHaveBeenCalled();
    });

    it('manual sends (triggeredByAutomation=false) bypass the airtime gate', async () => {
      const mgr = makeFakeManager({ automationAirtimeGated: true });
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(false);

      expect(mgr.messageQueue.enqueue).toHaveBeenCalledTimes(1);
    });

    it('expands tokens via mgr.replaceAnnouncementTokens and enqueues once per configured channel', async () => {
      stubSettings({ autoAnnounceChannelIndexes: '[0,2]' });
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      expect(mgr.replaceAnnouncementTokens).toHaveBeenCalledWith('MeshMonitor {VERSION} online');
      expect(mgr.messageQueue.enqueue).toHaveBeenCalledTimes(2);
      const [msg0, dest0, , , , chan0] = (mgr.messageQueue.enqueue as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(msg0).toBe('MeshMonitor 9.9.9 online');
      expect(dest0).toBe(0);
      expect(chan0).toBe(0);
      const chan1 = (mgr.messageQueue.enqueue as ReturnType<typeof vi.fn>).mock.calls[1][5];
      expect(chan1).toBe(2);
    });

    it('falls back to the legacy single channel index when autoAnnounceChannelIndexes is unset', async () => {
      stubSettings({ autoAnnounceChannelIndexes: null });
      mockGetSetting.mockResolvedValue('3'); // legacy global autoAnnounceChannelIndex
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      expect(mgr.messageQueue.enqueue).toHaveBeenCalledTimes(1);
      const chan = (mgr.messageQueue.enqueue as ReturnType<typeof vi.fn>).mock.calls[0][5];
      expect(chan).toBe(3);
    });

    it('cuts an over-long announcement to the 200-byte cap with split off (#6330)', async () => {
      stubSettings({ autoAnnounceMessage: 'word '.repeat(80), autoAnnounceChannelIndexes: '[0]' });
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      const calls = (mgr.messageQueue.enqueue as ReturnType<typeof vi.fn>).mock.calls;
      expect(calls).toHaveLength(1);
      expect(Buffer.byteLength(calls[0][0], 'utf8')).toBeLessThanOrEqual(200);
      expect(calls[0][0].endsWith('...')).toBe(true);
    });

    it('splits a long announcement into marked parts, part by part across channels, when split is on (#6330)', async () => {
      vi.useFakeTimers();
      try {
        stubSettings({
          autoAnnounceMessage: 'word '.repeat(60), // 300 bytes: two parts
          autoAnnounceChannelIndexes: '[0,2]',
          autoAnnounceSplitLongMessages: 'true',
          autoAnnounceHopLimit: '0',
        });
        const mgr = makeFakeManager();
        const svc = new AutoAnnounceService(mgr as any);

        await svc.sendAutoAnnouncement(false);
        const enqueue = mgr.messageQueue.enqueue as ReturnType<typeof vi.fn>;
        expect(enqueue).toHaveBeenCalledTimes(2); // part 1 to both channels
        await vi.advanceTimersByTimeAsync(10_000);
        expect(enqueue).toHaveBeenCalledTimes(4);

        const calls = enqueue.mock.calls;
        expect(calls.map((c) => c[5])).toEqual([0, 2, 0, 2]);
        expect(calls[0][0].startsWith('(1/2) ')).toBe(true);
        expect(calls[2][0].startsWith('(2/2) ')).toBe(true);
        for (const c of calls) {
          expect(Buffer.byteLength(c[0], 'utf8')).toBeLessThanOrEqual(200);
          expect(c[6]).toBe(1); // single attempt
          expect(c[8]).toBe(0); // hop-limit override kept
          expect(c[9]).toBe('manual'); // the button is a manual send
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('skips a scheduled announcement while the previous one is still queued (#6330)', async () => {
      stubSettings({ autoAnnounceChannelIndexes: '[0,1]' });
      stillQueued.clear();
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);
      const enqueue = mgr.messageQueue.enqueue as ReturnType<typeof vi.fn>;

      await svc.sendAutoAnnouncement(true);
      expect(enqueue).toHaveBeenCalledTimes(2);
      for (const r of enqueue.mock.results) stillQueued.add(r.value as string);

      // Channel 1's copy is still waiting: the next fire is skipped.
      stillQueued.delete(enqueue.mock.results[0].value as string);
      mockSetSourceSetting.mockClear();
      await svc.sendAutoAnnouncement(true);
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(mockSetSourceSetting).not.toHaveBeenCalled();

      // The manual button still goes through.
      await svc.sendAutoAnnouncement(false);
      expect(enqueue).toHaveBeenCalledTimes(4);

      // Once the queue has sent them all, the next scheduled fire runs.
      await vi.advanceTimersByTimeAsync(0); // let the manual send settle (fake timers)
      stillQueued.clear();
      await svc.sendAutoAnnouncement(true);
      expect(enqueue).toHaveBeenCalledTimes(6);
    });

    it('updates lastAnnouncementTime via setSourceSetting for a per-source manager', async () => {
      const mgr = makeFakeManager({ sourceId: 'src-1' });
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      expect(mockSetSourceSetting).toHaveBeenCalledWith('src-1', 'lastAnnouncementTime', expect.any(String));
    });

    it('broadcasts NodeInfo to configured channels when enabled', async () => {
      stubSettings({
        autoAnnounceNodeInfoEnabled: 'true',
        autoAnnounceNodeInfoChannels: '[1,2]',
        autoAnnounceNodeInfoDelaySeconds: '15',
      });
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      expect(mgr.broadcastNodeInfoToChannels).toHaveBeenCalledWith([1, 2], 15, { origin: 'automation' });
    });

    it('does not broadcast NodeInfo when disabled', async () => {
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      await svc.sendAutoAnnouncement(true);

      expect(mgr.broadcastNodeInfoToChannels).not.toHaveBeenCalled();
    });
  });

  // ── previewAnnouncementMessage ────────────────────────────────────────

  describe('previewAnnouncementMessage', () => {
    it('delegates to mgr.replaceAnnouncementTokens and returns its result', async () => {
      const mgr = makeFakeManager();
      const svc = new AutoAnnounceService(mgr as any);

      const result = await svc.previewAnnouncementMessage('Version: {VERSION}');

      expect(mgr.replaceAnnouncementTokens).toHaveBeenCalledWith('Version: {VERSION}');
      expect(result).toBe('Version: 9.9.9');
    });
  });
});
