/**
 * Traceroutes Repository
 *
 * Handles traceroute and route segment database operations.
 * Supports SQLite, PostgreSQL, and MySQL through Drizzle ORM.
 *
 * ROW ORIENTATION: the table stores one run as `{ from: requester, to:
 * responder }` or as `{ from: responder, to: requester }`, depending on the
 * writer (see `src/utils/tracerouteOrientation.ts`). The WRITE methods here
 * work on rows as stored. Every READ method returns requester-first rows, by
 * passing them through `orientTracerouteRows`. A new read method must do the
 * same, or its callers get the route attached to the wrong end.
 */
import { eq, and, desc, lt, or, not, isNull, gte, inArray, notInArray, count, sql, type SQL } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase, SourceScope, SourceSetScope } from './base.js';
import { DatabaseType, DbTraceroute, DbRouteSegment } from '../types.js';
import { tracerouteParticipationKind, type TracerouteParticipation } from '../../utils/tracerouteSegments.js';
import { classifyNodeTransport, type NodeTransportClass } from '../../utils/nodeTransport.js';
import { transportClassCondition } from './transportSql.js';

/** #5156: what one source's route-segment reads must leave out for this caller. */
export interface RouteSegmentExclusion {
  sourceId: string;
  /** Node numbers to leave out, or `'all'` for every segment of the source. */
  nodeNums: number[] | 'all';
}

/**
 * The columns a traceroute REPLY fills in: the ONE definition every writer of
 * a completed row uses, on every backend (`insertTraceroute`,
 * `updateTracerouteResponse`, and both branches of `upsertTracerouteSync`).
 *
 * It used to be spelled out per writer, and the copies drifted: the SQLite
 * upsert and the pending-row update both left out `routePositions` (the #1862
 * position snapshot) and `channel`, so every SQLite row, and every run sent
 * from MeshMonitor on any backend, was stored without them. Add a column here
 * and all four writers carry it.
 *
 * `from`/`to` are NOT here on purpose: a reply that fills a pending row must
 * leave them alone (see `src/utils/tracerouteOrientation.ts`).
 */
function replyColumns(reply: DbTraceroute) {
  return {
    // `||` on the four arrays: an empty string is "no data" there (see
    // `hasRouteData`). `??` on the rest: `'{}'` and channel 0 are real values.
    route: reply.route || null,
    routeBack: reply.routeBack || null,
    snrTowards: reply.snrTowards || null,
    snrBack: reply.snrBack || null,
    routePositions: reply.routePositions ?? null,
    channel: reply.channel ?? null,
    packetId: reply.packetId ?? null,
    // #5097: a pending row was written when WE sent the request, so it carries
    // no transport. The reply is the packet that crossed the mesh, so its
    // mechanism is the one the map filters on.
    transportMechanism: reply.transportMechanism ?? null,
    timestamp: reply.timestamp,
  };
}

/**
 * Repository for traceroute operations
 */
export class TraceroutesRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  // ============ TRACEROUTES ============

  /**
   * Insert a new traceroute
   */
  async insertTraceroute(tracerouteData: DbTraceroute, sourceId?: string): Promise<void> {
    const { traceroutes } = this.tables;
    const values: any = {
      fromNodeNum: tracerouteData.fromNodeNum,
      toNodeNum: tracerouteData.toNodeNum,
      fromNodeId: tracerouteData.fromNodeId,
      toNodeId: tracerouteData.toNodeId,
      ...replyColumns(tracerouteData),
      createdAt: tracerouteData.createdAt,
    };
    if (sourceId) {
      values.sourceId = sourceId;
    }

    await this.db.insert(traceroutes).values(values);
  }

  /**
   * Find a pending traceroute (with null route) within a timeout window
   */
  async findPendingTraceroute(fromNodeNum: number, toNodeNum: number, sinceTimestamp: number, sourceId?: string): Promise<{ id: number } | null> {
    const { traceroutes } = this.tables;
    const conditions = [
      eq(traceroutes.fromNodeNum, fromNodeNum),
      eq(traceroutes.toNodeNum, toNodeNum),
      isNull(traceroutes.route),
      gte(traceroutes.timestamp, sinceTimestamp),
    ];
    if (sourceId !== undefined) {
      conditions.push(eq(traceroutes.sourceId, sourceId));
    }
    const result = await this.db
      .select({ id: traceroutes.id })
      .from(traceroutes)
      .where(and(...conditions))
      .orderBy(desc(traceroutes.timestamp))
      .limit(1);
    return result.length > 0 ? { id: result[0].id } : null;
  }

  /**
   * Fill a pending row with the reply that answers it. `reply` is the reply
   * record as the writer built it; only its reply columns are written, so the
   * pending row keeps its own `from`/`to` (requester-first) and `createdAt`.
   */
  async updateTracerouteResponse(id: number, reply: DbTraceroute): Promise<void> {
    const { traceroutes } = this.tables;
    await this.db
      .update(traceroutes)
      .set(replyColumns(reply))
      .where(eq(traceroutes.id, id));
  }

  /**
   * Node numbers this source holds a completed route to or from `localNodeNum`
   * (#6740: seeds the event-driven Auto Traceroute "has route" set).
   *
   * Returns the far end of each answered run in either stored orientation, so
   * it needs no row orientation: it hands back node numbers, never rows.
   * "Answered" is `hasRouteData` (tracerouteSegments.ts) in SQL.
   */
  async getNodeNumsWithRoute(localNodeNum: number, sourceId: string): Promise<number[]> {
    const { traceroutes } = this.tables;
    const rows = await this.db
      .selectDistinct({ fromNodeNum: traceroutes.fromNodeNum, toNodeNum: traceroutes.toNodeNum })
      .from(traceroutes)
      .where(and(
        eq(traceroutes.sourceId, sourceId),
        or(eq(traceroutes.fromNodeNum, localNodeNum), eq(traceroutes.toNodeNum, localNodeNum)),
        not(isNull(traceroutes.route)),
        sql`${traceroutes.route} <> 'null'`,
        sql`${traceroutes.route} <> ''`,
      ));
    const nums = new Set<number>();
    for (const r of rows as Array<{ fromNodeNum: unknown; toNodeNum: unknown }>) {
      const from = Number(r.fromNodeNum);
      const to = Number(r.toNodeNum);
      const far = from === localNodeNum ? to : from;
      if (far !== localNodeNum) nums.add(far);
    }
    return [...nums];
  }

  /**
   * Delete old traceroutes for a node pair, keeping only the most recent N.
   * Uses direct DELETE WHERE with notInArray for optimal performance.
   *
   * The pair is UNORDERED. One pair's runs are stored in both orientations
   * (see the module doc), so matching only `(from, to)` split a pair's history
   * across two keys and let it grow to twice the limit.
   */
  async cleanupOldTraceroutesForPair(fromNodeNum: number, toNodeNum: number, keepCount: number, sourceId?: string): Promise<void> {
    const { traceroutes } = this.tables;
    const baseConditions = [this.pairCondition(fromNodeNum, toNodeNum)];
    if (sourceId !== undefined) {
      baseConditions.push(eq(traceroutes.sourceId, sourceId));
    }
    // Get IDs to keep (most recent N)
    const toKeep = await this.db
      .select({ id: traceroutes.id })
      .from(traceroutes)
      .where(and(...baseConditions))
      .orderBy(desc(traceroutes.timestamp))
      .limit(keepCount);
    const keepIds = toKeep.map((r: any) => r.id);
    if (keepIds.length > 0) {
      // Delete all except the ones to keep in a single statement
      await this.db.delete(traceroutes).where(and(
        ...baseConditions,
        notInArray(traceroutes.id, keepIds)
      ));
    }
  }

  /** Rows between two nodes, whichever way round they are stored. */
  private pairCondition(a: number, b: number): SQL {
    const { traceroutes } = this.tables;
    return or(
      and(eq(traceroutes.fromNodeNum, a), eq(traceroutes.toNodeNum, b)),
      and(eq(traceroutes.fromNodeNum, b), eq(traceroutes.toNodeNum, a)),
    )!;
  }

  /**
   * Get all traceroutes with pagination
   */
  async getAllTraceroutes(limit: number = 100, sourceId?: SourceSetScope): Promise<DbTraceroute[]> {
    const { traceroutes } = this.tables;
    const result = await this.db
      .select()
      .from(traceroutes)
      .where(this.withSourceScope(traceroutes, sourceId))
      .orderBy(desc(traceroutes.timestamp))
      .limit(limit);

    return this.orientTracerouteRows(this.normalizeBigInts(result) as DbTraceroute[]);
  }

  /**
   * Newest-first traceroutes across an explicit set of sources (#5511,
   * Traceroute Explorer report). The caller passes the sources the user may
   * read; an empty list returns nothing rather than falling back to every
   * source. `limit` bounds the scan, and the report flags truncation when the
   * result fills it.
   */
  async getTraceroutesForSources(opts: {
    sourceIds: string[];
    sinceTimestamp?: number;
    limit: number;
  }): Promise<Array<DbTraceroute & { sourceId: string }>> {
    if (opts.sourceIds.length === 0) return [];
    const { traceroutes } = this.tables;
    const conditions: SQL[] = [inArray(traceroutes.sourceId, opts.sourceIds)];
    if (opts.sinceTimestamp !== undefined) {
      conditions.push(gte(traceroutes.timestamp, opts.sinceTimestamp));
    }
    const result = await this.db
      .select()
      .from(traceroutes)
      .where(and(...conditions))
      .orderBy(desc(traceroutes.timestamp), desc(traceroutes.id))
      .limit(opts.limit);

    return this.orientTracerouteRows(this.normalizeBigInts(result) as Array<DbTraceroute & { sourceId: string }>);
  }

  /**
   * Get traceroutes between two nodes, optionally scoped to a source.
   *
   * When sourceId is provided, only traceroutes recorded on that source are
   * returned — this prevents history for a node pair on one source (e.g. a
   * local TCP mesh) from bleeding into a view scoped to a different source
   * (e.g. an MQTT feed) where the same nodeNums may also be present.
   *
   * `opts.sinceTimestamp` (ms) drops older rows; absent, every age counts.
   * NeighborInfo eligibility uses it so only a recent direct trace counts
   * (4.17.3 review L5).
   */
  async getTraceroutesByNodes(
    fromNodeNum: number,
    toNodeNum: number,
    limit: number = 10,
    sourceId?: SourceSetScope,
    opts: { sinceTimestamp?: number } = {},
  ): Promise<DbTraceroute[]> {
    const { traceroutes } = this.tables;
    // Search bidirectionally to capture traceroutes initiated from either direction
    // This is especially important for 3rd party traceroutes (e.g., via Virtual Node)
    // where the stored direction might be reversed from what's being queried
    const result = await this.db
      .select()
      .from(traceroutes)
      .where(
        and(
          or(
            and(
              eq(traceroutes.fromNodeNum, fromNodeNum),
              eq(traceroutes.toNodeNum, toNodeNum)
            ),
            and(
              eq(traceroutes.fromNodeNum, toNodeNum),
              eq(traceroutes.toNodeNum, fromNodeNum)
            )
          ),
          this.withSourceScope(traceroutes, sourceId),
          opts.sinceTimestamp !== undefined ? gte(traceroutes.timestamp, opts.sinceTimestamp) : undefined,
        )
      )
      .orderBy(desc(traceroutes.timestamp))
      .limit(limit);

    return this.orientTracerouteRows(this.normalizeBigInts(result) as DbTraceroute[]);
  }

  /**
   * Every traceroute on `sourceId` that `nodeNum` took part in — as an endpoint
   * OR (when `endpointOnly` is false) as an intermediate hop in
   * `route`/`routeBack` — newest first.
   *
   * `endpointOnly` exists because "traceroutes this node relayed" is only
   * meaningful for an MQTT source. An MQTT source has no origin node of its
   * own, so relayed rows are the only way its nodes can render the strip at
   * all. A Meshtastic/MeshCore source *does* have an origin node, and its
   * picker should list the routes between that node and the selected one —
   * showing routes between two other nodes that merely passed through is
   * confusing there, and made the picker's list (38) disagree with the
   * statistical aggregate's count (25) for the same node. The caller decides
   * from the source's type; see `tracerouteRoutes.ts`.
   *
   * The two modes take deliberately different paths:
   *
   * - `endpointOnly`: endpoint membership is two indexed columns, so it is a
   *   plain SQL predicate with the real `limit` pushed down. No scan window,
   *   so an old pair can never fall off the end of a busy source's history.
   * - Full participation: hop membership lives inside a JSON string column.
   *   There is no database-agnostic SQL for that (LIKE-matching JSON text is
   *   wrong across three backends and would match substrings of other node
   *   numbers), and raw SQL is banned outside migrations. So this does ONE
   *   bounded, ordered, source-scoped scan through the query builder and
   *   filters in JS. `scanLimit` bounds memory; because the scan is
   *   newest-first, exceeding it can only drop OLDER participations.
   *
   * `sinceTimestamp` is optional: when omitted, no time filter is applied
   * (picker parity with the Traceroute History dialog — issue-referenced
   * amendment, see SR_PHASE2_SPEC.md D14/S1).
   */
  async getTraceroutesInvolvingNode(
    nodeNum: number,
    opts: {
      /** Narrowed to `string` (not `SourceScope`): the participation picker is
       *  per-source by definition, so an `ALL_SOURCES` caller is a bug this
       *  signature makes unrepresentable. */
      sourceId: string;
      /** Restrict to rows where `nodeNum` is `fromNodeNum` or `toNodeNum`,
       *  excluding relayed (hop) participation. */
      endpointOnly?: boolean;
      sinceTimestamp?: number;
      limit?: number;
      scanLimit?: number;
    },
  ): Promise<Array<DbTraceroute & { participation: TracerouteParticipation }>> {
    const { traceroutes } = this.tables;
    const limit = opts.limit ?? 100;
    const scanLimit = opts.scanLimit ?? 2000;

    const conditions = [this.withSourceScope(traceroutes, opts.sourceId)];
    if (opts.sinceTimestamp !== undefined) {
      conditions.push(gte(traceroutes.timestamp, opts.sinceTimestamp));
    }

    if (opts.endpointOnly) {
      conditions.push(
        or(eq(traceroutes.fromNodeNum, nodeNum), eq(traceroutes.toNodeNum, nodeNum))!,
      );
      const rows = await this.db
        .select()
        .from(traceroutes)
        .where(and(...conditions))
        .orderBy(desc(traceroutes.timestamp))
        .limit(limit);
      // Every row matched on an endpoint column, so the kind is known without
      // re-deriving it — but go through the shared classifier anyway so the
      // two modes cannot disagree about what "endpoint" means.
      //
      // The `?? 'endpoint'` is unreachable in practice: the classifier returns
      // null only when the node is neither an endpoint nor a hop, and the SQL
      // predicate above already proved it is an endpoint. It is a defensive
      // default for a classifier/predicate divergence, not a real case.
      return (await this.orientTracerouteRows(this.normalizeBigInts(rows) as DbTraceroute[])).map(row => ({
        ...row,
        participation: tracerouteParticipationKind(row, nodeNum) ?? 'endpoint',
      }));
    }

    const rows = await this.db
      .select()
      .from(traceroutes)
      .where(and(...conditions))
      .orderBy(desc(traceroutes.timestamp))
      .limit(scanLimit);

    const normalized = await this.orientTracerouteRows(this.normalizeBigInts(rows) as DbTraceroute[]);
    const matched: Array<DbTraceroute & { participation: TracerouteParticipation }> = [];
    for (const row of normalized) {
      const participation = tracerouteParticipationKind(row, nodeNum);
      if (participation) matched.push({ ...row, participation });
      if (matched.length >= limit) break;
    }
    return matched;
  }

  /**
   * Delete traceroutes for a node, optionally scoped to a source.
   * When sourceId is provided, only rows for that source are removed so
   * deleting a node from one source does not wipe traceroutes for the same
   * nodeNum on other sources.
   * Uses .returning() for SQLite/Postgres, count-then-delete for MySQL.
   */
  async deleteTraceroutesForNode(nodeNum: number, sourceId?: SourceScope): Promise<number> {
    const { traceroutes } = this.tables;
    const condition = and(
      or(eq(traceroutes.fromNodeNum, nodeNum), eq(traceroutes.toNodeNum, nodeNum)),
      this.withSourceScope(traceroutes, sourceId)
    );

    if (this.isMySQL()) {
      // MySQL doesn't support .returning(), so count first
      const countResult = await this.db
        .select({ id: traceroutes.id })
        .from(traceroutes)
        .where(condition);
      const cnt = countResult.length;
      await this.db.delete(traceroutes).where(condition);
      return cnt;
    } else {
      // SQLite and PostgreSQL support .returning()
      const deleted = await (this.db as any)
        .delete(traceroutes)
        .where(condition)
        .returning({ id: traceroutes.id });
      return deleted.length;
    }
  }

  /**
   * Cleanup old traceroutes.
   * Uses .returning() for SQLite/Postgres, count-then-delete for MySQL.
   */
  async cleanupOldTraceroutes(hours: number = 24): Promise<number> {
    const cutoff = this.now() - (hours * 60 * 60 * 1000);
    const { traceroutes } = this.tables;

    if (this.isMySQL()) {
      // MySQL doesn't support .returning(), so count first
      const countResult = await this.db
        .select({ id: traceroutes.id })
        .from(traceroutes)
        .where(lt(traceroutes.timestamp, cutoff));
      const cnt = countResult.length;
      await this.db.delete(traceroutes).where(lt(traceroutes.timestamp, cutoff));
      return cnt;
    } else {
      // SQLite and PostgreSQL support .returning()
      const deleted = await (this.db as any)
        .delete(traceroutes)
        .where(lt(traceroutes.timestamp, cutoff))
        .returning({ id: traceroutes.id });
      return deleted.length;
    }
  }

  /**
   * Get traceroute count
   */
  async getTracerouteCount(): Promise<number> {
    const { traceroutes } = this.tables;
    const result = await this.db.select({ count: count() }).from(traceroutes);
    return Number(result[0].count);
  }

  // ============ ROUTE SEGMENTS ============

  /**
   * Insert a new route segment. When sourceId is provided it is written to
   * the row so downstream queries can scope segments to the source that
   * received the originating traceroute.
   */
  async insertRouteSegment(segmentData: DbRouteSegment, sourceId?: string): Promise<void> {
    const { routeSegments } = this.tables;
    const values: any = {
      fromNodeNum: segmentData.fromNodeNum,
      toNodeNum: segmentData.toNodeNum,
      fromNodeId: segmentData.fromNodeId,
      toNodeId: segmentData.toNodeId,
      distanceKm: segmentData.distanceKm,
      isRecordHolder: segmentData.isRecordHolder ?? false,
      transportMechanism: segmentData.transportMechanism ?? null,
      timestamp: segmentData.timestamp,
      createdAt: segmentData.createdAt,
    };
    if (sourceId !== undefined) {
      values.sourceId = sourceId;
    }

    await this.db.insert(routeSegments).values(values);
  }

  /**
   * SQL condition for a route_segments transport class filter (#5101),
   * delegating to the shared `transportClassCondition` (also used by
   * `packet_log` in `PacketLogRepository`). `undefined` means "every class".
   */
  private segmentClassWhere(cls?: NodeTransportClass): SQL | undefined {
    const { routeSegments } = this.tables;
    return cls ? transportClassCondition(sql`${routeSegments.transportMechanism}`, cls) : undefined;
  }

  /**
   * #5156: leave out segments that name a node the caller may not see, per
   * source; `'all'` leaves out every segment of that source (fail closed).
   * In the WHERE clause, so the "best" row is the best visible one.
   */
  private segmentExclusionWhere(exclude?: RouteSegmentExclusion[]): SQL | undefined {
    if (!exclude || exclude.length === 0) return undefined;
    const { routeSegments } = this.tables;
    const parts: SQL[] = [];
    for (const e of exclude) {
      if (e.nodeNums === 'all') {
        parts.push(eq(routeSegments.sourceId, e.sourceId));
      } else if (e.nodeNums.length > 0) {
        const named = or(inArray(routeSegments.fromNodeNum, e.nodeNums), inArray(routeSegments.toNodeNum, e.nodeNums));
        const part = and(eq(routeSegments.sourceId, e.sourceId), named);
        if (part) parts.push(part);
      }
    }
    if (parts.length === 0) return undefined;
    const anyExcluded = or(...parts);
    return anyExcluded ? not(anyExcluded) : undefined;
  }

  /**
   * Get the longest currently-stored route segment, optionally scoped to a
   * single source (each source tracks its own longest link independently)
   * and/or a transport class (#5101).
   *
   * Excludes flagged record-holder rows (finding 1, #5101): a record holder
   * is stored as a SECOND copy of its segment with `isRecordHolder = true`,
   * and `cleanupOldRouteSegments` spares that copy forever. Without this
   * exclusion, once a record exists "Longest Active" returns the frozen
   * record copy — with its old "Last seen" timestamp — for good, even after
   * a genuinely longer non-record segment has since been seen. The ordinary
   * (unflagged) twin of the record-setting segment stays eligible.
   */
  async getLongestActiveRouteSegment(
    sourceId?: SourceSetScope,
    transportClass?: NodeTransportClass,
    exclude?: RouteSegmentExclusion[],
  ): Promise<DbRouteSegment| null> {
    const { routeSegments } = this.tables;
    const result = await this.db
      .select()
      .from(routeSegments)
      .where(and(
        or(eq(routeSegments.isRecordHolder, false), isNull(routeSegments.isRecordHolder)),
        this.withSourceScope(routeSegments, sourceId),
        this.segmentClassWhere(transportClass),
        this.segmentExclusionWhere(exclude),
      ))
      .orderBy(desc(routeSegments.distanceKm))
      .limit(1);

    if (result.length === 0) return null;
    return this.normalizeBigInts(result[0]) as DbRouteSegment;
  }

  /**
   * Get the record-holder segment, optionally scoped to a single source
   * and/or a transport class (#5101) — records are now kept per
   * (source, transport class).
   */
  async getRecordHolderRouteSegment(
    sourceId?: SourceSetScope,
    transportClass?: NodeTransportClass,
    exclude?: RouteSegmentExclusion[],
  ): Promise<DbRouteSegment| null> {
    const { routeSegments } = this.tables;
    const result = await this.db
      .select()
      .from(routeSegments)
      .where(and(
        eq(routeSegments.isRecordHolder, true),
        this.withSourceScope(routeSegments, sourceId),
        this.segmentClassWhere(transportClass),
        this.segmentExclusionWhere(exclude),
      ))
      .orderBy(desc(routeSegments.distanceKm))
      .limit(1);

    if (result.length === 0) return null;
    return this.normalizeBigInts(result[0]) as DbRouteSegment;
  }

  /**
   * Delete route segments for a node, optionally scoped to a source so a
   * node disappearing from one source does not wipe segment history
   * belonging to another source.
   *
   * Uses .returning() for SQLite/Postgres, count-then-delete for MySQL.
   */
  async deleteRouteSegmentsForNode(nodeNum: number, sourceId?: SourceScope): Promise<number> {
    const { routeSegments } = this.tables;
    const condition = and(
      or(eq(routeSegments.fromNodeNum, nodeNum), eq(routeSegments.toNodeNum, nodeNum)),
      this.withSourceScope(routeSegments, sourceId),
    );

    if (this.isMySQL()) {
      // MySQL doesn't support .returning(), so count first
      const countResult = await this.db
        .select({ id: routeSegments.id })
        .from(routeSegments)
        .where(condition);
      const cnt = countResult.length;
      await this.db.delete(routeSegments).where(condition);
      return cnt;
    } else {
      // SQLite and PostgreSQL support .returning()
      const deleted = await (this.db as any)
        .delete(routeSegments)
        .where(condition)
        .returning({ id: routeSegments.id });
      return deleted.length;
    }
  }

  /**
   * Set record holder status
   */
  async setRecordHolder(id: number, isRecordHolder: boolean): Promise<void> {
    const { routeSegments } = this.tables;
    await this.db
      .update(routeSegments)
      .set({ isRecordHolder })
      .where(eq(routeSegments.id, id));
  }

  /**
   * Clear all record holder flags
   */
  async clearAllRecordHolders(): Promise<void> {
    const { routeSegments } = this.tables;
    await this.db
      .update(routeSegments)
      .set({ isRecordHolder: false })
      .where(eq(routeSegments.isRecordHolder, true));
  }

  /**
   * Clear record holder flags for a specific source (or all global/NULL
   * segments when sourceId is undefined), optionally narrowed to one
   * transport class (#5101) so clearing the MQTT record does not touch the
   * RF record. Omitted class clears every class, matching pre-#5101
   * behaviour. Used by `updateRecordHolderIfLonger` / the route-segment
   * routes — unseating one source's record holder must not touch another
   * source's.
   */
  async clearRecordHolderBySource(sourceId?: SourceScope, transportClass?: NodeTransportClass): Promise<void> {
    const { routeSegments } = this.tables;
    await this.db
      .update(routeSegments)
      .set({ isRecordHolder: false })
      .where(and(
        eq(routeSegments.isRecordHolder, true),
        this.withSourceScope(routeSegments, sourceId),
        this.segmentClassWhere(transportClass),
      ));
  }

  /**
   * Per-(source, transport class) all-time record (#5101). The class comes
   * from the segment's own `transportMechanism` (NULL -> rf via
   * `classifyNodeTransport`), so an MQTT-bridged link can never unseat an RF
   * record and vice versa. Returns true when it set a new record.
   *
   * Not atomic (read -> clear -> insert), same as the pre-#5101 behaviour —
   * writers run serially per source, so a race here is no worse than before.
   */
  async updateRecordHolderIfLonger(segment: DbRouteSegment, sourceId: SourceScope | undefined): Promise<boolean> {
    const cls = classifyNodeTransport({ transportMechanism: segment.transportMechanism });
    const current = await this.getRecordHolderRouteSegment(sourceId, cls);
    if (!current || segment.distanceKm > current.distanceKm) {
      await this.clearRecordHolderBySource(sourceId, cls);
      await this.insertRouteSegment({ ...segment, isRecordHolder: true }, sourceId as string);
      return true;
    }
    return false;
  }

  /**
   * Delete all traceroutes, optionally scoped to a single source.
   */
  /*
   * #5088: this used to branch on `sourceId` truthiness and, when omitted,
   * delete every row across every source WITHOUT consulting `withSourceScope`.
   * Its sibling `deleteAllRouteSegments` did consult the guard and threw. So a
   * caller that forgot the scope wiped all traceroutes, then failed on the
   * segments — the user saw an error while the data was already gone, leaving
   * orphaned route_segments behind. Both now go through the same guard, so an
   * omitted scope fails before deleting anything.
   */
  async deleteAllTraceroutes(sourceId?: SourceScope): Promise<number> {
    const { traceroutes } = this.tables;
    const scope = this.withSourceScope(traceroutes, sourceId);
    const countQuery = this.db.select({ count: count() }).from(traceroutes);
    const result = await (scope ? countQuery.where(scope) : countQuery);
    const total = Number(result[0].count);
    if (scope) {
      await this.db.delete(traceroutes).where(scope);
    } else {
      await this.db.delete(traceroutes);
    }
    return total;
  }

  /**
   * Delete old route segments that are not record holders, optionally
   * scoped to a single source.
   */
  async cleanupOldRouteSegments(days: number = 30, sourceId?: SourceScope): Promise<number> {
    const cutoff = this.now() - (days * 24 * 60 * 60 * 1000);
    const { routeSegments } = this.tables;
    const condition = and(
      lt(routeSegments.timestamp, cutoff),
      eq(routeSegments.isRecordHolder, false),
      this.withSourceScope(routeSegments, sourceId),
    );
    const toDelete = await this.db
      .select({ count: count() })
      .from(routeSegments)
      .where(condition);
    const total = Number(toDelete[0].count);
    if (total > 0) {
      await this.db.delete(routeSegments).where(condition);
    }
    return total;
  }

  /**
   * Delete all route segments, optionally scoped to a single source.
   */
  async deleteAllRouteSegments(sourceId?: SourceScope): Promise<number> {
    const { routeSegments } = this.tables;
    const scope = this.withSourceScope(routeSegments, sourceId);
    const result = await this.db
      .select({ count: count() })
      .from(routeSegments)
      .where(scope);
    const total = Number(result[0].count);
    if (scope) {
      await this.db.delete(routeSegments).where(scope);
    } else {
      await this.db.delete(routeSegments);
    }
    return total;
  }

  // ============ SQLite-only sync methods ============



  /**
   * Synchronously delete traceroutes older than cutoffTimestamp (SQLite only).
   * Returns the number of rows deleted.
   */
  deleteOldTraceroutesSync(cutoffTimestamp: number): number {
    const db = this.getSqliteDb();
    const { traceroutes } = this.tables;
    const result = db
      .delete(traceroutes)
      .where(lt(traceroutes.timestamp, cutoffTimestamp))
      .run();
    return Number((result as any).changes ?? 0);
  }



  /**
   * Synchronously upsert a traceroute (SQLite only) mirroring the legacy
   * facade `insertTraceroute` semantics:
   *   1. If a recent pending row (route IS NULL) exists for this pair within
   *      pendingTimeoutMs, update it in place (inverse direction because
   *      response fromNum/toNum are swapped).
   *   2. Otherwise insert a fresh row.
   *   3. Prune older rows beyond historyLimit for this pair.
   *
   * The whole sequence runs in a single transaction.
   */
  upsertTracerouteSync(
    tracerouteData: DbTraceroute,
    pendingTimeoutMs: number,
    historyLimit: number,
    sourceId?: string
  ): void {
    const db = this.getSqliteDb();
    const { traceroutes } = this.tables;
    const nowTs = this.now();
    const pendingSince = nowTs - pendingTimeoutMs;

    db.transaction((tx) => {
      // Step 1: find pending (inverse direction) within timeout window
      const pendingConditions = [
        eq(traceroutes.fromNodeNum, tracerouteData.toNodeNum),
        eq(traceroutes.toNodeNum, tracerouteData.fromNodeNum),
        isNull(traceroutes.route),
        gte(traceroutes.timestamp, pendingSince),
      ];
      if (sourceId !== undefined) {
        pendingConditions.push(eq(traceroutes.sourceId, sourceId));
      }
      const pendingRows = tx
        .select({ id: traceroutes.id })
        .from(traceroutes)
        .where(and(...pendingConditions))
        .orderBy(desc(traceroutes.timestamp))
        .limit(1)
        .all();

      if (pendingRows.length > 0) {
        const id = Number((pendingRows[0] as any).id);
        tx.update(traceroutes)
          .set(replyColumns(tracerouteData))
          .where(eq(traceroutes.id, id))
          .run();
      } else {
        const values: any = {
          fromNodeNum: tracerouteData.fromNodeNum,
          toNodeNum: tracerouteData.toNodeNum,
          fromNodeId: tracerouteData.fromNodeId,
          toNodeId: tracerouteData.toNodeId,
          ...replyColumns(tracerouteData),
          createdAt: tracerouteData.createdAt,
          sourceId: sourceId ?? null,
        };
        tx.insert(traceroutes).values(values).run();
      }

      // Step 3: prune — keep only the most recent `historyLimit` rows for
      // this node pair[, sourceId]. Unordered: see cleanupOldTraceroutesForPair.
      const scopeConditions = [
        this.pairCondition(tracerouteData.fromNodeNum, tracerouteData.toNodeNum),
      ];
      if (sourceId !== undefined) {
        scopeConditions.push(eq(traceroutes.sourceId, sourceId));
      }
      const scopedWhere = and(...scopeConditions)!;

      const keepRows = tx
        .select({ id: traceroutes.id })
        .from(traceroutes)
        .where(scopedWhere)
        .orderBy(desc(traceroutes.timestamp))
        .limit(historyLimit)
        .all();
      const keepIds = (keepRows as any[]).map((r) => Number(r.id));
      if (keepIds.length > 0) {
        tx.delete(traceroutes)
          .where(and(scopedWhere, notInArray(traceroutes.id, keepIds)))
          .run();
      }
    });
  }





  // ============ route_segments sync methods (SQLite only) ============

  /**
   * Synchronously insert a route segment row (SQLite only).
   */
  insertRouteSegmentSync(segmentData: DbRouteSegment, sourceId?: string): void {
    const db = this.getSqliteDb();
    const { routeSegments } = this.tables;
    db.insert(routeSegments)
      .values({
        fromNodeNum: segmentData.fromNodeNum,
        toNodeNum: segmentData.toNodeNum,
        fromNodeId: segmentData.fromNodeId,
        toNodeId: segmentData.toNodeId,
        distanceKm: segmentData.distanceKm,
        isRecordHolder: segmentData.isRecordHolder ?? false,
        transportMechanism: segmentData.transportMechanism ?? null,
        timestamp: segmentData.timestamp,
        createdAt: segmentData.createdAt,
        sourceId: sourceId ?? null,
      } as any)
      .run();
  }


  /**
   * Synchronously return the current record-holder route segment (SQLite
   * only), optionally narrowed to one transport class (#5101).
   */
  getRecordHolderRouteSegmentSync(sourceId?: string, transportClass?: NodeTransportClass): DbRouteSegment | null {
    const db = this.getSqliteDb();
    const { routeSegments } = this.tables;
    const conditions: any[] = [eq(routeSegments.isRecordHolder, true)];
    if (sourceId !== undefined) {
      conditions.push(eq(routeSegments.sourceId, sourceId));
    }
    const classWhere = this.segmentClassWhere(transportClass);
    if (classWhere) conditions.push(classWhere);
    const rows = db
      .select()
      .from(routeSegments)
      .where(and(...conditions)!)
      .orderBy(desc(routeSegments.distanceKm))
      .limit(1)
      .all();
    if (rows.length === 0) return null;
    return this.normalizeRouteSegmentRow(rows[0]);
  }

  /**
   * Synchronously clear the record-holder flag on all route segments (SQLite
   * only). When sourceId is provided, only that source's segments are
   * cleared; when transportClass is provided (#5101), only that class's
   * flagged segments are cleared.
   */
  clearRecordHolderSegmentSync(sourceId?: string, transportClass?: NodeTransportClass): void {
    const db = this.getSqliteDb();
    const { routeSegments } = this.tables;
    const conditions: any[] = [];
    if (sourceId !== undefined) {
      conditions.push(eq(routeSegments.sourceId, sourceId));
    }
    const classWhere = this.segmentClassWhere(transportClass);
    if (classWhere) conditions.push(classWhere);
    const stmt = db.update(routeSegments).set({ isRecordHolder: false } as any);
    if (conditions.length > 0) {
      stmt.where(and(...conditions)!).run();
    } else {
      stmt.run();
    }
  }

  /**
   * Synchronously delete route segments older than `days` that are not record
   * holders (SQLite only). Returns the number of rows deleted.
   */
  cleanupOldRouteSegmentsSync(days: number = 30, sourceId?: string): number {
    const db = this.getSqliteDb();
    const { routeSegments } = this.tables;
    const cutoff = Date.now() - (days * 24 * 60 * 60 * 1000);
    const conditions: any[] = [
      lt(routeSegments.timestamp, cutoff),
      eq(routeSegments.isRecordHolder, false),
    ];
    if (sourceId !== undefined) {
      conditions.push(eq(routeSegments.sourceId, sourceId));
    }
    const result = db
      .delete(routeSegments)
      .where(and(...conditions)!)
      .run();
    return Number((result as any).changes ?? 0);
  }

  /**
   * Synchronously delete traceroutes older than `days` (SQLite only).
   * Returns the number of rows deleted.
   */
  cleanupOldTraceroutesSync(days: number = 30): number {
    const cutoff = Date.now() - (days * 24 * 60 * 60 * 1000);
    return this.deleteOldTraceroutesSync(cutoff);
  }

  /**
   * Helper: normalize route_segment row fields to match DbRouteSegment.
   * SQLite stores booleans as integers; `normalizeBigInts` leaves them, so we
   * coerce `isRecordHolder` explicitly.
   */
  private normalizeRouteSegmentRow(r: any): DbRouteSegment {
    const n = this.normalizeBigInts(r) as any;
    if (typeof n.isRecordHolder === 'number') {
      n.isRecordHolder = n.isRecordHolder === 1;
    } else if (n.isRecordHolder === null || n.isRecordHolder === undefined) {
      n.isRecordHolder = false;
    }
    return n as DbRouteSegment;
  }

  /**
   * Synchronously get all traceroutes for the legacy runDataMigrations
   * bootstrap flow (SQLite only).
   *
   * Returns rows AS STORED, not requester-first: its one caller pairs
   * adjacent intermediate hops and never reads the endpoint columns. Do not
   * use it for anything that does.
   */
  getAllTraceroutesSync(): DbTraceroute[] {
    const db = this.getSqliteDb();
    const { traceroutes } = this.tables;
    const rows = db
      .select()
      .from(traceroutes)
      .orderBy(traceroutes.timestamp)
      .all();
    return (rows as any[]).map((r) => {
      const n = this.normalizeBigInts(r) as any;
      if (n.channel === null) n.channel = undefined;
      if (n.packetId === null) n.packetId = undefined;
      if (n.routePositions === null) n.routePositions = undefined;
      if (n.sourceId === null) n.sourceId = undefined;
      return n as DbTraceroute;
    });
  }
}
