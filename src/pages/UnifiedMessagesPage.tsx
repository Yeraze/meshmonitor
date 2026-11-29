/**
 * Unified Messages Page
 *
 * Cross-source message feed. Features:
 *  - Channel selector driven by /api/unified/channels (name-based so the same
 *    "Primary" channel collapses across sources even if they use different
 *    slot numbers for it).
 *  - Infinite scroll via TanStack `useInfiniteQuery` with a `before` timestamp
 *    cursor — correct under streaming inserts (offset pagination would skew).
 *  - Server-side dedup: the same mesh packet received by multiple sources
 *    returns as ONE entry with a `receptions[]` array. Clicking a message
 *    opens a modal that pivots that array into a per-source reception table
 *    (hops / SNR / RSSI / rxTime), which is the whole point of the unified
 *    view — you can see where the signal actually landed.
 *  - Reactions (emoji tapbacks) are hidden from the main feed and rendered as
 *    small bubbles on their parent message, matching MessagesTab behavior.
 *  - MeshCore reactions become read-only chips on their target message. Row
 *    refs from the server resolve across every loaded page; a reaction whose
 *    target is not loaded is hidden, and one with no target shows as a dim
 *    line (#5763).
 *  - Reply threading shows a quoted preview of the parent when `replyId` is
 *    set, resolved from the already-loaded page cache.
 *  - Source filter: optional dropdown that narrows to messages heard by a
 *    specific source (client-side — the server-side dedup already bundled all
 *    receptions, so this is a pure view filter).
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { previewMessageText } from '../utils/imageMessage';
import { useAuth } from '../contexts/AuthContext';
import apiService from '../services/api';
import { renderMessageWithLinks } from '../utils/linkRenderer';
import { senderLabel, shortSenderLabel } from './unifiedSenderLabels';
import { formatTime, formatTimeWithSeconds } from './unifiedTimeFormat';
import { foldUnifiedMessagePages } from '../utils/unifiedMessageAccumulator';
import LinkPreview from '../components/LinkPreview';
import '../styles/unified.css';
import { UiIcon } from '../components/icons';
import { resolveReplyPreview, type ReplyPreviewState } from '../utils/replyPreview';
import { getSourceColor } from '../utils/sourceColors';
import { MESH_PROTOCOL_LABEL, sourceTypeMeshProtocol } from '../utils/meshProtocol';
import protocolStripe from '../components/messages/ProtocolStripe.module.css';
import { ALL_CHANNELS_PARAM } from '../utils/unifiedChannelFilter';
import { hopDisplay } from './unifiedHops';
import { groupUnifiedMeshCoreReactions } from './unifiedMeshCoreReactions';
import {
  readStoredUnifiedChannel,
  resolveInitialUnifiedChannel,
  writeStoredUnifiedChannel,
} from './unifiedChannelPreference';
import {
  MeshCoreReactionChips,
  MeshCoreUnmatchedReaction,
} from '../components/MeshCore/MeshCoreReactionChips';
import HopBadge from '../components/unified/HopBadge';
import UnifiedSendComposer, { type UnifiedSendTarget } from '../components/unified/UnifiedSendComposer';
import { MessageStatusIndicator } from '../components/MessageStatusIndicator';
import { useUnifiedSenders, sendersForChannel } from '../hooks/useUnifiedSenders';
import { rowActionAvailability } from './unifiedRowActions';
import rowStyles from './UnifiedMessageRow.module.css';
import { createComposeDraftStore, type ComposeDraftStore } from '../contexts/composeDraftStore';
import { MeshCoreClockOffset } from '../components/MeshCore/MeshCoreClockOffset';
import { meshcoreClockOffsetMs } from '../utils/meshcoreMessageTime';
import { messageRowPropsEqual } from '../components/messages/messageRowSupport';
import type { ReactionChip } from '../components/MeshCore/meshcoreReactionGroups';
import MessageExportDialog from '../components/MessageExportDialog/MessageExportDialog';
import type { TranslateFn } from '../types/translate';
import { usePublicInstanceView } from '../hooks/usePublicInstanceView';
import type { UnifiedMessage } from './unifiedMessageTypes';

type TFn = TranslateFn;

// ── Types ────────────────────────────────────────────────────────────────

interface UnifiedChannel {
  name: string;
  sources: Array<{ sourceId: string; sourceName: string; channelNumber: number }>;
}

/** A device channel sharing its key with a differently-named Channel Database
 *  (server-decryption) entry (#3644). */
interface ChannelCollisionRow {
  channelId: number;
  channelName: string;
  dbId: number;
  dbName: string;
}

// ── Constants ────────────────────────────────────────────────────────────

/**
 * Channel shown on a row of the "All Channels" view (#5361). The server names
 * every row; the fallback covers a slot with no name on any source.
 */
function channelTag(msg: { channel: number; channelName?: string }): string {
  return msg.channelName || `Channel ${msg.channel}`;
}

const NO_UNIFIED_MESSAGES: UnifiedMessage[] = [];
const NO_CHIPS: ReactionChip[] = [];

interface UnifiedMessageRowProps {
  msg: UnifiedMessage;
  /** Day divider above the row, or null for none. */
  dateLabel: string | null;
  showChannelTag: boolean;
  /** Source ids in view, in order: decides each source tag's colour. */
  sourceOrder: string[];
  reactions: UnifiedMessage[];
  replyPreview: ReplyPreviewState<UnifiedMessage>;
  chips: ReactionChip[];
  onOpen: (msg: UnifiedMessage) => void;
  /** Reply / tapback offered on this row (#3045 P3). Booleans keep the memo cheap. */
  canReply: boolean;
  canReact: boolean;
  onReply: (msg: UnifiedMessage) => void;
  onReact: (msg: UnifiedMessage) => void;
}

/** Delivery icon for our own sent rows. Own component so its hooks sit before no early return. */
function UnifiedDeliveryStatus({ msg }: { msg: UnifiedMessage }) {
  const { deliveryState, ackFailed, routingErrorReceived, createdAt } = msg;
  const message = useMemo(
    () => ({ deliveryState, ackFailed, routingErrorReceived, timestamp: new Date(createdAt) }),
    [deliveryState, ackFailed, routingErrorReceived, createdAt],
  );
  return (
    <span className={rowStyles.status}>
      <MessageStatusIndicator message={message} />
    </span>
  );
}

/**
 * One feed row, memoized: a poll that adds one message renders one row.
 * Props compare by value (`messageRowPropsEqual`), since each poll rebuilds
 * the per-row lookups.
 */
const UnifiedMessageRow = memo(function UnifiedMessageRow({
  msg,
  dateLabel,
  showChannelTag,
  sourceOrder,
  reactions,
  replyPreview,
  chips,
  onOpen,
  canReply,
  canReact,
  onReply,
  onReact,
}: UnifiedMessageRowProps) {
  const { t } = useTranslation();
  // Left border = mesh protocol (#5744). Every reception of one packet
  // is on the same protocol, so the first one decides. Source identity
  // stays on the per-source tags below.
  const protocol = sourceTypeMeshProtocol(msg.receptions[0]?.sourceType);
  const receptionCount = msg.receptions.length;
  const divider = dateLabel !== null && (
    <div className="unified-date-divider">
      <span>{dateLabel}</span>
    </div>
  );

  if (msg.reactionEmoji) {
    return (
      <div>
        {divider}
        <MeshCoreUnmatchedReaction name={senderLabel(msg)} emoji={msg.reactionEmoji} />
      </div>
    );
  }

  return (
    <div className={rowStyles.row}>
      {divider}
      <div
        className={`unified-msg-card unified-msg-card--clickable ${protocolStripe.stripe}`}
        data-protocol={protocol}
        title={t('unified.messages.protocol_title', {
          defaultValue: '{{protocol}} message',
          protocol: MESH_PROTOCOL_LABEL[protocol],
        })}
        onClick={() => onOpen(msg)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(msg);
          }
        }}
      >
        <div className="unified-msg-card__meta">
          {showChannelTag && (
            <span
              className="unified-msg-card__channel-tag"
              title={t('unified.messages.channel_label', { channel: channelTag(msg) })}
            >
              #{channelTag(msg)}
            </span>
          )}
          {msg.receptions.map((r) => (
            <span
              key={r.sourceId}
              className="unified-msg-card__source-tag"
              style={{
                background: `color-mix(in srgb, ${getSourceColor(r.sourceId, sourceOrder)} 15%, transparent)`,
                color: getSourceColor(r.sourceId, sourceOrder),
                border: `1px solid color-mix(in srgb, ${getSourceColor(r.sourceId, sourceOrder)} 35%, transparent)`,
              }}
              title={t('unified.messages.heard_by_source', { name: r.sourceName })}
            >
              {r.sourceName}
              <HopBadge reception={r} sourceName={r.sourceName} />
            </span>
          ))}
          {receptionCount > 1 && (
            <span className="unified-msg-card__reception-count">
              {t('unified.messages.heard_by_count', { count: receptionCount })}
            </span>
          )}
          <span className="unified-msg-card__sender">{senderLabel(msg)}</span>
          {msg.isAutomation && (
            <span
              className="unified-msg-card__automation"
              title={t('messages.sent_by_automation', 'Sent by an automation')}
              aria-label={t('messages.sent_by_automation', 'Sent by an automation')}
              role="img"
            >
              <UiIcon name="bot" size={14} />
            </span>
          )}
          <span className="unified-msg-card__time">
            {formatTime(msg.timestamp)}
            {msg.senderTimestamp !== undefined && (
              <MeshCoreClockOffset offsetMs={meshcoreClockOffsetMs(msg.createdAt, msg.senderTimestamp)} />
            )}
          </span>
          {(msg.deliveryState != null || msg.ackFailed || msg.routingErrorReceived) && (
            <UnifiedDeliveryStatus msg={msg} />
          )}
        </div>

        {replyPreview.kind !== 'none' && (
          <div className="unified-reply-preview">
            <span className="unified-reply-preview__arrow">↳</span>
            {replyPreview.kind === 'resolved' ? (
              <>
                <span className="unified-reply-preview__from">
                  {shortSenderLabel(replyPreview.parent)}
                </span>
                <span className="unified-reply-preview__text">
                  {previewMessageText(replyPreview.parent.text, t('messages.image_message', 'Image')) || t('unified.no_text')}
                </span>
              </>
            ) : (
              // #4245: the parent packet was never received or has since
              // been purged. Still show the reply box so the message is
              // recognizable as a reply, rather than silently dropping
              // replyId and rendering it as an ordinary message.
              <span className="unified-reply-preview__text unified-reply-preview__text--unknown">
                {t('unified.messages.unknown_parent', 'Unknown message')}
              </span>
            )}
          </div>
        )}

        <div className="unified-msg-card__text">
          {msg.text ? renderMessageWithLinks(msg.text) : <em style={{ opacity: 0.4 }}>{t('unified.no_text')}</em>}
        </div>
        {msg.text && <LinkPreview text={msg.text} />}

        {reactions.length > 0 && (
          <div className="unified-reactions">
            {reactions.map((r) => (
              <span key={r.dedupKey} className="unified-reaction" title={senderLabel(r)}>
                {r.text}
                <span className="unified-reaction__from">{shortSenderLabel(r)}</span>
              </span>
            ))}
          </div>
        )}
        <MeshCoreReactionChips chips={chips} />
      </div>
      {(canReply || canReact) && (
        <div className={rowStyles.actions}>
          {canReply && (
            <button
              type="button"
              className={rowStyles.action}
              title={t('unified.reply.button_title', 'Reply')}
              aria-label={t('unified.reply.button_title', 'Reply')}
              onClick={() => onReply(msg)}
            >
              <UiIcon name="reply" size={14} />
            </button>
          )}
          {canReact && (
            <button
              type="button"
              className={rowStyles.action}
              title={t('unified.react.button_title', 'React')}
              aria-label={t('unified.react.button_title', 'React')}
              onClick={() => onReact(msg)}
            >
              <UiIcon name="reaction" size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}, messageRowPropsEqual);

const PAGE_SIZE = 100;
const POLL_INTERVAL_MS = 10_000;


// ── Helpers ──────────────────────────────────────────────────────────────

/**
 * A message is a "reaction" (tapback) if the firmware marked it (emoji=1) OR
 * it replies to something with a body that's just a single emoji char. This
 * matches the detection used in MessagesTab so unified and per-source feeds
 * agree.
 */
const EMOJI_RE = /\p{Extended_Pictographic}/u;

function isReactionMessage(msg: UnifiedMessage): boolean {
  if (msg.emoji === 1) return true;
  if (msg.replyId != null && msg.text) {
    const t = msg.text.trim();
    // Short bodies that look emoji-ish count as reactions.
    if (t.length > 0 && t.length <= 8 && EMOJI_RE.test(t)) return true;
  }
  return false;
}

function formatDateDivider(timestampMs: number, t: TFn): string {
  const d = new Date(timestampMs);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return t('unified.messages.date_today');
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return t('unified.messages.date_yesterday');
  return d.toLocaleDateString();
}

// ── Component ────────────────────────────────────────────────────────────

export default function UnifiedMessagesPage() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { authStatus, hasPermission } = useAuth();
  const publicView = usePublicInstanceView();
  const isAuthenticated = authStatus?.authenticated ?? false;
  // Unified Messages is cross-source: allow whenever the user (including
  // anonymous) has read on messages or any channel on ANY source.
  const canReadAnyMessages =
    isAuthenticated && authStatus?.user?.isAdmin
      ? true
      : hasPermission('messages', 'read', { anySource: true }) ||
        [0, 1, 2, 3, 4, 5, 6, 7].some((n) =>
          hasPermission(`channel_${n}` as keyof import('../types/permission').PermissionSet, 'read', { anySource: true })
        );

  const [selectedChannel, setSelectedChannel] = useState<string>('');
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [statsFor, setStatsFor] = useState<UnifiedMessage | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [target, setTarget] = useState<UnifiedSendTarget | null>(null);

  // ── Channels query ────────────────────────────────────────────────────
  const {
    data: channels = [],
    isLoading: loadingChannels,
    isError: channelsError,
  } = useQuery<UnifiedChannel[]>({
    queryKey: ['unified', 'channels'],
    queryFn: async () => {
      return apiService.get<UnifiedChannel[]>('/api/unified/channels');
    },
    staleTime: 60_000,
  });

  // Pick a channel when the list loads if nothing is picked yet: the one the
  // user last chose in this browser (#5792), else Primary / LongFast, else the
  // first channel. Only a manual pick is remembered, not this automatic one.
  useEffect(() => {
    if (!selectedChannel && channels.length > 0) {
      setSelectedChannel(
        resolveInitialUnifiedChannel(
          channels.map((c) => c.name),
          readStoredUnifiedChannel(),
        ),
      );
    }
  }, [channels, selectedChannel]);

  // ── Channel collisions (#3644) ────────────────────────────────────────
  // A device channel can share its key with a differently-named server-side
  // decryption (Channel Database) entry; matching messages then appear under
  // that entry's tab rather than the device channel. Detect it per source
  // (channel_database is global) so we can warn when the viewed channel may be
  // overshadowed.
  const collisionSourceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of channels) for (const src of c.sources) ids.add(src.sourceId);
    return Array.from(ids).sort();
  }, [channels]);

  const { data: channelCollisions = [] } = useQuery<ChannelCollisionRow[]>({
    queryKey: ['unified', 'channel-collisions', collisionSourceIds],
    enabled: canReadAnyMessages && collisionSourceIds.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const perSource = await Promise.all(
        collisionSourceIds.map(async (sid) => {
          try {
            const json = await apiService.get<{ collisions?: ChannelCollisionRow[] }>(
              `/api/channels/collisions?sourceId=${encodeURIComponent(sid)}`,
            );
            return (json.collisions ?? []) as ChannelCollisionRow[];
          } catch {
            return [] as ChannelCollisionRow[];
          }
        }),
      );
      return perSource.flat();
    },
  });

  // Names of channels colliding with the viewed channel — the "other side" of
  // each collision (the entry messages may be landing under, or vice versa).
  const overshadowNames = useMemo(() => {
    if (!selectedChannel || selectedChannel === ALL_CHANNELS_PARAM) return [] as string[];
    const sel = selectedChannel.trim().toLowerCase();
    const names = new Set<string>();
    for (const c of channelCollisions) {
      const ch = c.channelName.trim().toLowerCase();
      const db = c.dbName.trim().toLowerCase();
      if (ch === sel && c.dbName.trim()) names.add(c.dbName);
      else if (db === sel && c.channelName.trim()) names.add(c.channelName);
    }
    return Array.from(names);
  }, [channelCollisions, selectedChannel]);

  // ── Messages infinite query ───────────────────────────────────────────
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: loadingMessages,
    isError: messagesError,
    refetch,
  } = useInfiniteQuery<UnifiedMessage[], Error>({
    queryKey: ['unified', 'messages', selectedChannel],
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams();
      // "All Channels" sends its own value: with no `channel` the server
      // takes the legacy path, which includes DMs and does not page.
      if (selectedChannel) params.set('channel', selectedChannel);
      params.set('limit', String(PAGE_SIZE));
      if (pageParam !== undefined && pageParam !== null) {
        params.set('before', String(pageParam));
      }
      return apiService.get<UnifiedMessage[]>(`/api/unified/messages?${params.toString()}`);
    },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => {
      if (!lastPage || lastPage.length < PAGE_SIZE) return undefined;
      // Cursor uses createdAt (server DB arrival time) so pagination matches
      // the server's createdAt ordering and stays stable under device-clock
      // skew (#3122).
      return lastPage[lastPage.length - 1].createdAt;
    },
    enabled: !!selectedChannel && canReadAnyMessages,
    refetchInterval: POLL_INTERVAL_MS,
    refetchOnWindowFocus: false,
    // Only poll the first page (newest messages). Don't re-fetch old pages
    // when polling; they're immutable once loaded.
    refetchOnMount: true,
  });

  // ── Accumulate pages into an append-only feed ─────────────────────────
  // The server feed is a capped newest-N window; rendering straight off the
  // latest poll evicts a message once newer traffic pushes it past the window
  // (#3719/#3720). Fold every poll's pages into a persistent map keyed by
  // dedupKey so a message that has been shown stays shown regardless of how the
  // window shifts. Upserts prefer the newest (most-complete) copy; sort is by
  // createdAt (server DB arrival) so device-clock skew can't reorder (#3122).
  const accumulatorRef = useRef<Map<string, UnifiedMessage>>(new Map());
  const accChannelRef = useRef<string>(selectedChannel);
  const allMessages = useMemo<UnifiedMessage[]>(() => {
    // Reset synchronously when the channel changes so feeds never blend.
    if (accChannelRef.current !== selectedChannel) {
      accChannelRef.current = selectedChannel;
      accumulatorRef.current = new Map();
    }
    return foldUnifiedMessagePages(accumulatorRef.current, data?.pages);
  }, [data?.pages, selectedChannel]);

  // MeshCore reactions fold into chips on their target (#5763).
  const mcReactions = useMemo(() => groupUnifiedMeshCoreReactions(allMessages), [allMessages]);

  // ── All distinct sources heard across the loaded set ──────────────────
  const sourcesInView = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of allMessages) {
      for (const r of m.receptions) {
        if (!map.has(r.sourceId)) map.set(r.sourceId, r.sourceName);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [allMessages]);

  // Uses the shared lookup rather than re-deriving the index here, so the
  // "one SOURCE_COLORS" invariant holds at the implementation level and not
  // just the definition level — a private copy of the modulo/fallback logic is
  // how the three palettes drifted apart in the first place.
  const sourceColor = useCallback(
    (sourceId: string) => getSourceColor(sourceId, sourcesInView.map((s) => s.id)),
    [sourcesInView]
  );

  // ── Apply source filter ───────────────────────────────────────────────
  const filteredMessages = useMemo(() => {
    const rows = mcReactions.rows;
    if (!sourceFilter) return rows;
    return rows.filter((m) => m.receptions.some((r) => r.sourceId === sourceFilter));
  }, [mcReactions, sourceFilter]);

  // Build a quick index by packet id for reply preview + reaction grouping.
  // Meshtastic firmware sets `reply_id` to the parent's meshpacket id, not its
  // requestId — so reactions (tapbacks) and reply previews must look up parents
  // by packet id to match.
  const byPacketId = useMemo(() => {
    const map = new Map<number, UnifiedMessage>();
    for (const m of allMessages) {
      if (m.packetId != null) map.set(m.packetId, m);
    }
    return map;
  }, [allMessages]);

  // Group reactions onto their parent: parent packetId → reactions[]
  const reactionsByParent = useMemo(() => {
    const map = new Map<number, UnifiedMessage[]>();
    for (const m of allMessages) {
      if (!isReactionMessage(m) || m.replyId == null) continue;
      const list = map.get(m.replyId) ?? [];
      list.push(m);
      map.set(m.replyId, list);
    }
    return map;
  }, [allMessages]);

  // Non-reactions only — these drive the main feed.
  const feedMessages = useMemo(
    () => filteredMessages.filter((m) => !isReactionMessage(m)),
    [filteredMessages]
  );

  // ── Scroll container management (chat-style: newest at bottom) ────────
  // The scroll wrapper is the only scroll surface on this page. We manage
  // scrollTop imperatively so that:
  //   • on first load for a channel the user lands at the bottom,
  //   • polling that appends a new tail keeps the user pinned at the bottom
  //     IFF they were already there (otherwise we don't yank them away from
  //     whatever they were reading),
  //   • fetching an older page (prepend) preserves the user's visible spot
  //     by shifting scrollTop by the exact growth in content height.
  const scrollRef = useRef<HTMLDivElement>(null);
  const wasAtBottomRef = useRef<boolean>(true);
  // One draft per channel, so text never crosses channels (#3045 P2).
  const draftStoresRef = useRef(new Map<string, ComposeDraftStore>());
  const draftStoreFor = (name: string): ComposeDraftStore => {
    let store = draftStoresRef.current.get(name);
    if (!store) {
      store = createComposeDraftStore();
      draftStoresRef.current.set(name, store);
    }
    return store;
  };
  const handleSent = useCallback(() => {
    wasAtBottomRef.current = true;
  }, []);
  const showComposer =
    isAuthenticated &&
    !publicView.active &&
    canReadAnyMessages &&
    !!selectedChannel &&
    selectedChannel !== ALL_CHANNELS_PARAM;
  // Reply / tapback availability per row, from the same senders query the composer reads.
  const { data: senderChannels } = useUnifiedSenders(showComposer);
  const channelSenders = useMemo(
    () => (showComposer ? sendersForChannel(senderChannels, selectedChannel) : []),
    [showComposer, senderChannels, selectedChannel],
  );
  const handleReply = useCallback((msg: UnifiedMessage) => setTarget({ mode: 'reply', msg }), []);
  const handleReact = useCallback((msg: UnifiedMessage) => setTarget({ mode: 'react', msg }), []);
  const handleClearTarget = useCallback(() => setTarget(null), []);
  const prevStateRef = useRef<{ len: number; firstKey: string; scrollHeight: number }>({
    len: 0,
    firstKey: '',
    scrollHeight: 0,
  });

  // Reset bookkeeping when the channel changes so the next render pins
  // to bottom.
  useEffect(() => {
    prevStateRef.current = { len: 0, firstKey: '', scrollHeight: 0 };
    wasAtBottomRef.current = true;
  }, [selectedChannel]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    wasAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prev = prevStateRef.current;
    const curLen = feedMessages.length;
    const curFirstKey = feedMessages[0]?.dedupKey ?? '';

    if (curLen === 0) {
      prevStateRef.current = { len: 0, firstKey: '', scrollHeight: 0 };
      return;
    }

    if (prev.len === 0) {
      // Initial load for this channel: pin to the bottom.
      el.scrollTop = el.scrollHeight;
    } else if (curFirstKey !== prev.firstKey) {
      // Prepended older messages from fetchNextPage. Keep the user's current
      // viewpoint stable by shifting scrollTop by the delta in content height.
      el.scrollTop = el.scrollTop + (el.scrollHeight - prev.scrollHeight);
    } else if (wasAtBottomRef.current) {
      // Appended new tail messages from polling. Stick to bottom iff the user
      // was already pinned there.
      el.scrollTop = el.scrollHeight;
    }

    prevStateRef.current = {
      len: curLen,
      firstKey: curFirstKey,
      scrollHeight: el.scrollHeight,
    };
  }, [feedMessages]);

  // ── Infinite scroll sentinel (at the TOP — scrolls up loads older) ────
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) {
          void fetchNextPage();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // ── Render ────────────────────────────────────────────────────────────

  const openStats = useCallback((msg: UnifiedMessage) => setStatsFor(msg), []);
  const closeStats = useCallback(() => setStatsFor(null), []);

  // Date-divider bookkeeping — walk the feed top-down chronologically
  // (oldest first) so each divider appears on the first message of its day.
  let lastDateLabel = '';

  return (
    <div className="unified-page unified-page--chat">
      <div className="unified-header">
        <button className="unified-header__back" onClick={() => navigate('/', { state: { showList: true } })}>
          {t('unified.back_to_sources')}
        </button>
        <div className="unified-header__title">
          <h1>{t('unified.messages.title')}</h1>
          <p>
            {selectedChannel === ALL_CHANNELS_PARAM
              ? t('unified.messages.subtitle_all_channels')
              : selectedChannel
                ? t('unified.messages.subtitle_channel', { channel: selectedChannel })
                : t('unified.messages.subtitle_none')}
          </p>
        </div>

        <div className="unified-controls">
          <select
            className="unified-select"
            value={selectedChannel}
            onChange={(e) => {
              setSelectedChannel(e.target.value);
              writeStoredUnifiedChannel(e.target.value);
              setTarget(null);
            }}
            disabled={loadingChannels || channels.length === 0}
            aria-label={t('unified.messages.channel_aria')}
          >
            {channels.length === 0 && <option value="">{t('unified.messages.no_channels')}</option>}
            {channels.length > 0 && (
              <option value={ALL_CHANNELS_PARAM}>
                {t('unified.messages.all_channels')}
              </option>
            )}
            {channels.map((c) => (
              <option key={c.name} value={c.name}>
                {t('unified.messages.channel_option', { name: c.name, count: c.sources.length })}
              </option>
            ))}
          </select>

          <select
            className="unified-select"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            aria-label={t('unified.messages.source_filter_aria')}
          >
            <option value="">{t('unified.messages.all_sources')}</option>
            {sourcesInView.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          {canReadAnyMessages && !publicView.active && (
            <button
              type="button"
              className="unified-header__back"
              onClick={() => setExportOpen(true)}
              disabled={channels.length === 0}
              title={t('unified.messages.export.button_title')}
            >
              <UiIcon name="download" size={16} /> {t('unified.messages.export.button')}
            </button>
          )}

          <button
            className="unified-header__back"
            onClick={() => refetch()}
            disabled={loadingMessages}
            title={t('unified.messages.refresh')}
          >
            ↻
          </button>
        </div>
      </div>

      <div className="unified-scroll" ref={scrollRef} onScroll={handleScroll}>
      <div className="unified-body">
        {!canReadAnyMessages && <div className="unified-empty">{t('unified.messages.sign_in_required')}</div>}
        {canReadAnyMessages && overshadowNames.length > 0 && (
          <div className="unified-warning" role="status">
            <UiIcon name="alert" size={16} /> {t('unified.messages.channel_collision_warning', {
              defaultValue: 'This channel shares its key with "{{names}}" (a Channel Database / device channel under a different name). Messages may be split between those tabs — reconcile the names on the Channels page.',
              names: overshadowNames.join('", "'),
            })}
          </div>
        )}
        {canReadAnyMessages && channelsError && <div className="unified-error">{t('unified.messages.failed_channels')}</div>}
        {canReadAnyMessages && messagesError && <div className="unified-error">{t('unified.messages.failed_messages')}</div>}
        {canReadAnyMessages && loadingMessages && feedMessages.length === 0 && (
          <div className="unified-empty">{t('unified.messages.loading')}</div>
        )}
        {canReadAnyMessages && !loadingMessages && feedMessages.length === 0 && !messagesError && (
          <div className="unified-empty">
            {selectedChannel === ALL_CHANNELS_PARAM
              ? t('unified.messages.empty_all_channels')
              : selectedChannel
                ? t('unified.messages.empty_channel')
                : t('unified.messages.choose_channel')}
          </div>
        )}

        {/* Infinite scroll sentinel — at the TOP of the feed. Scroll up to
            here and the intersection observer fires fetchNextPage, which
            prepends older messages while the scroll-position preserving
            useLayoutEffect keeps the user's viewpoint stable. */}
        {feedMessages.length > 0 && (
          <div ref={sentinelRef} className="unified-scroll-sentinel">
            {isFetchingNextPage
              ? t('unified.messages.loading_older')
              : hasNextPage
                ? ''
                : t('unified.messages.history_start')}
          </div>
        )}

        {(() => {
          const sourceOrder = sourcesInView.map((s) => s.id);
          return feedMessages.map((msg) => {
            const dateLabel = formatDateDivider(msg.timestamp, t);
            const showDivider = dateLabel !== lastDateLabel;
            if (showDivider) lastDateLabel = dateLabel;
            const actions = rowActionAvailability(msg, channelSenders);
            return (
              <UnifiedMessageRow
                key={msg.dedupKey}
                msg={msg}
                dateLabel={showDivider ? dateLabel : null}
                showChannelTag={selectedChannel === ALL_CHANNELS_PARAM}
                sourceOrder={sourceOrder}
                reactions={msg.packetId != null ? reactionsByParent.get(msg.packetId) ?? NO_UNIFIED_MESSAGES : NO_UNIFIED_MESSAGES}
                // Reply preview: look up parent by packet id (firmware's reply_id
                // points at the parent's meshpacket id, not its requestId).
                replyPreview={resolveReplyPreview(msg.replyId, byPacketId)}
                chips={mcReactions.chipsByTarget.get(msg.dedupKey) ?? NO_CHIPS}
                onOpen={openStats}
                canReply={actions.canReply}
                canReact={actions.canReact}
                onReply={handleReply}
                onReact={handleReact}
              />
            );
          });
        })()}
      </div>
      </div>

      {showComposer && (
        <UnifiedSendComposer
          key={selectedChannel}
          channelName={selectedChannel}
          draftStore={draftStoreFor(selectedChannel)}
          onSent={handleSent}
          target={target}
          onClearTarget={handleClearTarget}
        />
      )}

      {/* ── Reception stats modal ───────────────────────────────────────── */}
      {statsFor && (
        <div className="unified-modal-overlay" onClick={closeStats}>
          <div className="unified-modal" onClick={(e) => e.stopPropagation()}>
            <div className="unified-modal__header">
              <h3>{t('unified.messages.modal.title')}</h3>
              <button className="unified-modal__close" onClick={closeStats} aria-label={t('unified.close')}>
                ×
              </button>
            </div>
            <div className="unified-modal__body">
              <div className="unified-modal__summary">
                <div className="unified-modal__sender">{senderLabel(statsFor)}</div>
                <div className="unified-modal__text">{statsFor.text || t('unified.no_text')}</div>
                <div className="unified-modal__meta">
                  {t('unified.messages.modal.request_id')}: <code>{statsFor.requestId ?? '—'}</code> · {t('unified.messages.modal.channel')}:{' '}
                  <code>#{statsFor.channelName || statsFor.channel}</code>
                </div>
              </div>

              <table className="unified-modal__table">
                <thead>
                  <tr>
                    <th>{t('unified.messages.modal.col_source')}</th>
                    <th>{t('unified.messages.modal.col_hops')}</th>
                    <th>{t('unified.messages.modal.col_snr')}</th>
                    <th>{t('unified.messages.modal.col_rssi')}</th>
                    <th>{t('unified.messages.modal.col_heard')}</th>
                  </tr>
                </thead>
                <tbody>
                  {statsFor.receptions.map((r) => (
                    <tr key={r.sourceId}>
                      <td>
                        <span
                          className="unified-modal__source-dot"
                          style={{ background: sourceColor(r.sourceId) }}
                        />
                        {r.sourceName}
                        {r.xeddsaSigned ? (
                          <span
                            style={{ marginLeft: '4px', color: 'var(--success-color, #16a34a)' }}
                            title={t('messages.xeddsa_signed', 'Cryptographically signed (XEdDSA)')}
                            aria-label={t('messages.xeddsa_signed', 'Cryptographically signed (XEdDSA)')}
                            role="img"
                          >
                            <UiIcon name="securityCheck" size={14} />
                          </span>
                        ) : null}
                      </td>
                      <td>{hopDisplay(r, t)}</td>
                      <td>{r.rxSnr != null ? `${r.rxSnr.toFixed(1)} dB` : '—'}</td>
                      <td>{r.rxRssi != null ? `${r.rxRssi} dBm` : '—'}</td>
                      <td>{formatTimeWithSeconds(r.timestamp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <MessageExportDialog
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        channels={channels}
        initialChannel={selectedChannel === ALL_CHANNELS_PARAM ? undefined : (selectedChannel || undefined)}
      />
    </div>
  );
}
