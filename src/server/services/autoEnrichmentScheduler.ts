/**
 * Auto-Enrichment scheduler (issue #5287) — runs the NodeInfo Enrichment
 * "Fix All" on a schedule instead of only from the Analysis report.
 *
 * GLOBAL, like the Position Estimation scheduler it is modeled on: one
 * scheduler covers every source, because enrichment is inherently
 * cross-source (a node's blank fields on one source are filled from another).
 *
 * ## Mesh impact (CLAUDE.md checklist)
 *
 * Filling the database costs no airtime — it copies blank fields between rows.
 * The radio cost is the optional push: for every node it fills, Fix All sends
 * an over-the-air NodeInfo request with want_response (~8 transmissions on a
 * 3-hop mesh, request plus reply), and nothing throttled it. A scheduled run
 * that filled 100 nodes would have sent ~800 transmissions back-to-back, every
 * run. So a scheduled run fills the DB in one pass and pushes separately:
 *
 *   - at most PUSH_CAP_PER_RUN (25) requests per run,
 *   - PUSH_SPACING_MS (30 s) apart,
 *   - the remainder kept in a persisted queue for the next run, bounded at
 *     PENDING_PUSH_CAP so it cannot grow without limit,
 *   - a failed push is dropped, never retried — a retry loop is a flood.
 *
 * A manual Fix All with push on (the enrichment report) goes through the same
 * pacing (#6365): at most PUSH_CAP_PER_RUN of its pushes are sent now, the
 * rest join the same queue under the same cap — only when Auto-Enrichment and
 * its push are on, since nothing else drains the queue; otherwise they are
 * reported as not sent — and every send — scheduled or
 * manual — waits its turn in one chain, so two runs that overlap still keep
 * PUSH_SPACING_MS between sends. A manual push only ever sends its own items;
 * it never drains the queue (scheduled runs do). A single-node Copy NodeInfo
 * with push on joins the same chain (#6365): its one request waits its turn.
 *
 * ## Restart safety
 *
 * Every push leaves its persisted list just before it is sent: a scheduled
 * run's from the pending queue, a manual push's from the persisted "sending"
 * list it joined before anything went out. So a restart (the process just
 * dies; nothing calls stop()) neither loses nor repeats a push: what a run had
 * not sent stays queued for the next run, and what a manual push had not sent
 * is resumed when the scheduler next starts — in the same chain, still
 * PUSH_SPACING_MS apart, measured from the persisted time of the last push.
 * Resuming is not a new trigger: it only finishes what a user already asked
 * for. Each queued push also keeps who asked for it (`origin`), so a manual
 * push sent later by a scheduled run is still manual traffic.
 *
 * Schedules are floored at one hour: an interval is clamped to
 * [MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES], and a cron expression that
 * fires more often than hourly is rejected (at save, and again here).
 *
 * ## Timer safety
 *
 * A once-a-minute tick checks whether a run is due against a PERSISTED
 * last-run time, so neither a restart nor a settings save counts as a run and
 * nothing is re-armed by saving. On first enable there is no last run, so the
 * enable moment is persisted as the reference and the first scheduled run
 * lands one full period later; "Run now" is the way to run immediately.
 */
import { randomUUID } from 'node:crypto';
import { Cron } from 'croner';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { validateCron } from '../utils/cronScheduler.js';
import { analyzeEnrichment, applyEnrichment, type EnrichmentApplyItem } from './nodeInfoEnrichmentService.js';
import { pushNodeInfoRequestForNode } from './nodeInfoCopyService.js';
import type { SendOrigin } from '../utils/automationPacketTracker.js';
import { ENRICHMENT_PUSH_CAP_PER_RUN } from '../../utils/enrichmentPushPacing.js';

// ---------------------------------------------------------------------------
// Settings keys
// ---------------------------------------------------------------------------

/** User-editable, saved through POST /api/settings (VALID_SETTINGS_KEYS). */
export const AUTO_ENRICHMENT_SETTINGS = {
  enabled: 'autoEnrichmentEnabled',
  scheduleType: 'autoEnrichmentScheduleType',
  intervalMinutes: 'autoEnrichmentIntervalMinutes',
  cron: 'autoEnrichmentCron',
  pushToNodeDb: 'autoEnrichmentPushToNodeDb',
} as const;

/** Server-owned state, written with setSetting directly; not user-postable. */
const STATE_KEYS = {
  lastRunAt: 'autoEnrichmentLastRunAt',
  armedAt: 'autoEnrichmentArmedAt',
  lastRunSummary: 'autoEnrichmentLastRunSummary',
  pendingPushes: 'autoEnrichmentPendingPushes',
  /** Manual pushes accepted but not yet sent; resumed after a restart. */
  sendingPushes: 'autoEnrichmentSendingPushes',
  /** When the last push went out, so the spacing survives a restart. */
  lastPushAt: 'autoEnrichmentLastPushAt',
} as const;

// ---------------------------------------------------------------------------
// Limits — the user's call per the mesh-impact checklist; see file header.
// ---------------------------------------------------------------------------

export const MIN_INTERVAL_MINUTES = 60;
export const MAX_INTERVAL_MINUTES = 7 * 24 * 60;
export const DEFAULT_INTERVAL_MINUTES = 6 * 60;
export const PUSH_CAP_PER_RUN = ENRICHMENT_PUSH_CAP_PER_RUN;
export const PUSH_SPACING_MS = 30_000;
export const PENDING_PUSH_CAP = 1000;

const CHECK_INTERVAL_MS = 60_000;
/** How many upcoming cron fires to sample when checking the hourly floor. */
const CRON_SAMPLE_SIZE = 48;

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests and for save-time validation)
// ---------------------------------------------------------------------------

export type AutoEnrichmentScheduleType = 'interval' | 'cron';

/** Clamp a stored interval into the allowed range; junk falls back to the default. */
export function clampIntervalMinutes(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL_MINUTES;
  return Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, Math.round(n)));
}

/**
 * True when `expression` is a valid cron that never fires twice within an
 * hour. Checked over the next CRON_SAMPLE_SIZE fires, which catches both
 * `* * * * *` and subtler shapes like `0,30 * * * *`.
 */
export function cronFiresAtMostHourly(expression: string, from: Date = new Date()): boolean {
  if (!expression || !validateCron(expression)) return false;
  try {
    const job = new Cron(expression, { paused: true }, () => {});
    const runs = job.nextRuns(CRON_SAMPLE_SIZE, from);
    job.stop();
    for (let i = 1; i < runs.length; i++) {
      if (runs[i].getTime() - runs[i - 1].getTime() < MIN_INTERVAL_MINUTES * 60_000) return false;
    }
    return runs.length > 0;
  } catch {
    return false;
  }
}

/**
 * Whether a run is due. `referenceMs` is the last run, or — before the first
 * run — the moment the schedule was armed, so enabling never fires at once.
 */
export function isAutoEnrichmentDue(
  schedule: { type: AutoEnrichmentScheduleType; intervalMinutes: number; cron: string },
  referenceMs: number,
  nowMs: number,
): boolean {
  if (schedule.type === 'cron') {
    if (!cronFiresAtMostHourly(schedule.cron)) return false;
    const job = new Cron(schedule.cron, { paused: true }, () => {});
    const next = job.nextRun(new Date(referenceMs));
    job.stop();
    return next !== null && next.getTime() <= nowMs;
  }
  return nowMs - referenceMs >= schedule.intervalMinutes * 60_000;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

export interface PendingPush {
  nodeNum: number;
  targetSourceId: string;
  /**
   * Who asked for it (#6365): a manual Fix All or Copy NodeInfo, or a
   * scheduled run. Stored with the entry so a manual push drained later by a
   * scheduled run is still sent as manual. Entries persisted before this was
   * stored read back as 'automation'.
   */
  origin?: SendOrigin;
}

/** A manual push in the persisted "sending" list. */
interface SendingPush extends PendingPush {
  /** The scheduler instance sending it; another instance's entries are left over from before a restart. */
  owner: string;
}

/** What a manual Fix All did with its pushes (see sendPacedPushes). */
export interface PacedPushResult {
  /** Being sent now, PUSH_SPACING_MS apart, in the background. */
  sentNow: number;
  /** Handed to the pending queue for later scheduled runs. */
  queued: number;
  /**
   * Queue entries (oldest first) dropped to keep it at PENDING_PUSH_CAP — this
   * request's own remainder too, when it alone overflows the cap.
   */
  dropped: number;
  /**
   * Past the cap and not queued, because no scheduled run would send them
   * (Auto-Enrichment off, or its push off). Their fields were still copied.
   */
  notSent: number;
}

interface PushBatchOutcome {
  /** What was picked to send. */
  batch: PendingPush[];
  sent: number;
  failed: number;
  /** Entries not attempted because stop() cancelled the batch. */
  unattempted: PendingPush[];
}

const asOrigin = (raw: unknown): SendOrigin => (raw === 'manual' ? 'manual' : 'automation');

const pushKey = (p: PendingPush) => `${p.nodeNum}|${p.targetSourceId}`;

/** Bound a queue by dropping its OLDEST entries (see execute()); returns what was dropped. */
function capQueue(queue: PendingPush[]): { queue: PendingPush[]; dropped: number } {
  const dropped = Math.max(0, queue.length - PENDING_PUSH_CAP);
  return { queue: dropped > 0 ? queue.slice(dropped) : queue, dropped };
}

export interface AutoEnrichmentRunSummary {
  startedAt: number;
  finishedAt: number;
  nodesFilled: number;
  fieldsCopied: number;
  pushesSent: number;
  pushesFailed: number;
  pushesPending: number;
  trigger: 'schedule' | 'manual';
}

export interface AutoEnrichmentStatus {
  enabled: boolean;
  scheduleType: AutoEnrichmentScheduleType;
  intervalMinutes: number;
  cron: string;
  cronValid: boolean;
  pushToNodeDb: boolean;
  inProgress: boolean;
  lastRunAt: number | null;
  lastRunSummary: AutoEnrichmentRunSummary | null;
  pendingPushes: number;
  limits: {
    minIntervalMinutes: number;
    maxIntervalMinutes: number;
    pushCapPerRun: number;
    pushSpacingMs: number;
  };
}

/** Thrown by runNow() while a run (including its push phase) is still going. */
export class AutoEnrichmentInProgressError extends Error {
  constructor() {
    super('Auto-enrichment already in progress');
    this.name = 'AutoEnrichmentInProgressError';
  }
}

type Sleep = (ms: number, signal: { cancelled: boolean }) => Promise<void>;

const realSleep: Sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export class AutoEnrichmentScheduler {
  private tickHandle: ReturnType<typeof setInterval> | null = null;
  private runLock: Promise<AutoEnrichmentRunSummary> | null = null;
  /** Set by stop() so an in-flight push phase ends at its next gap. */
  private cancel = { cancelled: false };
  /**
   * Every push batch, scheduled or manual, runs in this chain one after the
   * other, so two batches never interleave their sends.
   */
  private pushChain: Promise<unknown> = Promise.resolve();
  /** When the last push was attempted; the next batch waits out the spacing. */
  private lastPushAt: number | null = null;
  /** Whether the persisted last-push time has been read into lastPushAt yet. */
  private lastPushLoaded = false;
  /** Serializes read-modify-write of the persisted pending and sending lists. */
  private queueChain: Promise<unknown> = Promise.resolve();
  /**
   * Manual pushes waiting their turn in the chain. One already here is not
   * added again, so repeated clicks on a node send one request.
   */
  private readonly waiting = new Set<PendingPush>();
  /** Marks this instance's entries in the sending list (see SendingPush). */
  private instanceId = randomUUID();

  constructor(private readonly sleep: Sleep = realSleep) {}

  initialize(): void {
    this.start();
    logger.info('✅ Auto-enrichment scheduler initialized');
  }

  start(): void {
    if (this.tickHandle) return;
    this.cancel = { cancelled: false };
    this.tickHandle = setInterval(() => {
      this.checkAndRun().catch(error => logger.error('❌ Auto-enrichment tick failed:', error));
    }, CHECK_INTERVAL_MS);
    this.resumeSending().catch(error => logger.error('❌ Resuming NodeInfo pushes failed:', error));
  }

  stop(): void {
    if (this.tickHandle) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
    this.cancel.cancelled = true;
    // What the cancelled batches leave in the sending list is resumed by the
    // next start(), as after a restart.
    this.instanceId = randomUUID();
    this.waiting.clear();
  }

  get inProgress(): boolean {
    return this.runLock !== null;
  }

  // -- settings --------------------------------------------------------------

  private async readConfig() {
    const s = databaseService.settings;
    const [enabled, type, interval, cron, push] = await Promise.all([
      s.getSetting(AUTO_ENRICHMENT_SETTINGS.enabled),
      s.getSetting(AUTO_ENRICHMENT_SETTINGS.scheduleType),
      s.getSetting(AUTO_ENRICHMENT_SETTINGS.intervalMinutes),
      s.getSetting(AUTO_ENRICHMENT_SETTINGS.cron),
      s.getSetting(AUTO_ENRICHMENT_SETTINGS.pushToNodeDb),
    ]);
    return {
      // Default OFF: this is opt-in, and it can transmit.
      enabled: enabled === 'true',
      type: (type === 'cron' ? 'cron' : 'interval') as AutoEnrichmentScheduleType,
      intervalMinutes: clampIntervalMinutes(interval ?? DEFAULT_INTERVAL_MINUTES),
      cron: cron ?? '',
      pushToNodeDb: push === 'true',
    };
  }

  private async readNumber(key: string): Promise<number | null> {
    const raw = await databaseService.settings.getSetting(key);
    if (!raw) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  }

  private async readList(key: string): Promise<Array<Record<string, unknown>>> {
    const raw = await databaseService.settings.getSetting(key);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter(p => p && typeof p.nodeNum === 'number' && typeof p.targetSourceId === 'string')
        : [];
    } catch {
      return [];
    }
  }

  private async readPending(): Promise<PendingPush[]> {
    return (await this.readList(STATE_KEYS.pendingPushes)).map(p => ({
      nodeNum: p.nodeNum as number,
      targetSourceId: p.targetSourceId as string,
      origin: asOrigin(p.origin),
    }));
  }

  private async writePending(pending: PendingPush[]): Promise<void> {
    await databaseService.settings.setSetting(STATE_KEYS.pendingPushes, JSON.stringify(pending));
  }

  private async readSending(): Promise<SendingPush[]> {
    return (await this.readList(STATE_KEYS.sendingPushes)).map(p => ({
      nodeNum: p.nodeNum as number,
      targetSourceId: p.targetSourceId as string,
      origin: asOrigin(p.origin),
      owner: typeof p.owner === 'string' ? p.owner : '',
    }));
  }

  private async writeSending(sending: SendingPush[]): Promise<void> {
    await databaseService.settings.setSetting(STATE_KEYS.sendingPushes, JSON.stringify(sending));
  }

  /**
   * A scheduled push is about to go out: take it out of the pending queue.
   * False when it is no longer there (a manual push took it over), so it is
   * not sent twice.
   */
  private claimFromQueue(entry: PendingPush): Promise<boolean> {
    return this.withQueueLock(async () => {
      const queue = await this.readPending();
      const i = queue.findIndex(p => pushKey(p) === pushKey(entry));
      if (i < 0) return false;
      queue.splice(i, 1);
      await this.writePending(queue);
      return true;
    });
  }

  /**
   * A manual push is about to go out: take it out of the sending list (and
   * out of the pending queue, should a run have queued the same node since),
   * so a restart after this point does not send it again.
   */
  private claimFromSending(entry: PendingPush): Promise<boolean> {
    return this.withQueueLock(async () => {
      this.waiting.delete(entry);
      const sending = await this.readSending();
      const i = sending.findIndex(p => pushKey(p) === pushKey(entry));
      if (i >= 0) {
        sending.splice(i, 1);
        await this.writeSending(sending);
      }
      const queue = await this.readPending();
      const rest = queue.filter(p => pushKey(p) !== pushKey(entry));
      if (rest.length !== queue.length) await this.writePending(rest);
      return true;
    });
  }

  /**
   * Send what a previous process (or a stopped batch) accepted but had not
   * sent, in the chain and with the usual spacing. Runs on start().
   */
  private async resumeSending(): Promise<void> {
    const orphans = await this.withQueueLock(async () => {
      const sending = await this.readSending();
      const left = sending.filter(p => p.owner !== this.instanceId);
      if (left.length > 0) await this.writeSending(sending.map(p => ({ ...p, owner: this.instanceId })));
      left.forEach(p => this.waiting.add(p));
      return left;
    });
    if (orphans.length === 0) return;
    logger.info(`🧩 Resuming ${orphans.length} NodeInfo push(es) accepted before a restart`);
    const outcome = await this.sendManual(orphans);
    logger.info(`🧩 Resumed NodeInfo pushes: pushed ${outcome.sent}, failed ${outcome.failed}`);
  }

  /** Send manual pushes already in the sending list and in `waiting`. */
  private sendManual(batch: PendingPush[]): Promise<PushBatchOutcome> {
    return this.sendBatch(async () => batch, entry => this.claimFromSending(entry), 'manual')
      // Cancelled or failed part-way: a later click may ask for the rest again.
      .finally(() => batch.forEach(p => this.waiting.delete(p)));
  }

  /** Run `fn` with the pending queue to itself (no lost updates between writers). */
  private withQueueLock<T>(fn: () => Promise<T>): Promise<T> {
    const turn = this.queueChain.then(fn);
    this.queueChain = turn.catch(() => {});
    return turn;
  }

  // -- pushing ---------------------------------------------------------------

  /**
   * Send a batch PUSH_SPACING_MS apart, after any batch already sending. The
   * first send also waits out what is left of the spacing since the previous
   * push — including one sent before a restart. A failed push is dropped,
   * never retried. `pick` chooses the batch when its turn comes, so a
   * scheduled run takes the queue as it is then, not as it was before a Fix
   * All that sent ahead of it. `claim` takes each entry out of its persisted
   * list just before it is sent (false: skip it), so a restart neither loses
   * nor repeats it. An entry's own origin wins over `fallbackOrigin`.
   */
  private sendBatch(
    pick: () => Promise<PendingPush[]>,
    claim: (entry: PendingPush) => Promise<boolean>,
    fallbackOrigin: SendOrigin,
  ): Promise<PushBatchOutcome> {
    const cancel = this.cancel;
    const turn = this.pushChain.then(async () => {
      const batch = await pick();
      const outcome: PushBatchOutcome = { batch, sent: 0, failed: 0, unattempted: [] };
      if (batch.length > 0) await this.loadLastPushAt();
      let sentInBatch = false;
      for (let i = 0; i < batch.length; i++) {
        if (cancel.cancelled) {
          outcome.unattempted = batch.slice(i);
          break;
        }
        const gap = sentInBatch
          ? PUSH_SPACING_MS
          : this.lastPushAt === null
            ? 0
            // Capped, so a clock that stepped back cannot stall the chain.
            : Math.min(PUSH_SPACING_MS, this.lastPushAt + PUSH_SPACING_MS - Date.now());
        if (gap > 0) await this.sleep(gap, cancel);
        if (cancel.cancelled) {
          outcome.unattempted = batch.slice(i);
          break;
        }
        const entry = batch[i];
        if (!(await claim(entry))) continue;
        const ok = await pushNodeInfoRequestForNode(entry.nodeNum, entry.targetSourceId, entry.origin ?? fallbackOrigin);
        this.lastPushAt = Date.now();
        sentInBatch = true;
        await databaseService.settings.setSetting(STATE_KEYS.lastPushAt, String(this.lastPushAt))
          .catch(error => logger.warn('Could not persist the last NodeInfo push time:', error));
        if (ok) outcome.sent++; else outcome.failed++;
      }
      return outcome;
    });
    this.pushChain = turn.catch(() => {});
    return turn;
  }

  /** Read the persisted last-push time once, so the spacing holds across a restart. */
  private async loadLastPushAt(): Promise<void> {
    if (this.lastPushLoaded) return;
    this.lastPushLoaded = true;
    const persisted = await this.readNumber(STATE_KEYS.lastPushAt).catch(() => null);
    if (persisted !== null && (this.lastPushAt === null || persisted > this.lastPushAt)) {
      this.lastPushAt = persisted;
    }
  }

  /**
   * A manual Fix All's pushes (#6365), paced like a scheduled run: the first
   * PUSH_CAP_PER_RUN are sent now, in the background and PUSH_SPACING_MS
   * apart. The rest join the pending queue, bounded at PENDING_PUSH_CAP the
   * same way, but only when a scheduled run will drain it — Auto-Enrichment
   * enabled with its push on (the config a run reads). Otherwise nothing
   * would ever send them (a run with push off even clears the queue), so they
   * are not queued and come back as `notSent`. Only these items are sent
   * here: the queue is not drained, so entries for other sources are never
   * touched. Resolves once the queue and the sending list are written, before
   * the sends finish. Entries without an origin are manual.
   */
  async sendPacedPushes(pushes: readonly PendingPush[]): Promise<PacedPushResult> {
    const seen = new Set<string>();
    const unique: PendingPush[] = [];
    for (const p of pushes) {
      const entry = { nodeNum: Number(p.nodeNum), targetSourceId: p.targetSourceId, origin: p.origin ?? 'manual' };
      if (seen.has(pushKey(entry))) continue;
      seen.add(pushKey(entry));
      unique.push(entry);
    }
    if (unique.length === 0) return { sentNow: 0, queued: 0, dropped: 0, notSent: 0 };

    const batch = unique.slice(0, PUSH_CAP_PER_RUN);
    const rest = unique.slice(batch.length);
    const batchKeys = new Set(batch.map(pushKey));
    const config = await this.readConfig();
    const queueDrains = config.enabled && config.pushToNodeDb;

    const { queued, dropped, fresh } = await this.withQueueLock(async () => {
      const current = await this.readPending();
      // A node being sent now leaves the queue, so it is not sent twice.
      const next = current.filter(p => !batchKeys.has(pushKey(p)));
      let result = { queued: 0, dropped: 0 };
      if (queueDrains) {
        const queuedKeys = new Set(next.map(pushKey));
        for (const p of rest) {
          if (!queuedKeys.has(pushKey(p))) {
            queuedKeys.add(pushKey(p));
            next.push(p);
          }
        }
        const capped = capQueue(next);
        await this.writePending(capped.queue);
        const kept = new Set(capped.queue.map(pushKey));
        result = { queued: rest.filter(p => kept.has(pushKey(p))).length, dropped: capped.dropped };
      } else if (next.length !== current.length) {
        await this.writePending(next);
      }
      // Persist the batch before anything is sent, so a restart resumes it
      // instead of losing it. Written last: if a write above failed, nothing
      // is left here to be sent later.
      const waitingKeys = new Set([...this.waiting].map(pushKey));
      const fresh = batch.filter(p => !waitingKeys.has(pushKey(p)));
      if (fresh.length > 0) {
        const sending = await this.readSending();
        await this.writeSending([...sending, ...fresh.map(p => ({ ...p, owner: this.instanceId }))]);
        fresh.forEach(p => this.waiting.add(p));
      }
      return { ...result, fresh };
    });
    const notSent = queueDrains ? 0 : rest.length;

    // Stopped part-way, what was not sent stays in the sending list and the
    // next start() resumes it.
    this.sendManual(fresh)
      .then(outcome => {
        logger.info(
          `🧩 NodeInfo push: pushed ${outcome.sent}, failed ${outcome.failed}, ` +
          `${queued} queued, ${dropped} dropped from a full queue, ${notSent} not sent (no queue)`,
        );
      })
      .catch(error => logger.error('❌ NodeInfo push failed:', error));

    return { sentNow: batch.length, queued, dropped, notSent };
  }

  // -- scheduling ------------------------------------------------------------

  /** Tick: run if enabled and due. Never fires on the tick that first arms it. */
  async checkAndRun(nowMs: number = Date.now()): Promise<void> {
    const config = await this.readConfig();
    if (!config.enabled || this.runLock) return;

    let reference = await this.readNumber(STATE_KEYS.lastRunAt);
    if (reference === null) {
      reference = await this.readNumber(STATE_KEYS.armedAt);
      if (reference === null) {
        // First tick after enabling: record the reference, do not run.
        await databaseService.settings.setSetting(STATE_KEYS.armedAt, String(nowMs));
        return;
      }
    }

    if (!isAutoEnrichmentDue(
      { type: config.type, intervalMinutes: config.intervalMinutes, cron: config.cron },
      reference,
      nowMs,
    )) return;

    await this.runNow('schedule');
  }

  /**
   * Run now (scheduled or manual). Resolves once the database pass is done;
   * the capped, spaced push phase continues in the background under the same
   * lock, so a manual trigger does not hold an HTTP request open for minutes
   * and the next tick cannot start a second run on top of it.
   */
  async runNow(trigger: 'schedule' | 'manual' = 'manual'): Promise<AutoEnrichmentRunSummary> {
    if (this.runLock) throw new AutoEnrichmentInProgressError();

    let resolveDbPhase!: (summary: AutoEnrichmentRunSummary) => void;
    let rejectDbPhase!: (error: unknown) => void;
    const dbPhase = new Promise<AutoEnrichmentRunSummary>((resolve, reject) => {
      resolveDbPhase = resolve;
      rejectDbPhase = reject;
    });

    this.runLock = this.execute(trigger, resolveDbPhase, rejectDbPhase)
      .finally(() => { this.runLock = null; });
    // Keep the background promise from surfacing as unhandled; execute() logs.
    this.runLock.catch(() => {});

    return dbPhase;
  }

  private async execute(
    trigger: 'schedule' | 'manual',
    onDbPhaseDone: (summary: AutoEnrichmentRunSummary) => void,
    onDbPhaseFailed: (error: unknown) => void,
  ): Promise<AutoEnrichmentRunSummary> {
    const startedAt = Date.now();
    const config = await this.readConfig();
    const summary: AutoEnrichmentRunSummary = {
      startedAt,
      finishedAt: startedAt,
      nodesFilled: 0,
      fieldsCopied: 0,
      pushesSent: 0,
      pushesFailed: 0,
      pushesPending: 0,
      trigger,
    };

    try {
      // Phase 1 — database only. No sourceId restriction: this is the server
      // acting for the install, the same scope an admin's Fix All has.
      const analysis = await analyzeEnrichment(undefined);
      const items: EnrichmentApplyItem[] = analysis.nodes.flatMap(node =>
        node.targets.map(target => ({
          nodeNum: node.nodeNum,
          targetSourceId: target.targetSourceId,
          donorSourceId: target.donorSourceId,
        })));

      const result = items.length > 0
        ? await applyEnrichment(items)
        : { applied: [], totalFieldsCopied: 0 };

      const filled = result.applied.filter(a => a.copiedFields.length > 0);
      summary.nodesFilled = new Set(filled.map(a => a.nodeNum)).size;
      summary.fieldsCopied = result.totalFieldsCopied;

      // Queue pushes for what was actually filled. A disabled push clears the
      // queue, so re-enabling later does not release a stale backlog at once.
      const pending = await this.withQueueLock(async () => {
        let queue = config.pushToNodeDb ? await this.readPending() : [];
        if (config.pushToNodeDb) {
          const seen = new Set(queue.map(pushKey));
          for (const a of filled) {
            const entry: PendingPush = { nodeNum: Number(a.nodeNum), targetSourceId: a.targetSourceId, origin: 'automation' };
            if (!seen.has(pushKey(entry))) {
              seen.add(pushKey(entry));
              queue.push(entry);
            }
          }
          // Bound the queue by dropping the OLDEST entries. Deliberate: the queue
          // drains from the front, so under sustained overflow the oldest are
          // the ones that have waited longest and are likeliest to have been
          // heard since (which makes the push unnecessary). Dropping the newest
          // instead would starve newly enriched nodes behind a stale backlog.
          queue = capQueue(queue).queue;
        }
        await this.writePending(queue);
        return queue;
      });
      summary.pushesPending = pending.length;

      // The run counts from here: a crash during the push phase must not make
      // the next tick think the run never happened.
      await databaseService.settings.setSetting(STATE_KEYS.lastRunAt, String(startedAt));
      // armedAt only stands in for a last run that does not exist yet; with a
      // real one recorded it is dead state, so clear it rather than leave it.
      await databaseService.settings.deleteSetting(STATE_KEYS.armedAt).catch(() => {});
      onDbPhaseDone({ ...summary });

      // Phase 2 — capped, spaced pushes, in the same chain as a manual Fix
      // All's so the two never interleave.
      if (config.pushToNodeDb && pending.length > 0) {
        // Each entry leaves the queue as it is sent (sent, or failed and
        // dropped — never retried, see header); what was not sent stays
        // where it was, at the front, for the next run.
        const outcome = await this.sendBatch(
          async () => (await this.withQueueLock(() => this.readPending())).slice(0, PUSH_CAP_PER_RUN),
          entry => this.claimFromQueue(entry),
          'automation',
        );
        summary.pushesSent += outcome.sent;
        summary.pushesFailed += outcome.failed;
        summary.pushesPending = (await this.withQueueLock(() => this.readPending())).length;
      }

      summary.finishedAt = Date.now();
      await databaseService.settings.setSetting(STATE_KEYS.lastRunSummary, JSON.stringify(summary));
      logger.info(
        `🧩 Auto-enrichment (${trigger}): filled ${summary.nodesFilled} node(s), ` +
        `${summary.fieldsCopied} field(s); pushed ${summary.pushesSent}, ` +
        `failed ${summary.pushesFailed}, pending ${summary.pushesPending}`,
      );
      return summary;
    } catch (error) {
      logger.error('❌ Auto-enrichment run failed:', error);
      // Record the attempt so a persistent failure is not retried every minute.
      try {
        await databaseService.settings.setSetting(STATE_KEYS.lastRunAt, String(startedAt));
      } catch { /* already logging the primary failure */ }
      onDbPhaseFailed(error);
      throw error;
    }
  }

  async getStatus(): Promise<AutoEnrichmentStatus> {
    const config = await this.readConfig();
    const [lastRunAt, summaryRaw, pending] = await Promise.all([
      this.readNumber(STATE_KEYS.lastRunAt),
      databaseService.settings.getSetting(STATE_KEYS.lastRunSummary),
      this.readPending(),
    ]);
    let lastRunSummary: AutoEnrichmentRunSummary | null;
    try { lastRunSummary = summaryRaw ? JSON.parse(summaryRaw) : null; } catch { lastRunSummary = null; }

    return {
      enabled: config.enabled,
      scheduleType: config.type,
      intervalMinutes: config.intervalMinutes,
      cron: config.cron,
      cronValid: config.cron ? cronFiresAtMostHourly(config.cron) : false,
      pushToNodeDb: config.pushToNodeDb,
      inProgress: this.inProgress,
      lastRunAt,
      lastRunSummary,
      pendingPushes: pending.length,
      limits: {
        minIntervalMinutes: MIN_INTERVAL_MINUTES,
        maxIntervalMinutes: MAX_INTERVAL_MINUTES,
        pushCapPerRun: PUSH_CAP_PER_RUN,
        pushSpacingMs: PUSH_SPACING_MS,
      },
    };
  }
}

export const autoEnrichmentScheduler = new AutoEnrichmentScheduler();
