/**
 * MeshCore API Routes — messaging group
 *
 * Message history (list/channel/counts/delete variants), send, and room
 * server login/post/sync-config. Extracted verbatim from the former
 * monolithic `meshcoreRoutes.ts` (epic #3962 Task 4.3).
 *
 * Within-group source order is load-bearing: `/messages/:messageId` stays
 * AFTER `/messages/channel/*` and `/messages/conversation/*` so the more
 * specific two-segment paths win the route match first.
 */

import { Router, Request, Response } from 'express';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { meshcoreReceiptTimeMs } from '../../utils/meshcoreMessageTime.js';
import { meshcoreMessageFilter } from '../services/meshcoreMessageFilter.js';
import { requireAuth, optionalAuth, requirePermission, hasPermission } from '../auth/authMiddleware.js';
import { meshcoreDeviceLimiter, messageLimiter } from '../middleware/rateLimiters.js';
import { getMeshCoreCredentialStore } from '../services/meshcoreCredentialStore.js';
import { isRoomSyncAutoDisabled } from '../services/meshcoreRoomSyncScheduler.js';
import { failContactNotOnDevice, managerFor, VALIDATION, isValidPublicKey, isValidMessage, auditMeshcoreEvent,
  requireMeshcoreChannelAccess, canAccessMeshcoreChannel, requireMeshcoreTx, failIfTxDisabled,
  startTrackedLogin, respondLoginCancelled } from './meshcoreRouteShared.js';
import { ROOM_CLEAR_COOLDOWN_MS, type MeshCoreLoginRetryOutcome } from '../meshcoreManager.js';
import { meshcoreMessageByteCap, meshcoreChannelTextCap } from '../constants/meshcoreMessageLimits.js';
import { extendRequestTimeout } from '../middleware/requestTimeout.js';
import { ok, fail } from '../utils/apiResponse.js';
import { resolveMeshcoreKeyAccess, filterKeyedMessages } from '../utils/meshcoreKeyAccess.js';
import type { MeshCoreKeyAccessFilter } from '../../db/repositories/index.js';
import { isMeshCoreResendError, MESHCORE_RESEND_ERROR_STATUS } from '../errors/meshcoreResendError.js';
import { isMeshCoreSenderNameError, MESHCORE_SENDER_NAME_ERROR_STATUS } from '../errors/meshcoreSenderNameError.js';
import { decideSenderName } from '../utils/meshcoreSenderNameRequest.js';
import { readSenderNamePolicy } from '../utils/meshcoreSenderNamePolicy.js';
import { MIN_RAW_PACKET_FW_VER } from '../meshcoreNativeBackend.js';
import { isMeshCoreReactionError, MESHCORE_REACTION_ERROR_STATUS } from '../errors/meshcoreReactionError.js';
import { isMcoImageCandidate } from '../../utils/mcoImage/detect.js';
import { mcoImageBudget, measureMcoMessage } from '../../utils/mcoImage/imageBudget.js';

// Room-server login retries over RF can legitimately run past the 30s
// default socket timeout; extend it so the caller gets the real result
// instead of a dropped-socket 504.
/** Room login retry: multiple attempts over RF, each up to ~35s. */
const ROOM_LOGIN_TIMEOUT_MS = 120_000;

const router = Router({ mergeParams: true });

/**
 * After a successful interactive room login: clear the stale failure record
 * and switch back on an auto-sync the scheduler had switched off (#6673),
 * when the scheduler's own next login would succeed — that is, unless a
 * DIFFERENT saved password is still on file (it would just be refused again).
 * Best-effort; returns whether auto-sync was switched back on.
 */
async function reenableRoomSyncAfterLogin(
  sourceId: string,
  publicKey: string,
  passwordThatWorked: string,
): Promise<boolean> {
  try {
    const config = await databaseService.meshcore.getRoomSyncConfig(sourceId, publicKey);
    let reenable = !!config && isRoomSyncAutoDisabled(config);
    if (reenable) {
      const saved = await getMeshCoreCredentialStore().loadRoom(sourceId, publicKey);
      reenable = !(saved.kind === 'ok' && saved.password !== passwordThatWorked);
    }
    await databaseService.meshcore.clearRoomSyncFailure(sourceId, publicKey, { reenable });
    if (reenable) {
      logger.info(`[API] Room ${publicKey.substring(0, 12)}… login succeeded — auto-sync switched back on`);
    }
    return reenable;
  } catch (err) {
    logger.debug('[API] Could not clear room sync failure state:', err);
    return false;
  }
}

/**
 * GET /api/meshcore/messages
 * Get recent messages. Optional ?since=<ms-timestamp> returns only messages newer than that time.
 */
router.get('/messages', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    let limit = parseInt(req.query.limit as string || '50', 10);
    // Validate and clamp limit to reasonable bounds
    if (isNaN(limit) || limit < 1) {
      limit = 50;
    } else if (limit > VALIDATION.MAX_MESSAGE_LIMIT) {
      limit = VALIDATION.MAX_MESSAGE_LIMIT;
    }
    const sinceRaw = req.query.since as string | undefined;
    const since = sinceRaw ? parseInt(sinceRaw, 10) : undefined;
    const manager = managerFor(req, res);
    // #5551: hide repeater-decrypted channel messages whose key the caller
    // cannot read on the source that holds it.
    const keyAccess = await resolveMeshcoreKeyAccess(req.user);
    let messages = filterKeyedMessages(manager.getRecentMessages(limit), keyAccess);
    if (since !== undefined && !isNaN(since)) {
      messages = messages.filter(m => m.timestamp > since);
    }
    // Ignore / Block (#5408): computed from the current lists at read time.
    messages = meshcoreMessageFilter.annotate(req.params.id, messages, manager.getLocalNode?.()?.publicKey);
    res.json({
      success: true,
      data: messages,
      count: messages.length,
    });
  } catch (error) {
    logger.error('[API] Error getting messages:', error);
    res.status(500).json({ success: false, error: 'Failed to get messages' });
  }
});

/**
 * GET /api/meshcore/messages/channel/:idx
 * Per-channel message backlog. Unlike /messages (a global recent-tail shared by
 * every channel and DM), this returns just channel :idx's history — so a busy
 * channel can't push another channel's messages out of the visible window.
 *
 * Supports `offset` for infinite-scroll pagination (load-older-on-scroll-to-top,
 * #4460), mirroring the Meshtastic `/api/messages/channel/:channel` endpoint.
 * `hasMore` in the response tells the client whether an older page exists.
 */
router.get('/messages/channel/:idx', optionalAuth(), requireMeshcoreChannelAccess('read'), async (req: Request, res: Response) => {
  try {
    const idx = parseInt(req.params.idx, 10);
    if (isNaN(idx) || idx < 0) {
      return res.status(400).json({ success: false, error: 'idx must be a non-negative integer' });
    }
    let limit = parseInt(req.query.limit as string || '100', 10);
    if (isNaN(limit) || limit < 1) {
      limit = 100;
    } else if (limit > VALIDATION.MAX_MESSAGE_LIMIT) {
      limit = VALIDATION.MAX_MESSAGE_LIMIT;
    }
    let offset = parseInt(req.query.offset as string || '0', 10);
    if (isNaN(offset) || offset < 0) {
      offset = 0;
    } else if (offset > VALIDATION.MAX_MESSAGE_OFFSET) {
      offset = VALIDATION.MAX_MESSAGE_OFFSET;
    }
    // The manager already reverses the DB's newest-first rows to oldest-first
    // (see MeshCoreManager.getChannelMessages), so `page` here is ascending.
    // Fetch limit+1 to detect whether an older page exists without a
    // separate COUNT query.
    const manager = managerFor(req, res);
    const keyAccess = await resolveMeshcoreKeyAccess(req.user);
    const page = await manager.getChannelMessages(idx, limit + 1, offset, keyAccess);
    const hasMore = page.length > limit;
    // The extra lookahead row is the oldest one in this ascending array —
    // i.e. index 0 — so drop it to send exactly `limit` messages, still
    // oldest-first, to the client.
    const messages = meshcoreMessageFilter.annotate(
      req.params.id,
      hasMore ? page.slice(1) : page,
      manager.getLocalNode?.()?.publicKey,
    );
    res.json({
      success: true,
      data: messages,
      count: messages.length,
      hasMore,
    });
  } catch (error) {
    logger.error('[API] Error getting channel messages:', error);
    res.status(500).json({ success: false, error: 'Failed to get channel messages' });
  }
});

/**
 * Unread counts exclude ignored messages (#5408). The per-channel latest
 * timestamp is a DB aggregate that knows nothing of the lists, so when this
 * source has any entries, look at each channel's newest page and take the
 * newest message that is not filtered. A channel whose newest page is all
 * ignored drops out of the map (no unread dot).
 */
const IGNORE_SCAN_PAGE = 50;
async function latestExcludingIgnored(
  sourceId: string,
  manager: { getChannelMessages(idx: number, limit: number, offset: number, keyAccess?: MeshCoreKeyAccessFilter): Promise<Array<{ timestamp: number; receivedAt?: number; fromPublicKey: string; fromName?: string; text: string; messageType?: string; reactionEmoji?: string | null; filtered?: 'ignore' | 'block' }>>; getLocalNode(): { publicKey?: string } | null },
  latest: Record<number, number>,
  keyAccess?: MeshCoreKeyAccessFilter,
): Promise<Record<number, number>> {
  if (!sourceId || !meshcoreMessageFilter.hasEntries(sourceId)) return latest;
  const selfKey = manager.getLocalNode?.()?.publicKey;
  const out: Record<number, number> = {};
  await Promise.all(Object.keys(latest).map(async (k) => {
    const idx = Number(k);
    const page = meshcoreMessageFilter.annotate(sourceId, await manager.getChannelMessages(idx, IGNORE_SCAN_PAGE, 0, keyAccess), selfKey);
    let newest = 0;
    for (const m of page) {
      // A reaction row never counts toward the unread dot (#5759).
      const ts = meshcoreReceiptTimeMs(m);
      if (!m.filtered && !m.reactionEmoji && ts > newest) newest = ts;
    }
    if (newest > 0) out[idx] = newest;
  }));
  return out;
}

/**
 * GET /api/meshcore/messages/channel-counts?channels=0,1,2
 * Total persisted message count per channel index, for the channel-list badges.
 * Accurate per channel (not the capped in-memory pool). Also returns the latest
 * message timestamp per channel (`latestTimestamps`) for the unread indicator
 * (#3703) — channels with no messages are omitted from that map.
 */
router.get('/messages/channel-counts', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const raw = (req.query.channels as string | undefined) ?? '';
    const indices = raw
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n >= 0);
    // De-dupe and cap to a sane number of channels per request.
    const requested = Array.from(new Set(indices)).slice(0, 64);

    // This endpoint takes a LIST, so a single all-or-nothing gate is wrong: a
    // user who can read one channel would get a 403 for asking about several.
    // Filter to the channels they may read and answer for those — an empty
    // result leaks nothing.
    const user = (req as Request & { user?: { id: number; isAdmin?: boolean } }).user;
    if (!user) {
      return res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
    }
    const sourceId = typeof req.params.id === 'string' && req.params.id.length > 0
      ? req.params.id
      : undefined;
    const unique = user.isAdmin
      ? requested
      : (await Promise.all(
          requested.map(async (idx) =>
            (await canAccessMeshcoreChannel(user.id, idx, 'read', sourceId)) ? idx : null),
        )).filter((idx): idx is number => idx !== null);

    const manager = managerFor(req, res);
    // #5551: counts and unread markers must not reveal keyed traffic either.
    const keyAccess = await resolveMeshcoreKeyAccess(user);
    const [counts, rawLatest] = unique.length > 0
      ? await Promise.all([
          manager.getChannelMessageCounts(unique, keyAccess),
          manager.getChannelLatestTimestamps(unique, keyAccess),
        ])
      : [{}, {}];
    const latestTimestamps = await latestExcludingIgnored(
      sourceId ?? '',
      manager,
      rawLatest as Record<number, number>,
      keyAccess,
    );
    res.json({ success: true, counts, latestTimestamps });
  } catch (error) {
    logger.error('[API] Error getting channel message counts:', error);
    res.status(500).json({ success: false, error: 'Failed to get channel message counts' });
  }
});

/**
 * GET /api/sources/:id/meshcore/messages/dm-peers
 * DM threads that have stored history, with their latest DM time (#6186). The
 * thread list is built from this server query rather than the shared
 * 100-message window, so a thread never drops out under channel traffic.
 * Registered before /messages/:messageId so the specific path wins.
 */
router.get('/messages/dm-peers', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const peers = await managerFor(req, res).getDmPeers();
    res.json({ success: true, data: peers });
  } catch (error) {
    logger.error('[API] Error getting MeshCore DM peers:', error);
    res.status(500).json({ success: false, error: 'Failed to get DM peers' });
  }
});

/**
 * GET /api/sources/:id/meshcore/messages/room-stats
 * Per-room post count + latest-post time (#6186), straight from the DB so the
 * room list's counts/ordering don't depend on the shared 100-message window.
 */
router.get('/messages/room-stats', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const stats = await managerFor(req, res).getRoomStats();
    res.json({ success: true, data: stats });
  } catch (error) {
    logger.error('[API] Error getting MeshCore room stats:', error);
    res.status(500).json({ success: false, error: 'Failed to get room stats' });
  }
});

/**
 * GET /api/sources/:id/meshcore/messages/dm/:publicKey
 * Per-peer DM backlog (#6186). Unlike /messages (a global recent-tail shared by
 * every channel and DM), this returns just this conversation's history, so a
 * busy channel can't push a DM thread out of the visible window. `publicKey`
 * may be a pubkey prefix or full 64-hex key; the match is prefix-aware both
 * directions (inbound DMs store a sender prefix). Supports `offset` for
 * load-older paging (#4460); `hasMore` says whether an older page exists.
 * Registered before /messages/:messageId so the two-segment path wins.
 */
router.get('/messages/dm/:publicKey', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const publicKey = String(req.params.publicKey || '').toLowerCase();
    if (!/^[0-9a-f]{2,64}$/.test(publicKey)) {
      return res.status(400).json({ success: false, error: 'publicKey must be a hex string' });
    }
    let limit = parseInt(req.query.limit as string || '100', 10);
    if (isNaN(limit) || limit < 1) {
      limit = 100;
    } else if (limit > VALIDATION.MAX_MESSAGE_LIMIT) {
      limit = VALIDATION.MAX_MESSAGE_LIMIT;
    }
    let offset = parseInt(req.query.offset as string || '0', 10);
    if (isNaN(offset) || offset < 0) {
      offset = 0;
    } else if (offset > VALIDATION.MAX_MESSAGE_OFFSET) {
      offset = VALIDATION.MAX_MESSAGE_OFFSET;
    }
    // The manager reverses the DB's newest-first rows to oldest-first, so the
    // extra lookahead row (limit+1) is the oldest one — index 0 — drop it.
    const manager = managerFor(req, res);
    const keyAccess = await resolveMeshcoreKeyAccess(req.user);
    const page = await manager.getConversationMessages(publicKey, limit + 1, offset, keyAccess);
    const hasMore = page.length > limit;
    const messages = meshcoreMessageFilter.annotate(
      req.params.id,
      hasMore ? page.slice(1) : page,
      manager.getLocalNode?.()?.publicKey,
    );
    res.json({ success: true, data: messages, count: messages.length, hasMore });
  } catch (error) {
    logger.error('[API] Error getting MeshCore DM messages:', error);
    res.status(500).json({ success: false, error: 'Failed to get DM messages' });
  }
});

/**
 * GET /api/sources/:id/meshcore/messages/room/:publicKey
 * Per-room post backlog (#6186). Same shape as /messages/dm/:publicKey, but
 * room posts keep SENDER-time order (#5973). `offset` pages further back.
 * Registered before /messages/:messageId so the two-segment path wins.
 */
router.get('/messages/room/:publicKey', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const publicKey = String(req.params.publicKey || '').toLowerCase();
    if (!/^[0-9a-f]{2,64}$/.test(publicKey)) {
      return res.status(400).json({ success: false, error: 'publicKey must be a hex string' });
    }
    let limit = parseInt(req.query.limit as string || '100', 10);
    if (isNaN(limit) || limit < 1) {
      limit = 100;
    } else if (limit > VALIDATION.MAX_MESSAGE_LIMIT) {
      limit = VALIDATION.MAX_MESSAGE_LIMIT;
    }
    let offset = parseInt(req.query.offset as string || '0', 10);
    if (isNaN(offset) || offset < 0) {
      offset = 0;
    } else if (offset > VALIDATION.MAX_MESSAGE_OFFSET) {
      offset = VALIDATION.MAX_MESSAGE_OFFSET;
    }
    const manager = managerFor(req, res);
    const keyAccess = await resolveMeshcoreKeyAccess(req.user);
    const page = await manager.getRoomMessages(publicKey, limit + 1, offset, keyAccess);
    const hasMore = page.length > limit;
    const messages = meshcoreMessageFilter.annotate(
      req.params.id,
      hasMore ? page.slice(1) : page,
      manager.getLocalNode?.()?.publicKey,
    );
    res.json({ success: true, data: messages, count: messages.length, hasMore });
  } catch (error) {
    logger.error('[API] Error getting MeshCore room messages:', error);
    res.status(500).json({ success: false, error: 'Failed to get room messages' });
  }
});

/**
 * DELETE /api/sources/:id/meshcore/messages
 * Purge EVERY MeshCore message (channel + DM) for this source (#3981). The
 * MeshCore analogue of the Meshtastic "purge all messages" admin action.
 * Scoped to `:id` via requirePermission — never touches other sources.
 */
router.delete('/messages', requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const deletedCount = await managerFor(req, res).purgeAllMessages();
    auditMeshcoreEvent(req, 'meshcore_messages_purged', 'messages', {
      sourceId: req.params.id,
      deletedCount,
    });
    res.json({ success: true, message: 'All MeshCore messages purged', deletedCount });
  } catch (error) {
    logger.error('[API] Error purging MeshCore messages:', error);
    res.status(500).json({ success: false, error: 'Failed to purge messages' });
  }
});

/**
 * DELETE /api/sources/:id/meshcore/messages/channel/:idx
 * Clear every message on a channel index for this source (#3981). Registered
 * before /messages/:id so the two-segment path wins the route match.
 */
router.delete('/messages/channel/:idx', requireAuth(), requireMeshcoreChannelAccess('write'), async (req: Request, res: Response) => {
  try {
    const idx = parseInt(req.params.idx, 10);
    if (isNaN(idx) || idx < 0) {
      return res.status(400).json({ success: false, error: 'idx must be a non-negative integer' });
    }
    const deletedCount = await managerFor(req, res).purgeChannelMessages(idx);
    auditMeshcoreEvent(req, 'meshcore_channel_messages_cleared', 'messages', {
      sourceId: req.params.id,
      channelIdx: idx,
      deletedCount,
    });
    res.json({ success: true, message: 'Channel messages cleared', channelIdx: idx, deletedCount });
  } catch (error) {
    logger.error('[API] Error clearing MeshCore channel messages:', error);
    res.status(500).json({ success: false, error: 'Failed to clear channel messages' });
  }
});

/**
 * DELETE /api/sources/:id/meshcore/messages/conversation/:publicKey
 * Clear a whole DM conversation for this source (#3981). `publicKey` may be a
 * pubkey prefix or full 64-hex key; the manager resolves the id set with the
 * same prefix match the UI uses. Registered before /messages/:id.
 */
router.delete('/messages/conversation/:publicKey', requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const publicKey = String(req.params.publicKey || '').toLowerCase();
    if (!/^[0-9a-f]{2,64}$/.test(publicKey)) {
      return res.status(400).json({ success: false, error: 'publicKey must be a hex string' });
    }
    const deletedCount = await managerFor(req, res).purgeConversation(publicKey);
    auditMeshcoreEvent(req, 'meshcore_dm_conversation_cleared', 'messages', {
      sourceId: req.params.id,
      publicKey,
      deletedCount,
    });
    res.json({ success: true, message: 'Conversation cleared', publicKey, deletedCount });
  } catch (error) {
    logger.error('[API] Error clearing MeshCore conversation:', error);
    res.status(500).json({ success: false, error: 'Failed to clear conversation' });
  }
});

/**
 * DELETE /api/sources/:id/meshcore/messages/:messageId
 * Delete a single MeshCore message by id, scoped to this source (#3981).
 * NB: the path param is `:messageId`, NOT `:id` — the router is mounted under
 * `/api/sources/:id/meshcore`, so a `:id` here would shadow the source id in
 * `req.params.id` (breaking manager lookup and permission scoping).
 */
router.delete('/messages/:messageId', requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const messageId = String(req.params.messageId || '');
    if (!messageId) {
      return res.status(400).json({ success: false, error: 'message id is required' });
    }
    const deleted = await managerFor(req, res).deleteStoredMessage(messageId);
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Message not found' });
    }
    auditMeshcoreEvent(req, 'meshcore_message_deleted', 'messages', {
      sourceId: req.params.id,
      messageId,
    });
    res.json({ success: true, message: 'Message deleted', id: messageId });
  } catch (error) {
    logger.error('[API] Error deleting MeshCore message:', error);
    res.status(500).json({ success: false, error: 'Failed to delete message' });
  }
});

/**
 * GET /api/sources/:id/meshcore/sender-names (#6341 P4)
 * The sender names a sender may pick: `{ enabled, allowedNames, firmwareSupported }`.
 * Passes on `messages:write`, `automation:write` or `configuration:read` for the
 * source, so composers and automation editors can fill a picker without the
 * config grant. Disabled returns an empty list, so the list stays hidden.
 */
router.get('/sender-names', requireAuth(), async (req: Request, res: Response) => {
  try {
    const sourceId = req.params.id;
    const user = req.user;
    const allowed = !!user && (
      await hasPermission(user, 'messages', 'write', sourceId) ||
      await hasPermission(user, 'automation', 'write', sourceId) ||
      await hasPermission(user, 'configuration', 'read', sourceId)
    );
    if (!allowed) return fail(res, 403, 'FORBIDDEN', 'Insufficient permissions');
    const policy = await readSenderNamePolicy(sourceId);
    const ver = managerFor(req, res).getLocalNode()?.firmwareVer;
    return ok(res, {
      enabled: policy.enabled,
      allowedNames: policy.enabled ? policy.allowedNames : [],
      firmwareSupported: typeof ver === 'number' && ver >= MIN_RAW_PACKET_FW_VER,
    });
  } catch (error) {
    logger.error('[API] Error reading usable sender names:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Failed to read setting');
  }
});

/**
 * POST /api/meshcore/messages/send
 * Send a message
 * Requires authentication - sends data over mesh network
 */
router.post('/messages/send', messageLimiter, requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { text, toPublicKey, channelIdx, scope, senderName } = req.body;

    // Per-context byte limit. DM: 160. Channel: 160 minus the "<node name>: "
    // prefix the firmware writes into the same buffer (#6303); scope does not
    // use text room. Unknown name falls back to the worst case.
    const isDm = toPublicKey !== undefined && toPublicKey !== null && toPublicKey !== '';
    // With a senderName the byte cap is checked below against the raw cap.
    const localCap = meshcoreMessageByteCap({
      isDm,
      nodeName: isDm ? undefined : managerFor(req, res).getLocalNode()?.name,
    });
    // A channel send with a senderName string skips the node-name cap here: a
    // name much shorter than the node's has a different cap, checked against
    // the raw cap below (#6341 P4). A name that turns out to mean "no override"
    // is held to the node-name cap after the decision.
    const nameGivesOwnCap = !isDm && typeof senderName === 'string';
    let msgMaxBytes = nameGivesOwnCap ? meshcoreMessageByteCap({ isDm: true }) : localCap;

    // One MCOimg picture on a channel (#6680): when it goes as group data it is
    // held to the 165-byte datagram budget, not the text cap, using the same
    // helper as the composer. A picture that fits only as group data on a radio
    // without CMD_SEND_CHANNEL_DATA is refused, never sent as cut-off text.
    const channelPicture = !isDm && !nameGivesOwnCap
      && channelIdx !== undefined && channelIdx !== null
      && typeof text === 'string' && isMcoImageCandidate(text);
    if (channelPicture) {
      const mgr = managerFor(req, res);
      const localName = mgr.getLocalNode()?.name ?? '';
      const asData = measureMcoMessage(text, mcoImageBudget(localCap, localName));
      const textBytes = Buffer.byteLength(text, 'utf8');
      if (await mgr.supportsChannelData()) {
        if (asData.bytes > asData.limit) {
          return fail(res, 400, 'PICTURE_TOO_LARGE', `Picture is ${asData.bytes} bytes as channel data (max ${asData.limit})`);
        }
        // isValidMessage below still checks the text itself; the picture text
        // cap (512) bounds it.
        msgMaxBytes = Math.max(localCap, textBytes);
      } else if (textBytes > localCap && asData.bytes <= asData.limit) {
        return fail(
          res,
          400,
          'CHANNEL_DATA_UNSUPPORTED',
          `This picture fits only as channel data, which this radio cannot send (needs MeshCore 1.15 or newer). ` +
            `As text the limit is ${localCap} bytes.`,
        );
      }
    }

    // Validate message text using the context-appropriate byte limit.
    const textValidation = isValidMessage(text, msgMaxBytes);
    if (!textValidation.valid) {
      return res.status(400).json({ success: false, error: textValidation.error });
    }

    // Validate public key if provided (for direct messages)
    if (toPublicKey !== undefined && toPublicKey !== null && toPublicKey !== '') {
      if (!isValidPublicKey(toPublicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }
    }

    // Validate optional channelIdx (broadcast on a specific channel).
    let parsedChannelIdx: number | undefined;
    if (channelIdx !== undefined && channelIdx !== null) {
      const n = Number(channelIdx);
      if (!Number.isInteger(n) || n < 0 || n > 255) {
        return res.status(400).json({ success: false, error: 'channelIdx must be an integer between 0 and 255' });
      }
      parsedChannelIdx = n;
    }

    // Optional per-message scope/region override (#3701). Contract (#3704
    // review — kept unambiguous and matching normalizeScopeOverride):
    //   - key ABSENT (`undefined`) OR JSON `null` ⇒ NO override; the manager
    //     resolves the channel/default scope as usual. We collapse both to
    //     `undefined` here so "no override" has a single representation.
    //   - `''` (or whitespace/punctuation-only) ⇒ explicit UNSCOPED for this
    //     one send only.
    //   - a non-empty string ⇒ a one-off region override for this send only.
    // The override is NEVER persisted to the channel; the next normal send
    // re-asserts the channel/default scope. The manager normalises the value
    // leniently (strip '#', keep letters/digits/hyphens, warn on stripped
    // chars). Here we only reject wrong types / over-length up front so a
    // malformed body can't silently change scoping.
    let scopeOverride: string | undefined;
    if (scope !== undefined && scope !== null) {
      if (typeof scope !== 'string') {
        return res.status(400).json({ success: false, error: 'scope must be a string' });
      }
      if (scope.length > 63) {
        return res.status(400).json({ success: false, error: 'scope must be 63 characters or fewer' });
      }
      scopeOverride = scope;
    }

    // Optional sender-name override (#6282): needs today's grant (checked by the
    // route guard) AND a name on this source's allowlist. Default is off.
    const nameDecision = await decideSenderName({
      sourceId: req.params.id,
      raw: senderName,
      isDm,
      hasChannel: parsedChannelIdx !== undefined,
      localNodeName: managerFor(req, res).getLocalNode()?.name,
    });
    if (nameDecision.kind === 'reject') {
      if (nameDecision.denied) {
        auditMeshcoreEvent(req, 'meshcore_message_sent_as_denied', 'messages', {
          sourceId: req.params.id,
          channelIdx: parsedChannelIdx,
          code: nameDecision.code,
          via: 'api',
        });
      }
      return fail(res, nameDecision.status, nameDecision.code, nameDecision.message);
    }
    if (nameDecision.kind === 'none' && nameGivesOwnCap && Buffer.byteLength(text, 'utf8') > localCap) {
      return res.status(400).json({ success: false, error: `Message exceeds maximum size of ${localCap} bytes` });
    }
    if (nameDecision.kind === 'override') {
      const rawCap = meshcoreChannelTextCap(nameDecision.name, { raw: true });
      if (Buffer.byteLength(text, 'utf8') > rawCap) {
        return fail(res, 400, 'INVALID_INPUT', `Message exceeds ${rawCap} bytes for this sender name`);
      }
      try {
        const result = await managerFor(req, res).sendChannelMessageAs(text, parsedChannelIdx as number, nameDecision.name, scopeOverride);
        // No message text in the audit row, by design.
        auditMeshcoreEvent(req, 'meshcore_message_sent_as', 'messages', {
          sourceId: req.params.id,
          channelIdx: parsedChannelIdx,
          senderName: nameDecision.name,
          scope: result.message?.scopeName ?? null,
          textBytes: Buffer.byteLength(text, 'utf8'),
          messageId: result.message?.id ?? null,
          via: 'api',
        });
        return res.json({ success: true, message: 'Message sent' });
      } catch (error) {
        if (failIfTxDisabled(res, error)) return;
        if (isMeshCoreSenderNameError(error)) {
          return fail(res, MESHCORE_SENDER_NAME_ERROR_STATUS[error.code], error.code, error.message);
        }
        throw error;
      }
    }

    const success = await managerFor(req, res).sendMessage(text, toPublicKey, parsedChannelIdx, scopeOverride);

    if (success) {
      // No message text in the audit row, by design.
      auditMeshcoreEvent(req, 'meshcore_message_sent', 'messages', {
        sourceId: req.params.id,
        kind: isDm ? 'dm' : 'channel',
        channelIdx: parsedChannelIdx ?? null,
        toPublicKey: isDm ? toPublicKey : null,
        scope: scopeOverride ?? null,
        via: 'api',
      });
      res.json({ success: true, message: 'Message sent' });
    } else {
      res.status(400).json({ success: false, error: 'Failed to send message' });
    }
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Error sending message:', error);
    res.status(500).json({ success: false, error: 'Send error' });
  }
});

/**
 * POST /api/sources/:id/meshcore/messages/:messageId/resend
 * Resend one of our channel messages that no repeater was heard relaying
 * (#5512). Same bytes, same wire timestamp, so repeaters that already relayed
 * it drop the copy. Same gates as /messages/send; the manager enforces the
 * per-message cap, cooldown and age limit and throws a typed refusal.
 */
router.post('/messages/:messageId/resend', messageLimiter, requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  const messageId = String(req.params.messageId || '');
  if (!messageId || messageId.length > 128) {
    return fail(res, 400, 'INVALID_INPUT', 'message id is required');
  }
  try {
    const result = await managerFor(req, res).resendChannelMessage(messageId);
    auditMeshcoreEvent(req, 'meshcore_message_resent', 'messages', {
      sourceId: req.params.id,
      messageId,
      resendCount: result.resendCount,
    });
    return ok(res, result);
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    if (isMeshCoreResendError(error)) {
      return fail(
        res,
        MESHCORE_RESEND_ERROR_STATUS[error.code],
        error.code,
        error.message,
        error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : undefined,
      );
    }
    logger.error('[API] Error resending MeshCore message:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Resend error');
  }
});

/**
 * POST /api/sources/:id/meshcore/messages/:messageId/reaction
 * Send an emoji reaction to a stored message (#5762). Same gates as
 * /messages/send; the manager decides every refusal and throws a typed error.
 * The response never carries the internal mc1Hash.
 */
router.post('/messages/:messageId/reaction', messageLimiter, requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  const messageId = String(req.params.messageId || '');
  if (!messageId || messageId.length > 128) {
    return fail(res, 400, 'INVALID_INPUT', 'message id is required');
  }
  const emoji = req.body?.emoji;
  if (typeof emoji !== 'string' || emoji.length === 0 || emoji.length > 64) {
    return fail(res, 400, 'INVALID_INPUT', 'emoji is required (string, up to 64 characters)');
  }
  try {
    const sent = await managerFor(req, res).sendReaction(messageId, emoji);
    auditMeshcoreEvent(req, 'meshcore_reaction_sent', 'messages', {
      sourceId: req.params.id,
      messageId,
      emoji,
    });
    const { mc1Hash: _mc1Hash, ...message } = sent as typeof sent & { mc1Hash?: unknown };
    return ok(res, { message });
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    if (isMeshCoreReactionError(error)) {
      return fail(
        res,
        MESHCORE_REACTION_ERROR_STATUS[error.code],
        error.code,
        error.message,
        error.existingId ? { existingId: error.existingId } : undefined,
      );
    }
    logger.error('[API] Error sending MeshCore reaction:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Reaction error');
  }
});

// ============ Room Server Endpoints ============

/**
 * GET /api/meshcore/rooms/servers
 * List discovered room servers (advType=3) with login state.
 */
router.get('/rooms/servers', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const manager = managerFor(req, res);
    const rooms = manager.getRoomServers();
    const result = rooms.map(r => ({
      publicKey: r.publicKey,
      advName: r.advName,
      name: r.name,
      lastSeen: r.lastSeen,
      rssi: r.rssi,
      snr: r.snr,
      loggedIn: manager.isRoomLoggedIn(r.publicKey),
    }));
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('[API] Error listing room servers:', error);
    res.status(500).json({ success: false, error: 'Failed to list room servers' });
  }
});

/**
 * POST /api/meshcore/rooms/login
 * Login to a room server to receive posts and (if permitted) submit new ones.
 * Body: { publicKey: string, password: string, rememberPassword?: boolean, requestId?: string }
 *   - `password` may be empty for guest/read-only access.
 *   - `rememberPassword: true` persists the password (AES-256-GCM via credential store).
 *   - `requestId` enables live progress / cancel through the
 *     /admin/login-progress and /admin/login-cancel endpoints (#5400).
 *     A cancelled login answers 409 LOGIN_CANCELLED and saves nothing.
 */
router.post('/rooms/login', extendRequestTimeout(ROOM_LOGIN_TIMEOUT_MS), meshcoreDeviceLimiter, requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { publicKey, password, rememberPassword } = req.body as {
      publicKey?: string;
      password?: string;
      rememberPassword?: boolean;
    };

    if (typeof publicKey !== 'string' || !isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
    }
    if (typeof password !== 'string') {
      return res.status(400).json({ success: false, error: 'password (string) required; may be empty for guest login' });
    }

    const sourceId = req.params.id!;
    const store = getMeshCoreCredentialStore();

    if (rememberPassword && !store.capability.canRemember) {
      return res.status(400).json({
        success: false,
        error: 'Saving credentials is disabled',
        reason: store.capability.reason,
        code: 'CREDENTIAL_PERSISTENCE_DISABLED',
      });
    }

    const tracked = startTrackedLogin(req, res);
    if (!tracked) return;
    let outcome: MeshCoreLoginRetryOutcome = 'no_reply';
    try {
      outcome = await managerFor(req, res).loginToRoomWithOutcome(publicKey, password, tracked.opts);
    } finally {
      tracked.finish(outcome);
    }
    if (outcome === 'cancelled') return respondLoginCancelled(res);
    if (outcome === 'not_on_device') return failContactNotOnDevice(res);
    if (outcome === 'rejected') {
      // Worth saying plainly: "login failed" sent people hunting for a radio
      // problem when the room server had simply refused the password.
      return res.status(401).json({
        success: false,
        error: 'The room server refused that password',
        code: 'ROOM_PASSWORD_REJECTED',
        reason: 'rejected',
      });
    }
    if (outcome !== 'ok') {
      return res.status(401).json({
        success: false,
        error: 'Room server did not answer the login',
        code: 'ROOM_LOGIN_NO_REPLY',
        reason: 'no_reply',
      });
    }

    let persisted = false;
    let persistFailed = false;
    if (rememberPassword) {
      try {
        await store.storeRoom(sourceId, publicKey, password);
        persisted = true;
      } catch (err) {
        logger.warn('[API] Room login succeeded but credential persistence failed:', err);
        persistFailed = true;
      }
    }

    // A successful interactive login proves the room is reachable and the
    // password works, so any record of the previous credential's failures is
    // stale — clear it before it can count towards the auto-disable threshold.
    // If the scheduler had switched auto-sync off, switch it back on (#6673) —
    // but only when the scheduler would now log in with something that works:
    // no saved password (it re-joins blank via the ACL this login refreshed),
    // or a saved one equal to what just worked. A different saved password
    // would only be refused again.
    const syncReenabled = await reenableRoomSyncAfterLogin(sourceId, publicKey, password);

    res.json({
      success: true,
      message: persistFailed ? 'Room login successful, but saving the password failed' : 'Room login successful',
      persisted,
      syncReenabled,
    });
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Error logging into room:', error);
    res.status(500).json({ success: false, error: 'Room login error' });
  }
});

/**
 * POST /api/meshcore/rooms/login-with-saved
 * Login to a room server using a previously saved credential.
 * Body: { publicKey: string, requestId?: string } (requestId: see /rooms/login)
 */
router.post('/rooms/login-with-saved', extendRequestTimeout(ROOM_LOGIN_TIMEOUT_MS), meshcoreDeviceLimiter, requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { publicKey } = req.body as { publicKey?: string };
    if (typeof publicKey !== 'string' || !isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format' });
    }

    const sourceId = req.params.id!;
    const store = getMeshCoreCredentialStore();
    const result = await store.loadRoom(sourceId, publicKey);

    if (result.kind === 'none') {
      return res.status(404).json({ success: false, error: 'No saved room credential', code: 'NO_STORED_CREDENTIAL' });
    }
    if (result.kind === 'key_rotated') {
      return res.status(409).json({ success: false, error: 'Saved credential was encrypted with a different key', code: 'CREDENTIAL_KEY_ROTATED' });
    }

    const tracked = startTrackedLogin(req, res);
    if (!tracked) return;
    let outcome: MeshCoreLoginRetryOutcome = 'no_reply';
    try {
      outcome = await managerFor(req, res).loginToRoomWithOutcome(publicKey, result.password, tracked.opts);
    } finally {
      tracked.finish(outcome);
    }
    if (outcome === 'cancelled') return respondLoginCancelled(res);
    if (outcome === 'not_on_device') return failContactNotOnDevice(res);
    if (outcome === 'rejected') {
      // The room server answered and said no. Distinguished from silence so
      // the UI can offer to forget the password rather than suggest retrying.
      return res.status(401).json({
        success: false,
        error: 'Saved password was refused by the room server',
        code: 'STORED_CREDENTIAL_REJECTED',
        reason: 'rejected',
      });
    }
    if (outcome !== 'ok') {
      return res.status(401).json({
        success: false,
        error: 'Room server did not answer the login',
        code: 'ROOM_LOGIN_NO_REPLY',
        reason: 'no_reply',
      });
    }
    // The saved password just worked, so the scheduler's credential is good:
    // a room it had switched off can sync again (#6673).
    const syncReenabled = await reenableRoomSyncAfterLogin(sourceId, publicKey, result.password);
    res.json({ success: true, usedStored: true, syncReenabled });
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Error logging into room with saved credential:', error);
    res.status(500).json({ success: false, error: 'Room login error' });
  }
});

/**
 * GET /api/meshcore/rooms/credentials
 * List room servers with saved credentials for this source.
 */
router.get('/rooms/credentials', requireAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const sourceId = req.params.id!;
    const store = getMeshCoreCredentialStore();
    const stored = await store.listStoredRoom(sourceId);
    res.json({
      success: true,
      canRemember: store.capability.canRemember,
      reason: store.capability.reason,
      stored,
    });
  } catch (error) {
    logger.error('[API] Error listing room credentials:', error);
    res.status(500).json({ success: false, error: 'Failed to list room credentials' });
  }
});

/**
 * DELETE /api/meshcore/rooms/credentials/:publicKey
 * Forget the saved password for a room server.
 *
 * The way out of a saved password that no longer works. Without it the only
 * remedies were to log in again with the right password — impossible if you
 * no longer know it — or to edit the database by hand, while the room-sync
 * scheduler kept retrying the stale one.
 *
 * Also switches auto-sync off and resets the failure record: with no
 * credential the scheduler can only skip the room, and leaving the toggle on
 * would report a sync that is not happening.
 */
router.delete('/rooms/credentials/:publicKey', requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const publicKey = req.params.publicKey!;
    if (!isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format' });
    }
    const sourceId = req.params.id!;

    // Clearing the credential is the part the user asked for; the other two
    // are cleanup. Attempt all three regardless, so a failure in the cleanup
    // cannot leave auto-sync enabled or a stale failure record behind while
    // the password is already gone.
    await getMeshCoreCredentialStore().clearRoom(sourceId, publicKey);

    const cleanup = await Promise.allSettled([
      databaseService.meshcore.setRoomSyncConfig(sourceId, publicKey, { roomSyncEnabled: false }),
      databaseService.meshcore.clearRoomSyncFailure(sourceId, publicKey),
    ]);
    for (const result of cleanup) {
      if (result.status === 'rejected') {
        logger.warn('[API] Room credential cleared but sync-state cleanup failed:', result.reason);
      }
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('[API] Error clearing room credential:', error);
    res.status(500).json({ success: false, error: 'Failed to clear room credential' });
  }
});

/**
 * POST /api/meshcore/rooms/post
 * Send a text post to a room server.
 * Body: { roomPublicKey: string, text: string }
 */
router.post('/rooms/post', messageLimiter, requireAuth(), requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { roomPublicKey, text } = req.body as {
      roomPublicKey?: string;
      text?: string;
    };

    if (typeof roomPublicKey !== 'string' || !isValidPublicKey(roomPublicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid roomPublicKey format (expected 64-character hex string)' });
    }
    const textValidation = isValidMessage(text);
    if (!textValidation.valid) {
      return res.status(400).json({ success: false, error: textValidation.error });
    }

    const success = await managerFor(req, res).sendRoomPost(text!, roomPublicKey);
    if (success) {
      auditMeshcoreEvent(req, 'meshcore_room_post_sent', 'messages', {
        sourceId: req.params.id,
        roomPublicKey,
        via: 'api',
      });
      res.json({ success: true, message: 'Room post sent' });
    } else {
      res.status(400).json({ success: false, error: 'Failed to send room post' });
    }
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Error sending room post:', error);
    res.status(500).json({ success: false, error: 'Room post error' });
  }
});

/**
 * POST /api/sources/:id/meshcore/rooms/clear-posts  (#6579)
 * "Clear stored posts & re-sync": delete this room's received posts on this
 * source and reset the companion's sync cursor for it (remove + re-add the
 * room contact), so the next login pulls every post the room server still
 * holds (32 on stock firmware). Body: { publicKey }.
 *
 * Nothing is transmitted here. With auto-sync on, the Room Sync scheduler
 * makes the one owed login on its normal tick; otherwise the user logs in.
 * One clear per room per 30 minutes, persisted in the database: 429 with
 * `retryAfterSeconds` inside the window. Companion sources only. Needs
 * configuration:write on this source.
 */
router.post('/rooms/clear-posts', meshcoreDeviceLimiter, requireAuth(),
  // Source configuration write: it rewrites the radio's room contact and the
  // room's sync state, like PATCH /rooms/sync-config (one gate per route).
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const { publicKey } = req.body as { publicKey?: string };
      if (typeof publicKey !== 'string' || !isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
      }
      const result = await managerFor(req, res).clearRoomPostsAndResync(publicKey);
      switch (result.status) {
        case 'done':
          auditMeshcoreEvent(req, 'meshcore_room_posts_cleared', 'messages', {
            sourceId: req.params.id,
            roomPublicKey: publicKey,
            deleted: result.deleted,
          });
          return ok(res, {
            deleted: result.deleted,
            resyncQueued: result.resyncQueued,
            clearedAt: result.clearedAt,
            nextAllowedAt: result.clearedAt + ROOM_CLEAR_COOLDOWN_MS,
          });
        case 'cooldown':
          return fail(res, 429, 'ROOM_CLEAR_COOLDOWN',
            'This room was cleared recently. Try again later.',
            { retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfterMs / 1000)) });
        case 'unavailable':
          return fail(res, 409, 'COMPANION_REQUIRED',
            'Clearing room posts needs a connected Companion radio: only a Companion keeps a room contact.');
        case 'not_room':
          return fail(res, 404, 'ROOM_NOT_FOUND', 'No room server with that key on this source');
        case 'not_on_device':
          return failContactNotOnDevice(res);
        case 'busy':
          return fail(res, 409, 'ROOM_CLEAR_IN_PROGRESS', 'A clear for this room is already running');
        default:
          return fail(res, 500, 'ROOM_CLEAR_FAILED', result.error,
            result.contactMissing ? { contactMissing: true } : undefined);
      }
    } catch (error) {
      logger.error('[API] Error clearing room posts:', error);
      return fail(res, 500, 'ROOM_CLEAR_FAILED', 'Failed to clear room posts');
    }
  });

/**
 * GET /api/meshcore/rooms/sync-config?publicKey=...
 * Retrieve the current room sync configuration for a room server.
 */
router.get('/rooms/sync-config', optionalAuth(), requirePermission('configuration', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const publicKey = req.query.publicKey as string | undefined;
    if (typeof publicKey !== 'string' || !isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format' });
    }
    const sourceId = req.params.id!;
    const config = await databaseService.meshcore.getRoomSyncConfig(sourceId, publicKey);
    if (!config) {
      return res.json({
        success: true, enabled: false, intervalMinutes: 60, failureCount: 0, lastError: null,
        lastClearAt: null, clearCooldownMs: ROOM_CLEAR_COOLDOWN_MS,
      });
    }
    res.json({
      success: true,
      enabled: config.enabled,
      intervalMinutes: config.intervalMinutes,
      // Lets the UI say WHY auto-sync switched itself off, instead of the
      // toggle silently reading "off" with no explanation.
      failureCount: config.failureCount,
      lastError: config.lastError,
      // "Clear stored posts & re-sync" (#6579): the UI shows the time left.
      lastClearAt: config.lastClearAt,
      clearCooldownMs: ROOM_CLEAR_COOLDOWN_MS,
    });
  } catch (error) {
    logger.error('[API] Error getting room sync config:', error);
    res.status(500).json({ success: false, error: 'Failed to get room sync config' });
  }
});

/**
 * PATCH /api/meshcore/rooms/sync-config
 * Configure periodic room sync for a room server.
 * Body: { publicKey: string, enabled: boolean, intervalMinutes?: number }
 *   - `intervalMinutes` must be >= 60. Defaults to 60.
 */
router.patch('/rooms/sync-config', requireAuth(), requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const { publicKey, enabled, intervalMinutes } = req.body as {
      publicKey?: string;
      enabled?: boolean;
      intervalMinutes?: number;
    };
    if (typeof publicKey !== 'string' || !isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format' });
    }
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ success: false, error: 'enabled (boolean) required' });
    }
    const interval = intervalMinutes ?? 60;
    if (!Number.isInteger(interval) || interval < 60 || interval > 1440) {
      return res.status(400).json({ success: false, error: 'intervalMinutes must be 60-1440' });
    }

    const sourceId = req.params.id!;
    await databaseService.meshcore.setRoomSyncConfig(sourceId, publicKey, {
      roomSyncEnabled: enabled,
      roomSyncIntervalMinutes: interval,
    });
    // Turning auto-sync back on is the user overriding the scheduler's
    // decision to give up. Clear the counter so the fresh attempt is judged on
    // its own and does not trip the threshold on its first miss.
    if (enabled) {
      await databaseService.meshcore.clearRoomSyncFailure(sourceId, publicKey);
    }
    res.json({ success: true });
  } catch (error) {
    logger.error('[API] Error setting room sync config:', error);
    res.status(500).json({ success: false, error: 'Failed to set room sync config' });
  }
});

export default router;
