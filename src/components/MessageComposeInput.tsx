import React, { lazy, ReactNode, RefObject, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useComposeDraftStore, type ComposeDraftStore } from '../contexts/composeDraftStore';
import { useAutoResizeTextarea } from '../hooks/useAutoResizeTextarea';
import { useMentionAutocomplete } from '../hooks/useMentionAutocomplete';
import MentionAutocomplete from './mentions/MentionAutocomplete';
import { MessageEmojiButton } from './MessageEmojiButton';
import ComposeInsertMenu from './ComposeInsertMenu';
import ComposerImagePreview from './ComposerImagePreview';
import { detectComposerPicture } from '../utils/composerPicture';
import type { ComposeInsertMenuItem } from './composeInsertMenuTypes';
import { insertIntoTextarea } from '../utils/insertAtCaret';
import { UiIcon } from './icons';
import { getUtf8ByteLength, formatByteCount } from '../utils/text';
import { mcoImageBudget, measureMcoMessage } from '../utils/mcoImage/imageBudget';
import { applyHomoglyphOptimization } from '../utils/homoglyph';
import type { MentionCandidate } from '../utils/mentions';
import { useCanSavePreferences } from '../workspace/prefs/useCanSavePreferences';
import QuickMessageChips from './quickMessages/QuickMessageChips';
import styles from './MessageComposeInput.module.css';

// The image dialog (and the encoder behind it) loads on first use only, so the
// main chunk gains the menu entry and this loader, nothing more (#6586).
const McoImageComposeDialog = lazy(() => import('./McoImage/compose/McoImageComposeDialog'));
const QuickMessagesDialog = lazy(() => import('./quickMessages/QuickMessagesDialog'));

interface MessageComposeInputProps {
  /** id for the mention suggestion list (unique per composer). */
  listId: string;
  /** The textarea element, for auto-resize, mentions and the emoji picker. */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Ref to attach to the textarea; defaults to `textareaRef`. */
  inputRef?: React.Ref<HTMLTextAreaElement>;
  mentionCandidates: readonly MentionCandidate[];
  homoglyphEnabled: boolean;
  placeholder: string;
  disabled: boolean;
  /** Title for the textarea and send button while disabled. */
  disabledTitle?: string;
  onFocus?: React.FocusEventHandler<HTMLTextAreaElement>;
  onSend: () => void;
  /** Buttons rendered between the emoji button and the send button. */
  actions?: ReactNode;
  sendAriaLabel?: string;
  /** Draft store to bind to. Default: the compose-draft context store. */
  draftStore?: ComposeDraftStore;
  /** Byte budget shown by the counter. Default 200 (one Meshtastic packet). */
  maxBytes?: number;
  /** Block sending (button and Enter) while the draft is over `maxBytes`. */
  blockSendOverLimit?: boolean;
  /** Text a picked mention inserts. Default: the hook's `@!id` token. */
  buildMentionInsertion?: (candidate: MentionCandidate) => string;
  /** A send is in flight: disables the textarea and send, sets aria-busy. */
  sending?: boolean;
  /** Default true. False: Shift+Enter adds no newline; pasted newlines become spaces. */
  allowNewlines?: boolean;
  /** Default true. False: no byte counter (a protocol with no per-message byte budget, LXMF). */
  showByteCounter?: boolean;
  /**
   * Extra entries for the + menu between the compose box and Send (#6370).
   * A signed-in user also gets "Quick messages" (#6930). No entries at all:
   * no + button. Inserted text counts toward `maxBytes` like typing.
   */
  insertMenuItems?: readonly ComposeInsertMenuItem[];
  /**
   * Byte limit of this conversation. Set: the + menu gains "Insert image",
   * which opens the MCOimg dialog and, on choose, REPLACES the draft with the
   * image text (an image must be the whole message). Unset: no entry (#6586).
   */
  imageByteLimit?: number;
  /**
   * Set when a picture here leaves as MeshCore group data: the node name in
   * its envelope. A one-picture draft is then counted as group data against
   * 165 bytes, here and in the image dialog (#6680).
   */
  imageChannelDataSenderName?: string;
  /**
   * The channel's display name, so it can have quick messages of its own
   * (#6955). Unset in a direct message or room: the shared list.
   */
  quickMessageChannel?: string;
}

/**
 * The text box, byte counter, emoji button and send button of a message
 * composer. It is the only component that subscribes to the compose draft,
 * so a keystroke re-renders this and nothing else — not the conversation,
 * not the node list, not App (see composeDraftStore).
 */
const MessageComposeInput: React.FC<MessageComposeInputProps> = ({
  listId,
  textareaRef,
  inputRef,
  mentionCandidates,
  homoglyphEnabled,
  placeholder,
  disabled,
  disabledTitle,
  onFocus,
  onSend,
  actions,
  sendAriaLabel,
  draftStore,
  maxBytes,
  blockSendOverLimit = false,
  buildMentionInsertion,
  sending = false,
  allowNewlines = true,
  showByteCounter = true,
  insertMenuItems,
  imageByteLimit,
  imageChannelDataSenderName,
  quickMessageChannel,
}) => {
  const { t } = useTranslation();
  const overLimitHintId = useId();
  const contextStore = useComposeDraftStore();
  const store = draftStore ?? contextStore;
  const draft = useSyncExternalStore(store.subscribe, store.get, store.get);
  const setDraft = store.set;
  // Reads the store at call time: a + menu entry may hold this across a
  // picker dialog while the user keeps typing.
  const insertText = useCallback(
    (text: string) => insertIntoTextarea(textareaRef.current, store.get, store.set, text, { pad: true }),
    [textareaRef, store],
  );

  // #6700: a draft that is one picture shows the picture, not the raw text,
  // but only when it became a picture without typing: the picture composer,
  // a paste or drop, or a draft set from outside while the box is not
  // focused. Typing keeps text mode, or "2:ok" (valid SPIP) would hide the
  // box mid-word and drop the next key. Text mode also follows Edit text,
  // and resets when the draft empties (sent, removed, cleared).
  const picture = useMemo(() => detectComposerPicture(draft), [draft]);
  const [textMode, setTextMode] = useState(false);
  if (textMode && draft.trim() === '') setTextMode(false);
  // The last value the text box itself produced; any other draft change
  // came from outside (picture composer, emoji, a prefilled draft).
  const typedDraft = useRef(draft);
  useEffect(() => {
    if (draft === typedDraft.current) return;
    typedDraft.current = draft;
    if (textareaRef.current !== document.activeElement) setTextMode(false);
  }, [draft, textareaRef]);
  const showPreview = picture !== null && !textMode;
  const focusAfterRender = useRef(false);
  useEffect(() => {
    if (!focusAfterRender.current || showPreview) return;
    focusAfterRender.current = false;
    textareaRef.current?.focus();
  });
  const editPictureText = useCallback(() => {
    setTextMode(true);
    focusAfterRender.current = true;
  }, []);
  const removePicture = useCallback(() => {
    store.set('');
    setTextMode(false);
    focusAfterRender.current = true;
  }, [store]);

  const [imageOpen, setImageOpen] = useState(false);
  const closeImage = useCallback(() => setImageOpen(false), []);
  const chooseImage = useCallback(
    (text: string) => {
      store.set(text);
      setTextMode(false);
      setImageOpen(false);
      textareaRef.current?.focus();
    },
    [store, textareaRef],
  );
  // #6930: quick messages live in the user's preferences, which only a
  // signed-in user has. Picking one fills the box; sending stays a second step.
  const quickMessages = useCanSavePreferences();
  const [quickOpen, setQuickOpen] = useState(false);
  const closeQuick = useCallback(() => setQuickOpen(false), []);
  const pickQuick = useCallback(
    (text: string) => {
      setQuickOpen(false);
      insertText(allowNewlines ? text : text.replace(/\r?\n/g, ' '));
    },
    [insertText, allowNewlines],
  );
  useAutoResizeTextarea(textareaRef, draft);

  // #5276: `@` mention autocomplete over the nodes this source knows.
  const mentions = useMentionAutocomplete({
    value: draft,
    onChange: setDraft,
    textareaRef,
    candidates: mentionCandidates,
    buildInsertion: buildMentionInsertion,
  });

  // Memoize byte count to avoid redundant homoglyph optimization on each render
  const textByteLen = useMemo(() => {
    const message = homoglyphEnabled ? applyHomoglyphOptimization(draft) : draft;
    return getUtf8ByteLength(message);
  }, [draft, homoglyphEnabled]);
  // A draft that is one picture bound for MeshCore channel data counts the
  // group-data payload against 165 bytes, like the image dialog (#6680).
  const pictureMeasure = useMemo(
    () =>
      imageChannelDataSenderName !== undefined && maxBytes !== undefined
        ? measureMcoMessage(draft, mcoImageBudget(maxBytes, imageChannelDataSenderName))
        : null,
    [draft, maxBytes, imageChannelDataSenderName],
  );
  const asData = pictureMeasure?.channelData === true;
  const byteLen = asData ? (pictureMeasure as { bytes: number }).bytes : textByteLen;
  const countLimit = asData ? (pictureMeasure as { limit: number }).limit : maxBytes;
  const byteCountDisplay = useMemo(
    () => (countLimit === undefined ? formatByteCount(byteLen) : formatByteCount(byteLen, countLimit)),
    [byteLen, countLimit]
  );
  const overLimit = blockSendOverLimit && countLimit !== undefined && byteLen > countLimit;
  const inputDisabled = disabled || sending;
  const menuItems = useMemo<readonly ComposeInsertMenuItem[]>(() => {
    const base = [...(insertMenuItems ?? [])];
    if (quickMessages) {
      base.unshift({
        id: 'quick-messages',
        label: t('messages.quick_messages', 'Quick messages'),
        icon: 'messages',
        // A picture must be the whole message, so nothing goes in beside one.
        disabled: inputDisabled || showPreview,
        disabledReason: inputDisabled ? disabledTitle : undefined,
        onSelect: () => setQuickOpen(true),
      });
    }
    if (imageByteLimit === undefined) return base;
    return [
      ...base,
      {
        id: 'insert-image',
        label: t('messages.insert_image', 'Insert image'),
        icon: 'image',
        // The + button itself is disabled with the composer; this keeps the
        // entry honest if the menu was already open.
        disabled: inputDisabled,
        disabledReason: disabledTitle,
        onSelect: () => setImageOpen(true),
      },
    ];
  }, [insertMenuItems, quickMessages, showPreview, imageByteLimit, inputDisabled, disabledTitle, t]);

  // Say why Send is off while the draft is over the limit, not just a red
  // counter (#4173 review L24).
  const overLimitHint = overLimit
    ? t('messages.over_limit_hint', 'Too long to send: remove {{count}} bytes', { count: byteLen - (countLimit ?? 0) })
    : undefined;
  const title = disabled ? disabledTitle : overLimitHint;

  return (
    <>
      {quickMessages && <QuickMessageChips channel={quickMessageChannel} disabled={inputDisabled || showPreview} onPick={pickQuick} />}
      <div className="input-with-counter" style={{ position: 'relative' }}>
        <MentionAutocomplete
          id={listId}
          candidates={mentions.suggestions}
          activeIndex={mentions.activeIndex}
          onHover={mentions.setActiveIndex}
          onSelect={mentions.select}
        />
        {showPreview && picture && (
          <ComposerImagePreview
            picture={picture}
            onEdit={editPictureText}
            onRemove={removePicture}
            disabled={inputDisabled}
          />
        )}
        {/* Stays mounted (hidden) under a preview so textareaRef holds for
            callers that set the caret, the emoji picker and mentions. */}
        <textarea
          hidden={showPreview}
          ref={inputRef ?? textareaRef}
          value={draft}
          onChange={e => {
            const value = allowNewlines ? e.target.value : e.target.value.replace(/\r?\n/g, ' ');
            const inputType = (e.nativeEvent as InputEvent).inputType;
            setTextMode(inputType !== 'insertFromPaste' && inputType !== 'insertFromDrop');
            typedDraft.current = value;
            setDraft(value);
            mentions.handleChange(value, e.target.selectionStart);
          }}
          onSelect={e => mentions.syncFromCaret(
            e.currentTarget.value,
            e.currentTarget.selectionStart
          )}
          onBlur={mentions.close}
          role="combobox"
          aria-expanded={mentions.isOpen}
          aria-controls={mentions.isOpen ? listId : undefined}
          aria-activedescendant={mentions.activeDescendantId(listId)}
          aria-autocomplete="list"
          onFocus={onFocus}
          placeholder={placeholder}
          className="message-input"
          rows={1}
          // #6629: with no autofill hints iOS Safari guessed this was a
          // contact field and offered the user's first name in the
          // QuickType bar instead of predictions; tapping it replaced the
          // whole draft. Opt out of AutoFill and ask for normal typing aids.
          name="message"
          autoComplete="off"
          autoCorrect="on"
          spellCheck
          enterKeyHint="send"
          autoCapitalize="sentences"
          disabled={inputDisabled}
          aria-busy={sending || undefined}
          title={title}
          onKeyDown={e => {
            // An open suggestion list claims Enter/Tab/arrows first, or
            // picking a node would send instead.
            if (mentions.handleKeyDown(e)) return;
            if (!allowNewlines && e.key === 'Enter' && e.shiftKey) {
              e.preventDefault();
              return;
            }
            if (
              inputDisabled ||
              overLimit ||
              !(
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                !e.nativeEvent.isComposing
              )
            ) {
              return;
            }
            e.preventDefault();
            onSend();
          }}
        />
        {overLimitHint && (
          <div id={overLimitHintId} className={styles.overLimitHint} role="status">
            {overLimitHint}
          </div>
        )}
        {showByteCounter && (
          <div className={byteCountDisplay.className}>
            {byteCountDisplay.text}
          </div>
        )}
      </div>
      {menuItems.length > 0 && (
        <ComposeInsertMenu
          items={menuItems}
          insert={insertText}
          disabled={inputDisabled}
          disabledTitle={disabledTitle}
        />
      )}
      {imageByteLimit !== undefined && imageOpen && (
        <Suspense fallback={null}>
          <McoImageComposeDialog
            open
            limit={imageByteLimit}
            draftNotEmpty={store.get().trim() !== ''}
            onChoose={chooseImage}
            onClose={closeImage}
            channelDataSenderName={imageChannelDataSenderName}
          />
        </Suspense>
      )}
      {quickOpen && (
        <Suspense fallback={null}>
          <QuickMessagesDialog channel={quickMessageChannel} onPick={pickQuick} onClose={closeQuick} />
        </Suspense>
      )}
      <MessageEmojiButton
        textareaRef={textareaRef}
        value={draft}
        onChange={setDraft}
      />
      {actions}
      <button
        onClick={onSend}
        disabled={!draft.trim() || inputDisabled || overLimit}
        aria-busy={sending || undefined}
        className="send-btn"
        title={title}
        aria-label={sendAriaLabel}
        aria-describedby={overLimitHint ? overLimitHintId : undefined}
      >
        <UiIcon name="send" size={16} />
      </button>
    </>
  );
};

export default MessageComposeInput;
