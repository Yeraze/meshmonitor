import { logger } from '../../utils/logger.js';
import databaseService from '../../services/database.js';
import { getUserNotificationPreferencesAsync, getUsersWithServiceEnabledAsync, shouldFilterNotificationAsync, applyNodeNamePrefixAsync, messageReadableByUserAsync, payloadBlockedForUserAsync, userReadsAnySourceAsync, type NotificationMuteVenue, resolveAppriseTargetAsync, renderMessagePayloadForUserAsync } from '../utils/notificationFiltering.js';
import type { MessageTemplateContext } from '../../utils/notificationTemplate.js';
import { resolveLocalNodeNameForSource } from '../utils/localNodeNameForSource.js';
import { notificationDedup, notificationHold, joinSourceNames, type DedupSource, type NotificationDedupSpec } from './notificationDedup.js';
import { assertSafeUrl } from '../utils/ssrfGuard.js';

/**
 * SSRF options for every outbound call to the operator-configured Apprise API
 * server (SSRF-03, issue #6078). The bundled Apprise server ships on
 * `http://localhost:8000` inside the Docker image, so loopback is permitted and
 * RFC1918 is allowed (non-strict) for LAN / docker-network deployments — but
 * cloud-metadata, link-local, multicast and the IPv4-mapped IPv6 bypass are
 * blocked. A stolen settings:write token can therefore no longer aim Apprise
 * notifications at an IMDS endpoint.
 */
const APPRISE_SSRF_OPTS = { strict: false, allowLoopback: true } as const;

/**
 * Validate an Apprise API server URL against the SSRF guard, then fetch it.
 * Passes the original string to `fetch` (not a parsed URL) so the egress
 * contract is unchanged for callers and tests; a blocked target throws
 * SsrfBlockedError before any socket is opened.
 */
async function appriseGuardedFetch(url: string, init: RequestInit): Promise<Response> {
  await assertSafeUrl(url, APPRISE_SSRF_OPTS);
  return fetch(url, init);
}

export interface AppriseNotificationPayload {
  title: string;
  body: string;
  type?: 'info' | 'success' | 'warning' | 'failure' | 'error';
  /** Phase B: source this notification originated from (required). */
  sourceId: string;
  /** Phase B: human-readable source name used to prefix title/body. */
  sourceName: string;
  /**
   * Message notifications only (#5593): the values `broadcastWithFiltering`
   * renders each recipient's title/body template from. Never sent to Apprise.
   */
  message?: MessageTemplateContext;
  /** Cross-source dedup (#5729); see `notificationDedup.ts`. Never sent to Apprise. */
  dedup?: NotificationDedupSpec;
  /**
   * MeshCore keyed channel message (#5551): only recipients with access to this
   * channel key get the event. Server-side input; never sent to Apprise.
   */
  keyFingerprint?: string | null;
  /**
   * Venue of an event that follows a mute (a mention): a recipient who muted
   * it is skipped. Server-side input; never sent to Apprise.
   */
  muteVenue?: NotificationMuteVenue;
  /** New-node alert (#5729): skip a recipient who can read any of these sources. Server-side input. */
  knownOnSourceIds?: string[];
}

/**
 * Dedup recipient for Apprise (#5729): the user, since a user's Apprise URLs
 * are that user's one delivery target.
 */
function appriseDedupRecipient(userId: number): string {
  return `apprise:${userId}`;
}

interface AppriseConfig {
  url: string;
  enabled: boolean;
}

/**
 * Minimal settings surface the resolver needs. Deliberately structural, NOT the
 * DatabaseService singleton: securityDigestService holds an INJECTED
 * databaseService (`this.databaseService`), and importing the singleton here
 * would bypass it and make the per-source tests assert nothing.
 */
export interface AppriseSettingsReader {
  getSetting(key: string): Promise<string | null | undefined>;
  getSettingForSource(sourceId: string, key: string): Promise<string | null | undefined>;
}

function nonEmpty(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolve the Apprise **API server** base URL. Precedence (#3012):
 *   1. per-source `apprise_url`   (skipped when sourceId is null)
 *   2. global   `appriseApiServerUrl`
 *   3. process.env.APPRISE_URL
 *   4. http://localhost:8000      (bundled in the Docker image)
 * Whitespace-only values are treated as unset.
 *
 * This is the single implementation of the chain — `resolveAppriseConfig`
 * below, `securityDigestService`, and any route needing the API server's own
 * base URL must call this rather than re-deriving it (#4442).
 */
export async function resolveAppriseServerUrl(
  settings: AppriseSettingsReader,
  sourceId: string | null,
): Promise<string> {
  const perSourceUrl = sourceId ? nonEmpty(await settings.getSettingForSource(sourceId, 'apprise_url')) : null;
  if (perSourceUrl) return perSourceUrl;

  const globalUrl = nonEmpty(await settings.getSetting('appriseApiServerUrl'));
  if (globalUrl) return globalUrl;

  const envUrl = nonEmpty(process.env.APPRISE_URL);
  if (envUrl) return envUrl;

  return 'http://localhost:8000';
}

/** Trailing-slash-safe `/notify` endpoint builder. `http://h:8000/` must not yield `//notify`. */
export function appriseNotifyEndpoint(baseUrl: string): string {
  let end = baseUrl.length;
  while (end > 0 && baseUrl.charCodeAt(end - 1) === 47 /* '/' */) {
    end--;
  }
  return `${baseUrl.slice(0, end)}/notify`;
}

// Each send builds a fresh Apprise instance and then reaches the target: about
// 4 s on a Raspberry Pi, more on the first send. With 10 s the first Room post
// was logged as failed while Apprise was still sending it.
const APPRISE_NOTIFY_TIMEOUT_MS = 30000;

class AppriseNotificationService {
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor() {
    // Start async initialization - it will wait for the database to be ready
    this.initPromise = this.initializeAsync();
  }

  /**
   * Async initialization that waits for the database to be ready.
   * Phase B: per-source settings are resolved at dispatch time, not cached here.
   */
  private async initializeAsync(): Promise<void> {
    try {
      await databaseService.waitForReady();
      this.initialized = true;
      logger.info('✅ Apprise notification service initialized (per-source config resolved at dispatch time)');
    } catch (error) {
      logger.debug('⚠️ Could not initialize Apprise notification service:', error);
      this.initialized = false;
    }
  }

  /**
   * Wait for initialization to complete
   */
  async waitForInit(): Promise<void> {
    if (this.initPromise) {
      await this.initPromise;
    }
  }

  /**
   * Check if Apprise service is initialized. Per-source enabled/URL is checked at dispatch.
   */
  public isAvailable(): boolean {
    return this.initialized;
  }

  /**
   * Resolve Apprise URL for a given source.
   *
   * Precedence (highest → lowest):
   *   1. Per-source `apprise_url` setting (DB)
   *   2. Global `appriseApiServerUrl` setting (DB) — set via Global Settings UI;
   *      added in #3012 so desktop builds can target an externally-hosted
   *      Apprise API server without env vars.
   *   3. `APPRISE_URL` environment variable
   *   4. `http://localhost:8000` (bundled in the Docker image via supervisord)
   */
  private async resolveAppriseConfig(sourceId: string): Promise<AppriseConfig | null> {
    try {
      const enabledSetting = await databaseService.settings.getSettingForSource(sourceId, 'apprise_enabled');
      const url = await resolveAppriseServerUrl(databaseService.settings, sourceId);
      // Default to enabled unless explicitly 'false'
      const enabled = enabledSetting !== 'false';
      return { url, enabled };
    } catch (error) {
      logger.error(`Failed to resolve Apprise config for source ${sourceId}:`, error);
      return null;
    }
  }

  /**
   * Test connection to Apprise API
   */
  public async testConnection(sourceId?: string): Promise<{ success: boolean; message: string; details?: any }> {
    // TODO Phase D: sourceId should be required from routes
    const effectiveSourceId = sourceId ?? 'default';
    const config = await this.resolveAppriseConfig(effectiveSourceId);
    if (!config) {
      return { success: false, message: `Apprise not configured for source ${effectiveSourceId}` };
    }

    try {
      const response = await appriseGuardedFetch(`${config.url}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000)
      });

      if (!response.ok) {
        return {
          success: false,
          message: `Apprise API returned ${response.status}`,
          details: await response.text()
        };
      }

      const data = await response.json();
      return {
        success: true,
        message: 'Apprise API is reachable',
        details: data
      };
    } catch (error: any) {
      logger.error('❌ Failed to connect to Apprise API:', error);
      return {
        success: false,
        message: `Connection failed: ${error.message}`
      };
    }
  }

  /**
   * Configure Apprise URLs
   */
  public async configureUrls(urls: string[], sourceId?: string): Promise<{ success: boolean; message: string }> {
    // TODO Phase D: sourceId should be required from routes
    const effectiveSourceId = sourceId ?? 'default';
    const config = await this.resolveAppriseConfig(effectiveSourceId);
    if (!config) {
      return { success: false, message: `Apprise not configured for source ${effectiveSourceId}` };
    }

    try {
      const response = await appriseGuardedFetch(`${config.url}/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ urls })
      });

      if (!response.ok) {
        let errorDetails = '';
        try {
          const errorData = await response.json();
          errorDetails = errorData.error || JSON.stringify(errorData);
        } catch {
          errorDetails = await response.text();
        }
        logger.error(`❌ Failed to configure Apprise URLs: ${response.status} - ${errorDetails}`);
        return {
          success: false,
          message: `Configuration failed: ${errorDetails}`
        };
      }

      const responseData = await response.json();
      logger.info(`✅ Configured ${urls.length} Apprise notification URLs`);
      return {
        success: true,
        message: `Configured ${responseData.count || urls.length} notification URLs`
      };
    } catch (error: any) {
      logger.error('❌ Failed to configure Apprise URLs:', error);
      return {
        success: false,
        message: `Configuration error: ${error.message}`
      };
    }
  }

  /**
   * Send a notification to specific Apprise URLs (per-user)
   * Uses the Apprise API with inline URLs instead of the global config
   */
  public async sendNotificationToUrls(
    payload: AppriseNotificationPayload,
    urls: string[]
  ): Promise<boolean> {
    if (!this.isAvailable()) {
      logger.debug('⚠️  Apprise not available, skipping notification');
      return false;
    }

    if (!urls || urls.length === 0) {
      logger.debug('⚠️  No Apprise URLs provided, skipping notification');
      return false;
    }

    // Resolve per-source apprise API endpoint
    const config = await this.resolveAppriseConfig(payload.sourceId);
    if (!config || !config.enabled) {
      logger.debug(`ℹ️ Apprise disabled or not configured for source ${payload.sourceId}`);
      return false;
    }

    try {
      // Apprise API supports sending to specific URLs via the 'urls' parameter
      const response = await appriseGuardedFetch(appriseNotifyEndpoint(config.url), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          urls: urls,
          title: payload.title,
          body: payload.body,
          type: payload.type || 'info'
        }),
        signal: AbortSignal.timeout(APPRISE_NOTIFY_TIMEOUT_MS)
      });

      if (!response.ok) {
        let errorDetails = '';
        try {
          const errorData = await response.json();
          errorDetails = errorData.error || JSON.stringify(errorData);
        } catch {
          errorDetails = await response.text();
        }
        logger.error(`❌ Apprise notification failed: ${response.status} - ${errorDetails}`);
        return false;
      }

      const data = await response.json();
      logger.debug(`✅ Sent Apprise notification: ${payload.title} (to ${data.sent_to || urls.length} services)`);
      return true;
    } catch (error: any) {
      logger.error('❌ Failed to send Apprise notification:', error);
      return false;
    }
  }

  /**
   * Direct, non-user-filtered notification used by the Automation Engine
   * (#3653, `action.notify`). Unlike broadcastWithFiltering / broadcastTo
   * PreferenceUsers, this does NOT consult per-user preferences — an automation
   * is an explicit, admin-authored rule, so it dispatches straight to the Apprise
   * API server.
   *
   * Targets, in order:
   *   1. explicit `urls` (Apprise service URLs entered on the action), if any;
   *   2. otherwise the Apprise API server's own stored configuration (a
   *      persistent config key / tag set the operator configured server-side).
   *
   * Returns a structured result so the engine can record a completed/failed
   * run-log step rather than throwing through the event bus.
   */
  public async notifyDirect(
    payload: { sourceId: string | null; title: string; body: string; type?: string },
    urls?: string[],
  ): Promise<{ ok: boolean; message: string }> {
    await this.waitForInit();
    const sourceId = payload.sourceId ?? 'default';
    const config = await this.resolveAppriseConfig(sourceId);
    if (!config) return { ok: false, message: `Apprise not configured for source ${sourceId}` };
    if (!config.enabled) return { ok: false, message: `Apprise disabled for source ${sourceId}` };

    const ALLOWED_TYPES = ['info', 'success', 'warning', 'failure'];
    const type = ALLOWED_TYPES.includes(String(payload.type)) ? payload.type : 'info';
    const cleanUrls = (urls ?? []).map((u) => u.trim()).filter((u) => u.length > 0);

    try {
      const reqBody: Record<string, unknown> = { title: payload.title, body: payload.body, type };
      if (cleanUrls.length > 0) reqBody.urls = cleanUrls;
      const response = await appriseGuardedFetch(appriseNotifyEndpoint(config.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(APPRISE_NOTIFY_TIMEOUT_MS),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const msg = `Apprise API ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
        logger.warn(`[Apprise] automation notify failed — ${msg}`);
        return { ok: false, message: msg };
      }
      logger.debug(`[Apprise] automation notify sent: "${payload.title}"`);
      return { ok: true, message: 'sent' };
    } catch (error: any) {
      const msg = error?.name === 'TimeoutError' ? 'Apprise request timed out' : (error?.message ?? 'Apprise request failed');
      logger.warn(`[Apprise] automation notify error — ${msg}`);
      return { ok: false, message: msg };
    }
  }

  /**
   * Broadcast notification with per-user filtering
   * Note: Uses shared filtering logic from pushNotificationService
   */
  public async broadcastWithFiltering(
    payload: AppriseNotificationPayload,
    filterContext: {
      messageText: string;
      channelId: number;
      isDirectMessage: boolean;
      viaMqtt?: boolean;
      /** #5720: the packet is a protocol tapback (Meshtastic `emoji === 1`). */
      isTapback?: boolean;
      /** MeshCore keyed channel message (#5551): recipient needs access to this key. */
      keyFingerprint?: string | null;
      /** DM / room mute key (`mutedDMs.nodeUuid`), so a per-DM mute applies. */
      nodeUuid?: string;
      sourceId: string;
      sourceName: string;
    }
  ): Promise<{ sent: number; failed: number; filtered: number }> {
    if (!this.isAvailable()) {
      logger.debug('⚠️  Apprise not available, skipping broadcast');
      return { sent: 0, failed: 0, filtered: 0 };
    }

    // Resolve per-source apprise config — no global fallback
    const config = await this.resolveAppriseConfig(filterContext.sourceId);
    if (!config || !config.enabled) {
      logger.debug(`ℹ️ Apprise not enabled for source ${filterContext.sourceId}, skipping`);
      return { sent: 0, failed: 0, filtered: 0 };
    }

    // Get users who have Apprise enabled
    const users = await this.getUsersWithAppriseEnabledAsync();

    let sent = 0;
    let failed = 0;
    let filtered = 0;

    // If no users have Apprise enabled, don't send anything
    // (Users must explicitly enable Apprise in their preferences)
    if (users.length === 0) {
      logger.debug('No users have Apprise enabled, skipping notification');
      return { sent: 0, failed: 0, filtered: 0 };
    }

    // Prefix names the node of the source this message arrived on (#6251).
    const localNodeName = await resolveLocalNodeNameForSource(filterContext.sourceId);

    // Per-user filtering and sending to user-specific URLs
    for (const userId of users) {
      // Import and use shared filter logic
      const shouldFilter = await this.shouldFilterNotificationAsync(userId, filterContext);
      if (shouldFilter) {
        logger.debug(`🔇 Filtered Apprise notification for user ${userId}`);
        filtered++;
        continue;
      }

      // Get user's preferences to get their Apprise URLs (per-source — must
      // match the sourceId used by the filter check above so we don't pull URLs
      // from a different source's prefs row).
      const prefs = await getUserNotificationPreferencesAsync(userId, filterContext.sourceId);
      if (!prefs || !prefs.appriseUrls || prefs.appriseUrls.length === 0) {
        logger.debug(`⚠️  No Apprise URLs configured for user ${userId}, skipping`);
        filtered++;
        continue;
      }

      // Render AFTER the filter decision (#5593): the user's templates shape
      // the text only, never whether a notification is sent. `sources` names
      // every source that heard it; the first source's templates, prefix and
      // URLs are used.
      const urls = prefs.appriseUrls;
      const sendFor = async (sources: DedupSource[]): Promise<boolean> => {
        const shownName = joinSourceNames(sources);
        const renderInput = payload.message
          ? { ...payload, message: { ...payload.message, sourceName: shownName } }
          : payload;
        const rendered = await renderMessagePayloadForUserAsync(userId, renderInput, filterContext.sourceId, shownName, 'apprise');
        // Apply node name prefix if user has it enabled (per-source prefs)
        const body = await applyNodeNamePrefixAsync(userId, rendered.body, localNodeName, filterContext.sourceId);
        const notificationPayload: AppriseNotificationPayload = { ...payload, title: rendered.title, body };
        return this.sendNotificationToUrls(notificationPayload, urls);
      };

      // Cross-source dedup (#5729), AFTER this source's permission, filter and
      // URL checks passed for this user. Apprise cannot change a message once
      // delivered, so the first copy starts a 5 s hold and later copies inside
      // it only add their source; then ONE message lists every source.
      const source: DedupSource = { sourceId: filterContext.sourceId, sourceName: filterContext.sourceName };
      if (payload.dedup) {
        const recipient = appriseDedupRecipient(userId);
        const claim = notificationDedup.claim(recipient, payload.dedup.key, source);
        if (claim.outcome === 'first') {
          notificationHold.start(recipient, payload.dedup.key, source, sendFor);
          sent++;
        } else {
          if (claim.outcome === 'additional') notificationHold.join(recipient, payload.dedup.key, source);
          filtered++;
        }
        continue;
      }

      // Send to user's specific URLs
      const success = await sendFor([source]);
      if (success) {
        sent++;
      } else {
        failed++;
      }
    }

    logger.info(`📢 Apprise broadcast: ${sent} sent or held, ${failed} failed, ${filtered} filtered`);
    return { sent, failed, filtered };
  }

  /**
   * Get users who have Apprise notifications enabled (async)
   */
  private async getUsersWithAppriseEnabledAsync(): Promise<number[]> {
    try {
      if (!databaseService.notificationsRepo) {
        logger.debug('Notifications repository not initialized');
        return [];
      }

      return databaseService.notificationsRepo.getUsersWithAppriseEnabled();
    } catch (error) {
      logger.debug('No user_notification_preferences table yet (or query error), returning empty array');
      return [];
    }
  }

  /**
   * Check if notification should be filtered (async)
   * Reuses the same filtering logic as push notifications
   */
  private async shouldFilterNotificationAsync(
    userId: number,
    filterContext: {
      messageText: string;
      channelId: number;
      isDirectMessage: boolean;
      viaMqtt?: boolean;
      /** #5720: the packet is a protocol tapback (Meshtastic `emoji === 1`). */
      isTapback?: boolean;
      /** MeshCore keyed channel message (#5551): recipient needs access to this key. */
      keyFingerprint?: string | null;
      /** DM / room mute key (`mutedDMs.nodeUuid`), so a per-DM mute applies. */
      nodeUuid?: string;
      sourceId: string;
      sourceName: string;
    }
  ): Promise<boolean> {
    // Phase B: permission check, plus key access for a keyed MeshCore message.
    if (!(await messageReadableByUserAsync(userId, filterContext.sourceId, filterContext.keyFingerprint))) {
      logger.debug(`🔒 User ${userId} cannot read this message on source ${filterContext.sourceId}`);
      return true;
    }

    // Check if user has Apprise enabled (per-source)
    const prefs = await getUserNotificationPreferencesAsync(userId, filterContext.sourceId);
    if (prefs && !prefs.enableApprise) {
      logger.debug(`🔇 Apprise disabled for user ${userId} on source ${filterContext.sourceId}`);
      return true; // Filter - user has disabled Apprise
    }

    // Use shared filtering utility
    return shouldFilterNotificationAsync(userId, filterContext);
  }

  /**
   * Broadcast to users who have a specific preference enabled
   * Used for special notifications like new nodes, traceroutes, and inactive nodes
   */
  public async broadcastToPreferenceUsers(
    preferenceKey: 'notifyOnNewNode' | 'notifyOnTraceroute' | 'notifyOnInactiveNode' | 'notifyOnLowBattery' | 'notifyOnServerEvents' | 'notifyOnWaypoint' | 'notifyOnMention' | 'notifyOnAutoTrace' | 'notifyOnReply',
    payload: AppriseNotificationPayload,
    targetUserId?: number,
    sourceId?: string
  ): Promise<{ sent: number; failed: number; filtered: number }> {
    let sent = 0;
    let failed = 0;
    let filtered = 0;

    // Phase C: scope preference broadcasts by sourceId
    const effectiveSourceId = sourceId ?? payload.sourceId;
    // #4020: the targeted alert pipeline (low-battery, inactive-node) already
    // decided targetUserId should be notified — the check service is the sole
    // authority on intent, so iterate that user directly instead of the
    // any-row "who has Apprise enabled anywhere" list (which both misses
    // users whose flagged row is on a different source and wastes a scan of
    // every Apprise-enabled user just to filter down to one).
    const users = targetUserId !== undefined ? [targetUserId] : await getUsersWithServiceEnabledAsync('apprise');
    logger.debug(`📢 Broadcasting ${preferenceKey} notification to ${users.length} Apprise users${targetUserId ? ` (target user: ${targetUserId})` : ''}`);

    // Prefix names the node of the source the notification is about, not
    // the primary Meshtastic source (#6251).
    const localNodeName = await resolveLocalNodeNameForSource(effectiveSourceId);

    for (const userId of users) {
      // Phase C: per-source permission check
      if (effectiveSourceId) {
        try {
          const allowed = await databaseService.checkPermissionAsync(userId, 'messages', 'read', effectiveSourceId);
          if (!allowed) {
            filtered++;
            continue;
          }
        } catch (err) {
          logger.error(`Permission check failed for user ${userId}:`, err);
          filtered++;
          continue;
        }
      }

      // Keyed MeshCore message / muted venue (mentions): a gate on the payload.
      if ((payload.keyFingerprint || payload.muteVenue) && await payloadBlockedForUserAsync(userId, effectiveSourceId, payload)) {
        filtered++;
        continue;
      }

      // New node already known on a source this user reads (#5729).
      if (await userReadsAnySourceAsync(userId, payload.knownOnSourceIds)) {
        filtered++;
        continue;
      }

      let urls: string[];
      let prefixWithNodeName: boolean;

      if (targetUserId !== undefined) {
        // #4020: resolve the delivery channel across ALL of this user's rows
        // (exact-source first, then '', then any remaining row) instead of
        // re-checking prefs[preferenceKey] against a single row — the check
        // service already established intent, so we only need "is there a
        // usable Apprise channel anywhere for this user".
        const resolved = await resolveAppriseTargetAsync(userId, effectiveSourceId);
        if (!resolved) {
          logger.debug(`⚠️  No usable Apprise channel for user ${userId} on any prefs row, skipping`);
          filtered++;
          continue;
        }
        urls = resolved.urls;
        prefixWithNodeName = resolved.prefixWithNodeName;
      } else {
        // Untargeted broadcasts (new node, traceroute, server events) keep the
        // original single-row, single-source gate.
        const prefs = await getUserNotificationPreferencesAsync(userId, effectiveSourceId);
        if (!prefs || !prefs.enableApprise || !prefs[preferenceKey]) {
          filtered++;
          continue;
        }

        // Check if user has Apprise URLs configured
        if (!prefs.appriseUrls || prefs.appriseUrls.length === 0) {
          logger.debug(`⚠️  No Apprise URLs configured for user ${userId}, skipping`);
          filtered++;
          continue;
        }
        urls = prefs.appriseUrls;
        prefixWithNodeName = prefs.prefixWithNodeName;
      }

      // Apply node name prefix if the resolved row has it enabled. For the
      // targeted path this uses the SAME row resolveAppriseTargetAsync picked
      // (not a re-query, which could land on a different row than the one
      // whose URLs we're sending to).
      const bodyToSend = targetUserId !== undefined
        ? (prefixWithNodeName && localNodeName ? `[${localNodeName}] ${payload.body}` : payload.body)
        : await applyNodeNamePrefixAsync(userId, payload.body, localNodeName, effectiveSourceId);
      const notificationPayload = bodyToSend !== payload.body
        ? { ...payload, body: bodyToSend }
        : payload;

      // Cross-source dedup (#5729), after every gate above passed for this
      // user: the first copy starts a 5 s hold, later copies add their source,
      // then one message goes out. An event with a `merged` text names every
      // source; without one it keeps the first copy's text.
      if (payload.dedup) {
        const dedup = payload.dedup;
        const recipient = appriseDedupRecipient(userId);
        const dedupSourceId = effectiveSourceId ?? '';
        const source: DedupSource = { sourceId: dedupSourceId, sourceName: payload.sourceName ?? dedupSourceId };
        const claim = notificationDedup.claim(recipient, dedup.key, source);
        if (claim.outcome === 'first') {
          notificationHold.start(recipient, dedup.key, source, async (sources) => {
            if (sources.length < 2 || !dedup.merged) {
              return this.sendNotificationToUrls(notificationPayload, urls);
            }
            const merged = dedup.merged(sources.map(s => s.sourceName));
            const mergedBody = prefixWithNodeName && localNodeName ? `[${localNodeName}] ${merged.body}` : merged.body;
            return this.sendNotificationToUrls({ ...notificationPayload, title: merged.title, body: mergedBody }, urls);
          });
          sent++;
        } else {
          if (claim.outcome === 'additional') notificationHold.join(recipient, dedup.key, source);
          filtered++;
        }
        continue;
      }

      // Send to user's specific URLs
      const success = await this.sendNotificationToUrls(notificationPayload, urls);
      if (success) {
        sent++;
      } else {
        failed++;
      }
    }

    logger.info(`📢 ${preferenceKey} Apprise broadcast complete: ${sent} sent, ${failed} failed, ${filtered} filtered`);
    return { sent, failed, filtered };
  }
}

export const appriseNotificationService = new AppriseNotificationService();
