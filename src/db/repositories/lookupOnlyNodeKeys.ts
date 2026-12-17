/**
 * Repository for `lookup_only_node_keys` (issue #6800 Phase 2B). PER-SOURCE —
 * every read and write takes a `sourceId` (or an explicit list of them).
 *
 * One row per (lookup-only source, node, upstream broker): the public key that
 * broker last reported for the node. NodeInfo key agreement reads these rows
 * next to the lookup-only node rows.
 */
import { and, eq, inArray, lt } from 'drizzle-orm';
import { ALL_SOURCES, BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';

export interface LookupOnlyNodeKeyRow {
  sourceId: string;
  nodeNum: number;
  /** Broker URL without credentials, e.g. `mqtts://host:8883`. */
  broker: string;
  publicKey: string;
  /** ms */
  lastSeenAt: number;
}

/** Node numbers per `IN (...)` list, well under every backend's parameter cap. */
const NODE_CHUNK = 500;

export class LookupOnlyNodeKeysRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private requireSource(sourceId: string, op: string): void {
    if (!sourceId) throw new Error(`LookupOnlyNodeKeysRepository.${op} requires a sourceId`);
  }

  private toRow(raw: Record<string, unknown>): LookupOnlyNodeKeyRow {
    const r = this.normalizeBigInts(raw) as Record<string, unknown>;
    return {
      sourceId: String(r.sourceId),
      nodeNum: Number(r.nodeNum),
      broker: String(r.broker),
      publicKey: String(r.publicKey),
      lastSeenAt: Number(r.lastSeenAt),
    };
  }

  /**
   * Record the key `broker` reported for `nodeNum` on `sourceId`. A blank key
   * or broker records nothing: a keyless NodeInfo says nothing about the key.
   */
  async upsertKey(
    sourceId: string,
    nodeNum: number,
    broker: string,
    publicKey: string | null | undefined,
    now: number = Date.now(),
  ): Promise<void> {
    this.requireSource(sourceId, 'upsertKey');
    if (!broker || !publicKey) return;
    const t = this.tables.lookupOnlyNodeKeys;
    const num = Number(nodeNum) >>> 0;
    await this.upsert(
      t,
      { sourceId, nodeNum: num, broker, publicKey, lastSeenAt: now },
      [t.sourceId, t.nodeNum, t.broker],
      { publicKey, lastSeenAt: now },
    );
  }

  /**
   * Every key row on the given sources, optionally narrowed to `nodeNums`.
   * An empty source list returns nothing.
   */
  async listKeys(sourceIds: readonly string[], nodeNums?: readonly number[]): Promise<LookupOnlyNodeKeyRow[]> {
    if (sourceIds.length === 0) return [];
    const t = this.tables.lookupOnlyNodeKeys;
    const scope = this.withSourceScope(t, [...sourceIds]);
    if (nodeNums === undefined) {
      const rows = await this.db.select().from(t).where(scope);
      return rows.map((r: Record<string, unknown>) => this.toRow(r));
    }
    const nums = [...new Set(nodeNums.map((n) => Number(n) >>> 0))];
    const out: LookupOnlyNodeKeyRow[] = [];
    for (let i = 0; i < nums.length; i += NODE_CHUNK) {
      const chunk = nums.slice(i, i + NODE_CHUNK);
      const rows = await this.db.select().from(t).where(and(scope, inArray(t.nodeNum, chunk)));
      for (const r of rows) out.push(this.toRow(r));
    }
    return out;
  }

  /** The key rows for one node across the given sources. */
  async listKeysForNode(sourceIds: readonly string[], nodeNum: number): Promise<LookupOnlyNodeKeyRow[]> {
    return this.listKeys(sourceIds, [nodeNum]);
  }

  async deleteBySourceId(sourceId: string): Promise<void> {
    this.requireSource(sourceId, 'deleteBySourceId');
    const t = this.tables.lookupOnlyNodeKeys;
    await this.db.delete(t).where(this.withSourceScope(t, sourceId));
  }

  /** Every row on every source: the admin "purge all nodes" path only. */
  async deleteAllSources(): Promise<void> {
    const t = this.tables.lookupOnlyNodeKeys;
    await this.db.delete(t).where(this.withSourceScope(t, ALL_SOURCES));
  }

  /** Delete `sourceId`'s rows not seen since `cutoffMs`. Returns the count removed. */
  async deleteOlderThan(sourceId: string, cutoffMs: number): Promise<number> {
    this.requireSource(sourceId, 'deleteOlderThan');
    const t = this.tables.lookupOnlyNodeKeys;
    const result = await this.db
      .delete(t)
      .where(and(this.withSourceScope(t, sourceId), lt(t.lastSeenAt, cutoffMs)));
    return this.getAffectedRows(result);
  }

  /** Delete one node's rows on one source (a node delete). */
  async deleteForNode(sourceId: string, nodeNum: number): Promise<void> {
    this.requireSource(sourceId, 'deleteForNode');
    const t = this.tables.lookupOnlyNodeKeys;
    await this.db.delete(t).where(and(this.withSourceScope(t, sourceId), eq(t.nodeNum, Number(nodeNum) >>> 0)));
  }
}
