/**
 * Repository for `meshcore_telemetry_subscriptions` (issue #6695). PER-SOURCE —
 * every read and write takes a `sourceId`.
 */
import { and, eq } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';
import type { TelemetrySubscriptionError } from '../../utils/meshcoreTelemetrySubscription.js';

export interface MeshCoreTelemetrySubscriptionRow {
  sourceId: string;
  /** Lower-case 64-hex key of the remote node. */
  publicKey: string;
  enabled: boolean;
  voltageDelta: number;
  temperatureDelta: number;
  /** u32 tag the node puts on each push; null until the first subscribe. */
  pushTag: number | null;
  /** ms; when the node's subscription lapses. */
  expiresAt: number | null;
  /** Region name the node will flood pushes in when it has no path. */
  scope: string | null;
  /** ms; set when the deltas change so the next tick re-subscribes. */
  deltasChangedAt: number | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastPushAt: number | null;
  missCount: number;
  cooldownUntil: number | null;
  lastError: TelemetrySubscriptionError | null;
  updatedAt: number;
}

/** Fields a caller may change. Absent fields keep their stored value. */
export type MeshCoreTelemetrySubscriptionPatch = Partial<Omit<MeshCoreTelemetrySubscriptionRow, 'sourceId' | 'publicKey' | 'updatedAt'>>;

export class MeshCoreTelemetrySubscriptionsRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private requireSource(sourceId: string, op: string): void {
    if (!sourceId) throw new Error(`MeshCoreTelemetrySubscriptionsRepository.${op} requires a sourceId`);
  }

  private toRow(raw: Record<string, unknown>): MeshCoreTelemetrySubscriptionRow {
    const r = this.normalizeBigInts(raw) as Record<string, unknown>;
    const num = (v: unknown): number | null => (v == null ? null : Number(v));
    return {
      sourceId: String(r.sourceId),
      publicKey: String(r.publicKey),
      enabled: r.enabled === true || r.enabled === 1,
      voltageDelta: Number(r.voltageDelta),
      temperatureDelta: Number(r.temperatureDelta),
      pushTag: num(r.pushTag),
      expiresAt: num(r.expiresAt),
      scope: r.scope == null ? null : String(r.scope),
      deltasChangedAt: num(r.deltasChangedAt),
      lastAttemptAt: num(r.lastAttemptAt),
      lastSuccessAt: num(r.lastSuccessAt),
      lastPushAt: num(r.lastPushAt),
      missCount: Number(r.missCount ?? 0),
      cooldownUntil: num(r.cooldownUntil),
      lastError: r.lastError == null ? null : (String(r.lastError) as TelemetrySubscriptionError),
      updatedAt: Number(r.updatedAt),
    };
  }

  async get(sourceId: string, publicKey: string): Promise<MeshCoreTelemetrySubscriptionRow | null> {
    this.requireSource(sourceId, 'get');
    const t = this.tables.meshcoreTelemetrySubscriptions;
    const rows = await this.db
      .select()
      .from(t)
      .where(and(this.withSourceScope(t, sourceId), eq(t.publicKey, publicKey.toLowerCase())))
      .limit(1);
    return rows.length > 0 ? this.toRow(rows[0]) : null;
  }

  async listEnabled(sourceId: string): Promise<MeshCoreTelemetrySubscriptionRow[]> {
    this.requireSource(sourceId, 'listEnabled');
    const t = this.tables.meshcoreTelemetrySubscriptions;
    const rows = await this.db
      .select()
      .from(t)
      .where(and(this.withSourceScope(t, sourceId), eq(t.enabled, true)));
    return rows.map((r: Record<string, unknown>) => this.toRow(r));
  }

  /**
   * Insert or update one row. A new row takes `defaults` for the deltas when
   * the patch does not name them.
   */
  async put(
    sourceId: string,
    publicKey: string,
    patch: MeshCoreTelemetrySubscriptionPatch,
    defaults: { voltageDelta: number; temperatureDelta: number },
    now: number = Date.now(),
  ): Promise<void> {
    this.requireSource(sourceId, 'put');
    const t = this.tables.meshcoreTelemetrySubscriptions;
    const key = publicKey.toLowerCase();
    const set = { ...patch, updatedAt: now };
    await this.upsert(t, {
      sourceId,
      publicKey: key,
      voltageDelta: defaults.voltageDelta,
      temperatureDelta: defaults.temperatureDelta,
      ...set,
    }, [t.sourceId, t.publicKey], set);
  }

  /** Update an existing row; no-op when absent. */
  async update(sourceId: string, publicKey: string, patch: MeshCoreTelemetrySubscriptionPatch, now: number = Date.now()): Promise<void> {
    this.requireSource(sourceId, 'update');
    const t = this.tables.meshcoreTelemetrySubscriptions;
    await this.db
      .update(t)
      .set({ ...patch, updatedAt: now })
      .where(and(this.withSourceScope(t, sourceId), eq(t.publicKey, publicKey.toLowerCase())));
  }

  async deleteBySourceId(sourceId: string): Promise<void> {
    this.requireSource(sourceId, 'deleteBySourceId');
    const t = this.tables.meshcoreTelemetrySubscriptions;
    await this.db.delete(t).where(this.withSourceScope(t, sourceId));
  }
}
