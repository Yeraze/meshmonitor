/**
 * Repository for `meshcore_dm_path_attempts` (issue #6634): the route each
 * MeshCore DM attempt used and how it ended. PER-SOURCE — every read and write
 * takes a `sourceId`.
 *
 * A row is written as `pending` when the attempt goes out and settled by
 * `(sourceId, messageId, attempt)` when the ack arrives or the retry timer
 * gives up on it.
 */
import { and, desc, eq, gte, lt, ne } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';

export type MeshCoreDmPathOutcome = 'pending' | 'delivered' | 'timeout';

export interface MeshCoreDmPathAttemptRow {
  id?: number;
  sourceId: string;
  messageId: string;
  /** Full lowercase key of the DM recipient. */
  contactPublicKey: string;
  /** 0 for the first send, incremented by each retry (the #5202 wire attempt). */
  attempt: number;
  /** Hop tokens ("a3,7f"); '' = direct (0 hops); null = flood (no cached path). */
  pathHex: string | null;
  /** Bytes per hop token; null for a flood. */
  hashBytes: number | null;
  outcome: MeshCoreDmPathOutcome;
  /** ms since epoch */
  sentAt: number;
  /** ms since epoch; null while pending. */
  resolvedAt: number | null;
}

export class MeshCoreDmPathAttemptsRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private requireSource(sourceId: string, op: string): void {
    if (!sourceId) throw new Error(`MeshCoreDmPathAttemptsRepository.${op} requires a sourceId`);
  }

  private toRow(raw: Record<string, unknown>): MeshCoreDmPathAttemptRow {
    const r = this.normalizeBigInts(raw) as Record<string, unknown>;
    return {
      id: Number(r.id),
      sourceId: String(r.sourceId),
      messageId: String(r.messageId),
      contactPublicKey: String(r.contactPublicKey),
      attempt: Number(r.attempt),
      pathHex: r.pathHex == null ? null : String(r.pathHex),
      hashBytes: r.hashBytes == null ? null : Number(r.hashBytes),
      outcome: String(r.outcome) as MeshCoreDmPathOutcome,
      sentAt: Number(r.sentAt),
      resolvedAt: r.resolvedAt == null ? null : Number(r.resolvedAt),
    };
  }

  /** Record an attempt that just went out. Always stored as `pending`. */
  async insertPending(row: Omit<MeshCoreDmPathAttemptRow, 'id' | 'outcome' | 'resolvedAt'>): Promise<void> {
    this.requireSource(row.sourceId, 'insertPending');
    const t = this.tables.meshcoreDmPathAttempts;
    await this.db.insert(t).values({
      sourceId: row.sourceId,
      messageId: row.messageId,
      contactPublicKey: row.contactPublicKey.toLowerCase(),
      attempt: row.attempt,
      pathHex: row.pathHex,
      hashBytes: row.hashBytes,
      outcome: 'pending',
      sentAt: row.sentAt,
      resolvedAt: null,
    });
  }

  /**
   * Settle the pending attempt. Returns the rows changed (0 when it was already
   * settled, so a late ack after a timeout does not rewrite history twice).
   */
  async resolve(
    sourceId: string,
    messageId: string,
    attempt: number,
    outcome: Exclude<MeshCoreDmPathOutcome, 'pending'>,
    resolvedAt: number,
  ): Promise<number> {
    this.requireSource(sourceId, 'resolve');
    const t = this.tables.meshcoreDmPathAttempts;
    const where = and(
      this.withSourceScope(t, sourceId),
      eq(t.messageId, messageId),
      eq(t.attempt, attempt),
      eq(t.outcome, 'pending'),
    );
    const before = await this.db.select({ id: t.id }).from(t).where(where);
    if (before.length === 0) return 0;
    await this.db.update(t).set({ outcome, resolvedAt }).where(where);
    return before.length;
  }

  /**
   * Settled attempts sent at or after `sinceMs`, newest first, at most `limit`.
   * Pending attempts carry no outcome yet and are left out.
   */
  async getSettledSince(sourceId: string, sinceMs: number, limit: number): Promise<MeshCoreDmPathAttemptRow[]> {
    this.requireSource(sourceId, 'getSettledSince');
    if (limit <= 0) return [];
    const t = this.tables.meshcoreDmPathAttempts;
    const rows = await this.db.select().from(t)
      .where(and(this.withSourceScope(t, sourceId), gte(t.sentAt, sinceMs), ne(t.outcome, 'pending')))
      .orderBy(desc(t.sentAt), desc(t.id))
      .limit(limit);
    return rows.map((r: Record<string, unknown>) => this.toRow(r));
  }

  /** Delete the source's attempts sent before `cutoffMs` (retention). */
  async deleteOlderThan(sourceId: string, cutoffMs: number): Promise<void> {
    this.requireSource(sourceId, 'deleteOlderThan');
    const t = this.tables.meshcoreDmPathAttempts;
    await this.db.delete(t).where(and(this.withSourceScope(t, sourceId), lt(t.sentAt, cutoffMs)));
  }

  /** Delete every attempt of the source (source deletion). */
  async deleteBySourceId(sourceId: string): Promise<void> {
    this.requireSource(sourceId, 'deleteBySourceId');
    const t = this.tables.meshcoreDmPathAttempts;
    await this.db.delete(t).where(this.withSourceScope(t, sourceId));
  }
}
