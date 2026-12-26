/**
 * Repository for `meshcore_neighbor_snr` (issue #6948): SNR history of a
 * MeshCore repeater's neighbours. PER-SOURCE: every read and write takes a
 * `sourceId`. Keys are stored and matched in lowercase.
 */
import { and, asc, desc, eq, gte, lt, lte, sql } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';
import type { NeighborSnrLink, NeighborSnrPoint } from '../../utils/meshcoreNeighborSnr.js';

export interface NeighborSnrReading {
  neighborPublicKey: string;
  snr: number | null;
  lastHeardSecs: number | null;
}

const round2 = (v: unknown): number => Math.round(Number(v) * 100) / 100;
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export class MeshCoreNeighborSnrRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private requireSource(sourceId: string, op: string): void {
    if (!sourceId) throw new Error(`MeshCoreNeighborSnrRepository.${op} requires a sourceId`);
  }

  /** Store what one neighbour read returned. Entries with no SNR are skipped. */
  async insertReadings(sourceId: string, publicKey: string, readings: readonly NeighborSnrReading[], timestamp: number): Promise<void> {
    this.requireSource(sourceId, 'insertReadings');
    const values = readings
      .filter((r): r is NeighborSnrReading & { snr: number } => typeof r.snr === 'number' && Number.isFinite(r.snr))
      .map((r) => ({
        sourceId,
        publicKey: publicKey.toLowerCase(),
        neighborPublicKey: r.neighborPublicKey.toLowerCase(),
        snr: r.snr,
        lastHeardSecs: r.lastHeardSecs,
        timestamp,
      }));
    if (values.length === 0) return;
    await this.db.insert(this.tables.meshcoreNeighborSnr).values(values);
  }

  /**
   * Every neighbour link of one repeater at or after `sinceMs`, newest first.
   * Stats cover every sample; points are averaged into `bucketMs` buckets.
   */
  async getLinks(sourceId: string, publicKey: string, sinceMs: number, bucketMs: number): Promise<Array<Omit<NeighborSnrLink, 'neighborName'>>> {
    this.requireSource(sourceId, 'getLinks');
    const t = this.tables.meshcoreNeighborSnr;
    const where = and(this.withSourceScope(t, sourceId), eq(t.publicKey, publicKey.toLowerCase()), gte(t.timestamp, sinceMs));
    // Inlined, not bound: PostgreSQL would see two different parameters in
    // SELECT and GROUP BY, and SQLite binds numbers as REAL.
    const bucket = sql`${t.timestamp} - (${t.timestamp} % ${sql.raw(String(Math.max(1, Math.floor(bucketMs))))})`;
    const [stats, buckets] = await Promise.all([
      this.db.select({
        neighborPublicKey: t.neighborPublicKey,
        count: sql`COUNT(*)`,
        avgSnr: sql`AVG(${t.snr})`,
        minSnr: sql`MIN(${t.snr})`,
        maxSnr: sql`MAX(${t.snr})`,
        lastTimestamp: sql`MAX(${t.timestamp})`,
      }).from(t).where(where).groupBy(t.neighborPublicKey),
      this.db.select({
        neighborPublicKey: t.neighborPublicKey,
        timestamp: sql`MAX(${t.timestamp})`,
        snr: sql`AVG(${t.snr})`,
        lastHeardSecs: sql`MIN(${t.lastHeardSecs})`,
      }).from(t).where(where).groupBy(t.neighborPublicKey, bucket),
    ]);

    const points = new Map<string, NeighborSnrPoint[]>();
    for (const b of buckets as Array<Record<string, unknown>>) {
      const key = String(b.neighborPublicKey);
      const list = points.get(key) ?? [];
      list.push({ timestamp: Number(b.timestamp), snr: round2(b.snr), lastHeardSecs: intOrNull(b.lastHeardSecs) });
      points.set(key, list);
    }
    return (stats as Array<Record<string, unknown>>)
      .map((s) => ({
        neighborPublicKey: String(s.neighborPublicKey),
        count: Number(s.count),
        avgSnr: round2(s.avgSnr),
        minSnr: round2(s.minSnr),
        maxSnr: round2(s.maxSnr),
        lastTimestamp: Number(s.lastTimestamp),
        points: (points.get(String(s.neighborPublicKey)) ?? []).sort((a, b) => a.timestamp - b.timestamp),
      }))
      .sort((a, b) => b.lastTimestamp - a.lastTimestamp || a.neighborPublicKey.localeCompare(b.neighborPublicKey));
  }

  /** Raw samples of one link inside a window, oldest first; the newest `limit` when there are more. */
  async getSamples(sourceId: string, publicKey: string, neighborPublicKey: string, startMs: number, endMs: number, limit: number): Promise<NeighborSnrPoint[]> {
    this.requireSource(sourceId, 'getSamples');
    const t = this.tables.meshcoreNeighborSnr;
    const rows = await this.db
      .select({ timestamp: t.timestamp, snr: t.snr, lastHeardSecs: t.lastHeardSecs })
      .from(t)
      .where(and(
        this.withSourceScope(t, sourceId),
        eq(t.publicKey, publicKey.toLowerCase()),
        eq(t.neighborPublicKey, neighborPublicKey.toLowerCase()),
        gte(t.timestamp, startMs),
        lte(t.timestamp, endMs),
      ))
      .orderBy(desc(t.timestamp), asc(t.id))
      .limit(limit);
    return (rows as Array<Record<string, unknown>>)
      .map((r) => ({ timestamp: Number(r.timestamp), snr: round2(r.snr), lastHeardSecs: intOrNull(r.lastHeardSecs) }))
      .reverse();
  }

  /** Retention: delete this source's rows older than `cutoffMs`. */
  async deleteOlderThan(sourceId: string, cutoffMs: number): Promise<void> {
    this.requireSource(sourceId, 'deleteOlderThan');
    const t = this.tables.meshcoreNeighborSnr;
    await this.db.delete(t).where(and(this.withSourceScope(t, sourceId), lt(t.timestamp, cutoffMs)));
  }

  async deleteBySourceId(sourceId: string): Promise<void> {
    this.requireSource(sourceId, 'deleteBySourceId');
    const t = this.tables.meshcoreNeighborSnr;
    await this.db.delete(t).where(this.withSourceScope(t, sourceId));
  }
}
