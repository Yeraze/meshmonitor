import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  MeshCoreTelemetrySubscriptionService,
  isSubscriptionDue,
  type TelemetrySubscriptionDatabase,
} from './meshcoreTelemetrySubscriptionService.js';
import type { MeshCoreTelemetrySubscriptionRow } from '../../db/repositories/meshcoreTelemetrySubscriptions.js';
import { DEFAULT_RETRY_CONFIG } from './telemetryRetryPolicy.js';
import { SUBSCRIBE_RENEW_LEAD_MS } from '../../utils/meshcoreTelemetrySubscription.js';

const ingestPushedLpp = vi.fn().mockResolvedValue({ written: 1, sources: ['push:1'] });
vi.mock('./meshcoreRemoteTelemetryScheduler.js', () => ({
  getMeshCoreRemoteTelemetryScheduler: () => ({
    ingestPushedLpp,
    resolveRetryConfig: async () => DEFAULT_RETRY_CONFIG,
  }),
}));

const SRC = 'src-1';
const KEY = 'ab'.repeat(32);
const NOW = 1_800_000_000_000;

function row(o: Partial<MeshCoreTelemetrySubscriptionRow> = {}): MeshCoreTelemetrySubscriptionRow {
  return {
    sourceId: SRC, publicKey: KEY, enabled: true, voltageDelta: 0.1, temperatureDelta: 1,
    pushTag: null, expiresAt: null, scope: null, deltasChangedAt: null, lastAttemptAt: null,
    lastSuccessAt: null, lastPushAt: null, missCount: 0, cooldownUntil: null, lastError: null,
    updatedAt: 0, ...o,
  };
}

function fakeDb(initial: MeshCoreTelemetrySubscriptionRow[]) {
  const rows = new Map(initial.map((r) => [r.publicKey, { ...r }]));
  const db: TelemetrySubscriptionDatabase = {
    meshcoreTelemetrySubscriptions: {
      listEnabled: async () => [...rows.values()].filter((r) => r.enabled).map((r) => ({ ...r })),
      get: async (_s, pk) => (rows.has(pk) ? { ...rows.get(pk)! } : null),
      update: async (_s, pk, patch) => {
        const r = rows.get(pk);
        if (r) Object.assign(r, patch);
      },
    },
  };
  return { db, rows };
}

function fakeManager(o: Record<string, unknown> = {}) {
  return {
    sourceId: SRC,
    isConnected: () => true,
    isReceiveOnly: () => false,
    hasManualMeshReservation: () => false,
    tryClaimMeshTxSlot: vi.fn(() => true),
    // #6748 flood budget: no known path, budget available.
    hasKnownOutPath: vi.fn(() => false),
    getAutoFloodBudgetRemaining: vi.fn(async () => 12),
    autoFloodMinCostCovered: vi.fn(async () => true),
    noteAutoFloodSkip: vi.fn(),
    floodGate: vi.fn(async () => true),
    automaticFloodGate: vi.fn(function (this: { floodGate: () => Promise<boolean> }) { return () => this.floodGate(); }),
    syncTelemetryPushTags: vi.fn(async () => {}),
    ensureSavedLoginDetailed: vi.fn(async () => 'logged_in'),
    getLoginRole: vi.fn(() => 'read_only'),
    retryLoginAfterStaleSession: vi.fn(async () => true),
    // expiry 3600 s, scope "de"
    subscribeTelemetry: vi.fn(async () => [0x10, 0x0e, 0, 0, 0x64, 0x65]),
    unsubscribeTelemetry: vi.fn(async () => true),
    getContact: () => ({ advType: 2, advName: 'Rpt' }),
    ...o,
  };
}

function service(db: TelemetrySubscriptionDatabase, manager: ReturnType<typeof fakeManager>) {
  return new MeshCoreTelemetrySubscriptionService({
    registry: { getAllManagers: () => [manager] } as never,
    database: db,
    now: () => NOW,
  });
}

describe('isSubscriptionDue (#6695)', () => {
  it('is due when never subscribed, and not when disabled', () => {
    expect(isSubscriptionDue(row(), NOW)).toBe(true);
    expect(isSubscriptionDue(row({ enabled: false }), NOW)).toBe(false);
  });

  it('renews only inside the lead window', () => {
    const fresh = row({ expiresAt: NOW + SUBSCRIBE_RENEW_LEAD_MS + 1, lastSuccessAt: NOW - 50 * 60_000 });
    expect(isSubscriptionDue(fresh, NOW)).toBe(false);
    expect(isSubscriptionDue({ ...fresh, expiresAt: NOW + SUBSCRIBE_RENEW_LEAD_MS }, NOW)).toBe(true);
  });

  it('never renews within 5 minutes of a success (short grant)', () => {
    expect(isSubscriptionDue(row({ expiresAt: NOW + 60_000, lastSuccessAt: NOW - 60_000 }), NOW)).toBe(false);
  });

  it('re-subscribes once after a delta change', () => {
    const r = row({ expiresAt: NOW + 50 * 60_000, lastSuccessAt: NOW - 120_000, deltasChangedAt: NOW - 60_000 });
    expect(isSubscriptionDue(r, NOW)).toBe(true);
    expect(isSubscriptionDue({ ...r, lastSuccessAt: NOW - 30_000 }, NOW)).toBe(false);
  });

  it('honours retry delay and cooldown', () => {
    expect(isSubscriptionDue(row({ missCount: 1, lastAttemptAt: NOW - 10_000 }), NOW)).toBe(false);
    expect(isSubscriptionDue(row({ missCount: 1, lastAttemptAt: NOW - DEFAULT_RETRY_CONFIG.retryDelayMs }), NOW)).toBe(true);
    expect(isSubscriptionDue(row({ cooldownUntil: NOW + 1 }), NOW)).toBe(false);
  });
});

describe('MeshCoreTelemetrySubscriptionService (#6695)', () => {
  beforeEach(() => ingestPushedLpp.mockClear());

  it('subscribes through the TX floor and stores tag, expiry and scope', async () => {
    const { db, rows } = fakeDb([row()]);
    const m = fakeManager();
    await service(db, m).tickOneManager(m as never);

    expect(m.tryClaimMeshTxSlot).toHaveBeenCalledTimes(1);
    const [, tag, request] = m.subscribeTelemetry.mock.calls[0] as unknown as [string, number, number[]];
    expect(request[0]).toBe(0x08);
    const r = rows.get(KEY)!;
    expect(r.pushTag).toBe(tag);
    expect(r).toMatchObject({ expiresAt: NOW + 3_600_000, scope: 'de', lastSuccessAt: NOW, missCount: 0, lastError: null });
  });

  it('claims one slot per flooded packet: each login attempt and the subscribe (#6748)', async () => {
    const { db } = fakeDb([row()]);
    const m = fakeManager({
      // Two login attempts (the first got no reply), then logged in.
      ensureSavedLoginDetailed: vi.fn(async (_pk: string, o?: { floodGate?: () => Promise<boolean> }) => {
        await o?.floodGate?.();
        await o?.floodGate?.();
        return 'logged_in';
      }),
    });
    await service(db, m).tickOneManager(m as never);
    expect(m.automaticFloodGate).toHaveBeenCalledWith(KEY, 'telemetry');
    expect(m.floodGate).toHaveBeenCalledTimes(3);
    expect(m.subscribeTelemetry).toHaveBeenCalledTimes(1);
  });

  it('a stale-session retry claims its login and its second subscribe too (#6748)', async () => {
    const { db } = fakeDb([row()]);
    const m = fakeManager({
      ensureSavedLoginDetailed: vi.fn(async () => 'resumed'),
      retryLoginAfterStaleSession: vi.fn(async (_pk: string, gate?: () => Promise<boolean>) => (await gate?.()) ?? true),
      subscribeTelemetry: vi.fn().mockResolvedValueOnce(null).mockResolvedValue([0x10, 0x0e, 0, 0, 0x64, 0x65]),
    });
    await service(db, m).tickOneManager(m as never);
    // subscribe + re-login + subscribe again.
    expect(m.floodGate).toHaveBeenCalledTimes(3);
    expect(m.subscribeTelemetry).toHaveBeenCalledTimes(2);
  });

  it('running out part-way stops the renewal without counting a miss (#6748)', async () => {
    const { db, rows } = fakeDb([row()]);
    let left = 1;
    const m = fakeManager({
      floodGate: vi.fn(async () => left-- > 0),
      ensureSavedLoginDetailed: vi.fn(async (_pk: string, o?: { floodGate?: () => Promise<boolean> }) => {
        await o?.floodGate?.();
        return 'logged_in';
      }),
    });
    await service(db, m).tickOneManager(m as never);
    expect(m.subscribeTelemetry).not.toHaveBeenCalled();
    expect(rows.get(KEY)!.missCount).toBe(0);
  });

  it('skips up front, nothing sent and no TX slot, when the budget cannot cover login + subscribe (#6748)', async () => {
    const { db } = fakeDb([row()]);
    const m = fakeManager({ autoFloodMinCostCovered: vi.fn(async () => false) });
    await service(db, m).tickOneManager(m as never);
    expect(m.autoFloodMinCostCovered).toHaveBeenCalledWith(KEY, NOW);
    expect(m.tryClaimMeshTxSlot).not.toHaveBeenCalled();
    expect(m.ensureSavedLoginDetailed).not.toHaveBeenCalled();
    expect(m.subscribeTelemetry).not.toHaveBeenCalled();
    expect(m.floodGate).not.toHaveBeenCalled();
    expect(m.noteAutoFloodSkip).toHaveBeenCalledWith('budget', NOW);
  });

  it('a refused claim for the subscribe sends nothing (#6748)', async () => {
    const { db } = fakeDb([row()]);
    const m = fakeManager({ floodGate: vi.fn(async () => false) });
    await service(db, m).tickOneManager(m as never);
    expect(m.subscribeTelemetry).not.toHaveBeenCalled();
  });

  it('sends nothing when the slot is taken or nothing is due', async () => {
    const { db } = fakeDb([row()]);
    const busy = fakeManager({ tryClaimMeshTxSlot: vi.fn(() => false) });
    await service(db, busy).tickOneManager(busy as never);
    expect(busy.subscribeTelemetry).not.toHaveBeenCalled();

    const { db: db2 } = fakeDb([row({ expiresAt: NOW + 3_000_000, lastSuccessAt: NOW - 600_000 })]);
    const idle = fakeManager();
    await service(db2, idle).tickOneManager(idle as never);
    expect(idle.tryClaimMeshTxSlot).not.toHaveBeenCalled();
  });

  it('skips receive-only sources but still syncs push tags', async () => {
    const { db } = fakeDb([row({ pushTag: 42 })]);
    const m = fakeManager({ isReceiveOnly: () => true });
    await service(db, m).tickOneManager(m as never);
    expect(m.syncTelemetryPushTags).toHaveBeenCalledWith([42]);
    expect(m.subscribeTelemetry).not.toHaveBeenCalled();
  });

  it('records a miss without subscribing when there is no saved login or only guest', async () => {
    const { db, rows } = fakeDb([row()]);
    const noCred = fakeManager({ ensureSavedLoginDetailed: vi.fn(async () => 'failed') });
    await service(db, noCred).tickOneManager(noCred as never);
    expect(noCred.subscribeTelemetry).not.toHaveBeenCalled();
    expect(rows.get(KEY)).toMatchObject({ missCount: 1, lastError: 'no_credential', lastAttemptAt: NOW });

    const { db: db2, rows: rows2 } = fakeDb([row()]);
    const guest = fakeManager({ getLoginRole: vi.fn(() => 'guest') });
    await service(db2, guest).tickOneManager(guest as never);
    expect(guest.subscribeTelemetry).not.toHaveBeenCalled();
    expect(rows2.get(KEY)?.lastError).toBe('guest_role');
  });

  it('logs in fresh and retries once when a resumed session gets no reply', async () => {
    const { db, rows } = fakeDb([row()]);
    const subscribe = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce([0x10, 0x0e, 0, 0]);
    const m = fakeManager({ ensureSavedLoginDetailed: vi.fn(async () => 'resumed'), subscribeTelemetry: subscribe });
    await service(db, m).tickOneManager(m as never);
    expect(m.retryLoginAfterStaleSession).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(rows.get(KEY)?.expiresAt).toBe(NOW + 3_600_000);
  });

  it('treats expiry 0 as refused and a timeout as no_reply', async () => {
    const { db, rows } = fakeDb([row()]);
    const refused = fakeManager({ subscribeTelemetry: vi.fn(async () => [0, 0, 0, 0]) });
    await service(db, refused).tickOneManager(refused as never);
    expect(rows.get(KEY)?.lastError).toBe('refused');

    const { db: db2, rows: rows2 } = fakeDb([row()]);
    const silent = fakeManager({ subscribeTelemetry: vi.fn(async () => null) });
    await service(db2, silent).tickOneManager(silent as never);
    expect(rows2.get(KEY)?.lastError).toBe('no_reply');
  });

  it('stores a push with a known tag and ignores unknown tags', async () => {
    const { db, rows } = fakeDb([row({ pushTag: 77, expiresAt: NOW + 3_000_000, lastSuccessAt: NOW - 600_000 })]);
    const m = fakeManager();
    const svc = service(db, m);
    await svc.tickOneManager(m as never); // learns the tag map
    const records = [{ channel: 1, type: 116, value: 4.1 }];

    await svc.handlePush(m as never, { tag: 99, timestamp: 1, records });
    expect(ingestPushedLpp).not.toHaveBeenCalled();

    await svc.handlePush(m as never, { tag: 77, timestamp: 1, records });
    expect(ingestPushedLpp).toHaveBeenCalledWith(m, expect.objectContaining({ publicKey: KEY, advType: 2 }), records, NOW);
    expect(rows.get(KEY)?.lastPushAt).toBe(NOW);
  });

  it('disable clears state and sends one unsubscribe only while active', async () => {
    const { db, rows } = fakeDb([row({ pushTag: 77, expiresAt: NOW + 3_000_000 })]);
    const m = fakeManager();
    await service(db, m).disable(m as never, SRC, KEY);
    expect(rows.get(KEY)).toMatchObject({ enabled: false, pushTag: null, expiresAt: null });
    expect(m.unsubscribeTelemetry).toHaveBeenCalledTimes(1);
    expect(m.syncTelemetryPushTags).toHaveBeenCalledWith([]);

    const { db: db2 } = fakeDb([row({ pushTag: 77, expiresAt: NOW - 1 })]);
    const m2 = fakeManager();
    await service(db2, m2).disable(m2 as never, SRC, KEY);
    expect(m2.unsubscribeTelemetry).not.toHaveBeenCalled();
  });
});
