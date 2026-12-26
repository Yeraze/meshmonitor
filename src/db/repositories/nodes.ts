/**
 * Nodes Repository
 *
 * Handles all node-related database operations.
 * Supports SQLite, PostgreSQL, and MySQL through Drizzle ORM.
 */
import { eq, gt, gte, lt, isNull, or, desc, asc, and, isNotNull, ne, sql, inArray, notInArray, count, countDistinct, getTableColumns } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase, SourceScope, SourceSetScope, ALL_SOURCES } from './base.js';
import { getLookupOnlySourceIds } from '../lookupOnlySourceIds.js';
import { DatabaseType, DbNode } from '../types.js';
import { logger } from '../../utils/logger.js';
import { isValidNodeNum } from '../../server/constants/meshtastic.js';
import { isBlankMacAddr } from '../../utils/nodeFieldBlanks.js';
import { NodeNameHistoryRepository, isMeshtasticRename } from './nodeNameHistory.js';
import type { TransportCounts } from '../../utils/transportSeries.js';
import type { AircraftBasis } from '../../utils/aircraftClassification.js';
import { resolveFirstHeard } from '../../utils/firstHeard.js';
import { keepSharedKeyText } from '../../utils/keySecurityDetails.js';
import { applyMeshtasticNodeNameSanitizer } from '../../utils/nodeNameSanitizerRuntime.js';

/** Max ids per `IN (...)` in the batched node lookups below. */
const NODE_LOOKUP_BATCH = 500;

/**
 * Hook for keeping an external in-memory node cache coherent with PG/MySQL writes.
 *
 * Background: DatabaseService maintains a `nodesCache` (PG/MySQL only) for sync-method
 * compatibility. The cache is loaded once at startup, but production writes flow
 * through this repository directly — bypassing the DatabaseService facade — so without
 * this hook the cache goes stale after every new node discovery (issue #2858).
 *
 * The repository fetches authoritative rows from the DB before invoking the hook so
 * the cache always reflects DB state, not the repo's pre-write inputs.
 *
 * SQLite paths skip the hook entirely (the SQLite cache is structured differently
 * and reads from DB directly).
 */
export interface NodesCacheHook {
  /** Replace or remove a single (nodeNum, sourceId) cache entry. node=null removes. */
  setNode(nodeNum: number, sourceId: string, node: DbNode | null): void;
  /** Replace all cache entries for nodeNum. Removes entries not present in `nodes`. */
  setNodeAcrossSources(nodeNum: number, nodes: DbNode[]): void;
  /** Replace all cache entries matching nodeId. Removes entries not present in `nodes`. */
  setNodeByNodeId(nodeId: string, nodes: DbNode[]): void;
  /** Clear the entire cache. */
  clear(): void;
}

/**
 * One node's identity/liveness columns, as read by {@link
 * NodesRepository.getIdentityRows}. Backs the Meshtastic 2.8 node-number
 * change detector (issue #5032).
 */
export interface NodeIdentityRow {
  nodeNum: number;
  nodeId: string;
  longName: string | null;
  shortName: string | null;
  /** Base64, as stored. Empty string and null both mean "no key on file". */
  publicKey: string | null;
  hwModel: number | null;
  firmwareVersion: string | null;
  /** Unix **seconds**. */
  lastHeard: number | null;
  /**
   * When MeshMonitor first created this row, in **milliseconds** — `upsertNode`
   * writes `Date.now()`. Note the unit mismatch with `lastHeard` above; the
   * consumer normalises before comparing them.
   */
  createdAt: number;
}

/**
 * Values written by the aircraft classification service (#5364/#5365 Phase 1
 * WP1) — see {@link NodesRepository.setAircraftClassification}.
 */
export interface AircraftClassificationWrite {
  likelyAircraft: boolean | null;
  aircraftBasis: AircraftBasis | null;
  groundElevation: number | null;
  heightAboveGround: number | null;
  aircraftClassifiedAt: number | null;
}

/**
 * One node's row as read by {@link NodesRepository.getAircraftReclassifyRows}
 * — the effective-position inputs (D17) plus the current classification, so
 * `reclassifySource` can recompute without a network call.
 */
export interface AircraftReclassifyRow {
  nodeNum: number;
  altitude: number | null;
  groundElevation: number | null;
  likelyAircraft: boolean | null;
  aircraftBasis: string | null;
  heightAboveGround: number | null;
  positionOverrideEnabled: boolean | null;
  latitudeOverride: number | null;
  longitudeOverride: number | null;
  altitudeOverride: number | null;
  latitude: number | null;
  longitude: number | null;
  /** Phase 2 "confirmed fixed" anchor (D4); both null when not marked. */
  aircraftFixedLatitude: number | null;
  aircraftFixedLongitude: number | null;
  /** #5715 manual mark ('not_aircraft' | 'aircraft'); null when none. */
  aircraftManualMark: string | null;
}

/**
 * A manual aircraft mark to store (#5715) — see
 * {@link NodesRepository.setAircraftManualMark}. `null` clears it.
 */
export type AircraftManualMarkWrite =
  | { mode: 'not_aircraft'; atMs: number; byUserId: number | null; lat: number; lon: number }
  | { mode: 'aircraft'; atMs: number; byUserId: number | null };

/**
 * One flagged node as read by {@link NodesRepository.listAircraftAgeOutCandidates}
 * (#5364/#5365 Phase 2) — what the age-out sweep needs to decide, protect,
 * ignore, and anchor a fixed mark.
 */
export interface AircraftAgeOutCandidate {
  nodeNum: number;
  nodeId: string;
  longName: string | null;
  shortName: string | null;
  /** Unix **seconds**. */
  lastHeard: number | null;
  isFavorite: boolean;
  isIgnored: boolean;
  aircraftAgedOutAt: number | null;
  /** #5715: the sweep's fixed rule skips a node a person marked 'aircraft'. */
  aircraftManualMark: string | null;
  positionOverrideEnabled: boolean | null;
  latitudeOverride: number | null;
  longitudeOverride: number | null;
  altitudeOverride: number | null;
  latitude: number | null;
  longitude: number | null;
  altitude: number | null;
}

/**
 * Restricts getAllNodes to nodes with at least one "live" row across
 * `sourceIds` (see NodesRepository.liveNodeNumsQuery). The dashboard age cut
 * (#6032) keeps every row of a node when any row passes, so it filters on
 * nodeNum, not on the row itself.
 */
export interface LiveNodeFilter {
  sourceIds: string[];
  /** Unix seconds. */
  minLastHeard: number;
  keepNodeNums: number[];
  /**
   * The nodeNums getLiveNodeNums returned for this filter. When set they are
   * bound as a list, so a caller reading several sources runs the "which nodes
   * are live" scan once instead of once per source.
   */
  nodeNums?: number[];
}

/**
 * Repository for node operations
 */
export class NodesRepository extends BaseRepository {
  private cacheHook: NodesCacheHook | null = null;

  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  /**
   * Register a cache hook to be notified of node writes (PG/MySQL only).
   * Pass null to detach. See {@link NodesCacheHook} for semantics.
   */
  setCacheHook(hook: NodesCacheHook | null): void {
    this.cacheHook = hook;
  }

  private cacheEnabled(): boolean {
    return this.cacheHook !== null && (this.dbType === 'postgres' || this.dbType === 'mysql');
  }

  private async syncCacheNode(nodeNum: number, sourceId: string): Promise<void> {
    if (!this.cacheEnabled()) return;
    try {
      const fresh = await this.getNode(nodeNum, sourceId);
      this.cacheHook!.setNode(nodeNum, sourceId, fresh);
    } catch (err) {
      logger.error('NodesRepository cache sync (single) failed:', err);
    }
  }

  private async syncCacheAcrossSources(nodeNum: number): Promise<void> {
    if (!this.cacheEnabled()) return;
    try {
      const { nodes } = this.tables;
      const rows = await this.db.select().from(nodes).where(eq(nodes.nodeNum, nodeNum));
      const fresh = (this.normalizeBigInts(rows) ?? []) as DbNode[];
      this.cacheHook!.setNodeAcrossSources(nodeNum, fresh);
    } catch (err) {
      logger.error('NodesRepository cache sync (cross-source) failed:', err);
    }
  }

  private async syncCacheByNodeId(nodeId: string): Promise<void> {
    if (!this.cacheEnabled()) return;
    try {
      const { nodes } = this.tables;
      const rows = await this.db.select().from(nodes).where(eq(nodes.nodeId, nodeId));
      const fresh = (this.normalizeBigInts(rows) ?? []) as DbNode[];
      this.cacheHook!.setNodeByNodeId(nodeId, fresh);
    } catch (err) {
      logger.error('NodesRepository cache sync (by-nodeId) failed:', err);
    }
  }

  private removeCacheNode(nodeNum: number, sourceId: string): void {
    if (!this.cacheEnabled()) return;
    try {
      this.cacheHook!.setNode(nodeNum, sourceId, null);
    } catch (err) {
      logger.error('NodesRepository cache remove failed:', err);
    }
  }

  private clearCacheAll(): void {
    if (!this.cacheEnabled()) return;
    try {
      this.cacheHook!.clear();
    } catch (err) {
      logger.error('NodesRepository cache clear failed:', err);
    }
  }

  /**
   * Helper to coerce timestamp values to integers for PostgreSQL BIGINT columns.
   * PostgreSQL BIGINT does not accept decimal values, so we truncate to integer.
   */
  private coerceBigintField(value: number | null | undefined): number | null {
    if (value === null || value === undefined) return null;
    // Truncate to integer - handles both Date.now() (ms) and Date.now()/1000 (s with decimals)
    return Math.floor(value);
  }

  /**
   * Earliest `createdAt` (epoch ms) among one source's node rows, or null when it
   * has none. The new-node alert gate uses it to tell a long-running source from
   * a brand-new one (#6341).
   */
  async getEarliestNodeCreatedAt(sourceId: string): Promise<number | null> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ createdAt: nodes.createdAt })
      .from(nodes)
      .where(eq(nodes.sourceId, sourceId))
      .orderBy(asc(nodes.createdAt))
      .limit(1);
    const v = rows[0]?.createdAt;
    return v === null || v === undefined ? null : Number(v);
  }

  /**
   * Get a node by nodeNum, optionally scoped to a source.
   *
   * When sourceId is provided, the WHERE clause is scoped per-source — required
   * after migration 029 made (nodeNum, sourceId) the composite PK. When omitted,
   * returns the first matching row across any source (legacy / cross-source
   * lookups retained for back-compat with non-threaded callers).
   */
  async getNode(nodeNum: number, sourceId?: string): Promise<DbNode | null> {
    if (!isValidNodeNum(nodeNum)) {
      // Defensive guard: PG `bigint` rejects out-of-range JS numbers with
      // `invalid input syntax for type bigint` (issue #3186). Treat the
      // value as "no such node" rather than crashing the query.
      logger.warn(`NodesRepository.getNode: rejecting out-of-range nodeNum ${nodeNum}`);
      return null;
    }
    const { nodes } = this.tables;
    const whereClause = sourceId
      ? and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId))
      : eq(nodes.nodeNum, nodeNum);
    const result = await this.db
      .select()
      .from(nodes)
      .where(whereClause)
      .limit(1);

    if (result.length === 0) return null;
    return this.normalizeBigInts(result[0]) as DbNode;
  }

  /**
   * The two columns the node visibility rule reads (`channel_N:viewOnMap`,
   * private position override), for one node on one source. Null when the
   * source holds no such node. A narrow read for the WebSocket gate, which
   * asks once per live node update: a third of the cost of `getNode`.
   */
  async getNodeViewFacts(
    nodeNum: number,
    sourceId: string,
  ): Promise<{ channel: number | null; positionOverrideIsPrivate: boolean } | null> {
    if (!isValidNodeNum(nodeNum)) return null;
    const { nodes } = this.tables;
    const result = await this.db
      .select({ channel: nodes.channel, positionOverrideIsPrivate: nodes.positionOverrideIsPrivate })
      .from(nodes)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)))
      .limit(1);
    if (result.length === 0) return null;
    const row = result[0] as { channel: number | null; positionOverrideIsPrivate: unknown };
    return {
      channel: row.channel === null || row.channel === undefined ? null : Number(row.channel),
      positionOverrideIsPrivate: !!row.positionOverrideIsPrivate,
    };
  }

  /**
   * Get multiple nodes by nodeNum in a single query
   */
  async getNodesByNums(nodeNums: number[], sourceId?: string): Promise<Map<number, DbNode>> {
    if (nodeNums.length === 0) return new Map();
    // Filter out-of-range values up front (issue #3186) — one bad entry would
    // otherwise fail the whole batch query against a PG `bigint` column.
    const validNums = nodeNums.filter((n) => {
      if (isValidNodeNum(n)) return true;
      logger.warn(`NodesRepository.getNodesByNums: dropping out-of-range nodeNum ${n}`);
      return false;
    });
    if (validNums.length === 0) return new Map();

    const { nodes } = this.tables;
    const whereClause = sourceId
      ? and(inArray(nodes.nodeNum, validNums), eq(nodes.sourceId, sourceId))
      : inArray(nodes.nodeNum, validNums);
    const result = await this.db
      .select()
      .from(nodes)
      .where(whereClause);

    const map = new Map<number, DbNode>();
    for (const row of result) {
      const node = this.normalizeBigInts(row) as DbNode;
      map.set(node.nodeNum, node);
    }
    return map;
  }

  /**
   * Display names for a batch of nodeNums, scoped to a set of sources.
   *
   * Exists so reports can label rows without pulling whole node records:
   * it selects three columns instead of `select()`'s full row, and takes an
   * ARRAY of sourceIds because callers scope by the user's permitted sources
   * (getNodesByNums' single optional sourceId cannot express that, and
   * omitting it would search every source — leaking names from sources the
   * caller has no permission for).
   *
   * A nodeNum can exist in several sources with differing NodeInfo freshness.
   * The first non-empty name wins, so a source that never heard a NodeInfo
   * (empty/absent names) does not mask a source that did.
   */
  async getNodeNamesByNums(
    nodeNums: number[],
    sourceIds: string[],
  ): Promise<Map<number, { longName: string | null; shortName: string | null }>> {
    const map = new Map<number, { longName: string | null; shortName: string | null }>();
    if (nodeNums.length === 0 || sourceIds.length === 0) return map;

    // Same out-of-range guard as getNodesByNums (#3186): one bad entry would
    // otherwise fail the whole batch against a PG/MySQL bigint column.
    const validNums = nodeNums.filter((n) => {
      if (isValidNodeNum(n)) return true;
      logger.warn(`NodesRepository.getNodeNamesByNums: dropping out-of-range nodeNum ${n}`);
      return false;
    });
    if (validNums.length === 0) return map;

    const { nodes } = this.tables;
    const uniqueNums = [...new Set(validNums)];
    const result: Array<{ nodeNum: unknown; longName: string | null; shortName: string | null }> = [];
    // Batched so a large page never exceeds a backend's bound-parameter cap.
    for (let i = 0; i < uniqueNums.length; i += NODE_LOOKUP_BATCH) {
      const batch = uniqueNums.slice(i, i + NODE_LOOKUP_BATCH);
      result.push(
        ...(await this.db
          .select({ nodeNum: nodes.nodeNum, longName: nodes.longName, shortName: nodes.shortName })
          .from(nodes)
          .where(and(inArray(nodes.nodeNum, batch), inArray(nodes.sourceId, sourceIds)))),
      );
    }

    for (const row of result) {
      // nodeNum is BIGINT on PG/MySQL and arrives as a string there — coerce
      // before using it as a Map key or lookups by number silently miss.
      const nodeNum = Number(row.nodeNum);
      const longName = row.longName ?? null;
      const shortName = row.shortName ?? null;
      const existing = map.get(nodeNum);
      if (!existing) {
        map.set(nodeNum, { longName, shortName });
        continue;
      }
      map.set(nodeNum, {
        longName: existing.longName || longName,
        shortName: existing.shortName || shortName,
      });
    }
    return map;
  }

  /**
   * The channel each of these nodeIds was last heard on, for the rows that
   * exist in `sourceId` (or on any source for ALL_SOURCES). One entry per
   * matching row; a nodeId with no row is absent.
   *
   * Exists so a route that only needs "which of these senders may the viewer
   * see?" does not load and map every node on the source (the unread badge
   * polls loaded ~17k rows to answer about a handful of DM senders).
   */
  async getNodeChannelsByNodeIds(
    nodeIds: readonly string[],
    sourceId: SourceScope,
  ): Promise<Array<{ nodeId: string; channel: number | null }>> {
    const unique = [...new Set(nodeIds.filter((id) => typeof id === 'string' && id.length > 0))];
    if (unique.length === 0) return [];
    const { nodes } = this.tables;
    const out: Array<{ nodeId: string; channel: number | null }> = [];
    for (let i = 0; i < unique.length; i += NODE_LOOKUP_BATCH) {
      const batch = unique.slice(i, i + NODE_LOOKUP_BATCH);
      const rows = await this.db
        .select({ nodeId: nodes.nodeId, channel: nodes.channel })
        .from(nodes)
        .where(and(inArray(nodes.nodeId, batch), this.withSourceScope(nodes, sourceId)));
      for (const row of rows as Array<{ nodeId: string | null; channel: unknown }>) {
        if (typeof row.nodeId !== 'string') continue;
        out.push({
          nodeId: row.nodeId,
          channel: row.channel === null || row.channel === undefined ? null : Number(row.channel),
        });
      }
    }
    return out;
  }

  /**
   * List every (sourceId, longName, shortName) row that carries this nodeNum.
   *
   * Used by the "which source should I open this node on?" picker in the Mesh
   * Issues report — a nodeNum can exist on multiple sources with independent
   * NodeInfo, and the caller needs to disambiguate.
   *
   * Unscoped by design: the picker's whole purpose is to enumerate every
   * source where the node exists. The route wrapper is responsible for the
   * permission gate (`nodes:read`); nothing here filters by user.
   */
  async getSourcesForNode(
    nodeNum: number,
  ): Promise<Array<{ sourceId: string; longName: string | null; shortName: string | null }>> {
    if (!isValidNodeNum(nodeNum)) {
      logger.warn(`NodesRepository.getSourcesForNode: rejecting out-of-range nodeNum ${nodeNum}`);
      return [];
    }
    const { nodes } = this.tables;
    const result = await this.db
      .select({ sourceId: nodes.sourceId, longName: nodes.longName, shortName: nodes.shortName })
      .from(nodes)
      // #6800: lookup-only sources are not places a node "is seen".
      .where(and(eq(nodes.nodeNum, nodeNum), this.lookupOnlyExclusion(ALL_SOURCES)));

    const out: Array<{ sourceId: string; longName: string | null; shortName: string | null }> = [];
    for (const row of result) {
      out.push({
        sourceId: row.sourceId,
        longName: row.longName ?? null,
        shortName: row.shortName ?? null,
      });
    }
    return out;
  }

  /**
   * One node's row on every source that holds it, reduced to what a position
   * read needs to decide visibility: the channel the node was last heard on and
   * whether its position is marked private. Both are per source.
   */
  async getNodeVisibilityAcrossSources(
    nodeNum: number,
  ): Promise<Array<{ sourceId: string; channel: number; positionOverrideIsPrivate: boolean }>> {
    if (!isValidNodeNum(nodeNum)) {
      logger.warn(`NodesRepository.getNodeVisibilityAcrossSources: rejecting out-of-range nodeNum ${nodeNum}`);
      return [];
    }
    const { nodes } = this.tables;
    const result = await this.db
      .select({
        sourceId: nodes.sourceId,
        channel: nodes.channel,
        positionOverrideIsPrivate: nodes.positionOverrideIsPrivate,
      })
      .from(nodes)
      .where(eq(nodes.nodeNum, nodeNum));

    const out: Array<{ sourceId: string; channel: number; positionOverrideIsPrivate: boolean }> = [];
    for (const row of result) {
      out.push({
        sourceId: row.sourceId,
        channel: Number(row.channel ?? 0),
        positionOverrideIsPrivate: Boolean(row.positionOverrideIsPrivate),
      });
    }
    return out;
  }

  /**
   * One node's identity fields on every source that holds it (#5729). The
   * new-node alert uses it to tell whether a user already heard of the node
   * from another source they can read. Unscoped by design: the caller filters
   * by the user's permitted sources and never shows the list.
   */
  async getNodeIdentityAcrossSources(
    nodeNum: number,
  ): Promise<Array<{ sourceId: string; longName: string | null; shortName: string | null; hwModel: number | null }>> {
    if (!isValidNodeNum(nodeNum)) return [];
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ sourceId: nodes.sourceId, longName: nodes.longName, shortName: nodes.shortName, hwModel: nodes.hwModel })
      .from(nodes)
      .where(eq(nodes.nodeNum, nodeNum));
    return rows.map((row: { sourceId: string; longName: string | null; shortName: string | null; hwModel: number | null }) => ({
      sourceId: row.sourceId,
      longName: row.longName ?? null,
      shortName: row.shortName ?? null,
      hwModel: row.hwModel == null ? null : Number(row.hwModel),
    }));
  }

  /**
   * For a batch of nodeNums, the source ids that hold a row for each (#5354).
   *
   * Unscoped by design, like `getSourcesForNode`: global tables keyed by
   * nodeNum (asset flags) use it to decide which rows a caller may see. The
   * route is responsible for intersecting the result with permitted sources.
   */
  async getSourceIdsForNodeNums(nodeNums: number[]): Promise<Map<number, string[]>> {
    const validNums = [...new Set(nodeNums)].filter((n) => isValidNodeNum(n));
    const out = new Map<number, string[]>();
    if (validNums.length === 0) return out;
    const { nodes } = this.tables;
    for (let i = 0; i < validNums.length; i += 500) {
      const chunk = validNums.slice(i, i + 500);
      const rows = await this.db
        .select({ nodeNum: nodes.nodeNum, sourceId: nodes.sourceId })
        .from(nodes)
        .where(inArray(nodes.nodeNum, chunk));
      for (const row of rows) {
        const num = Number(row.nodeNum);
        const list = out.get(num);
        if (list) list.push(row.sourceId);
        else out.set(num, [row.sourceId]);
      }
    }
    return out;
  }

  /**
   * Get a node by nodeId, optionally scoped to a source.
   *
   * After migration 029, (nodeId, sourceId) is the composite unique key. When
   * sourceId is provided, the lookup is scoped per-source. When omitted,
   * returns the first matching row across any source (back-compat fallback).
   */
  async getNodeByNodeId(nodeId: string, sourceId?: string): Promise<DbNode | null> {
    const { nodes } = this.tables;
    const whereClause = sourceId
      ? and(eq(nodes.nodeId, nodeId), eq(nodes.sourceId, sourceId))
      : eq(nodes.nodeId, nodeId);
    const result = await this.db
      .select()
      .from(nodes)
      .where(whereClause)
      .limit(1);

    if (result.length === 0) return null;
    return this.normalizeBigInts(result[0]) as DbNode;
  }

  /**
   * Get a node by its 32-byte public key (base64-encoded), optionally scoped
   * to a source. Used by request-routing helpers to resolve a 64-hex-char
   * public-key destination to the node's `nodeNum` so the protocol-level
   * 32-bit address can be used for sending. See `parseDestinationNum`.
   *
   * The repository stores publicKey as base64. Callers passing a hex string
   * should convert via `Buffer.from(hex, 'hex').toString('base64')` first.
   */
  async getNodeByPublicKey(publicKey: string, sourceId?: string): Promise<DbNode | null> {
    if (!publicKey) return null;
    const { nodes } = this.tables;
    const whereClause = sourceId
      ? and(eq(nodes.publicKey, publicKey), eq(nodes.sourceId, sourceId))
      : eq(nodes.publicKey, publicKey);
    const result = await this.db
      .select()
      .from(nodes)
      .where(whereClause)
      .limit(1);

    if (result.length === 0) return null;
    return this.normalizeBigInts(result[0]) as DbNode;
  }

  /**
   * Get all nodes ordered by update time.
   *
   * `omitColumns` leaves the named columns out of the SELECT, so the rows
   * come back without those keys. The dashboard bundle uses it to skip
   * columns no dashboard view reads: on a large mesh (18k rows, 93 columns)
   * reading and copying the unused ones was a large share of each poll.
   */
  /**
   * #6800: a cross-source (`ALL_SOURCES`) read leaves out lookup-only MQTT
   * sources. Their rows are reference data for NodeInfo enrichment only and
   * must not reach node lists, maps or reports. A caller that needs them (the
   * enrichment analysis) names the sources explicitly instead.
   */
  private lookupOnlyExclusion(sourceId: SourceSetScope | undefined) {
    if (sourceId !== ALL_SOURCES) return undefined;
    const ids = getLookupOnlySourceIds();
    return ids.length > 0 ? notInArray(this.tables.nodes.sourceId, ids as string[]) : undefined;
  }

  async getAllNodes(
    sourceId: SourceSetScope,
    opts?: { omitColumns?: readonly string[]; liveAcross?: LiveNodeFilter },
  ): Promise<DbNode[]> {
    const { nodes } = this.tables;
    const omit = opts?.omitColumns;
    const live = opts?.liveAcross;
    const query = omit && omit.length > 0
      ? this.db.select(
          Object.fromEntries(
            Object.entries(getTableColumns(nodes)).filter(([key]) => !omit.includes(key)),
          ) as ReturnType<typeof getTableColumns<typeof nodes>>,
        )
      : this.db.select();
    const result = await query
      .from(nodes)
      .where(live
        ? and(
            this.withSourceScope(nodes, sourceId),
            this.lookupOnlyExclusion(sourceId),
            inArray(nodes.nodeNum, live.nodeNums ?? this.liveNodeNumsQuery(live)),
          )
        : and(this.withSourceScope(nodes, sourceId), this.lookupOnlyExclusion(sourceId)))
      // nodeNum breaks updatedAt ties, so a `liveAcross` read (a different
      // query plan) returns its rows in the same order as the full read.
      .orderBy(desc(nodes.updatedAt), asc(nodes.nodeNum));

    return this.normalizeBigInts(result) as DbNode[];
  }

  /**
   * nodeNums with at least one row in `filter.sourceIds` that is heard since
   * `minLastHeard`, a favourite, an aged-out aircraft, or in `keepNodeNums`.
   * A subquery, so the caller's row order and single round-trip are kept.
   */
  private liveNodeNumsQuery(filter: LiveNodeFilter) {
    const { nodes } = this.tables;
    const conds = [
      gte(nodes.lastHeard, filter.minLastHeard),
      eq(nodes.isFavorite, true),
      isNotNull(nodes.aircraftAgedOutAt),
    ];
    if (filter.keepNodeNums.length > 0) conds.push(inArray(nodes.nodeNum, filter.keepNodeNums));
    return this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(and(inArray(nodes.sourceId, filter.sourceIds), or(...conds)));
  }

  /** The distinct nodeNums liveNodeNumsQuery selects (see LiveNodeFilter.nodeNums). */
  async getLiveNodeNums(filter: LiveNodeFilter): Promise<number[]> {
    const rows: Array<{ nodeNum: unknown }> = await this.liveNodeNumsQuery(filter);
    return [...new Set(rows.map((r) => Number(r.nodeNum)))];
  }

  /**
   * Row count per `channel` for one source. Lets a caller that reads only
   * some rows (getAllNodes `liveAcross`) still report how many rows a
   * channel-permission filter would pass over the whole source.
   */
  async countNodesByChannel(sourceId: SourceScope): Promise<Array<{ channel: number | null; count: number }>> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ channel: nodes.channel, count: count() })
      .from(nodes)
      .where(this.withSourceScope(nodes, sourceId))
      .groupBy(nodes.channel);
    return rows.map((r: { channel: unknown; count: unknown }) => ({
      channel: r.channel == null ? null : Number(r.channel),
      count: Number(r.count),
    }));
  }

  /**
   * Every node ever heard (non-null `lastHeard`), most-recently-heard first.
   * The unbounded twin of getActiveNodes, for maxNodeAgeHours = 0 ("unlimited",
   * #4947/#5376). Unlike getAllNodes it still skips never-heard placeholder
   * rows (FK/topology breadcrumbs).
   */
  async getHeardNodes(sourceId: SourceScope): Promise<DbNode[]> {
    const { nodes } = this.tables;
    const result = await this.db
      .select()
      .from(nodes)
      .where(and(isNotNull(nodes.lastHeard), this.withSourceScope(nodes, sourceId)))
      .orderBy(desc(nodes.lastHeard));

    return this.normalizeBigInts(result) as DbNode[];
  }

  /**
   * Get active nodes (heard within sinceDays), most-recently-heard first.
   *
   * When `limit` is a positive number, at most that many nodes are returned —
   * because the result is ordered by `lastHeard` descending, the cap yields the
   * N most-recently-heard nodes. This bounds result size for callers that emit
   * per-node series (e.g. the v1 metrics endpoint) so an MQTT-firehose source
   * with thousands of rows can't explode a scrape.
   */
  async getActiveNodes(sinceDays: number = 7, sourceId?: SourceSetScope, limit?: number): Promise<DbNode[]> {
    // lastHeard is stored in seconds (Unix timestamp)
    const cutoff = Math.floor(Date.now() / 1000) - (sinceDays * 24 * 60 * 60);
    const { nodes } = this.tables;

    const query = this.db
      .select()
      .from(nodes)
      .where(and(gt(nodes.lastHeard, cutoff), this.withSourceScope(nodes, sourceId), this.lookupOnlyExclusion(sourceId)))
      .orderBy(desc(nodes.lastHeard));

    const result = typeof limit === 'number' && limit > 0
      ? await query.limit(limit)
      : await query;

    return this.normalizeBigInts(result) as DbNode[];
  }

  /**
   * Get total node count
   */
  async getNodeCount(sourceId: SourceScope): Promise<number> {
    const { nodes } = this.tables;
    const result = await this.db.select({ count: count() }).from(nodes)
      .where(and(this.withSourceScope(nodes, sourceId), this.lookupOnlyExclusion(sourceId)));
    return Number(result[0].count);
  }

  /**
   * Distinct nodes whose per-transport "last heard" stamp (#4240, mig 126) falls
   * in `(fromSec, toSec]`. Additive: a node heard over two transports in the
   * same window counts in both (#5101 P3 D3). Excludes `excludeNodeNum` (the
   * local node) when given. NULL stamps never count.
   *
   * One Drizzle `select` with three `SUM(CASE WHEN … THEN 1 ELSE 0 END)`
   * expressions, one per transport column, rather than three separate
   * queries. Coerce each result with `Number(… ?? 0)`: PostgreSQL returns
   * NUMERIC/BIGINT aggregates as strings and MySQL as decimals; the stamp
   * columns themselves are BIGINT on PG/MySQL. `sourceId` is required (see
   * `withSourceScope`).
   */
  async countNodesHeardByTransport(
    sourceId: SourceScope,
    fromSec: number,
    toSec: number,
    excludeNodeNum?: number,
  ): Promise<TransportCounts> {
    const { nodes } = this.tables;

    const conditions = [this.withSourceScope(nodes, sourceId)];
    if (excludeNodeNum !== undefined) {
      conditions.push(ne(nodes.nodeNum, excludeNodeNum));
    }

    const result = await this.db
      .select({
        rf: sql<string | number>`SUM(CASE WHEN ${nodes.transportLastRf} > ${fromSec} AND ${nodes.transportLastRf} <= ${toSec} THEN 1 ELSE 0 END)`,
        udp: sql<string | number>`SUM(CASE WHEN ${nodes.transportLastUdp} > ${fromSec} AND ${nodes.transportLastUdp} <= ${toSec} THEN 1 ELSE 0 END)`,
        mqtt: sql<string | number>`SUM(CASE WHEN ${nodes.transportLastMqtt} > ${fromSec} AND ${nodes.transportLastMqtt} <= ${toSec} THEN 1 ELSE 0 END)`,
      })
      .from(nodes)
      .where(and(...conditions.filter((c): c is Exclude<typeof c, undefined> => c !== undefined)));

    const row = result[0] ?? {};
    return {
      rf: Number(row.rf ?? 0),
      udp: Number(row.udp ?? 0),
      mqtt: Number(row.mqtt ?? 0),
    };
  }

  /**
   * Count nodes whose `lastHeard` falls within the given window (default 2h).
   *
   * Powers the per-source "node activity" badge in the dashboard sidebar so
   * users can tell at a glance whether a source is hearing live mesh traffic
   * even when the gateway link itself is up (issue #2883). The link-state
   * badge only reflects MeshMonitor↔gateway TCP/serial; this complements it
   * with mesh-level liveness.
   *
   * `lastHeard` is stored in seconds (Unix epoch). Returns 0 for a source
   * with no recently-heard nodes.
   */
  async getActiveNodeCount(sourceId: SourceScope, sinceSeconds: number = 7200): Promise<number> {
    const cutoff = Math.floor(Date.now() / 1000) - sinceSeconds;
    const { nodes } = this.tables;
    const result = await this.db
      .select({ count: count() })
      .from(nodes)
      .where(and(gt(nodes.lastHeard, cutoff), this.withSourceScope(nodes, sourceId)));
    return Number(result[0].count);
  }

  /**
   * Count distinct nodeNums across the given source IDs.
   *
   * Used by the Unified source card so the displayed count reflects the
   * deduped merged view (a node present in multiple sources counts once),
   * matching what the user sees when Unified is selected. The previous
   * fallback summed per-source counts, which over-counted shared nodes and
   * made the Unified count drift as the user clicked between sources
   * (issue #2805).
   *
   * Returns 0 when sourceIds is empty.
   */
  async getDistinctNodeCount(sourceIds: string[]): Promise<number> {
    if (sourceIds.length === 0) return 0;
    const { nodes } = this.tables;
    const result = await this.db
      .select({ count: countDistinct(nodes.nodeNum) })
      .from(nodes)
      .where(inArray(nodes.sourceId, sourceIds));
    return Number(result[0].count);
  }

  /**
   * Count distinct nodeNums heard within the window across the given source
   * IDs. Powers the Unified card's node-activity badge (issue #2883) so a
   * single deduped active count is shown across the whole fleet, matching
   * the deduped total. Returns 0 when sourceIds is empty.
   */
  async getDistinctActiveNodeCount(sourceIds: string[], sinceSeconds: number = 7200): Promise<number> {
    if (sourceIds.length === 0) return 0;
    const cutoff = Math.floor(Date.now() / 1000) - sinceSeconds;
    const { nodes } = this.tables;
    const result = await this.db
      .select({ count: countDistinct(nodes.nodeNum) })
      .from(nodes)
      .where(and(inArray(nodes.sourceId, sourceIds), gt(nodes.lastHeard, cutoff)));
    return Number(result[0].count);
  }

  /**
   * Insert or update a node.
   * Keeps branching for:
   * - Update path: coerceBigintField needed for MySQL/Postgres BIGINT timestamps (harmless for SQLite, now unified)
   * - Insert path: MySQL uses onDuplicateKeyUpdate vs onConflictDoUpdate
   */
  private nameHistoryRepo: NodeNameHistoryRepository | null = null;

  /**
   * Record a rename in `node_name_history` (#5862). Best-effort: a failure
   * here must never fail the node write that triggered it.
   */
  private async recordRenameIfChanged(
    existing: DbNode,
    next: { longName?: string | null; shortName?: string | null },
    sourceId: string,
    now: number,
  ): Promise<void> {
    if (!isMeshtasticRename(existing, next, existing.nodeId)) return;
    try {
      this.nameHistoryRepo ??= new NodeNameHistoryRepository(this.db, this.dbType);
      await this.nameHistoryRepo.record({
        sourceId,
        protocol: 'meshtastic',
        nodeKey: String(Number(existing.nodeNum)),
        oldLongName: existing.longName ?? null,
        newLongName: next.longName ?? null,
        oldShortName: existing.shortName ?? null,
        newShortName: next.shortName ?? null,
        changedAt: now,
      });
    } catch (error) {
      logger.warn(`Failed to record name history for node ${existing.nodeId} on ${sourceId}:`, error);
    }
  }

  /** Remove rename history alongside nodes (#5862). Best-effort, like the write. */
  private async dropNameHistory(op: (repo: NodeNameHistoryRepository) => Promise<void>): Promise<void> {
    try {
      this.nameHistoryRepo ??= new NodeNameHistoryRepository(this.db, this.dbType);
      await op(this.nameHistoryRepo);
    } catch (error) {
      logger.warn('Failed to remove node name history:', error);
    }
  }

  async upsertNode(nodeData: Partial<DbNode>, sourceId?: string): Promise<void> {
    if (nodeData.nodeNum === undefined || nodeData.nodeNum === null || !nodeData.nodeId) {
      logger.error('Cannot upsert node: missing nodeNum or nodeId');
      return;
    }
    // Fall back to 'default' source for callers that predate multi-source.
    // After migration 029 the primary key is (nodeNum, sourceId) so a value is always needed.
    // If the caller omits the sourceId arg but the node object itself carries a sourceId
    // (e.g. cached node objects produced by DatabaseService), prefer that over 'default' —
    // otherwise we'd silently insert a stray 'default' row and lose the update on the
    // real source row (see issue #2902).
    const effectiveSourceId = sourceId ?? (nodeData as { sourceId?: string }).sourceId ?? 'default';

    // #6382: opt-in node-name anti-spam. Every Meshtastic ingest path (TCP
    // NodeInfo, device NodeDB sync, MQTT broker/bridge) writes names here, so
    // this is the one seam. A no-op when the feature is off or for our own node.
    const upsertNodeNum: number = nodeData.nodeNum;
    nodeData = applyMeshtasticNodeNameSanitizer(nodeData, effectiveSourceId);

    const now = this.now();
    const { nodes } = this.tables;
    const existingNode = await this.getNode(upsertNodeNum, effectiveSourceId);

    if (existingNode) {
      // Treat '' (and null/undefined) as "not provided" for string identity
      // fields, so a blank incoming name/macaddr preserves the stored value
      // instead of clobbering it (#3456/#3505).
      const nameOrExisting = (incoming: any, existing: any) =>
        (incoming === null || incoming === undefined || incoming === '') ? existing : incoming;
      // #5231: same idea, one field wider. An all-zero MAC is not a MAC —
      // `User.macaddr` was deprecated in firmware 2.1.x, so many nodes
      // broadcast six zero bytes, and '000000000000' sailed past the '' check
      // above and overwrote a real MAC another source had learned.
      const macOrExisting = (incoming: unknown, existing: string | null | undefined) =>
        isBlankMacAddr(incoming) ? existing : (incoming as string);
      // Update existing node - coerceBigintField is safe for all dialects (just Math.floor)
      await this.db
        .update(nodes)
        .set({
          nodeId: nodeData.nodeId ?? existingNode.nodeId,
          // String identity fields: '' means "blank / not reported", not "clear" —
          // preserve a learned value rather than clobber it (#3456/#3505).
          longName: nameOrExisting(nodeData.longName, existingNode.longName),
          shortName: nameOrExisting(nodeData.shortName, existingNode.shortName),
          // hwModel 0 = HardwareModel.UNSET (unknown) — keep a known model.
          hwModel: (nodeData.hwModel === null || nodeData.hwModel === undefined || nodeData.hwModel === 0)
            ? existingNode.hwModel : nodeData.hwModel,
          role: nodeData.role ?? existingNode.role,
          hopsAway: nodeData.hopsAway ?? existingNode.hopsAway,
          viaMqtt: nodeData.viaMqtt ?? existingNode.viaMqtt,
          transportMechanism: nodeData.transportMechanism ?? existingNode.transportMechanism,
          // #4240: per-transport last-seen stamps. Each carries forward
          // independently, so an MQTT echo advances only transportLastMqtt and
          // cannot erase the node's RF history. Staleness is applied at read
          // time against the user's active window, so these never need sweeping.
          transportLastRf: nodeData.transportLastRf ?? existingNode.transportLastRf,
          transportLastMqtt: nodeData.transportLastMqtt ?? existingNode.transportLastMqtt,
          transportLastUdp: nodeData.transportLastUdp ?? existingNode.transportLastUdp,
          // #5156: MQTT consent + direct-RF stamp. Carried forward, so a packet
          // whose bitfield we could not read never erases the last known bit.
          mqttOkToMqtt: nodeData.mqttOkToMqtt ?? existingNode.mqttOkToMqtt,
          mqttOkToMqttAt: this.coerceBigintField(nodeData.mqttOkToMqttAt ?? existingNode.mqttOkToMqttAt),
          rfDirectLastHeard: this.coerceBigintField(nodeData.rfDirectLastHeard ?? existingNode.rfDirectLastHeard),
          isStoreForwardServer: nodeData.isStoreForwardServer ?? existingNode.isStoreForwardServer,
          macaddr: macOrExisting(nodeData.macaddr, existingNode.macaddr),
          latitude: nodeData.latitude ?? existingNode.latitude,
          longitude: nodeData.longitude ?? existingNode.longitude,
          altitude: nodeData.altitude ?? existingNode.altitude,
          batteryLevel: nodeData.batteryLevel ?? existingNode.batteryLevel,
          voltage: nodeData.voltage ?? existingNode.voltage,
          channelUtilization: nodeData.channelUtilization ?? existingNode.channelUtilization,
          airUtilTx: nodeData.airUtilTx ?? existingNode.airUtilTx,
          uptimeSeconds: nodeData.uptimeSeconds ?? existingNode.uptimeSeconds,
          hasXeddsaSigned: nodeData.hasXeddsaSigned ?? existingNode.hasXeddsaSigned,
          lastSignedAt: this.coerceBigintField(nodeData.lastSignedAt ?? existingNode.lastSignedAt),
          lastHeard: this.coerceBigintField(nodeData.lastHeard ?? existingNode.lastHeard),
          // #5390: stamp once, never overwrite (Unix seconds, like lastHeard).
          firstHeard: this.coerceBigintField(
            resolveFirstHeard(existingNode.firstHeard, existingNode.lastHeard, nodeData.lastHeard, 's')
              ?? existingNode.firstHeard,
          ),
          snr: nodeData.snr ?? existingNode.snr,
          rssi: nodeData.rssi ?? existingNode.rssi,
          firmwareVersion: nodeData.firmwareVersion ?? existingNode.firmwareVersion,
          // #5923: an admin-locked channel is not changed by traffic. Only
          // setNodeChannel() writes it while locked.
          channel: existingNode.channelLocked
            ? existingNode.channel
            : (nodeData.channel ?? existingNode.channel),
          isFavorite: existingNode.favoriteLocked
            ? existingNode.isFavorite
            : (nodeData.isFavorite ?? existingNode.isFavorite),
          mobile: nodeData.mobile ?? existingNode.mobile,
          rebootCount: nodeData.rebootCount ?? existingNode.rebootCount,
          // #5231: `nameOrExisting`, not `??`. An unset protobuf `bytes` field
          // decodes to an EMPTY buffer, so the MQTT NodeInfo path handed us
          // `publicKey: ''` — which `??` happily stored, wiping the key a user
          // had just filled in from another source. The enrichment report then
          // re-offered the identical copy on every refresh.
          publicKey: nameOrExisting(nodeData.publicKey, existingNode.publicKey),
          hasPKC: nodeData.hasPKC ?? existingNode.hasPKC,
          lastPKIPacket: this.coerceBigintField(nodeData.lastPKIPacket ?? existingNode.lastPKIPacket),
          // Don't update welcomedAt here - it's managed by markNodeAsWelcomedIfNotAlready
          // to avoid race conditions where this upsert overwrites a concurrent welcome update
          keyIsLowEntropy: nodeData.keyIsLowEntropy !== undefined ? nodeData.keyIsLowEntropy : existingNode.keyIsLowEntropy,
          duplicateKeyDetected: nodeData.duplicateKeyDetected !== undefined ? nodeData.duplicateKeyDetected : existingNode.duplicateKeyDetected,
          keyMismatchDetected: nodeData.keyMismatchDetected !== undefined ? nodeData.keyMismatchDetected : existingNode.keyMismatchDetected,
          // Ingest rewrites this on every NodeInfo and knows nothing about
          // duplicate keys, so a flagged node keeps the scan's text (#6922).
          keySecurityIssueDetails: nodeData.keySecurityIssueDetails === undefined
            ? existingNode.keySecurityIssueDetails
            : (nodeData.duplicateKeyDetected ?? existingNode.duplicateKeyDetected)
              ? keepSharedKeyText(nodeData.keySecurityIssueDetails, existingNode.keySecurityIssueDetails)
              : nodeData.keySecurityIssueDetails,
          positionChannel: nodeData.positionChannel ?? existingNode.positionChannel,
          positionPrecisionBits: nodeData.positionPrecisionBits ?? existingNode.positionPrecisionBits,
          positionLocationSource: nodeData.positionLocationSource ?? existingNode.positionLocationSource,
          positionTimestamp: this.coerceBigintField(nodeData.positionTimestamp ?? existingNode.positionTimestamp),
          positionOverrideEnabled: nodeData.positionOverrideEnabled ?? existingNode.positionOverrideEnabled,
          latitudeOverride: nodeData.latitudeOverride ?? existingNode.latitudeOverride,
          longitudeOverride: nodeData.longitudeOverride ?? existingNode.longitudeOverride,
          altitudeOverride: nodeData.altitudeOverride ?? existingNode.altitudeOverride,
          positionOverrideIsPrivate: nodeData.positionOverrideIsPrivate ?? existingNode.positionOverrideIsPrivate,
          // #3549: preserve the user's "Hide from Map" toggle across packet-driven updates
          hideFromMap: nodeData.hideFromMap ?? existingNode.hideFromMap,
          // #3921: preserve the user's free-text notes across packet-driven updates
          notes: nodeData.notes ?? existingNode.notes,
          // #3684: User capability flags from NodeInfo (preserve prior value if not present)
          isUnmessagable: nodeData.isUnmessagable ?? existingNode.isUnmessagable,
          isLicensed: nodeData.isLicensed ?? existingNode.isLicensed,
          // #4818 Status Message: only the NODE_STATUS_APP handler provides
          // nodeStatus, so `undefined` = "not this packet" (preserve). An empty
          // string is a genuine clear from the node → store null, matching the
          // official clients.
          nodeStatus: nodeData.nodeStatus !== undefined
            ? (nodeData.nodeStatus === '' ? null : nodeData.nodeStatus)
            : existingNode.nodeStatus,
          nodeStatusUpdatedAt: nodeData.nodeStatusUpdatedAt !== undefined
            ? this.coerceBigintField(nodeData.nodeStatusUpdatedAt)
            : existingNode.nodeStatusUpdatedAt,
          updatedAt: now,
        })
        .where(and(eq(nodes.nodeNum, nodeData.nodeNum), eq(nodes.sourceId, effectiveSourceId)));

      // #5862: log a rename (real name to real name) for Node Details.
      await this.recordRenameIfChanged(
        existingNode,
        {
          longName: nameOrExisting(nodeData.longName, existingNode.longName),
          shortName: nameOrExisting(nodeData.shortName, existingNode.shortName),
        },
        effectiveSourceId,
        now,
      );
    } else {
      // Insert new node - coerce BIGINT fields for PostgreSQL
      const newNode = {
        nodeNum: nodeData.nodeNum,
        nodeId: nodeData.nodeId,
        longName: nodeData.longName ?? null,
        shortName: nodeData.shortName ?? null,
        hwModel: nodeData.hwModel ?? null,
        role: nodeData.role ?? null,
        hopsAway: nodeData.hopsAway ?? null,
        viaMqtt: nodeData.viaMqtt ?? null,
        transportMechanism: nodeData.transportMechanism ?? null,
        // #5101 P3 EXTRA: a brand-new node's very first packet stamps
        // `transportLast{Rf,Mqtt,Udp}` in `nodeData` (meshtasticManager.ts
        // ~6407) via this exact INSERT path — there is no separate
        // "NodeInfo only" first-write. Omitting these here silently dropped
        // that first stamp until the node's second packet hit the UPDATE
        // branch below, undercounting `countNodesHeardByTransport` for
        // newly-discovered nodes in the bin they first appeared.
        transportLastRf: this.coerceBigintField(nodeData.transportLastRf),
        transportLastMqtt: this.coerceBigintField(nodeData.transportLastMqtt),
        transportLastUdp: this.coerceBigintField(nodeData.transportLastUdp),
        mqttOkToMqtt: nodeData.mqttOkToMqtt ?? null,
        mqttOkToMqttAt: this.coerceBigintField(nodeData.mqttOkToMqttAt),
        rfDirectLastHeard: this.coerceBigintField(nodeData.rfDirectLastHeard),
        isStoreForwardServer: nodeData.isStoreForwardServer ?? null,
        // #5231: see the conflict-path note below — zero MACs store as null.
        macaddr: isBlankMacAddr(nodeData.macaddr) ? null : nodeData.macaddr,
        latitude: nodeData.latitude ?? null,
        longitude: nodeData.longitude ?? null,
        altitude: nodeData.altitude ?? null,
        batteryLevel: nodeData.batteryLevel ?? null,
        voltage: nodeData.voltage ?? null,
        channelUtilization: nodeData.channelUtilization ?? null,
        airUtilTx: nodeData.airUtilTx ?? null,
        uptimeSeconds: nodeData.uptimeSeconds ?? null,
        hasXeddsaSigned: nodeData.hasXeddsaSigned ?? null,
        lastSignedAt: this.coerceBigintField(nodeData.lastSignedAt) ?? null,
        lastHeard: this.coerceBigintField(nodeData.lastHeard),
        snr: nodeData.snr ?? null,
        rssi: nodeData.rssi ?? null,
        firmwareVersion: nodeData.firmwareVersion ?? null,
        channel: nodeData.channel ?? null,
        isFavorite: nodeData.isFavorite ?? false,
        mobile: nodeData.mobile ?? null,
        rebootCount: nodeData.rebootCount ?? null,
        // #5231: `||`, not `??` — an empty-string key is no key.
        publicKey: nodeData.publicKey || null,
        hasPKC: nodeData.hasPKC ?? null,
        lastPKIPacket: this.coerceBigintField(nodeData.lastPKIPacket),
        welcomedAt: this.coerceBigintField(nodeData.welcomedAt),
        keyIsLowEntropy: nodeData.keyIsLowEntropy ?? null,
        duplicateKeyDetected: nodeData.duplicateKeyDetected ?? null,
        keyMismatchDetected: nodeData.keyMismatchDetected ?? null,
        keySecurityIssueDetails: nodeData.keySecurityIssueDetails ?? null,
        positionChannel: nodeData.positionChannel ?? null,
        positionPrecisionBits: nodeData.positionPrecisionBits ?? null,
        positionLocationSource: nodeData.positionLocationSource ?? null,
        positionTimestamp: this.coerceBigintField(nodeData.positionTimestamp),
        positionOverrideEnabled: nodeData.positionOverrideEnabled ?? false,
        latitudeOverride: nodeData.latitudeOverride ?? null,
        longitudeOverride: nodeData.longitudeOverride ?? null,
        altitudeOverride: nodeData.altitudeOverride ?? null,
        positionOverrideIsPrivate: nodeData.positionOverrideIsPrivate ?? false,
        hideFromMap: nodeData.hideFromMap ?? false,
        notes: nodeData.notes ?? null,
        isUnmessagable: nodeData.isUnmessagable ?? false,
        isLicensed: nodeData.isLicensed ?? false,
        // #4818 Status Message (first-seen): store the broadcast status; a blank
        // status persists as null.
        nodeStatus: nodeData.nodeStatus ? nodeData.nodeStatus : null,
        nodeStatusUpdatedAt: this.coerceBigintField(nodeData.nodeStatusUpdatedAt),
        // #5317: only ever set on INSERT, by the contact-URL import. A row that
        // was heard first and imported later is not "never heard".
        importedAt: this.coerceBigintField(nodeData.importedAt) ?? null,
        // #5390: first reception, Unix seconds. Omitted from `upsertSet`
        // below on purpose — the conflict path must never overwrite it.
        firstHeard: this.coerceBigintField(resolveFirstHeard(null, null, nodeData.lastHeard, 's')) ?? null,
        createdAt: now,
        updatedAt: now,
      } as any;

      // Only set sourceId on INSERT — once a node is associated with a source,
      // that association must not be overwritten by subsequent upserts.
      newNode.sourceId = effectiveSourceId;

      // All databases use atomic upsert to prevent race conditions where
      // concurrent getNode() calls both return null and then both try to INSERT.
      // For string identity fields a blank '' is normalized to null (matching the
      // rest of the codebase) so a blank never persists as '' on the conflict
      // DO-UPDATE; hwModel 0 (UNSET) likewise → null (#3505). This is the
      // insert/first-seen path, so there's no prior value to preserve here.
      const blankToNull = (v: any) => (v === '' || v === null || v === undefined) ? null : v;
      const upsertSet = {
        nodeId: nodeData.nodeId,
        longName: blankToNull(nodeData.longName),
        shortName: blankToNull(nodeData.shortName),
        hwModel: (nodeData.hwModel === 0 || nodeData.hwModel === null || nodeData.hwModel === undefined) ? null : nodeData.hwModel,
        role: nodeData.role ?? null,
        hopsAway: nodeData.hopsAway ?? null,
        viaMqtt: nodeData.viaMqtt ?? null,
        transportMechanism: nodeData.transportMechanism ?? null,
        // #5101 P3 EXTRA: see the matching comment on `newNode` above — this
        // is the value Drizzle applies on the ON CONFLICT DO UPDATE race path
        // (two concurrent first-seen upserts), so it needs the same fields.
        transportLastRf: this.coerceBigintField(nodeData.transportLastRf),
        transportLastMqtt: this.coerceBigintField(nodeData.transportLastMqtt),
        transportLastUdp: this.coerceBigintField(nodeData.transportLastUdp),
        mqttOkToMqtt: nodeData.mqttOkToMqtt ?? null,
        mqttOkToMqttAt: this.coerceBigintField(nodeData.mqttOkToMqttAt),
        rfDirectLastHeard: this.coerceBigintField(nodeData.rfDirectLastHeard),
        isStoreForwardServer: nodeData.isStoreForwardServer ?? null,
        // #5231: an all-zero MAC joins '' as "not reported" — firmware
        // deprecated `User.macaddr` in 2.1.x and many nodes send six zero bytes.
        macaddr: isBlankMacAddr(nodeData.macaddr) ? null : nodeData.macaddr,
        latitude: nodeData.latitude ?? null,
        longitude: nodeData.longitude ?? null,
        altitude: nodeData.altitude ?? null,
        batteryLevel: nodeData.batteryLevel ?? null,
        voltage: nodeData.voltage ?? null,
        channelUtilization: nodeData.channelUtilization ?? null,
        airUtilTx: nodeData.airUtilTx ?? null,
        uptimeSeconds: nodeData.uptimeSeconds ?? null,
        // #6950: a racing unsigned packet must not clear a signature.
        ...(nodeData.hasXeddsaSigned && { hasXeddsaSigned: true }),
        ...(nodeData.lastSignedAt != null && { lastSignedAt: this.coerceBigintField(nodeData.lastSignedAt) }),
        lastHeard: this.coerceBigintField(nodeData.lastHeard),
        snr: nodeData.snr ?? null,
        rssi: nodeData.rssi ?? null,
        firmwareVersion: nodeData.firmwareVersion ?? null,
        channel: nodeData.channel ?? null,
        isFavorite: nodeData.isFavorite ?? false,
        // Note: mobile is NOT included here - it's only set by updateNodeMobility
        // to prevent overwriting the computed mobility flag on conflict
        rebootCount: nodeData.rebootCount ?? null,
        publicKey: blankToNull(nodeData.publicKey),
        hasPKC: nodeData.hasPKC ?? null,
        lastPKIPacket: this.coerceBigintField(nodeData.lastPKIPacket),
        welcomedAt: this.coerceBigintField(nodeData.welcomedAt),
        keyIsLowEntropy: nodeData.keyIsLowEntropy ?? null,
        duplicateKeyDetected: nodeData.duplicateKeyDetected ?? null,
        keyMismatchDetected: nodeData.keyMismatchDetected ?? null,
        keySecurityIssueDetails: nodeData.keySecurityIssueDetails ?? null,
        positionChannel: nodeData.positionChannel ?? null,
        positionPrecisionBits: nodeData.positionPrecisionBits ?? null,
        positionLocationSource: nodeData.positionLocationSource ?? null,
        positionTimestamp: this.coerceBigintField(nodeData.positionTimestamp),
        positionOverrideEnabled: nodeData.positionOverrideEnabled ?? false,
        latitudeOverride: nodeData.latitudeOverride ?? null,
        longitudeOverride: nodeData.longitudeOverride ?? null,
        altitudeOverride: nodeData.altitudeOverride ?? null,
        positionOverrideIsPrivate: nodeData.positionOverrideIsPrivate ?? false,
        hideFromMap: nodeData.hideFromMap ?? false,
        // Note: notes is intentionally NOT included here (#3921) — like mobile,
        // it's a user-authored value that must never be clobbered on a
        // packet-driven upsert conflict. It is only written by setNodeNotes.
        isUnmessagable: nodeData.isUnmessagable ?? false,
        isLicensed: nodeData.isLicensed ?? false,
        // Note: nodeStatus/nodeStatusUpdatedAt are intentionally NOT included
        // here (#4818) — same reasoning as notes/mobile above. This conflict
        // path only fires in the first-seen race; leaving them out means a
        // racing non-status packet can never clobber an existing node's status
        // to null. Status packets update via the UPDATE branch above.
        updatedAt: now,
      };

      await this.upsert(nodes, newNode, [nodes.nodeNum, nodes.sourceId], upsertSet);
    }

    await this.syncCacheNode(upsertNodeNum, effectiveSourceId);
  }

  /**
   * Generic update for a node's fields
   */
  /**
   * One page of node names across every source, ordered by (sourceId, nodeNum),
   * for the node-name anti-spam re-scan (#6382). Keyset paging: pass the last
   * row of the previous page as `after`.
   */
  async listNodeNamesPage(
    after: { sourceId: string; nodeNum: number } | null,
    limit: number,
  ): Promise<Array<{ nodeNum: number; nodeId: string; sourceId: string; longName: string | null; shortName: string | null }>> {
    const { nodes } = this.tables;
    const where = after
      ? or(gt(nodes.sourceId, after.sourceId), and(eq(nodes.sourceId, after.sourceId), gt(nodes.nodeNum, after.nodeNum)))
      : undefined;
    const rows = await this.db
      .select({ nodeNum: nodes.nodeNum, nodeId: nodes.nodeId, sourceId: nodes.sourceId, longName: nodes.longName, shortName: nodes.shortName })
      .from(nodes)
      .where(where)
      .orderBy(asc(nodes.sourceId), asc(nodes.nodeNum))
      .limit(limit);
    return rows.map((r: { nodeNum: unknown; nodeId: string; sourceId: string | null; longName: string | null; shortName: string | null }) => ({
      nodeNum: Number(r.nodeNum),
      nodeId: r.nodeId,
      sourceId: r.sourceId ?? 'default',
      longName: r.longName ?? null,
      shortName: r.shortName ?? null,
    }));
  }

  /**
   * Overwrite one row's names (#6382 re-scan). Only the given fields change;
   * this is a clean-up, so it records no rename history.
   */
  async setNodeNames(
    nodeNum: number,
    sourceId: string,
    names: { longName?: string; shortName?: string },
  ): Promise<void> {
    const { nodes } = this.tables;
    const set: Record<string, unknown> = { updatedAt: this.now() };
    if (names.longName !== undefined) set.longName = names.longName;
    if (names.shortName !== undefined) set.shortName = names.shortName;
    await this.db
      .update(nodes)
      .set(set)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
    await this.syncCacheNode(nodeNum, sourceId);
  }

  async updateNode(nodeNum: number, updates: Partial<Omit<DbNode, 'nodeNum'>>): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set(updates as any)
      .where(eq(nodes.nodeNum, nodeNum));

    await this.syncCacheAcrossSources(nodeNum);
  }

  /**
   * Set `hideFromMap` on EVERY row for this nodeNum, regardless of sourceId
   * (issue #4137). The per-source setNodeHideFromMapAsync (database.ts) only
   * flips the row for one sourceId; since mergeNodesAcrossSources now ORs
   * hideFromMap across sources (hidden-anywhere -> hidden), un-hiding from a
   * unified/cross-source view has to clear every source's row, or a stale
   * `true` on another source's row keeps the node hidden forever.
   *
   * Returns the number of rows affected (cheap: driven by a row count select,
   * not a database-specific affected-rows API — those differ across
   * SQLite/PostgreSQL/MySQL drivers).
   */
  async setNodeHideFromMapAllSourcesAsync(nodeNum: number, hidden: boolean): Promise<number> {
    const { nodes } = this.tables;

    const existing = await this.db
      .select({ sourceId: nodes.sourceId })
      .from(nodes)
      .where(eq(nodes.nodeNum, nodeNum));
    const affected = existing.length;

    if (affected > 0) {
      // Reuses updateNode's cross-source update + cache sync (avoids a second
      // `.set(... as any)` site — Drizzle's update-builder typing needs the
      // cast, and updateNode already carries it).
      await this.updateNode(nodeNum, { hideFromMap: hidden, updatedAt: this.now() });
    }

    return affected;
  }

  /**
   * #5156: record the `ok_to_mqtt` bit read from an MQTT-delivered packet of
   * `nodeNum` on `sourceId`. UPDATE only: a node row this source does not hold
   * yet is left alone (its next packet records it). Skips the node cache on
   * purpose: this runs per MQTT packet, and the anonymous-viewer filter reads
   * the columns straight from the table (`getMqttConsentWithheldNodeNums`).
   */
  async recordMqttConsent(nodeNum: number, sourceId: string, okToMqtt: boolean, atSec: number): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({ mqttOkToMqtt: okToMqtt, mqttOkToMqttAt: this.coerceBigintField(atSec) })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
  }

  /**
   * #5156: node numbers on `sourceId` whose latest readable MQTT consent bit is
   * FALSE and that this source has never heard over direct RF. These are the
   * nodes the opt-in anonymous-viewer filter hides. Unknown consent (NULL)
   * never matches.
   */
  async getMqttConsentWithheldNodeNums(sourceId: string): Promise<number[]> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(and(
        eq(nodes.sourceId, sourceId),
        eq(nodes.mqttOkToMqtt, false),
        isNull(nodes.rfDirectLastHeard),
      ));
    return (rows as Array<{ nodeNum: number | bigint }>).map((r) => Number(r.nodeNum));
  }

  /**
   * Update the lastMessageHops for a node, scoped per-source.
   *
   * After migration 029 (nodeNum, sourceId) is the composite PK, so packet
   * handlers must always supply the sourceId of the manager that received
   * the packet.
   */
  async updateNodeMessageHops(nodeNum: number, hops: number, sourceId: string): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({ lastMessageHops: hops, updatedAt: now })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Mark all existing nodes as welcomed.
   * If `sourceId` is provided, only nodes belonging to that source are updated;
   * otherwise all nodes are updated (legacy behavior).
   */
  async markAllNodesAsWelcomed(sourceId?: string | null): Promise<number> {
    const now = this.now();
    const { nodes } = this.tables;

    const whereClause = sourceId
      ? and(isNull(nodes.welcomedAt), eq(nodes.sourceId, sourceId))
      : isNull(nodes.welcomedAt);

    const toUpdate = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(whereClause);

    for (const node of toUpdate) {
      await this.db
        .update(nodes)
        .set({ welcomedAt: now })
        .where(sourceId
          ? and(eq(nodes.nodeNum, node.nodeNum), eq(nodes.sourceId, sourceId))
          : eq(nodes.nodeNum, node.nodeNum));
      await this.syncCacheAcrossSources(node.nodeNum);
    }
    return toUpdate.length;
  }

  /**
   * Atomically mark a specific node as welcomed if not already welcomed,
   * scoped per-source. After migration 029 (nodeNum, sourceId) is the
   * composite PK so the auto-welcome path must always pass a real sourceId.
   */
  async markNodeAsWelcomedIfNotAlready(nodeNum: number, nodeId: string, sourceId: string): Promise<boolean> {
    const now = this.now();
    const { nodes } = this.tables;

    const toUpdate = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(
        and(
          eq(nodes.nodeNum, nodeNum),
          eq(nodes.nodeId, nodeId),
          eq(nodes.sourceId, sourceId),
          isNull(nodes.welcomedAt)
        )
      );

    if (toUpdate.length > 0) {
      await this.db
        .update(nodes)
        .set({ welcomedAt: now, updatedAt: now })
        .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
      await this.syncCacheNode(nodeNum, sourceId);
      return true;
    }
    return false;
  }

  /**
   * Delete nodes for a source whose last-known position is outside the given
   * bbox. Nodes with no recorded position (latitude/longitude null) are NOT
   * deleted — we have no evidence they're outside.
   *
   * Used by the "Prune Outside ROI" kebab action on mqtt_bridge sources to
   * clean up rows that were ingested before the current geo filter was
   * configured. New traffic is gated by MqttPacketFilter.postFilterPosition
   * at ingestion time; this method handles the legacy cleanup.
   *
   * Returns the number of node rows actually deleted.
   *
   * @param sourceId  Mandatory — never prune across sources.
   * @param bbox      Inclusive bounds; any axis may be undefined (no bound on
   *                  that side). A node is "outside" if it violates *any*
   *                  defined bound.
   */
  async pruneNodesOutsideBbox(
    sourceId: string,
    bbox: { minLat?: number; maxLat?: number; minLng?: number; maxLng?: number },
  ): Promise<number> {
    const { nodes } = this.tables;
    const outsideTerms = [];
    if (typeof bbox.minLat === 'number') outsideTerms.push(lt(nodes.latitude, bbox.minLat));
    if (typeof bbox.maxLat === 'number') outsideTerms.push(gt(nodes.latitude, bbox.maxLat));
    if (typeof bbox.minLng === 'number') outsideTerms.push(lt(nodes.longitude, bbox.minLng));
    if (typeof bbox.maxLng === 'number') outsideTerms.push(gt(nodes.longitude, bbox.maxLng));
    // No bounds → no-op. Caller should validate this earlier and return 400,
    // but be defensive here so a misconfigured row doesn't wipe the source.
    if (outsideTerms.length === 0) return 0;

    const whereClause = and(
      eq(nodes.sourceId, sourceId),
      isNotNull(nodes.latitude),
      isNotNull(nodes.longitude),
      or(...outsideTerms),
    );

    // Collect nodeNums first so we can invalidate cache entries. Drizzle's
    // `.delete().returning()` works on PG/SQLite but not MySQL, so do a
    // SELECT-then-DELETE to keep the path uniform across backends.
    const toDelete = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(whereClause);
    if (toDelete.length === 0) return 0;

    await this.db.delete(nodes).where(whereClause);

    for (const row of toDelete) {
      await this.syncCacheNode(Number(row.nodeNum), sourceId);
    }

    return toDelete.length;
  }

  /**
   * Get nodes with key security issues
   */
  async getNodesWithKeySecurityIssues(sourceId?: string): Promise<DbNode[]> {
    const { nodes } = this.tables;
    const result = await this.db
      .select()
      .from(nodes)
      .where(
        and(
          or(
            eq(nodes.keyIsLowEntropy, true),
            eq(nodes.duplicateKeyDetected, true)
          ),
          this.withSourceScope(nodes, sourceId)
        )
      )
      .orderBy(desc(nodes.lastHeard));

    return this.normalizeBigInts(result) as DbNode[];
  }

  /**
   * What the firmware upgrade-progress count needs (#6950), for every node row
   * heard since `sinceSec` (Unix seconds). One row per node per source.
   */
  async getFirmwareIdentityRows(sinceSec: number, sourceId: SourceScope): Promise<Array<{
    nodeNum: number;
    publicKey: string | null;
    firmwareVersion: string | null;
    hasXeddsaSigned: boolean | null;
  }>> {
    const { nodes } = this.tables;
    return this.db
      .select({
        nodeNum: nodes.nodeNum,
        publicKey: nodes.publicKey,
        firmwareVersion: nodes.firmwareVersion,
        hasXeddsaSigned: nodes.hasXeddsaSigned,
      })
      .from(nodes)
      .where(and(gte(nodes.lastHeard, sinceSec), this.withSourceScope(nodes, sourceId)));
  }

  /**
   * Get all nodes that have public keys
   */
  async getNodesWithPublicKeys(sourceId?: SourceScope): Promise<Array<{ nodeNum: number; publicKey: string | null }>> {
    const { nodes } = this.tables;
    const result = await this.db
      .select({ nodeNum: nodes.nodeNum, publicKey: nodes.publicKey })
      .from(nodes)
      .where(
        and(
          isNotNull(nodes.publicKey),
          ne(nodes.publicKey, ''),
          this.withSourceScope(nodes, sourceId)
        )
      );

    return result;
  }

  /**
   * The lean node projection the 2.8 identity-change detector works from
   * (issue #5032). Deliberately NOT `DbNode` — the detector only needs the
   * identity/liveness columns, and a source with thousands of rows should not
   * pay to hydrate every telemetry and position column to answer "did this
   * node change its number?".
   */
  async getIdentityRows(sourceId: string): Promise<NodeIdentityRow[]> {
    const { nodes } = this.tables;
    const result = await this.db
      .select({
        nodeNum: nodes.nodeNum,
        nodeId: nodes.nodeId,
        longName: nodes.longName,
        shortName: nodes.shortName,
        publicKey: nodes.publicKey,
        hwModel: nodes.hwModel,
        firmwareVersion: nodes.firmwareVersion,
        lastHeard: nodes.lastHeard,
        createdAt: nodes.createdAt,
      })
      .from(nodes)
      // Hard `eq`, not `withSourceScope`: this query is only ever meaningful
      // within ONE source. A node in source A must never be matched against a
      // node in source B — they are different meshes and a name collision
      // across them says nothing (CLAUDE.md multi-source rules).
      .where(eq(nodes.sourceId, sourceId));

    // nodeNum/lastHeard/createdAt come back as BIGINT on PG/MySQL.
    return this.normalizeBigInts(result) as NodeIdentityRow[];
  }

  /**
   * Update security flags for a node, scoped per-source.
   *
   * After migration 029, (nodeNum, sourceId) is the composite PK so the
   * duplicate-key scanner must always pass a real sourceId.
   */
  async updateNodeSecurityFlags(
    nodeNum: number,
    duplicateKeyDetected: boolean,
    keySecurityIssueDetails: string | undefined,
    sourceId: string
  ): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({
        duplicateKeyDetected,
        keySecurityIssueDetails: keySecurityIssueDetails ?? null,
        updatedAt: now,
      })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Update low entropy flag for a node, scoped per-source.
   *
   * After migration 029 (nodeNum, sourceId) is the composite PK so the
   * scanner must always pass a real sourceId.
   */
  async updateNodeLowEntropyFlag(
    nodeNum: number,
    keyIsLowEntropy: boolean,
    details: string | undefined,
    sourceId: string
  ): Promise<void> {
    const node = await this.getNode(nodeNum, sourceId);
    if (!node) return;

    const own = keyIsLowEntropy ? details : null;
    const combinedDetails = node.duplicateKeyDetected
      ? keepSharedKeyText(own, node.keySecurityIssueDetails)
      : own;

    const now = this.now();
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({
        keyIsLowEntropy,
        keySecurityIssueDetails: combinedDetails || null,
        updatedAt: now,
      })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Delete a node by nodeNum scoped to sourceId
   */
  async deleteNodeRecord(nodeNum: number, sourceId: string): Promise<boolean> {
    const { nodes } = this.tables;
    const existing = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    if (existing.length === 0) return false;

    await this.db
      .delete(nodes)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
    // #5862: the node's rename history on this source goes with it.
    await this.dropNameHistory(h => h.deleteForNode('meshtastic', String(nodeNum), sourceId));

    this.removeCacheNode(nodeNum, sourceId);
    return true;
  }

  /**
   * Cleanup inactive nodes
   */
  async cleanupInactiveNodes(days: number = 30): Promise<number> {
    const cutoff = this.now() - (days * 24 * 60 * 60 * 1000);
    const { nodes } = this.tables;

    const toDelete = await this.db
      .select({ nodeNum: nodes.nodeNum, sourceId: nodes.sourceId })
      .from(nodes)
      .where(
        and(
          or(
            lt(nodes.lastHeard, cutoff),
            isNull(nodes.lastHeard)
          ),
          or(
            eq(nodes.isIgnored, false),
            isNull(nodes.isIgnored)
          )
        )
      );

    for (const node of toDelete) {
      await this.db.delete(nodes).where(eq(nodes.nodeNum, node.nodeNum));
      this.removeCacheNode(node.nodeNum, node.sourceId);
    }
    return toDelete.length;
  }

  /**
   * Set node favorite status (scoped to sourceId)
   */
  async setNodeFavorite(nodeNum: number, isFavorite: boolean, sourceId: string, favoriteLocked?: boolean): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;

    const setData: Record<string, any> = { isFavorite, updatedAt: now };
    if (favoriteLocked !== undefined) {
      setData.favoriteLocked = favoriteLocked;
    }

    await this.db
      .update(nodes)
      .set(setData)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Set only the favoriteLocked flag (without changing isFavorite), scoped to sourceId
   */
  async setNodeFavoriteLocked(nodeNum: number, favoriteLocked: boolean, sourceId: string): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({ favoriteLocked, updatedAt: now })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Set or clear a node's channel by hand, and its lock (#5923), scoped to
   * sourceId. `channel: null` clears it. While `channelLocked` is true,
   * upsertNode() keeps the stored channel. Returns false when no row matched.
   */
  async setNodeChannel(nodeNum: number, sourceId: string, channel: number | null, channelLocked: boolean): Promise<boolean> {
    const existing = await this.getNode(nodeNum, sourceId);
    if (!existing) return false;
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({ channel, channelLocked, updatedAt: this.now() })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
    return true;
  }

  /**
   * Set or clear (`null`) the per-node Timezone Override (#6523), scoped to
   * sourceId. MeshMonitor-local; upsertNode() never writes the column.
   * Returns false when no row matched.
   */
  async setNodeTimezoneOverride(nodeNum: number, sourceId: string, timeZone: string | null): Promise<boolean> {
    const existing = await this.getNode(nodeNum, sourceId);
    if (!existing) return false;
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({ timezoneOverride: timeZone, updatedAt: this.now() })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
    return true;
  }

  /**
   * Set node ignored status (scoped to sourceId)
   */
  async setNodeIgnored(nodeNum: number, isIgnored: boolean, sourceId: string): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({ isIgnored, updatedAt: now })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Set the free-text per-node notes field (issue #3921), scoped to sourceId.
   * MeshMonitor-local annotation — never synced to the mesh. An empty string
   * clears the note.
   */
  async setNodeNotes(nodeNum: number, notes: string, sourceId: string): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({ notes, updatedAt: now })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Update node mobility status
   */
  async updateNodeMobility(nodeId: string, mobile: number): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({ mobile })
      .where(eq(nodes.nodeId, nodeId));

    await this.syncCacheByNodeId(nodeId);
  }

  /**
   * Update last traceroute request time
   */
  async updateLastTracerouteRequest(nodeNum: number, timestamp: number): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({ lastTracerouteRequest: timestamp, updatedAt: now })
      .where(eq(nodes.nodeNum, nodeNum));

    await this.syncCacheAcrossSources(nodeNum);
  }

  /**
   * Delete inactive nodes (not heard since cutoff timestamp)
   */
  async deleteInactiveNodes(cutoffTimestamp: number): Promise<number> {
    const { nodes } = this.tables;
    const toDelete = await this.db
      .select({ nodeNum: nodes.nodeNum, sourceId: nodes.sourceId })
      .from(nodes)
      .where(
        and(
          or(lt(nodes.lastHeard, cutoffTimestamp), isNull(nodes.lastHeard)),
          or(eq(nodes.isIgnored, false), isNull(nodes.isIgnored))
        )
      );

    for (const node of toDelete) {
      await this.db.delete(nodes).where(eq(nodes.nodeNum, node.nodeNum));
      this.removeCacheNode(node.nodeNum, node.sourceId);
    }
    return toDelete.length;
  }

  /**
   * Delete all nodes, optionally scoped to a single source.
   */
  async deleteAllNodes(sourceId?: string): Promise<number> {
    const { nodes } = this.tables;
    const baseSelect = this.db.select({ nodeNum: nodes.nodeNum }).from(nodes);
    const result = await (sourceId
      ? baseSelect.where(eq(nodes.sourceId, sourceId))
      : baseSelect);
    if (sourceId) {
      await this.db.delete(nodes).where(eq(nodes.sourceId, sourceId));
      await this.dropNameHistory(h => h.deleteForSourceProtocol(sourceId, 'meshtastic'));
    } else {
      await this.db.delete(nodes);
      await this.dropNameHistory(h => h.deleteAllForProtocol('meshtastic'));
    }
    this.clearCacheAll();
    return result.length;
  }

  /**
   * Update node's last traceroute request timestamp, scoped per-source.
   */
  async updateNodeLastTracerouteRequest(nodeNum: number, timestamp: number, sourceId: string): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({ lastTracerouteRequest: timestamp })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Nodes auto-traceroute may send to now, newest-heard first. This decides
   * WHEN the scheduler transmits, so read the whole rule before changing it.
   *
   * A candidate is a node on `sourceId`, not our own radio, heard since
   * `activeNodeCutoffSeconds`. Its wait is measured from
   * `nodes.lastTracerouteRequest`: the last time WE sent it a request, stored
   * per source in the database, so a settings save or a restart does not reset
   * it. A node we have never sent to is always eligible. Otherwise:
   *
   *  - TRACED: wait the expiry interval (`expirationMsAgo`, the
   *    `tracerouteExpirationHours` setting, default 24 h).
   *  - NOT TRACED: retry after 3 hours (`threeHoursAgoMs`).
   *
   * "Traced" is true when either of these holds:
   *
   *  A. A row is stored with our radio in `fromNodeNum` and the node in
   *     `toNodeNum`. This is the rule as it always was, kept exactly: it
   *     matches a run we sent and got an answer to, but also a request still
   *     pending or never answered, and our own outgoing reply to that node. It
   *     is not scoped to `sourceId` either. Narrowing any of that would move
   *     nodes from the expiry interval to the 3-hour retry, which SENDS MORE,
   *     and is an airtime decision nobody has taken.
   *  B. A completed run from our radio to the node, stored in reply-packet
   *     form on THIS source: `{ from: node, to: our radio }` with route data.
   *     A run asked from a phone app or a Virtual Node client, or one whose
   *     pending row had timed out when the reply came, is stored this way (see
   *     `src/utils/tracerouteOrientation.ts`; by `isStoredRequesterFirst` such
   *     a row is reply-packet form, so its requester is `toNodeNum`). Rule A
   *     alone missed these and kept the node on the 3-hour retry.
   *
   * B can only REMOVE a node from the result. It is written as one more
   * condition on the not-traced branch: a node that A does not match, but B
   * does, must also have waited out the expiry interval. Nothing else changes,
   * so every node this returns, the A-only rule returned too. When the expiry
   * interval is under 3 hours the extra condition is always true and B changes
   * nothing; that keeps B from ever shortening a wait.
   *
   * B is skipped when no `sourceId` is given: without it there is no way to
   * keep another source's rows (an MQTT feed that heard the same reply) out.
   *
   * One query for all three backends; only identifier quoting differs
   * (`col()`), and `executeQuery` unwraps each driver's result.
   */
  async getEligibleNodesForTraceroute(
    localNodeNum: number,
    activeNodeCutoffSeconds: number,
    threeHoursAgoMs: number,
    expirationMsAgo: number,
    sourceId?: string
  ): Promise<DbNode[]> {
    const nodeNum = this.col('nodeNum');
    const lastHeard = this.col('lastHeard');
    const lastRequest = this.col('lastTracerouteRequest');
    const fromNodeNum = this.col('fromNodeNum');
    const toNodeNum = this.col('toNodeNum');
    const route = this.col('route');
    const sourceIdCol = this.col('sourceId');

    const sourceFilter = sourceId ? sql` AND n.${sourceIdCol} = ${sourceId}` : sql``;

    // Rule A: any row stored { from: our radio, to: node }.
    const storedFromUs = sql`EXISTS (
      SELECT 1 FROM traceroutes t
      WHERE t.${fromNodeNum} = ${localNodeNum} AND t.${toNodeNum} = n.${nodeNum}
    )`;

    // Rule B: a completed run stored { from: node, to: our radio } on this
    // source. The route test is `hasRouteData` (tracerouteSegments.ts) in SQL.
    const answeredInReplyForm = sourceId
      ? sql`EXISTS (
          SELECT 1 FROM traceroutes t
          WHERE t.${sourceIdCol} = ${sourceId}
            AND t.${fromNodeNum} = n.${nodeNum} AND t.${toNodeNum} = ${localNodeNum}
            AND t.${route} IS NOT NULL AND t.${route} <> 'null' AND t.${route} <> ''
        )`
      : sql`1 = 0`;

    const rows = await this.executeQuery(sql`
      SELECT n.*
      FROM nodes n
      WHERE n.${nodeNum} != ${localNodeNum}
        AND n.${lastHeard} > ${activeNodeCutoffSeconds}
        ${sourceFilter}
        AND (
          (
            NOT ${storedFromUs}
            AND (n.${lastRequest} IS NULL OR n.${lastRequest} < ${threeHoursAgoMs})
            AND (
              n.${lastRequest} IS NULL OR n.${lastRequest} < ${expirationMsAgo}
              OR NOT ${answeredInReplyForm}
            )
          )
          OR
          (
            ${storedFromUs}
            AND (n.${lastRequest} IS NULL OR n.${lastRequest} < ${expirationMsAgo})
          )
        )
      ORDER BY n.${lastHeard} DESC
    `);
    return (rows as DbNode[]).map(r => this.normalizeNode(r));
  }

  /**
   * Normalize node data, converting BigInt to Number where needed
   */
  private normalizeNode(node: DbNode): DbNode {
    return {
      ...node,
      nodeNum: Number(node.nodeNum),
      lastHeard: node.lastHeard != null ? Number(node.lastHeard) : null,
      lastTracerouteRequest: node.lastTracerouteRequest != null ? Number(node.lastTracerouteRequest) : null,
      lastRemoteAdminCheck: node.lastRemoteAdminCheck != null ? Number(node.lastRemoteAdminCheck) : null,
      latitude: node.latitude != null ? Number(node.latitude) : null,
      longitude: node.longitude != null ? Number(node.longitude) : null,
      altitude: node.altitude != null ? Number(node.altitude) : null,
      snr: node.snr != null ? Number(node.snr) : null,
      hopsAway: node.hopsAway != null ? Number(node.hopsAway) : null,
      channel: node.channel != null ? Number(node.channel) : null,
      role: node.role != null ? Number(node.role) : null,
      hwModel: node.hwModel != null ? Number(node.hwModel) : null,
    };
  }

  /**
   * Get a single node that needs remote admin checking
   * Filters for:
   * - Not the local node
   * - Has a public key (required for admin)
   * - Active (lastHeard recent)
   * - Not checked recently (lastRemoteAdminCheck null or expired)
   * Prioritizes nearby nodes: orders by hopsAway ASC (NULLs last), then lastHeard DESC.
   * Without this priority, MQTT-flooded distant nodes can starve close-by admin scans.
   */
  async getNodeNeedingRemoteAdminCheckAsync(
    localNodeNum: number,
    activeNodeCutoff: number,
    expirationMsAgo: number,
    sourceId?: string
  ): Promise<DbNode | null> {
    const { nodes } = this.tables;
    const results = await this.db
      .select()
      .from(nodes)
      .where(
        and(
          ne(nodes.nodeNum, localNodeNum),
          isNotNull(nodes.publicKey),
          ne(nodes.publicKey, ''),
          gt(nodes.lastHeard, activeNodeCutoff),
          or(
            isNull(nodes.lastRemoteAdminCheck),
            lt(nodes.lastRemoteAdminCheck, expirationMsAgo)
          ),
          this.withSourceScope(nodes, sourceId)
        )
      )
      .orderBy(sql`${nodes.hopsAway} IS NULL`, asc(nodes.hopsAway), desc(nodes.lastHeard))
      .limit(1);

    if (results.length === 0) return null;
    return this.normalizeNode(results[0] as DbNode);
  }

  /**
   * Update a node's remote admin status
   * @param nodeNum The node number to update
   * @param hasRemoteAdmin Whether the node has remote admin access
   * @param metadata Optional metadata to save (if null, existing metadata is preserved)
   */
  async updateNodeRemoteAdminStatusAsync(
    nodeNum: number,
    hasRemoteAdmin: boolean,
    metadata: string | null,
    sourceId: string
  ): Promise<void> {
    const now = Date.now();
    const { nodes } = this.tables;

    // Build update object - only include metadata if provided (not null)
    const baseUpdate = {
      hasRemoteAdmin: hasRemoteAdmin,
      lastRemoteAdminCheck: now,
      updatedAt: now,
    };

    const updateData = metadata !== null
      ? { ...baseUpdate, remoteAdminMetadata: metadata }
      : baseUpdate;

    await this.db
      .update(nodes)
      .set(updateData as any)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Get a node that needs time sync
   * @param activeNodeCutoff Only consider nodes heard after this timestamp (in seconds, since lastHeard is in seconds)
   * @param expirationMsAgo Only consider nodes with lastTimeSync before this timestamp (in ms, since lastTimeSync is in ms)
   * @param filterNodeNums Optional list of node numbers to filter to (if empty, all nodes with remote admin)
   * @returns A node needing time sync, or null if none found
   */
  async getNodeNeedingTimeSyncAsync(
    activeNodeCutoff: number,
    expirationMsAgo: number,
    filterNodeNums?: number[],
    sourceId?: string
  ): Promise<DbNode | null> {
    const { nodes } = this.tables;
    const baseConditions = [
      eq(nodes.hasRemoteAdmin, true),
      gt(nodes.lastHeard, activeNodeCutoff),
      or(
        isNull(nodes.lastTimeSync),
        lt(nodes.lastTimeSync, expirationMsAgo)
      )
    ];

    // Add filter condition if specific nodes are provided
    if (filterNodeNums && filterNodeNums.length > 0) {
      baseConditions.push(inArray(nodes.nodeNum, filterNodeNums));
    }

    const sourceScope = this.withSourceScope(nodes, sourceId);
    if (sourceScope) baseConditions.push(sourceScope);

    const results = await this.db
      .select()
      .from(nodes)
      .where(and(...baseConditions))
      .orderBy(asc(nodes.lastTimeSync))
      .limit(1);

    if (results.length === 0) return null;
    return this.normalizeNode(results[0] as DbNode);
  }

  /**
   * Update a node's lastTimeSync timestamp
   * @param nodeNum The node number to update
   * @param timestamp The timestamp to set
   */
  async updateNodeTimeSyncAsync(nodeNum: number, timestamp: number, sourceId: string): Promise<void> {
    const now = this.now();
    const { nodes } = this.tables;

    await this.db
      .update(nodes)
      .set({ lastTimeSync: timestamp, updatedAt: now })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Update spam detection flags for a node, scoped per-source (Drizzle, all backends).
   * Used by DatabaseService.updateNodeSpamFlagsAsync for PG/MySQL paths.
   */
  async updateNodeExcessivePacketsAsync(
    nodeNum: number,
    isExcessivePackets: boolean,
    packetRatePerHour: number,
    lastChecked: number,
    sourceId: string
  ): Promise<void> {
    const now = Date.now();
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({
        isExcessivePackets,
        packetRatePerHour,
        packetRateLastChecked: lastChecked,
        updatedAt: now,
      } as any)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Update time offset detection flags for a node, scoped per-source (Drizzle, all backends).
   * Used by DatabaseService.updateNodeTimeOffsetFlagsAsync for PG/MySQL paths.
   */
  async updateNodeTimeOffsetAsync(
    nodeNum: number,
    isTimeOffsetIssue: boolean,
    timeOffsetSeconds: number | null,
    sourceId: string
  ): Promise<void> {
    const now = Date.now();
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({
        isTimeOffsetIssue,
        timeOffsetSeconds,
        updatedAt: now,
      } as any)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Node numbers on `sourceId` whose row was last updated before `cutoffMs`
   * (ms since epoch), oldest first, at most `limit`. Feeds the lookup-only
   * retention sweep (#6800), which deletes each through the cascading
   * `DatabaseService.deleteNodeAsync`.
   */
  async getNodeNumsUpdatedBefore(sourceId: string, cutoffMs: number, limit: number): Promise<number[]> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(and(eq(nodes.sourceId, sourceId), lt(nodes.updatedAt, cutoffMs)))
      .orderBy(asc(nodes.updatedAt))
      .limit(limit);
    return rows.map((r: { nodeNum: unknown }) => Number(r.nodeNum));
  }

  /**
   * Delete inactive nodes for a specific source (Drizzle, all backends).
   * Returns the count of rows deleted. Mirrors deleteInactiveNodesForSourceSqlite,
   * but works on Postgres/MySQL via Drizzle's async delete builder.
   */
  async cleanupInactiveNodesForSourceAsync(days: number, sourceId: string): Promise<number> {
    const cutoff = this.now() - (days * 24 * 60 * 60 * 1000);
    const { nodes } = this.tables;

    // Pre-count rows that will match so we can return an accurate affected count
    // across all backends (the per-driver result shape varies for delete()).
    const matching = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(and(lt(nodes.lastHeard, cutoff), eq(nodes.sourceId, sourceId)));

    if (matching.length === 0) return 0;

    await this.db
      .delete(nodes)
      .where(and(lt(nodes.lastHeard, cutoff), eq(nodes.sourceId, sourceId)));

    for (const row of matching) {
      this.removeCacheNode(row.nodeNum, sourceId);
    }

    return matching.length;
  }

  // ===========================================================================
  // SQLite-only synchronous variants (for legacy sync facade delegations)
  // These mirror the async versions above but run on better-sqlite3 synchronously
  // so callers on DatabaseService can keep non-async signatures.
  // ===========================================================================

  /**
   * SQLite-only synchronous getNode (legacy sync facade).
   */
  getNodeSqlite(nodeNum: number, sourceId?: string): DbNode | null {
    if (!this.sqliteDb) throw new Error('getNodeSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const where = sourceId
      ? and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId))
      : eq(nodes.nodeNum, nodeNum);
    const rows = db.select().from(nodes).where(where).limit(1).all();
    if (rows.length === 0) return null;
    return this.normalizeBigInts(rows[0]) as DbNode;
  }







  /**
   * SQLite-only sync getNodesWithKeySecurityIssues.
   */
  getNodesWithKeySecurityIssuesSqlite(sourceId?: string): DbNode[] {
    if (!this.sqliteDb) throw new Error('getNodesWithKeySecurityIssuesSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const keyFilter = or(eq(nodes.keyIsLowEntropy, true), eq(nodes.duplicateKeyDetected, true));
    const where = sourceId ? and(keyFilter, eq(nodes.sourceId, sourceId)) : keyFilter;
    const rows = db.select().from(nodes).where(where).orderBy(desc(nodes.lastHeard)).all();
    return rows.map((r: any) => this.normalizeBigInts(r)) as DbNode[];
  }




  /**
   * SQLite-only sync updateNodeSpamFlags.
   */
  updateNodeSpamFlagsSqlite(nodeNum: number, isExcessivePackets: boolean, packetRatePerHour: number, lastChecked: number, sourceId: string): void {
    if (!this.sqliteDb) throw new Error('updateNodeSpamFlagsSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const now = Date.now();
    db.update(nodes)
      .set({
        isExcessivePackets,
        packetRatePerHour,
        packetRateLastChecked: lastChecked,
        updatedAt: now,
      } as any)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)))
      .run();
  }

  /**
   * SQLite-only sync getNodesWithExcessivePackets.
   */
  getNodesWithExcessivePacketsSqlite(sourceId?: string): DbNode[] {
    if (!this.sqliteDb) throw new Error('getNodesWithExcessivePacketsSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const where = sourceId
      ? and(eq((nodes as any).isExcessivePackets, true), eq(nodes.sourceId, sourceId))
      : eq((nodes as any).isExcessivePackets, true);
    const rows = db.select().from(nodes).where(where).all();
    return rows.map((r: any) => this.normalizeBigInts(r)) as DbNode[];
  }

  /**
   * SQLite-only sync updateNodeTimeOffsetFlags.
   */
  updateNodeTimeOffsetFlagsSqlite(nodeNum: number, isTimeOffsetIssue: boolean, timeOffsetSeconds: number | null, sourceId: string): void {
    if (!this.sqliteDb) throw new Error('updateNodeTimeOffsetFlagsSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const now = Date.now();
    db.update(nodes)
      .set({ isTimeOffsetIssue, timeOffsetSeconds, updatedAt: now } as any)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)))
      .run();
  }

  /**
   * SQLite-only sync getNodesWithTimeOffsetIssues.
   */
  getNodesWithTimeOffsetIssuesSqlite(sourceId?: string): DbNode[] {
    if (!this.sqliteDb) throw new Error('getNodesWithTimeOffsetIssuesSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const where = sourceId
      ? and(eq((nodes as any).isTimeOffsetIssue, true), eq(nodes.sourceId, sourceId))
      : eq((nodes as any).isTimeOffsetIssue, true);
    const rows = db.select().from(nodes).where(where).all();
    return rows.map((r: any) => this.normalizeBigInts(r)) as DbNode[];
  }



  /**
   * SQLite-only sync update of lastTracerouteRequest column on nodes.
   * Scoped per-source when sourceId is provided.
   */
  updateNodeLastTracerouteRequestSqlite(nodeNum: number, timestamp: number, sourceId?: string): void {
    if (!this.sqliteDb) throw new Error('updateNodeLastTracerouteRequestSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const whereExpr = sourceId
      ? and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId))
      : eq(nodes.nodeNum, nodeNum);
    db.update(nodes)
      .set({ lastTracerouteRequest: timestamp })
      .where(whereExpr)
      .run();
  }

  /**
   * SQLite-only sync delete inactive nodes scoped per-source (no isIgnored filter —
   * this is the per-source cleanup path used by cleanupInactiveNodesAsync).
   */
  deleteInactiveNodesForSourceSqlite(cutoffMs: number, sourceId: string): number {
    if (!this.sqliteDb) throw new Error('deleteInactiveNodesForSourceSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const result: any = db.delete(nodes)
      .where(and(lt(nodes.lastHeard, cutoffMs), eq(nodes.sourceId, sourceId)))
      .run();
    return Number(result?.changes ?? 0);
  }






  /**
   * SQLite-only sync delete all nodes (used by importData / purgeAllNodes),
   * optionally scoped to a single source.
   */
  truncateNodesSqlite(sourceId?: string): void {
    if (!this.sqliteDb) throw new Error('truncateNodesSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    if (sourceId) {
      db.delete(nodes).where(eq(nodes.sourceId, sourceId)).run();
    } else {
      db.delete(nodes).run();
    }
  }

  /**
   * SQLite-only sync bulk insert for importData.
   */
  importNodeSqlite(node: DbNode): void {
    if (!this.sqliteDb) throw new Error('importNodeSqlite is SQLite-only');
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    db.insert(nodes).values({
      nodeNum: node.nodeNum,
      nodeId: node.nodeId,
      longName: node.longName ?? null,
      shortName: node.shortName ?? null,
      hwModel: node.hwModel ?? null,
      macaddr: node.macaddr ?? null,
      latitude: node.latitude ?? null,
      longitude: node.longitude ?? null,
      altitude: node.altitude ?? null,
      batteryLevel: node.batteryLevel ?? null,
      voltage: node.voltage ?? null,
      channelUtilization: node.channelUtilization ?? null,
      airUtilTx: node.airUtilTx ?? null,
      uptimeSeconds: node.uptimeSeconds ?? null,
      hasXeddsaSigned: node.hasXeddsaSigned ?? null,
      lastSignedAt: node.lastSignedAt ?? null,
      lastHeard: node.lastHeard ?? null,
      firstHeard: node.firstHeard ?? null,
      snr: node.snr ?? null,
      rssi: node.rssi ?? null,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    } as any).run();
  }

  /**
   * SQLite-only sync upsertNode mirroring the legacy raw-SQL facade path.
   * When a row already exists, fields are merged with COALESCE-style semantics
   * (undefined / null = keep existing). On insert the row is persisted with
   * the supplied source scope (defaults to 'default').
   */
  upsertNodeSqlite(nodeData: Partial<DbNode>, wasIgnored: boolean = false): void {
    if (!this.sqliteDb) throw new Error('upsertNodeSqlite is SQLite-only');
    if (nodeData.nodeNum === undefined || nodeData.nodeNum === null || !nodeData.nodeId) {
      logger.error('Cannot upsert node: missing nodeNum or nodeId');
      return;
    }
    const db = this.sqliteDb;
    const { nodes } = this.tables;
    const now = Date.now();
    const upsertSourceId = (nodeData as any).sourceId as string | undefined;
    const existing = this.getNodeSqlite(nodeData.nodeNum, upsertSourceId);

    if (existing) {
      // Build COALESCE-style update: pass null to keep existing, value to override
      const updateSet: Record<string, any> = { updatedAt: now };
      const setIfProvided = (key: keyof DbNode, value: any) => {
        if (value !== null && value !== undefined) {
          updateSet[key as string] = value;
        }
      };
      // For string identity fields an empty string means "blank / not reported",
      // not "clear the value" — preserve a previously-learned name/macaddr rather
      // than clobber it (the durable form of the #3456 fix; see #3505). Genuine
      // numerics below still write 0 via setIfProvided (0 snr/battery/lat-lon are
      // legitimate).
      const setIfNonBlank = (key: keyof DbNode, value: any) => {
        if (value !== null && value !== undefined && value !== '') {
          updateSet[key as string] = value;
        }
      };
      setIfProvided('nodeId', nodeData.nodeId);
      setIfNonBlank('longName', nodeData.longName);
      setIfNonBlank('shortName', nodeData.shortName);
      // hwModel 0 = HardwareModel.UNSET (unknown) — keep a known model.
      if (nodeData.hwModel !== null && nodeData.hwModel !== undefined && nodeData.hwModel !== 0) {
        updateSet.hwModel = nodeData.hwModel;
      }
      setIfProvided('role', nodeData.role);
      setIfProvided('hopsAway', nodeData.hopsAway);
      if (nodeData.viaMqtt !== undefined) updateSet.viaMqtt = nodeData.viaMqtt;
      if (nodeData.transportMechanism !== undefined) updateSet.transportMechanism = nodeData.transportMechanism;
      // #5231: zero-filled MACs are as blank as '' — see isBlankMacAddr.
      if (!isBlankMacAddr(nodeData.macaddr)) updateSet.macaddr = nodeData.macaddr;
      setIfProvided('latitude', nodeData.latitude);
      setIfProvided('longitude', nodeData.longitude);
      setIfProvided('altitude', nodeData.altitude);
      setIfProvided('batteryLevel', nodeData.batteryLevel);
      setIfProvided('voltage', nodeData.voltage);
      setIfProvided('channelUtilization', nodeData.channelUtilization);
      setIfProvided('airUtilTx', nodeData.airUtilTx);
      setIfProvided('uptimeSeconds', nodeData.uptimeSeconds);
      setIfProvided('hasXeddsaSigned', nodeData.hasXeddsaSigned);
      setIfProvided('lastSignedAt', nodeData.lastSignedAt);
      setIfProvided('lastHeard', nodeData.lastHeard);
      // #5390: stamp once, never overwrite (Unix seconds).
      const syncFirstHeard = resolveFirstHeard(existing.firstHeard, existing.lastHeard, nodeData.lastHeard, 's');
      if (syncFirstHeard !== undefined) updateSet.firstHeard = syncFirstHeard;
      setIfProvided('snr', nodeData.snr);
      setIfProvided('rssi', nodeData.rssi);
      if (nodeData.firmwareVersion) updateSet.firmwareVersion = nodeData.firmwareVersion;
      if (nodeData.channel !== undefined) updateSet.channel = nodeData.channel;
      if (nodeData.isFavorite !== undefined) updateSet.isFavorite = !!nodeData.isFavorite;
      if (nodeData.rebootCount !== undefined) updateSet.rebootCount = nodeData.rebootCount;
      if (nodeData.publicKey) updateSet.publicKey = nodeData.publicKey;
      if (nodeData.hasPKC !== undefined) updateSet.hasPKC = !!nodeData.hasPKC;
      if (nodeData.lastPKIPacket !== undefined) updateSet.lastPKIPacket = nodeData.lastPKIPacket;
      if (nodeData.welcomedAt !== undefined) updateSet.welcomedAt = nodeData.welcomedAt;
      if (nodeData.keyIsLowEntropy !== undefined) updateSet.keyIsLowEntropy = !!nodeData.keyIsLowEntropy;
      if (nodeData.duplicateKeyDetected !== undefined) updateSet.duplicateKeyDetected = !!nodeData.duplicateKeyDetected;
      if (nodeData.keyMismatchDetected !== undefined) updateSet.keyMismatchDetected = !!nodeData.keyMismatchDetected;
      // Special: explicit empty-string clears, not-in-object keeps existing
      if ('keySecurityIssueDetails' in nodeData) {
        const details = (nodeData.keySecurityIssueDetails as string) || '';
        updateSet.keySecurityIssueDetails = (nodeData.duplicateKeyDetected ?? existing.duplicateKeyDetected)
          ? keepSharedKeyText(details, existing.keySecurityIssueDetails) ?? ''
          : details;
      }
      if (nodeData.positionChannel !== undefined) updateSet.positionChannel = nodeData.positionChannel;
      if (nodeData.positionPrecisionBits !== undefined) updateSet.positionPrecisionBits = nodeData.positionPrecisionBits;
      if (nodeData.positionLocationSource !== undefined) updateSet.positionLocationSource = nodeData.positionLocationSource;
      if (nodeData.positionTimestamp !== undefined) updateSet.positionTimestamp = nodeData.positionTimestamp;
      // #4818 Status Message: explicit key present clears on '' (null), matching
      // the async upsertNode path and the official clients; absent key keeps
      // the existing value.
      if ('nodeStatus' in nodeData) {
        updateSet.nodeStatus = nodeData.nodeStatus ? nodeData.nodeStatus : null;
      }
      if (nodeData.nodeStatusUpdatedAt !== undefined) updateSet.nodeStatusUpdatedAt = nodeData.nodeStatusUpdatedAt;
      // Per-source blocklist is authoritative (issue #2601): re-apply the ignore
      // flag on update when the caller signals the node is still blocklisted,
      // overriding any un-ignored status the device just reported. Note the
      // update path otherwise never touches isIgnored, so we only ever force it
      // on here — clearing is handled explicitly via setNodeIgnored.
      if (wasIgnored) updateSet.isIgnored = true;

      const where = upsertSourceId
        ? and(eq(nodes.nodeNum, nodeData.nodeNum), eq(nodes.sourceId, upsertSourceId))
        : eq(nodes.nodeNum, nodeData.nodeNum);
      db.update(nodes).set(updateSet).where(where).run();
    } else {
      const insertSourceId = upsertSourceId ?? 'default';
      db.insert(nodes).values({
        nodeNum: nodeData.nodeNum,
        nodeId: nodeData.nodeId,
        longName: nodeData.longName || null,
        shortName: nodeData.shortName || null,
        hwModel: nodeData.hwModel || null,
        role: nodeData.role || null,
        hopsAway: nodeData.hopsAway !== undefined ? nodeData.hopsAway : null,
        viaMqtt: nodeData.viaMqtt !== undefined ? !!nodeData.viaMqtt : null,
        transportMechanism: nodeData.transportMechanism !== undefined ? nodeData.transportMechanism : null,
        macaddr: isBlankMacAddr(nodeData.macaddr) ? null : nodeData.macaddr,
        latitude: nodeData.latitude || null,
        longitude: nodeData.longitude || null,
        altitude: nodeData.altitude || null,
        batteryLevel: nodeData.batteryLevel || null,
        voltage: nodeData.voltage || null,
        channelUtilization: nodeData.channelUtilization || null,
        airUtilTx: nodeData.airUtilTx || null,
        uptimeSeconds: nodeData.uptimeSeconds ?? null,
        hasXeddsaSigned: nodeData.hasXeddsaSigned ?? null,
        lastSignedAt: nodeData.lastSignedAt ?? null,
        lastHeard: nodeData.lastHeard || null,
        snr: nodeData.snr || null,
        rssi: nodeData.rssi || null,
        firmwareVersion: nodeData.firmwareVersion || null,
        channel: nodeData.channel !== undefined ? nodeData.channel : null,
        isFavorite: !!nodeData.isFavorite,
        rebootCount: nodeData.rebootCount || null,
        publicKey: nodeData.publicKey || null,
        hasPKC: !!nodeData.hasPKC,
        lastPKIPacket: nodeData.lastPKIPacket || null,
        welcomedAt: nodeData.welcomedAt || null,
        keyIsLowEntropy: !!nodeData.keyIsLowEntropy,
        duplicateKeyDetected: !!nodeData.duplicateKeyDetected,
        keyMismatchDetected: !!nodeData.keyMismatchDetected,
        keySecurityIssueDetails: nodeData.keySecurityIssueDetails || null,
        nodeStatus: nodeData.nodeStatus || null,
        nodeStatusUpdatedAt: nodeData.nodeStatusUpdatedAt || null,
        positionChannel: nodeData.positionChannel !== undefined ? nodeData.positionChannel : null,
        positionPrecisionBits: nodeData.positionPrecisionBits !== undefined ? nodeData.positionPrecisionBits : null,
        positionLocationSource: nodeData.positionLocationSource !== undefined ? nodeData.positionLocationSource : null,
        positionTimestamp: nodeData.positionTimestamp !== undefined ? nodeData.positionTimestamp : null,
        isIgnored: wasIgnored,
        importedAt: nodeData.importedAt || null,
        firstHeard: resolveFirstHeard(null, null, nodeData.lastHeard, 's') ?? null,
        createdAt: now,
        updatedAt: now,
        sourceId: insertSourceId,
      } as any).run();
    }
  }

  /**
   * Get inactive monitored nodes — nodes in the given nodeId list whose lastHeard is before the cutoff
   */
  /**
   * Was node `nodeNum` heard at or after `sinceSeconds` on ANY of `sourceIds`?
   * The inactive-node alert asks this across the sources a user can read
   * before it calls a node inactive (#5729): a node one source stopped
   * hearing is not inactive while another source still hears it.
   */
  async heardOnAnySource(nodeNum: number, sourceIds: string[], sinceSeconds: number): Promise<boolean> {
    if (sourceIds.length === 0) return false;
    try {
      const { nodes } = this.tables;
      const rows = await this.db
        .select({ nodeNum: nodes.nodeNum })
        .from(nodes)
        .where(and(
          eq(nodes.nodeNum, nodeNum),
          inArray(nodes.sourceId, sourceIds),
          isNotNull(nodes.lastHeard),
          gte(nodes.lastHeard, sinceSeconds),
        ))
        .limit(1);
      return rows.length > 0;
    } catch (error) {
      // Fail toward "heard": a failed read must not raise a false alert.
      logger.error('Failed to query node last-heard across sources:', error);
      return true;
    }
  }

  async getInactiveMonitoredNodes(
    nodeIds: string[],
    cutoffSeconds: number,
    sourceId?: string
  ): Promise<Array<{ nodeNum: number; nodeId: string; longName: string | null; shortName: string | null; lastHeard: number | null }>> {
    if (nodeIds.length === 0) return [];

    try {
      const { nodes } = this.tables;
      const conditions = [
        inArray(nodes.nodeId, nodeIds),
        isNotNull(nodes.lastHeard),
        lt(nodes.lastHeard, cutoffSeconds),
      ];
      // Phase C: scope to a specific source so per-source inactive checks don't bleed across sources
      if (sourceId) {
        conditions.push(eq(nodes.sourceId, sourceId));
      }
      const rows = await this.db
        .select({ nodeNum: nodes.nodeNum, nodeId: nodes.nodeId, longName: nodes.longName, shortName: nodes.shortName, lastHeard: nodes.lastHeard })
        .from(nodes)
        .where(and(...conditions))
        .orderBy(asc(nodes.lastHeard));
      return rows.map((r: any) => ({ ...r, nodeNum: Number(r.nodeNum) }));
    } catch (error) {
      logger.error('Failed to query inactive monitored nodes:', error);
      return [];
    }
  }

  /**
   * Returns monitored nodes whose battery has dropped below the given threshold (percent).
   * Used by the low-battery notification service. Only Meshtastic nodes report batteryLevel
   * as a 0-100 percentage; a value of 101 means the node is externally powered / has no
   * battery, so it is excluded (lt 101). Source-scoped so checks don't bleed across sources.
   */
  async getLowBatteryMonitoredNodes(
    nodeIds: string[],
    thresholdPercent: number,
    sourceId?: string
  ): Promise<Array<{ nodeNum: number; nodeId: string; longName: string | null; shortName: string | null; batteryLevel: number | null }>> {
    if (nodeIds.length === 0) return [];

    try {
      const { nodes } = this.tables;
      const conditions = [
        inArray(nodes.nodeId, nodeIds),
        isNotNull(nodes.batteryLevel),
        lt(nodes.batteryLevel, thresholdPercent),
        lt(nodes.batteryLevel, 101), // exclude 101 = externally powered / no battery
      ];
      if (sourceId) {
        conditions.push(eq(nodes.sourceId, sourceId));
      }
      const rows = await this.db
        .select({ nodeNum: nodes.nodeNum, nodeId: nodes.nodeId, longName: nodes.longName, shortName: nodes.shortName, batteryLevel: nodes.batteryLevel })
        .from(nodes)
        .where(and(...conditions))
        .orderBy(asc(nodes.batteryLevel));
      return rows.map((r: any) => ({ ...r, nodeNum: Number(r.nodeNum) }));
    } catch (error) {
      logger.error('Failed to query low battery monitored nodes:', error);
      return [];
    }
  }

  // ============ Likely-aircraft classification (#5364/#5365 Phase 1 WP1) ============

  /**
   * Persist a classification result for one (nodeNum, sourceId) row. Does
   * **not** bump `updatedAt` — that column is the merge tie-breaker and the
   * list sort order, and a classifier write is not node activity.
   */
  async setAircraftClassification(
    nodeNum: number,
    sourceId: string,
    c: AircraftClassificationWrite,
  ): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({
        likelyAircraft: c.likelyAircraft,
        aircraftBasis: c.aircraftBasis,
        groundElevation: c.groundElevation,
        heightAboveGround: c.heightAboveGround,
        aircraftClassifiedAt: this.coerceBigintField(c.aircraftClassifiedAt),
      })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));

    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Rows worth a silent settings-change recompute (D6): anything with an
   * altitude to (re)classify, or an existing classification that a lowered
   * threshold might need to clear. Carries the effective-position override
   * fields (D17) so the caller can recompute without re-deriving them.
   */
  async getAircraftReclassifyRows(sourceId: string): Promise<AircraftReclassifyRow[]> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({
        nodeNum: nodes.nodeNum,
        altitude: nodes.altitude,
        groundElevation: nodes.groundElevation,
        likelyAircraft: nodes.likelyAircraft,
        aircraftBasis: nodes.aircraftBasis,
        heightAboveGround: nodes.heightAboveGround,
        positionOverrideEnabled: nodes.positionOverrideEnabled,
        latitudeOverride: nodes.latitudeOverride,
        longitudeOverride: nodes.longitudeOverride,
        altitudeOverride: nodes.altitudeOverride,
        latitude: nodes.latitude,
        longitude: nodes.longitude,
        aircraftFixedLatitude: nodes.aircraftFixedLatitude,
        aircraftFixedLongitude: nodes.aircraftFixedLongitude,
        aircraftManualMark: nodes.aircraftManualMark,
      })
      .from(nodes)
      .where(and(
        eq(nodes.sourceId, sourceId),
        or(isNotNull(nodes.altitude), isNotNull(nodes.likelyAircraft), isNotNull(nodes.aircraftManualMark)),
      ));

    return rows.map((r: typeof rows[number]) => ({ ...r, nodeNum: Number(r.nodeNum) }));
  }

  /**
   * Node numbers with an altitude but never classified — the D11 startup
   * backfill's work list.
   */
  async getUnclassifiedNodeNumsWithAltitude(sourceId: string): Promise<number[]> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(and(
        eq(nodes.sourceId, sourceId),
        isNotNull(nodes.altitude),
        isNull(nodes.aircraftClassifiedAt),
      ));
    return (rows as Array<{ nodeNum: number }>).map((r) => Number(r.nodeNum));
  }

  /**
   * Clear the classification for every row in a source (D7: detection turned
   * off for this source). `groundElevation` is kept — cheap DEM data, not a
   * user-facing flag, so re-enabling detection later doesn't need a re-fetch
   * for nodes that haven't moved. `aircraftClassifiedAt` IS cleared, so the
   * startup backfill picks these rows up again if a later re-enable's
   * recompute doesn't finish. Returns the number of rows actually changed
   * and syncs the PG/MySQL node cache for each.
   */
  async clearAircraftClassification(sourceId: string): Promise<number> {
    const { nodes } = this.tables;
    const classified = and(
      eq(nodes.sourceId, sourceId),
      or(
        isNotNull(nodes.likelyAircraft),
        isNotNull(nodes.aircraftBasis),
        isNotNull(nodes.heightAboveGround),
        isNotNull(nodes.aircraftClassifiedAt),
        // Phase 2: disabling detection also drops the "confirmed fixed" mark.
        // Aged-out ignores (`aircraftAgedOutAt`) are deliberately kept.
        isNotNull(nodes.aircraftFixedAt),
        // #5715: so does a manual mark — it overrides a classifier that is off.
        isNotNull(nodes.aircraftManualMark),
      ),
    );
    // Node numbers are needed only for the cache sync below; the UPDATE uses
    // the same predicate rather than a (possibly huge) `IN (...)` list.
    const toClear = await this.db
      .select({ nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(classified);

    if (toClear.length === 0) return 0;

    const nodeNums = (toClear as Array<{ nodeNum: number }>).map((r) => r.nodeNum);
    await this.db
      .update(nodes)
      .set({
        likelyAircraft: null,
        aircraftBasis: null,
        heightAboveGround: null,
        aircraftClassifiedAt: null,
        aircraftFixedAt: null,
        aircraftFixedLatitude: null,
        aircraftFixedLongitude: null,
        aircraftManualMark: null,
        aircraftManualMarkAt: null,
        aircraftManualMarkBy: null,
      })
      .where(classified);

    for (const nodeNum of nodeNums) {
      await this.syncCacheNode(Number(nodeNum), sourceId);
    }

    return nodeNums.length;
  }

  // ============ Aircraft age-out + fixed mark (#5364/#5365 Phase 2) ============

  /**
   * Record that the age-out sweep ignored this node: sets `isIgnored` and
   * `aircraftAgedOutAt`. The matching `ignored_nodes` row is written
   * separately by `IgnoredNodesRepository.addAircraftIgnoreAsync`. Does not
   * bump `updatedAt` (not node activity).
   */
  async markAircraftAgedOut(nodeNum: number, sourceId: string, atMs: number): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({ isIgnored: true, aircraftAgedOutAt: this.coerceBigintField(atMs) })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
    await this.syncCacheNode(nodeNum, sourceId);
  }

  /** Undo {@link markAircraftAgedOut}: `isIgnored = false`, `aircraftAgedOutAt = null`. */
  async clearAircraftAgedOut(nodeNum: number, sourceId: string): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({ isIgnored: false, aircraftAgedOutAt: null })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Null only `aircraftAgedOutAt` (leaves `isIgnored` to the caller). Used by
   * the manual un-ignore path so a hand-lifted aircraft stops reading as
   * "aged out".
   */
  async clearAircraftAgedOutMark(nodeNum: number, sourceId: string): Promise<void> {
    const { nodes } = this.tables;
    await this.db
      .update(nodes)
      .set({ aircraftAgedOutAt: null })
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId), isNotNull(nodes.aircraftAgedOutAt)));
    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Set (or, with `null`, clear) the "confirmed fixed" mark (D4). Setting it
   * also clears `likelyAircraft`, since the fixed rule says the node is not an
   * aircraft. Clearing it leaves `likelyAircraft` alone for the classifier.
   *
   * #5715: a 'not_aircraft' manual mark lives on this anchor, so clearing the
   * anchor (the classifier's >1 km release) clears that mark too. Setting an
   * automatic anchor never touches a manual mark; callers set manual anchors
   * through {@link setAircraftManualMark}.
   */
  async setAircraftFixed(
    nodeNum: number,
    sourceId: string,
    fixed: { atMs: number; lat: number; lon: number } | null,
  ): Promise<void> {
    const { nodes } = this.tables;
    const set = fixed
      ? {
          aircraftFixedAt: this.coerceBigintField(fixed.atMs),
          aircraftFixedLatitude: fixed.lat,
          aircraftFixedLongitude: fixed.lon,
          likelyAircraft: false,
        }
      : { aircraftFixedAt: null, aircraftFixedLatitude: null, aircraftFixedLongitude: null };
    await this.db
      .update(nodes)
      .set(set)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
    if (!fixed) {
      await this.db
        .update(nodes)
        .set({ aircraftManualMark: null, aircraftManualMarkAt: null, aircraftManualMarkBy: null })
        .where(and(
          eq(nodes.nodeNum, nodeNum),
          eq(nodes.sourceId, sourceId),
          eq(nodes.aircraftManualMark, 'not_aircraft'),
        ));
    }
    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Set or clear a person's aircraft mark (#5715) in one write.
   *
   *  - 'not_aircraft': anchors the fixed mark at the given position and clears
   *    `likelyAircraft`, exactly like the sweep's fixed rule, but tagged as
   *    manual. Released, like any anchor, by a move of more than 1 km.
   *  - 'aircraft': sets `likelyAircraft` and drops any fixed anchor, since the
   *    two disagree. Holds until cleared.
   *  - null: drops the manual mark AND any fixed anchor (manual or automatic),
   *    leaving `likelyAircraft` for the classifier to recompute.
   *
   * Does not bump `updatedAt` (not node activity).
   */
  async setAircraftManualMark(
    nodeNum: number,
    sourceId: string,
    mark: AircraftManualMarkWrite | null,
  ): Promise<void> {
    const { nodes } = this.tables;
    let set: Record<string, unknown>;
    if (mark === null) {
      set = {
        aircraftManualMark: null,
        aircraftManualMarkAt: null,
        aircraftManualMarkBy: null,
        aircraftFixedAt: null,
        aircraftFixedLatitude: null,
        aircraftFixedLongitude: null,
      };
    } else if (mark.mode === 'not_aircraft') {
      set = {
        aircraftManualMark: 'not_aircraft',
        aircraftManualMarkAt: this.coerceBigintField(mark.atMs),
        aircraftManualMarkBy: mark.byUserId,
        aircraftFixedAt: this.coerceBigintField(mark.atMs),
        aircraftFixedLatitude: mark.lat,
        aircraftFixedLongitude: mark.lon,
        likelyAircraft: false,
      };
    } else {
      set = {
        aircraftManualMark: 'aircraft',
        aircraftManualMarkAt: this.coerceBigintField(mark.atMs),
        aircraftManualMarkBy: mark.byUserId,
        aircraftFixedAt: null,
        aircraftFixedLatitude: null,
        aircraftFixedLongitude: null,
        likelyAircraft: true,
      };
    }
    await this.db
      .update(nodes)
      .set(set)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)));
    await this.syncCacheNode(nodeNum, sourceId);
  }

  /**
   * Every row in this source flagged `likelyAircraft = true`, ignored or not
   * (the sweep filters in memory). Carries the effective-position inputs for
   * the fixed-mark anchor.
   */
  async listAircraftAgeOutCandidates(sourceId: string): Promise<AircraftAgeOutCandidate[]> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({
        nodeNum: nodes.nodeNum,
        nodeId: nodes.nodeId,
        longName: nodes.longName,
        shortName: nodes.shortName,
        lastHeard: nodes.lastHeard,
        isFavorite: nodes.isFavorite,
        isIgnored: nodes.isIgnored,
        aircraftAgedOutAt: nodes.aircraftAgedOutAt,
        aircraftManualMark: nodes.aircraftManualMark,
        positionOverrideEnabled: nodes.positionOverrideEnabled,
        latitudeOverride: nodes.latitudeOverride,
        longitudeOverride: nodes.longitudeOverride,
        altitudeOverride: nodes.altitudeOverride,
        latitude: nodes.latitude,
        longitude: nodes.longitude,
        altitude: nodes.altitude,
      })
      .from(nodes)
      .where(and(eq(nodes.sourceId, sourceId), eq(nodes.likelyAircraft, true)));

    return rows.map((r: typeof rows[number]) => ({
      ...r,
      nodeNum: Number(r.nodeNum),
      lastHeard: r.lastHeard == null ? null : Number(r.lastHeard),
      isFavorite: Boolean(r.isFavorite),
      isIgnored: Boolean(r.isIgnored),
      aircraftAgedOutAt: r.aircraftAgedOutAt == null ? null : Number(r.aircraftAgedOutAt),
      positionOverrideEnabled: r.positionOverrideEnabled == null ? null : Boolean(r.positionOverrideEnabled),
    }));
  }

  /**
   * `(sourceId, nodeNum)` for every node on the given sources that the map
   * could draw as a likely aircraft: `likelyAircraft = true`, or aged out by
   * the sweep (`aircraftAgedOutAt` set). Feeds the flight-trails endpoint
   * (#5364/#5365 Phase 3); visibility and privacy gates run in the route.
   */
  async listAircraftTrailNodeNums(sourceIds: string[]): Promise<Array<{ sourceId: string; nodeNum: number }>> {
    if (sourceIds.length === 0) return [];
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ sourceId: nodes.sourceId, nodeNum: nodes.nodeNum })
      .from(nodes)
      .where(
        and(
          inArray(nodes.sourceId, sourceIds),
          or(eq(nodes.likelyAircraft, true), isNotNull(nodes.aircraftAgedOutAt)),
        ),
      );
    return (rows as Array<{ sourceId: string | null; nodeNum: number | bigint }>)
      .filter((r) => r.sourceId != null)
      .map((r) => ({ sourceId: r.sourceId as string, nodeNum: Number(r.nodeNum) }));
  }

  /** `aircraftAgedOutAt` for one row, or null (row missing or not aged out). */
  async getAircraftAgedOutAt(nodeNum: number, sourceId: string): Promise<number | null> {
    const { nodes } = this.tables;
    const rows = await this.db
      .select({ aircraftAgedOutAt: nodes.aircraftAgedOutAt })
      .from(nodes)
      .where(and(eq(nodes.nodeNum, nodeNum), eq(nodes.sourceId, sourceId)))
      .limit(1);
    const v = (rows as Array<{ aircraftAgedOutAt: number | null }>)[0]?.aircraftAgedOutAt;
    return v == null ? null : Number(v);
  }
}
