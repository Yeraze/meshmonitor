/**
 * v1 API - Messages Endpoint
 *
 * Provides access to mesh network messages, including sending new messages
 * Respects user permissions - only returns messages from channels the user has read access to
 */

import express, { Request, Response } from 'express';
import databaseService from '../../../services/database.js';
import { resolveSourceManager } from '../../utils/resolveSourceManager.js';
import { refuseNonMeshtasticSource } from '../../utils/requireMeshtasticDeviceSource.js';
import { parseMessageSearchQuery, searchReadableMessages } from '../../utils/messageSearch.js';
import { hasPermission } from '../../auth/authMiddleware.js';
import { ResourceType } from '../../../types/permission.js';
import { messageLimiter } from '../../middleware/rateLimiters.js';
import { logger } from '../../../utils/logger.js';
import { meshcoreMessageByteCap, meshcoreChannelTextCap } from '../../constants/meshcoreMessageLimits.js';
import { MAX_MESSAGE_BYTES, PortNum } from '../../constants/meshtastic.js';
import { loadV1Access, requireScopedSourceId } from './sourceParam.js';
import type { NodeViewAccess } from '../../utils/nodeEnhancer.js';
import { isTxDisabledError } from '../../errors/txDisabledError.js';
import { isAnyMeshCoreSourceType } from '../../../utils/nodeTypeCategory.js';
import { resolveReadableMeshcoreScope } from '../../utils/messageSourceAccess.js';
import { meshcoreMessageToV1, meshcoreNodeKey, parseMeshcoreNodeId, withMeshtasticProtocol } from '../../utils/protocolRows.js';
import { fail } from '../../utils/apiResponse.js';
import { isReactionEmoji } from '../../../utils/meshcoreReactions.js';
import type { User } from '../../../types/auth.js';
import { resolveTransmitTarget } from '../../utils/transmitTarget.js';
import { canAccessMeshcoreChannel, auditMeshcoreEvent } from '../meshcoreRouteShared.js';
import { decideSenderName } from '../../utils/meshcoreSenderNameRequest.js';
import { isMeshCoreSenderNameError, MESHCORE_SENDER_NAME_ERROR_STATUS } from '../../errors/meshcoreSenderNameError.js';

const isMeshCoreSource = (req: Request): boolean =>
  isAnyMeshCoreSourceType((req as Request & { source?: { type?: string } }).source?.type);

/** Maximum number of message parts allowed when splitting long messages */
const MAX_MESSAGE_PARTS = 3;

/**
 * The channel ids the token user may read ON THIS SOURCE, from grants already
 * loaded for the request. `null` means every channel (admin); -1 stands for
 * direct messages (`messages:read`).
 */
function getAccessibleChannels(access: NodeViewAccess, sourceId: string): Set<number> | null {
  if (access.isAdmin) return null;
  const accessibleChannels = new Set<number>();
  for (let i = 0; i <= 7; i++) {
    if (access.permissions.can(`channel_${i}` as ResourceType, 'read', sourceId)) {
      accessibleChannels.add(i);
    }
  }
  if (access.permissions.can('messages', 'read', sourceId)) {
    accessibleChannels.add(-1);
  }
  return accessibleChannels;
}

const router = express.Router({ mergeParams: true });

/**
 * GET /api/v1/messages
 * Get messages from the mesh network
 * Only returns messages from channels the user has read permission for
 *
 * Query parameters:
 * - channel: number - Filter by channel number
 * - fromNodeId: string - Filter by sender node
 * - toNodeId: string - Filter by recipient node
 * - since: number - Unix timestamp to filter messages after this time
 * - limit: number - Max number of records to return (default: 100)
 */
export async function listMessagesV1(req: Request, res: Response) {
  try {
    const { channel, fromNodeId, toNodeId, since, limit } = req.query;
    const sourceIdStr = requireScopedSourceId(req, res);
    if (!sourceIdStr) return;
    const access = await loadV1Access(req);

    const maxLimit = parseInt(limit as string) || 100;
    const sinceTimestamp = since ? parseInt(since as string) : undefined;
    const channelNum = channel ? parseInt(channel as string) : undefined;

    if (isMeshCoreSource(req)) {
      // Rows come from `meshcore_messages` (works while disconnected), narrowed
      // by the same scope + key-access gate as search. `since` and the order use
      // arrival time (`createdAt`); the row's `timestamp` is the sender clock.
      const scope = await resolveReadableMeshcoreScope((req as Request & { user?: User }).user, sourceIdStr);
      const hasChannel = (n: number) => scope.channels === 'all' || scope.channels.includes(n);
      if (channelNum !== undefined && !(channelNum === -1 ? scope.includeDms : hasChannel(channelNum))) {
        return fail(res, 403, 'FORBIDDEN', 'Insufficient permissions', {
          required: { resource: channelNum === -1 ? 'messages' : `channel_${channelNum}`, action: 'read' },
        });
      }
      let fromPk: string | undefined;
      let toPk: string | undefined;
      if (fromNodeId) {
        fromPk = parseMeshcoreNodeId(fromNodeId as string) ?? undefined;
        if (!fromPk) return fail(res, 400, 'INVALID_NODE_ID', 'fromNodeId must be mc:<publicKey> or a 64-hex key');
      }
      if (toNodeId) {
        toPk = parseMeshcoreNodeId(toNodeId as string) ?? undefined;
        if (!toPk) return fail(res, 400, 'INVALID_NODE_ID', 'toNodeId must be mc:<publicKey> or a 64-hex key');
      }
      const rows = await databaseService.meshcore.listMessages({
        scopes: [{ sourceId: sourceIdStr, ...scope }],
        since: sinceTimestamp,
        limit: maxLimit,
        channelIdx: channelNum !== undefined && channelNum >= 0 ? channelNum : undefined,
        directOnly: channelNum === -1,
        fromPublicKey: fromPk,
        toPublicKey: toPk,
      });
      const data = rows.map((m) => meshcoreMessageToV1(m, sourceIdStr));
      return res.json({ success: true, count: data.length, data });
    }

    // Get accessible channels for this user (scoped to source if provided)
    const accessibleChannels = getAccessibleChannels(access, sourceIdStr);

    // If requesting a specific channel, check permission first
    if (channelNum !== undefined && accessibleChannels !== null) {
      if (!accessibleChannels.has(channelNum)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden',
          message: 'Insufficient permissions',
          required: { resource: `channel_${channelNum}`, action: 'read' }
        });
      }
    }

    let messages;

    if (channelNum !== undefined) {
      // `since` applies here too: it used to be dropped whenever `channel` was set.
      messages = await databaseService.messages.getMessagesByChannel(channelNum, maxLimit, 0, sourceIdStr, sinceTimestamp);
    } else if (sinceTimestamp) {
      messages = await databaseService.messages.getMessagesAfterTimestamp(sinceTimestamp, sourceIdStr);
      messages = messages.slice(0, maxLimit);
    } else {
      messages = await databaseService.messages.getMessages(maxLimit, 0, sourceIdStr, [PortNum.TRACEROUTE_APP]);
    }

    // Filter messages by accessible channels (unless admin)
    if (accessibleChannels !== null) {
      messages = messages.filter(m => {
        const msgChannel = m.channel ?? -1; // DMs have channel -1 or undefined
        return accessibleChannels.has(msgChannel);
      });
    }

    // Apply additional filters
    if (fromNodeId) {
      messages = messages.filter(m => m.fromNodeId === fromNodeId);
    }
    if (toNodeId) {
      messages = messages.filter(m => m.toNodeId === toNodeId);
    }

    res.json({
      success: true,
      count: messages.length,
      data: messages.map(withMeshtasticProtocol)
    });
  } catch (error) {
    logger.error('Error getting messages:', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to retrieve messages'
    });
  }
}
router.get('/', listMessagesV1);

/**
 * GET /api/v1/messages/search
 * Search messages across channels and DMs
 *
 * Query parameters:
 * - q: string (required) - Search query text
 * - caseSensitive: boolean - Whether search is case-sensitive (default: false)
 * - scope: string - Search scope: 'all', 'channels', 'dms', or 'meshcore' (default: 'all')
 * - channels: string - Comma-separated channel numbers to filter by
 * - fromNodeId: string - Filter by sender node ID
 * - startDate: number - Epoch milliseconds for range start
 * - endDate: number - Epoch milliseconds for range end
 * - limit: number - Max results to return (default: 50, max: 100)
 * - offset: number - Offset for pagination (default: 0)
 */
export async function searchMessagesV1(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    const searchSourceId = requireScopedSourceId(req, res);
    if (!searchSourceId) return;

    const parsed = parseMessageSearchQuery(req.query);
    if (!parsed.ok) {
      return res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: parsed.message
      });
    }

    // `attachSource` already enforced `messages:read` on this source; the
    // shared search narrows further to readable channels / DMs in SQL, and
    // reads MeshCore history from the database whether or not the source is
    // connected.
    const { results, total } = await searchReadableMessages(user, searchSourceId, parsed.params);

    res.json({
      success: true,
      count: results.length,
      total,
      data: results.map((r) => ({ ...r, protocol: r.source === 'meshcore' ? 'meshcore' as const : 'meshtastic' as const }))
    });
  } catch (error) {
    logger.error('Error searching messages:', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to search messages'
    });
  }
}
router.get('/search', searchMessagesV1);

/**
 * GET /api/v1/messages/:messageId
 * Get a specific message by ID
 * Requires read permission for the message's channel
 */
router.get('/:messageId', async (req: Request, res: Response) => {
  try {
    const { messageId } = req.params;
    const msgLookupSourceId = requireScopedSourceId(req, res);
    if (!msgLookupSourceId) return;
    const access = await loadV1Access(req);
    if (isMeshCoreSource(req)) {
      const scope = await resolveReadableMeshcoreScope((req as Request & { user?: User }).user, msgLookupSourceId);
      const row = await databaseService.meshcore.getReadableMessageById(messageId, [{ sourceId: msgLookupSourceId, ...scope }]);
      if (!row) {
        return res.status(404).json({ success: false, error: 'Not Found', message: `Message ${messageId} not found` });
      }
      return res.json({ success: true, data: meshcoreMessageToV1(row, msgLookupSourceId) });
    }
    const allMessages = await databaseService.messages.getMessages(10000, 0, msgLookupSourceId);
    const message = allMessages.find(m => m.id === messageId);

    if (!message) {
      return res.status(404).json({
        success: false,
        error: 'Not Found',
        message: `Message ${messageId} not found`
      });
    }

    // Check permission for the message's channel (unless admin)
    if (!access.isAdmin) {
      const accessibleChannels = getAccessibleChannels(access, msgLookupSourceId);
      const msgChannel = message.channel ?? -1; // DMs have channel -1 or undefined

      if (accessibleChannels !== null && !accessibleChannels.has(msgChannel)) {
        const resource = msgChannel === -1 ? 'messages' : `channel_${msgChannel}`;
        return res.status(403).json({
          success: false,
          error: 'Forbidden',
          message: 'Insufficient permissions',
          required: { resource, action: 'read' }
        });
      }
    }

    res.json({
      success: true,
      data: withMeshtasticProtocol(message)
    });
  } catch (error) {
    logger.error('Error getting message:', error);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to retrieve message'
    });
  }
});

/**
 * POST /messages on a MeshCore source (#6263). Body: `text`, plus `channel`
 * (slot 0-255) XOR `toNodeId` (`mc:<publicKey>` or 64-char hex), and an
 * optional `scope` (region, up to 63 chars). Same byte limits as the UI send.
 * A MeshCore message is never split or queued: too long answers 413.
 *
 * Mesh impact: a send is one flood (channel) or one directed packet (DM). It
 * sets `autoRetryOnMiss=false`, so the manager never resends it on its own, and
 * shares the UI's `messageLimiter` bucket.
 */
async function sendMeshCoreMessage(req: Request, res: Response, sourceId: string): Promise<Response | void> {
  const { text, channel, toNodeId, scope, senderName } = req.body ?? {};
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return fail(res, 400, 'INVALID_INPUT', 'Message text is required');
  }
  if (channel !== undefined && toNodeId !== undefined) {
    return fail(res, 400, 'INVALID_INPUT', 'Provide either channel OR toNodeId, not both');
  }
  if (channel === undefined && toNodeId === undefined) {
    return fail(res, 400, 'INVALID_INPUT', 'Either channel or toNodeId is required');
  }

  let channelIdx: number | undefined;
  let toPublicKey: string | undefined;
  if (toNodeId !== undefined) {
    const pk = typeof toNodeId === 'string' ? parseMeshcoreNodeId(toNodeId) : null;
    if (!pk) {
      return fail(res, 400, 'INVALID_INPUT', 'toNodeId must be mc:<publicKey> or a 64-character hex public key');
    }
    toPublicKey = pk;
  } else {
    const n = typeof channel === 'number' ? channel : typeof channel === 'string' && /^\d+$/.test(channel) ? Number(channel) : NaN;
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return fail(res, 400, 'INVALID_INPUT', 'channel must be an integer between 0 and 255');
    }
    channelIdx = n;
  }

  let scopeOverride: string | undefined;
  if (scope !== undefined && scope !== null) {
    if (typeof scope !== 'string') return fail(res, 400, 'INVALID_INPUT', 'scope must be a string');
    if (scope.length > 63) return fail(res, 400, 'INVALID_INPUT', 'scope must be 63 characters or fewer');
    if (toPublicKey) return fail(res, 400, 'INVALID_INPUT', 'scope applies to channel messages only');
    scopeOverride = scope;
  }

  const trimmedText = text.trim();
  const byteLen = Buffer.byteLength(trimmedText, 'utf8');
  const tooLarge = (maxBytes: number) => fail(res, 413, 'PAYLOAD_TOO_LARGE',
    `Message exceeds the MeshCore maximum of ${maxBytes} bytes (${byteLen} bytes encoded); MeshCore messages are not split`);
  // A DM cap is fixed. A channel cap depends on the source's node name (the
  // firmware prefixes "<name>: " into the same 160-byte buffer, #6303), so it
  // is checked once the manager is resolved below.
  if (toPublicKey && byteLen > meshcoreMessageByteCap({ isDm: true })) {
    return tooLarge(meshcoreMessageByteCap({ isDm: true }));
  }

  // Permissions: a DM needs messages:write; a channel needs write on that slot
  // (per-channel grant or the legacy messages grant), both on THIS source.
  const user = (req as Request & { user?: User }).user;
  if (!user) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required');
  if (!user.isAdmin) {
    const allowed = toPublicKey
      ? await hasPermission(user, 'messages', 'write', sourceId)
      : await canAccessMeshcoreChannel(user.id, channelIdx as number, 'write', sourceId);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden',
        message: 'Insufficient permissions',
        code: 'FORBIDDEN',
        required: { resource: toPublicKey ? 'messages' : `channel_${channelIdx}`, action: 'write' },
      });
    }
  }

  try {
    const target = await resolveTransmitTarget(sourceId);
    if (target.kind === 'refused') return fail(res, target.status, target.code, target.message);
    if (target.kind !== 'meshcore') return fail(res, 400, 'SOURCE_NOT_MESHCORE', 'Source is not a MeshCore source');
    const manager = target.manager;
    const channelCap = meshcoreMessageByteCap({ isDm: false, nodeName: manager.getLocalNode()?.name });
    if (!toPublicKey) {
      // A senderName string skips the node-name cap: the name has its own raw
      // cap, checked below. "No override" is re-held to this cap after the
      // decision (#6341 P4).
      if (typeof senderName !== 'string' && byteLen > channelCap) return tooLarge(channelCap);
    }
    if (manager.isReceiveOnly()) return fail(res, 409, 'TX_DISABLED', 'Transmit is disabled on this source');
    if (!manager.isConnected()) return fail(res, 503, 'SOURCE_NOT_CONNECTED', 'MeshCore source is not connected');

    // Optional sender-name override (#6282): the channel write grant checked
    // above AND a name on this source's allowlist. Default is off.
    const nameDecision = await decideSenderName({
      sourceId,
      raw: senderName,
      isDm: !!toPublicKey,
      hasChannel: channelIdx !== undefined,
      localNodeName: manager.getLocalNode()?.name,
    });
    if (nameDecision.kind === 'reject') {
      if (nameDecision.denied) {
        auditMeshcoreEvent(req, 'meshcore_message_sent_as_denied', 'messages', {
          sourceId,
          channelIdx,
          code: nameDecision.code,
          userId: user.id,
          via: 'v1',
        });
      }
      return fail(res, nameDecision.status, nameDecision.code, nameDecision.message);
    }
    if (nameDecision.kind === 'none' && !toPublicKey && byteLen > channelCap) return tooLarge(channelCap);
    if (nameDecision.kind === 'override') {
      const rawCap = meshcoreChannelTextCap(nameDecision.name, { raw: true });
      if (byteLen > rawCap) return tooLarge(rawCap);
      try {
        const sent = await manager.sendChannelMessageAs(trimmedText, channelIdx as number, nameDecision.name, scopeOverride);
        // No message text in the audit row, by design.
        auditMeshcoreEvent(req, 'meshcore_message_sent_as', 'messages', {
          sourceId,
          channelIdx,
          senderName: nameDecision.name,
          scope: sent.message?.scopeName ?? null,
          textBytes: byteLen,
          messageId: sent.message?.id ?? null,
          userId: user.id,
          via: 'v1',
        });
        return res.status(201).json({
          success: true,
          data: {
            messageId: sent.message?.id ?? null,
            requestId: null,
            deliveryState: 'pending',
            messageCount: 1,
            text: trimmedText,
            channel: channelIdx,
            toNodeId: 'broadcast',
            protocol: 'meshcore',
            senderName: nameDecision.name,
          },
        });
      } catch (error) {
        if (isMeshCoreSenderNameError(error)) {
          return fail(res, MESHCORE_SENDER_NAME_ERROR_STATUS[error.code], error.code, error.message);
        }
        throw error;
      }
    }

    const result = await manager.sendMessageWithResult(trimmedText, toPublicKey, channelIdx, scopeOverride, false);
    if (!result.ok) return fail(res, 400, 'SEND_FAILED', 'Failed to send message');

    logger.debug(`📤 v1 API: Sent MeshCore message (user: ${user.username}, source: ${sourceId})`);
    return res.status(201).json({
      success: true,
      data: {
        messageId: result.message?.id ?? null,
        requestId: null,
        deliveryState: 'pending',
        messageCount: 1,
        text: trimmedText,
        channel: toPublicKey ? -1 : channelIdx,
        toNodeId: toPublicKey ? meshcoreNodeKey(toPublicKey) : 'broadcast',
        protocol: 'meshcore',
      },
    });
  } catch (error) {
    if (isTxDisabledError(error)) return fail(res, 409, 'TX_DISABLED', 'Transmit is disabled on this source');
    logger.error('Error sending MeshCore message via v1 API:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Failed to send message');
  }
}

/**
 * Audit a v1 send. Fire-and-forget and text-free, same shape as
 * POST /api/messages/send (`via: 'v1'`). A failed write never fails the
 * response: the radio already transmitted, and a 500 would invite a retry.
 */
function auditV1Send(
  req: Request,
  info: { sourceId: string; destinationNum: number | undefined; meshChannel: number; replyId: number | undefined; tapback?: boolean },
): void {
  try {
    databaseService
      .auditLogAsync(
        req.user?.id ?? null,
        'message_sent',
        'messages',
        JSON.stringify({
          sourceId: info.sourceId,
          kind: info.destinationNum ? 'dm' : 'channel',
          channel: info.meshChannel,
          destination: info.destinationNum
            ? `!${(info.destinationNum >>> 0).toString(16).padStart(8, '0')}`
            : null,
          replyId: info.replyId ?? null,
          tapback: info.tapback === true,
          via: 'v1',
        }),
        req.ip || null
      )
      .catch((err: unknown) => logger.error('[Messages] v1 send audit write failed:', err));
  } catch (err) {
    logger.error('[Messages] v1 send audit write failed:', err);
  }
}

/**
 * POST /api/v1/messages
 * Send a new message to a channel or directly to a node
 *
 * Request body:
 * - text: string (required) - The message text to send
 * - channel: number (optional) - Channel number (0-7) to send to
 * - toNodeId: string (optional) - Node ID (e.g., "!a1b2c3d4") for direct message
 * - replyId: number (optional) - Request ID of message being replied to
 * - emoji: 0 | 1 (optional, Meshtastic only) - 1 sends the text as a tapback
 *   (emoji reaction) to `replyId` instead of an ordinary reply (#6636); text must then be
 *   exactly one emoji, ZWJ sequences included (#6855)
 *
 * Notes:
 * - Either channel OR toNodeId must be provided, not both
 * - Channel messages require channel_X:write permission
 * - Direct messages require messages:write permission
 * - Long messages (>200 bytes) are automatically split and queued for delivery
 *   with 30-second intervals between parts
 *
 * Response:
 * - messageId: string - Unique message ID for tracking (format: nodeNum_requestId)
 * - requestId: number - Request ID for matching delivery acknowledgments (first message if split)
 * - deliveryState: string - Initial delivery state ("pending" or "queued")
 * - messageCount: number - Number of messages (>1 if the message was split)
 * - queueIds: string[] - Queue IDs for tracking split messages (only if split)
 */
router.post('/', messageLimiter, async (req: Request, res: Response) => {
  try {
    const { text, channel, toNodeId, replyId, emoji } = req.body;
    // Scope priority: path (:sourceId) → query → body.sourceId.
    const msgSourceId = requireScopedSourceId(req, res);
    if (!msgSourceId) return;
    if (isMeshCoreSource(req)) {
      if (emoji !== undefined && emoji !== null && emoji !== 0) {
        return fail(res, 400, 'INVALID_INPUT', 'emoji is supported on Meshtastic sources only');
      }
      return await sendMeshCoreMessage(req, res, msgSourceId);
    }
    if (req.body?.senderName !== undefined && req.body?.senderName !== null) {
      return fail(res, 400, 'INVALID_INPUT', 'senderName is supported on MeshCore sources only');
    }
    const activeManager = resolveSourceManager(msgSourceId);

    // Validate text is provided
    if (!text || typeof text !== 'string' || text.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Message text is required'
      });
    }

    // Validate that either channel OR toNodeId is provided, not both
    if (channel !== undefined && toNodeId !== undefined) {
      return res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Provide either channel OR toNodeId, not both'
      });
    }

    if (channel === undefined && toNodeId === undefined) {
      return res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'Either channel or toNodeId is required'
      });
    }

    // Validate channel number if provided
    if (channel !== undefined) {
      const channelNum = parseInt(channel);
      if (isNaN(channelNum) || channelNum < 0 || channelNum > 7) {
        return res.status(400).json({
          success: false,
          error: 'Bad Request',
          message: 'Channel must be a number between 0 and 7'
        });
      }
    }

    // Validate toNodeId format if provided
    let destinationNum: number | undefined;
    if (toNodeId !== undefined) {
      if (typeof toNodeId !== 'string' || !toNodeId.startsWith('!')) {
        return res.status(400).json({
          success: false,
          error: 'Bad Request',
          message: 'toNodeId must be a hex string starting with ! (e.g., !a1b2c3d4)'
        });
      }
      // Parse node ID to number (remove leading !)
      destinationNum = parseInt(toNodeId.substring(1), 16);
      if (isNaN(destinationNum)) {
        return res.status(400).json({
          success: false,
          error: 'Bad Request',
          message: 'Invalid node ID format'
        });
      }
    }

    // Validate replyId if provided
    if (replyId !== undefined && typeof replyId !== 'number') {
      return res.status(400).json({
        success: false,
        error: 'Bad Request',
        message: 'replyId must be a number'
      });
    }

    // Validate the tapback flag (#6636): 0 or 1, and a tapback must name the
    // message it reacts to.
    if (emoji !== undefined && emoji !== 0 && emoji !== 1) {
      return fail(res, 400, 'INVALID_INPUT', 'emoji must be 0 or 1');
    }
    if (emoji === 1 && replyId === undefined) {
      return fail(res, 400, 'INVALID_INPUT', 'emoji requires replyId');
    }
    // #6855: other clients render a tapback only when its text is one emoji.
    if (emoji === 1 && (typeof text !== 'string' || !isReactionEmoji(text))) {
      return fail(res, 400, 'INVALID_INPUT', 'A tapback must be a single emoji');
    }

    // Permission checks
    if (destinationNum) {
      // Direct message - check messages:write permission
      if (!req.user?.isAdmin && !(req.user ? await hasPermission(req.user, 'messages', 'write', msgSourceId) : false)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden',
          message: 'Insufficient permissions',
          required: { resource: 'messages', action: 'write' }
        });
      }
    } else {
      // Channel message - check per-channel write permission
      const channelNum = parseInt(channel);
      const channelResource = `channel_${channelNum}` as ResourceType;
      if (!req.user?.isAdmin && !(req.user ? await hasPermission(req.user, channelResource, 'write', msgSourceId) : false)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden',
          message: 'Insufficient permissions',
          required: { resource: channelResource, action: 'write' }
        });
      }
    }

    // An MQTT broker/bridge source has no radio of its own; resolveSourceManager()
    // would send through the PRIMARY TCP radio instead (#5375).
    if (await refuseNonMeshtasticSource(res, msgSourceId, 'message sends')) return;

    const meshChannel = channel !== undefined ? parseInt(channel) : 0;
    const trimmedText = text.trim();

    // Check if message needs to be split (exceeds Meshtastic's byte limit)
    const encoder = new TextEncoder();
    const messageBytes = encoder.encode(trimmedText);

    if (messageBytes.length > MAX_MESSAGE_BYTES) {
      // A tapback is one packet; never split one into a run of replies.
      if (emoji === 1) {
        return fail(res, 400, 'INVALID_INPUT', `A tapback must fit in one message (${MAX_MESSAGE_BYTES} bytes)`);
      }

      // Split the message into chunks
      const messageParts = activeManager.splitMessageForMeshtastic(trimmedText, MAX_MESSAGE_BYTES);

      // Reject messages that would split into too many parts
      if (messageParts.length > MAX_MESSAGE_PARTS) {
        const maxBytes = MAX_MESSAGE_BYTES * MAX_MESSAGE_PARTS;
        logger.warn(`❌ v1 API: Message too long (${messageBytes.length} bytes, ${messageParts.length} parts) - max ${MAX_MESSAGE_PARTS} parts (~${maxBytes} bytes)`);
        return res.status(413).json({
          success: false,
          error: 'Payload Too Large',
          message: `Message too long. Would require ${messageParts.length} parts but maximum is ${MAX_MESSAGE_PARTS} parts (~${maxBytes} bytes)`
        });
      }

      logger.debug(`📝 v1 API: Splitting long message (${messageBytes.length} bytes) into ${messageParts.length} parts`);

      // Queue all parts through messageQueueService
      const queueIds: string[] = [];

      messageParts.forEach((part, index) => {
        const isFirstMessage = index === 0;

        const queueId = activeManager.messageQueue.enqueue(
          part,
          destinationNum || 0, // 0 for channel messages (broadcast)
          isFirstMessage ? replyId : undefined, // Only first message gets replyId
          () => {
            logger.debug(`✅ API message part ${index + 1}/${messageParts.length} delivered`);
          },
          (reason: string) => {
            logger.warn(`❌ API message part ${index + 1}/${messageParts.length} failed: ${reason}`);
          },
          destinationNum ? undefined : meshChannel // Channel for broadcast messages
        );

        queueIds.push(queueId);
      });

      logger.debug(`📤 v1 API: Queued ${messageParts.length} message parts (user: ${req.user?.username}, queueIds: ${queueIds.join(', ')})`);

      auditV1Send(req, { sourceId: activeManager.sourceId, destinationNum, meshChannel, replyId });

      res.status(202).json({
        success: true,
        data: {
          deliveryState: 'queued',
          messageCount: messageParts.length,
          queueIds,
          text: trimmedText,
          channel: destinationNum ? -1 : meshChannel,
          toNodeId: toNodeId || 'broadcast',
          note: `Message split into ${messageParts.length} parts, queued for delivery with 30-second intervals`
        }
      });
    } else {
      // Message fits in one packet - send directly
      const requestId = await activeManager.sendTextMessage(
        trimmedText,
        meshChannel,
        destinationNum,
        replyId,
        emoji === 1 ? 1 : undefined,
        req.user?.id
      );

      // Get local node info to construct messageId
      const localNodeNum = await databaseService.settings.getLocalNodeNumForSource(activeManager.sourceId);
      const messageId = localNodeNum ? `${localNodeNum}_${requestId}` : requestId.toString();

      logger.debug(`📤 v1 API: Sent message via API token (user: ${req.user?.username}, requestId: ${requestId})`);

      auditV1Send(req, { sourceId: activeManager.sourceId, destinationNum, meshChannel, replyId, tapback: emoji === 1 });

      res.status(201).json({
        success: true,
        data: {
          messageId,
          requestId,
          deliveryState: 'pending',
          messageCount: 1,
          text: trimmedText,
          channel: destinationNum ? -1 : meshChannel,
          toNodeId: toNodeId || 'broadcast'
        }
      });
    }
  } catch (error: any) {
    if (isTxDisabledError(error)) {
      return res.status(409).json({ success: false, error: 'Transmit is disabled on this source', code: 'TX_DISABLED' });
    }
    logger.error('Error sending message via v1 API:', error);

    // Check for specific error types
    if (error.message?.includes('Not connected')) {
      return res.status(503).json({
        success: false,
        error: 'Service Unavailable',
        message: 'Not connected to Meshtastic node'
      });
    }

    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to send message'
    });
  }
});

export default router;
