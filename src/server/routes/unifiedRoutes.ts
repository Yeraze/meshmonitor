/**
 * Unified Routes
 *
 * Cross-source endpoints for the unified views. Returns merged data from all
 * sources the authenticated user has read access to, tagged with sourceId and
 * sourceName so the frontend can group and color-code entries.
 */
import { Router, Request, Response } from 'express';
import { excludeLookupOnlySources } from '../utils/lookupOnlySources.js';
import databaseService from '../../services/database.js';
import packetLogService from '../services/packetLogService.js';
import meshcorePacketLogService from '../services/meshcorePacketLogService.js';
import { optionalAuth } from '../auth/authMiddleware.js';
import { logger } from '../../utils/logger.js';
import { ok, fail } from '../utils/apiResponse.js';
import { PortNum, CHANNEL_DB_OFFSET } from '../constants/meshtastic.js';
import { filterPacketsByPermissions, getAllowedChannels } from './packetPermissions.js';
import { isAnyMeshCoreManager, isMeshCoreManager } from '../sourceManagerTypes.js';
import { meshcoreMessageFilter } from '../services/meshcoreMessageFilter.js';
import { isAnyMeshCoreSourceType, isDeviceMeshCoreSourceType } from '../../utils/nodeTypeCategory.js';
import {
  getUserReadableVirtualChannelIds,
  canReadVirtualChannel,
} from '../utils/virtualChannelPermissions.js';
import {
  buildSourceDashboard,
  applyDashboardAgeWindow,
  resolveDashboardAgeWindow,
  localNodeNums,
  dashboardNodePrefilter,
} from '../services/sourceDashboardData.js';
import {
  getFavoriteTelemetrySeries,
  getLatestTelemetrySnapshot,
  parseTelemetryHours,
} from '../services/unifiedTelemetryService.js';
import { parseTelemetryWindow, windowHours } from '../../utils/telemetryCustomRange.js';
import {
  unifiedChannelDisplayName,
  loadSourcePresetNames,
  loadEnabledVirtualChannels,
  PRIMARY_CHANNEL_NAME,
} from '../utils/unifiedChannelNames.js';
import { extractPacketIdFromRowId } from '../utils/messageRowId.js';
import { getMaxNodeAgeHoursForSources } from '../services/nodeDisplaySettings.js';
import { canonicalMessageTime, plausibleRxTime } from '../utils/messageTime.js';
import { storedWireSecond } from '../../utils/meshcoreReactionTarget.js';
import type { DbPacketLog } from '../../db/types.js';
import type { DbMeshCorePacket } from '../../db/repositories/meshcore.js';
import { resolveMeshcoreKeyAccess, filterKeyedMessages } from '../utils/meshcoreKeyAccess.js';
import { keyedChannelNames } from '../utils/meshcoreKeyedChannels.js';
import type { MeshCoreKeyAccessFilter } from '../../db/repositories/index.js';
import { ALL_SOURCES } from '../../db/repositories/base.js';
import { ALL_CHANNELS_PARAM } from '../../utils/unifiedChannelFilter.js';
import { channelKeyFingerprint, pskToHex } from '../services/meshcoreFrameIngest.js';
import {
  clusterMeshCoreReceptions,
  meshcoreClusterRefs,
  MESHCORE_MERGE_WINDOW_MS,
  meshcoreChannelIndexOf,
  type MeshCoreMergeItem,
} from '../utils/meshcoreMessageMerge.js';
import {
  resolveCrossSourceIndex,
  classifyMeshtasticReception,
  classifyMeshCoreReception,
  prepareMeshCoreReception,
  type CrossSourceTags,
} from '../services/crossSourceCorrelation.js';
import { buildUnifiedChannelGroups } from '../services/unifiedChannelGroups.js';
import { resolveUnifiedSenders } from '../services/unifiedSendEligibility.js';
import { loadMqttConsentHiddenSet, dropMessagesNamingHiddenNodes, dropPacketsNamingHiddenNodes, dropRowsNamingHiddenNodes, isAnonymousViewer } from '../utils/mqttConsentVisibility.js';

const router = Router();

/**
 * Every source the unified views draw from. Lookup-only MQTT sources (#6800)
 * are enrichment donors and stay out of every unified view.
 */
async function getViewableSources() {
  return excludeLookupOnlySources(await databaseService.sources.getAllSources());
}

/**
 * Project a MeshCore OTA packet-log row onto the Meshtastic `DbPacketLog` shape
 * so it can ride in the unified packet stream alongside Meshtastic rows.
 *
 * MeshCore OTA captures are far sparser than Meshtastic: there is no sender,
 * recipient, channel, direction-other-than-RX, or decoded payload. Those fields
 * are left null so the frontend renders them as N/A. `payloadType`/Name map onto
 * `portnum`/`portnum_name`, and SNR/RSSI/size carry across directly.
 */
function mapMeshCorePacketToTagged(
  p: DbMeshCorePacket,
  sourceId: string,
  sourceName: string
): DbPacketLog & { sourceId: string; sourceName: string } {
  return {
    id: p.id,
    packet_id: null,
    timestamp: p.timestamp,
    // No numeric sender id (frontend Meshtastic links stay off). Show the
    // derived sender (#6262): advert name, else a key prefix, else the src hash.
    from_node: 0,
    from_node_id: null,
    from_node_longName:
      p.advertName ?? (p.senderPubKey ? p.senderPubKey.slice(0, 8) : p.srcHash ? `#${p.srcHash}` : null),
    to_node: null,
    to_node_id: null,
    to_node_longName: null,
    channel: null,
    portnum: p.payloadType,
    portnum_name: p.payloadTypeName ?? null,
    encrypted: false,
    snr: p.snr ?? null,
    rssi: p.rssi ?? null,
    hop_limit: null,
    hop_start: null,
    relay_node: null,
    payload_size: p.payloadSize ?? null,
    want_ack: null,
    priority: null,
    payload_preview: null,
    metadata: null,
    direction: 'rx',
    created_at: p.createdAt,
    decrypted_by: null,
    decrypted_channel_id: null,
    transport_mechanism: null,
    sourceId,
    sourceName,
  };
}

// All unified routes allow optional auth (some data may be public)
router.use(optionalAuth());


export { extractPacketIdFromRowId } from '../utils/messageRowId.js';

/**
 * GET /api/unified/channels
 *
 * Returns a de-duplicated list of channel names across every source the user
 * has `messages:read` permission for. Each entry includes the list of sources
 * that host a channel with that name (and what number it lives on per source),
 * so the frontend can render a single "Primary" entry even when sources use
 * different channel slots for it.
 *
 * Response shape:
 * ```
 * [
 *   { name: "Primary", sources: [{ sourceId, sourceName, channelNumber }] },
 *   { name: "LongFast", sources: [...] }
 * ]
 * ```
 */
router.get('/channels', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;
    const groups = await buildUnifiedChannelGroups(user, isAdmin);
    // Public shape: exactly sourceId/sourceName/channelNumber per ref.
    res.json(
      groups.map((g) => ({
        name: g.name,
        sources: g.sources.map(({ sourceId, sourceName, channelNumber }) => ({
          sourceId,
          sourceName,
          channelNumber,
        })),
      }))
    );
  } catch (error) {
    logger.error('Error fetching unified channels:', error);
    res.status(500).json({ error: 'Failed to fetch unified channels' });
  }
});

/**
 * GET /api/unified/senders
 *
 * The channel list of `/channels`, annotated with whether THIS viewer can send
 * on each (channel, source) pair right now: permission, source type, live
 * connection and transmit state. Live state, so it is a separate, uncached
 * endpoint rather than extra fields on `/channels`. Anonymous viewers get an
 * empty list before any manager or permission work.
 */
router.get('/senders', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (isAnonymousViewer(user)) return ok(res, { channels: [] });
    const groups = await buildUnifiedChannelGroups(user, user.isAdmin ?? false);
    return ok(res, { channels: await resolveUnifiedSenders(user, groups) });
  } catch (error) {
    logger.error('Error resolving unified senders:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Failed to resolve senders');
  }
});

/**
 * GET /api/unified/messages?channel=<name>&before=<ms>&limit=<N>
 *
 * Returns messages from every source the user has `messages:read` permission
 * for, merged into one stream and **de-duplicated across sources**.
 *
 * The same mesh packet received by multiple sources collapses into a single
 * entry whose `receptions[]` array records how each source heard it (hop
 * count, SNR, RSSI, rxTime). This lets the frontend compare reception quality
 * across the fleet while still rendering one bubble per message.
 *
 * Meshtastic rows merge on the mesh packet id. MeshCore has none, so its rows
 * merge on content: channel secret + sender + text + the wire sender
 * timestamp, with a `createdAt` window between different sources as the
 * fallback (#5587, `utils/meshcoreMessageMerge.ts`). Both merges see only rows
 * that already passed this viewer's per-source checks.
 *
 * Query params:
 *   ?channel=<name>   Filter by channel NAME (not number — sources may place
 *                     the same name on different slots). If omitted, returns
 *                     messages from all channels across all sources (legacy).
 *   ?before=<ms>      Cursor: only include messages whose server DB arrival
 *                     time (createdAt) is strictly less than this. Used for
 *                     infinite-scroll pagination. Switched from device
 *                     rxTime/timestamp to createdAt in issue #3122 so
 *                     future-skewed device clocks can't pin old messages
 *                     at the visible "newest" slot.
 *   ?limit=<N>        Max de-duplicated messages to return (default 100,
 *                     cap 500).
 *
 * Response item shape:
 *   {
 *     dedupKey, packetId, requestId, fromNodeNum, fromNodeId,
 *     fromNodeLongName, fromNodeShortName,
 *     toNodeNum, toNodeId,
 *     channel, channelName,
 *     text, emoji, replyId,
 *     deliveryState?, ackFailed?, routingErrorReceived?, // Meshtastic: from our own sent row only
 *     meshcoreRowRefs?,                 // MeshCore non-reaction: dedupKey of each row behind it
 *     reactionEmoji?, reactionTargetRefs?, // MeshCore reaction: emoji; target row dedupKeys ([] = unmatched)
 *     timestamp,        // canonical device time (earliest rxTime seen) — for display.
 *                       // MeshCore DMs/channels: earliest receipt time (#5973);
 *                       // MeshCore room posts keep the sender's time.
 *     senderTimestamp?, // MeshCore DM/channel: wire sender second, for the clock-offset badge (#5973)
 *     createdAt,        // earliest server DB arrival time across receptions — for ordering/cursor
 *     receptions: [{ sourceId, sourceName, hopStart, hopLimit, hopCount,
 *                    rxSnr, rxRssi, rxTime, timestamp }]
 *   }
 */
router.get('/messages', async (req: Request, res: Response) => {
  try {
    const channelParam = ((req.query.channel as string) || '').trim();
    // `__all__` (#5361): every readable channel, no direct messages, paged by
    // the `before` cursor. Distinct from the legacy no-param form, which keeps
    // its old shape (DMs included, newest window only) for existing callers.
    const allChannels = channelParam === ALL_CHANNELS_PARAM;
    const channelName = allChannels ? '' : channelParam;
    const beforeRaw = req.query.before as string | undefined;
    const before = beforeRaw ? parseInt(beforeRaw, 10) : undefined;
    const limit = Math.min(parseInt((req.query.limit as string) || '100', 10), 500);
    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;

    const [sources, virtualChannels, readableVirtualIds] = await Promise.all([
      getViewableSources(),
      loadEnabledVirtualChannels(),
      getUserReadableVirtualChannelIds(user, isAdmin),
    ]);
    // Modem preset per source — pass into the channel-name resolver so a
    // picker entry like "MediumFast" matches an empty-named slot 0 on a TCP
    // source whose preset derives that label.
    const sourcePresets = await loadSourcePresetNames(sources.map((s) => s.id));

    type Reception = {
      sourceId: string;
      sourceName: string;
      sourceType: string;
      hopStart: number | null;
      hopLimit: number | null;
      /**
       * Decoded hop count (#5366). MeshCore only: meshcore_messages stores the
       * already-unpacked `path_len` hop count (bottom 6 bits). Meshtastic
       * receptions leave this null and the client derives hopStart - hopLimit.
       */
      hopCount: number | null;
      rxSnr: number | null;
      rxRssi: number | null;
      rxTime: number | null;
      timestamp: number;
      /** Broadcast carried a verified XEdDSA signature on this reception (firmware 2.8+). */
      xeddsaSigned: boolean | null;
    };
    type Merged = {
      dedupKey: string;
      packetId: number | null;
      requestId: number | null;
      fromNodeNum: number;
      fromNodeId: string;
      fromNodeLongName?: string;
      fromNodeShortName?: string;
      toNodeNum: number;
      toNodeId: string;
      channel: number;
      channelName: string;
      text: string;
      emoji: number | null;
      replyId: number | null;
      timestamp: number;
      createdAt: number;
      receptions: Reception[];
      /** MeshCore reaction entry (#5759): its emoji. */
      reactionEmoji?: string;
      /** MeshCore reaction entry: dedupKeys of target rows; empty = unmatched. */
      reactionTargetRefs?: string[];
      /** MeshCore non-reaction entry: dedupKey of every row behind it. */
      meshcoreRowRefs?: string[];
      /**
       * MeshCore DM / channel entry (#5973): the wire sender second of the
       * reception that opened the cluster, or null when none is stored. The
       * client shows the sender's clock offset from it. Absent on room posts.
       */
      senderTimestamp?: number | null;
      /** MeshCore entry (#6500): region name of the first reception that has one; a reply reuses it. */
      scopeName?: string;
      /**
       * Meshtastic Data.bitfield bit 2 (#6449): the sender flagged this packet
       * as sent by an automation. True when any reception carried the bit.
       * Absent on MeshCore entries (no such flag).
       */
      isAutomation?: boolean;
      /**
       * Meshtastic delivery state of OUR OWN sent row (pending / delivered /
       * confirmed / failed). Absent on received-only packets and MeshCore entries.
       */
      deliveryState?: string | null;
      ackFailed?: boolean;
      routingErrorReceived?: boolean;
    };

    const merged = new Map<string, Merged>();

    // Fetch 2x limit per source so dedup can't starve the result set when
    // multiple sources all heard the same packet (N sources × same packet → 1
    // entry; need ~N*limit pre-dedup to fill the page).
    //
    // This deliberately does NOT widen the window to keep a message exclusive to
    // a single high-traffic source on-screen longer before it scrolls out
    // (#3719). That persistence is handled structurally on the client: the
    // unified feed is append-only (foldUnifiedMessagePages / #3738), so a
    // message that has been displayed stays displayed regardless of how far the
    // server window has moved on — at any traffic rate, not just a fixed
    // headroom. Inflating fetchLimit here would only add per-poll fetch cost.
    const fetchLimit = limit * 2;

    // MeshCore messages live in `meshcore_messages` (not the Meshtastic
    // `messages` table), so they need their own fetch + mapping onto the unified
    // shape. MeshCore has no nodeNum (identity is a public key) and no mesh
    // packet id, so the numeric node fields stay 0 and the cross-source
    // dedupKey is derived from row content (#5587, see
    // utils/meshcoreMessageMerge.ts). Channel names resolve through the SAME
    // channels table the Meshtastic path uses (MeshCore syncs its channels
    // there), so the `/channels` picker already lists them.
    //
    // Rows are only COLLECTED per source here, after that source's permission
    // checks and the keyed-row gate; they are merged once every source is in.
    // A row the viewer may not read never reaches the merge, so a merged entry
    // cannot name a source the viewer cannot read.
    type MeshCoreRow = Awaited<ReturnType<typeof databaseService.meshcore.getChannelMessages>>[number];
    type MeshCoreItem = MeshCoreMergeItem<MeshCoreRow> & {
      source: { id: string; name: string; type: string };
      channelIdx: number | null;
      channelName: string;
    };
    const meshcoreItems: MeshCoreItem[] = [];

    // A channel's index differs per source (device slot, keyed bucket, MQTT),
    // so two sources hold the same channel when they hold the same SECRET. The
    // fingerprint of that secret is the cross-source channel identity.
    const fingerprintOfPsk = (psk: unknown): string | null => {
      const secretHex = typeof psk === 'string' ? pskToHex(psk) : null;
      return secretHex ? channelKeyFingerprint(secretHex) : null;
    };
    // An MQTT ingest source owns no channel rows: it files a message under the
    // slot of whichever source's key opened it, and does not record which
    // source that was. The slot names a secret only when every source that
    // uses that slot holds the same one. Read once, on first need.
    let slotFingerprints: Promise<Map<number, Set<string>>> | null = null;
    const loadSlotFingerprints = async (): Promise<Map<number, Set<string>>> => {
      const out = new Map<number, Set<string>>();
      try {
        for (const c of (await databaseService.channels.getAllChannels(ALL_SOURCES)) ?? []) {
          const fp = fingerprintOfPsk(c.psk);
          if (!fp) continue;
          const idx = Number(c.id);
          const set = out.get(idx) ?? new Set<string>();
          set.add(fp);
          out.set(idx, set);
        }
      } catch (err) {
        logger.debug('Failed to read channel keys for MeshCore merge:', err);
      }
      return out;
    };
    // #5551: repeater-decrypted channel rows are gated on access to their key.
    let meshcoreKeyAccess: Promise<MeshCoreKeyAccessFilter> | null = null;
    const ingestMeshCore = async (source: { id: string; name: string; type: string }): Promise<void> => {
      const canReadMessages = isAdmin || (user
        ? await databaseService.checkPermissionAsync(user.id, 'messages', 'read', source.id)
        : false);

      // Build an index → display-name map for labelling, and (when filtering)
      // resolve the requested channel name to its index(es) on this source.
      let chans: Awaited<ReturnType<typeof databaseService.channels.getAllChannels>> = [];
      try {
        chans = (await databaseService.channels.getAllChannels(source.id)) ?? [];
      } catch (err) {
        logger.warn(`Failed to load MeshCore channels for source ${source.id}:`, err);
      }
      const presetName = sourcePresets.get(source.id) ?? null;
      const nameByIdx = new Map<number, string>();
      for (const c of chans) {
        const nm = unifiedChannelDisplayName(c as any, presetName);
        if (nm) nameByIdx.set((c as any).id as number, nm);
      }
      const fingerprintBySlot = new Map<number, string>();
      for (const c of chans) {
        const fp = fingerprintOfPsk(c.psk);
        if (fp) fingerprintBySlot.set(Number(c.id), fp);
      }
      // Keyed channels (#5551) have no slot on this source; name them from
      // the channel that holds their key.
      try {
        for (const [idx, nm] of await keyedChannelNames(source.id)) {
          if (!nameByIdx.has(idx)) nameByIdx.set(idx, nm);
        }
      } catch (err) {
        logger.debug(`Failed to name keyed MeshCore channels for source ${source.id}:`, err);
      }

      let rows: Awaited<ReturnType<typeof databaseService.meshcore.getChannelMessages>>;
      if (channelName) {
        const channelNameLower = channelName.toLowerCase();
        const matchedIdx: number[] = [];
        for (const [idx, nm] of nameByIdx) {
          if (nm.toLowerCase() !== channelNameLower) continue;
          const canRead = canReadMessages || (user
            ? await databaseService.checkPermissionAsync(user.id, `channel_${idx}`, 'read', source.id)
            : false);
          if (canRead) matchedIdx.push(idx);
        }
        if (matchedIdx.length === 0) return; // no matching readable channel here
        const perChannel = await Promise.all(
          matchedIdx.map((idx) => databaseService.meshcore.getChannelMessages(idx, fetchLimit, source.id)),
        );
        rows = perChannel.flat();
      } else if (allChannels) {
        // Every channel, no DMs or room posts. Rows are read a merge window
        // past the cursor so a message that straddles it keeps its later
        // receptions; the entry-level cursor check below drops the overshoot.
        const rowCursor = before === undefined ? undefined : before + MESHCORE_MERGE_WINDOW_MS;
        rows = await databaseService.meshcore.getRecentChannelMessages(fetchLimit, source.id, rowCursor);
        if (!canReadMessages) {
          // No broad grant: keep only the channels this viewer may read.
          const readable = new Map<number, boolean>();
          const kept: typeof rows = [];
          for (const m of rows) {
            const idx = meshcoreChannelIndexOf(m) ?? 0;
            let canRead = readable.get(idx);
            if (canRead === undefined) {
              canRead = user
                ? await databaseService.checkPermissionAsync(user.id, `channel_${idx}`, 'read', source.id)
                : false;
              readable.set(idx, canRead);
            }
            if (canRead) kept.push(m);
          }
          rows = kept;
        }
      } else {
        // No channel filter: include this source's channel + DM traffic. DMs
        // (and the whole MeshCore feed) ride on the broad messages:read grant.
        if (!canReadMessages) return;
        rows = await databaseService.meshcore.getRecentMessages(fetchLimit, source.id);
      }

      meshcoreKeyAccess ??= resolveMeshcoreKeyAccess(user);
      rows = filterKeyedMessages(rows, await meshcoreKeyAccess);

      // #5759: a reaction from an ignored or blocked sender is dropped. Plain
      // rows are untouched (Unified applies no ignore list to them).
      if (rows.some((x) => x.reactionEmoji)) {
        try {
          const { sourceManagerRegistry } = await import('../sourceManagerRegistry.js');
          const mgr = sourceManagerRegistry.getManager(source.id);
          const selfKey = mgr && isMeshCoreManager(mgr) ? mgr.getLocalNode()?.publicKey ?? null : null;
          const dropped = new Set(
            meshcoreMessageFilter
              .annotate(source.id, rows.filter((x) => x.reactionEmoji), selfKey)
              .filter((x) => (x as { filtered?: string }).filtered)
              .map((x) => x.id),
          );
          rows = rows.filter((x) => !(x.reactionEmoji && dropped.has(x.id)));
        } catch (err) {
          logger.debug('MeshCore reaction filter failed in unified feed:', err);
        }
      }

      for (const m of rows) {
        // A legacy channel-0 row has no `channel-N` key on either side; in the
        // all-channels read every row is channel traffic, so it is channel 0.
        const idx = meshcoreChannelIndexOf(m) ?? (allChannels ? 0 : null);
        let channelIdentity: string | null = null;
        if (idx !== null) {
          channelIdentity = m.keyFingerprint ?? fingerprintBySlot.get(idx) ?? null;
          if (!channelIdentity && !isDeviceMeshCoreSourceType(source.type)) {
            slotFingerprints ??= loadSlotFingerprints();
            const candidates = (await slotFingerprints).get(idx);
            if (candidates?.size === 1) channelIdentity = [...candidates][0];
          }
        }
        meshcoreItems.push({
          row: m,
          sourceId: source.id,
          channelIdentity,
          source,
          channelIdx: idx,
          channelName:
            (idx != null ? nameByIdx.get(idx) : null) ??
            (channelName || (idx != null ? (idx === 0 ? PRIMARY_CHANNEL_NAME : `Channel ${idx}`) : '')),
        });
      }
    };

    await Promise.all(
      sources.map(async (source) => {
        if (isAnyMeshCoreSourceType(source.type)) {
          await ingestMeshCore(source);
          return;
        }
        const canReadMessages = isAdmin || (user
          ? await databaseService.checkPermissionAsync(user.id, 'messages', 'read', source.id)
          : false);

        // Sender display names, filled once this source's page of messages is
        // known (see the lookup after the message fetch below).
        const nodeMap = new Map<number, { longName?: string; shortName?: string }>();
        // Channel numbers on THIS source to fetch messages from. For a named
        // channel request this is the physical slot AND/OR any virtual channel
        // on this source sharing that name. For the legacy "no filter" path
        // it stays undefined and we fall back to `allowedChannelsOnSource`.
        let channelNumbers: number[] | undefined;
        // Channels on this source the user can read. Populated only when
        // needed (no channelName → we have to filter per channel). Includes
        // synthetic virtual channel numbers (CHANNEL_DB_OFFSET + vcId).
        let allowedChannelsOnSource: Set<number> | null = null;

        const [chansResult] = await Promise.allSettled([
          databaseService.channels.getAllChannels(source.id),
        ]);

        const presetName = sourcePresets.get(source.id) ?? null;
        const channelNameByNum = new Map<number, string>();
        if (chansResult.status === 'fulfilled') {
          for (const c of chansResult.value ?? []) {
            const dn = unifiedChannelDisplayName(c, presetName);
            if (dn) channelNameByNum.set(c.id, dn);
          }
        }

        // Virtual channels are global — every enabled channel-database entry
        // can decrypt packets on this source — so every readable virtual
        // channel is in scope. Shared between the named-channel and legacy
        // paths below.
        const vcsOnSource = virtualChannels.filter(
          (vc) => vc.id != null &&
            canReadVirtualChannel(vc.id, readableVirtualIds),
        );
        for (const vc of vcsOnSource) {
          if (vc.id != null && vc.name) {
            channelNameByNum.set(CHANNEL_DB_OFFSET + vc.id, vc.name.trim());
          }
        }

        if (channelName) {
          if (chansResult.status === 'rejected') {
            logger.warn(
              `Failed to resolve channel '${channelName}' for source ${source.id}:`,
              chansResult.reason
            );
            return;
          }
          const chans = chansResult.value;
          const resolved: number[] = [];

          // Match channel name case-insensitively. The unified picker groups
          // names case-insensitively (see `/channels` upsert helper), so the
          // resolver here must too — otherwise a source whose stored name
          // differs only in casing (e.g. "primary" vs "Primary") returns zero
          // messages even though the picker showed a single entry.
          const channelNameLower = channelName.toLowerCase();

          // Physical slot matches. MQTT bridges/brokers can have multiple
          // slots on a single source with the same channel name (different
          // upstream gateways place "LongFast" at different slots) — collect
          // ALL matches, not just the first. The preset hint lets empty-named
          // slot 0 on a TCP source match a picker entry like "MediumFast".
          const presetName = sourcePresets.get(source.id) ?? null;
          const physMatches = (chans ?? []).filter(
            (c) => (unifiedChannelDisplayName(c as any, presetName) ?? '').toLowerCase() === channelNameLower
          );
          for (const match of physMatches) {
            const physNum = (match as any).id as number;
            const canReadChannel = canReadMessages || (user
              ? await databaseService.checkPermissionAsync(
                  user.id,
                  `channel_${physNum}`,
                  'read',
                  source.id,
                )
              : false);
            if (canReadChannel) resolved.push(physNum);
          }

          // Virtual channel matches on this source. Same name → same group:
          // we union the stored channel numbers (physical slot and synthetic
          // CHANNEL_DB_OFFSET+vcId) so the unified stream includes both.
          for (const vc of vcsOnSource) {
            if ((vc.name ?? '').trim().toLowerCase() === channelNameLower && vc.id != null) {
              resolved.push(CHANNEL_DB_OFFSET + vc.id);
            }
          }

          if (resolved.length === 0) return; // source has no matching readable channel
          channelNumbers = resolved;
        } else {
          // No channel filter: build the set of channels on this source the
          // user can actually read. Skip the source entirely if empty.
          allowedChannelsOnSource = new Set<number>();
          for (let n = 0; n <= 7; n++) {
            const allow = canReadMessages || (user
              ? await databaseService.checkPermissionAsync(
                  user.id,
                  `channel_${n}`,
                  'read',
                  source.id,
                )
              : false);
            if (allow) allowedChannelsOnSource.add(n);
          }
          // Virtual channels the user can read on this source.
          for (const vc of vcsOnSource) {
            if (vc.id != null) {
              allowedChannelsOnSource.add(CHANNEL_DB_OFFSET + vc.id);
            }
          }
          if (allowedChannelsOnSource.size === 0 && !(canReadMessages && !allChannels)) return;
        }

        // Fetch messages. Kept sequential after the channel lookup because the
        // query depends on `channelNumbers`.
        let msgs: Awaited<ReturnType<typeof databaseService.messages.getMessages>>;
        if (channelNumbers !== undefined && channelNumbers.length > 0) {
          // Named channel: may map to a physical slot, a virtual slot, or
          // both on this source. Fan out the per-channel queries and merge —
          // packet-id dedup later collapses any overlap for the rare case
          // where a packet somehow lands in both.
          const perChannel = await Promise.all(
            channelNumbers.map((cn) =>
              databaseService.messages.getMessagesBeforeInChannel(
                cn,
                before,
                fetchLimit,
                source.id,
              ),
            ),
          );
          msgs = perChannel.flat();
        } else if (allChannels) {
          // Every readable channel in one cursor-paged query. The channel list
          // is the filter, so DMs (channel -1) never load and each page holds
          // `fetchLimit` rows however far back the cursor sits.
          msgs = await databaseService.messages.getMessagesBeforeInChannels(
            [...(allowedChannelsOnSource ?? [])],
            before,
            fetchLimit,
            source.id,
          );
        } else {
          // Legacy: no channel filter. Cursor-less offset fetch.
          // Exclude traceroute responses — the UI filters them out of message
          // lists, so they'd only waste slots in the capped window and evict
          // real DMs (issue #2741).
          msgs = await databaseService.messages.getMessages(fetchLimit, 0, source.id, [PortNum.TRACEROUTE_APP]);
          if (before !== undefined) {
            // Cursor is createdAt (server arrival time) to match the channel
            // path and resist future-skewed device clocks (#3122).
            msgs = msgs.filter((m) => m.createdAt < before);
          }
          // Filter to channels the user can read on this source. DMs (no
          // channel or explicitly -1) require the broader messages:read grant.
          if (allowedChannelsOnSource) {
            msgs = msgs.filter((m) => {
              const ch = (m as any).channel;
              if (ch == null || ch === -1) return canReadMessages;
              return allowedChannelsOnSource!.has(ch);
            });
          }
        }

        // #5156: an anonymous caller loses messages from/to consent-hidden nodes.
        msgs = dropMessagesNamingHiddenNodes(msgs, await loadMqttConsentHiddenSet(req.user, [source.id]), source.id);

        // Sender names for this page only, not every node on the source: the
        // whole-source load cost ~250 ms per 10 s poll on a 17k-node install.
        // A failed lookup leaves names blank; the messages still come through.
        try {
          const names = await databaseService.nodes.getNodeNamesByNums(
            [...new Set(msgs.map((m) => Number(m.fromNodeNum)))],
            [source.id],
          );
          for (const [nodeNum, n] of names) {
            nodeMap.set(nodeNum, {
              longName: n.longName ?? undefined,
              shortName: n.shortName ?? undefined,
            });
          }
        } catch (err) {
          logger.warn(`Failed to load nodes for source ${source.id}:`, err);
        }

        for (const m of msgs) {
          // Resolve through the shared helpers so this view's dedup timestamp
          // and per-reception rxTime use the same implausible-rxTime guard as
          // message display (#4206, building on #3263) — an MQTT unset rxTime
          // of 0, or an unsynced-RTC node's small boot-uptime value, must not
          // win over the real timestamp.
          const canonical = canonicalMessageTime(m);
          const rxTime = plausibleRxTime(m.rxTime);
          const reqId = (m.requestId ?? null) as number | null;
          const fromNum = Number(m.fromNodeNum);
          // Dedup key priority:
          //   1. Mesh packet id (extracted from the row id) — the only field
          //      that is identical across sources for the same mesh packet.
          //   2. requestId — populated for Virtual Node ACK tracking.
          //   3. Text + 1s window — last-resort fallback, single-source only.
          const packetId = extractPacketIdFromRowId(String((m as any).id ?? ''));
          const dedupKey = packetId != null
            ? `${fromNum}:p${packetId}`
            : reqId != null
              ? `${fromNum}:r${reqId}`
              : `${fromNum}:${m.text ?? ''}:${Math.floor(canonical / 1000)}`;

          const reception: Reception = {
            sourceId: source.id,
            sourceName: source.name,
            sourceType: source.type,
            hopStart: m.hopStart ?? null,
            hopLimit: m.hopLimit ?? null,
            hopCount: null,
            rxSnr: m.rxSnr ?? null,
            rxRssi: m.rxRssi ?? null,
            rxTime,
            timestamp: m.timestamp,
            xeddsaSigned: m.xeddsaSigned ?? null,
          };

          // Only our own sent row carries delivery state; received rows leave
          // all three empty.
          const hasDelivery = m.deliveryState != null || !!m.ackFailed || !!m.routingErrorReceived;

          const existing = merged.get(dedupKey);
          if (existing) {
            // A source can hold two rows for one packet: a server-decrypted
            // message is also stored as a `_dbchan` / `_radio` copy. That is
            // still one reception, so only fill in what the first row lacked
            // (#7025).
            const sameSource = existing.receptions.find((r) => r.sourceId === source.id);
            if (sameSource) {
              sameSource.hopStart ??= reception.hopStart;
              sameSource.hopLimit ??= reception.hopLimit;
              sameSource.rxSnr ??= reception.rxSnr;
              sameSource.rxRssi ??= reception.rxRssi;
              sameSource.rxTime ??= reception.rxTime;
              sameSource.xeddsaSigned ??= reception.xeddsaSigned;
            } else {
              existing.receptions.push(reception);
            }
            // Upgrade delivery state if the sent row arrived after a received
            // copy from another source (same ordering reason as below).
            if (hasDelivery && existing.deliveryState == null && !existing.ackFailed && !existing.routingErrorReceived) {
              existing.deliveryState = m.deliveryState ?? null;
              existing.ackFailed = !!m.ackFailed;
              existing.routingErrorReceived = !!m.routingErrorReceived;
            }
            // Canonical = earliest heard
            if (canonical < existing.timestamp) existing.timestamp = canonical;
            // createdAt = earliest DB arrival across all receptions (#3122)
            if (m.createdAt < existing.createdAt) existing.createdAt = m.createdAt;
            // The bit is set by the sender, so any reception that saw it
            // speaks for the whole packet (#6449).
            if (m.isAutomation) existing.isAutomation = true;
            // Upgrade sender display names if a later source knows the node
            // and the first-seen entry didn't. Common when one source's
            // nodes.getAllNodes failed or simply hasn't learned the sender yet.
            if (!existing.fromNodeLongName || !existing.fromNodeShortName) {
              const sender = nodeMap.get(fromNum);
              if (sender?.longName && !existing.fromNodeLongName) {
                existing.fromNodeLongName = sender.longName;
              }
              if (sender?.shortName && !existing.fromNodeShortName) {
                existing.fromNodeShortName = sender.shortName;
              }
            }
            // Upgrade tapback metadata if a later source has it and the
            // first-seen entry didn't. The per-source `Promise.all` ingest
            // order is non-deterministic, so a row from a source that lost
            // emoji/replyId (e.g. a stale insert) could otherwise win the
            // race and make a tapback render as a full inline message.
            // Once set, prefer the populated value: any source with the
            // metadata is correct because the underlying mesh packet is
            // identical across receivers.
            if ((existing.emoji == null || existing.emoji === 0) && m.emoji != null && m.emoji > 0) {
              existing.emoji = m.emoji;
            }
            if (existing.replyId == null && m.replyId != null && m.replyId > 0) {
              existing.replyId = m.replyId;
            }
            if (!existing.channelName) {
              const chName = channelName || channelNameByNum.get(m.channel);
              if (chName) existing.channelName = chName;
            }
          } else {
            const sender = nodeMap.get(fromNum);
            const resolvedChannelName =
              channelName ||
              channelNameByNum.get(m.channel) ||
              (m.channel === 0 ? (presetName ?? PRIMARY_CHANNEL_NAME) : `Channel ${m.channel}`);
            merged.set(dedupKey, {
              dedupKey,
              packetId,
              requestId: reqId,
              fromNodeNum: fromNum,
              fromNodeId: m.fromNodeId,
              fromNodeLongName: sender?.longName,
              fromNodeShortName: sender?.shortName,
              toNodeNum: Number(m.toNodeNum),
              toNodeId: m.toNodeId,
              channel: m.channel,
              channelName: resolvedChannelName,
              text: m.text ?? '',
              emoji: m.emoji ?? null,
              replyId: m.replyId ?? null,
              timestamp: canonical,
              createdAt: m.createdAt,
              receptions: [reception],
              ...(m.isAutomation ? { isAutomation: true } : {}),
              ...(hasDelivery
                ? {
                    deliveryState: m.deliveryState ?? null,
                    ackFailed: !!m.ackFailed,
                    routingErrorReceived: !!m.routingErrorReceived,
                  }
                : {}),
            });
          }
        }
      })
    );

    // MeshCore: one entry per logical message, one reception per source that
    // heard it (#5587). The `before` cursor applies to the ENTRY's createdAt
    // (its earliest reception), not to each row: filtering rows first would
    // strip the later receptions off a message that straddles the cursor.
    // Keys cannot collide with Meshtastic entries in `merged`: those start
    // with a node number, these with `mc:` / `mcx:`.
    for (const cluster of clusterMeshCoreReceptions(meshcoreItems)) {
      const first = cluster.members[0];
      const m = first.row;
      if (before !== undefined && !(m.createdAt < before)) continue;
      const refs = meshcoreClusterRefs(cluster);
      // #5973: a DM or channel entry shows its EARLIEST receipt time (members
      // are in createdAt order) and carries the sender second for the offset.
      // A room post replays on login, so it keeps the sender's time.
      const roomPost = m.messageType === 'room_post';
      const scopeName = cluster.members.find((x) => x.row.scopeName?.trim())?.row.scopeName ?? undefined;
      merged.set(cluster.dedupKey, {
        dedupKey: cluster.dedupKey,
        packetId: null,
        requestId: null,
        fromNodeNum: 0,
        fromNodeId: m.fromPublicKey,
        // The sender name and channel label come from the first reception
        // that has one: a keyed channel can be unnamed on one source.
        fromNodeLongName: cluster.members.find((x) => x.row.fromName)?.row.fromName ?? undefined,
        fromNodeShortName: undefined,
        toNodeNum: 0,
        toNodeId: m.toPublicKey ?? '',
        channel: first.channelIdx ?? -1,
        channelName: cluster.members.find((x) => x.channelName)?.channelName ?? '',
        text: m.text ?? '',
        emoji: null,
        replyId: null,
        timestamp: roomPost ? m.timestamp : m.createdAt,
        createdAt: m.createdAt,
        ...(roomPost ? {} : { senderTimestamp: storedWireSecond(m) }),
        ...(scopeName ? { scopeName } : {}),
        ...(refs.reactionEmoji
          ? { reactionEmoji: refs.reactionEmoji, reactionTargetRefs: refs.reactionTargetRefs ?? [] }
          : { meshcoreRowRefs: refs.rowRefs }),
        receptions: cluster.members.map((x): Reception => ({
          sourceId: x.source.id,
          sourceName: x.source.name,
          sourceType: x.source.type,
          hopStart: null,
          hopLimit: null,
          hopCount: x.row.hopCount ?? null,
          rxSnr: x.row.snr ?? null,
          rxRssi: x.row.rssi ?? null,
          rxTime: null,
          // Each source's own receipt time, except on a room post (#5973).
          timestamp: roomPost ? x.row.timestamp : x.row.createdAt,
          // MeshCore has no XEdDSA packet signing concept.
          xeddsaSigned: null,
        })),
      });
    }

    // Sort receptions within each merged entry so the frontend modal renders
    // them in a stable order (earliest-heard first).
    for (const m of merged.values()) {
      m.receptions.sort((a, b) => a.timestamp - b.timestamp);
    }

    const allMerged = Array.from(merged.values());
    // Sort newest-first by server DB arrival time (createdAt) rather than the
    // canonical device timestamp so a packet with a future-skewed device clock
    // can't pin itself to the top of the feed (#3122).
    allMerged.sort((a, b) => b.createdAt - a.createdAt);

    res.json(allMerged.slice(0, limit));
  } catch (error) {
    logger.error('Error fetching unified messages:', error);
    res.status(500).json({ error: 'Failed to fetch unified messages' });
  }
});

/**
 * GET /api/unified/telemetry?hours=24
 *
 * Returns the latest telemetry reading per node per type across all accessible
 * sources, sorted by timestamp descending. Each entry includes `sourceId`,
 * `sourceName`, and whether it is on that source's favorites list
 * (`favorited`) and the caller may change that list (`canEditFavorite`).
 * One query per source (#5896); the per-node rules of GET
 * /api/telemetry/:nodeId apply (see unifiedTelemetryService).
 *
 * ?hours=N  -> only include readings from the past N hours (default 24, max 168)
 */
router.get('/telemetry', async (req: Request, res: Response) => {
  try {
    const hours = parseTelemetryHours(req.query.hours);
    res.json(await getLatestTelemetrySnapshot(req.user, hours));
  } catch (error) {
    logger.error('Error fetching unified telemetry:', error);
    res.status(500).json({ error: 'Failed to fetch unified telemetry' });
  }
});

/**
 * GET /api/unified/telemetry/series?hours=24
 * GET /api/unified/telemetry/series?start=<ms>&end=<ms>  (custom range, #6829)
 *
 * The cross-source Telemetry Dashboard (#5896): every favorited series across
 * the sources the caller may read, one chart per (node, type) with one line
 * per source, averaged to ~240 points per line. Same per-node rules as GET
 * /api/telemetry/:nodeId.
 */
router.get('/telemetry/series', async (req: Request, res: Response) => {
  try {
    // A custom range replaces `hours`; the start is clamped to the longest
    // retention window and the averaging still targets ~240 points per line.
    if (req.query.start !== undefined || req.query.end !== undefined) {
      const window = parseTelemetryWindow(req.query.start, req.query.end);
      if (!window) {
        return fail(res, 400, 'INVALID_RANGE', 'start and end must be ms timestamps with end after start');
      }
      return ok(res, await getFavoriteTelemetrySeries(req.user, windowHours(window), window.endMs));
    }
    const hours = parseTelemetryHours(req.query.hours);
    ok(res, await getFavoriteTelemetrySeries(req.user, hours));
  } catch (error) {
    logger.error('Error fetching unified telemetry series:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch telemetry series');
  }
});

// Normalize a `since` timestamp to milliseconds (auto-detect seconds vs ms).
function normalizeSinceToMs(value: string): number | undefined {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return undefined;
  return n < 10_000_000_000 ? n * 1000 : n;
}

const ALL_CHANNELS = new Set<number>([0, 1, 2, 3, 4, 5, 6, 7]);

/**
 * Resolve the per-source packet-visibility context (allowed channels + DM read)
 * for the authenticated user, mirroring `requirePacketPermissions` but applied
 * per source because permissions are per-source.
 */
async function packetVisibilityForSource(
  user: { id: number } | undefined,
  isAdmin: boolean,
  sourceId: string
): Promise<{ allowedChannels: Set<number>; canReadMessages: boolean }> {
  if (isAdmin) return { allowedChannels: ALL_CHANNELS, canReadMessages: true };
  if (!user) return { allowedChannels: new Set<number>(), canReadMessages: false };
  const perms = await databaseService.getUserPermissionSetAsync(user.id, sourceId);
  return {
    allowedChannels: getAllowedChannels(perms),
    canReadMessages: perms.messages?.read === true,
  };
}

type CrossSourceFilter = 'any' | 'origin' | 'relay';

function isCrossSourceFilter(v: string): v is CrossSourceFilter {
  return v === 'any' || v === 'origin' || v === 'relay';
}

/** Cross-source tags (#5559) added to a unified packet row. All null when untagged. */
interface CrossSourceRowFields {
  originSourceId: string | null;
  originSourceName: string | null;
  likelyRelaySourceId: string | null;
  likelyRelaySourceName: string | null;
  likelyRelayCandidateCount: number;
  crossSourceTransport: CrossSourceTags['transport'] | null;
}

function withCrossSourceFields<T extends object>(
  row: T,
  tags: CrossSourceTags | null,
  sourceNameById: Map<string, string>,
): T & CrossSourceRowFields {
  return {
    ...row,
    originSourceId: tags?.originSourceId ?? null,
    originSourceName: tags?.originSourceId ? sourceNameById.get(tags.originSourceId) ?? null : null,
    likelyRelaySourceId: tags?.likelyRelaySourceId ?? null,
    likelyRelaySourceName: tags?.likelyRelaySourceId ? sourceNameById.get(tags.likelyRelaySourceId) ?? null : null,
    likelyRelayCandidateCount: tags?.likelyRelayCandidates.length ?? 0,
    crossSourceTransport: tags?.transport ?? null,
  };
}

function matchesCrossSourceFilter(row: CrossSourceRowFields, filter: CrossSourceFilter): boolean {
  if (filter === 'origin') return row.originSourceId !== null;
  if (filter === 'relay') return row.likelyRelaySourceId !== null;
  return row.originSourceId !== null || row.likelyRelaySourceId !== null;
}

/** Parse an optional non-negative integer query param; undefined when absent or invalid. */
function parseOptionalInt(v: unknown): number | undefined {
  if (typeof v !== 'string' || v === '') return undefined;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * GET /api/unified/packets
 *
 * Live packet stream merged across every source the authenticated user can read,
 * tagged with `{ sourceId, sourceName }`. This is an RF-level monitor, so packets
 * are NOT deduplicated: a single mesh packet heard by N sources appears as N rows
 * (one per receiving radio). Paginated with a composite keyset cursor that mirrors
 * the `timestamp DESC, id DESC` row order, so paging never skips/duplicates rows
 * that share a millisecond timestamp.
 *
 * Query:
 *   ?cursor=<ts>_<id>       keyset cursor; omit for the newest page
 *   ?limit=N                page size (default 100, max 200)
 *   ?portnum=N              filter by PortNum
 *   ?encrypted=true|false   filter encrypted/decoded
 *   ?transport_mechanism=N  filter by transport mechanism
 *   ?from_node=N            filter by sender nodeNum
 *   ?sourceId=<id>          restrict the stream to a single source
 *   ?crossSource=any|origin|relay  only rows another readable source sent
 *                           (origin) or likely relayed (relay) (#5559)
 *
 * Cross-source tags (#5559): a row heard by source B that was sent by, or
 * likely relayed by, another source A gets `originSourceId` /
 * `likelyRelaySourceId` (+ names), `likelyRelayCandidateCount`, and
 * `crossSourceTransport` (rf | mqtt | udp | mqtt_gateway). Read-side only, no
 * new storage. A tag only ever names a source the caller can read under
 * packetmonitor:read (the index is built from `readableSources`), so a user
 * who can read one source never learns another exists.
 *
 * Response: { packets, hasMore, nextCursor, sources: [{ id, name }] }
 *   `sources` always lists every readable source (for the filter dropdown),
 *   regardless of an active `sourceId` filter.
 */
router.get('/packets', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;
    const limit = Math.min(Math.max(parseInt((req.query.limit as string) || '100', 10) || 100, 1), 200);

    // Parse the composite "ts_id" cursor.
    let untilTs: number | undefined;
    let untilId: number | undefined;
    if (typeof req.query.cursor === 'string' && req.query.cursor.includes('_')) {
      const [tsStr, idStr] = req.query.cursor.split('_');
      const ts = Number(tsStr);
      const id = Number(idStr);
      if (Number.isFinite(ts) && Number.isFinite(id)) {
        untilTs = ts;
        untilId = id;
      }
    }

    const portnum = req.query.portnum ? parseInt(req.query.portnum as string, 10) : undefined;
    const transport_mechanism =
      req.query.transport_mechanism !== undefined && req.query.transport_mechanism !== ''
        ? parseInt(req.query.transport_mechanism as string, 10)
        : undefined;
    const from_node = req.query.from_node ? parseInt(req.query.from_node as string, 10) : undefined;
    const encrypted =
      req.query.encrypted === 'true' ? true : req.query.encrypted === 'false' ? false : undefined;
    // MeshCore-namespace filters (#6262): payload_type / route_type.
    const payload_type = parseOptionalInt(req.query.payload_type);
    const route_type = parseOptionalInt(req.query.route_type);
    const sourceFilter = typeof req.query.sourceId === 'string' ? req.query.sourceId : undefined;
    const crossSourceRaw = typeof req.query.crossSource === 'string' ? req.query.crossSource : '';
    if (crossSourceRaw !== '' && !isCrossSourceFilter(crossSourceRaw)) {
      return res.status(400).json({ error: "crossSource must be 'any', 'origin' or 'relay'", code: 'INVALID_CROSS_SOURCE' });
    }
    const crossSourceFilter: CrossSourceFilter | undefined = crossSourceRaw === '' ? undefined : crossSourceRaw as CrossSourceFilter;

    const allSources = await getViewableSources();

    // Determine every readable source up front (drives the filter dropdown).
    const access = await Promise.all(
      allSources.map(async (source) => ({
        source,
        canRead:
          isAdmin ||
          (user
            ? await databaseService.checkPermissionAsync(user.id, 'packetmonitor', 'read', source.id)
            : false),
      }))
    );
    const readableSources = access.filter((a) => a.canRead).map((a) => a.source);
    const fetchSources = sourceFilter
      ? readableSources.filter((s) => s.id === sourceFilter)
      : readableSources;

    // Over-fetch per source so per-source permission filtering can't starve the page.
    const fetchLimit = limit * 2;

    // Identity index over every readable source — the #5559 permission rule
    // (both ends readable) holds by construction.
    const crossIndex = await resolveCrossSourceIndex(readableSources.map((s) => s.id));
    const sourceNameById = new Map(readableSources.map((s) => [s.id, s.name]));

    type TaggedPacket = DbPacketLog & { sourceId: string; sourceName: string } & CrossSourceRowFields;
    interface SourceResult { rows: TaggedPacket[]; saturated: boolean; oldest: { ts: number; id: number } | null }
    const oldestOf = (raw: Array<{ timestamp: number; id?: number | null }>) => {
      const last = raw[raw.length - 1];
      return last ? { ts: Number(last.timestamp), id: Number(last.id) } : null;
    };

    // MeshCore OTA rows carry no node/channel/transport/decoded-message info, so
    // they can't satisfy these Meshtastic-namespace filters. When one is active,
    // exclude MeshCore sources entirely rather than returning rows that wrongly
    // match (e.g. a MeshCore payloadType colliding with a Meshtastic PortNum).
    const meshcoreEligible =
      portnum === undefined &&
      from_node === undefined &&
      transport_mechanism === undefined &&
      encrypted !== true;
    // Mirror rule: MeshCore payload/route filters cannot match a Meshtastic
    // row, so when one is active Meshtastic sources are excluded.
    const meshtasticEligible = payload_type === undefined && route_type === undefined;

    const perSource = await Promise.allSettled(
      fetchSources.map(async (source): Promise<SourceResult> => {
        if (isAnyMeshCoreSourceType(source.type)) {
          if (!meshcoreEligible) return { rows: [], saturated: false, oldest: null };
          const raw = await meshcorePacketLogService.getPackets({
            sourceId: source.id,
            limit: fetchLimit,
            untilTs,
            untilId,
            payloadType: payload_type,
            routeType: route_type,
          });
          // No channel/message content to redact — viewing is already authorized
          // by the source-level packetmonitor:read check above.
          const tagged = await Promise.all(raw.map(async (p) => {
            const row = mapMeshCorePacketToTagged(p, source.id, source.name);
            const input = await prepareMeshCoreReception(crossIndex, {
              sourceId: source.id, rawHex: p.rawHex, observerId: p.observerId,
            });
            return withCrossSourceFields(row, classifyMeshCoreReception(crossIndex, input), sourceNameById);
          }));
          return { rows: tagged, saturated: raw.length >= fetchLimit, oldest: oldestOf(raw) };
        }

        if (!meshtasticEligible) return { rows: [], saturated: false, oldest: null };
        const raw = await packetLogService.getPacketsAsync({
          sourceId: source.id,
          limit: fetchLimit,
          untilTs,
          untilId,
          portnum,
          transport_mechanism,
          from_node,
          encrypted,
        });
        const { allowedChannels, canReadMessages } = await packetVisibilityForSource(
          user,
          isAdmin,
          source.id
        );
        // #5156: an anonymous caller loses packets from/to consent-hidden nodes.
        const visible = dropPacketsNamingHiddenNodes(
          filterPacketsByPermissions(raw, allowedChannels, isAdmin, canReadMessages),
          await loadMqttConsentHiddenSet(user, [source.id]),
          source.id,
        );
        const tagged = visible.map((r) => withCrossSourceFields(
          { ...r, sourceId: source.id, sourceName: source.name },
          classifyMeshtasticReception(crossIndex, {
            sourceId: source.id,
            fromNode: r.from_node,
            relayNode: r.relay_node,
            hopStart: r.hop_start,
            hopLimit: r.hop_limit,
            transportMechanism: r.transport_mechanism,
          }),
          sourceNameById,
        )) as TaggedPacket[];
        return { rows: tagged, saturated: raw.length >= fetchLimit, oldest: oldestOf(raw) };
      })
    );

    const mergedAll: TaggedPacket[] = [];
    let anySaturated = false;
    // Newest "oldest fetched row" among saturated sources: rows older than
    // this may be missing from a saturated source, so a filtered walk must
    // stop there and hand back a cursor instead of claiming the page is done.
    let boundary: { ts: number; id: number } | null = null;
    for (const result of perSource) {
      if (result.status === 'fulfilled') {
        mergedAll.push(...result.value.rows);
        if (result.value.saturated) {
          anySaturated = true;
          const o = result.value.oldest;
          if (o && (!boundary || o.ts > boundary.ts || (o.ts === boundary.ts && o.id > boundary.id))) boundary = o;
        }
      } else {
        logger.warn('Failed to load unified packets for a source:', result.reason);
      }
    }

    // Sort by the same total order as the per-source query: timestamp desc, id
    // desc, then sourceId to keep cross-source ties deterministic across polls.
    mergedAll.sort((a, b) => {
      if (b.timestamp !== a.timestamp) return Number(b.timestamp) - Number(a.timestamp);
      if (Number(b.id) !== Number(a.id)) return Number(b.id) - Number(a.id);
      return a.sourceId < b.sourceId ? 1 : a.sourceId > b.sourceId ? -1 : 0;
    });

    let sliced: TaggedPacket[];
    let hasMore: boolean;
    let nextCursor: string | null;
    if (!crossSourceFilter) {
      sliced = mergedAll.slice(0, limit);
      hasMore = mergedAll.length > limit || anySaturated;
      const last = sliced[sliced.length - 1];
      nextCursor = hasMore && last ? `${Number(last.timestamp)}_${Number(last.id)}` : null;
    } else {
      // Post-filter (no new storage, #5559): walk the complete prefix of the
      // merged stream, keep matches, and page on with a cursor at the last
      // row examined — a sparse filter yields short pages, never skipped rows.
      sliced = [];
      let lastExamined: TaggedPacket | null = null;
      let filledPage = false;
      for (const row of mergedAll) {
        const ts = Number(row.timestamp);
        const id = Number(row.id);
        if (boundary && (ts < boundary.ts || (ts === boundary.ts && id < boundary.id))) break;
        lastExamined = row;
        if (matchesCrossSourceFilter(row, crossSourceFilter)) {
          sliced.push(row);
          // Stop right at the match that fills the page: `lastExamined` is
          // then that row, so the next page resumes just after it (no gap).
          if (sliced.length >= limit) { filledPage = true; break; }
        }
      }
      const examinedAll = !filledPage && (mergedAll.length === 0 || lastExamined === mergedAll[mergedAll.length - 1]);
      hasMore = filledPage || anySaturated || !examinedAll;
      nextCursor = hasMore && lastExamined ? `${Number(lastExamined.timestamp)}_${Number(lastExamined.id)}` : null;
      if (hasMore && !lastExamined && boundary) nextCursor = `${boundary.ts}_${boundary.id}`;
    }

    res.json({
      packets: sliced,
      hasMore,
      nextCursor,
      sources: readableSources.map((s) => ({ id: s.id, name: s.name, type: s.type })),
    });
  } catch (error) {
    logger.error('Error fetching unified packets:', error);
    res.status(500).json({ error: 'Failed to fetch unified packets' });
  }
});

/**
 * GET /api/unified/packets/distribution?since=<ms>
 *
 * Packet distribution aggregated across every readable source: by device
 * (top 10 senders), by type (PortNum), and by source. Powers the charts on the
 * Unified Packet Monitor.
 *
 * Note: like the single-source `/api/packets/stats/distribution`, counts are
 * gated only by `packetmonitor:read` per source (not channel-level reads) — an
 * acceptable v1 parity item.
 */
router.get('/packets/distribution', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;
    const since = req.query.since ? normalizeSinceToMs(req.query.since as string) : undefined;

    const allSources = await getViewableSources();
    const access = await Promise.all(
      allSources.map(async (source) => ({
        source,
        canRead:
          isAdmin ||
          (user
            ? await databaseService.checkPermissionAsync(user.id, 'packetmonitor', 'read', source.id)
            : false),
      }))
    );
    const readableSources = access.filter((a) => a.canRead).map((a) => a.source);

    const perSource = await Promise.all(
      readableSources.map(async (source) => {
        if (isAnyMeshCoreSourceType(source.type)) {
          const dist = await meshcorePacketLogService.getDistribution({ sourceId: source.id, since });
          return { source, protocol: 'meshcore' as const, mc: dist, byDevice: [] as any[], byType: [] as any[] };
        }
        // #5156: an anonymous caller's top senders leave out consent-hidden
        // nodes. Read enough extra rows that the top 10 are the top 10 visible.
        const hidden = await loadMqttConsentHiddenSet(user, [source.id]);
        const [byDeviceRaw, byType] = await Promise.all([
          hidden.blocksAll(source.id)
            ? Promise.resolve([])
            : packetLogService.getPacketCountsByNodeAsync({ since, limit: 10 + hidden.nodeNumsFor(source.id).length, sourceId: source.id }),
          packetLogService.getPacketCountsByPortnumAsync({ since, sourceId: source.id }),
        ]);
        const byDevice = dropRowsNamingHiddenNodes(byDeviceRaw, hidden, () => source.id, (row) => [row.from_node]).slice(0, 10);
        return { source, protocol: 'meshtastic' as const, mc: null, byDevice: byDevice as any[], byType: byType as any[] };
      })
    );

    // Merge byDevice and byType across protocols. Keys are protocol-tagged
    // (`mt:<n>` / `mc:<n>`) so a MeshCore payload type never collides with a
    // Meshtastic PortNum.
    type DeviceEntry = {
      from_node: number; from_node_id: string | null; from_node_longName: string | null;
      count: number; protocol: 'meshtastic' | 'meshcore'; publicKey?: string;
    };
    type TypeEntry = { portnum: number; portnum_name: string; count: number; protocol: 'meshtastic' | 'meshcore' };
    const deviceMap = new Map<string, DeviceEntry>();
    const typeMap = new Map<string, TypeEntry>();
    const bySource: Array<{ sourceId: string; sourceName: string; count: number }> = [];

    for (const { source, mc, byDevice, byType } of perSource) {
      let sourceTotal = 0;
      if (mc) {
        for (const t of mc.byPayloadType) {
          const key = `mc:${t.payloadType}`;
          const existing = typeMap.get(key);
          if (existing) existing.count += t.count;
          else typeMap.set(key, {
            portnum: t.payloadType,
            portnum_name: `MeshCore ${t.payloadTypeName ?? `Type ${t.payloadType}`}`,
            count: t.count,
            protocol: 'meshcore',
          });
          sourceTotal += t.count;
        }
        for (const d of mc.topSenders) {
          const key = `mc:${d.senderPubKey}`;
          const existing = deviceMap.get(key);
          if (existing) {
            existing.count += d.count;
            if (!existing.from_node_longName && d.advertName) existing.from_node_longName = d.advertName;
          } else {
            deviceMap.set(key, {
              from_node: 0,
              from_node_id: null,
              from_node_longName: d.advertName ?? null,
              publicKey: d.senderPubKey,
              count: d.count,
              protocol: 'meshcore',
            });
          }
        }
      }
      for (const d of byDevice) {
        const num = Number(d.from_node);
        const key = `mt:${num}`;
        const existing = deviceMap.get(key);
        if (existing) {
          existing.count += d.count;
          if (!existing.from_node_longName && d.from_node_longName) existing.from_node_longName = d.from_node_longName;
          if (!existing.from_node_id && d.from_node_id) existing.from_node_id = d.from_node_id;
        } else {
          deviceMap.set(key, {
            from_node: num,
            from_node_id: d.from_node_id ?? null,
            from_node_longName: d.from_node_longName ?? null,
            count: d.count,
            protocol: 'meshtastic',
          });
        }
      }
      for (const t of byType) {
        const num = Number(t.portnum);
        const key = `mt:${num}`;
        const existing = typeMap.get(key);
        if (existing) existing.count += t.count;
        else typeMap.set(key, { portnum: num, portnum_name: t.portnum_name, count: t.count, protocol: 'meshtastic' });
        sourceTotal += t.count;
      }
      bySource.push({ sourceId: source.id, sourceName: source.name, count: sourceTotal });
    }

    const byDevice = Array.from(deviceMap.values()).sort((a, b) => b.count - a.count).slice(0, 10);
    const byType = Array.from(typeMap.values()).sort((a, b) => b.count - a.count);
    bySource.sort((a, b) => b.count - a.count);
    const total = bySource.reduce((sum, s) => sum + s.count, 0);

    const [meshtasticEnabled, meshcoreEnabled] = await Promise.all([
      packetLogService.isEnabled(),
      meshcorePacketLogService.isEnabled(),
    ]);
    res.json({ byDevice, byType, bySource, total, enabled: meshtasticEnabled || meshcoreEnabled });
  } catch (error) {
    logger.error('Error fetching unified packet distribution:', error);
    res.status(500).json({ error: 'Failed to fetch unified packet distribution' });
  }
});

/**
 * GET /api/unified/status
 *
 * Returns the deduped node count and aggregate connection state across every
 * source the authenticated user can read. The dashboard sidebar polls this so
 * the Unified card displays a stable count regardless of which individual
 * source is currently selected (issue #2805). Previously the sidebar fell
 * back to a raw sum of per-source counts when Unified wasn't selected, which
 * over-counted nodes shared between sources and made the value drift as the
 * user switched between sources.
 */
router.get('/status', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;
    const sources = await getViewableSources();

    // `connected` reflects whether *any* source is currently up. It is not
    // permission-scoped — same approach as /api/unified/sources-status, since
    // connection state is operational signal, not user-scoped data. This also
    // ensures the Unified card shows the correct connection dot for
    // unauthenticated viewers.
    const { sourceManagerRegistry } = await import('../sourceManagerRegistry.js');
    const anyConnected = sources.some((source) => {
      const manager = sourceManagerRegistry.getManager(source.id);
      return manager?.getStatus().connected === true;
    });

    // nodeCount stays permission-scoped so an unauthenticated viewer can't
    // infer the size of sources they aren't allowed to read.
    const allowedIds: string[] = [];
    for (const source of sources) {
      const canRead = isAdmin || (user
        ? await databaseService.checkPermissionAsync(user.id, 'nodes', 'read', source.id)
        : false);
      if (canRead) allowedIds.push(source.id);
    }

    // MeshCore nodes live in per-source in-memory managers (looked up via
    // sourceManagerRegistry), not the shared `nodes` table — count them separately
    // using the same 2h active window as the per-source /status endpoint (issue #3321).
    // Both halves use the same predicate so an ingest source lands in exactly
    // one of them. Flipping only the first would have counted it twice (#5094).
    const meshcoreAllowedIds = allowedIds.filter(
      (id) => isAnyMeshCoreSourceType(sources.find((s) => s.id === id)?.type),
    );
    const meshtasticAllowedIds = allowedIds.filter(
      (id) => !isAnyMeshCoreSourceType(sources.find((s) => s.id === id)?.type),
    );

    const activeCutoffMs = Date.now() - 7_200_000;
    let mcNodeCount = 0;
    let mcActiveNodeCount = 0;
    for (const id of meshcoreAllowedIds) {
      const _rawUni = sourceManagerRegistry.getManager(id);
      // isAnyMeshCoreManager (#5040 Phase 5.5): an ingest source's nodes are
      // real nodes and must count toward the unified totals.
      const mcManager = _rawUni && isAnyMeshCoreManager(_rawUni) ? _rawUni : null;
      if (mcManager) {
        const all = await mcManager.getAllNodes();
        mcNodeCount += all.length;
        const localHasLastHeard = mcManager.getLocalNode()?.lastHeard != null;
        // The i===0 branch below only ever fires for a device-backed source:
        // `getLocalNode()` is hardcoded null on an MQTT ingest manager (it is
        // not a node on the mesh), so those sources fall through to the
        // lastHeard check for every node, which is the correct reading.
        mcActiveNodeCount += all.filter((n: any, i: number) => {
          if (i === 0 && mcManager.getLocalNode() && !localHasLastHeard) return true;
          return typeof n.lastHeard === 'number' && n.lastHeard >= activeCutoffMs;
        }).length;
      }
    }

    // Distinct counts across permitted non-MeshCore sources. `activeNodeCount` mirrors
    // the per-source endpoint (issue #2883) using the same 2h window so the
    // Unified card and individual source cards line up.
    const [meshtasticNodeCount, meshtasticActiveNodeCount] = await Promise.all([
      databaseService.nodes.getDistinctNodeCount(meshtasticAllowedIds),
      databaseService.nodes.getDistinctActiveNodeCount(meshtasticAllowedIds),
    ]);

    const nodeCount = meshtasticNodeCount + mcNodeCount;
    const activeNodeCount = meshtasticActiveNodeCount + mcActiveNodeCount;

    res.json({ nodeCount, activeNodeCount, connected: anyConnected });
  } catch (error) {
    logger.error('Error fetching unified status:', error);
    res.status(500).json({ error: 'Failed to fetch unified status' });
  }
});

/**
 * GET /api/unified/dashboard?sources=id1,id2
 *
 * Bundled cross-source dashboard read: returns one
 * `{ sourceId, nodes, traceroutes, neighborInfo, channels }` entry per source.
 *
 * Replaces the Unified dashboard's old fan-out of FOUR GETs per source on every
 * 15s poll (4×N requests), which exhausted the API rate limiter and hammered
 * low-powered / busy servers (#3735). Now the whole view is a single request.
 * Each dataset is permission-gated inside `buildSourceDashboard` exactly as the
 * per-source endpoints are (unreadable datasets come back as []). An optional
 * `sources` filter scopes the response to the caller's known source list;
 * absent, every source is returned. `ageWindow=settings` leaves out nodes the
 * Dashboard map would hide by age (see applyDashboardAgeWindow).
 */
router.get('/dashboard', async (req: Request, res: Response) => {
  try {
    // Anonymous access is deliberate and matches the per-source endpoints: with
    // user=null, buildSourceDashboard's permission gates return [] for every
    // dataset, so an unauthenticated caller gets empty bundles, not data.
    const user = (req as any).user ?? null;
    const allSources = await getViewableSources();
    // Bound the filter input — values are only used as set-membership keys
    // against DB ids (no injection surface), but cap the string so a caller
    // can't force a huge split/allocation.
    const sourcesParam = typeof req.query.sources === 'string' ? req.query.sources.slice(0, 4096) : '';
    const requested = sourcesParam.length > 0
      ? new Set(sourcesParam.split(',').map((s) => s.trim()).filter(Boolean))
      : null;
    const selected = requested ? allSources.filter((s) => requested.has(s.id)) : allSources;
    // maxNodeAgeHours is per-source (#4412 Phase 2). ONE batched `key IN (...)`
    // read for the whole selection, not one query per source and NOT
    // getSourceSettings() (full-table scan per source, #4419).
    const ageBySource = await getMaxNodeAgeHoursForSources(
      databaseService.settings,
      selected.map((s) => s.id),
    );
    // `ageWindow=settings`: drop nodes the Dashboard map hides by age. Opt-in,
    // because Map Analysis reads the same route and draws nodes of any age.
    // The node read already skips most of them (nodePrefilter); the in-memory
    // pass after it decides exactly.
    const ageCut = req.query.ageWindow === 'settings'
      ? { window: await resolveDashboardAgeWindow(), keep: localNodeNums() }
      : null;
    const nodePrefilter = ageCut
      ? await dashboardNodePrefilter(selected.map((s) => s.id), ageCut.window, ageCut.keep)
      : undefined;
    const bundles = await Promise.all(
      selected.map((s) => buildSourceDashboard(s, user, { maxNodeAgeHours: ageBySource.get(s.id), nodePrefilter })),
    );
    if (ageCut) {
      applyDashboardAgeWindow(bundles, ageCut.window, ageCut.keep);
    }
    res.json(bundles);
  } catch (error) {
    logger.error('Error fetching unified dashboard data:', error);
    res.status(500).json({ error: 'Failed to fetch unified dashboard data' });
  }
});

/**
 * GET /api/unified/sources-status
 *
 * Returns connection status for all sources the user can access.
 * Used by the source list page to show live status without polling each source.
 */
router.get('/sources-status', async (_req: Request, res: Response) => {
  try {
    const { sourceManagerRegistry } = await import('../sourceManagerRegistry.js');
    const sources = await getViewableSources();

    const statuses = await Promise.allSettled(
      sources.map(async (source) => {
        const manager = sourceManagerRegistry.getManager(source.id);
        if (!manager) {
          return { sourceId: source.id, connected: false };
        }
        const status = manager.getStatus();
        return { sourceId: source.id, connected: status.connected };
      })
    );

    const result: Record<string, unknown> = {};
    statuses.forEach((s, i) => {
      if (s.status === 'fulfilled') {
        result[sources[i].id] = s.value;
      }
    });

    res.json(result);
  } catch (error) {
    logger.error('Error fetching unified sources status:', error);
    res.status(500).json({ error: 'Failed to fetch sources status' });
  }
});

export default router;
