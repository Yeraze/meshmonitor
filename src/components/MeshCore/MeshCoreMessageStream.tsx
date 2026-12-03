import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MessageComposeInput from '../MessageComposeInput';
import { createComposeDraftStore } from '../../contexts/composeDraftStore';
import { useViewTranslations } from '../../hooks/useViewTranslations';
import { TranslatedMessage, type TranslatedMessageState } from '../translation/TranslatedMessage';
import { TranslateModal } from '../translation/TranslateModal';
import { useTranslation } from 'react-i18next';
import { MeshCoreMessage } from './hooks/useMeshCore';
import { MeshCoreContact } from '../../utils/meshcoreHelpers';
import { getMessageDateSeparator, shouldShowDateSeparator, formatRelativeTime } from '../../utils/datetime';
import { useSettingsOptional } from '../../contexts/SettingsContext';
import { getUtf8ByteLength } from '../../utils/text';
import LinkPreview from '../LinkPreview';
import MeshCoreMessageRouteModal from './MeshCoreMessageRouteModal';
import MessageDetailsModal from '../diagnostics/MessageDetailsModal';
import { UiIcon } from '../icons';
import { HiddenMessageText } from '../messages/HiddenMessageText';
import { isPublicHiddenText } from '../../utils/publicInstanceMode';
import UnreadDivider from '../messages/UnreadDivider';
import { resolveUnreadAnchorId, shouldSuppressDivider } from '../../utils/unreadAnchor';
import { resolveAuthorContact, isUsableSenderKey } from '../../utils/meshcoreKeyMatch';
import { MeshCoreIgnoredRunRow } from './MeshCoreIgnoredRunRow';
import { findIgnoredRuns } from './meshcoreIgnoredRuns';
import { groupMeshCoreReactions } from './meshcoreReactionGroups';
import { MeshCoreReactionChips, MeshCoreUnmatchedReaction } from './MeshCoreReactionChips';
import Modal from '../common/Modal';
import { resendAvailability, RESEND_MAX, type ResendAvailabilityOpts } from './meshcoreResend';
import { MESHCORE_MAX_MESSAGE_BYTES_CHANNEL_WORST_CASE } from '../../utils/meshcoreMessageLimits';
import { EmojiPickerModal, type TapbackEmoji } from '../EmojiPickerModal/EmojiPickerModal';
import { isReactableRow, reactionEmojiOptions } from './meshcoreReactionClient';
import { isReactionEmoji } from '../../utils/meshcoreReactions';
import { foldReactionEmoji } from '../../utils/meshcoreReactionTarget';
import styles from './MeshCoreMessageStream.module.css';
import protocolStripe from '../messages/ProtocolStripe.module.css';
import { getMeshCoreDirectSendState } from '../../utils/deliveryDiagnostics/status';
import { directSendLabel } from './meshcoreSendLabel';
import { parseSpip } from '../../utils/spip';
import { SpipImage } from '../Spip/SpipImage';
import { detectMcoImage } from '../../utils/mcoImage/detect';
import { mcoImageBudget, measureMcoMessage } from '../../utils/mcoImage/imageBudget';
import { isImageMessageText } from '../../utils/imageMessage';
import { McoImage } from '../McoImage/McoImage';
import { meshcoreDisplayTimeMs, meshcoreMessageClockOffsetMs } from '../../utils/meshcoreMessageTime';
import { MeshCoreClockOffset } from './MeshCoreClockOffset';
import { requiredRepeatersHeard, RELAY_ADV_TYPES, type RequiredRepeaterMode } from '../../utils/meshcoreHeardBy';
import { HeardByBubble, HeardByList } from './HeardByBubble';
import { splitMeshCoreContactTokens, type MeshCoreContactTokenMatch } from '../../utils/meshcoreContactToken';
import { MeshCoreContactTokenModal } from './MeshCoreContactTokenModal';
import { MeshCoreShareContactPicker } from './MeshCoreShareContactPicker';
import { selfContactToken } from './meshcoreContactShare';
import type { AddContactToDeviceResponse } from './hooks/useMeshCore';
import type { ComposeInsertMenuItem } from '../composeInsertMenuTypes';
import tokenStyles from './MeshCoreContactToken.module.css';
import { isNearBottom, DEFAULT_NEAR_BOTTOM_THRESHOLD_PX } from '../../utils/scrollNearBottom';

interface MeshCoreMessageStreamProps {
  messages: MeshCoreMessage[];
  contacts?: MeshCoreContact[];
  /** Owning MeshCore source id — threaded to the Delivery Details modal so it
   *  can fetch the persisted event timeline (#4816 Phase 3). Optional so the
   *  many callers that predate the timeline keep type-checking; when absent the
   *  modal's timeline query stays disabled and shows the honest empty state. */
  sourceId?: string;
  selfPublicKey?: string;
  emptyText?: string;
  disabled?: boolean;
  /** Why the composer is disabled (e.g. MeshCore receive-only mode). Applied
   *  as the `title` on the input, the Send button and their shared parent
   *  (#4547 Phase 2 WP1) — a `title` on a disabled `<button>` does not fire
   *  hover in every browser, so the enclosing element carries it too. Only
   *  meaningful while `disabled` is true; ignored otherwise. */
  disabledReason?: string;
  /** Hide the composer (text box + Send button + byte counter) entirely, for a
   *  view-only channel such as a MeshCore virtual channel whose key is not on
   *  the radio (#6159). The stream still renders its messages. */
  hideComposer?: boolean;
  onSend: (text: string) => Promise<boolean>;
  onNodeNameClick?: (publicKey: string) => void;
  /** When provided, received channel messages show a Reply button (#3851). The
   *  stream prefills the composer with the `@[Sender]:` mention + focuses it;
   *  the parent uses this callback to send the reply on the message's scope. */
  onReply?: (message: MeshCoreMessage) => void;
  /** When provided, each message row shows a delete action (#3981). The
   *  parent is responsible for confirmation and the actual delete call. */
  onDeleteMessage?: (message: MeshCoreMessage) => void | Promise<void>;
  /** When provided, our own channel messages that no repeater relayed show a
   *  Resend action (#5512). The stream asks for confirmation first; the parent
   *  makes the call. Hidden while `disabled`. */
  onResendMessage?: (message: MeshCoreMessage) => Promise<unknown>;
  /** When provided, reactable messages show a react button and other people's
   *  reaction chips become clickable (#5762). The parent makes the call. Hidden
   *  while `disabled`. */
  onReact?: (message: MeshCoreMessage, emoji: string) => Promise<boolean>;
  /** Picker emoji list (the user's tapback settings); filtered to what MeshCore can send. */
  reactionEmojis?: TapbackEmoji[];
  /** Stable key identifying the current conversation. When it changes, the
   *  stream re-runs its entry scroll (to the first-unread row, or the bottom). */
  conversationKey?: string;
  /** Bump to scroll the list to the newest message (#6644, "Mark all as
   *  read"). The value seen at mount never scrolls; only a later change does. */
  scrollToBottomSignal?: number;
  /** Maximum UTF-8 byte length for a message. Send is blocked when exceeded. */
  maxBytes?: number;
  /**
   * Set when a picture sent here leaves as MeshCore group data: the node name
   * in its envelope. A one-picture draft is held to 165 bytes of group data
   * instead of `maxBytes` of text (#6680).
   */
  imageChannelDataSenderName?: string;
  /**
   * Text to pre-fill the compose box with once (Security tab notification,
   * #6281). Seeded when it first arrives; the user reads it and sends it.
   */
  initialDraft?: string | null;
  /** Called after the draft was applied, so the owner can drop it. */
  onInitialDraftConsumed?: () => void;
  /** When provided together with `hasMoreOlder`, the stream requests older
   *  history (#4460) once the user scrolls near the top, throttled to avoid
   *  spamming the caller. The caller owns fetching/prepending and is expected
   *  to be idempotent against overlapping calls (guard on `loadingOlder`). */
  onLoadOlder?: () => void;
  /** Whether an older page of history exists beyond what's currently loaded. */
  hasMoreOlder?: boolean;
  /** True while a load-older request is in flight. Used to gate re-triggering
   *  and to know when it's safe to restore scroll position after older
   *  messages are prepended. */
  loadingOlder?: boolean;
  /** Last-read watermark (ms) PINNED when this conversation was opened (#4607).
   *  The stream draws the unread divider above the first message newer than it
   *  and lands the entry scroll there instead of at the bottom.
   *
   *  The parent must pin it: the views mark a conversation read on entry, so a
   *  live value would evaporate before the line could be drawn. `null` /
   *  omitted means "no divider" (nothing unread, or unknown). */
  unreadAnchorMs?: number | null;
  /** True while the parent is still fetching this conversation's backlog.
   *  The one-shot entry scroll waits for it to clear, so it never runs
   *  against a partial list (or a previous conversation's rows) and spends
   *  the shot before the real history lands. */
  backlogLoading?: boolean;
  /** Reaction id → target id, for reactions resolved after `messages` was
   *  loaded (#5759). Lets a view that pages its own history show the chip
   *  without a reload. */
  reactionResolutions?: Record<string, string>;
  /** Per-source Required Repeaters (#6178 → #6193): full public-key hex strings
   *  of the repeaters whose relay ends a channel send's resend window. In `'any'`
   *  mode the ↻ button goes once one of them is heard; in `'all'` once every one
   *  is. Empty = default "heard by any". The matcher reads candidate relays from
   *  `contacts`. */
  requiredRepeaterKeys?: string[];
  requiredRepeaterMode?: RequiredRepeaterMode;
  /**
   * Contact-share tokens in messages (#6370). Tokens are always detected and
   * get an import button; this says whether Import can run. Unset: the modal
   * opens with Import disabled.
   */
  contactTokenImport?: {
    onImport?: (raw: string, confirmFull: boolean) => Promise<AddContactToDeviceResponse>;
    canImport: boolean;
    /** Why Import is off (not a Companion, not connected, no permission). */
    disabledReason?: string;
  };
  /**
   * Show the composer's + menu with Share contact / Share my contact info
   * (#6370). `selfNode` is this source's own node, for the self token.
   */
  contactShare?: {
    selfNode: { publicKey?: string | null; name?: string | null } | null;
  };
}

/** Scroll-to-top distance (px) that triggers a load-older request. */
const LOAD_OLDER_THRESHOLD_PX = 100;
/** Minimum time between load-older triggers, to avoid spamming scroll events. */
const LOAD_OLDER_THROTTLE_MS = 200;

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString();
}

const MENTION_RE = /@\[([^\]]+)\]/g;

/** Plain text with `@[Name]` mentions drawn as chips. `keyPrefix` keeps keys unique across segments. */
function renderMentions(text: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  MENTION_RE.lastIndex = 0;
  while ((match = MENTION_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.substring(lastIndex, match.index));
    }
    const name = match[1];
    parts.push(
      <span
        key={`${keyPrefix}${match.index}`}
        className="mc-mention"
        title={name}
      >
        @{name}
      </span>,
    );
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(text.substring(lastIndex));
  }
  return parts;
}

function renderMessageText(
  text: string,
  onContactToken: (match: MeshCoreContactTokenMatch) => void,
  importLabel: (name: string) => string,
): React.ReactNode {
  // Hidden on a public instance (#5156).
  if (isPublicHiddenText(text)) return <HiddenMessageText />;

  // A message that is one SPIP image code draws as the image.
  const spip = parseSpip(text);
  if (spip) return <SpipImage image={spip} code={text.trim()} />;

  // A message that is one MCOimg payload draws as the image (#6586).
  const mco = detectMcoImage(text);
  if (mco) return <McoImage payload={mco.payload} />;

  // Contact-share tokens (#6370): keep the token text, add an import button.
  const parts: React.ReactNode[] = [];
  let pos = 0;
  for (const seg of splitMeshCoreContactTokens(text)) {
    if (seg.kind === 'text') {
      parts.push(...renderMentions(seg.text, `m${pos}-`));
      pos += seg.text.length;
      continue;
    }
    pos = seg.match.end;
    const { match } = seg;
    parts.push(
      <span key={`token-${match.start}`} className={tokenStyles.token}>
        <span className={tokenStyles.tokenText}>{match.raw}</span>
        <button
          type="button"
          className={tokenStyles.tokenButton}
          onClick={() => onContactToken(match)}
          title={importLabel(match.token.name)}
          aria-label={importLabel(match.token.name)}
        >
          <UiIcon name="identity" size={15} />
        </button>
      </span>,
    );
  }
  return parts.length > 0 ? parts : text;
}

export const MeshCoreMessageStream: React.FC<MeshCoreMessageStreamProps> = ({
  messages: allMessages,
  contacts,
  sourceId,
  selfPublicKey,
  emptyText,
  disabled,
  disabledReason,
  hideComposer = false,
  onSend,
  onNodeNameClick,
  onReply,
  onDeleteMessage,
  onResendMessage,
  onReact,
  reactionEmojis,
  conversationKey,
  scrollToBottomSignal,
  maxBytes = MESHCORE_MAX_MESSAGE_BYTES_CHANNEL_WORST_CASE,
  imageChannelDataSenderName,
  initialDraft,
  onInitialDraftConsumed,
  onLoadOlder,
  hasMoreOlder,
  loadingOlder,
  unreadAnchorMs,
  backlogLoading = false,
  reactionResolutions,
  requiredRepeaterKeys,
  requiredRepeaterMode = 'any',
  contactTokenImport,
  contactShare,
}) => {
  const { t } = useTranslation();
  // The user's time/date format for the relative-time tooltip, as the
  // Meshtastic rows use (#4173 review L23). Optional: the stream also renders
  // outside a SettingsProvider (tests, pop-outs), where the helper defaults hold.
  const settings = useSettingsOptional();
  const timeFormat = settings?.timeFormat;
  const dateFormat = settings?.dateFormat;
  // Per stream instance; not cleared when the conversation changes (as before).
  const [draftStore] = useState(() => createComposeDraftStore());
  // Seed the compose draft once per handed-over text (#6281).
  const seededDraftRef = useRef<string | null>(null);
  useEffect(() => {
    if (initialDraft == null || initialDraft === '' || seededDraftRef.current === initialDraft) return;
    seededDraftRef.current = initialDraft;
    draftStore.set(initialDraft);
    onInitialDraftConsumed?.();
  }, [initialDraft, draftStore, onInitialDraftConsumed]);
  const [translateModalOpen, setTranslateModalOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [expandedIgnoredRuns, setExpandedIgnoredRuns] = useState<Set<string>>(new Set());
  const toggleIgnoredRun = useCallback((key: string) => {
    setExpandedIgnoredRuns(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  // Message whose relay-hash chain was clicked — opens the route-detail modal
  // that expands each hash to the matching repeater name.
  const [routeDetail, setRouteDetail] = useState<MeshCoreMessage | null>(null);
  // Contact-share token the user clicked (#6370).
  const [tokenDetail, setTokenDetail] = useState<MeshCoreContactTokenMatch | null>(null);
  const importTokenLabel = useCallback(
    (name: string) => t('meshcore.contact_token.open', 'Import contact {{name}}', { name }),
    [t],
  );
  // Share contact picker (#6370). The composer hands over its insert function
  // when the menu entry is picked; the picker calls it with the token.
  const [sharePickerOpen, setSharePickerOpen] = useState(false);
  const shareInsertRef = useRef<((text: string) => void) | null>(null);
  // Outgoing message whose delivery-status icon was clicked — opens the
  // Delivery Details modal (#4816 Phase 1 WP3). Independent of `routeDetail`
  // above, which is the pre-existing route-detail popup.
  const [deliveryDetailsMsg, setDeliveryDetailsMsg] = useState<MeshCoreMessage | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Resend (#5512). The button appears once the 30 s cooldown passes and goes
  // away after an hour, so the stream needs a clock. It only ticks while some
  // message could still become (or stop being) resendable.
  const reactEnabled = !!onReact && !disabled;
  const [reactTarget, setReactTarget] = useState<MeshCoreMessage | null>(null);
  const [resendConfirm, setResendConfirm] = useState<MeshCoreMessage | null>(null);
  const [resending, setResending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const resendEnabled = !!onResendMessage && !disabled;
  const confirmResend = useCallback(async () => {
    if (!resendConfirm || !onResendMessage) return;
    setResending(true);
    try {
      await onResendMessage(resendConfirm);
    } finally {
      setResending(false);
      setResendConfirm(null);
      setNow(Date.now());
    }
  }, [resendConfirm, onResendMessage]);

  // The heard-by (antenna) badge and the #6124 scroll-on-expand live inside the
  // shared <HeardByBubble>. Its expand state lives here: the badge sits on the
  // header row (#6239) but the list opens BELOW the message body, at full
  // message width, not inside the narrow header meta column (#4173 review L13).
  const [openHeardBy, setOpenHeardBy] = useState<ReadonlySet<string>>(() => new Set());
  const toggleHeardBy = useCallback((id: string) => {
    setOpenHeardBy((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // MeshCore inbound messages carry `pubkey_prefix` (typically 6-byte / 12-char
  // hex) in `fromPublicKey`, while contacts are keyed by full pubkey. Match by
  // prefix so the friendly name resolves regardless of length.
  const nameForKey = useMemo(() => {
    const exact = new Map<string, MeshCoreContact>();
    const list = contacts ?? [];
    for (const c of list) {
      if (c.publicKey) exact.set(c.publicKey, c);
    }
    return (key: string): string | null => {
      if (!key) return null;
      // Unique prefix match only (#5349) — never name a message after the
      // first of several contacts sharing its prefix.
      const hit = exact.get(key) ?? resolveAuthorContact(list, key);
      if (!hit) return null;
      return hit.advName || hit.name || null;
    };
  }, [contacts]);

  // Reactions (#5759): a reaction row is not a bubble. It folds into a chip
  // under its target, or stays as one dim line while the target is unknown.
  // Everything below works on `messages`, the rows that are drawn.
  const youLabel = t('meshcore.you', 'You');
  const { rows: messages, chipsByTarget } = useMemo(
    () => groupMeshCoreReactions(allMessages, {
      resolutions: reactionResolutions,
      selfPublicKey,
      youLabel,
      nameForKey,
    }),
    [allMessages, reactionResolutions, selfPublicKey, youLabel, nameForKey],
  );
  // Inline translation (#6261): one stored-translation fetch for the rows in
  // view; a Translate button on each translatable row.
  const translatableIds = useMemo(
    () => messages
      .filter(m => m.text && !m.reactionEmoji && !m.reactionPending && !isImageMessageText(m.text))
      .sort((a, b) => meshcoreDisplayTimeMs(a) - meshcoreDisplayTimeMs(b))
      .map(m => m.id),
    [messages],
  );
  const { translationSettings, translatedMessages, translateMessage, dismissTranslation } =
    useViewTranslations(sourceId, translatableIds);
  const canTranslate = translationSettings.canTranslate;
  const translatableIdSet = useMemo(() => new Set(translatableIds), [translatableIds]);

  // Send a reaction (#5762). Skip when we already sent the same emoji here.
  const handleReact = useCallback((m: MeshCoreMessage, emoji: string) => {
    if (!onReact) return;
    const folded = foldReactionEmoji(emoji);
    const dup = (chipsByTarget.get(m.id) ?? []).some(c => c.mine && foldReactionEmoji(c.emoji) === folded);
    if (dup) return;
    void onReact(m, emoji);
  }, [onReact, chipsByTarget]);
  // Ignore / Block (#5408): consecutive ignored messages collapse into one row,
  // keyed by the run's first message id; `expandedIgnoredRuns` holds the runs
  // shown open.
  const ignoredRuns = useMemo(() => findIgnoredRuns(messages), [messages]);
  // #6178 → #6193: the source's known relays (repeater / room-server), the
  // candidate set the Required Repeater matcher resolves path-hash prefixes
  // against. Carries the display name too, for the heard-by bubble's rows.
  const repeaters = useMemo(
    () => (contacts ?? [])
      .filter(c => c.publicKey && (c.advType == null || RELAY_ADV_TYPES.has(c.advType)))
      .map(c => ({ publicKey: c.publicKey, advType: c.advType ?? null, name: c.advName || c.name || null })),
    [contacts],
  );
  // The required keys, normalised to a stable array for the memo deps.
  const requiredKeys = useMemo(
    () => requiredRepeaterKeys ?? [],
    [requiredRepeaterKeys],
  );
  // Opts bag passed to `resendAvailability`; with no Required Repeaters set this
  // is undefined, so the default "heard by any" path runs unchanged.
  const resendOpts = useMemo<ResendAvailabilityOpts | undefined>(
    () => (requiredKeys.length > 0
      ? { requiredRepeaterKeys: requiredKeys, requiredRepeaterMode, repeaters }
      : undefined),
    [requiredKeys, requiredRepeaterMode, repeaters],
  );
  const needsResendClock = useMemo(
    () => resendEnabled && messages.some(m => resendAvailability(m, selfPublicKey, Date.now(), resendOpts).kind !== 'never'),
    [resendEnabled, messages, selfPublicKey, resendOpts],
  );
  // Display label for the required-aware resend tooltip (#6193). One required
  // repeater → its name; several → a count. Falls back to a short pubkey.
  const requiredRepeaterName = useMemo(() => {
    if (requiredKeys.length === 0) return null;
    if (requiredKeys.length === 1) {
      const want = requiredKeys[0].toLowerCase();
      const hit = (contacts ?? []).find(c => c.publicKey && c.publicKey.toLowerCase() === want);
      return hit?.advName || hit?.name || `${requiredKeys[0].slice(0, 12)}…`;
    }
    return t('meshcore.required_repeater.count', { count: requiredKeys.length, defaultValue: '{{count}} required repeaters' });
  }, [requiredKeys, contacts, t]);
  useEffect(() => {
    if (!needsResendClock) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [needsResendClock]);

  const fullKeyFor = useMemo(() => {
    const list = contacts ?? [];
    const exact = new Set(list.map(c => c.publicKey).filter(Boolean));
    return (key: string): string => {
      if (!key) return key;
      if (exact.has(key)) return key;
      const hit = resolveAuthorContact(list, key);
      return hit?.publicKey ?? key;
    };
  }, [contacts]);

  const contactKeyForName = useMemo(() => {
    const list = contacts ?? [];
    return (name: string): string | null => {
      if (!name) return null;
      const lower = name.toLowerCase();
      const hit = list.find(c =>
        (c.advName && c.advName.toLowerCase() === lower) ||
        (c.name && c.name.toLowerCase() === lower));
      return hit?.publicKey ?? null;
    };
  }, [contacts]);

  // Unread divider anchor (#4607): the id of the first message newer than the
  // pinned last-read watermark. Own outgoing messages can't be "unread", so
  // they never take the anchor — otherwise replying and coming back would put
  // the line above something you typed yourself.
  const unreadAnchorId = useMemo(() => {
    const ownIds = new Set(
      selfPublicKey
        ? messages.filter(m => m.fromPublicKey === selfPublicKey).map(m => m.id)
        : []
    );
    // An unmatched reaction is a dim line, not a message (#5759): the divider
    // never sits on it.
    for (const m of messages) {
      if (m.reactionEmoji) ownIds.add(m.id);
    }
    const anchorId = resolveUnreadAnchorId({
      messages: messages.map(m => ({ id: m.id, sortTime: meshcoreDisplayTimeMs(m) })),
      watermarkMs: unreadAnchorMs,
      mode: 'lastRead',
      ownMessageIds: ownIds,
    });
    return shouldSuppressDivider({
      anchorId,
      messages: messages.map(m => ({ id: m.id, sortTime: meshcoreDisplayTimeMs(m) })),
      hasMoreOlder,
    }) ? null : anchorId;
  }, [messages, selfPublicKey, unreadAnchorMs, hasMoreOlder]);

  // Read through a ref inside the entry scroll: the anchor is derived from
  // `messages`, and putting it in that effect's deps would re-arm the one-shot
  // scroll on every incoming message.
  const unreadAnchorIdRef = useRef<string | null>(unreadAnchorId);
  unreadAnchorIdRef.current = unreadAnchorId;
  // Same for `backlogLoading`, read inside the deferred frame and the
  // ResizeObserver below.
  const backlogLoadingRef = useRef(backlogLoading);
  backlogLoadingRef.current = backlogLoading;

  // Entry scroll: on conversation entry, land on the unread divider when there
  // is one, otherwise at the BOTTOM (newest messages).
  // A channel's backlog is fetched ASYNCHRONOUSLY, so `messages` is often empty
  // when `conversationKey` first flips — scrolling then would fire against empty
  // content and leave the viewport stranded. So we defer until messages are
  // present, and only run it once per conversationKey (re-arming when the key
  // changes). `entryScrollRef` tracks which key we've handled.
  const entryScrollRef = useRef<{ key: string | undefined; done: boolean }>({
    key: conversationKey,
    done: false,
  });

  /**
   * Perform the one-shot entry scroll, but only when the list is actually laid
   * out. Returns whether it ran, so callers know not to mark the shot spent.
   *
   * The `scrollHeight` check is the load-bearing part. On mobile both the
   * channels and DM views render a two-pane layout where the conversation is
   * MOUNTED but hidden until the operator drills in from the list — measured
   * there: `scrollHeight: 0`, `clientHeight: 0`, `offsetParent: null`. Assigning
   * `scrollTop = scrollHeight` is then `0 = 0`, a silent no-op that still burnt
   * the one shot, so drilling in left the viewport pinned at the very top of a
   * 17,000px backlog with nothing left to re-trigger it.
   *
   * Deliberately keys off `scrollHeight` alone, not `clientHeight`: a hidden
   * subtree zeroes both, while jsdom reports clientHeight 0 for everything, so a
   * clientHeight guard would disable the entry scroll in every test.
   */
  const runEntryScroll = useCallback((container: HTMLDivElement): boolean => {
    if (container.scrollHeight === 0) return false;
    // Jump to the oldest unseen message when there is one (#4607), so switching
    // between threads drops you where you stopped reading rather than at the
    // end. `scrollIntoView` on the divider itself keeps the line visible above
    // the first unread row.
    const divider = container.querySelector('[data-unread-divider]');
    if (unreadAnchorIdRef.current && divider) {
      divider.scrollIntoView({ block: 'start' });
      return true;
    }
    container.scrollTop = container.scrollHeight;
    return true;
  }, []);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const state = entryScrollRef.current;
    if (state.key !== conversationKey) {
      // New conversation — re-arm the entry scroll.
      state.key = conversationKey;
      state.done = false;
    }
    if (state.done) return;
    // Wait for the (possibly async) backlog before committing the entry scroll.
    // `messages.length > 0` alone is not enough: right after a switch the
    // parent can still be passing a live tail, or the previous conversation's
    // rows, and spending the shot on those strands the view (at the top, or at
    // the old conversation's unread divider) once the real backlog lands.
    if (messages.length === 0 || backlogLoading) return;
    requestAnimationFrame(() => {
      // Re-check inside the frame: the pane may still be hidden, or the
      // conversation may have changed again.
      if (entryScrollRef.current.done || backlogLoadingRef.current) return;
      if (entryScrollRef.current.key !== conversationKey) return;
      if (runEntryScroll(container)) entryScrollRef.current.done = true;
    });
  }, [conversationKey, messages.length, backlogLoading, runEntryScroll]);

  // Complete a deferred entry scroll the moment the list gains a real size —
  // i.e. when the hidden conversation pane is revealed. Nothing else changes at
  // that point (no new messages, no key change), so without this observer the
  // effect above has no trigger left to fire on.
  //
  // Read through a ref so the observer is created once per mount: putting the
  // message count in the dep array would tear down and rebuild it on every
  // incoming message.
  const messageCountRef = useRef(messages.length);
  messageCountRef.current = messages.length;

  useEffect(() => {
    const container = listRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const state = entryScrollRef.current;
      if (state.done) return;
      // The empty state ("No messages on this channel yet") is itself laid out,
      // so the container has a real, non-zero height BEFORE any message
      // arrives. Without this guard the observer fires on that empty list,
      // scrolls to the bottom of ~700px of placeholder, trivially succeeds, and
      // spends the one shot — so when the backlog lands there is nothing left
      // to trigger on and the view sits at the top of a 16,000px history.
      //
      // Observed on the anonymous read-only view, where the absent compose box
      // changes render timing enough to expose it: the list went 1 child ->
      // 203 children in a single step, while an authenticated session rendered
      // progressively and scrolled correctly by luck of ordering.
      if (messageCountRef.current === 0 || backlogLoadingRef.current) return;
      if (runEntryScroll(container)) state.done = true;
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [runEntryScroll]);

  // Whether the viewport was near the bottom BEFORE the latest render. Captured
  // from `handleScroll` (pre-commit layout) and consulted by the auto-scroll
  // effect below. Measuring inside that effect instead would read the DOM
  // AFTER the new row has grown `scrollHeight`, so a tall bubble could fail the
  // near-bottom test even though the user was sitting at the bottom — the
  // #6124 post-render false negative. Defaults to true so a fresh stream, or
  // one whose entry scroll put it at the bottom, follows the first message.
  const wasNearBottomRef = useRef(true);
  const prevLastMessageIdRef = useRef<string | undefined>(messages[messages.length - 1]?.id);

  // Auto-scroll on new messages only when the user was already near the bottom
  // before this row committed (see `wasNearBottomRef`). Follow an APPEND only,
  // never a prepend of older history: a load-older page grows the count but
  // leaves the last id unchanged, and the restore effect below keeps its
  // position (#4476).
  useEffect(() => {
    const container = listRef.current;
    const currentLastId = messages[messages.length - 1]?.id;
    const prevLastId = prevLastMessageIdRef.current;
    prevLastMessageIdRef.current = currentLastId;
    if (!container) return;
    if (currentLastId === prevLastId) return;
    if (wasNearBottomRef.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages]);

  // Scroll metrics captured right before a load-older request fires, so the
  // restore effect below can keep the same content under the viewport once
  // older messages are prepended (rather than jumping the user to the top).
  const pendingOlderRestoreRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const lastLoadOlderAtRef = useRef(0);

  // Drop any load-older snapshot when the conversation changes. Without this, a
  // load-older triggered in one conversation and abandoned by switching away
  // (the parent resets `loadingOlder`, so the request never settles here) leaves
  // stale metrics in the ref. The restore effect below would then fire on the
  // NEW conversation's first message change and scroll it to a position derived
  // from the old conversation's height — beating the entry scroll, since both
  // use requestAnimationFrame and the restore is registered later.
  // Declared before that effect so it clears the ref first on a key change.
  useEffect(() => {
    pendingOlderRestoreRef.current = null;
  }, [conversationKey]);

  const handleScroll = useCallback(() => {
    const container = listRef.current;
    if (!container) return;
    const nearBottom = isNearBottom(container, DEFAULT_NEAR_BOTTOM_THRESHOLD_PX);
    // Capture the pre-commit position so the auto-scroll effect can follow new
    // messages even when a tall row would fail a post-render re-measure (#6124).
    wasNearBottomRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom);

    // Never page older history before this conversation's entry scroll has
    // landed. A switch replaces the rows, the browser clamps scrollTop to 0 and
    // fires a scroll event; reading that as "scrolled to the top" loaded an
    // older page whose restore then yanked the view off the unread divider.
    // (A list with no laid-out height cannot be scrolled, so it never counts
    // as pending; that also keeps jsdom, where scrollHeight is 0, working.)
    const entryPending = !entryScrollRef.current.done && container.scrollHeight > 0;
    if (
      onLoadOlder &&
      hasMoreOlder &&
      !loadingOlder &&
      !backlogLoading &&
      !entryPending &&
      container.scrollTop < LOAD_OLDER_THRESHOLD_PX
    ) {
      const now = Date.now();
      if (now - lastLoadOlderAtRef.current > LOAD_OLDER_THROTTLE_MS) {
        lastLoadOlderAtRef.current = now;
        pendingOlderRestoreRef.current = {
          scrollHeight: container.scrollHeight,
          scrollTop: container.scrollTop,
        };
        onLoadOlder();
      }
    }
  }, [onLoadOlder, hasMoreOlder, loadingOlder, backlogLoading]);

  // Once a load-older request settles (loadingOlder flips back to false),
  // restore the viewport to the same content it was showing before older
  // messages were prepended — otherwise the prepend would visually yank the
  // conversation down by the height of the newly-inserted rows.
  useEffect(() => {
    if (loadingOlder) return;
    const container = listRef.current;
    const pending = pendingOlderRestoreRef.current;
    if (!container || !pending) return;
    pendingOlderRestoreRef.current = null;
    requestAnimationFrame(() => {
      container.scrollTop = container.scrollHeight - pending.scrollHeight + pending.scrollTop;
    });
  }, [messages, loadingOlder]);

  const scrollToBottom = useCallback(() => {
    const container = listRef.current;
    if (container) {
      container.scrollTo({
        top: container.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, []);

  // Parent-requested scroll to newest (#6644). Compare against the last seen
  // value so a remount (or the first render) never scrolls on its own.
  const lastScrollSignalRef = useRef(scrollToBottomSignal);
  useEffect(() => {
    if (scrollToBottomSignal === lastScrollSignalRef.current) return;
    lastScrollSignalRef.current = scrollToBottomSignal;
    scrollToBottom();
  }, [scrollToBottomSignal, scrollToBottom]);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    container.addEventListener('scroll', handleScroll);
    return () => container.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const refocusRef = useRef(false);

  useEffect(() => {
    if (!sending && refocusRef.current) {
      refocusRef.current = false;
      if (!disabled) inputRef.current?.focus();
    }
  }, [sending, disabled]);

  const handleSend = async () => {
    const draft = draftStore.get();
    if (!draft.trim() || sending) return;
    if (imageChannelDataSenderName !== undefined) {
      const m = measureMcoMessage(draft, mcoImageBudget(maxBytes, imageChannelDataSenderName));
      if (m.bytes > m.limit) return;
    } else if (getUtf8ByteLength(draft) > maxBytes) return;
    setSending(true);
    refocusRef.current = true;
    const ok = await onSend(draft);
    setSending(false);
    if (ok) draftStore.set('');
  };

  // #5276: `@` autocomplete over known contacts. MeshCore's mention form is
  // the name-based `@[Name]` this app already renders and prefills on reply
  // (#3851) — deliberately NOT the Meshtastic `@!<id>` token, which has no
  // meaning on a MeshCore mesh.
  // Composer + menu (#6370): only when the parent asks for contact sharing.
  const selfShareToken = contactShare ? selfContactToken(contactShare.selfNode) : null;
  const insertMenuItems = useMemo<ComposeInsertMenuItem[] | undefined>(() => {
    if (!contactShare) return undefined;
    return [
      {
        id: 'share-contact',
        label: t('meshcore.contact_token.share_contact', 'Share contact'),
        icon: 'identity',
        onSelect: (insert) => {
          shareInsertRef.current = insert;
          setSharePickerOpen(true);
        },
      },
      {
        id: 'share-self',
        label: t('meshcore.contact_token.share_self', 'Share my contact info'),
        icon: 'companion',
        disabled: !selfShareToken,
        disabledReason: t(
          'meshcore.contact_token.share_self_unavailable',
          'Needs this radio\'s public key and name. Connect the Companion first.',
        ),
        onSelect: (insert) => {
          if (selfShareToken) insert(selfShareToken);
        },
      },
    ];
  }, [contactShare, selfShareToken, t]);

  const mentionCandidates = useMemo(
    () => (contacts ?? [])
      .map(c => ({
        id: c.publicKey,
        longName: (c.advName ?? c.name ?? '').trim(),
        shortName: '',
        lastSeen: c.lastSeen ?? c.lastAdvert ?? 0,
      }))
      // A contact with no advertised name is dropped: MeshCore mentions are
      // written by name, so there is nothing to insert for an anonymous one.
      .filter(c => c.longName)
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .map(({ id, longName, shortName }) => ({ id, longName, shortName })),
    [contacts]
  );
  // Reply to a channel message (#3851): prefill the composer with the MeshCore
  // `@[Sender]:` mention, focus it (caret at end), and let the parent send on
  // the originating message's scope via onReply.
  const handleReply = useCallback((m: MeshCoreMessage) => {
    const name = (m.fromName ?? nameForKey(m.fromPublicKey) ?? '').trim();
    draftStore.set(name ? `@[${name}]: ` : '');
    onReply?.(m);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    });
  }, [nameForKey, onReply, draftStore]);

  return (
    <div className="meshcore-message-stream">
      <div className="meshcore-message-list" ref={listRef} style={{ position: 'relative' }}>
        {showJumpToBottom && (
          <div
            style={{
              position: 'sticky',
              top: '0.5rem',
              zIndex: 10,
              display: 'flex',
              justifyContent: 'center',
              marginBottom: '0.5rem',
            }}
          >
            <button
              className="jump-to-bottom-btn"
              onClick={scrollToBottom}
              style={{
                padding: '0.5rem 1rem',
                backgroundColor: 'var(--color-accent)',
                border: 'none',
                borderRadius: '20px',
                cursor: 'pointer',
                fontSize: '0.85rem',
                color: 'var(--color-bg)',
                fontWeight: 'bold',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
              }}
            >
              <UiIcon name="sortDescending" size={16} /> {t('channels.jump_to_bottom', 'Jump to Bottom')}
            </button>
          </div>
        )}
        {messages.length === 0 ? (
          <div className="meshcore-empty-state">
            {emptyText ?? t('meshcore.no_messages', 'No messages')}
          </div>
        ) : messages.map((m, idx) => {
          // Receipt time for DMs and channels, sender time for room posts (#5973).
          const currentDate = new Date(meshcoreDisplayTimeMs(m));
          const prevDate = idx > 0 ? new Date(meshcoreDisplayTimeMs(messages[idx - 1])) : null;
          const showSeparator = shouldShowDateSeparator(prevDate, currentDate);
          const ignoredRun = ignoredRuns.get(idx);
          const runExpanded = !!ignoredRun && expandedIgnoredRuns.has(ignoredRun.key);
          if (ignoredRun && !runExpanded) {
            // Collapsed run: the first message stands in with one row; the
            // rest render nothing.
            if (idx !== ignoredRun.startIndex) return null;
            return (
              <React.Fragment key={`ignored-${ignoredRun.key}`}>
                {showSeparator && (
                  <div className="mc-date-separator">
                    <span className="mc-date-separator-text">
                      {getMessageDateSeparator(currentDate)}
                    </span>
                  </div>
                )}
                <MeshCoreIgnoredRunRow
                  count={ignoredRun.count}
                  expanded={false}
                  onToggle={() => toggleIgnoredRun(ignoredRun.key)}
                />
              </React.Fragment>
            );
          }
          const outgoing = !!selfPublicKey && m.fromPublicKey === selfPublicKey;
          const friendlyName = outgoing ? null : nameForKey(m.fromPublicKey);
          if (m.reactionEmoji) {
            // Still in `messages` = no known target. No bubble, no actions.
            return (
              <React.Fragment key={m.id}>
                {showSeparator && (
                  <div className="mc-date-separator">
                    <span className="mc-date-separator-text">
                      {getMessageDateSeparator(currentDate)}
                    </span>
                  </div>
                )}
                <MeshCoreUnmatchedReaction
                  name={outgoing
                    ? youLabel
                    : m.fromName ?? friendlyName ?? t('meshcore.reactions.unknown_sender', 'Someone')}
                  emoji={m.reactionEmoji}
                  rawText={m.reactionRawText}
                />
              </React.Fragment>
            );
          }
          const isChannel = m.fromPublicKey.startsWith('channel-');
          // A pre-#5774 room post stores a corrupted author prefix, and a post
          // with an unreadable author stores 'unknown': neither names a node.
          const senderKeyUsable = isChannel || m.fromPublicKey === selfPublicKey
            || isUsableSenderKey(m.fromPublicKey) || !!friendlyName;
          const fromLabel = outgoing
            ? youLabel
            : m.fromName ?? friendlyName ?? (senderKeyUsable
              ? `${m.fromPublicKey.substring(0, 8)}…`
              : t('meshcore.unknown_sender', 'Unknown sender'));
          const clickTarget = isChannel
            ? (m.fromName ? contactKeyForName(m.fromName) : null)
            : senderKeyUsable ? fullKeyFor(m.fromPublicKey) : null;
          const canClick = !outgoing && onNodeNameClick && clickTarget;
          return (
            <React.Fragment key={m.id}>
              {showSeparator && (
                <div className="mc-date-separator">
                  <span className="mc-date-separator-text">
                    {getMessageDateSeparator(currentDate)}
                  </span>
                </div>
              )}
              {/* Unread divider goes AFTER the date separator so the date still
                  heads its own day and the red line sits directly above the
                  first unseen message (#4607). */}
              {unreadAnchorId === m.id && <UnreadDivider />}
              {ignoredRun && idx === ignoredRun.startIndex && (
                <MeshCoreIgnoredRunRow
                  count={ignoredRun.count}
                  expanded
                  onToggle={() => toggleIgnoredRun(ignoredRun.key)}
                />
              )}
              <div
                className={`mc-message-row ${outgoing ? 'outgoing' : ''} ${protocolStripe.stripe}`}
                data-message-id={m.id}
                data-protocol="meshcore"
              >
              <div className="mc-message-header">
                {canClick ? (
                  <button
                    className="mc-message-from mc-message-from-link"
                    title={isChannel ? m.fromName : m.fromPublicKey}
                    onClick={() => onNodeNameClick(clickTarget)}
                  >
                    {fromLabel}
                  </button>
                ) : (
                  <span className="mc-message-from" title={outgoing ? undefined : m.fromPublicKey}>
                    {fromLabel}
                  </span>
                )}
                <span className="mc-message-meta">
                  <span
                    className="mc-message-time"
                    title={formatRelativeTime(meshcoreDisplayTimeMs(m), timeFormat, dateFormat, true)}
                  >
                  {formatTime(meshcoreDisplayTimeMs(m))}
                  <MeshCoreClockOffset offsetMs={meshcoreMessageClockOffsetMs(m)} />
                  {/* Our own send's delivery mark (#5682). One selector per
                      kind, shared with Delivery Details, so the two agree.
                      A DM or room post has a real ack: a tick once it comes,
                      a warning when it does not. Until then, and for a channel
                      send no repeater was heard relaying, the mark is "Sent to
                      radio": the radio accepted the message. It does not
                      report transmitting, so the mark claims no more than
                      that. A channel send gives way to the heard-by badge. */}
                  {(() => {
                    const direct = getMeshCoreDirectSendState(m, selfPublicKey);
                    if (direct && (direct.state === 'delivered' || direct.state === 'not_confirmed')) {
                      const label = directSendLabel(t, direct, m.roundTripMs);
                      return (
                        <button
                          type="button"
                          className={`mc-delivery-status mc-delivery-${direct.state === 'delivered' ? 'delivered' : 'failed'}`}
                          title={label}
                          aria-label={label}
                          onClick={() => setDeliveryDetailsMsg(m)}
                        >
                          <UiIcon name={direct.state === 'delivered' ? 'checkAll' : 'error'} size={13} />
                        </button>
                      );
                    }
                    // #6193: channel sends no longer show "Sent to radio" — the
                    // always-on heard-by antenna (rendered in the body) stands in
                    // from send time. Only DM / room posts keep this mark.
                    const tooltip = direct ? directSendLabel(t, direct, m.roundTripMs) : null;
                    if (!tooltip) return null;
                    return (
                      <button
                        type="button"
                        className={styles.sentToRadio}
                        data-testid="mc-sent-to-radio"
                        data-send-state={direct ? direct.state : 'sent_to_radio'}
                        title={tooltip}
                        onClick={() => setDeliveryDetailsMsg(m)}
                      >
                        <UiIcon name="upload" size={13} /> {t('meshcore.sent_to_radio.label', 'Sent to radio')}
                      </button>
                    );
                  })()}
                  {(() => {
                    // #6178 → #6193: when Required Repeaters are set and this send
                    // was heard by others but the ANY/ALL gate is NOT yet satisfied,
                    // the resend tooltip explains why the button is still here. The
                    // heard-by antenna itself now lives in the message body.
                    const requiredNotHeard =
                      requiredKeys.length > 0 &&
                      !!m.heardBy && m.heardBy.length > 0 &&
                      !requiredRepeatersHeard(m.heardBy, requiredKeys, requiredRepeaterMode, repeaters);
                    return (
                      <>
                  {resendEnabled && resendAvailability(m, selfPublicKey, now, resendOpts).kind === 'ready' && (
                    <button
                      type="button"
                      className={styles.resendButton}
                      title={requiredNotHeard
                        ? t('meshcore.resend.required_tooltip', {
                            count: m.heardBy!.length,
                            name: requiredRepeaterName,
                            defaultValue: 'Heard by {{count}} repeater(s), but the required repeater ({{name}}) has not relayed this yet. Resend it.',
                          })
                        : t('meshcore.resend.tooltip', 'No repeater was heard relaying this message. Resend it.')}
                      aria-label={t('meshcore.resend.button', 'Resend')}
                      onClick={() => setResendConfirm(m)}
                    >
                      <UiIcon name="resend" size={13} /> {t('meshcore.resend.button', 'Resend')}
                    </button>
                  )}
                      </>
                    );
                  })()}
                  </span>
                  {/* #6193/#6194: our own channel send and DM carry the heard-by
                      antenna (count 0 until a repeater relays it). #6239: it
                      lives on the header row — with "You", the timestamp and the
                      delete icon — not on its own line below the body, which
                      wasted a full line per sent message. The expanded repeater
                      list still opens below. A channel send is identified by its
                      channel destination (our key is the sender, so `isChannel`
                      is false); a DM by a real recipient key. Room posts and
                      reactions are excluded. */}
                  {outgoing && !m.reactionEmoji && !!m.toPublicKey && m.messageType !== 'room_post' && (
                    <HeardByBubble
                      heardBy={m.heardBy}
                      requiredKeys={requiredKeys}
                      repeaters={repeaters}
                      mode={requiredRepeaterMode}
                      open={openHeardBy.has(m.id)}
                      onToggle={() => toggleHeardBy(m.id)}
                      renderList={false}
                    />
                  )}
                  {reactEnabled && isReactableRow(m, selfPublicKey) && (
                    <button
                      type="button"
                      className={styles.reactButton}
                      data-testid="mc-react-button"
                      title={t('meshcore.reactions.react_button', 'React')}
                      aria-label={t('meshcore.reactions.react_button', 'React')}
                      onClick={() => setReactTarget(m)}
                    >
                      <UiIcon name="reaction" size={15} />
                    </button>
                  )}
                  {onReply && isChannel && !outgoing && (
                    <button
                      type="button"
                      className="mc-message-reply"
                      title={t('meshcore.reply', 'Reply (mentions sender, replies on this scope)')}
                      aria-label={t('meshcore.reply', 'Reply')}
                      onClick={() => handleReply(m)}
                    >
                      <UiIcon name="reply" size={15} />
                    </button>
                  )}
                  {canTranslate && translatableIdSet.has(m.id) && (
                    <button
                      type="button"
                      className="translate-button"
                      title={t('messages.translate', 'Translate')}
                      aria-label={t('messages.translate', 'Translate')}
                      onClick={() => { void translateMessage(m.id, m.text); }}
                    >
                      <UiIcon name="translate" size={15} />
                    </button>
                  )}
                  {onDeleteMessage && (
                    <button
                      type="button"
                      className="mc-message-delete"
                      title={t('meshcore.delete_message', 'Delete this message')}
                      aria-label={t('meshcore.delete_message', 'Delete this message')}
                      onClick={() => { void onDeleteMessage(m); }}
                    >
                      <UiIcon name="delete" size={15} />
                    </button>
                  )}
                </span>
              </div>
              <div className="mc-message-text">{renderMessageText(m.text, setTokenDetail, importTokenLabel)}</div>
              {!outgoing && typeof m.hopCount === 'number' && (
                <div className="mc-message-route" title={t('meshcore.route_tooltip', 'How this message reached you')}>
                  {m.hopCount === 0 ? (
                    <>
                      <UiIcon name="location" size={13} /> {t('meshcore.route_direct', 'direct')}
                      {/*
                        Signal quality for a directly-received message (#4504).
                        A direct message otherwise shows nothing but the word
                        "direct" — SNR/RSSI is the only thing left that says
                        anything about the link.

                        Shown ONLY for hopCount === 0 on purpose. On a relayed
                        message these values describe the hop from the LAST
                        repeater, not from the sender, so presenting them next to
                        the sender's name would misattribute the measurement.

                        RSSI renders only when present: MeshCore's message push
                        carries SNR but no RSSI (that lives on the separate
                        LogRxData OTA feed), so today this is SNR in practice and
                        RSSI lights up automatically if the field is ever filled.
                      */}
                      {typeof m.snr === 'number' && (
                        <> · <span
                          className="mc-message-signal"
                          title={t('meshcore.signal_tooltip', 'Signal quality of the direct link from the sender')}
                        >
                          {t('meshcore.snr_label', 'SNR')} {m.snr.toFixed(1)} dB
                          {typeof m.rssi === 'number' && (
                            <> · {t('meshcore.rssi_label', 'RSSI')} {m.rssi} dBm</>
                          )}
                        </span></>
                      )}
                    </>
                  ) : (
                    <><UiIcon name="route" size={13} /> {m.hopCount} {m.hopCount === 1 ? t('meshcore.hop', 'hop') : t('meshcore.hops', 'hops')}</>
                  )}
                  {m.hopCount !== 0 && m.routePath && (
                    <> · <button
                      type="button"
                      className="mc-route-chain-link"
                      title={t('meshcore.route_detail_tooltip', 'Show route details with repeater names')}
                      onClick={() => setRouteDetail(m)}
                    >
                      {m.routePath.split(',').filter(Boolean).map((hop, hopIndex, hops) => (
                        <React.Fragment key={`${hop}-${hopIndex}`}>
                          {hop}{hopIndex < hops.length - 1 && <> <UiIcon name="forward" size={12} /> </>}
                        </React.Fragment>
                      ))}
                    </button></>
                  )}
                </div>
              )}
              {/* Only render the scope row when the message actually carried a
                  scope/region — an unscoped message (scopeCode 0) or one with no
                  scope info shows nothing rather than a "no scope" badge (#3851 follow-up). */}
              {((m.scopeName != null && m.scopeName !== '') || (typeof m.scopeCode === 'number' && m.scopeCode !== 0)) && (
                <div
                  className="mc-message-scope"
                  title={t('meshcore.scope_tooltip', 'The region/scope this message was sent with')}
                >
                  <UiIcon name="encrypted" size={13} /> {m.scopeName
                    ? m.scopeName
                    : `#${(m.scopeCode ?? 0).toString(16).padStart(4, '0')}`}
                </div>
              )}
              {m.senderNameOverride && (
                <div
                  className="mc-message-scope"
                  data-testid="mc-sent-as"
                  title={t('meshcore.sent_as_tooltip', 'Sent through the API under this sender name, not the node name')}
                >
                  <UiIcon name="user" size={13} /> {t('meshcore.sent_as', 'Sent as {{name}}', { name: m.senderNameOverride })}
                </div>
              )}
              {/* #6239: the heard-by antenna renders on the header row above
                  (was a full line here); its list opens here, below the body
                  (#4173 review L13). Same gate as the antenna. */}
              {outgoing && !m.reactionEmoji && !!m.toPublicKey && m.messageType !== 'room_post' && openHeardBy.has(m.id) && (
                <HeardByList heardBy={m.heardBy} requiredKeys={requiredKeys} repeaters={repeaters} />
              )}
              {m.text && <LinkPreview text={m.text} />}
              {translatedMessages[m.id] && (
                <TranslatedMessage
                  state={translatedMessages[m.id] as TranslatedMessageState}
                  onDismiss={() => dismissTranslation(m.id)}
                  onRetry={canTranslate ? () => { void translateMessage(m.id, m.text); } : undefined}
                  onChangeTargetLang={canTranslate ? (newLang) => { void translateMessage(m.id, m.text, newLang); } : undefined}
                />
              )}
              {chipsByTarget.has(m.id) && <MeshCoreReactionChips
                chips={chipsByTarget.get(m.id) ?? []}
                onAdd={reactEnabled && isReactableRow(m, selfPublicKey) ? (emoji => handleReact(m, emoji)) : undefined}
              />}
              </div>
            </React.Fragment>
          );
        })}
      </div>
      {!hideComposer && (<>
      <div
        className="meshcore-send-bar message-input-container"
        title={disabled ? disabledReason : undefined}
      >
        <MessageComposeInput
          listId="meshcore-mention-list"
          textareaRef={inputRef}
          draftStore={draftStore}
          mentionCandidates={mentionCandidates}
          buildMentionInsertion={c => `@[${c.longName}] `}
          homoglyphEnabled={false}
          maxBytes={maxBytes}
          imageByteLimit={maxBytes}
          imageChannelDataSenderName={imageChannelDataSenderName}
          blockSendOverLimit
          sending={sending}
          allowNewlines={false}
          placeholder={t('meshcore.type_message', 'Type a message…')}
          disabled={!!disabled}
          disabledTitle={disabledReason}
          onSend={() => void handleSend()}
          sendAriaLabel={t('meshcore.send', 'Send')}
          insertMenuItems={insertMenuItems}
          actions={canTranslate ? (
            <button
              type="button"
              onClick={() => setTranslateModalOpen(true)}
              disabled={disabled}
              className="send-btn channel-action-btn"
              title={t('messages.translate', 'Translate message')}
              aria-label={t('messages.translate', 'Translate message')}
            >
              <UiIcon name="translate" size={16} />
            </button>
          ) : undefined}
        />
      </div>
      {translateModalOpen && (
        <TranslateModal
          isOpen={translateModalOpen}
          onClose={() => setTranslateModalOpen(false)}
          initialText={draftStore.get()}
          defaultTargetLanguage={translationSettings.defaultOutgoingLanguage}
          defaultSourceLanguage={translationSettings.defaultLanguage}
          maxBytes={maxBytes}
          onApply={(text) => draftStore.set(text)}
        />
      )}
      </>)}
      {contactShare && (
        <MeshCoreShareContactPicker
          isOpen={sharePickerOpen}
          contacts={contacts ?? []}
          selfPublicKey={contactShare.selfNode?.publicKey ?? selfPublicKey}
          onPick={(token) => {
            shareInsertRef.current?.(token);
            shareInsertRef.current = null;
            setSharePickerOpen(false);
          }}
          onClose={() => {
            shareInsertRef.current = null;
            setSharePickerOpen(false);
          }}
        />
      )}
      <MeshCoreContactTokenModal
        token={tokenDetail?.token ?? null}
        raw={tokenDetail?.raw ?? ''}
        onClose={() => setTokenDetail(null)}
        onImport={contactTokenImport?.onImport}
        canImport={contactTokenImport?.canImport ?? false}
        disabledReason={contactTokenImport?.disabledReason}
        selfPublicKey={selfPublicKey}
        knownName={tokenDetail ? nameForKey(tokenDetail.token.publicKey) : null}
      />
      {routeDetail && (
        <MeshCoreMessageRouteModal
          message={routeDetail}
          fromLabel={routeDetail.fromName ?? nameForKey(routeDetail.fromPublicKey) ?? `${routeDetail.fromPublicKey.substring(0, 8)}…`}
          contacts={contacts ?? []}
          sourceId={sourceId}
          onClose={() => setRouteDetail(null)}
        />
      )}
      <Modal
        isOpen={!!resendConfirm}
        onClose={() => { if (!resending) setResendConfirm(null); }}
        title={t('meshcore.resend.confirm_title', 'Resend message?')}
      >
        <p className={styles.confirmText}>
          {t(
            'meshcore.resend.confirm_body',
            'No repeater was heard relaying this message. Resending sends the same packet again; repeaters that already carried it drop the copy, so nobody sees it twice.',
          )}
        </p>
        {resendConfirm && (
          <blockquote className={styles.confirmQuote}>{resendConfirm.text}</blockquote>
        )}
        <p className={styles.confirmText}>
          {t('meshcore.resend.remaining', '{{count}} of {{max}} resends left for this message.', {
            count: Math.max(0, RESEND_MAX - (resendConfirm?.resendCount ?? 0)),
            max: RESEND_MAX,
          })}
        </p>
        <div className={styles.confirmActions}>
          <button
            type="button"
            className={styles.confirmButton}
            onClick={() => setResendConfirm(null)}
            disabled={resending}
          >
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="button"
            className={`${styles.confirmButton} ${styles.confirmPrimary}`}
            onClick={() => void confirmResend()}
            disabled={resending}
          >
            {resending ? t('meshcore.sending', 'Sending…') : t('meshcore.resend.confirm', 'Resend')}
          </button>
        </div>
      </Modal>
      {reactEnabled && (
        <EmojiPickerModal<MeshCoreMessage>
          message={reactTarget}
          customEmojis={reactionEmojiOptions(reactionEmojis)}
          isEmojiAllowed={isReactionEmoji}
          onSelectEmoji={(emoji, m) => { setReactTarget(null); handleReact(m, emoji); }}
          onClose={() => setReactTarget(null)}
        />
      )}
      {deliveryDetailsMsg && (
        <MessageDetailsModal
          protocol="meshcore"
          direction="sent"
          sourceId={sourceId ?? ''}
          message={deliveryDetailsMsg}
          onClose={() => setDeliveryDetailsMsg(null)}
        />
      )}
    </div>
  );
};
