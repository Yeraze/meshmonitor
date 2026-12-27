/**
 * Send box for the Unified Messages page (#3045 P2). The send logic lives in
 * `useUnifiedSend`; this file is the Classic render.
 *
 * P3 (#3045): an optional `target` turns the box into a reply or a tapback to
 * one message.
 */
import { useTranslation } from 'react-i18next';
import MessageComposeInput from '../MessageComposeInput';
import { EmojiPickerModal } from '../EmojiPickerModal/EmojiPickerModal';
import { UiIcon } from '../icons';
import type { MentionCandidate } from '../../utils/mentions';
import type { UnifiedMessage } from '../../pages/unifiedMessageTypes';
import { useUnifiedSend, targetName, type UnifiedSendTarget, type UseUnifiedSendOptions } from './useUnifiedSend';
import styles from './UnifiedSendComposer.module.css';

export type { UnifiedSendTarget };

const NO_MENTIONS: readonly MentionCandidate[] = [];

export default function UnifiedSendComposer(props: UseUnifiedSendOptions) {
  const { channelName, draftStore, target = null, onClearTarget } = props;
  const { t } = useTranslation();
  const s = useUnifiedSend(props);
  const { effective, reactMode } = s;
  if (s.hidden) return null;
  const selectId = `unified-send-from-${channelName}`;
  return (
    <div className={styles.composer}>
      <div className={styles.senderRow}>
        <label htmlFor={selectId}>{t('unified.send.from_label', 'Send from')}</label>
        <select
          id={selectId}
          className={styles.select}
          value={effective?.sourceId ?? ''}
          onChange={(e) => s.pick(e.target.value)}
        >
          {!effective && (
            <option value="" disabled>
              {t('unified.send.no_sender', 'No sender available')}
            </option>
          )}
          {s.listed.map(({ r, reason }) =>
            r.canSend && !reason ? (
              <option key={r.sourceId} value={r.sourceId}>
                {t('unified.send.option', '{{source}} · {{kind}}', {
                  source: r.sourceName,
                  kind: s.kindLabel(r.sendKind),
                })}
              </option>
            ) : (
              <option key={r.sourceId} value={r.sourceId} disabled>
                {t('unified.send.option_blocked', '{{source}} — {{reason}}', {
                  source: r.sourceName,
                  reason: reason && r.canSend ? s.fitReasonLabel(reason) : s.reasonLabel(r.sendBlockedReason),
                })}
              </option>
            ),
          )}
        </select>
      </div>
      {target && (
        <div className={styles.banner} role="status">
          <span className={styles.bannerText}>
            {reactMode
              ? t('unified.react.banner', 'Reacting to {{name}}', { name: targetName(target.msg) })
              : t('unified.reply.banner', 'Replying to {{name}}', { name: targetName(target.msg) })}
            <span className={styles.bannerQuote}>{target.msg.text}</span>
          </span>
          {reactMode && effective && (
            <button type="button" className={styles.bannerButton} onClick={s.openPicker}>
              <UiIcon name="reaction" />
              {t('unified.react.choose', 'Choose reaction')}
            </button>
          )}
          <button
            type="button"
            className={styles.dismiss}
            onClick={() => onClearTarget?.()}
            aria-label={t('unified.reply.cancel', 'Cancel')}
          >
            <UiIcon name="close" />
          </button>
        </div>
      )}
      {target && !effective && (
        <div className={styles.notice} role="note">
          {s.noSenderText}
        </div>
      )}
      {s.notice && (
        <div className={styles.notice} role="status">
          {s.notice}
        </div>
      )}
      {s.error && (
        <div className={styles.error} role="alert">
          <UiIcon name="alert" />
          <span className={styles.errorText}>{s.error.text}</span>
          <button
            type="button"
            className={styles.dismiss}
            onClick={s.dismissError}
            aria-label={t('unified.send.error.dismiss', 'Dismiss')}
          >
            <UiIcon name="close" />
          </button>
        </div>
      )}
      <div className="message-input-container">
        <MessageComposeInput
          listId="unified-send-mention-list"
          quickMessageChannel={channelName}
          textareaRef={s.textareaRef}
          draftStore={draftStore}
          mentionCandidates={NO_MENTIONS}
          homoglyphEnabled={false}
          placeholder={
            target?.mode === 'reply'
              ? t('unified.reply.placeholder', 'Reply to {{name}} from {{source}}…', {
                  name: targetName(target.msg),
                  source: effective?.sourceName ?? '',
                })
              : t('unified.send.placeholder', 'Message #{{channel}} from {{source}}…', {
                  channel: channelName.replace(/^#/, ''),
                  source: effective?.sourceName ?? '',
                })
          }
          disabled={!effective || reactMode}
          disabledTitle={
            reactMode
              ? t('unified.react.use_picker', 'Pick a reaction to send it; the text box is not used.')
              : t('unified.send.none_can_send', 'No node can send on this channel right now.')
          }
          onSend={s.send}
          sendAriaLabel={t('unified.send.send_aria', 'Send message')}
          maxBytes={s.maxBytes}
          imageByteLimit={s.maxBytes}
          blockSendOverLimit
          allowNewlines={s.kind !== 'meshcore'}
          sending={s.sending}
        />
      </div>
      {s.pickerOpen && target && (
        <EmojiPickerModal<UnifiedMessage>
          message={target.msg}
          onSelectEmoji={(emoji) => s.react(emoji)}
          onClose={s.closePicker}
          customEmojis={s.pickerEmojis}
          isEmojiAllowed={s.isEmojiAllowed}
          subtitle={t('unified.react.picker_subtitle', 'Sends from {{source}}', {
            source: effective?.sourceName ?? '',
          })}
        />
      )}
    </div>
  );
}
