/**
 * Repository for `meshcore_pathfinding_state` (issue #6748). PER-SOURCE: every
 * read and write takes a `sourceId`.
 *
 * Holds the Auto-Pathfinding miss counter per companion contact: an automatic
 * path discovery that times out bumps it, an answer resets it, and hearing the
 * contact again (advert, DM, learned path) resets it. At
 * MESHCORE_PATHFINDING_MAX_MISSES the scheduler stops flooding that contact.
 */
import { and, eq, gt, sql } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';

export interface MeshCorePathfindingStateRow {
  sourceId: string;
  /** Lower-case 64-hex key of the companion contact. */
  publicKey: string;
  consecutiveMisses: number;
  /** ms; last automatic discovery flood sent. */
  lastAttemptAt: number | null;
  /** ms; last discovery reply received. */
  lastAnsweredAt: number | null;
  /** ms; last automatic discovery that timed out. */
  lastMissAt: number | null;
  /** ms; last time hearing the contact cleared its misses. */
  lastHeardResetAt: number | null;
  updatedAt: number;
}

export class MeshCorePathfindingStateRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private requireSource(sourceId: string, op: string): void {
    if (!sourceId) throw new Error(`MeshCorePathfindingStateRepository.${op} requires a sourceId`);
  }

  private toRow(raw: Record<string, unknown>): MeshCorePathfindingStateRow {
    const r = this.normalizeBigInts(raw) as Record<string, unknown>;
    const num = (v: unknown): number | null => (v == null ? null : Number(v));
    return {
      sourceId: String(r.sourceId),
      publicKey: String(r.publicKey),
      consecutiveMisses: Number(r.consecutiveMisses ?? 0),
      lastAttemptAt: num(r.lastAttemptAt),
      lastAnsweredAt: num(r.lastAnsweredAt),
      lastMissAt: num(r.lastMissAt),
      lastHeardResetAt: num(r.lastHeardResetAt),
      updatedAt: Number(r.updatedAt),
    };
  }

  /** Every row for this source (one per contact ever flooded; small). */
  async listForSource(sourceId: string): Promise<MeshCorePathfindingStateRow[]> {
    this.requireSource(sourceId, 'listForSource');
    const t = this.tables.meshcorePathfindingState;
    const rows = await this.db.select().from(t).where(this.withSourceScope(t, sourceId));
    return rows.map((r: Record<string, unknown>) => this.toRow(r));
  }

  async get(sourceId: string, publicKey: string): Promise<MeshCorePathfindingStateRow | null> {
    this.requireSource(sourceId, 'get');
    const t = this.tables.meshcorePathfindingState;
    const rows = await this.db
      .select()
      .from(t)
      .where(and(this.withSourceScope(t, sourceId), eq(t.publicKey, publicKey.toLowerCase())))
      .limit(1);
    return rows.length > 0 ? this.toRow(rows[0]) : null;
  }

  /** Make sure a row exists (new rows start at 0 misses). */
  private async ensureRow(sourceId: string, key: string, now: number): Promise<void> {
    const t = this.tables.meshcorePathfindingState;
    await this.upsert(t, { sourceId, publicKey: key, consecutiveMisses: 0, updatedAt: now }, [t.sourceId, t.publicKey], { updatedAt: now });
  }

  /** An automatic discovery flood went out. */
  async recordAttempt(sourceId: string, publicKey: string, now: number = Date.now()): Promise<void> {
    this.requireSource(sourceId, 'recordAttempt');
    const t = this.tables.meshcorePathfindingState;
    const key = publicKey.toLowerCase();
    await this.upsert(
      t,
      { sourceId, publicKey: key, consecutiveMisses: 0, lastAttemptAt: now, updatedAt: now },
      [t.sourceId, t.publicKey],
      { lastAttemptAt: now, updatedAt: now },
    );
  }

  /** An automatic discovery timed out: bump the miss counter. */
  async recordMiss(sourceId: string, publicKey: string, now: number = Date.now()): Promise<void> {
    this.requireSource(sourceId, 'recordMiss');
    const t = this.tables.meshcorePathfindingState;
    const key = publicKey.toLowerCase();
    await this.ensureRow(sourceId, key, now);
    await this.db
      .update(t)
      .set({ consecutiveMisses: sql`${t.consecutiveMisses} + 1`, lastMissAt: now, updatedAt: now })
      .where(and(this.withSourceScope(t, sourceId), eq(t.publicKey, key)));
  }

  /** A discovery reply arrived: misses back to 0. */
  async recordAnswered(sourceId: string, publicKey: string, now: number = Date.now()): Promise<void> {
    this.requireSource(sourceId, 'recordAnswered');
    const t = this.tables.meshcorePathfindingState;
    const key = publicKey.toLowerCase();
    await this.upsert(
      t,
      { sourceId, publicKey: key, consecutiveMisses: 0, lastAnsweredAt: now, updatedAt: now },
      [t.sourceId, t.publicKey],
      { consecutiveMisses: 0, lastAnsweredAt: now, updatedAt: now },
    );
  }

  /**
   * The contact was heard (advert, DM, learned path): clear its misses. Only
   * touches a row that has misses, so the common case writes nothing.
   */
  async resetMisses(sourceId: string, publicKey: string, now: number = Date.now()): Promise<void> {
    this.requireSource(sourceId, 'resetMisses');
    const t = this.tables.meshcorePathfindingState;
    await this.db
      .update(t)
      .set({ consecutiveMisses: 0, lastHeardResetAt: now, updatedAt: now })
      .where(and(
        this.withSourceScope(t, sourceId),
        eq(t.publicKey, publicKey.toLowerCase()),
        gt(t.consecutiveMisses, 0),
      ));
  }

  async deleteBySourceId(sourceId: string): Promise<void> {
    this.requireSource(sourceId, 'deleteBySourceId');
    const t = this.tables.meshcorePathfindingState;
    await this.db.delete(t).where(this.withSourceScope(t, sourceId));
  }
}
