/**
 * Notifications Repository
 *
 * Handles all notification-related database operations including:
 * - Push subscriptions (CRUD)
 * - User notification preferences (CRUD)
 *
 * Supports SQLite, PostgreSQL, and MySQL through Drizzle ORM.
 */
import { eq, desc, sql, and, or, lte, isNull, isNotNull, ne, asc, inArray, type SQL } from 'drizzle-orm';
import {
  readMessagesSqlite,
} from '../schema/notifications.js';
import {
  messagesSqlite,
} from '../schema/messages.js';
import { BaseRepository, DrizzleDatabase, SourceScope } from './base.js';
import { DatabaseType, DbPushSubscription } from '../types.js';
import { logger } from '../../utils/logger.js';
import { defaultNotificationPreferences, MESH_PREFERENCES_SOURCE_ID } from '../../utils/notificationDefaults.js';

// Re-export for convenience
export type { DbPushSubscription } from '../types.js';

/** A single channel mute rule. muteUntil is Unix ms; null = indefinite. */
export interface MutedChannel {
  channelId: number;
  muteUntil: number | null;
  /** #6490: mention alerts still get through this mute. */
  allowMentions?: boolean;
}

/** A single DM mute rule. muteUntil is Unix ms; null = indefinite. */
export interface MutedDM {
  nodeUuid: string;
  muteUntil: number | null;
  /** #6490: mention alerts still get through this mute. */
  allowMentions?: boolean;
}

/**
 * Notification preferences data structure (database-agnostic)
 */
export interface NotificationPreferences {
  enableWebPush: boolean;
  enableApprise: boolean;
  enabledChannels: number[];
  enableDirectMessages: boolean;
  notifyOnEmoji: boolean;
  notifyOnMqtt: boolean;
  notifyOnNewNode: boolean;
  notifyOnTraceroute: boolean;
  notifyOnInactiveNode: boolean;
  notifyOnLowBattery: boolean;
  lowBatteryThreshold: number;
  /** Battery-voltage threshold (mV) for MeshCore nodes, which report voltage instead of a percentage. */
  lowBatteryVoltageThreshold: number;
  notifyOnServerEvents: boolean;
  /** Alert when a waypoint arrives from the mesh within `waypointRadiusKm` (#4750). */
  notifyOnWaypoint: boolean;
  notifyOnMention: boolean;
  notifyOnAutoTrace: boolean;
  notifyOnReply: boolean;
  waypointRadiusKm: number;
  /** Explicit centre for the radius. NULL on both means "this source's own node". */
  waypointCenterLat: number | null;
  waypointCenterLon: number | null;
  prefixWithNodeName: boolean;
  monitoredNodes: string[];
  whitelist: string[];
  blacklist: string[];
  appriseUrls: string[];
  mutedChannels: MutedChannel[];
  mutedDMs: MutedDM[];
  /**
   * Message-notification templates (#5593), `{{ token }}` syntax. NULL means
   * the built-in default. See src/utils/notificationTemplate.ts.
   */
  messageTitleTemplate: string | null;
  messageBodyTemplate: string | null;
  /** Message text length (#6278): Web Push / desktop and Apprise. NULL = the default of 100. */
  messageTextMaxPush: number | null;
  messageTextMaxApprise: number | null;
}

/**
 * Input for creating/updating push subscriptions
 */
export interface PushSubscriptionInput {
  userId?: number | null;
  /** Phase D: required — which source this subscription belongs to */
  sourceId: string;
  endpoint: string;
  p256dhKey: string;
  authKey: string;
  userAgent?: string | null;
}

/**
 * Repository for notification operations
 */
export class NotificationsRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  // ============ PUSH SUBSCRIPTIONS ============

  /**
   * Get all push subscriptions
   */
  async getAllSubscriptions(sourceId?: string): Promise<DbPushSubscription[]> {
    // Phase D: sourceId required at route layer; legacy callers may pass undefined to get all
    try {
      const { pushSubscriptions } = this.tables;
      const rows = sourceId
        ? await this.db
            .select()
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.sourceId, sourceId))
            .orderBy(desc(pushSubscriptions.createdAt))
        : await this.db
            .select()
            .from(pushSubscriptions)
            .orderBy(desc(pushSubscriptions.createdAt));
      return rows.map((row: any) => this.mapSubscriptionRow(row));
    } catch (error) {
      logger.error('Failed to get all subscriptions:', error);
      return [];
    }
  }

  /**
   * Get push subscriptions for a specific user
   */
  async getUserSubscriptions(userId: number | null | undefined, sourceId?: string): Promise<DbPushSubscription[]> {
    try {
      const { pushSubscriptions } = this.tables;
      const filters = [] as any[];
      if (userId) filters.push(eq(pushSubscriptions.userId, userId));
      if (sourceId) filters.push(eq(pushSubscriptions.sourceId, sourceId));
      const rows = filters.length > 0
        ? await this.db
            .select()
            .from(pushSubscriptions)
            .where(and(...filters))
            .orderBy(desc(pushSubscriptions.createdAt))
        : await this.db
            .select()
            .from(pushSubscriptions)
            .orderBy(desc(pushSubscriptions.createdAt));
      return rows.map((row: any) => this.mapSubscriptionRow(row));
    } catch (error) {
      logger.error('Failed to get user subscriptions:', error);
      return [];
    }
  }

  /**
   * Save a push subscription (insert or update by endpoint).
   * Keeps branching: MySQL uses onDuplicateKeyUpdate vs onConflictDoUpdate.
   */
  async saveSubscription(input: PushSubscriptionInput): Promise<void> {
    const now = this.now();
    const { pushSubscriptions } = this.tables;
    if (!input.sourceId) {
      throw new Error('saveSubscription requires sourceId');
    }
    const sourceId = input.sourceId;
    const values = {
      userId: input.userId ?? null,
      sourceId,
      endpoint: input.endpoint,
      p256dhKey: input.p256dhKey,
      authKey: input.authKey,
      userAgent: input.userAgent ?? null,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: now,
    };
    const setData = {
      userId: input.userId ?? null,
      sourceId,
      p256dhKey: input.p256dhKey,
      authKey: input.authKey,
      userAgent: input.userAgent ?? null,
      updatedAt: now,
      lastUsedAt: now,
    };

    await this.upsert(pushSubscriptions, values, [pushSubscriptions.userId, pushSubscriptions.endpoint, pushSubscriptions.sourceId], setData);
  }

  /**
   * Remove push subscription rows for an endpoint.
   *
   * One browser has ONE Web Push endpoint per origin, shared by every source
   * it subscribed on (#5493). With `sourceId`, only that source's row(s) go;
   * the endpoint stays live for the other sources. Without it, every row for
   * the endpoint goes: use that only when the endpoint itself is dead
   * (expired/invalid push service reply) or the user asked to leave all sources.
   */
  async removeSubscription(endpoint: string, sourceId?: string): Promise<void> {
    const { pushSubscriptions } = this.tables;
    const where = sourceId
      ? and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.sourceId, sourceId))
      : eq(pushSubscriptions.endpoint, endpoint);
    await this.db.delete(pushSubscriptions).where(where);
  }

  /**
   * Remove the one row for this endpoint, source and owner (null = anonymous).
   */
  async removeSubscriptionRow(endpoint: string, sourceId: string, userId: number | null): Promise<void> {
    const { pushSubscriptions } = this.tables;
    await this.db.delete(pushSubscriptions).where(and(
      eq(pushSubscriptions.endpoint, endpoint),
      eq(pushSubscriptions.sourceId, sourceId),
      userId === null ? isNull(pushSubscriptions.userId) : eq(pushSubscriptions.userId, userId),
    ));
  }

  /**
   * Every subscription row (one per user + source) for this endpoint.
   */
  async getSubscriptionsByEndpoint(endpoint: string): Promise<DbPushSubscription[]> {
    const { pushSubscriptions } = this.tables;
    const rows = await this.db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint));
    return (rows as Record<string, unknown>[]).map(row => this.mapSubscriptionRow(row));
  }

  /**
   * Distinct sourceIds that hold a push subscription row for this endpoint.
   */
  async getSubscriptionSourceIds(endpoint: string): Promise<string[]> {
    const { pushSubscriptions } = this.tables;
    const rows = await this.db
      .selectDistinct({ sourceId: pushSubscriptions.sourceId })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint));
    return (rows as Array<{ sourceId: string | null }>)
      .map(row => row.sourceId)
      .filter((id): id is string => typeof id === 'string');
  }

  /**
   * Update the last_used_at timestamp for a subscription
   */
  async updateSubscriptionLastUsed(endpoint: string): Promise<void> {
    const now = this.now();
    const { pushSubscriptions } = this.tables;
    await this.db
      .update(pushSubscriptions)
      .set({ lastUsedAt: now })
      .where(eq(pushSubscriptions.endpoint, endpoint));
  }

  // ============ USER NOTIFICATION PREFERENCES ============

  /**
   * Read ONE preferences row: the row for exactly (userId, sourceId).
   *
   * `sourceId` omitted or '' reads the user's unsourced '' row and nothing
   * else. It used to drop the source filter and return the user's first row of
   * ANY source, so a caller with no source in hand (and the #4020 fallback
   * built on top of it) was answered with another source's channel numbers,
   * keyword lists and toggles. A missing row is `null`; the caller decides what
   * that means (see `resolveNotificationPreferencesAsync`).
   *
   * Errors are logged and read as "no row" unless `opts.rethrow` is set — a
   * read-modify-write caller must pass it, or a failed read would look like a
   * missing row and the write would replace the user's settings with defaults.
   */
  async getUserPreferences(
    userId: number,
    sourceId?: string,
    opts?: { rethrow?: boolean },
  ): Promise<NotificationPreferences | null> {
    if (!Number.isInteger(userId) || userId <= 0) {
      logger.error(`Invalid userId: ${userId}`);
      return null;
    }

    try {
      const { userNotificationPreferences } = this.tables;
      const rows = await this.db
        .select()
        .from(userNotificationPreferences)
        .where(and(
          eq(userNotificationPreferences.userId, userId),
          eq(userNotificationPreferences.sourceId, sourceId ?? ''),
        ))
        .limit(1);

      if (rows.length === 0) {
        return null;
      }

      return this.mapPreferencesRow(rows[0]);
    } catch (error) {
      logger.error(`Failed to get preferences for user ${userId}:`, error);
      if (opts?.rethrow) throw error;
      return null;
    }
  }

  /**
   * Save notification preferences for a user (insert or update).
   * Keeps branching: MySQL uses onDuplicateKeyUpdate, SQLite lacks notifyOnChannelMessage column.
   */
  async saveUserPreferences(
    userId: number,
    prefs: NotificationPreferences,
    sourceId?: string,
    /** Mesh-wide row only (#5729): mark it saved, and/or set its push source list. */
    meshOpts?: { meshDefaultsSaved?: boolean; pushSourceIds?: string[] | null },
  ): Promise<boolean> {
    if (!Number.isInteger(userId) || userId <= 0) {
      logger.error(`Invalid userId: ${userId}`);
      return false;
    }

    const now = this.now();
    const { userNotificationPreferences } = this.tables;
    const effectiveSourceId = sourceId ?? '';

    const setData = {
      notifyOnMessage: prefs.enableWebPush,
      notifyOnDirectMessage: prefs.enableDirectMessages,
      notifyOnEmoji: prefs.notifyOnEmoji,
      notifyOnNewNode: prefs.notifyOnNewNode,
      notifyOnTraceroute: prefs.notifyOnTraceroute,
      notifyOnInactiveNode: prefs.notifyOnInactiveNode,
      notifyOnLowBattery: prefs.notifyOnLowBattery,
      lowBatteryThreshold: prefs.lowBatteryThreshold,
      lowBatteryVoltageThreshold: prefs.lowBatteryVoltageThreshold,
      notifyOnServerEvents: prefs.notifyOnServerEvents,
      notifyOnWaypoint: prefs.notifyOnWaypoint,
      notifyOnMention: prefs.notifyOnMention,
      notifyOnAutoTrace: prefs.notifyOnAutoTrace,
      notifyOnReply: prefs.notifyOnReply,
      waypointRadiusKm: prefs.waypointRadiusKm,
      waypointCenterLat: prefs.waypointCenterLat,
      waypointCenterLon: prefs.waypointCenterLon,
      prefixWithNodeName: prefs.prefixWithNodeName,
      appriseEnabled: prefs.enableApprise,
      appriseUrls: JSON.stringify(prefs.appriseUrls),
      enabledChannels: JSON.stringify(prefs.enabledChannels),
      monitoredNodes: JSON.stringify(prefs.monitoredNodes),
      whitelist: JSON.stringify(prefs.whitelist),
      blacklist: JSON.stringify(prefs.blacklist),
      notifyOnMqtt: prefs.notifyOnMqtt,
      mutedChannels: JSON.stringify(prefs.mutedChannels ?? []),
      mutedDMs: JSON.stringify(prefs.mutedDMs ?? []),
      messageTitleTemplate: prefs.messageTitleTemplate ?? null,
      messageBodyTemplate: prefs.messageBodyTemplate ?? null,
      messageTextMaxPush: prefs.messageTextMaxPush ?? null,
      messageTextMaxApprise: prefs.messageTextMaxApprise ?? null,
      ...(meshOpts?.meshDefaultsSaved !== undefined ? { meshDefaultsSaved: meshOpts.meshDefaultsSaved } : {}),
      ...(meshOpts?.pushSourceIds !== undefined
        ? { pushSourceIds: meshOpts.pushSourceIds === null ? null : JSON.stringify(meshOpts.pushSourceIds) }
        : {}),
      updatedAt: now,
    };

    try {
      if (this.isSQLite()) {
        // SQLite doesn't have notifyOnChannelMessage column.
        // Use SELECT + UPDATE/INSERT instead of onConflictDoUpdate to avoid
        // failures if a residual single-column unique on user_id is present
        // (migration 079 cleans it up, but this path is safe regardless).
        const db = this.getSqliteDb();
        const existing = await db
          .select({ id: userNotificationPreferences.id })
          .from(userNotificationPreferences)
          .where(and(
            eq(userNotificationPreferences.userId, userId),
            eq(userNotificationPreferences.sourceId, effectiveSourceId)
          ))
          .limit(1);

        if (existing.length > 0) {
          await db
            .update(userNotificationPreferences)
            .set(setData)
            .where(and(
              eq(userNotificationPreferences.userId, userId),
              eq(userNotificationPreferences.sourceId, effectiveSourceId)
            ));
        } else {
          await db
            .insert(userNotificationPreferences)
            .values({
              userId,
              sourceId: effectiveSourceId,
              ...setData,
              createdAt: now,
            });
        }
      } else if (this.isMySQL()) {
        const db = this.getMysqlDb();
        await db
          .insert(userNotificationPreferences)
          .values({
            userId,
            sourceId: effectiveSourceId,
            notifyOnChannelMessage: false,
            ...setData,
            createdAt: now,
          })
          .onDuplicateKeyUpdate({ set: setData });
      } else {
        // PostgreSQL
        await (this.db as any)
          .insert(userNotificationPreferences)
          .values({
            userId,
            sourceId: effectiveSourceId,
            notifyOnChannelMessage: false,
            ...setData,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [userNotificationPreferences.userId, userNotificationPreferences.sourceId],
            set: setData,
          });
      }
      return true;
    } catch (error) {
      logger.error(`Failed to save preferences for user ${userId}:`, error);
      return false;
    }
  }

  /**
   * The user's mesh-wide row (#5729), or null when there is none.
   *
   * `saved` is false for a row that only holds `pushSourceIds` (made by
   * migration 235 or by a push subscription): its preference columns are then
   * not the user's choice and must be ignored. `pushSourceIds` null means
   * "every source the user can read".
   */
  async getMeshPreferences(
    userId: number,
    opts?: { rethrow?: boolean },
  ): Promise<{ prefs: NotificationPreferences; saved: boolean; pushSourceIds: string[] | null } | null> {
    if (!Number.isInteger(userId) || userId <= 0) return null;
    try {
      const { userNotificationPreferences: t } = this.tables;
      const rows = await this.db
        .select()
        .from(t)
        .where(and(eq(t.userId, userId), eq(t.sourceId, MESH_PREFERENCES_SOURCE_ID)))
        .limit(1);
      if (rows.length === 0) return null;
      const row = rows[0] as Record<string, unknown>;
      return {
        prefs: this.mapPreferencesRow(row),
        saved: Boolean(row.meshDefaultsSaved),
        pushSourceIds: parsePushSourceIds(row.pushSourceIds),
      };
    } catch (error) {
      logger.error(`Failed to get mesh-wide preferences for user ${userId}:`, error);
      if (opts?.rethrow) throw error;
      return null;
    }
  }

  /**
   * Set the mesh-wide row's push source list without touching anything else.
   * With no row yet, writes one that holds only the list (`meshDefaultsSaved`
   * false, every opt-in switch off), so a raw "who has X on" query never
   * counts it.
   */
  async setPushSourceIds(userId: number, pushSourceIds: string[] | null): Promise<void> {
    const { userNotificationPreferences: t } = this.tables;
    const now = this.now();
    const value = pushSourceIds === null ? null : JSON.stringify([...new Set(pushSourceIds)].sort());
    const existing = await this.db
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.userId, userId), eq(t.sourceId, MESH_PREFERENCES_SOURCE_ID)))
      .limit(1);
    if (existing.length > 0) {
      await this.db
        .update(t)
        .set({ pushSourceIds: value, updatedAt: now })
        .where(and(eq(t.userId, userId), eq(t.sourceId, MESH_PREFERENCES_SOURCE_ID)));
      return;
    }
    // The active-schema union does not type `insert` across dialects; the
    // values are plain columns every backend has.
    const db = this.db as unknown as { insert: (table: unknown) => { values: (v: Record<string, unknown>) => Promise<unknown> } };
    await db.insert(t).values({
      userId,
      sourceId: MESH_PREFERENCES_SOURCE_ID,
      notifyOnMessage: false,
      notifyOnDirectMessage: false,
      appriseEnabled: false,
      notifyOnNewNode: false,
      notifyOnTraceroute: false,
      notifyOnInactiveNode: false,
      notifyOnLowBattery: false,
      notifyOnWaypoint: false,
      ...(this.isSQLite() ? {} : { notifyOnChannelMessage: false }),
      pushSourceIds: value,
      meshDefaultsSaved: false,
      createdAt: now,
      updatedAt: now,
    });
  }

  /**
   * Delete the user's row for one source: the source falls back to the
   * mesh-wide default (#5729). Returns true when a row was removed.
   */
  async deleteUserPreferences(userId: number, sourceId: string): Promise<boolean> {
    const { userNotificationPreferences: t } = this.tables;
    const existing = await this.db
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.userId, userId), eq(t.sourceId, sourceId)))
      .limit(1);
    if (existing.length === 0) return false;
    await this.db.delete(t).where(and(eq(t.userId, userId), eq(t.sourceId, sourceId)));
    return true;
  }

  /** The source ids (real sources only) this user has an override row for. */
  async getOverrideSourceIds(userId: number): Promise<string[]> {
    const { userNotificationPreferences: t } = this.tables;
    const rows = await this.db
      .select({ sourceId: t.sourceId })
      .from(t)
      .where(eq(t.userId, userId));
    return (rows as Array<{ sourceId: string }>)
      .map(r => r.sourceId)
      .filter(id => id !== '' && id !== MESH_PREFERENCES_SOURCE_ID);
  }

  /**
   * Get users who have a specific notification service enabled
   */
  async getUsersWithServiceEnabled(service: 'web_push' | 'apprise'): Promise<number[]> {
    try {
      const { userNotificationPreferences } = this.tables;
      const column = service === 'web_push'
        ? userNotificationPreferences.notifyOnMessage
        : userNotificationPreferences.appriseEnabled;

      const rows = await this.db
        .select({ userId: userNotificationPreferences.userId })
        .from(userNotificationPreferences)
        .where(eq(column, true));

      // Dedup: a user with prefs rows for multiple sources would appear N times
      // and produce N duplicate notifications during preference broadcasts.
      const ids = rows.map((row: any) => row.userId as number);
      return Array.from(new Set<number>(ids));
    } catch (error) {
      logger.debug('No user_notification_preferences table yet, returning empty array');
      return [];
    }
  }

  /**
   * Get users who have Apprise enabled (specific helper for AppriseNotificationService)
   */
  async getUsersWithAppriseEnabled(): Promise<number[]> {
    return this.getUsersWithServiceEnabled('apprise');
  }

  /**
   * Count the entries in a JSON-array column without ever returning the
   * contents (used for appriseUrlCount — diagnostics must never leak URLs).
   */
  private countJsonArray(value: string | null | undefined): number {
    if (!value) return 0;
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Get users who have inactive node notifications enabled and at least one notification channel active.
   *
   * #4020 fix: a user's flag/monitored-nodes/channel-config can live on DIFFERENT
   * per-(userId, sourceId) rows (e.g. the flag was saved on the '' row before a
   * source existed, then monitored nodes got saved on a per-source row). Returning
   * only the first matching row silently dropped the other rows' data, so the
   * gate/collect/deliver pipeline stages could each resolve a different row and
   * never agree on "this user should be notified". This now returns ALL rows
   * (across all sources) for any user with at least one flagged row, ordered by
   * (userId, sourceId) so callers can group per user and merge across rows.
   */
  async getUsersWithInactiveNodeNotifications(): Promise<Array<{
    userId: number;
    sourceId: string;
    notifyOnInactiveNode: boolean;
    notifyOnMessage: boolean;
    appriseEnabled: boolean;
    monitoredNodes: string | null;
    appriseUrlCount: number;
  }>> {
    try {
      const { userNotificationPreferences: t } = this.tables;
      const flaggedRows = await this.db
        .select({ userId: t.userId })
        .from(t)
        .where(eq(t.notifyOnInactiveNode, true));
      const flaggedUserIds = Array.from(new Set<number>(flaggedRows.map((r: { userId: number }) => Number(r.userId))));
      if (flaggedUserIds.length === 0) return [];

      const rows = await this.db
        .select({
          userId: t.userId,
          sourceId: t.sourceId,
          meshDefaultsSaved: t.meshDefaultsSaved,
          notifyOnInactiveNode: t.notifyOnInactiveNode,
          notifyOnMessage: t.notifyOnMessage,
          appriseEnabled: t.appriseEnabled,
          monitoredNodes: t.monitoredNodes,
          appriseUrls: t.appriseUrls,
        })
        .from(t)
        .where(inArray(t.userId, flaggedUserIds))
        .orderBy(asc(t.userId), asc(t.sourceId));

      return rows.filter(isLiveRow).map((r: {
        userId: number;
        sourceId: string;
        notifyOnInactiveNode: boolean | number | null;
        notifyOnMessage: boolean | number | null;
        appriseEnabled: boolean | number | null;
        monitoredNodes: string | null;
        appriseUrls: string | null;
      }) => ({
        userId: Number(r.userId),
        sourceId: r.sourceId,
        notifyOnInactiveNode: Boolean(r.notifyOnInactiveNode),
        notifyOnMessage: Boolean(r.notifyOnMessage),
        appriseEnabled: Boolean(r.appriseEnabled),
        monitoredNodes: r.monitoredNodes,
        appriseUrlCount: this.countJsonArray(r.appriseUrls),
      }));
    } catch (error) {
      logger.debug('Failed to query users with inactive node notifications:', error);
      return [];
    }
  }

  /**
   * Preference rows for every user who has waypoint alerts enabled on at least
   * one row (#4750).
   *
   * Returns ALL of that user's rows. The caller (`resolveUserSettings`) keeps
   * only the row saved for the waypoint's own source: waypoint alerts are a
   * per-source switch and one source never borrows another's.
   */
  async getUsersWithWaypointNotifications(): Promise<Array<{
    userId: number;
    sourceId: string;
    notifyOnWaypoint: boolean;
    waypointRadiusKm: number | null;
    waypointCenterLat: number | null;
    waypointCenterLon: number | null;
  }>> {
    try {
      const { userNotificationPreferences: t } = this.tables;
      const flaggedRows = await this.db
        .select({ userId: t.userId })
        .from(t)
        .where(eq(t.notifyOnWaypoint, true));
      const flaggedUserIds = Array.from(new Set<number>(flaggedRows.map((r: { userId: number }) => Number(r.userId))));
      if (flaggedUserIds.length === 0) return [];

      const rows = await this.db
        .select({
          userId: t.userId,
          sourceId: t.sourceId,
          meshDefaultsSaved: t.meshDefaultsSaved,
          notifyOnWaypoint: t.notifyOnWaypoint,
          waypointRadiusKm: t.waypointRadiusKm,
          waypointCenterLat: t.waypointCenterLat,
          waypointCenterLon: t.waypointCenterLon,
        })
        .from(t)
        .where(inArray(t.userId, flaggedUserIds))
        .orderBy(asc(t.userId), asc(t.sourceId));

      return rows.filter(isLiveRow).map((r: {
        userId: number;
        sourceId: string;
        notifyOnWaypoint: boolean | number | null;
        waypointRadiusKm: number | null;
        waypointCenterLat: number | null;
        waypointCenterLon: number | null;
      }) => ({
        userId: Number(r.userId),
        sourceId: r.sourceId,
        notifyOnWaypoint: Boolean(r.notifyOnWaypoint),
        waypointRadiusKm: r.waypointRadiusKm != null ? Number(r.waypointRadiusKm) : null,
        waypointCenterLat: r.waypointCenterLat != null ? Number(r.waypointCenterLat) : null,
        waypointCenterLon: r.waypointCenterLon != null ? Number(r.waypointCenterLon) : null,
      }));
    } catch (error) {
      // `error`, not `debug` like the two siblings below. This read fails OPEN
      // — an unreadable preferences table means nobody is alerted — which is
      // the safe direction but an invisible one: at debug level an operator
      // asking "why did my waypoint alerts stop?" has nothing to find. A
      // broken preferences table is not a steady state, so the volume is not
      // a concern (review, #5228).
      logger.error('Failed to query users with waypoint notifications, no alerts will be sent:', error);
      return [];
    }
  }

  /**
   * Get users who have low-battery notifications enabled and at least one notification channel active.
   *
   * #4020 fix: see getUsersWithInactiveNodeNotifications above — the same
   * split-row defect applied here. Returns ALL rows for any user with at
   * least one flagged row (ordered by userId, sourceId ASC) instead of a
   * single arbitrary row, so callers can resolve eligibility/thresholds/
   * channel per-concern across the full row set.
   */
  async getUsersWithLowBatteryNotifications(): Promise<Array<{
    userId: number;
    sourceId: string;
    notifyOnLowBattery: boolean;
    notifyOnMessage: boolean;
    appriseEnabled: boolean;
    monitoredNodes: string | null;
    lowBatteryThreshold: number | null;
    lowBatteryVoltageThreshold: number | null;
    appriseUrlCount: number;
  }>> {
    try {
      const { userNotificationPreferences: t } = this.tables;
      const flaggedRows = await this.db
        .select({ userId: t.userId })
        .from(t)
        .where(eq(t.notifyOnLowBattery, true));
      const flaggedUserIds = Array.from(new Set<number>(flaggedRows.map((r: { userId: number }) => Number(r.userId))));
      if (flaggedUserIds.length === 0) return [];

      const rows = await this.db
        .select({
          userId: t.userId,
          sourceId: t.sourceId,
          meshDefaultsSaved: t.meshDefaultsSaved,
          notifyOnLowBattery: t.notifyOnLowBattery,
          notifyOnMessage: t.notifyOnMessage,
          appriseEnabled: t.appriseEnabled,
          monitoredNodes: t.monitoredNodes,
          lowBatteryThreshold: t.lowBatteryThreshold,
          lowBatteryVoltageThreshold: t.lowBatteryVoltageThreshold,
          appriseUrls: t.appriseUrls,
        })
        .from(t)
        .where(inArray(t.userId, flaggedUserIds))
        .orderBy(asc(t.userId), asc(t.sourceId));

      return rows.filter(isLiveRow).map((r: {
        userId: number;
        sourceId: string;
        notifyOnLowBattery: boolean | number | null;
        notifyOnMessage: boolean | number | null;
        appriseEnabled: boolean | number | null;
        monitoredNodes: string | null;
        lowBatteryThreshold: number | null;
        lowBatteryVoltageThreshold: number | null;
        appriseUrls: string | null;
      }) => ({
        userId: Number(r.userId),
        sourceId: r.sourceId,
        notifyOnLowBattery: Boolean(r.notifyOnLowBattery),
        notifyOnMessage: Boolean(r.notifyOnMessage),
        appriseEnabled: Boolean(r.appriseEnabled),
        monitoredNodes: r.monitoredNodes,
        lowBatteryThreshold: r.lowBatteryThreshold != null ? Number(r.lowBatteryThreshold) : null,
        lowBatteryVoltageThreshold: r.lowBatteryVoltageThreshold != null ? Number(r.lowBatteryVoltageThreshold) : null,
        appriseUrlCount: this.countJsonArray(r.appriseUrls),
      }));
    } catch (error) {
      logger.debug('Failed to query users with low battery notifications:', error);
      return [];
    }
  }

  /**
   * Get every (sourceId, preferences) row for a single user, ordered by
   * sourceId ASC (so the '' / default-source row — if present — sorts first,
   * followed by per-source rows in id order). Used by the targeted alert
   * pipeline (low-battery, inactive-node) and by Apprise/push delivery to
   * resolve "does this user have a usable row anywhere" without picking an
   * arbitrary single row (#4020).
   */
  async getUserPreferenceRows(userId: number): Promise<Array<{ sourceId: string; prefs: NotificationPreferences }>> {
    if (!Number.isInteger(userId) || userId <= 0) {
      logger.error(`Invalid userId: ${userId}`);
      return [];
    }
    try {
      const { userNotificationPreferences: t } = this.tables;
      const rows = await this.db
        .select()
        .from(t)
        .where(eq(t.userId, userId))
        .orderBy(asc(t.sourceId));
      return (rows as Array<Record<string, unknown>>)
        .filter(row => isLiveRow(row as { sourceId: string; meshDefaultsSaved?: unknown }))
        .map((row: Record<string, unknown>) => ({ sourceId: row.sourceId as string, prefs: this.mapPreferencesRow(row) }));
    } catch (error) {
      logger.error(`Failed to get preference rows for user ${userId}:`, error);
      return [];
    }
  }

  /**
   * Distinct userIds that have at least one notification-preferences row of
   * any kind, ordered ascending. Used only for the zero-eligible-users
   * diagnostic dump (so we can show what every known user's rows look like
   * when a check cycle finds nobody currently eligible) — not part of the
   * delivery path itself.
   */
  async getAllPreferenceUserIds(): Promise<number[]> {
    try {
      const { userNotificationPreferences: t } = this.tables;
      const rows = await this.db
        .selectDistinct({ userId: t.userId })
        .from(t)
        .orderBy(asc(t.userId));
      return rows.map((r: { userId: number }) => Number(r.userId));
    } catch (error) {
      logger.debug('Failed to query distinct preference userIds:', error);
      return [];
    }
  }

  // ============ READ MESSAGE TRACKING ============

  /**
   * Mark channel messages as read for a user.
   * Keeps branching: raw SQL with INSERT...SELECT, different conflict handling per dialect.
   */
  async markChannelMessagesAsRead(
    channelId: number,
    userId: number | null,
    beforeTimestamp?: number,
    sourceId?: string
  ): Promise<number> {
    const now = this.now();
    const effectiveUserId = userId ?? 0;

    try {
      if (this.isSQLite()) {
        const db = this.getSqliteDb();
        // Get message IDs for the channel, scoped to a source when provided so
        // marking a slot read on one source doesn't bleed across sources that
        // share the same slot number (#3712).
        const baseFilters = [
          eq(messagesSqlite.channel, channelId),
          eq(messagesSqlite.portnum, 1),
        ];
        if (sourceId) baseFilters.push(eq(messagesSqlite.sourceId, sourceId));
        let query = db
          .select({ id: messagesSqlite.id })
          .from(messagesSqlite)
          .where(and(...baseFilters));

        if (beforeTimestamp !== undefined) {
          query = db
            .select({ id: messagesSqlite.id })
            .from(messagesSqlite)
            .where(and(...baseFilters, lte(messagesSqlite.timestamp, beforeTimestamp)));
        }

        const messages = await query;
        if (messages.length === 0) return 0;

        // Insert read records (ignoring conflicts)
        let inserted = 0;
        for (const msg of messages) {
          try {
            // Count real inserts only: a row this user already has is not
            // newly marked (matches PG/MySQL rowCount).
            const result = await db.insert(readMessagesSqlite).values({
              userId: effectiveUserId,
              messageId: msg.id,
              readAt: now,
            }).onConflictDoNothing();
            inserted += result.changes;
          } catch {
            // Ignore duplicates
          }
        }
        return inserted;
      } else if (this.isPostgres()) {
        const db = this.getPostgresDb();
        // Use INSERT...SELECT with WHERE NOT EXISTS to avoid duplicates
        // (ON CONFLICT requires a unique constraint which may not exist on all installs)
        // Source scope (#3712): when provided, restrict to messages owned by
        // this source so shared slot numbers don't bleed across sources.
        const pgSourceFilter = sourceId
          ? sql` AND m.${this.col('sourceId')} = ${sourceId}`
          : sql``;
        let result;
        if (beforeTimestamp !== undefined) {
          result = await db.execute(sql`
            INSERT INTO read_messages (${this.col('messageId')}, ${this.col('userId')}, ${this.col('readAt')})
            SELECT m.id, ${effectiveUserId}, ${now} FROM messages m
            WHERE m.channel = ${channelId}
              AND m.portnum = 1
              AND m.timestamp <= ${beforeTimestamp}${pgSourceFilter}
              AND NOT EXISTS (
                SELECT 1 FROM read_messages rm
                WHERE rm.${this.col('messageId')} = m.id AND rm.${this.col('userId')} = ${effectiveUserId}
              )
          `);
        } else {
          result = await db.execute(sql`
            INSERT INTO read_messages (${this.col('messageId')}, ${this.col('userId')}, ${this.col('readAt')})
            SELECT m.id, ${effectiveUserId}, ${now} FROM messages m
            WHERE m.channel = ${channelId}
              AND m.portnum = 1${pgSourceFilter}
              AND NOT EXISTS (
                SELECT 1 FROM read_messages rm
                WHERE rm.${this.col('messageId')} = m.id AND rm.${this.col('userId')} = ${effectiveUserId}
              )
          `);
        }
        return Number(result.rowCount ?? 0);
      } else {
        // MySQL
        const db = this.getMysqlDb();
        // Source scope (#3712): restrict to this source's messages when given.
        const mysqlSourceFilter = sourceId
          ? sql` AND sourceId = ${sourceId}`
          : sql``;
        // MySQL uses INSERT IGNORE for upsert behavior
        if (beforeTimestamp !== undefined) {
          const [result] = await db.execute(sql`
            INSERT IGNORE INTO read_messages (messageId, userId, readAt)
            SELECT id, ${effectiveUserId}, ${now} FROM messages
            WHERE channel = ${channelId}
              AND portnum = 1
              AND timestamp <= ${beforeTimestamp}${mysqlSourceFilter}
          `);
          return Number((result as any).affectedRows ?? 0);
        } else {
          const [result] = await db.execute(sql`
            INSERT IGNORE INTO read_messages (messageId, userId, readAt)
            SELECT id, ${effectiveUserId}, ${now} FROM messages
            WHERE channel = ${channelId}
              AND portnum = 1${mysqlSourceFilter}
          `);
          return Number((result as any).affectedRows ?? 0);
        }
      }
    } catch (error) {
      logger.error(`Failed to mark channel ${channelId} messages as read:`, error);
      return 0;
    }
  }

  /**
   * Mark DM messages as read between two nodes for a user.
   * Keeps branching: raw SQL with INSERT...SELECT, different conflict handling per dialect.
   */
  async markDMMessagesAsRead(
    localNodeId: string,
    remoteNodeId: string,
    userId: number | null,
    beforeTimestamp?: number,
    sourceId?: string
  ): Promise<number> {
    const now = this.now();
    const effectiveUserId = userId ?? 0;
    // Source scope (#6365): the same local/peer pair can exist on two sources
    // (one node reached over two links). With a sourceId, only that source's
    // copy is marked; without one, every source's (legacy callers).

    try {
      if (this.isSQLite()) {
        const db = this.getSqliteDb();
        // Get message IDs for the DM conversation
        const baseCondition = and(
          or(
            and(
              eq(messagesSqlite.fromNodeId, localNodeId),
              eq(messagesSqlite.toNodeId, remoteNodeId)
            ),
            and(
              eq(messagesSqlite.fromNodeId, remoteNodeId),
              eq(messagesSqlite.toNodeId, localNodeId)
            )
          ),
          eq(messagesSqlite.portnum, 1),
          eq(messagesSqlite.channel, -1),
          sourceId ? this.withSourceScope(messagesSqlite, sourceId) : undefined
        );

        let query = db
          .select({ id: messagesSqlite.id })
          .from(messagesSqlite)
          .where(baseCondition);

        if (beforeTimestamp !== undefined) {
          query = db
            .select({ id: messagesSqlite.id })
            .from(messagesSqlite)
            .where(
              and(
                baseCondition,
                lte(messagesSqlite.timestamp, beforeTimestamp)
              )
            );
        }

        const messages = await query;
        if (messages.length === 0) return 0;

        // Insert read records
        let inserted = 0;
        for (const msg of messages) {
          try {
            // Count real inserts only: a row this user already has is not
            // newly marked (matches PG/MySQL rowCount).
            const result = await db.insert(readMessagesSqlite).values({
              userId: effectiveUserId,
              messageId: msg.id,
              readAt: now,
            }).onConflictDoNothing();
            inserted += result.changes;
          } catch {
            // Ignore duplicates
          }
        }
        return inserted;
      } else if (this.isPostgres()) {
        const db = this.getPostgresDb();
        const pgSourceFilter = sourceId
          ? sql` AND m.${this.col('sourceId')} = ${sourceId}`
          : sql``;
        let result;
        if (beforeTimestamp !== undefined) {
          result = await db.execute(sql`
            INSERT INTO read_messages (${this.col('messageId')}, ${this.col('userId')}, ${this.col('readAt')})
            SELECT m.id, ${effectiveUserId}, ${now} FROM messages m
            WHERE ((m.${this.col('fromNodeId')} = ${localNodeId} AND m.${this.col('toNodeId')} = ${remoteNodeId})
                OR (m.${this.col('fromNodeId')} = ${remoteNodeId} AND m.${this.col('toNodeId')} = ${localNodeId}))
              AND m.portnum = 1
              AND m.channel = -1
              AND m.timestamp <= ${beforeTimestamp}${pgSourceFilter}
              AND NOT EXISTS (
                SELECT 1 FROM read_messages rm
                WHERE rm.${this.col('messageId')} = m.id AND rm.${this.col('userId')} = ${effectiveUserId}
              )
          `);
        } else {
          result = await db.execute(sql`
            INSERT INTO read_messages (${this.col('messageId')}, ${this.col('userId')}, ${this.col('readAt')})
            SELECT m.id, ${effectiveUserId}, ${now} FROM messages m
            WHERE ((m.${this.col('fromNodeId')} = ${localNodeId} AND m.${this.col('toNodeId')} = ${remoteNodeId})
                OR (m.${this.col('fromNodeId')} = ${remoteNodeId} AND m.${this.col('toNodeId')} = ${localNodeId}))
              AND m.portnum = 1
              AND m.channel = -1${pgSourceFilter}
              AND NOT EXISTS (
                SELECT 1 FROM read_messages rm
                WHERE rm.${this.col('messageId')} = m.id AND rm.${this.col('userId')} = ${effectiveUserId}
              )
          `);
        }
        return Number(result.rowCount ?? 0);
      } else {
        // MySQL
        const db = this.getMysqlDb();
        const mysqlSourceFilter = sourceId
          ? sql` AND sourceId = ${sourceId}`
          : sql``;
        if (beforeTimestamp !== undefined) {
          const [result] = await db.execute(sql`
            INSERT IGNORE INTO read_messages (messageId, userId, readAt)
            SELECT id, ${effectiveUserId}, ${now} FROM messages
            WHERE ((fromNodeId = ${localNodeId} AND toNodeId = ${remoteNodeId})
                OR (fromNodeId = ${remoteNodeId} AND toNodeId = ${localNodeId}))
              AND portnum = 1
              AND channel = -1
              AND timestamp <= ${beforeTimestamp}${mysqlSourceFilter}
          `);
          return Number((result as any).affectedRows ?? 0);
        } else {
          const [result] = await db.execute(sql`
            INSERT IGNORE INTO read_messages (messageId, userId, readAt)
            SELECT id, ${effectiveUserId}, ${now} FROM messages
            WHERE ((fromNodeId = ${localNodeId} AND toNodeId = ${remoteNodeId})
                OR (fromNodeId = ${remoteNodeId} AND toNodeId = ${localNodeId}))
              AND portnum = 1
              AND channel = -1${mysqlSourceFilter}
          `);
          return Number((result as any).affectedRows ?? 0);
        }
      }
    } catch (error) {
      logger.error(`Failed to mark DM messages as read:`, error);
      return 0;
    }
  }

  /**
   * Mark all DM messages as read for the local node.
   * Keeps branching: raw SQL with INSERT...SELECT, different conflict handling per dialect.
   */
  async markAllDMMessagesAsRead(
    localNodeId: string,
    userId: number | null,
    sourceId?: string
  ): Promise<number> {
    const now = this.now();
    const effectiveUserId = userId ?? 0;
    // Source scope (#6365): two sources can share one local node (TCP + MQTT).
    // With a sourceId, only that source's DMs are marked; without one, every
    // source's (legacy callers).

    try {
      if (this.isSQLite()) {
        const db = this.getSqliteDb();
        // Get all DM message IDs involving the local node
        const messages = await db
          .select({ id: messagesSqlite.id })
          .from(messagesSqlite)
          .where(
            and(
              or(
                eq(messagesSqlite.fromNodeId, localNodeId),
                eq(messagesSqlite.toNodeId, localNodeId)
              ),
              eq(messagesSqlite.portnum, 1),
              eq(messagesSqlite.channel, -1),
              sourceId ? this.withSourceScope(messagesSqlite, sourceId) : undefined
            )
          );

        if (messages.length === 0) return 0;

        // Insert read records
        let inserted = 0;
        for (const msg of messages) {
          try {
            // Count real inserts only: a row this user already has is not
            // newly marked (matches PG/MySQL rowCount).
            const result = await db.insert(readMessagesSqlite).values({
              userId: effectiveUserId,
              messageId: msg.id,
              readAt: now,
            }).onConflictDoNothing();
            inserted += result.changes;
          } catch {
            // Ignore duplicates
          }
        }
        return inserted;
      } else if (this.isPostgres()) {
        const db = this.getPostgresDb();
        const pgSourceFilter = sourceId
          ? sql` AND m.${this.col('sourceId')} = ${sourceId}`
          : sql``;
        const result = await db.execute(sql`
          INSERT INTO read_messages (${this.col('messageId')}, ${this.col('userId')}, ${this.col('readAt')})
          SELECT m.id, ${effectiveUserId}, ${now} FROM messages m
          WHERE (m.${this.col('fromNodeId')} = ${localNodeId} OR m.${this.col('toNodeId')} = ${localNodeId})
            AND m.portnum = 1
            AND m.channel = -1${pgSourceFilter}
            AND NOT EXISTS (
              SELECT 1 FROM read_messages rm
              WHERE rm.${this.col('messageId')} = m.id AND rm.${this.col('userId')} = ${effectiveUserId}
            )
        `);
        return Number(result.rowCount ?? 0);
      } else {
        // MySQL
        const db = this.getMysqlDb();
        const mysqlSourceFilter = sourceId
          ? sql` AND sourceId = ${sourceId}`
          : sql``;
        const [result] = await db.execute(sql`
          INSERT IGNORE INTO read_messages (messageId, userId, readAt)
          SELECT id, ${effectiveUserId}, ${now} FROM messages
          WHERE (fromNodeId = ${localNodeId} OR toNodeId = ${localNodeId})
            AND portnum = 1
            AND channel = -1${mysqlSourceFilter}
        `);
        return Number((result as any).affectedRows ?? 0);
      }
    } catch (error) {
      logger.error(`Failed to mark all DM messages as read:`, error);
      return 0;
    }
  }

  /**
   * Mark specific messages as read by their IDs.
   * Keeps branching: raw SQL with different conflict handling per dialect.
   */
  async markMessagesAsReadByIds(
    messageIds: string[],
    userId: number | null
  ): Promise<void> {
    if (messageIds.length === 0) return;

    const now = this.now();
    const effectiveUserId = userId ?? 0;

    try {
      if (this.isSQLite()) {
        const db = this.getSqliteDb();
        for (const messageId of messageIds) {
          try {
            await db.insert(readMessagesSqlite).values({
              userId: effectiveUserId,
              messageId,
              readAt: now,
            }).onConflictDoNothing();
          } catch {
            // Ignore duplicates
          }
        }
      } else if (this.isPostgres()) {
        const db = this.getPostgresDb();
        for (const messageId of messageIds) {
          await db.execute(sql`
            INSERT INTO read_messages (${this.col('messageId')}, ${this.col('userId')}, ${this.col('readAt')})
            SELECT ${messageId}, ${effectiveUserId}, ${now}
            WHERE NOT EXISTS (
              SELECT 1 FROM read_messages rm
              WHERE rm.${this.col('messageId')} = ${messageId} AND rm.${this.col('userId')} = ${effectiveUserId}
            )
          `);
        }
      } else {
        // MySQL
        const db = this.getMysqlDb();
        for (const messageId of messageIds) {
          await db.execute(sql`
            INSERT IGNORE INTO read_messages (messageId, userId, readAt)
            VALUES (${messageId}, ${effectiveUserId}, ${now})
          `);
        }
      }
    } catch (error) {
      logger.error(`Failed to mark messages as read by IDs:`, error);
    }
  }

  // ============ UNREAD COUNTS (Drizzle, all backends) ============

  /**
   * Build a `read_messages` LEFT JOIN ON-clause that mirrors the legacy
   * `m.id = rm.messageId AND rm.userId IS NULL` (anonymous) or
   * `m.id = rm.messageId AND rm.userId = ?` (authenticated) pattern used by
   * the unread-count queries.
   *
   * Every backend keys a read row by (message, user); SQLite since migration
   * 242 (#6505). Drizzle handles the column-name mapping per dialect.
   */
  private unreadJoinOn(userId: number | null) {
    const messages = this.tables.messages;
    const readMessages = this.tables.readMessages;
    if (userId === null) {
      // Anonymous: any read row at all blocks the message from showing as unread
      return eq(messages.id, readMessages.messageId);
    }
    return and(
      eq(messages.id, readMessages.messageId),
      eq(readMessages.userId, userId)
    );
  }

  /**
   * Count unread channel messages grouped by channel (excludes DMs / channel = -1).
   * Returns `{ [channelId]: number }`.
   */
  async getUnreadCountsByChannelAsync(
    userId: number | null,
    localNodeId?: string,
    sourceId?: SourceScope,
    excludeMqtt?: boolean
  ): Promise<{ [channelId: number]: number }> {
    const messages = this.tables.messages;
    const readMessages = this.tables.readMessages;

    const conditions: (SQL | undefined)[] = [
      isNull(readMessages.messageId),
      ne(messages.channel, -1),
      eq(messages.portnum, 1),
      this.withSourceScope(messages, sourceId),
    ];
    if (localNodeId) {
      conditions.push(ne(messages.fromNodeId, localNodeId));
    }
    if (excludeMqtt) {
      // Include rows where viaMqtt is NULL (pre-column records) or false/0
      conditions.push(or(isNull(messages.viaMqtt as any), eq(messages.viaMqtt as any, false)));
    }

    try {
      const rows: any[] = await this.db
        .select({
          channel: messages.channel,
          count: sql<number>`COUNT(*)`,
        })
        .from(messages)
        .leftJoin(readMessages, this.unreadJoinOn(userId)!)
        .where(and(...conditions))
        .groupBy(messages.channel);

      const counts: { [channelId: number]: number } = {};
      for (const row of rows) {
        counts[Number(row.channel)] = Number(row.count);
      }
      return counts;
    } catch (error) {
      logger.error('Error getting unread counts by channel:', error);
      return {};
    }
  }

  /**
   * Count unread DMs from a single remote node to the local node.
   */
  async getUnreadDMCountAsync(
    localNodeId: string,
    remoteNodeId: string,
    userId: number | null,
    sourceId?: SourceScope
  ): Promise<number> {
    const messages = this.tables.messages;
    const readMessages = this.tables.readMessages;

    try {
      const rows: any[] = await this.db
        .select({ count: sql<number>`COUNT(*)` })
        .from(messages)
        .leftJoin(readMessages, this.unreadJoinOn(userId)!)
        .where(
          and(
            isNull(readMessages.messageId),
            eq(messages.portnum, 1),
            eq(messages.channel, -1),
            eq(messages.fromNodeId, remoteNodeId),
            eq(messages.toNodeId, localNodeId),
            this.withSourceScope(messages, sourceId)
          )
        );
      return Number(rows[0]?.count ?? 0);
    } catch (error) {
      logger.error('Error getting unread DM count:', error);
      return 0;
    }
  }

  /**
   * Count unread DMs for the local node grouped by remote sender.
   * Returns `{ [fromNodeId]: number }`.
   */
  async getBatchUnreadDMCountsAsync(
    localNodeId: string,
    userId: number | null,
    sourceId?: SourceScope
  ): Promise<{ [fromNodeId: string]: number }> {
    const messages = this.tables.messages;
    const readMessages = this.tables.readMessages;

    try {
      const rows: any[] = await this.db
        .select({
          fromNodeId: messages.fromNodeId,
          count: sql<number>`COUNT(*)`,
        })
        .from(messages)
        .leftJoin(readMessages, this.unreadJoinOn(userId)!)
        .where(
          and(
            isNull(readMessages.messageId),
            eq(messages.portnum, 1),
            eq(messages.channel, -1),
            eq(messages.toNodeId, localNodeId),
            this.withSourceScope(messages, sourceId)
          )
        )
        .groupBy(messages.fromNodeId);

      const counts: { [fromNodeId: string]: number } = {};
      for (const row of rows) {
        counts[row.fromNodeId] = Number(row.count);
      }
      return counts;
    } catch (error) {
      logger.error('Error getting batch unread DM counts:', error);
      return {};
    }
  }

  /**
   * Unread channel replies and tapbacks to messages THIS source's own node
   * sent (#5254). Returns `{ id, channel }` per row so a caller can both count
   * them and mark exactly that set read.
   *
   * A reply names its parent only by packet id (`replyId`). The parent here
   * was sent by `localNodeNum` on `sourceId`, and every such row is keyed
   * `${sourceId}_${localNodeNum}_${packetId}` (outbound sends and inbound
   * inserts alike), so the parent check is a primary-key lookup rather than
   * a suffix match on `id`.
   *
   * Filters mirror `getUnreadCountsByChannelAsync`: text port, not a DM, not
   * from the local node. Plain replies and tapbacks (`emoji = 1`) both count.
   */
  async getUnreadOwnReplyRowsAsync(
    localNodeId: string,
    localNodeNum: number,
    userId: number | null,
    sourceId: string
  ): Promise<Array<{ id: string; channel: number }>> {
    const messages = this.tables.messages;
    const readMessages = this.tables.readMessages;
    const prefix = `${sourceId}_${localNodeNum}_`;
    // MySQL reads `||` as OR, so it needs CONCAT. No CAST there: a cast gives
    // the result the connection collation at IMPLICIT strength, which clashes
    // with `messages.id` ("Illegal mix of collations"). The bare number keeps
    // the result coercible, so the column's collation wins and the PK serves.
    const parentId = this.isMySQL()
      ? sql`CONCAT(${prefix}, ${messages.replyId})`
      : sql`${prefix} || CAST(${messages.replyId} AS TEXT)`;

    try {
      const rows: Array<{ id: unknown; channel: unknown }> = await this.db
        .select({ id: messages.id, channel: messages.channel })
        .from(messages)
        .leftJoin(readMessages, this.unreadJoinOn(userId)!)
        .where(
          and(
            isNull(readMessages.messageId),
            eq(messages.portnum, 1),
            ne(messages.channel, -1),
            ne(messages.fromNodeId, localNodeId),
            isNotNull(messages.replyId),
            this.withSourceScope(messages, sourceId),
            sql`EXISTS (SELECT 1 FROM messages parent WHERE parent.id = ${parentId})`
          )
        );
      return rows.map((row) => ({ id: String(row.id), channel: Number(row.channel) }));
    } catch (error) {
      logger.error('Error getting unread replies to own messages:', error);
      return [];
    }
  }

  /**
   * Timestamp of the OLDEST still-unread message in each conversation, for the
   * unread divider and the jump-to-first-unread entry scroll (issue #4607).
   *
   * Deliberately mirrors the filters of `getUnreadCountsByChannelAsync` /
   * `getBatchUnreadDMCountsAsync` — same join, same portnum/channel/source/MQTT
   * predicates — so the line always lands where the badge said there was
   * something to read. If the two ever diverged, a channel could show a "3
   * unread" badge and no divider, or a divider with nothing above it.
   *
   * Returns `{ channels: { [channelId]: ms }, directMessages: { [fromNodeId]: ms } }`.
   * Conversations with nothing unread are simply absent.
   */
  async getFirstUnreadTimestampsAsync(
    userId: number | null,
    localNodeId?: string,
    sourceId?: SourceScope,
    excludeMqtt?: boolean
  ): Promise<{ channels: { [channelId: number]: number }; directMessages: { [fromNodeId: string]: number } }> {
    const messages = this.tables.messages;
    const readMessages = this.tables.readMessages;
    const out = {
      channels: {} as { [channelId: number]: number },
      directMessages: {} as { [fromNodeId: string]: number },
    };

    try {
      const channelConditions: (SQL | undefined)[] = [
        isNull(readMessages.messageId),
        ne(messages.channel, -1),
        eq(messages.portnum, 1),
        this.withSourceScope(messages, sourceId),
      ];
      if (localNodeId) channelConditions.push(ne(messages.fromNodeId, localNodeId));
      if (excludeMqtt) {
        // `this.tables` is dialect-erased, so `messages.viaMqtt` is already
        // untyped — no cast needed here.
        channelConditions.push(or(isNull(messages.viaMqtt), eq(messages.viaMqtt, false)));
      }

      const channelRows: Array<{ channel: number; firstUnread: number | null }> = await this.db
        .select({
          channel: messages.channel,
          firstUnread: sql<number>`MIN(${messages.timestamp})`,
        })
        .from(messages)
        .leftJoin(readMessages, this.unreadJoinOn(userId)!)
        .where(and(...channelConditions))
        .groupBy(messages.channel);

      for (const row of channelRows) {
        if (row.firstUnread == null) continue;
        out.channels[Number(row.channel)] = Number(row.firstUnread);
      }

      // DMs are only meaningful once we know which node is "us" — without it
      // there is no `toNodeId` to filter on, so skip rather than guess.
      if (localNodeId) {
        const dmRows: Array<{ fromNodeId: string; firstUnread: number | null }> = await this.db
          .select({
            fromNodeId: messages.fromNodeId,
            firstUnread: sql<number>`MIN(${messages.timestamp})`,
          })
          .from(messages)
          .leftJoin(readMessages, this.unreadJoinOn(userId)!)
          .where(
            and(
              isNull(readMessages.messageId),
              eq(messages.portnum, 1),
              eq(messages.channel, -1),
              eq(messages.toNodeId, localNodeId),
              this.withSourceScope(messages, sourceId)
            )
          )
          .groupBy(messages.fromNodeId);

        for (const row of dmRows) {
          if (row.firstUnread == null) continue;
          out.directMessages[row.fromNodeId] = Number(row.firstUnread);
        }
      }

      return out;
    } catch (error) {
      logger.error('Error getting first-unread timestamps:', error);
      return out;
    }
  }

  // ============ PRIVATE HELPERS ============

  /**
   * Map a database row to DbPushSubscription
   */
  private mapSubscriptionRow(row: any): DbPushSubscription {
    return this.normalizeBigInts({
      id: row.id,
      userId: row.userId,
      sourceId: row.sourceId,
      endpoint: row.endpoint,
      p256dhKey: row.p256dhKey,
      authKey: row.authKey,
      userAgent: row.userAgent,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastUsedAt: row.lastUsedAt,
    });
  }

  /**
   * Map a database row to NotificationPreferences
   */
  private mapPreferencesRow(row: any): NotificationPreferences {
    // Parse JSON fields safely
    const parseJsonArray = (value: string | null | undefined): string[] | number[] => {
      if (!value) return [];
      try {
        return JSON.parse(value);
      } catch {
        return [];
      }
    };

    // A column this backend lacks (an older schema) reads as the built-in
    // default, from the one shared definition.
    const d = defaultNotificationPreferences();
    const boolOr = (value: unknown, fallback: boolean): boolean =>
      value !== undefined ? Boolean(value) : fallback;

    return {
      enableWebPush: Boolean(row.notifyOnMessage),
      enableApprise: Boolean(row.appriseEnabled),
      enabledChannels: parseJsonArray(row.enabledChannels) as number[],
      enableDirectMessages: Boolean(row.notifyOnDirectMessage),
      notifyOnEmoji: boolOr(row.notifyOnEmoji, d.notifyOnEmoji),
      notifyOnMqtt: boolOr(row.notifyOnMqtt, d.notifyOnMqtt),
      notifyOnNewNode: boolOr(row.notifyOnNewNode, d.notifyOnNewNode),
      notifyOnTraceroute: boolOr(row.notifyOnTraceroute, d.notifyOnTraceroute),
      notifyOnInactiveNode: boolOr(row.notifyOnInactiveNode, d.notifyOnInactiveNode),
      notifyOnLowBattery: boolOr(row.notifyOnLowBattery, d.notifyOnLowBattery),
      lowBatteryThreshold: row.lowBatteryThreshold != null ? Number(row.lowBatteryThreshold) : d.lowBatteryThreshold,
      lowBatteryVoltageThreshold: row.lowBatteryVoltageThreshold != null ? Number(row.lowBatteryVoltageThreshold) : d.lowBatteryVoltageThreshold,
      notifyOnServerEvents: boolOr(row.notifyOnServerEvents, d.notifyOnServerEvents),
      notifyOnWaypoint: boolOr(row.notifyOnWaypoint, d.notifyOnWaypoint),
      notifyOnMention: boolOr(row.notifyOnMention, d.notifyOnMention),
      notifyOnAutoTrace: boolOr(row.notifyOnAutoTrace, d.notifyOnAutoTrace),
      notifyOnReply: boolOr(row.notifyOnReply, d.notifyOnReply),
      waypointRadiusKm: row.waypointRadiusKm != null ? Number(row.waypointRadiusKm) : d.waypointRadiusKm,
      waypointCenterLat: row.waypointCenterLat != null ? Number(row.waypointCenterLat) : null,
      waypointCenterLon: row.waypointCenterLon != null ? Number(row.waypointCenterLon) : null,
      prefixWithNodeName: boolOr(row.prefixWithNodeName, d.prefixWithNodeName),
      monitoredNodes: parseJsonArray(row.monitoredNodes) as string[],
      whitelist: parseJsonArray(row.whitelist) as string[],
      blacklist: parseJsonArray(row.blacklist) as string[],
      appriseUrls: parseJsonArray(row.appriseUrls) as string[],
      mutedChannels: parseJsonArray(row.mutedChannels) as unknown as MutedChannel[],
      mutedDMs: parseJsonArray(row.mutedDMs) as unknown as MutedDM[],
      messageTitleTemplate: typeof row.messageTitleTemplate === 'string' && row.messageTitleTemplate.length > 0 ? row.messageTitleTemplate : null,
      messageBodyTemplate: typeof row.messageBodyTemplate === 'string' && row.messageBodyTemplate.length > 0 ? row.messageBodyTemplate : null,
      messageTextMaxPush: positiveIntOrNull(row.messageTextMaxPush),
      messageTextMaxApprise: positiveIntOrNull(row.messageTextMaxApprise),
    };
  }
}

/**
 * False for a mesh-wide row the user never saved (#5729): it holds only the
 * push source list, so its preference columns must not count as settings.
 */
function isLiveRow(row: { sourceId: string; meshDefaultsSaved?: unknown }): boolean {
  return row.sourceId !== MESH_PREFERENCES_SOURCE_ID || Boolean(row.meshDefaultsSaved);
}

/** A stored push source list: an array of ids, or null for "every source". */
function parsePushSourceIds(value: unknown): string[] | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
}

/** A stored text length reads back as a positive integer, or null (the default). */
function positiveIntOrNull(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}
