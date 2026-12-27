/**
 * AutoTraceroute Repository
 *
 * Handles auto-traceroute node list and log database operations.
 * Supports SQLite, PostgreSQL, and MySQL through Drizzle ORM.
 */
import { eq, asc, desc, and, or, isNull, isNotNull, gt, lt, ne, sql } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';
import { logger } from '../../utils/logger.js';

export interface AutoTracerouteNode {
  id?: number;
  nodeNum: number;
  enabled?: boolean;
  createdAt: number;
}

/**
 * How long attempt rows are kept. The log is the memory behind the backoff
 * (#4959), so it must outlast the longest ladder: from a 1 h expiry, 9 misses
 * in a row reach the 168 h ceiling, and 90 days hold 12 sends at that ceiling.
 */
export const AUTO_TRACEROUTE_LOG_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** A pending row this old counts as unanswered. */
const PENDING_TIMEOUT_MS = 5 * 60 * 1000;

/** What past automatic traceroutes on one source say about its targets. */
export interface AutoTracerouteHistory {
  /** nodeNum -> unanswered sends since that node last answered (absent = 0). */
  misses: Map<number, number>;
  /** Target of the newest automatic send, or null. */
  lastTarget: number | null;
}

export interface AutoTracerouteStats {
  sent24h: number;
  sent30d: number;
  answered30d: number;
  unanswered30d: number;
}

export class AutoTracerouteRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  // ============ AUTO-TRACEROUTE NODES ============

  /**
   * Get all auto-traceroute nodes.
   * When sourceId is provided, return only rows scoped to that source OR
   * legacy unscoped rows (sourceId IS NULL). When omitted, return everything.
   */
  async getAutoTracerouteNodes(sourceId?: string): Promise<number[]> {
    const { autoTracerouteNodes } = this.tables;
    const query = this.db
      .select({ nodeNum: autoTracerouteNodes.nodeNum })
      .from(autoTracerouteNodes);
    const results = sourceId
      ? await query
          .where(eq(autoTracerouteNodes.sourceId, sourceId))
          .orderBy(asc(autoTracerouteNodes.createdAt))
      : await query.orderBy(asc(autoTracerouteNodes.createdAt));
    return results.map((r: any) => Number(r.nodeNum));
  }

  /**
   * Set auto-traceroute nodes (replaces all existing entries for the given
   * source, or globally when sourceId is omitted). `nodeChannels` replaces the
   * per-node channel overrides (#6954); when omitted, a node that stays in the
   * list keeps the override it had.
   */
  async setAutoTracerouteNodes(nodeNums: number[], sourceId?: string, nodeChannels?: Record<number, number>): Promise<void> {
    const now = this.now();
    const { autoTracerouteNodes } = this.tables;
    const channels = nodeChannels ?? (sourceId ? await this.getAutoTracerouteNodeChannels(sourceId) : {});

    // Delete existing entries scoped to this source (or all when unscoped).
    if (sourceId) {
      await this.db
        .delete(autoTracerouteNodes)
        .where(eq(autoTracerouteNodes.sourceId, sourceId));
    } else {
      await this.db.delete(autoTracerouteNodes);
    }
    // Insert new entries
    for (const nodeNum of nodeNums) {
      await this.db
        .insert(autoTracerouteNodes)
        .values({ nodeNum, createdAt: now, sourceId: sourceId ?? null, channel: channels[nodeNum] ?? null });
    }
  }

  /** This source's per-node traceroute channel overrides, nodeNum → slot (#6954). */
  async getAutoTracerouteNodeChannels(sourceId: string): Promise<Record<number, number>> {
    const { autoTracerouteNodes } = this.tables;
    const rows = await this.db
      .select({ nodeNum: autoTracerouteNodes.nodeNum, channel: autoTracerouteNodes.channel })
      .from(autoTracerouteNodes)
      .where(and(eq(autoTracerouteNodes.sourceId, sourceId), isNotNull(autoTracerouteNodes.channel)));
    return Object.fromEntries(
      (rows as Array<{ nodeNum: number; channel: number }>).map((r) => [Number(r.nodeNum), Number(r.channel)]),
    );
  }

  /** Point this source's overrides at the new slots after its channels moved (#6954). */
  async remapAutoTracerouteNodeChannels(slotMap: ReadonlyMap<number, number>, sourceId: string): Promise<void> {
    const { autoTracerouteNodes } = this.tables;
    // Read first, then write per node, so a swap (2→3 and 3→2) cannot chain.
    for (const [nodeNum, channel] of Object.entries(await this.getAutoTracerouteNodeChannels(sourceId))) {
      const to = slotMap.get(channel);
      if (to === undefined || to === channel) continue;
      await this.db
        .update(autoTracerouteNodes)
        .set({ channel: to })
        .where(and(eq(autoTracerouteNodes.sourceId, sourceId), eq(autoTracerouteNodes.nodeNum, Number(nodeNum))));
    }
  }

  /**
   * Add a single auto-traceroute node.
   * Keeps branching: MySQL lacks onConflictDoNothing.
   */
  async addAutoTracerouteNode(nodeNum: number, sourceId?: string): Promise<void> {
    const now = this.now();
    const { autoTracerouteNodes } = this.tables;

    // Pre-check for the (nodeNum, sourceId) tuple. Needed because SQLite/MySQL
    // treat NULL as distinct in UNIQUE constraints, so insertIgnore would
    // allow duplicate unscoped rows.
    const whereClause = sourceId
      ? and(eq(autoTracerouteNodes.nodeNum, nodeNum), eq(autoTracerouteNodes.sourceId, sourceId))
      : and(eq(autoTracerouteNodes.nodeNum, nodeNum), isNull(autoTracerouteNodes.sourceId));
    const existing = await this.db
      .select({ id: autoTracerouteNodes.id })
      .from(autoTracerouteNodes)
      .where(whereClause)
      .limit(1);
    if (existing.length > 0) return;

    await this.insertIgnore(autoTracerouteNodes, {
      nodeNum,
      createdAt: now,
      sourceId: sourceId ?? null,
    });
  }

  /**
   * Remove a single auto-traceroute node
   */
  async removeAutoTracerouteNode(nodeNum: number, sourceId?: string): Promise<void> {
    const { autoTracerouteNodes } = this.tables;
    const where = sourceId
      ? and(
          eq(autoTracerouteNodes.nodeNum, nodeNum),
          eq(autoTracerouteNodes.sourceId, sourceId)
        )
      : eq(autoTracerouteNodes.nodeNum, nodeNum);
    await this.db.delete(autoTracerouteNodes).where(where);
  }

  // ============ auto_traceroute_log async methods (all backends) ============

  /**
   * Get the most recent auto-traceroute log rows (all backends).
   * Boolean success is returned (null preserved).
   */
  async getAutoTracerouteLog(limit: number = 10, sourceId?: string): Promise<Array<{
    id: number;
    timestamp: number;
    toNodeNum: number;
    toNodeName: string | null;
    success: boolean | null;
    reason: string | null;
    channel: number | null;
  }>> {
    try {
      const { autoTracerouteLog } = this.tables;
      const query = this.db
        .select({
          id: autoTracerouteLog.id,
          timestamp: autoTracerouteLog.timestamp,
          toNodeNum: autoTracerouteLog.toNodeNum,
          toNodeName: autoTracerouteLog.toNodeName,
          success: autoTracerouteLog.success,
          reason: autoTracerouteLog.reason,
          channel: autoTracerouteLog.channel,
        })
        .from(autoTracerouteLog);
      const scoped = sourceId !== undefined
        ? query.where(eq(autoTracerouteLog.sourceId, sourceId))
        : query;
      const rows = await scoped
        .orderBy(desc(autoTracerouteLog.timestamp))
        .limit(limit);
      return (rows as any[]).map((r: any) => ({
        id: Number(r.id),
        timestamp: Number(r.timestamp),
        toNodeNum: Number(r.toNodeNum),
        toNodeName: r.toNodeName ?? null,
        success: r.success === null || r.success === undefined ? null : Boolean(r.success),
        reason: r.reason ?? null,
        channel: r.channel == null ? null : Number(r.channel),
      }));
    } catch (error) {
      logger.error(`[AutoTracerouteRepository] Failed to get auto traceroute log: ${error}`);
      return [];
    }
  }

  /**
   * Insert an auto-traceroute attempt row and prune rows past the retention window.
   * Returns the inserted row id. Works for SQLite/Postgres/MySQL.
   */
  async logAutoTracerouteAttempt(toNodeNum: number, toNodeName: string | null, sourceId?: string, reason?: string | null, channel?: number | null): Promise<number> {
    try {
      const { autoTracerouteLog } = this.tables;
      const now = Date.now();
      const values: any = {
        timestamp: now,
        toNodeNum,
        toNodeName,
        success: null,
        createdAt: now,
        sourceId: sourceId ?? null,
        reason: reason ?? null,
        channel: channel ?? null,
      };

      let insertedId = 0;
      if (this.isPostgres()) {
        const result = await (this.db.insert(autoTracerouteLog).values(values) as any).returning({ id: autoTracerouteLog.id });
        insertedId = Number((result as any[])[0]?.id ?? 0);
      } else if (this.isMySQL()) {
        const result = await this.db.insert(autoTracerouteLog).values(values);
        insertedId = Number((result as any)?.[0]?.insertId ?? 0);
      } else {
        const result = await this.db.insert(autoTracerouteLog).values(values);
        insertedId = Number((result as any)?.lastInsertRowid ?? 0);
      }

      await this.db.delete(autoTracerouteLog).where(lt(autoTracerouteLog.timestamp, now - AUTO_TRACEROUTE_LOG_RETENTION_MS));

      return insertedId;
    } catch (error) {
      logger.error(`[AutoTracerouteRepository] Failed to log auto traceroute attempt: ${error}`);
      return 0;
    }
  }

  /**
   * Update the most recent pending auto-traceroute log row for a given
   * destination node across all backends.
   */
  async updateAutoTracerouteResultByNode(toNodeNum: number, success: boolean, sourceId?: string): Promise<void> {
    try {
      const { autoTracerouteLog } = this.tables;
      const rows = await this.db
        .select({ id: autoTracerouteLog.id })
        .from(autoTracerouteLog)
        .where(and(
          eq(autoTracerouteLog.toNodeNum, toNodeNum),
          isNull(autoTracerouteLog.success),
          sourceId !== undefined ? eq(autoTracerouteLog.sourceId, sourceId) : undefined,
        )!)
        .orderBy(desc(autoTracerouteLog.timestamp))
        .limit(1);
      if ((rows as any[]).length > 0) {
        const id = Number(((rows as any[])[0]).id);
        await this.db
          .update(autoTracerouteLog)
          .set({ success: success ? 1 : 0 } as any)
          .where(eq(autoTracerouteLog.id, id));
      }
    } catch (error) {
      logger.error(`[AutoTracerouteRepository] Failed to update auto traceroute result: ${error}`);
    }
  }

  /**
   * Mark every pending (success IS NULL) log row sent before `cutoff` as
   * failed (#6806). Bookkeeping only: it sends nothing. When `sourceId` is
   * given only that source's rows change. Returns the number of rows changed.
   */
  async failStaleAutoTraceroutes(cutoff: number, sourceId?: string): Promise<number> {
    try {
      const { autoTracerouteLog } = this.tables;
      const result = await this.db
        .update(autoTracerouteLog)
        .set({ success: 0 })
        .where(and(
          isNull(autoTracerouteLog.success),
          lt(autoTracerouteLog.timestamp, cutoff),
          sourceId !== undefined ? eq(autoTracerouteLog.sourceId, sourceId) : undefined,
        )!);
      return this.getAffectedRows(result);
    } catch (error) {
      logger.error(`[AutoTracerouteRepository] Failed to fail stale auto traceroutes: ${error}`);
      return 0;
    }
  }

  /** SQLite-only sync form of {@link failStaleAutoTraceroutes}. */
  failStaleAutoTraceroutesSync(cutoff: number, sourceId?: string): number {
    const db = this.getSqliteDb();
    const { autoTracerouteLog } = this.tables;
    const result = db
      .update(autoTracerouteLog)
      .set({ success: 0 })
      .where(and(
        isNull(autoTracerouteLog.success),
        lt(autoTracerouteLog.timestamp, cutoff),
        sourceId !== undefined ? eq(autoTracerouteLog.sourceId, sourceId) : undefined,
      )!)
      .run();
    return Number(result.changes);
  }

  /**
   * Count the sends each node on `sourceId` has left unanswered since it last
   * answered (#4959). An answer is a successful log row, or any stored route
   * between the node and our radio, so a manual trace or a reply that came
   * after the timeout or a restart also clears the count.
   *
   * Errors propagate: the caller must skip its send, not send without backoff.
   */
  async getAutoTracerouteHistory(sourceId: string, localNodeNum: number, now: number = Date.now()): Promise<AutoTracerouteHistory> {
    const { autoTracerouteLog, traceroutes } = this.tables;
    const log = await this.db
      .select({
        toNodeNum: autoTracerouteLog.toNodeNum,
        timestamp: autoTracerouteLog.timestamp,
        success: autoTracerouteLog.success,
      })
      .from(autoTracerouteLog)
      // Pruning runs only on insert, so bound the read as well.
      .where(and(
        eq(autoTracerouteLog.sourceId, sourceId),
        gt(autoTracerouteLog.timestamp, now - AUTO_TRACEROUTE_LOG_RETENTION_MS),
      ))
      .orderBy(desc(autoTracerouteLog.timestamp));
    if (log.length === 0) return { misses: new Map(), lastTarget: null };

    const answers = await this.db
      .select({
        fromNodeNum: traceroutes.fromNodeNum,
        toNodeNum: traceroutes.toNodeNum,
        timestamp: sql<number>`MAX(${traceroutes.timestamp})`,
      })
      .from(traceroutes)
      .where(and(
        eq(traceroutes.sourceId, sourceId),
        or(eq(traceroutes.fromNodeNum, localNodeNum), eq(traceroutes.toNodeNum, localNodeNum)),
        // Same test as `hasRouteData` (tracerouteSegments.ts).
        isNotNull(traceroutes.route), ne(traceroutes.route, 'null'), ne(traceroutes.route, ''),
      ))
      .groupBy(traceroutes.fromNodeNum, traceroutes.toNodeNum);

    const lastAnswer = new Map<number, number>();
    const noteAnswer = (nodeNum: number, at: number) => {
      if (at > (lastAnswer.get(nodeNum) ?? 0)) lastAnswer.set(nodeNum, at);
    };
    for (const r of answers) {
      const from = Number(r.fromNodeNum);
      noteAnswer(from === localNodeNum ? Number(r.toNodeNum) : from, Number(r.timestamp));
    }
    for (const r of log) {
      if (Number(r.success) === 1) noteAnswer(Number(r.toNodeNum), Number(r.timestamp));
    }

    const misses = new Map<number, number>();
    for (const r of log) {
      const nodeNum = Number(r.toNodeNum);
      const at = Number(r.timestamp);
      if (r.success === null && at > now - PENDING_TIMEOUT_MS) continue; // may still answer
      if (at > (lastAnswer.get(nodeNum) ?? 0)) misses.set(nodeNum, (misses.get(nodeNum) ?? 0) + 1);
    }
    return { misses, lastTarget: Number(log[0].toNodeNum) };
  }

  /** Automatic sends on `sourceId` after `since` (ms). Errors propagate. */
  async countAutoTraceroutesSince(sourceId: string, since: number): Promise<number> {
    const { autoTracerouteLog } = this.tables;
    const rows = await this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(autoTracerouteLog)
      .where(and(eq(autoTracerouteLog.sourceId, sourceId), gt(autoTracerouteLog.timestamp, since)));
    return Number(rows[0]?.count ?? 0);
  }

  /** Send counters for the settings screen. Rows still waiting count only as sent. */
  async getAutoTracerouteStats(sourceId: string, now: number = Date.now()): Promise<AutoTracerouteStats> {
    const { autoTracerouteLog } = this.tables;
    const DAY_MS = 24 * 60 * 60 * 1000;
    const rows = await this.db
      .select({ success: autoTracerouteLog.success, count: sql<number>`COUNT(*)` })
      .from(autoTracerouteLog)
      .where(and(eq(autoTracerouteLog.sourceId, sourceId), gt(autoTracerouteLog.timestamp, now - 30 * DAY_MS)))
      .groupBy(autoTracerouteLog.success);
    const byResult = (success: number | null) =>
      Number(rows.find((r: { success: number | null }) => (r.success === null ? null : Number(r.success)) === success)?.count ?? 0);
    const answered30d = byResult(1);
    const unanswered30d = byResult(0);
    return {
      sent24h: await this.countAutoTraceroutesSince(sourceId, now - DAY_MS),
      sent30d: answered30d + unanswered30d + byResult(null),
      answered30d,
      unanswered30d,
    };
  }

  // ============ auto_traceroute_nodes sync methods (SQLite only) ============



  // ============ auto_traceroute_log sync methods (SQLite only) ============

  /**
   * Synchronously insert an auto-traceroute attempt row and prune rows
   * past the retention window (SQLite only). Returns the inserted row id.
   */
  logAutoTracerouteAttemptSync(toNodeNum: number, toNodeName: string | null, sourceId?: string, reason?: string | null, channel?: number | null): number {
    const db = this.getSqliteDb();
    const { autoTracerouteLog } = this.tables;
    const now = Date.now();
    const result = db
      .insert(autoTracerouteLog)
      .values({
        timestamp: now,
        toNodeNum,
        toNodeName,
        success: null,
        createdAt: now,
        sourceId: sourceId ?? null,
        reason: reason ?? null,
        channel: channel ?? null,
      } as any)
      .run() as any;

    db.delete(autoTracerouteLog).where(lt(autoTracerouteLog.timestamp, now - AUTO_TRACEROUTE_LOG_RETENTION_MS)).run();

    return Number(result?.lastInsertRowid ?? 0);
  }


  /**
   * Synchronously update the most recent pending auto-traceroute log row for
   * a given destination node (SQLite only).
   */
  updateAutoTracerouteResultByNodeSync(toNodeNum: number, success: boolean, sourceId?: string): void {
    const db = this.getSqliteDb();
    const { autoTracerouteLog } = this.tables;
    const rows = db
      .select({ id: autoTracerouteLog.id })
      .from(autoTracerouteLog)
      .where(and(
        eq(autoTracerouteLog.toNodeNum, toNodeNum),
        isNull(autoTracerouteLog.success),
        sourceId !== undefined ? eq(autoTracerouteLog.sourceId, sourceId) : undefined,
      )!)
      .orderBy(desc(autoTracerouteLog.timestamp))
      .limit(1)
      .all();
    if (rows.length > 0) {
      const id = Number((rows[0] as any).id);
      db.update(autoTracerouteLog)
        .set({ success: success ? 1 : 0 } as any)
        .where(eq(autoTracerouteLog.id, id))
        .run();
    }
  }

  /**
   * Synchronously fetch the most recent auto-traceroute log rows (SQLite only).
   * Boolean success is returned (null preserved).
   */
  getAutoTracerouteLogSync(limit: number = 10, sourceId?: string): Array<{
    id: number;
    timestamp: number;
    toNodeNum: number;
    toNodeName: string | null;
    success: boolean | null;
    reason: string | null;
    channel: number | null;
  }> {
    const db = this.getSqliteDb();
    const { autoTracerouteLog } = this.tables;
    const query = db
      .select({
        id: autoTracerouteLog.id,
        timestamp: autoTracerouteLog.timestamp,
        toNodeNum: autoTracerouteLog.toNodeNum,
        toNodeName: autoTracerouteLog.toNodeName,
        success: autoTracerouteLog.success,
        reason: autoTracerouteLog.reason,
        channel: autoTracerouteLog.channel,
      })
      .from(autoTracerouteLog);
    const rows = (sourceId !== undefined
      ? query.where(eq(autoTracerouteLog.sourceId, sourceId))
      : query)
      .orderBy(desc(autoTracerouteLog.timestamp))
      .limit(limit)
      .all();
    return (rows as any[]).map((r: any) => ({
      id: Number(r.id),
      timestamp: Number(r.timestamp),
      toNodeNum: Number(r.toNodeNum),
      toNodeName: r.toNodeName ?? null,
      success: r.success === null || r.success === undefined ? null : r.success === 1,
      reason: r.reason ?? null,
      channel: r.channel == null ? null : Number(r.channel),
    }));
  }
}
