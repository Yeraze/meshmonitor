/**
 * ReticulumDmsView — LXMF conversations + message pane for a Reticulum
 * source (#3960 Phase 2 WP5).
 *
 * Layout mirrors MeshCore's DM surface at a high level (conversation list on
 * the left, selected conversation's message stream + composer on the
 * right — `MeshCoreDirectMessagesView`/`MeshCoreMessageStream`) but is a
 * fresh, CSS-module-scoped implementation rather than a reuse of those
 * components: Reticulum conversations have no "contacts" concept (peers are
 * discovered purely from message history via `GET /messages`, WP4), no
 * unread-tracking store, and no route/heard-by metadata — porting the
 * MeshCore components wholesale would drag in machinery that doesn't apply
 * here. Ordering uses `messageOrder.ts` (this directory), the Reticulum
 * analog of MeshCore's `messageOrder.ts`.
 *
 * Direction is derived purely from the active peer hash, without needing
 * this source's own LXMF address: a conversation is always exactly two
 * parties, so `row.fromHash === activePeerHash` is inbound and
 * `row.toHash === activePeerHash` is outbound (see `ReticulumConversation`'s
 * doc in `types/reticulum.ts`).
 *
 * Attachments (`fields.fileAttachments`/`image`/`audio`) render as metadata
 * placeholders only (name/type/size) — the bridge never puts raw attachment
 * bytes on the wire (R3, `_sanitize_lxmf_fields`), and blob transfer is
 * deferred past Phase 2. Reply/thread/reaction markers render as small
 * badges derived from the DB columns (`replyToHash`/`threadHash`) and the
 * sanitized `fields` JSON (`reaction`).
 *
 * Compose is client-side optimistic (build spec §6): submitting shows a
 * local "sending" bubble immediately, before the `POST /messages` round
 * trip resolves. On success the temp bubble is dropped — the real row is
 * already in `messages` by then, appended by `useReticulum.sendMessage`.
 * On failure the temp bubble flips to a "failed" chip instead of
 * disappearing, so a rejected send stays visible. Once a real row exists,
 * further delivery-state transitions (sent/delivered/failed) arrive via the
 * `reticulum:delivery-state:updated` socket event the hook already
 * subscribes to — this view only ever renders `messages` as given.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useDismissOnOutside } from './useDismissOnOutside';
import { useTranslation } from 'react-i18next';
import type {
  ReticulumConversation,
  ReticulumDestinationRow,
  ReticulumIdentity,
  ReticulumMessageRow,
} from '../../types/reticulum';
import type { ReticulumSendFailure, SendReticulumMessageInput } from './hooks/useReticulum';
import {
  RETICULUM_DESTINATION_UNKNOWN,
  RETICULUM_RATE_LIMITED,
  isLxmfDeliveryDestination,
  isReticulumDestinationHash,
} from './reticulumDestinationTypes';
import { useSettings, useOptionalMuteSettings } from '../../contexts/SettingsContext';
import { useAuth } from '../../contexts/AuthContext';
import { MuteMenu, MutedName } from '../notifications/MuteMenu';
import { formatTimeOrDate } from '../../utils/datetime';
import { sanitizeReticulumName } from '../../utils/reticulumName';
import { UiIcon, type UiIconName } from '../icons';
import { ReticulumBlockDialog } from './ReticulumBlockDialog';
import styles from './ReticulumDmsView.module.css';
import protocolStripe from '../messages/ProtocolStripe.module.css';

export interface ReticulumDmsViewProps {
  sourceId: string;
  conversations: ReticulumConversation[];
  conversationsLoading?: boolean;
  activePeerHash: string | null;
  messages: ReticulumMessageRow[];
  messagesLoading?: boolean;
  hasMoreMessages?: boolean;
  /** This source's own LXMF identity — used only for the R5 backup note. */
  identity: ReticulumIdentity | null;
  /** Optional — resolves a peer hash to a friendly name from the
   *  destinations list (announce-derived `displayName`). Falls back to a
   *  truncated hash when omitted or when a peer has no destination record
   *  yet (e.g. it's only ever been seen via LXMF, never announced). */
  destinations?: ReticulumDestinationRow[];
  onSelectConversation: (peerHash: string) => void;
  onLoadMoreMessages: () => void;
  onSend: (input: SendReticulumMessageInput) => Promise<ReticulumMessageRow | null>;
  /** Shows the "New conversation" picker (#6710). The page passes it only
   *  when the viewer may send on this source. */
  canStartConversation?: boolean;
  /** The hook's last failed send — drives the "waiting for path" banner. */
  sendFailure?: ReticulumSendFailure | null;
  /** Permanently deletes a conversation's history (#6741). Resolves the
   *  deleted count, or `null` on failure. The page passes it, and
   *  {@link onHideConversation}, only when the viewer may change messages on
   *  this source; the per-row trash button shows only when both are given. */
  onDeleteConversation?: (peerHash: string) => Promise<number | null>;
  /** Removes a conversation from the list, keeping its messages (#6741). */
  onHideConversation?: (peerHash: string) => Promise<boolean>;
  /** Blocks a destination (#6743). The page passes it, and
   *  {@link onUnblockDestination}, only when the viewer may change messages
   *  on this source; the block/unblock controls show only then. */
  onBlockDestination?: (peerHash: string, opts: { deleteHistory: boolean }) => Promise<boolean>;
  onUnblockDestination?: (peerHash: string) => Promise<boolean>;
  /** Lowercase hashes of this source's blocked destinations (#6743). */
  blockedHashes?: ReadonlySet<string>;
}

/** Most matches the New-conversation picker lists at once. */
const PICKER_MAX_RESULTS = 20;

/** Local optimistic bubble shown between submit and the `POST /messages` response landing. */
interface PendingMessage {
  localId: string;
  content: string;
  createdAt: number;
  failed: boolean;
}

function truncateHash(hash: string, length = 12): string {
  return hash.length > length ? `${hash.substring(0, length)}…` : hash;
}

/** `fields` is stored as a JSON string (or null) — parse defensively, never throw on malformed data. */
function parseFields(fields: string | null): Record<string, unknown> | null {
  if (!fields) return null;
  try {
    const parsed: unknown = JSON.parse(fields);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

interface AttachmentMeta {
  name: string;
  type: string;
  size: number | null;
}

/** Best-effort size extraction from a sanitized field value — either the bridge's `{bytesLength}` placeholder (long payloads) or a hex-encoded short byte string (see `_sanitize_lxmf_fields`/`_jsonify_field_value`). */
function sizeOfSanitizedValue(value: unknown): number | null {
  if (value && typeof value === 'object' && 'bytesLength' in (value as Record<string, unknown>)) {
    const n = (value as Record<string, unknown>).bytesLength;
    return typeof n === 'number' ? n : null;
  }
  if (typeof value === 'string') return Math.floor(value.length / 2);
  return null;
}

/** Extracts attachment metadata placeholders from a parsed `fields` bag (`fileAttachments`/`image`/`audio` — see `_FIELD_NAMES` in the bridge). Never surfaces raw bytes — only name/type/size, per R3. */
function extractAttachments(fields: Record<string, unknown> | null): AttachmentMeta[] {
  if (!fields) return [];
  const out: AttachmentMeta[] = [];
  const fileAttachments = fields.fileAttachments;
  if (Array.isArray(fileAttachments)) {
    for (const entry of fileAttachments) {
      if (Array.isArray(entry) && entry.length >= 1) {
        const [name, payload] = entry;
        out.push({
          name: typeof name === 'string' && name.length > 0 ? name : 'file',
          type: 'file',
          size: sizeOfSanitizedValue(payload),
        });
      }
    }
  }
  for (const [key, type] of [['image', 'image'], ['audio', 'audio']] as const) {
    const value = fields[key];
    if (value === undefined) continue;
    const payload = Array.isArray(value) ? value[value.length - 1] : value;
    out.push({ name: type, type, size: sizeOfSanitizedValue(payload) });
  }
  return out;
}

function formatBytes(size: number | null): string {
  if (size === null) return '';
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

/** Delivery-state -> {icon, labelKey, fallback} for the chip shown on outgoing messages. */
function deliveryChipFor(state: ReticulumMessageRow['state']): { icon: UiIconName; labelKey: string; fallback: string } {
  switch (state) {
    case 'delivered':
      return { icon: 'checkAll', labelKey: 'reticulum.dms.delivered', fallback: 'Delivered' };
    case 'sent':
      return { icon: 'check', labelKey: 'reticulum.dms.sent', fallback: 'Sent' };
    case 'failed':
      return { icon: 'error', labelKey: 'reticulum.dms.failed', fallback: 'Failed' };
    default:
      return { icon: 'time', labelKey: 'reticulum.dms.sending', fallback: 'Sending…' };
  }
}

export const ReticulumDmsView: React.FC<ReticulumDmsViewProps> = ({
  sourceId,
  conversations,
  conversationsLoading,
  activePeerHash,
  messages,
  messagesLoading,
  hasMoreMessages,
  identity,
  destinations,
  onSelectConversation,
  onLoadMoreMessages,
  onSend,
  canStartConversation = false,
  sendFailure = null,
  onDeleteConversation,
  onHideConversation,
  onBlockDestination,
  onUnblockDestination,
  blockedHashes,
}) => {
  const { t } = useTranslation();
  const { timeFormat, dateFormat } = useSettings();
  const mute = useOptionalMuteSettings();
  const { authStatus } = useAuth();
  // Mute keys are the lowercased peer hash, matching the server's muteKey (#6341).
  const canMute = !!mute && authStatus?.authenticated === true;

  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const pickerToggleRef = useRef<HTMLButtonElement>(null);
  // Same dismissal as the Destinations type menu: outside press or Escape.
  const closePicker = useCallback(() => setPickerOpen(false), []);
  useDismissOnOutside(pickerOpen, [pickerRef, pickerToggleRef], closePicker);
  const [pickerQuery, setPickerQuery] = useState('');
  // #6741: the conversation the remove/delete dialog is open for.
  const [removalTarget, setRemovalTarget] = useState<ReticulumConversation | null>(null);
  const [removing, setRemoving] = useState(false);
  const canRemoveConversations = !!onDeleteConversation && !!onHideConversation;
  // #6743: the destination the block dialog is open for.
  const [blockTarget, setBlockTarget] = useState<string | null>(null);
  const canBlock = !!onBlockDestination && !!onUnblockDestination;
  const isBlocked = (hash: string): boolean => !!blockedHashes?.has(hash.toLowerCase());

  // Switching conversations drops any leftover optimistic bubbles from the
  // previously-active peer — they belong to a different message list now.
  useEffect(() => {
    setPending([]);
  }, [activePeerHash]);

  const nameByHash = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of destinations ?? []) {
      // Announce names are peer-controlled: strip bidi/zero-width/control chars.
      const name = sanitizeReticulumName(d.displayName);
      if (name) map.set(d.destinationHash, name);
    }
    return map;
  }, [destinations]);

  const nameFor = (hash: string): string => nameByHash.get(hash) ?? truncateHash(hash);

  // #6710: a peer opened from Destinations or the picker has no
  // conversation row until its first message. Show a stand-in entry so the
  // sidebar matches the open pane; the real row replaces it after a send.
  const activeIsNew = !!activePeerHash && !conversations.some(c => c.peerHash === activePeerHash);
  // Never announced to this source and never messaged: the bridge has no
  // identity for it, so a send has to wait for a path.
  const activeIsUnknown = activeIsNew
    && !(destinations ?? []).some(d => d.destinationHash === activePeerHash);
  const failureForActive = !!activePeerHash && sendFailure?.peerHash === activePeerHash ? sendFailure : null;
  const waitingForPath = failureForActive?.code === RETICULUM_DESTINATION_UNKNOWN;
  const rateLimited = failureForActive?.code === RETICULUM_RATE_LIMITED;

  const lxmfDestinations = useMemo(
    () => (destinations ?? []).filter(isLxmfDeliveryDestination),
    [destinations],
  );

  const pickerTrimmed = pickerQuery.trim();
  const pickerMatches = useMemo(() => {
    const q = pickerTrimmed.toLowerCase();
    const matches = q
      ? lxmfDestinations.filter(d => (
        d.destinationHash.toLowerCase().includes(q) ||
        (sanitizeReticulumName(d.displayName) ?? '').toLowerCase().includes(q)
      ))
      : lxmfDestinations;
    return matches.slice(0, PICKER_MAX_RESULTS);
  }, [lxmfDestinations, pickerTrimmed]);
  // A pasted 32-hex hash is accepted even when this source never heard it.
  const pastedHash = isReticulumDestinationHash(pickerTrimmed) ? pickerTrimmed.toLowerCase() : null;
  const pastedHashListed = !!pastedHash && pickerMatches.some(d => d.destinationHash.toLowerCase() === pastedHash);

  const startConversation = (hash: string) => {
    setPickerOpen(false);
    setPickerQuery('');
    onSelectConversation(hash);
  };

  const handleSend = async () => {
    const content = draft.trim();
    if (!content || !activePeerHash || sending) return;
    const localId = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setPending(prev => [...prev, { localId, content, createdAt: Date.now(), failed: false }]);
    setDraft('');
    setSending(true);
    try {
      const row = await onSend({ to: activePeerHash, content });
      setPending(prev => (
        row
          ? prev.filter(p => p.localId !== localId)
          : prev.map(p => (p.localId === localId ? { ...p, failed: true } : p))
      ));
    } finally {
      setSending(false);
    }
  };

  const closeRemovalDialog = useCallback(() => {
    if (!removing) setRemovalTarget(null);
  }, [removing]);

  const handleRemoval = async (mode: 'hide' | 'delete') => {
    if (!removalTarget || removing) return;
    const peerHash = removalTarget.peerHash;
    setRemoving(true);
    try {
      const done = mode === 'hide'
        ? await onHideConversation?.(peerHash)
        : (await onDeleteConversation?.(peerHash)) !== null;
      if (done) setRemovalTarget(null);
    } finally {
      setRemoving(false);
    }
  };

  const handleComposeKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className={styles.view} data-testid="reticulum-dms-view" data-source-id={sourceId}>
      {removalTarget && (
        <div
          className={styles.confirmBackdrop}
          onClick={e => { if (e.target === e.currentTarget) closeRemovalDialog(); }}
          onKeyDown={e => { if (e.key === 'Escape') closeRemovalDialog(); }}
        >
          <div
            className={styles.confirmDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="reticulum-dms-remove-title"
            data-testid="reticulum-dms-remove-dialog"
          >
            <h3 id="reticulum-dms-remove-title" className={styles.confirmTitle}>
              {t('reticulum.dms.remove_title', 'Remove conversation with {{peer}}?', { peer: nameFor(removalTarget.peerHash) })}
            </h3>
            <p className={styles.confirmText}>
              {t('reticulum.dms.remove_hide_help', 'Remove from list keeps the messages. The conversation comes back when a new message arrives or you send one.')}
            </p>
            <p className={styles.confirmText}>
              {t('reticulum.dms.remove_delete_help', 'Delete history permanently deletes {{count}} messages with {{peer}} for every user of this source.', {
                count: removalTarget.messageCount,
                peer: nameFor(removalTarget.peerHash),
              })}
            </p>
            <div className={styles.confirmActions}>
              <button
                type="button"
                className={styles.confirmButton}
                onClick={closeRemovalDialog}
                disabled={removing}
                autoFocus
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                className={styles.confirmButton}
                onClick={() => void handleRemoval('hide')}
                disabled={removing}
              >
                {t('reticulum.dms.remove_hide', 'Remove from list')}
              </button>
              <button
                type="button"
                className={`${styles.confirmButton} ${styles.confirmButtonDanger}`}
                onClick={() => void handleRemoval('delete')}
                disabled={removing}
              >
                {t('reticulum.dms.remove_delete', 'Delete history ({{count}})', { count: removalTarget.messageCount })}
              </button>
            </div>
          </div>
        </div>
      )}
      {blockTarget && onBlockDestination && (
        <ReticulumBlockDialog
          peerName={nameFor(blockTarget)}
          onConfirm={opts => onBlockDestination(blockTarget, opts)}
          onClose={() => setBlockTarget(null)}
        />
      )}
      <aside className={styles.sidebar} data-testid="reticulum-dms-conversations">
        <div className={styles.sidebarHeader}>
          <UiIcon name="messages" size={15} />
          <span>{t('reticulum.dms.conversations', 'Conversations')}</span>
          {canStartConversation && (
            <button
              type="button"
              ref={pickerToggleRef}
              className={styles.newConversationBtn}
              onClick={() => setPickerOpen(o => !o)}
              aria-expanded={pickerOpen}
              title={t('reticulum.dms.new_conversation', 'New conversation')}
              aria-label={t('reticulum.dms.new_conversation', 'New conversation')}
            >
              <UiIcon name="plus" size={15} />
            </button>
          )}
        </div>
        {canStartConversation && pickerOpen && (
          <div className={styles.picker} data-testid="reticulum-dms-picker" ref={pickerRef}>
            <input
              type="text"
              className={styles.pickerInput}
              value={pickerQuery}
              onChange={e => setPickerQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') setPickerOpen(false);
                if (e.key === 'Enter' && pastedHash) startConversation(pastedHash);
              }}
              placeholder={t('reticulum.dms.picker_placeholder', 'Search by name or paste a destination hash')}
              aria-label={t('reticulum.dms.picker_placeholder', 'Search by name or paste a destination hash')}
              autoFocus
            />
            <ul className={styles.pickerList}>
              {pastedHash && !pastedHashListed && (
                <li>
                  <button type="button" className={styles.pickerItem} onClick={() => startConversation(pastedHash)}>
                    <span className={styles.peerName}>{truncateHash(pastedHash, 20)}</span>
                    <span className={styles.conversationPreview}>
                      {t('reticulum.dms.picker_unknown_hash', 'Not heard by this source yet. A send waits for a path.')}
                    </span>
                  </button>
                </li>
              )}
              {pickerMatches.map(d => (
                <li key={d.destinationHash}>
                  <button
                    type="button"
                    className={styles.pickerItem}
                    onClick={() => startConversation(d.destinationHash)}
                    title={d.destinationHash}
                  >
                    <span className={styles.peerName}>{nameFor(d.destinationHash)}</span>
                    <span className={styles.conversationPreview}>{truncateHash(d.destinationHash, 20)}</span>
                  </button>
                </li>
              ))}
              {pickerMatches.length === 0 && !pastedHash && (
                <li className={styles.pickerEmpty}>
                  {t('reticulum.dms.picker_no_match', 'No LXMF destinations match. Paste a 32-character hex hash to message any peer.')}
                </li>
              )}
            </ul>
          </div>
        )}
        {activeIsNew && activePeerHash && (
          <ul className={styles.conversationList} data-testid="reticulum-dms-new-conversation">
            <li>
              <div
                className={`${styles.conversationItem} ${styles.conversationItemActive}`}
                title={activePeerHash}
              >
                <span className={styles.peerName}>{nameFor(activePeerHash)}</span>
                <span className={styles.conversationPreview}>
                  {t('reticulum.dms.new_conversation', 'New conversation')}
                </span>
              </div>
            </li>
          </ul>
        )}
        {conversations.length === 0 ? (
          !activeIsNew && (
          <div className={styles.emptyState} data-testid="reticulum-dms-empty">
            {conversationsLoading
              ? t('reticulum.dms.loading', 'Loading…')
              : t('reticulum.dms.no_conversations', 'No conversations yet.')}
          </div>
          )
        ) : (
          <ul className={styles.conversationList}>
            {conversations.map(c => {
              const active = c.peerHash === activePeerHash;
              return (
                <li
                  key={c.peerHash}
                  className={[
                    canRemoveConversations || canBlock ? styles.conversationRow : '',
                    canRemoveConversations && canBlock ? styles.conversationRowTwoActions : '',
                  ].filter(Boolean).join(' ') || undefined}
                >
                  <button
                    type="button"
                    className={`${styles.conversationItem} ${active ? styles.conversationItemActive : ''}`}
                    onClick={() => onSelectConversation(c.peerHash)}
                    title={c.peerHash}
                  >
                    <span className={styles.peerName}>
                      <MutedName muted={!!mute?.isDMMuted(c.peerHash.toLowerCase())}>{nameFor(c.peerHash)}</MutedName>
                    </span>
                    <span className={styles.conversationPreview}>{c.lastMessage.content ?? ''}</span>
                    <span className={styles.conversationMeta}>
                      {formatTimeOrDate(new Date(c.lastMessage.timestamp), timeFormat, dateFormat)}
                    </span>
                  </button>
                  {canRemoveConversations && (
                    <button
                      type="button"
                      className={styles.removeConversationBtn}
                      onClick={() => setRemovalTarget(c)}
                      title={t('reticulum.dms.remove_conversation', 'Remove conversation')}
                      aria-label={t('reticulum.dms.remove_conversation_named', 'Remove conversation with {{peer}}', { peer: nameFor(c.peerHash) })}
                      data-testid="reticulum-dms-remove-conversation"
                    >
                      <UiIcon name="delete" size={14} />
                    </button>
                  )}
                  {canBlock && (
                    <button
                      type="button"
                      className={`${styles.removeConversationBtn} ${canRemoveConversations ? styles.blockConversationBtn : ''}`}
                      onClick={() => setBlockTarget(c.peerHash)}
                      title={t('reticulum.block.action', 'Block')}
                      aria-label={t('reticulum.block.action_named', 'Block {{peer}}', { peer: nameFor(c.peerHash) })}
                      data-testid="reticulum-dms-block-conversation"
                    >
                      <UiIcon name="blocked" size={14} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      <section className={styles.mainPane}>
        {!activePeerHash ? (
          <div className={styles.emptyState} data-testid="reticulum-dms-no-selection">
            {t('reticulum.dms.select_conversation', 'Select a conversation to view messages.')}
          </div>
        ) : (
          <>
            <header className={styles.mainHeader}>
              <span className={styles.peerName}>{nameFor(activePeerHash)}</span>
              <span className={styles.peerHashFull} title={activePeerHash}>{truncateHash(activePeerHash, 20)}</span>
              {canMute && mute && (
                <MuteMenu
                  muted={mute.isDMMuted(activePeerHash.toLowerCase())}
                  onMute={(until) => mute.muteDM(activePeerHash.toLowerCase(), until)}
                  onUnmute={() => mute.unmuteDM(activePeerHash.toLowerCase())}
                />
              )}
              {canBlock && (
                isBlocked(activePeerHash) ? (
                  <button
                    type="button"
                    className={styles.headerAction}
                    onClick={() => void onUnblockDestination?.(activePeerHash)}
                    data-testid="reticulum-dms-unblock"
                  >
                    <UiIcon name="blocked" size={13} />
                    {t('reticulum.block.unblock', 'Unblock')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.headerAction}
                    onClick={() => setBlockTarget(activePeerHash)}
                    data-testid="reticulum-dms-block"
                  >
                    <UiIcon name="blocked" size={13} />
                    {t('reticulum.block.action', 'Block')}
                  </button>
                )
              )}
            </header>
            {canBlock && isBlocked(activePeerHash) && (
              <div className={`${styles.noteBanner} ${styles.warningBanner}`} role="status" data-testid="reticulum-dms-blocked-banner">
                <UiIcon name="blocked" size={13} />
                <span>{t('reticulum.block.banner', 'This destination is blocked. Its new messages are dropped.')}</span>
              </div>
            )}

            {rateLimited && (
              <div className={`${styles.noteBanner} ${styles.warningBanner}`} role="status" data-testid="reticulum-dms-rate-limited">
                <UiIcon name="alert" size={13} />
                <span>
                  {t('reticulum.dms.rate_limited', 'Too many messages sent. Wait {{seconds}} s, then try again.', {
                    seconds: failureForActive?.retryAfterSeconds ?? 60,
                  })}
                </span>
              </div>
            )}
            {waitingForPath ? (
              <div className={`${styles.noteBanner} ${styles.warningBanner}`} role="status" data-testid="reticulum-dms-waiting-for-path">
                <UiIcon name="alert" size={13} />
                <span>
                  {t(
                    'reticulum.dms.waiting_for_path',
                    'Destination unknown, waiting for a path. This source asked the network for a path; try again once the destination announces.',
                  )}
                </span>
              </div>
            ) : activeIsUnknown && (
              <div className={styles.noteBanner} role="status" data-testid="reticulum-dms-unknown-destination">
                <UiIcon name="info" size={13} />
                <span>
                  {t(
                    'reticulum.dms.unknown_destination',
                    'Destination unknown: this source has not heard an announce from it. The first send asks the network for a path and fails if none arrives within a few seconds.',
                  )}
                </span>
              </div>
            )}

            {identity?.destinationHash && (
              <div className={styles.noteBanner} data-testid="reticulum-dms-identity-note">
                <UiIcon name="key" size={13} />
                <span>
                  {t(
                    'reticulum.dms.identity_backup_note',
                    "This source's LXMF identity lives on the bridge volume — back it up; a fresh bridge without it gets a new address.",
                  )}
                </span>
              </div>
            )}

            <div className={styles.messageList} data-testid="reticulum-dms-messages">
              {hasMoreMessages && (
                <button
                  type="button"
                  className={styles.loadMoreButton}
                  onClick={onLoadMoreMessages}
                  disabled={messagesLoading}
                >
                  {messagesLoading
                    ? t('reticulum.dms.loading', 'Loading…')
                    : t('reticulum.dms.load_older', 'Load older messages')}
                </button>
              )}

              {messages.length === 0 && pending.length === 0 && (
                <div className={styles.emptyState} data-testid="reticulum-dms-no-messages">
                  {messagesLoading
                    ? t('reticulum.dms.loading', 'Loading…')
                    : t('reticulum.dms.no_messages', 'No messages in this conversation yet.')}
                </div>
              )}

              {messages.map(m => {
                const outgoing = m.toHash === activePeerHash;
                const fields = parseFields(m.fields);
                const attachments = extractAttachments(fields);
                const reaction = fields && typeof fields.reaction === 'string' ? fields.reaction : null;
                const chip = deliveryChipFor(m.state);
                return (
                  <div
                    key={m.id}
                    className={`${styles.messageRow} ${outgoing ? styles.messageRowOutgoing : ''}`}
                    data-testid="reticulum-dms-message"
                    data-message-id={m.id}
                  >
                    <div className={`${styles.bubble} ${protocolStripe.stripe}`} data-protocol="reticulum">
                      {(m.replyToHash || m.threadHash) && (
                        <div className={styles.badgeRow}>
                          {m.replyToHash && (
                            <span className={styles.badge} title={m.replyToHash}>
                              <UiIcon name="reply" size={11} /> {t('reticulum.dms.reply_badge', 'Reply')}
                            </span>
                          )}
                          {m.threadHash && (
                            <span className={styles.badge} title={m.threadHash}>
                              <UiIcon name="link" size={11} /> {t('reticulum.dms.thread_badge', 'Thread')}
                            </span>
                          )}
                        </div>
                      )}
                      {m.title && <div className={styles.messageTitle}>{m.title}</div>}
                      <div className={styles.messageContent}>{m.content}</div>
                      {attachments.length > 0 && (
                        <div className={styles.attachments}>
                          {attachments.map((a, idx) => (
                            <span key={`${m.id}-att-${idx}`} className={styles.attachment}>
                              <UiIcon name="file" size={12} />
                              {a.name}
                              {a.size !== null && ` (${formatBytes(a.size)})`}
                            </span>
                          ))}
                        </div>
                      )}
                      {reaction && (
                        <div className={styles.reaction}>
                          <UiIcon name="reaction" size={12} /> {reaction}
                        </div>
                      )}
                      <div className={styles.messageMeta}>
                        <span>{formatTimeOrDate(new Date(m.timestamp), timeFormat, dateFormat)}</span>
                        {outgoing && (
                          <span
                            className={styles.deliveryChip}
                            title={t(chip.labelKey, chip.fallback)}
                            data-testid="reticulum-dms-delivery-chip"
                            data-state={m.state}
                          >
                            <UiIcon name={chip.icon} size={12} />
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {pending.map(p => (
                <div key={p.localId} className={`${styles.messageRow} ${styles.messageRowOutgoing}`} data-testid="reticulum-dms-pending-message">
                  <div className={`${styles.bubble} ${styles.bubblePending} ${protocolStripe.stripe}`} data-protocol="reticulum">
                    <div className={styles.messageContent}>{p.content}</div>
                    <div className={styles.messageMeta}>
                      <span
                        className={styles.deliveryChip}
                        data-testid="reticulum-dms-delivery-chip"
                        data-state={p.failed ? 'failed' : 'sending'}
                        title={p.failed ? t('reticulum.dms.failed', 'Failed') : t('reticulum.dms.sending', 'Sending…')}
                      >
                        <UiIcon name={p.failed ? 'error' : 'time'} size={12} />
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className={styles.composeBar}>
              <textarea
                className={styles.composeInput}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={handleComposeKeyDown}
                placeholder={t('reticulum.dms.compose_placeholder', 'Type a message…')}
                aria-label={t('reticulum.dms.compose_placeholder', 'Type a message…')}
                autoCapitalize="sentences"
                rows={2}
              />
              <button
                type="button"
                className={styles.sendButton}
                onClick={() => void handleSend()}
                disabled={!draft.trim() || sending}
                aria-label={t('reticulum.dms.send', 'Send')}
              >
                <UiIcon name="send" size={16} />
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
};

export default ReticulumDmsView;
