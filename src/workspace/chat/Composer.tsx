/**
 * The layout D composer (boards 10-06, 10-03): today's `MessageComposeInput`
 * (text, byte counter, emoji, send) under a row of chips (Send position,
 * Translate, Bell), with the reply preview above and the Sends line below.
 *
 * - The draft lives in the compose-draft store, as in Classic; `onSend` gets
 *   its text and the message being replied to.
 * - `disabledReason` (TX disabled): every control stays visible but off, with
 *   the reason as its tooltip and as a note under the box.
 * - Translate opens the translate sheet (today's TranslateModal content, board 10-09).
 * - A MeshCore conversation (Task 7.1) brings its own Sends line, byte budget,
 *   placeholder and mention form, and has no MessagingProvider (no reply preview).
 */
import { useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import MessageComposeInput from '../../components/MessageComposeInput';
import { UiIcon } from '../../components/icons';
import type { ComposeInsertMenuItem } from '../../components/composeInsertMenuTypes';
import { useComposeDraftStore } from '../../contexts/composeDraftStore';
import { useOptionalReply } from '../../contexts/MessagingContext';
import type { MeshMessage } from '../../types/message';
import type { MentionCandidate } from '../../utils/mentions';
import { scrollInputIntoView } from '../../utils/scrollInputIntoView';
import SendsLine from '../patterns/SendsLine';
import { useIsPhone } from '../shell/useIsPhone';
import TranslateComposerSheet from './TranslateComposerSheet';
import { noKeyRepeat } from '../patterns/noKeyRepeat';
import styles from './Composer.module.css';

export type ComposerTarget =
  | { kind: 'channel'; channel: number; name: string }
  | { kind: 'dm'; nodeId: string; name: string };

export interface ComposerProps {
  target: ComposerTarget;
  /** Set when sending is off (TX disabled): the controls stay, disabled, with this tooltip. */
  disabledReason?: string;
  onSend(text: string, replyTo: MeshMessage | null): void;
  /** Sends the bell (on the channel, or as a DM), with the draft after it, and clears the draft. */
  onBell?(text: string): void;
  onSendPosition?(): void;
  /** The radio's hop limit, for the Sends line. */
  hopLimit?: number;
  /** Long name of the replied-to sender. */
  replyName?: string;
  canTranslate: boolean;
  translateLanguages?: { target?: string; source?: string };
  mentionCandidates: readonly MentionCandidate[];
  homoglyphEnabled: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  /** MeshCore (Task 7.1): the Sends line, byte budget (Send blocked over it), placeholder, `@[Name]` mentions, one line. */
  sends?: string;
  maxBytes?: number;
  placeholder?: string;
  sending?: boolean;
  buildMentionInsertion?: (candidate: MentionCandidate) => string;
  allowNewlines?: boolean;
  /** Reticulum (Task 7.6): LXMF has no per-message byte budget, so no counter. Default true. */
  showByteCounter?: boolean;
  /** Today's "Insert image" (MCOimg, #6586): this conversation's byte limit. Unset: no entry. */
  imageByteLimit?: number;
  /** MeshCore channel: a picture leaves as group data under this node name (#6680). */
  imageChannelDataSenderName?: string;
  /** Today's + menu entries (MeshCore channel: Share contact, #6370), beside Insert image. */
  insertMenuItems?: readonly ComposeInsertMenuItem[];
}

export default function Composer(props: ComposerProps) {
  const { target, disabledReason } = props;
  const { t } = useTranslation();
  const isPhone = useIsPhone();
  const draft = useComposeDraftStore();
  const reply = useOptionalReply();
  const replyingTo = reply?.replyingTo ?? null;
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = props.inputRef ?? ownRef;
  const [translateOpen, setTranslateOpen] = useState(false);
  const off = !!disabledReason;

  const name = target.kind === 'channel' ? `# ${target.name}` : target.name;
  const sends =
    props.sends ??
    (target.kind === 'channel'
      ? [t('workspace.chat.sends_channel', { channel: target.name }),
          ...(props.hopLimit ? [t('workspace.chat.hop_limit', { count: props.hopLimit })] : [])].join(' · ')
      : t('workspace.chat.sends_dm', { name: target.name }));
  const chipTitle = (title: string) => disabledReason ?? title;

  return (
    <div className={styles.composer} data-phone={isPhone || undefined}>
      {replyingTo && (
        <div className={styles.reply}>
          <div className={styles.replyText}>
            <span className={styles.replyLabel}>{t('channels.replying_to', { name: props.replyName ?? replyingTo.from })}</span>
            <span className={styles.replyQuote}>{replyingTo.text}</span>
          </div>
          <button type="button" className={styles.icon} onClick={() => reply?.setReplyingTo(null)} title={t('channels.cancel_reply_title')}>
            <UiIcon name="close" size={16} />
            <span className={styles.srOnly}>{t('channels.cancel_reply_title')}</span>
          </button>
        </div>
      )}
      {((target.kind === 'channel' && !!props.onSendPosition) || !!props.onBell || !!props.canTranslate) && (
        <div className={styles.chips}>
          {target.kind === 'channel' && props.onSendPosition && (
            <button
              type="button"
              className={styles.chip}
              disabled={off}
              title={chipTitle(t('workspace.chat.send_position_title', { channel: target.name }))}
              onKeyDown={noKeyRepeat}
              onClick={props.onSendPosition}
            >
              <UiIcon name="location" size={16} /> {t('workspace.chat.send_position')}
            </button>
          )}
          {props.canTranslate && (
            <button type="button" className={styles.chip} disabled={off} title={chipTitle(t('messages.translate'))} onClick={() => setTranslateOpen(true)}>
              <UiIcon name="translate" size={16} /> {t('messages.translate_btn')}
            </button>
          )}
          {props.onBell && (
            <button
              type="button"
              className={styles.chip}
              disabled={off}
              title={chipTitle(
                target.kind === 'channel'
                  ? t('workspace.chat.bell_title', { channel: target.name })
                  : t('workspace.chat.bell_dm_title', { name: target.name }),
              )}
              onKeyDown={noKeyRepeat}
              onClick={() => {
                props.onBell?.(draft.get());
                draft.set('');
              }}
            >
              <UiIcon name="notifications" size={16} /> {t('workspace.chat.bell')}
            </button>
          )}
        </div>
      )}
      <div className={`${styles.input} message-input-container`}>
        <MessageComposeInput
          listId="workspace-mention-list"
          quickMessageChannel={target.kind === 'channel' ? target.name : undefined}
          textareaRef={textareaRef}
          mentionCandidates={props.mentionCandidates}
          homoglyphEnabled={props.homoglyphEnabled}
          placeholder={
            props.placeholder ??
            (isPhone ? t('channels.send_placeholder_short', { name }) : t('channels.send_placeholder', { name }))
          }
          maxBytes={props.maxBytes}
          blockSendOverLimit={props.maxBytes !== undefined}
          sending={props.sending}
          buildMentionInsertion={props.buildMentionInsertion}
          allowNewlines={props.allowNewlines}
          showByteCounter={props.showByteCounter}
          imageByteLimit={props.imageByteLimit}
          imageChannelDataSenderName={props.imageChannelDataSenderName}
          insertMenuItems={props.insertMenuItems}
          disabled={off}
          disabledTitle={disabledReason}
          onFocus={scrollInputIntoView}
          onSend={() => props.onSend(draft.get(), replyingTo)}
        />
      </div>
      {disabledReason && <p className={styles.reason} role="note">{disabledReason}</p>}
      <SendsLine>{sends}</SendsLine>
      {translateOpen && (
        <TranslateComposerSheet
          onClose={() => setTranslateOpen(false)}
          initialText={draft.get()}
          defaultTargetLanguage={props.translateLanguages?.target}
          defaultSourceLanguage={props.translateLanguages?.source}
          onApply={(text) => draft.set(text)}
        />
      )}
    </div>
  );
}
