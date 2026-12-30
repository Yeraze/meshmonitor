/**
 * MeshCoreChannelsView — per-channel message stream for a MeshCore source.
 *
 * Reads the channel list from `/api/channels?sourceId=<sourceId>` (mirrored
 * by `MeshCoreManager.syncChannelsFromDevice` on connect — phase 1 of the
 * MeshCore channels feature). Falls back to a synthetic "Channel 0" entry
 * when no rows are available so the panel doesn't look broken before the
 * first sync completes.
 *
 * Channel messaging on the wire is index-keyed (no per-sender pubkey for
 * channel traffic — the firmware embeds the sender's name in the text body).
 * MeshMonitor synthesises `fromPublicKey = 'channel-${idx}'` on receive
 * (meshcoreManager.ts:561) and `toPublicKey = 'channel-${idx}'` on local
 * send (meshcoreManager.ts:sendMessage, phase 2 addition). The per-channel
 * filter therefore matches either direction.
 */
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { parseJsonResponse } from '../../utils/parseJsonResponse';
import { readRequiredRepeaters, type RequiredRepeaterMode } from '../../utils/meshcoreHeardBy';
import { MeshCoreMessage, MeshCoreActions, ConnectionStatus } from './hooks/useMeshCore';
import { MeshCoreContact, formatMeshCoreChannelName } from '../../utils/meshcoreHelpers';
import { MeshCoreChannelMarker } from './MeshCoreChannelMarker';
import { MeshCoreMessageStream } from './MeshCoreMessageStream';
import { useAuth } from '../../contexts/AuthContext';
import { useContactTokenImport } from './hooks/useContactTokenImport';
import { useOptionalChannelMuteSettings, useSettingsOptional } from '../../contexts/SettingsContext';
import { loadChannelLastRead, markChannelRead as persistChannelRead, markManyRead } from './meshcoreUnreadStore';
import { slotMoveMap, subscribeChannelsReordered } from './meshcoreChannelReorderEvents';
import { subscribeFiltersChanged } from './meshcoreFilterEvents';
import { compareMeshCoreMessages } from './messageOrder';
import { mergeMeshCoreHeardBy } from '../../utils/meshcoreHeardBy';
import { UiIcon } from '../icons';
import { MuteMenu, MutedIndicator, MutedName } from '../notifications/MuteMenu';
import { MarkAllReadButton } from '../messages/MarkAllReadButton';
import { MeshCoreChannelReorderList } from './MeshCoreChannelReorderList';
import {
  type ChannelSortMode,
  loadChannelSortMode,
  saveChannelSortMode,
  loadChannelCustomOrder,
  saveChannelCustomOrder,
  sortChannels,
} from './meshcoreChannelOrder';
import { formatRelativeTime } from '../../utils/datetime';
import styles from './MeshCoreChannelsView.module.css';
import { meshcoreChannelMaxBytes, meshcoreChannelTextCap } from '../../utils/meshcoreMessageLimits';
import { meshcoreChannelDataAvailable } from '../../utils/mcoImage/imageBudget';
import { SenderNamePicker } from './SenderNamePicker';
import { useUsableSenderNames } from './hooks/useUsableSenderNames';
import { meshcoreReceiptTimeMs } from '../../utils/meshcoreMessageTime';
import { isMobileLayoutViewport } from '../../utils/sidebarWidth';

interface MeshCoreChannelsViewProps {
  messages: MeshCoreMessage[];
  /** Reaction id → target id for late-resolved reactions (#5759). */
  reactionResolutions?: Record<string, string>;
  contacts: MeshCoreContact[];
  status: ConnectionStatus | null;
  actions: MeshCoreActions;
  baseUrl: string;
  sourceId: string;
  onNodeNameClick?: (publicKey: string) => void;
  /** True when this MeshCore source is in strict receive-only mode (#4547
   *  Phase 2). Plumbed here in WP1; WP3 wires the actual gating (send box
   *  disabled + tooltip, and the region-discovery mount effect's silent
   *  skip). */
  receiveOnly?: boolean;
  /** Open on this channel (notification click-through, #6253). */
  initialChannelIdx?: number | null;
}

interface ChannelRow {
  id: number;
  name: string;
  /** Persisted per-channel region/scope (#3667). null/'' = no channel scope. */
  scope: string | null;
  /** Channel secret (base64) when the list carries it; feeds the public /
   *  private marker (#4173 review L18). */
  psk?: string | null;
  /** A keyed channel (#5551): decrypted with another source's key, so this
   *  source has no slot to send on. View only. */
  readOnly?: boolean;
  /** A MeshCore virtual channel (#5552/#6159): decrypted with a key held only
   *  in the Channel Database, not on the radio. Shown with a `(Virtual)` marker
   *  and no send bar — the key is not on the device, so it is receive-only. */
  virtual?: boolean;
  /** #7004: no longer in a slot on this radio; listed until its messages are cleared. */
  removed?: boolean;
}

/** Synthesised pseudo-pubkey used to scope channel messages. Must match the
 *  format that meshcoreManager generates server-side (`channel-${idx}`). */
const channelKey = (idx: number) => `channel-${idx}`;

/**
 * Returns the messages that belong to the given channel index.
 *
 *  - Received: `fromPublicKey === channel-${idx}` (synthesised by the manager).
 *  - Locally-sent: `toPublicKey === channel-${idx}` (phase-2 tagging).
 *  - Legacy fallback for channel 0 only: pre-phase-2 outbound channel-0
 *    messages had `toPublicKey === undefined`; treat any message with no
 *    recipient AND no synthesised `channel-N` sender as channel 0 so old
 *    rows still appear in the right tab.
 */
// eslint-disable-next-line react-refresh/only-export-components -- #6365 shared with the Workspace's MeshCore views
export function buildChannelFilter(channelIdx: number): (m: MeshCoreMessage) => boolean {
  const key = channelKey(channelIdx);
  return (m) => {
    if (m.fromPublicKey === key) return true;
    if (m.toPublicKey === key) return true;
    if (channelIdx === 0 && !m.toPublicKey && !m.fromPublicKey.startsWith('channel-')) {
      return true;
    }
    return false;
  };
}

// ---------------------------------------------------------------------------
// Unread tracking (#3703)
//
// MeshCore messages are NOT covered by the Meshtastic server-side read-tracking
// system (`read_messages` table joins the Meshtastic `messages` table only), so
// we track the operator's per-channel last-read marker client-side in
// localStorage, scoped by sourceId. A channel is "unread" when its latest
// persisted message timestamp is newer than the stored last-read marker. This
// keeps the feature lightweight (no new per-user DB schema) while answering the
// request: surface channels with new messages without opening each one.
// ---------------------------------------------------------------------------

// Per-channel last-read markers live in the shared unread store
// (meshcoreUnreadStore) so the sidebar red-dot (#3891) and this view's list
// badges read/write the same source of truth and stay in sync.
const SORT_UNREAD_FIRST_KEY = 'meshmonitor-meshcore-channel-sort-unread-first';

export const MeshCoreChannelsView: React.FC<MeshCoreChannelsViewProps> = ({
  messages,
  reactionResolutions,
  contacts,
  status,
  actions,
  baseUrl,
  sourceId,
  onNodeNameClick,
  receiveOnly = false,
  initialChannelIdx = null,
}) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { hasPermission, authStatus } = useAuth();
  const canSend = hasPermission('messages', 'write');
  const usableSenderNames = useUsableSenderNames(actions.fetchUsableSenderNames, canSend && !!status?.connected);
  // Contact-share tokens (#6370): import from messages; share in the composer.
  const contactTokenImport = useContactTokenImport(status, actions.importContactToken);
  const contactShare = useMemo(() => ({ selfNode: status?.localNode ?? null }), [status?.localNode]);

  // Channel mute (#5487): a per-user preference on this source's notification
  // row, keyed by MeshCore channel index. For MeshCore it hides the
  // unread dot/badge and also suppresses push for that channel (P11).
  const muteSettings = useOptionalChannelMuteSettings();
  const tapbackEmojis = useSettingsOptional()?.tapbackEmojis;
  const isChannelMutedFn = muteSettings?.isChannelMuted;
  const canMute = !!muteSettings && authStatus?.authenticated === true;
    // #6178 → #6193: per-source Required Repeaters list + ANY/ALL mode. Gates the
  // resend ↻ button so it stays until the gate is satisfied.
  const [requiredRepeaterKeys, setRequiredRepeaterKeys] = useState<string[]>([]);
  const [requiredRepeaterMode, setRequiredRepeaterMode] = useState<RequiredRepeaterMode>('any');

  const [channels, setChannels] = useState<ChannelRow[]>([]);
  // No channel is selected when the view opens (#6049) — the operator must pick
  // one. `null` means "nothing selected"; the main pane shows the landing area.
  const [selectedIdx, setSelectedIdx] = useState<number | null>(initialChannelIdx ?? null);
  useEffect(() => {
    if (typeof initialChannelIdx === 'number') setSelectedIdx(initialChannelIdx);
  }, [initialChannelIdx]);
  const [loadingChannels, setLoadingChannels] = useState(false);
  // Bumped when the device's channel slots are reordered (#5379) so the
  // slot-keyed list and counts reload.
  const [reorderTick, setReorderTick] = useState(0);
  // Bumped when this source's Ignore / Block lists change (#5408): the
  // ignored flag is computed at read time, so the backlog and counts reload.
  const [filtersTick, setFiltersTick] = useState(0);
  const [mobileShowContent, setMobileShowContent] = useState(false);
  // Per-channel backlog for the *active* channel, fetched independently of the
  // shared `messages` pool so each channel shows its own history (not a slice
  // of the global recent-tail). Live updates still arrive via `messages` and
  // are merged in below.
  const [history, setHistory] = useState<MeshCoreMessage[]>([]);
  // Which `${sourceId}:${channelIdx}` the fetched `history` belongs to. The
  // fetch is async, so for a while after a channel switch `history` still holds
  // the PREVIOUS channel's rows. Until this matches the active channel the
  // backlog is treated as loading: its rows are not drawn, the stream's
  // one-shot entry scroll waits, and the channel is not marked read.
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  // Infinite-scroll pagination for the active channel's history (#4460): does
  // an older page exist beyond `history`, and is one currently being fetched.
  // Reset alongside `history` on every channel switch/reconnect.
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlderHistory, setLoadingOlderHistory] = useState(false);
  // Mirrors `history` so `loadOlderHistory` always reads the current backlog
  // length (as the fetch offset) without depending on `history` and thereby
  // getting a fresh callback identity on every page load.
  // "Mark all as read" scrolls the open conversation to its newest message (#6644).
  const [scrollToNewestSignal, bumpScrollToNewest] = useReducer((n: number) => n + 1, 0);
  const historyRef = useRef<MeshCoreMessage[]>([]);
  historyRef.current = history;
  // Guards `loadOlderHistory` against a stale response landing after the
  // operator has already switched channels.
  const activeChannelIdxRef = useRef<number>(0);
  // Accurate persisted message count per channel index (for the list badges),
  // so a quiet channel doesn't read as empty next to a busy one just because
  // the shared pool's recent-tail happened to exclude it.
  const [counts, setCounts] = useState<Record<number, number>>({});
  // Latest persisted message timestamp per channel index (#3703), fetched
  // alongside `counts`. Compared against the per-channel last-read marker to
  // decide which channels show an unread indicator.
  const [latestTimestamps, setLatestTimestamps] = useState<Record<number, number>>({});
  // Per-channel last-read marker (idx → ms), persisted in localStorage scoped by
  // sourceId. Seeded from storage on mount/source change.
  const [lastRead, setLastRead] = useState<Record<number, number>>(() => loadChannelLastRead(sourceId));
  // Live mirror of `lastRead` so the channel-entry snapshot (#3810) can read the
  // pre-read marker without re-subscribing to every marker change.
  const lastReadRef = useRef(lastRead);
  lastReadRef.current = lastRead;
  // Optional "channels with unread first" ordering (#3703), persisted globally.
  const [sortUnreadFirst, setSortUnreadFirst] = useState<boolean>(
    () => localStorage.getItem(SORT_UNREAD_FIRST_KEY) === 'true',
  );
  // Display order for the list (#5385) and the saved drag-and-drop order
  // (#5379). View-only and per-source; see ./meshcoreChannelOrder.ts. No device
  // writes, so the firmware slot indices never move.
  const [sortMode, setSortMode] = useState<ChannelSortMode>(() => loadChannelSortMode(sourceId));
  const [customOrder, setCustomOrder] = useState<number[]>(() => loadChannelCustomOrder(sourceId));
  // The channel-set key (`channelIdsKey`) the reorder panel was opened
  // against, or null when closed. `reordering` is derived from it below.
  const [reorderingFor, setReorderingFor] = useState<string | null>(null);
  // Per-message scope/region override (#3701). `null` means "no override —
  // use the channel's resolved scope". A string is a one-off override applied
  // to the NEXT send only; it is never persisted to the channel row. Reset on
  // channel switch so the override doesn't leak across channels.
  const [overrideScope, setOverrideScope] = useState<string | null>(null);
  const [showScopeOverride, setShowScopeOverride] = useState(false);
  // Sender-name override for channel sends (#6341 P4). '' = the node's own name.
  // Lives in state only; not saved.
  const [senderName, setSenderName] = useState('');
  // Source default scope (#3667) — used as the displayed default when a channel
  // has no scope of its own, so the operator can see what scope a normal send
  // would use before deciding to override it.
  const [defaultScope, setDefaultScope] = useState<string>('');
  // Region names served by nearby repeaters (#3667 phase 3) for the datalist
  // suggestions on the override input.
  const [discoveredRegions, setDiscoveredRegions] = useState<string[]>([]);
  // User-saved regions catalog (#3770) — also offered as scope-override
  // suggestions so the operator can pick a known region without typing it.
  const [savedRegions, setSavedRegions] = useState<string[]>([]);
  // Guard so region discovery — which emits active radio traffic — runs at most
  // once per mount, and only after the operator signals intent by opening the
  // scope-override control. We must NOT re-discover on every reconnect (#3704
  // review): status flapping would flood the mesh with discovery requests.
  const regionsDiscoveredRef = useRef(false);

  useEffect(() => {
    const onResize = () => {
      if (!isMobileLayoutViewport()) setMobileShowContent(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Re-seed the last-read map when the source changes (the map is per-source).
  useEffect(() => {
    setLastRead(loadChannelLastRead(sourceId));
    setSortMode(loadChannelSortMode(sourceId));
    setCustomOrder(loadChannelCustomOrder(sourceId));
    setReorderingFor(null);
  }, [sourceId]);

  // Persist the sort preference whenever it changes.
  useEffect(() => {
    localStorage.setItem(SORT_UNREAD_FIRST_KEY, String(sortUnreadFirst));
  }, [sortUnreadFirst]);

  // #6178 → #6193: read this source's Required Repeaters list + mode. The shared
  // reader prefers the new list keys but falls back to the legacy single key, so
  // existing #6178 setups keep working with no migration. Re-read on source
  // change (per-source); switching to the Settings tab and back remounts this
  // view, so a change made there is picked up on return.
  useEffect(() => {
    if (!sourceId) { setRequiredRepeaterKeys([]); setRequiredRepeaterMode('any'); return; }
    let cancelled = false;
    void (async () => {
      try {
        const res = await csrfFetch(`${baseUrl}/api/settings?sourceId=${encodeURIComponent(sourceId)}`);
        if (!res.ok) return;
        const settings = await parseJsonResponse(res);
        if (cancelled || !settings) return;
        const { keys, mode } = readRequiredRepeaters(settings);
        setRequiredRepeaterKeys(keys);
        setRequiredRepeaterMode(mode);
      } catch {
        // Keep the default (none); the resend button behaves as before.
      }
    })();
    return () => { cancelled = true; };
  }, [baseUrl, sourceId, csrfFetch]);

  // Mark a channel read up to `ts`, persisting to localStorage. Never moves the
  // marker backwards. `ts` defaults to now so opening an empty/quiet channel
  // still clears any stale unread state.
  const markChannelRead = useCallback((idx: number, ts: number = Date.now()) => {
    if (!sourceId) return;
    // Persist through the shared store (writes localStorage + notifies the
    // sidebar dot). Keep the local React state in sync for this view's badges.
    persistChannelRead(sourceId, idx, ts);
    setLastRead(prev => {
      if ((prev[idx] ?? 0) >= ts) return prev;
      return { ...prev, [idx]: ts };
    });
  }, [sourceId]);

  const handleSelectChannel = useCallback((idx: number) => {
    if (isMobileLayoutViewport()) {
      // Mobile: the list IS the landing view and Back leaves `selectedIdx` set,
      // so a tap on the same row must REOPEN the channel, never de-select it.
      setSelectedIdx(idx);
      setMobileShowContent(true);
      return;
    }
    // Desktop (#6049): clicking the already-selected channel de-selects it and
    // returns to the landing pane.
    setSelectedIdx(prev => (prev === idx ? null : idx));
  }, []);

  // Reply to a channel message (#3851): the stream prefills the `@[Sender]:`
  // mention; here we set the send scope to the originating message's scope so
  // the answer floods to the same region. The override widget is revealed so
  // the operator can see/edit the scope before sending.
  const handleReply = useCallback((m: MeshCoreMessage) => {
    if (m.scopeName?.trim()) {
      setOverrideScope(m.scopeName);
      setShowScopeOverride(true);
    } else if (m.scopeCode === 0) {
      setOverrideScope(''); // arrived explicitly unscoped → reply unscoped
      setShowScopeOverride(true);
    }
    // else: scoped-but-unknown (scopeCode > 0, no resolvable name) or no scope
    // info — the region name isn't recoverable from the HMAC transport code, so
    // we can't replicate it; leave the scope as-is (channel / source default).
  }, []);

  // Follow an on-device channel reorder (#5379): keep the open channel open
  // at its new slot, then reload everything keyed by slot.
  useEffect(() => {
    if (!sourceId) return;
    return subscribeChannelsReordered((detail) => {
      if (detail.sourceId !== sourceId) return;
      const map = slotMoveMap(detail.moves);
      // Keep "nothing selected" as nothing selected (#6049); otherwise follow
      // the open channel to its new slot.
      setSelectedIdx(prev => (prev === null ? null : map.get(prev) ?? prev));
      // useMeshCore already rewrote the saved Custom order (#5392); pick it
      // up, and drop any display-order draft built on the old slots.
      setCustomOrder(loadChannelCustomOrder(sourceId));
      setReorderingFor(null);
      setReorderTick(v => v + 1);
    });
  }, [sourceId]);

  useEffect(() => {
    if (!sourceId) return;
    return subscribeFiltersChanged((detail) => {
      if (detail.sourceId === sourceId) setFiltersTick(v => v + 1);
    });
  }, [sourceId]);

  // Fetch the synced channel list for this source. We use /api/channels/all
  // (rather than /api/channels) so MeshCore rows with idx > 7 aren't dropped
  // by the legacy Meshtastic-shaped 0-7 filter on the basic endpoint. The
  // /all endpoint still goes through the per-row permission gate.
  useEffect(() => {
    if (!sourceId) return;
    let cancelled = false;
    setLoadingChannels(true);
    void (async () => {
      try {
        const url = `${baseUrl}/api/channels/all?sourceId=${encodeURIComponent(sourceId)}`;
        const response = await csrfFetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const raw = await response.json();
        const rows: ChannelRow[] = Array.isArray(raw)
          ? raw
              .filter((c: any) => typeof c?.id === 'number')
              .map((c: any) => ({
                id: c.id as number,
                name: String(c.name ?? ''),
                scope: typeof c?.scope === 'string' && c.scope ? c.scope : null,
                psk: typeof c?.psk === 'string' ? c.psk : null,
                readOnly: c?.readOnly === true,
                virtual: c?.virtual === true,
                removed: c?.removed === true,
              }))
              .sort((a, b) => a.id - b.id)
          : [];
        if (!cancelled) setChannels(rows);
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to fetch MeshCore channels:', err);
          setChannels([]);
        }
      } finally {
        if (!cancelled) setLoadingChannels(false);
      }
    })();
    return () => { cancelled = true; };
  // Status connected→disconnected→connected transitions trigger a re-fetch so a
  // freshly-synced channel list shows up without a full page reload.
  }, [baseUrl, sourceId, csrfFetch, status?.connected, reorderTick]);

  // Always include a synthetic "Channel 0" placeholder when the device hasn't
  // reported any channels yet — keeps the view usable on first connect, and
  // gives the user something to chat in if the firmware ships with a default
  // primary channel that hasn't been read yet.
  const displayChannels: ChannelRow[] = useMemo(() => {
    if (channels.length > 0) return channels;
    return [{ id: 0, name: t('meshcore.channels.public_fallback', 'Public'), scope: null }];
  }, [channels, t]);

  // Keep `selectedIdx` valid if channels change underneath us. Never FORCE a
  // selection (#6049): if the selected slot disappears, fall back to `null`
  // (the landing pane), not to the first channel.
  useEffect(() => {
    if (selectedIdx === null) return;
    if (displayChannels.length === 0) return;
    if (!displayChannels.some(c => c.id === selectedIdx)) {
      setSelectedIdx(null);
    }
  }, [displayChannels, selectedIdx]);

  // Fetch accurate per-channel message counts for the list badges whenever the
  // channel set changes or the source (re)connects.
  const channelIdsKey = displayChannels.map(c => c.id).join(',');
  // The reorder panel snapshots the channel list when it opens. If the set of
  // channels changes underneath it (reconnect re-sync adds or drops a slot),
  // close it rather than let a stale draft be saved.
  //
  // This is derived during render, not done in a `useEffect([channelIdsKey])`.
  // An effect runs after commit, so a click on Reorder landing between the
  // commit that first shows the channel list and the effect flush was
  // swallowed: React flushed the pending effect's `setReorderingFor(null)` after
  // the click's toggle, and the panel never opened.
  if (reorderingFor !== null && reorderingFor !== channelIdsKey) {
    setReorderingFor(null);
  }
  const reordering = reorderingFor !== null && reorderingFor === channelIdsKey;
  useEffect(() => {
    if (!sourceId || !channelIdsKey) return;
    let cancelled = false;
    void (async () => {
      try {
        const url = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/meshcore/messages/channel-counts?channels=${encodeURIComponent(channelIdsKey)}`;
        const response = await csrfFetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!cancelled && data?.success) {
          if (data.counts) setCounts(data.counts as Record<number, number>);
          if (data.latestTimestamps) {
            setLatestTimestamps(data.latestTimestamps as Record<number, number>);
          }
        }
      } catch (err) {
        if (!cancelled) console.error('Failed to fetch MeshCore channel counts:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [baseUrl, sourceId, channelIdsKey, csrfFetch, status?.connected, reorderTick, filtersTick]);

  // `null` when nothing is selected (#6049) — the main pane then shows the
  // landing area and the fetch / mark-read / mute / send paths below all guard
  // for it.
  const active: ChannelRow | null =
    selectedIdx === null ? null : displayChannels.find(c => c.id === selectedIdx) ?? null;
  const activeMuteRule = active ? muteSettings?.mutedChannels?.find(r => r.channelId === active.id) : undefined;
  const activeFilter = useMemo(
    () => (active ? buildChannelFilter(active.id) : () => false),
    [active],
  );

  // The scope a *normal* send on the active channel would assert: the channel's
  // own scope, else the source default, else unscoped. Used as the override
  // field's default/placeholder so the operator overrides from a known baseline.
  const resolvedScope = (active?.scope && active.scope.trim()) || defaultScope.trim() || '';

  // Load the source default scope when (re)connected so the override control can
  // show the baseline. This is a cheap local DB read (no radio traffic), so it's
  // safe to re-run on reconnect.
  //
  // Depend on the specific action function, not the whole `actions` object —
  // `useMeshCore` returns a fresh `actions` object literal on every render, so
  // depending on `actions` re-fires this effect (and re-hits the network) on
  // every status/message/node update from the mesh, even with zero user
  // interaction (#3880).
  const { getDefaultScope, fetchSavedRegions, discoverRegions } = actions;

  // Both lookups below exist only to populate the scope-override control, which
  // is a SEND-side affordance. Their routes are `requireAuth()` +
  // `configuration: read`, so firing them for a read-only (or anonymous) viewer
  // is guaranteed to 401 and buys nothing. Gate on `canSend` so the requests are
  // never made rather than made and ignored.
  useEffect(() => {
    if (!canSend || !status?.connected) return;
    let cancelled = false;
    void (async () => {
      try {
        const def = await getDefaultScope();
        if (!cancelled) setDefaultScope(def ?? '');
      } catch {
        /* non-fatal — the override still works without a baseline */
      }
    })();
    return () => { cancelled = true; };
  }, [canSend, status?.connected, getDefaultScope]);

  // Load the global saved-regions catalog (#3770) for the override suggestions.
  // This is a cheap local DB read (no radio traffic), so it's safe to run on
  // mount / source change regardless of connection state.
  useEffect(() => {
    if (!canSend) return;
    let cancelled = false;
    void (async () => {
      try {
        const rows = await fetchSavedRegions();
        if (!cancelled && rows) setSavedRegions(rows.map(r => r.name));
      } catch {
        /* non-fatal — suggestions are optional */
      }
    })();
    return () => { cancelled = true; };
  }, [canSend, fetchSavedRegions, sourceId]);

  // Union of saved + discovered regions, de-duplicated, for the override
  // datalist. Saved regions come first (operator-curated), then any extra
  // freshly-discovered ones.
  const scopeSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of [...savedRegions, ...discoveredRegions]) {
      if (r && !seen.has(r)) { seen.add(r); out.push(r); }
    }
    return out;
  }, [savedRegions, discoveredRegions]);

  // Lazily discover regions for the suggestion datalist ONLY once the operator
  // opens the scope-override control (explicit intent), and at most once per
  // mount. discoverRegions() emits active radio traffic, so we must never tie it
  // to status?.connected — reconnect flapping would flood the mesh (#3704 review).
  useEffect(() => {
    if (!showScopeOverride || !status?.connected) return;
    // Receive-only mode: silently skip — no request, no toast, no error state.
    // Must sit BEFORE the do-not-repeat latch below so that turning
    // receive-only off re-enables discovery the next time the panel is
    // opened (#4547 Phase 2 §3.4a).
    if (receiveOnly) return;
    if (regionsDiscoveredRef.current) return;
    regionsDiscoveredRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const res = await discoverRegions();
        if (!cancelled && res?.regions) setDiscoveredRegions(res.regions);
      } catch {
        regionsDiscoveredRef.current = false; // allow a retry on next open
        /* non-fatal — suggestions are optional */
      }
    })();
    return () => { cancelled = true; };
  }, [showScopeOverride, status?.connected, discoverRegions, receiveOnly]);

  // Reset the one-off override when switching channels so it never leaks across
  // channels, and collapse the control back to its unobtrusive default.
  useEffect(() => {
    setOverrideScope(null);
    setShowScopeOverride(false);
  }, [active?.id]);

  // Fetch the active channel's backlog from the per-channel endpoint. Re-runs on
  // channel switch and on (re)connect. The shared `messages` pool only carries a
  // global recent-tail, so this is what makes each channel's full history show.
  useEffect(() => {
    // Nothing selected (#6049): do NOT fetch a backlog while on the landing pane.
    if (!sourceId || !active) return;
    let cancelled = false;
    const idx = active.id;
    activeChannelIdxRef.current = idx;
    // A fresh channel/reconnect always starts pagination over from the newest
    // page — any in-flight load-older for the previous channel is now stale.
    setHasMoreHistory(false);
    setLoadingOlderHistory(false);
    void (async () => {
      try {
        // The initial page is intentionally larger than a load-older page
        // (200 vs. loadOlderHistory's 100 below) — worth front-loading more
        // on first open since it's the one fetch every channel visit pays
        // for, while later pages are opportunistic and don't need to match.
        const url = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/meshcore/messages/channel/${idx}?limit=200`;
        const response = await csrfFetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!cancelled) {
          setHistory(data?.success && Array.isArray(data.data) ? (data.data as MeshCoreMessage[]) : []);
          setHistoryFor(`${sourceId}:${idx}`);
          setHasMoreHistory(Boolean(data?.hasMore));
        }
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to fetch MeshCore channel messages:', err);
          setHistory([]);
          setHistoryFor(`${sourceId}:${idx}`);
          setHasMoreHistory(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [baseUrl, sourceId, active, csrfFetch, status?.connected, filtersTick]);

  // Load an older page of the active channel's history (#4460 infinite scroll).
  // Offset is the current backlog length (oldest-first fetch order means the
  // next page picks up right where `history`'s oldest entry leaves off).
  // Idempotent against overlapping calls: bails if a load is already in
  // flight or the channel has no older page.
  const loadOlderHistory = useCallback(() => {
    if (!sourceId || !active || loadingOlderHistory || !hasMoreHistory) return;
    const idx = active.id;
    const offset = historyRef.current.length;
    setLoadingOlderHistory(true);
    void (async () => {
      try {
        const url = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/meshcore/messages/channel/${idx}?limit=100&offset=${offset}`;
        const response = await csrfFetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        // The operator may have switched channels while this was in flight —
        // discard a response that no longer matches the active channel.
        if (activeChannelIdxRef.current !== idx) return;
        if (data?.success && Array.isArray(data.data)) {
          const older = data.data as MeshCoreMessage[];
          setHistory(prev => {
            const seen = new Set(prev.map(m => m.id));
            const fresh = older.filter(m => !seen.has(m.id));
            return [...fresh, ...prev];
          });
          setHasMoreHistory(Boolean(data.hasMore));
        } else {
          setHasMoreHistory(false);
        }
      } catch (err) {
        console.error('Failed to load older MeshCore channel messages:', err);
        if (activeChannelIdxRef.current === idx) setHasMoreHistory(false);
      } finally {
        if (activeChannelIdxRef.current === idx) setLoadingOlderHistory(false);
      }
    })();
  }, [sourceId, baseUrl, csrfFetch, active, hasMoreHistory, loadingOlderHistory]);

  // Merge the fetched backlog with any live messages for this channel (socket
  // pushes land in `messages`). Dedupe by id, letting the live copy win so
  // delivery-status updates (sent → delivered/failed) are reflected, then sort
  // oldest-first for the stream.
  //
  // While the active channel's backlog is still loading, `history` is the
  // previous channel's: leave it out, or the stream draws (and entry-scrolls
  // to) another channel's rows and unread divider.
  const historyReady = !sourceId || !active || historyFor === `${sourceId}:${active.id}`;
  const filtered = useMemo(() => {
    const byId = new Map<string, MeshCoreMessage>();
    if (historyReady) {
      for (const m of history) byId.set(m.id, m);
    }
    for (const m of messages) {
      if (activeFilter(m)) {
        const heardBy = mergeMeshCoreHeardBy(byId.get(m.id)?.heardBy, m.heardBy);
        byId.set(m.id, heardBy?.length ? { ...m, heardBy } : m);
      }
    }
    // NOT a raw `timestamp` sort: received messages carry the remote's
    // whole-second `sender_timestamp` while our own sends are ms-precision
    // Date.now(), so a same-second auto-reply sorted BEFORE its own trigger.
    // See ./messageOrder.ts.
    return Array.from(byId.values()).sort(compareMeshCoreMessages);
  }, [history, historyReady, messages, activeFilter]);

  // Unread-divider anchor (#4607): the last-read marker frozen at the moment
  // this channel was opened. The effect below marks the channel read within a
  // tick of entry, so reading `lastRead[active.id]` live would always say
  // "nothing unread" by the time the stream rendered. Pinned per channel, and
  // re-pinned when the channel or source changes.
  //
  // `undefined` means "not pinned yet"; the stream treats null/undefined as
  // "no divider", which is also the correct answer for a channel opened before
  // its backlog arrives.
  const [entryLastRead, setEntryLastRead] = useState<number | null>(null);
  useEffect(() => {
    // Nothing selected (#6049): no divider to pin.
    if (!active) {
      setEntryLastRead(null);
      return;
    }
    // Read through the ref, not `lastRead`: depending on the state value would
    // re-pin on every mark-read and erase the line while you are reading it.
    setEntryLastRead(lastReadRef.current[active.id] ?? 0);
  }, [active, sourceId]);

  // Mark the active channel read up to its newest visible message. Runs whenever
  // the active channel's content changes (channel switch, backlog load, or a
  // live message arriving while it's open), so an open channel never shows as
  // unread. Falls back to "now" for an empty channel so opening it still clears
  // any stale marker. On mobile the channel isn't actually being viewed until
  // the operator drills in, so defer marking until the content pane is shown.
  const newestVisibleTs = filtered.length > 0 ? meshcoreReceiptTimeMs(filtered[filtered.length - 1]) : 0;
  useEffect(() => {
    // Nothing selected (#6049): never mark a channel read from the landing pane.
    if (!active) return;
    if (isMobileLayoutViewport() && !mobileShowContent) return;
    // Wait for this channel's backlog: until then `filtered` holds only the
    // live tail, so "newest visible" would be a guess.
    if (!historyReady) return;
    markChannelRead(active.id, newestVisibleTs || Date.now());
  }, [active, newestVisibleTs, mobileShowContent, markChannelRead, historyReady]);

  // Effective latest timestamp per channel: the persisted max from the
  // counts/latest endpoint, bumped by any newer live message in the shared pool
  // so a just-arrived message flags the channel unread before the next refetch.
  const effectiveLatest = useMemo(() => {
    const map: Record<number, number> = { ...latestTimestamps };
    for (const c of displayChannels) {
      const liveMatch = messages.filter(buildChannelFilter(c.id));
      for (const m of liveMatch) {
        // Ignored messages never count as unread (#5408), nor do reactions (#5759).
        if (m.filtered || m.reactionEmoji) continue;
        const ts = meshcoreReceiptTimeMs(m);
        if (ts > (map[c.id] ?? 0)) map[c.id] = ts;
      }
    }
    return map;
  }, [latestTimestamps, messages, displayChannels]);

  const isChannelMuted = useCallback(
    (idx: number): boolean => isChannelMutedFn?.(idx) ?? false,
    [isChannelMutedFn],
  );

  /** A channel is unread when its latest message is newer than its last-read
   *  marker. The currently-active (and viewed) channel is never unread, and a
   *  muted channel never is either (#5487) — that one rule covers the row dot,
   *  the header total and the "unread first" sort. */
  const isChannelUnread = useCallback((idx: number): boolean => {
    if (isChannelMuted(idx)) return false;
    // No selection (#6049) = no active channel, so every channel can be unread.
    if (active && idx === active.id && (!isMobileLayoutViewport() || mobileShowContent)) return false;
    const latest = effectiveLatest[idx];
    if (!latest) return false;
    return latest > (lastRead[idx] ?? 0);
  }, [isChannelMuted, active, mobileShowContent, effectiveLatest, lastRead]);

  // Mark-all-read (#6261): every channel whose newest message is past its
  // marker, muted ones included (muting hides the dot, not the backlog).
  const unreadChannelEntries = useMemo(() => {
    const out: Array<{ kind: 'meshcore_channel'; key: string; ts: number }> = [];
    for (const [idxStr, latest] of Object.entries(effectiveLatest)) {
      const idx = Number(idxStr);
      if (latest && latest > (lastRead[idx] ?? 0)) out.push({ kind: 'meshcore_channel', key: String(idx), ts: latest });
    }
    return out;
  }, [effectiveLatest, lastRead]);

  const handleMarkAllChannelsRead = useCallback(() => {
    if (!sourceId) return;
    markManyRead(sourceId, unreadChannelEntries);
    setLastRead(loadChannelLastRead(sourceId));
  }, [sourceId, unreadChannelEntries]);

  const channelLabel = useCallback(
    (c: { id: number; name: string }) => formatMeshCoreChannelName(
      c.name,
      t('meshcore.channels.unnamed', 'Channel {{idx}}', { idx: c.id }),
    ),
    [t],
  );

  // Message count per channel, as shown in each row's badge: the persisted
  // count from the counts endpoint, and for the active channel the merged
  // stream length when larger, so a just-arrived live message counts before
  // the next refetch. The Message count sort (#5503) uses the same numbers.
  const filteredMessageCount = useMemo(() => filtered.filter(m => !m.reactionEmoji).length, [filtered]);
  const channelCounts = useMemo(() => {
    const map: Record<number, number> = {};
    for (const c of displayChannels) {
      // Reactions are not messages (#5759); the server count skips them too.
      const persisted = counts[c.id]
        ?? messages.filter(buildChannelFilter(c.id)).filter(m => !m.reactionEmoji).length;
      map[c.id] = active && c.id === active.id ? Math.max(persisted, filteredMessageCount) : persisted;
    }
    return map;
  }, [displayChannels, counts, messages, active, filteredMessageCount]);

  // Base order from the sort dropdown (#5385): device slot order, name, last
  // message, message count (#5503), or the saved custom order (#5379).
  const baseOrderedChannels = useMemo(
    () => sortChannels(displayChannels, sortMode, {
      customOrder,
      latest: effectiveLatest,
      counts: channelCounts,
      label: channelLabel,
      isMuted: isChannelMuted,
    }),
    [displayChannels, sortMode, customOrder, effectiveLatest, channelCounts, channelLabel, isChannelMuted],
  );

  // "Unread first" (#3703) layers on top: unread channels (most recent activity
  // first), then the rest in the base order.
  const orderedChannels = useMemo(() => {
    if (!sortUnreadFirst) return baseOrderedChannels;
    const unread = baseOrderedChannels
      .filter(c => isChannelUnread(c.id))
      .sort((a, b) => (effectiveLatest[b.id] ?? 0) - (effectiveLatest[a.id] ?? 0));
    const rest = baseOrderedChannels.filter(c => !isChannelUnread(c.id));
    return [...unread, ...rest];
  }, [baseOrderedChannels, sortUnreadFirst, isChannelUnread, effectiveLatest]);

  const handleSortModeChange = useCallback((mode: ChannelSortMode) => {
    setSortMode(mode);
    saveChannelSortMode(sourceId, mode);
  }, [sourceId]);

  const handleSaveCustomOrder = useCallback((order: number[]) => {
    setCustomOrder(order);
    saveChannelCustomOrder(sourceId, order);
    setSortMode('custom');
    saveChannelSortMode(sourceId, 'custom');
    setReorderingFor(null);
  }, [sourceId]);

  const unreadChannelCount = useMemo(
    () => displayChannels.filter(c => isChannelUnread(c.id)).length,
    [displayChannels, isChannelUnread],
  );

  const selfKey = status?.localNode?.publicKey;
  // The name sent as an override. A stale pick, or the node's own name, is no override.
  const pickedSenderName =
    senderName && usableSenderNames.includes(senderName) && senderName !== status?.localNode?.name
      ? senderName
      : '';
  const connected = status?.connected ?? false;
  // Outbound reactions (#5762): needs the per-source switch, a live non-receive-only link, and a sendable channel.
  const canReact = canSend && connected && !receiveOnly && status?.reactionsOutboundEnabled === true && active?.readOnly !== true;

  // Per-message delete + whole-channel clear (#3981). Both confirm first.
  //
  // Both MUST also prune `history`, not just await the action. The stream renders
  // `filtered` = merge(history, messages), and the hook's delete/clear only prune
  // the shared `messages` pool — so anything served from the per-channel backlog
  // (#4460), which is nearly everything on this view, was deleted server-side and
  // then immediately re-rendered from `history`. That read as "the delete button
  // does nothing"; verified against the API, the row was already gone from the
  // database while still on screen.
  const handleDeleteMessage = useCallback(async (m: MeshCoreMessage) => {
    if (!window.confirm(t('meshcore.confirm_delete_message', 'Delete this message?'))) return;
    const ok = await actions.deleteMessage(m.id);
    if (ok) {
      setHistory(prev => prev.filter(x => x.id !== m.id));
      setCounts(prev => {
        const current = prev[activeChannelIdxRef.current];
        if (typeof current !== 'number') return prev;
        return { ...prev, [activeChannelIdxRef.current]: Math.max(0, current - 1) };
      });
    }
  }, [actions, t]);
  // Resend (#5512): the stream confirms first. Patch `history` too — most of
  // this view renders from the per-channel backlog, which the hook's live
  // `messages` update doesn't reach (same reason as delete above).
  const handleResendMessage = useCallback(async (m: MeshCoreMessage) => {
    const state = await actions.resendMessage(m.id);
    if (state) {
      setHistory(prev => prev.map(x => (x.id === m.id ? { ...x, ...state } : x)));
    }
    return state;
  }, [actions]);
  // #6159, #7004: the radio does not hold this channel's key, so it cannot send.
  const noComposer = active?.virtual === true || active?.removed === true;
  const handleClearChannel = useCallback(async () => {
    if (!active) return;
    if (!window.confirm(t(
      'meshcore.confirm_clear_channel',
      'Clear all messages on this channel? This cannot be undone.',
    ))) return;
    const ok = await actions.clearChannelMessages(active.id);
    if (ok) {
      setHistory([]);
      setHasMoreHistory(false);
      setCounts(prev => ({ ...prev, [active.id]: 0 }));
      if (active.removed) {
        // Its messages were all that kept it on the list (#7004).
        setSelectedIdx(null);
        setReorderTick(v => v + 1);
      }
    }
  }, [actions, active, t]);

  const mobileClass = mobileShowContent ? 'mobile-show-content' : 'mobile-show-list';

  return (
    <div className={`meshcore-two-pane ${mobileClass}`}>
      <div className="meshcore-list-pane">
        <div className="meshcore-list-pane-header">
          <span>{t('meshcore.nav.channels', 'Channels')}</span>
          <span className="meshcore-list-pane-header-actions">
            {unreadChannelCount > 0 && (
              <span
                className="mc-channel-unread-total"
                title={t('meshcore.channels.unread_total_title', '{{count}} channel(s) with unread messages', { count: unreadChannelCount })}
              >
                {unreadChannelCount}
              </span>
            )}
            {unreadChannelEntries.length > 0 && (
              <MarkAllReadButton
                onMarkAll={handleMarkAllChannelsRead}
                onMarked={bumpScrollToNewest}
                label={t('channels.mark_all_read_button', 'Mark all as Read')}
                title={t('meshcore.channels.mark_all_read_title', 'Mark every channel as read')}
                unreadCount={unreadChannelEntries.length}
              />
            )}
            <button
              type="button"
              className={`mc-channel-sort-toggle ${sortUnreadFirst ? 'active' : ''}`}
              onClick={() => setSortUnreadFirst(v => !v)}
              aria-pressed={sortUnreadFirst}
              title={t('meshcore.channels.sort_unread_first', 'Show channels with unread messages first')}
            >
              <UiIcon name={sortUnreadFirst ? 'favorite' : 'favoriteOff'} size={16} />
            </button>
            <span className="pane-count">{displayChannels.length}</span>
          </span>
        </div>
        <div className={styles.orderBar}>
          <select
            className={styles.sortSelect}
            value={sortMode}
            onChange={e => handleSortModeChange(e.target.value as ChannelSortMode)}
            disabled={reordering}
            aria-label={t('meshcore.channels.order.sort_by', 'Sort channels by')}
            title={t('meshcore.channels.order.sort_by', 'Sort channels by')}
          >
            <option value="device">{t('meshcore.channels.order.device', 'Device order')}</option>
            <option value="name">{t('meshcore.channels.order.name', 'Channel name')}</option>
            <option value="lastMessage">{t('meshcore.channels.order.last_message', 'Last message')}</option>
            <option value="messageCount">{t('meshcore.channels.order.message_count', 'Message count')}</option>
            <option value="custom">{t('meshcore.channels.order.custom', 'Custom')}</option>
          </select>
          {channels.length > 1 && (
            <button
              type="button"
              className={`${styles.reorderButton} ${reordering ? styles.active : ''}`}
              onClick={() => setReorderingFor(prev => (prev === channelIdsKey ? null : channelIdsKey))}
              aria-pressed={reordering}
              title={t('meshcore.channels.order.reorder_title', 'Sort the channel list in your own order (MeshMonitor display only)')}
            >
              <UiIcon name="dragHandle" size={14} /> {t('meshcore.channels.order.reorder', 'Sort')}
            </button>
          )}
        </div>
        <div className="meshcore-list-pane-body">
          {reordering ? (
            <MeshCoreChannelReorderList
              channels={baseOrderedChannels.map(c => ({ id: c.id, label: channelLabel(c), marker: <MeshCoreChannelMarker id={c.id} name={c.name} psk={c.psk} /> }))}
              onSave={handleSaveCustomOrder}
              onCancel={() => setReorderingFor(null)}
            />
          ) : (<>
          {loadingChannels && channels.length === 0 && (
            <div className="mc-channel-row" aria-busy="true">
              <div className="mc-channel-row-name">
                {t('meshcore.channels.loading', 'Loading channels…')}
              </div>
            </div>
          )}
          {orderedChannels.map(c => {
            const count = channelCounts[c.id] ?? 0;
            const unread = isChannelUnread(c.id);
            // Last message sort shows how recent each channel's activity is
            // (#5503), not just the order. Other modes keep the plain row.
            const lastTs = sortMode === 'lastMessage' ? effectiveLatest[c.id] : undefined;
            return (
              <button
                key={c.id}
                className={`mc-channel-row ${active && active.id === c.id ? 'selected' : ''} ${unread ? 'unread' : ''}`}
                onClick={() => handleSelectChannel(c.id)}
              >
                {unread && (
                  <span
                    className="mc-channel-unread-dot"
                    aria-label={t('meshcore.channels.unread_badge', 'Unread messages')}
                    title={t('meshcore.channels.unread_badge', 'Unread messages')}
                  />
                )}
                <div className="mc-channel-row-name">
                  <MeshCoreChannelMarker id={c.id} name={c.name} psk={c.psk} />
                  <MutedName muted={isChannelMuted(c.id)}>{channelLabel(c)}</MutedName>
                  {c.virtual && !c.removed && (
                    <sup className={styles.virtualTag} title={t('meshcore.channels.virtual_title', 'Decrypted with a Channel Database key; not set on this radio (receive-only)')}>
                      {t('meshcore.channels.virtual_tag', '(Virtual)')}
                    </sup>
                  )}
                  {c.removed && (
                    <sup className={styles.virtualTag} title={t('meshcore.channels.removed_title', 'No longer set on this radio. Clear its messages to take it off the list.')}>
                      {t('meshcore.channels.removed_tag', '(Removed)')}
                    </sup>
                  )}
                  {isChannelMuted(c.id) && <MutedIndicator />}
                </div>
                <div className="mc-channel-row-meta">
                  {count} {t('meshcore.messages', 'messages')}
                  {lastTs ? (
                    <span className={styles.lastMessageTime} title={new Date(lastTs).toLocaleString()}>
                      {' · '}{formatRelativeTime(lastTs)}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
          </>)}
        </div>
      </div>
      <div className="meshcore-main-pane">
        {active === null ? (
          // Landing pane (#6049): no channel is selected yet, so the main pane
          // is blank except for a prompt. Kept as a SEPARATE element so richer
          // content can be dropped in here later.
          <div className={styles.landingPane}>
            <span className={styles.landingText}>
              {t('meshcore.channels.select_prompt', 'Select a channel')}
            </span>
          </div>
        ) : (<>
        {mobileShowContent && (
          <div className="meshcore-mobile-back-header">
            <button
              type="button"
              className="meshcore-mobile-back-btn"
              onClick={() => setMobileShowContent(false)}
            >
              <UiIcon name="back" size={16} /> {t('common.back', 'Back')}
            </button>
            <span className="meshcore-mobile-back-title">
              <MeshCoreChannelMarker id={active.id} name={active.name} psk={active.psk} />
              {formatMeshCoreChannelName(
                active.name,
                t('meshcore.channels.unnamed', 'Channel {{idx}}', { idx: active.id }),
              )}
              {active.virtual && !active.removed && (
                <sup className={styles.virtualTag} title={t('meshcore.channels.virtual_title', 'Decrypted with a Channel Database key; not set on this radio (receive-only)')}>
                  {t('meshcore.channels.virtual_tag', '(Virtual)')}
                </sup>
              )}
              {active.removed && (
                <sup className={styles.virtualTag} title={t('meshcore.channels.removed_title', 'No longer set on this radio. Clear its messages to take it off the list.')}>
                  {t('meshcore.channels.removed_tag', '(Removed)')}
                </sup>
              )}
            </span>
          </div>
        )}
        {/* `|| canMute`: a signed-in reader without send rights still gets the row, for the mute bell alone. */}
        {((canSend && (connected || filtered.length > 0)) || canMute) && (
        <div className="meshcore-toolbar-row">
        {/* No send scope on a virtual channel (#6159): its key is not on the
            radio, so there is nothing to send and the control would mislead. */}
        {canSend && connected && !noComposer && (
          <div className="mc-scope-override">
            {showScopeOverride ? (
              <div className="mc-scope-override-row">
                <label className="mc-scope-override-label" htmlFor={`mc-scope-${active.id}`}>
                  {t('meshcore.scope.override_label', 'Send scope')}
                </label>
                <input
                  id={`mc-scope-${active.id}`}
                  className="mc-scope-override-input"
                  type="text"
                  list="mc-scope-region-suggestions"
                  value={overrideScope ?? ''}
                  placeholder={resolvedScope
                    ? t('meshcore.scope.override_placeholder', 'e.g. {{scope}}', { scope: resolvedScope })
                    : t('meshcore.scope.override_placeholder_unscoped', 'unscoped')}
                  onChange={e => setOverrideScope(e.target.value)}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                />
                <datalist id="mc-scope-region-suggestions">
                  {scopeSuggestions.map(r => <option key={r} value={r} />)}
                </datalist>
                <button
                  type="button"
                  className={`mc-scope-override-unscoped${overrideScope === '' ? ' active' : ''}`}
                  onClick={() => setOverrideScope('')}
                  aria-pressed={overrideScope === ''}
                  title={t('meshcore.scope.override_unscoped_title', 'Send this message with no region scope (flood)')}
                >
                  {t('meshcore.scope.unscoped', 'Unscoped')}
                </button>
                <button
                  type="button"
                  className="mc-scope-override-clear"
                  onClick={() => { setOverrideScope(null); setShowScopeOverride(false); }}
                  title={t('meshcore.scope.override_clear', 'Use channel scope')}
                >
                  <UiIcon name="close" size={14} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="mc-scope-override-toggle"
                onClick={() => setShowScopeOverride(true)}
                title={t(
                  'meshcore.scope.override_toggle_title',
                  'Send this message under a one-off region/scope override',
                )}
              >
                {t('meshcore.scope.override_toggle', 'Scope: {{scope}}', {
                  scope: resolvedScope || t('meshcore.scope.unscoped', 'unscoped'),
                })}
              </button>
            )}
          </div>
        )}
        {canSend && connected && !noComposer && usableSenderNames.length > 0 && (
          <SenderNamePicker
            id={`mc-sender-name-${active.id}`}
            names={usableSenderNames}
            value={senderName}
            onChange={setSenderName}
            nodeName={status?.localNode?.name}
          />
        )}
        {canMute && muteSettings && (
          <MuteMenu
            key={active.id}
            muted={isChannelMuted(active.id)}
            onMute={(until, allowMentions) => muteSettings.muteChannel(active.id, until, allowMentions)}
            onUnmute={() => muteSettings.unmuteChannel(active.id)}
            mentionOption
            allowMentions={isChannelMuted(active.id) && activeMuteRule?.allowMentions === true}
            onAllowMentionsChange={(v) => activeMuteRule && muteSettings.muteChannel(active.id, activeMuteRule.muteUntil, v)}
          />
        )}
        {canSend && filtered.length > 0 && (
          <div className="meshcore-conversation-toolbar">
            <button
              type="button"
              className="meshcore-clear-conversation-btn"
              onClick={() => void handleClearChannel()}
              title={t('meshcore.clear_channel', 'Clear channel messages')}
            >
              <UiIcon name="delete" size={15} /> {t('meshcore.clear_channel', 'Clear channel messages')}
            </button>
          </div>
        )}
        </div>
        )}
        <MeshCoreMessageStream
          messages={filtered}
          contactTokenImport={contactTokenImport}
          contactShare={contactShare}
          reactionResolutions={reactionResolutions}
          contacts={contacts}
          sourceId={sourceId}
          selfPublicKey={selfKey}
          requiredRepeaterKeys={requiredRepeaterKeys}
          requiredRepeaterMode={requiredRepeaterMode}
          // #6159: a virtual channel's key is not on the radio — hide the send
          // bar entirely (receive-only), rather than just disabling it.
          hideComposer={noComposer}
          quickMessageChannel={active?.name}
          disabled={!connected || !canSend || receiveOnly || active?.readOnly === true}
          disabledReason={receiveOnly
            ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.')
            : active?.readOnly
              ? t('meshcore.channels.keyed_read_only', 'This channel is decrypted with a key from another source. This source cannot send on it.')
              : undefined}
          emptyText={t('meshcore.no_messages', 'No messages on this channel yet')}
          onDeleteMessage={canSend ? handleDeleteMessage : undefined}
          onResendMessage={canSend ? handleResendMessage : undefined}
          onReact={canReact ? (m, e) => actions.sendReaction(m, e) : undefined}
          reactionEmojis={tapbackEmojis}
          onSend={async text => {
            // Pass the one-off scope override only when the operator has opened
            // the control AND typed a value (incl. '' to mean unscoped). When
            // collapsed, omit the arg so the backend resolves the channel /
            // default scope as usual (#3701).
            const ok = pickedSenderName
              ? await actions.sendMessage(
                  text, undefined, active.id,
                  showScopeOverride && overrideScope !== null ? overrideScope : undefined,
                  pickedSenderName,
                )
              : showScopeOverride && overrideScope !== null
                ? await actions.sendMessage(text, undefined, active.id, overrideScope)
                : await actions.sendMessage(text, undefined, active.id);
            return ok;
          }}
          onNodeNameClick={onNodeNameClick}
          onReply={handleReply}
          conversationKey={`channel-${active.id}`}
          scrollToBottomSignal={scrollToNewestSignal}
          unreadAnchorMs={entryLastRead}
          backlogLoading={!historyReady}
          onLoadOlder={loadOlderHistory}
          hasMoreOlder={historyReady && hasMoreHistory}
          loadingOlder={loadingOlderHistory}
          maxBytes={pickedSenderName
            ? meshcoreChannelTextCap(pickedSenderName, { raw: true })
            : meshcoreChannelMaxBytes(status?.localNode?.name)}
          // A sender-name override goes out raw as text; otherwise a picture
          // goes out as group data on a companion with CMD_SEND_CHANNEL_DATA (#6680).
          imageChannelDataSenderName={
            meshcoreChannelDataAvailable({
              isChannel: true,
              senderNameOverride: !!pickedSenderName,
              firmwareVer: status?.localNode?.firmwareVer,
            })
              ? (status?.localNode?.name ?? '')
              : undefined
          }
        />
        </>)}
      </div>
    </div>
  );
};
