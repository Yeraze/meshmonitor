/**
 * Repository for `meshcore_path_links`: undirected links between MeshCore
 * nodes, learned passively from the relay paths of packets a source heard.
 * PER-SOURCE: every read and write takes a `sourceId`.
 *
 * Rows are written in batches by `meshcorePathLinkRecorder` (one flush a
 * minute), never from the RX path.
 */
import { and, gte, lt, sql } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';

export interface MeshCorePathLinkRow {
  sourceId: string;
  /** Lower-case 64-hex key; always `< nodeB`. */
  nodeA: string;
  nodeB: string;
  /** ms */
  firstSeenAt: number;
  /** ms */
  lastSeenAt: number;
  observations: number;
}

/** One aggregated delta to fold into a row. */
export interface MeshCorePathLinkDelta {
  nodeA: string;
  nodeB: string;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Observations to add (≥ 1). */
  observations: number;
}

/** Lower-case both keys and put them in canonical order. */
export function canonicalPathLinkPair(a: string, b: string): [string, string] {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? [x, y] : [y, x];
}

export class MeshCorePathLinksRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private requireSource(sourceId: string, op: string): void {
    if (!sourceId) throw new Error(`MeshCorePathLinksRepository.${op} requires a sourceId`);
  }

  private toRow(raw: Record<string, unknown>): MeshCorePathLinkRow {
    const r = this.normalizeBigInts(raw) as Record<string, unknown>;
    return {
      sourceId: String(r.sourceId),
      nodeA: String(r.nodeA),
      nodeB: String(r.nodeB),
      firstSeenAt: Number(r.firstSeenAt),
      lastSeenAt: Number(r.lastSeenAt),
      observations: Number(r.observations ?? 0),
    };
  }

  /**
   * Fold deltas into the table: observations add up, `lastSeenAt` keeps the
   * latest, `firstSeenAt` keeps the earliest. Keys are canonicalised here too,
   * so a caller cannot store the same pair twice.
   */
  async upsertPathLinks(sourceId: string, deltas: MeshCorePathLinkDelta[]): Promise<void> {
    this.requireSource(sourceId, 'upsertPathLinks');
    const t = this.tables.meshcorePathLinks;
    for (const d of deltas) {
      const [nodeA, nodeB] = canonicalPathLinkPair(d.nodeA, d.nodeB);
      if (!nodeA || !nodeB || nodeA === nodeB) continue;
      const add = Math.max(1, Math.floor(d.observations));
      const first = Math.floor(d.firstSeenAt);
      const last = Math.floor(d.lastSeenAt);
      await this.upsert(
        t,
        { sourceId, nodeA, nodeB, firstSeenAt: first, lastSeenAt: last, observations: add },
        [t.sourceId, t.nodeA, t.nodeB],
        {
          observations: sql`${t.observations} + ${add}`,
          lastSeenAt: sql`CASE WHEN ${t.lastSeenAt} < ${last} THEN ${last} ELSE ${t.lastSeenAt} END`,
          firstSeenAt: sql`CASE WHEN ${t.firstSeenAt} > ${first} THEN ${first} ELSE ${t.firstSeenAt} END`,
        },
      );
    }
  }

  /** Links seen at or after `sinceMs` (0 = all), newest first. */
  async getPathLinks(sourceId: string, opts: { sinceMs?: number } = {}): Promise<MeshCorePathLinkRow[]> {
    this.requireSource(sourceId, 'getPathLinks');
    const t = this.tables.meshcorePathLinks;
    const since = Math.max(0, Math.floor(opts.sinceMs ?? 0));
    const rows = await this.db
      .select()
      .from(t)
      .where(and(this.withSourceScope(t, sourceId), gte(t.lastSeenAt, since)))
      .orderBy(sql`${t.lastSeenAt} DESC`);
    return rows.map((r: Record<string, unknown>) => this.toRow(r));
  }

  /** Delete this source's links last seen before `cutoffMs`. */
  async pruneOlderThan(sourceId: string, cutoffMs: number): Promise<void> {
    this.requireSource(sourceId, 'pruneOlderThan');
    const t = this.tables.meshcorePathLinks;
    await this.db
      .delete(t)
      .where(and(this.withSourceScope(t, sourceId), lt(t.lastSeenAt, Math.floor(cutoffMs))));
  }

  async deleteBySourceId(sourceId: string): Promise<void> {
    this.requireSource(sourceId, 'deleteBySourceId');
    const t = this.tables.meshcorePathLinks;
    await this.db.delete(t).where(this.withSourceScope(t, sourceId));
  }
}
