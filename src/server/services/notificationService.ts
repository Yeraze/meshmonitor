import { logger } from '../../utils/logger.js';
import { getHardwareModelName } from '../../utils/nodeHelpers.js';
import { pushNotificationService } from './pushNotificationService.js';
import { appriseNotificationService, AppriseNotificationPayload } from './appriseNotificationService.js';
import { desktopNotificationService } from './desktopNotificationService.js';
import type { MessageTemplateContext } from '../../utils/notificationTemplate.js';
import type { NotificationDedupSpec } from './notificationDedup.js';
import type { NotificationMuteVenue } from '../utils/notificationFiltering.js';

/** #6306/#6341: " (+N more ...)" appended to a new-node alert after the gate dropped some. */
export function newNodeOverflowSuffix(n?: number): string {
  return n && n > 0 ? ` (+${n} more new nodes since the last alert)` : '';
}

export interface NotificationPayload {
  title: string;
  body: string;
  type?: 'info' | 'success' | 'warning' | 'failure' | 'error';
  /** Phase B: source this notification originated from (required). */
  sourceId: string;
  /** Phase B: human-readable source name used to prefix title/body. */
  sourceName: string;
  /** Navigation data for push notifications - allows opening specific channel/DM when clicked */
  data?: {
    type: 'channel' | 'dm';
    channelId?: number;
    messageId?: string;
    senderNodeId?: string;
  };
  /**
   * Message notifications only (#5593). When set, each delivery wrapper
   * renders the recipient's own title/body template from these values AFTER
   * its filter decision; `title`/`body` above are then only a fallback.
   */
  message?: MessageTemplateContext;
  /**
   * Cross-source dedup (#5729). When set, a recipient gets ONE notification
   * for this event however many sources raise it inside the window; see
   * `notificationDedup.ts`. Leave it unset for anything that is about the
   * source itself (source health), which must reach the user once per source.
   */
  dedup?: NotificationDedupSpec;
  /**
   * MeshCore keyed channel message (#5551): only recipients with access to this
   * channel key get the event. Server-side input; never sent on the wire.
   */
  keyFingerprint?: string | null;
  /**
   * Venue of an event that follows a mute (a mention): a recipient who muted
   * it is skipped. Server-side input; never sent on the wire.
   */
  muteVenue?: NotificationMuteVenue;
  /**
   * New-node alert (#5729, decision 5): sources where this node was already
   * known before this source announced it. A recipient who can read any of
   * them heard of the node from there first and is skipped. Server-side
   * input; never sent on the wire.
   */
  knownOnSourceIds?: string[];
}

export interface NotificationFilterContext {
  messageText: string;
  channelId: number;
  isDirectMessage: boolean;
  viaMqtt?: boolean;
  /** #5720: the packet is a protocol tapback (Meshtastic `emoji === 1`). */
  isTapback?: boolean;
  /** For DMs: the mute key (`mutedDMs.nodeUuid`): Meshtastic node id, MeshCore sender or room key. */
  nodeUuid?: string;
  /** MeshCore keyed channel message (#5551): recipient needs access to this key. */
  keyFingerprint?: string | null;
  /** Phase B: source this notification originated from (required). */
  sourceId: string;
  /** Phase B: human-readable source name. */
  sourceName: string;
}

export interface BroadcastResult {
  webPush: {
    sent: number;
    failed: number;
    filtered: number;
  };
  apprise: {
    sent: number;
    failed: number;
    filtered: number;
  };
  total: {
    sent: number;
    failed: number;
    filtered: number;
  };
}

/**
 * Unified Notification Service
 *
 * Dispatches notifications to both Web Push and Apprise based on user preferences.
 * Users can enable/disable each service independently, and both use the same filtering logic.
 */
class NotificationService {
  /**
   * Broadcast a notification to all enabled notification services
   * Automatically routes to Web Push and/or Apprise based on user preferences
   */
  public async broadcast(
    payload: NotificationPayload,
    filterContext: NotificationFilterContext
  ): Promise<BroadcastResult> {
    logger.debug(`📢 Broadcasting notification: "${payload.title}"`);

    // Dispatch to all services in parallel
    const results = await Promise.allSettled([
      // Web Push
      pushNotificationService.isAvailable()
        ? pushNotificationService.broadcastWithFiltering(payload, filterContext)
        : Promise.resolve({ sent: 0, failed: 0, filtered: 0 }),

      // Apprise
      appriseNotificationService.isAvailable()
        ? appriseNotificationService.broadcastWithFiltering(
            {
              title: payload.title,
              body: payload.body,
              type: payload.type,
              sourceId: payload.sourceId,
              sourceName: payload.sourceName,
              message: payload.message,
              dedup: payload.dedup
            } as AppriseNotificationPayload,
            filterContext
          )
        : Promise.resolve({ sent: 0, failed: 0, filtered: 0 }),

      // Desktop (native OS notifications)
      desktopNotificationService.isAvailable()
        ? desktopNotificationService.broadcastWithFiltering(
            {
              title: payload.title,
              body: payload.body,
              type: payload.type,
              sourceId: payload.sourceId,
              sourceName: payload.sourceName,
              message: payload.message,
              dedup: payload.dedup
            },
            filterContext
          )
        : Promise.resolve({ sent: 0, failed: 0, filtered: 0 })
    ]);

    // Extract results (handling rejections gracefully)
    const webPushResult = results[0].status === 'fulfilled'
      ? results[0].value
      : { sent: 0, failed: 0, filtered: 0 };

    const appriseResult = results[1].status === 'fulfilled'
      ? results[1].value
      : { sent: 0, failed: 0, filtered: 0 };

    const desktopResult = results[2].status === 'fulfilled'
      ? results[2].value
      : { sent: 0, failed: 0, filtered: 0 };

    // Log any failures
    if (results[0].status === 'rejected') {
      logger.error('❌ Web Push broadcast failed:', results[0].reason);
    }
    if (results[1].status === 'rejected') {
      logger.error('❌ Apprise broadcast failed:', results[1].reason);
    }
    if (results[2].status === 'rejected') {
      logger.error('❌ Desktop notification broadcast failed:', results[2].reason);
    }

    // Calculate totals
    const total = {
      sent: webPushResult.sent + appriseResult.sent + desktopResult.sent,
      failed: webPushResult.failed + appriseResult.failed + desktopResult.failed,
      filtered: webPushResult.filtered + appriseResult.filtered + desktopResult.filtered
    };

    logger.info(
      `📊 Broadcast complete: ${total.sent} sent, ${total.failed} failed, ${total.filtered} filtered ` +
      `(Push: ${webPushResult.sent}/${webPushResult.failed}/${webPushResult.filtered}, ` +
      `Apprise: ${appriseResult.sent}/${appriseResult.failed}/${appriseResult.filtered}, ` +
      `Desktop: ${desktopResult.sent}/${desktopResult.failed}/${desktopResult.filtered})`
    );

    return {
      webPush: webPushResult,
      apprise: appriseResult,
      total
    };
  }

  /**
   * Get availability status of notification services
   */
  public getServiceStatus(): {
    webPush: boolean;
    apprise: boolean;
    desktop: boolean;
    anyAvailable: boolean;
  } {
    const webPush = pushNotificationService.isAvailable();
    const apprise = appriseNotificationService.isAvailable();
    const desktop = desktopNotificationService.isAvailable();

    return {
      webPush,
      apprise,
      desktop,
      // Desktop counts: a desktop-only install must still get messages.
      anyAvailable: webPush || apprise || desktop
    };
  }

  /**
   * Send notification for newly discovered node (bypasses normal filtering)
   * Only sends if user has notifyOnNewNode enabled.
   * Called when a node transitions from incomplete to complete (has longName, shortName, hwModel).
   */
  public async notifyNewNode(
    nodeId: string,
    longName: string,
    shortName: string,
    hwModel: number | undefined,
    hopsAway: number | undefined,
    sourceId: string,
    sourceName: string,
    /**
     * #5729, decision 5: each source announces a node once; a user gets the
     * alert from the first source THEY can read that heard it. `knownOnSourceIds`
     * lists the sources that knew the node before this one.
     */
    opts: { nodeNum?: number; knownOnSourceIds?: string[]; suppressedCount?: number } = {},
  ): Promise<void> {
    try {
      const hopsText = hopsAway !== undefined ? ` (${hopsAway} ${hopsAway === 1 ? 'hop' : 'hops'} away)` : '';
      const hwModelText = hwModel !== undefined ? ` - ${getHardwareModelName(hwModel) || 'Unknown'}` : '';
      // #4845: title carries the service, body says which instance detected it.
      const moreText = newNodeOverflowSuffix(opts.suppressedCount);
      const title = `New Meshtastic Node Detected`;
      const payload: NotificationPayload = {
        title,
        body: `${longName} (${shortName}) detected by ${sourceName}${hwModelText}${hopsText}${moreText}`,
        type: 'info',
        sourceId,
        sourceName,
        ...(opts.knownOnSourceIds && opts.knownOnSourceIds.length > 0 ? { knownOnSourceIds: opts.knownOnSourceIds } : {}),
        // Two sources completing the node at the same moment: one alert per
        // recipient, naming both (the 5 s hold / silent push update).
        ...(opts.nodeNum !== undefined ? {
          dedup: {
            key: `meshtastic-new-node:${opts.nodeNum >>> 0}`,
            merged: (names: string[]) => ({ title, body: `${longName} (${shortName}) detected by ${names.join(', ')}${hwModelText}${hopsText}${moreText}` }),
          },
        } : {}),
      };

      // Send to users with notifyOnNewNode enabled, scoped to this source
      await Promise.allSettled([
        pushNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, undefined, sourceId),
        appriseNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, undefined, sourceId),
        desktopNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, sourceId)
      ]);

      logger.info(`📤 Sent new node notification for ${longName} (${shortName}) [${nodeId}] on ${sourceId}`);
    } catch (error) {
      logger.error('❌ Error sending new node notification:', error);
    }
  }

  /**
   * Send a "new node discovered" notification for a MeshCore source
   * (bypasses normal filtering). Only sends if the user has notifyOnNewNode
   * enabled for this source. MeshCore advertises a display name and a device
   * type (Companion / Repeater / Room Server) but has no Meshtastic-style
   * shortName, hardware model, or hops-away count, so the payload is built from
   * the fields MeshCore actually provides. The caller is responsible for
   * firing this only the first time a node is discovered (see meshcoreManager
   * contact-advert handling), so there is no incomplete→complete gating here.
   */
  public async notifyNewMeshCoreNode(
    publicKey: string,
    displayName: string,
    deviceTypeLabel: string | undefined,
    sourceId: string,
    sourceName: string,
    /** #6306: nodes the new-node alert gate dropped since the last alert (appended as "(+N more)"). */
    suppressedCount?: number
  ): Promise<void> {
    try {
      const typeText = deviceTypeLabel ? ` - ${deviceTypeLabel}` : '';
      const moreText = newNodeOverflowSuffix(suppressedCount);
      const title = `New MeshCore Device Detected`;
      // #4845: title carries the service, body says which instance detected it.
      const payload: NotificationPayload = {
        title,
        body: `${displayName} detected by ${sourceName}${typeText}${moreText}`,
        type: 'info',
        sourceId,
        sourceName,
        // #5729: each MeshCore source keeps its own "already announced" set,
        // so two sources that hear the same advert both get here. The public
        // key is the device's identity on every source.
        dedup: {
          key: `meshcore-new-node:${publicKey}`,
          merged: (names) => ({ title, body: `${displayName} detected by ${names.join(', ')}${typeText}${moreText}` }),
        },
      };

      // Send to users with notifyOnNewNode enabled, scoped to this source
      await Promise.allSettled([
        pushNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, undefined, sourceId),
        appriseNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, undefined, sourceId),
        desktopNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, sourceId)
      ]);

      logger.info(`📤 Sent new MeshCore node notification for ${displayName} [${publicKey.substring(0, 16)}…] on ${sourceId}`);
    } catch (error) {
      logger.error('❌ Error sending new MeshCore node notification:', error);
    }
  }

  /**
   * Send a new-destination alert for a Reticulum source (#6341 P3). The caller
   * (`reticulumNewDestinationAlert`) applies the LXMF filter and the persisted gate.
   */
  public async notifyNewReticulumDestination(
    destinationHash: string,
    displayName: string,
    hops: number | null,
    sourceId: string,
    sourceName: string,
    /** Destinations the new-node alert gate dropped since the last alert (appended as "(+N more)"). */
    suppressedCount?: number
  ): Promise<void> {
    try {
      const hopsText = hops !== null && hops !== undefined ? ` (${hops} ${hops === 1 ? 'hop' : 'hops'})` : '';
      const moreText = newNodeOverflowSuffix(suppressedCount);
      const title = 'New Reticulum Destination Detected';
      const payload: NotificationPayload = {
        title,
        body: `${displayName} detected by ${sourceName}${hopsText}${moreText}`,
        type: 'info',
        sourceId,
        sourceName,
        dedup: {
          key: `reticulum-new-node:${destinationHash}`,
          merged: (names) => ({ title, body: `${displayName} detected by ${names.join(', ')}${hopsText}${moreText}` }),
        },
      };

      await Promise.allSettled([
        pushNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, undefined, sourceId),
        appriseNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, undefined, sourceId),
        desktopNotificationService.broadcastToPreferenceUsers('notifyOnNewNode', payload, sourceId)
      ]);

      logger.info(`📤 Sent new Reticulum destination notification for ${displayName} [${destinationHash.substring(0, 16)}] on ${sourceId}`);
    } catch (error) {
      logger.error('❌ Error sending new Reticulum destination notification:', error);
    }
  }

  /**
   * Send notification for successful traceroute (bypasses normal filtering)
   * Only sends if user has notifyOnTraceroute enabled
   *
   * `fromNodeId` is the node that ASKED and `toNodeId` the node that answered,
   * so the title reads the way the trace ran. The caller holds a reply
   * packet, whose own from/to are the other way round.
   */
  public async notifyTraceroute(
    fromNodeId: string,
    toNodeId: string,
    routeText: string,
    sourceId: string,
    sourceName: string,
    /**
     * An AUTOMATIC trace (MeshCore auto-pathfinding, scheduled traces,
     * Automation Engine) goes only to users with `notifyOnAutoTrace` on
     * (default off, 4.17.3 review M3). User-started traces keep
     * `notifyOnTraceroute`.
     */
    opts: { automatic?: boolean } = {},
  ): Promise<void> {
    const preferenceKey = opts.automatic ? 'notifyOnAutoTrace' : 'notifyOnTraceroute';
    try {
      const payload: NotificationPayload = {
        // Source once (#5593): on the body, where a long node pair in the
        // title cannot push it off the screen.
        title: `🗺️ Traceroute: ${fromNodeId} → ${toNodeId}`,
        body: `[${sourceName}] ${routeText}`,
        type: 'success',
        sourceId,
        sourceName
      };

      // Send to users with the matching preference enabled, scoped to this source
      await Promise.allSettled([
        pushNotificationService.broadcastToPreferenceUsers(preferenceKey, payload, undefined, sourceId),
        appriseNotificationService.broadcastToPreferenceUsers(preferenceKey, payload, undefined, sourceId),
        desktopNotificationService.broadcastToPreferenceUsers(preferenceKey, payload, sourceId)
      ]);

      logger.info(`📤 Sent traceroute notification for ${fromNodeId} → ${toNodeId} on ${sourceId}`);
    } catch (error) {
      logger.error('❌ Error sending traceroute notification:', error);
    }
  }

  /**
   * Broadcast to users who have a specific preference enabled
   * Phase C: scoped to a specific sourceId (preferences and permissions are per-source)
   * Optionally target a specific user ID
   *
   * #4020: returns an aggregated sent/failed/filtered count across all
   * sub-services so callers (e.g. lowBatteryNotificationService,
   * inactiveNodeNotificationService) can tell whether a matched alert
   * actually reached anyone, instead of firing-and-forgetting.
   */
  public async broadcastToPreferenceUsers(
    preferenceKey: 'notifyOnNewNode' | 'notifyOnTraceroute' | 'notifyOnInactiveNode' | 'notifyOnLowBattery' | 'notifyOnServerEvents' | 'notifyOnWaypoint' | 'notifyOnMention' | 'notifyOnAutoTrace' | 'notifyOnReply',
    payload: NotificationPayload,
    targetUserId?: number
  ): Promise<{ sent: number; failed: number; filtered: number }> {
    // Send to users with the preference enabled, scoped to the payload's sourceId
    const results = await Promise.allSettled([
      pushNotificationService.broadcastToPreferenceUsers(preferenceKey, payload, targetUserId, payload.sourceId),
      appriseNotificationService.broadcastToPreferenceUsers(preferenceKey, payload, targetUserId, payload.sourceId),
      desktopNotificationService.broadcastToPreferenceUsers(preferenceKey, payload, payload.sourceId)
    ]);

    const totals = { sent: 0, failed: 0, filtered: 0 };
    for (const result of results) {
      if (result.status === 'fulfilled' && result.value) {
        totals.sent += result.value.sent ?? 0;
        totals.failed += result.value.failed ?? 0;
        totals.filtered += result.value.filtered ?? 0;
      }
    }
    return totals;
  }
}

export const notificationService = new NotificationService();
