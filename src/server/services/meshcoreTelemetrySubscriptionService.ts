/**
 * MeshCore v1.19 telemetry subscriptions (issue #6695).
 *
 * A repeater or sensor on v1.19 accepts REQ_TYPE_SUBSCRIBE (0x08) from a
 * read-only or admin login and then pushes its telemetry to us when a watched
 * value moves past the minimum delta we asked for (checked every 60 s). The
 * subscription lapses after at most an hour, so this service renews it.
 *
 * Mesh impact (limits chosen by the maintainer, see
 * src/utils/meshcoreTelemetrySubscription.ts):
 *  - At most one subscribe per source per tick, through the shared 60 s
 *    mesh-TX floor (`tryClaimMeshTxSlot`), giving way to queued manual actions.
 *  - Renew 10 min before expiry, never sooner than 5 min after a success.
 *  - Misses follow the #6033 retry policy (delay, attempt cap, cooldown).
 *  - Push tag, expiry and retry state live in the database, so a restart or a
 *    settings save does not re-subscribe early. A delta change re-subscribes
 *    once, still through the floor.
 *  - At most 10 enabled subscriptions per source (enforced by the route).
 */
import { logger } from '../../utils/logger.js';
import type { MeshCoreManager, MeshCoreTelemetryRecord } from '../meshcoreManager.js';
import type { SourceManagerRegistry } from '../sourceManagerRegistry.js';
import { isMeshCoreManager } from '../sourceManagerTypes.js';
import { TxDisabledError } from '../errors/txDisabledError.js';
import type {
  MeshCoreTelemetrySubscriptionRow,
  MeshCoreTelemetrySubscriptionPatch,
} from '../../db/repositories/meshcoreTelemetrySubscriptions.js';
import {
  SUBSCRIBE_REQUEST_SECS,
  SUBSCRIBE_RENEW_LEAD_MS,
  buildSubscribeRequest,
  encodeMinDeltas,
  parseSubscribeReply,
  randomPushTag,
  type TelemetrySubscriptionError,
} from '../../utils/meshcoreTelemetrySubscription.js';
import { DEFAULT_RETRY_CONFIG, nextRetryState, type TelemetryRetryConfig } from './telemetryRetryPolicy.js';
import { getMeshCoreRemoteTelemetryScheduler } from './meshcoreRemoteTelemetryScheduler.js';

const DEFAULT_TICK_MS = 30_000;
/** A renewal never runs sooner than this after a success (guards a short grant). */
const MIN_RENEW_GAP_MS = 5 * 60_000;

export interface TelemetrySubscriptionDatabase {
  meshcoreTelemetrySubscriptions: {
    listEnabled(sourceId: string): Promise<MeshCoreTelemetrySubscriptionRow[]>;
    get(sourceId: string, publicKey: string): Promise<MeshCoreTelemetrySubscriptionRow | null>;
    update(sourceId: string, publicKey: string, patch: MeshCoreTelemetrySubscriptionPatch, now?: number): Promise<void>;
  };
}

/** Is this subscription due for a subscribe/renew at `now`? Pure; exported for tests. */
export function isSubscriptionDue(
  s: MeshCoreTelemetrySubscriptionRow,
  now: number,
  retry: TelemetryRetryConfig = DEFAULT_RETRY_CONFIG,
): boolean {
  if (!s.enabled) return false;
  if (s.cooldownUntil !== null && s.cooldownUntil > now) return false;
  if (s.missCount > 0 && s.lastAttemptAt !== null && now - s.lastAttemptAt < retry.retryDelayMs) return false;
  if (s.expiresAt === null) return true;
  if (s.deltasChangedAt !== null && (s.lastSuccessAt === null || s.deltasChangedAt > s.lastSuccessAt)) return true;
  if (s.lastSuccessAt !== null && now - s.lastSuccessAt < MIN_RENEW_GAP_MS) return false;
  return now >= s.expiresAt - SUBSCRIBE_RENEW_LEAD_MS;
}

/** True while the node should still be pushing to us. */
export function isSubscriptionActive(s: Pick<MeshCoreTelemetrySubscriptionRow, 'enabled' | 'expiresAt'>, now: number): boolean {
  return s.enabled && s.expiresAt !== null && s.expiresAt > now;
}

export class MeshCoreTelemetrySubscriptionService {
  private readonly registry: SourceManagerRegistry;
  private readonly database: TelemetrySubscriptionDatabase;
  private readonly tickMs: number;
  private readonly nowFn: () => number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** sourceId → (push tag → public key), refreshed every tick. */
  private readonly tagMaps = new Map<string, Map<number, string>>();

  constructor(opts: {
    registry: SourceManagerRegistry;
    database: TelemetrySubscriptionDatabase;
    tickMs?: number;
    now?: () => number;
  }) {
    this.registry = opts.registry;
    this.database = opts.database;
    this.tickMs = opts.tickMs ?? DEFAULT_TICK_MS;
    this.nowFn = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((err) => logger.error('[MeshCoreTelemSub] Unhandled tick error:', err));
    }, this.tickMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const manager of this.registry.getAllManagers().filter(isMeshCoreManager)) {
        try {
          await this.tickOneManager(manager);
        } catch (err) {
          logger.warn(`[MeshCoreTelemSub:${manager.sourceId}] Tick failed:`, err);
        }
      }
    } finally {
      this.running = false;
    }
  }

  async tickOneManager(manager: MeshCoreManager): Promise<void> {
    if (!manager.isConnected()) return;
    const subs = await this.database.meshcoreTelemetrySubscriptions.listEnabled(manager.sourceId);
    await this.syncTags(manager, subs);
    if (subs.length === 0 || manager.isReceiveOnly()) return;

    const now = this.nowFn();
    const retry = await this.resolveRetryConfig(manager.sourceId);
    const due = subs
      .filter((s) => isSubscriptionDue(s, now, retry))
      .sort((a, b) => (a.expiresAt ?? 0) - (b.expiresAt ?? 0));
    if (due.length === 0) return;
    if (manager.hasManualMeshReservation()) return;
    // #6748: a node with no known path means floods, which draw on the daily
    // budget. Unless what is left covers the renewal's minimum (a login when
    // no session is open, plus the subscribe), renew only nodes reachable
    // direct, so a login never floods without its subscribe.
    let next: MeshCoreTelemetrySubscriptionRow | undefined = due[0];
    if (!(await manager.autoFloodMinCostCovered(next.publicKey, now))) {
      manager.noteAutoFloodSkip('budget', now);
      logger.debug(`[MeshCoreTelemSub:${manager.sourceId}] Flood budget left does not cover login + subscribe; skipping nodes with no known path`);
      next = due.find((s) => manager.hasKnownOutPath(s.publicKey));
      if (!next) return;
    }
    if (!manager.tryClaimMeshTxSlot(now)) return;
    await this.subscribeOne(manager, next, retry, now);
  }

  /** Point the backend (and our tag map) at the enabled subscriptions' tags. */
  private async syncTags(manager: MeshCoreManager, subs: MeshCoreTelemetrySubscriptionRow[]): Promise<void> {
    const map = new Map<number, string>();
    for (const s of subs) if (s.pushTag) map.set(s.pushTag, s.publicKey);
    this.tagMaps.set(manager.sourceId, map);
    await manager.syncTelemetryPushTags([...map.keys()]);
  }

  private async subscribeOne(
    manager: MeshCoreManager,
    sub: MeshCoreTelemetrySubscriptionRow,
    retry: TelemetryRetryConfig,
    now: number,
  ): Promise<void> {
    const repo = this.database.meshcoreTelemetrySubscriptions;
    const { sourceId } = manager;
    const pk = sub.publicKey;
    const keyShort = pk.substring(0, 16);
    const tag = sub.pushTag ?? randomPushTag();
    // Persist the tag before sending, so a push that beats the reply (or a
    // restart mid-flight) still matches.
    await repo.update(sourceId, pk, { lastAttemptAt: now, pushTag: tag }, now);
    this.tagMaps.get(sourceId)?.set(tag, pk);

    const fail = async (code: TelemetrySubscriptionError): Promise<void> => {
      const next = nextRetryState(sub, 'miss', now, retry);
      await repo.update(sourceId, pk, { ...next, lastError: code }, this.nowFn());
      logger.info(`[MeshCoreTelemSub:${sourceId}] subscribe to ${keyShort}… failed (${code}); miss ${next.missCount}`);
    };

    // #6748: the login attempts and subscribe requests are not known up
    // front, so each flooded packet claims its own slot of the daily budget.
    // Running out stops the renewal without counting a miss.
    const gate = manager.automaticFloodGate(pk, 'telemetry');
    let budgetSpent = false;
    const gated = async (): Promise<boolean> => {
      if (await gate()) return true;
      budgetSpent = true;
      return false;
    };
    const budgetStop = (): void => {
      logger.debug(`[MeshCoreTelemSub:${sourceId}] subscribe to ${keyShort}… stopped: daily flood budget spent`);
    };

    try {
      const login = await manager.ensureSavedLoginDetailed(pk, { floodGate: gated });
      if (budgetSpent) return budgetStop();
      if (login === 'failed') return fail('no_credential');
      if (manager.getLoginRole(pk) === 'guest') return fail('guest_role');

      const request = buildSubscribeRequest(tag, SUBSCRIBE_REQUEST_SECS, encodeMinDeltas(sub.voltageDelta, sub.temperatureDelta));
      if (!(await gated())) return budgetStop();
      let reply = await manager.subscribeTelemetry(pk, tag, request);
      if (reply === null && login === 'resumed' && (await manager.retryLoginAfterStaleSession(pk, gated))) {
        if (manager.getLoginRole(pk) === 'guest') return fail('guest_role');
        if (!(await gated())) return budgetStop();
        reply = await manager.subscribeTelemetry(pk, tag, request);
      }
      if (budgetSpent) return budgetStop();
      if (reply === null) return fail('no_reply');

      const { expirySecs, scope } = parseSubscribeReply(reply);
      if (expirySecs === 0) return fail('refused');
      const at = this.nowFn();
      await repo.update(sourceId, pk, {
        expiresAt: at + expirySecs * 1000,
        scope: scope || null,
        lastSuccessAt: at,
        missCount: 0,
        cooldownUntil: null,
        lastError: null,
      }, at);
      logger.info(`[MeshCoreTelemSub:${sourceId}] subscribed to ${keyShort}… for ${expirySecs}s (scope "${scope}")`);
    } catch (err) {
      if (err instanceof TxDisabledError) return; // receive-only turned on mid-tick
      throw err;
    }
  }

  /**
   * Turn a subscription off. Sends one best-effort UNSUBSCRIBE when the node
   * should still be pushing and the mesh-TX slot is free; otherwise the node's
   * subscription lapses on its own within the hour. Pushes that still arrive
   * are dropped (their tag is no longer known).
   */
  async disable(manager: MeshCoreManager | null, sourceId: string, publicKey: string): Promise<void> {
    const repo = this.database.meshcoreTelemetrySubscriptions;
    const before = await repo.get(sourceId, publicKey);
    const now = this.nowFn();
    await repo.update(sourceId, publicKey, {
      enabled: false,
      pushTag: null,
      expiresAt: null,
      scope: null,
      missCount: 0,
      cooldownUntil: null,
      lastError: null,
    }, now);
    if (!manager) return;
    try {
      await this.syncTags(manager, await repo.listEnabled(sourceId));
    } catch (err) {
      logger.debug(`[MeshCoreTelemSub:${sourceId}] push-tag sync after disable failed:`, err);
    }
    if (
      !before
      || !isSubscriptionActive(before, now)
      || !manager.isConnected()
      || manager.isReceiveOnly()
      || manager.hasManualMeshReservation()
      || !manager.tryClaimMeshTxSlot(now)
    ) return;
    void manager.unsubscribeTelemetry(publicKey).catch((err: unknown) =>
      logger.debug(`[MeshCoreTelemSub:${sourceId}] unsubscribe ${publicKey.substring(0, 16)}… failed:`, err));
  }

  /** Store a push from a subscribed node. Receive-only: sends nothing. */
  async handlePush(
    manager: MeshCoreManager,
    data: { tag?: number; timestamp?: number; records?: MeshCoreTelemetryRecord[] },
  ): Promise<void> {
    const tag = Number(data?.tag) >>> 0;
    const publicKey = this.tagMaps.get(manager.sourceId)?.get(tag);
    if (!publicKey) return;
    const records = Array.isArray(data.records) ? data.records : [];
    const now = this.nowFn();
    const scheduler = getMeshCoreRemoteTelemetryScheduler();
    if (scheduler && records.length > 0) {
      const contact = manager.getContact(publicKey);
      await scheduler.ingestPushedLpp(manager, {
        publicKey,
        advType: contact?.advType ?? null,
        name: contact?.advName ?? contact?.name ?? null,
      }, records, now);
    }
    await this.database.meshcoreTelemetrySubscriptions.update(manager.sourceId, publicKey, { lastPushAt: now }, now);
  }

  private async resolveRetryConfig(sourceId: string): Promise<TelemetryRetryConfig> {
    return (await getMeshCoreRemoteTelemetryScheduler()?.resolveRetryConfig(sourceId)) ?? DEFAULT_RETRY_CONFIG;
  }
}

let _service: MeshCoreTelemetrySubscriptionService | null = null;

export function setMeshCoreTelemetrySubscriptionService(s: MeshCoreTelemetrySubscriptionService | null): void {
  _service = s;
}

export function getMeshCoreTelemetrySubscriptionService(): MeshCoreTelemetrySubscriptionService | null {
  return _service;
}
