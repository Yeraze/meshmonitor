/**
 * The composer under Overview › Messages: Classic's unified send logic
 * (`useUnifiedSend`, the same per-source routes and limits) with the Workspace
 * `Composer`. One press sends one message from the source shown in "Send
 * from", which stays visible and is remembered per channel as in Classic;
 * nothing retries. No replies or tapbacks here.
 *
 * One draft per channel, kept while the viewer moves between channels; "All
 * channels" asks for one channel first.
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import { useUnifiedSend } from '../../components/unified/useUnifiedSend';
import { ComposeDraftContext, createComposeDraftStore, type ComposeDraftStore } from '../../contexts/composeDraftStore';
import { ALL_CHANNELS_PARAM } from '../../utils/unifiedChannelFilter';
import Composer from '../chat/Composer';
import styles from './OverviewComposer.module.css';

const NO_MENTIONS: never[] = [];

interface Props {
  channelName: string;
  /** One draft store per channel, owned by the page so drafts outlive this composer (the phone and desktop layouts each mount one). */
  stores: Map<string, ComposeDraftStore>;
  /** After a send: the feed follows the new message (Classic's `handleSent`). */
  onSent(): void;
}

export default function OverviewComposer({ channelName, stores, onSent }: Props) {
  const { t } = useTranslation();
  if (!channelName) return null;
  if (channelName === ALL_CHANNELS_PARAM) {
    return (
      <p className={styles.note}>
        <UiIcon name="info" size={16} />
        {t('workspace.overview.pick_channel_to_send')}
      </p>
    );
  }
  let store = stores.get(channelName);
  if (!store) {
    store = createComposeDraftStore();
    stores.set(channelName, store);
  }
  return <ChannelComposer key={channelName} channelName={channelName} draftStore={store} onSent={onSent} />;
}

function ChannelComposer({ channelName, draftStore, onSent }: Omit<Props, 'stores'> & { draftStore: ComposeDraftStore }) {
  const { t } = useTranslation();
  const s = useUnifiedSend({ channelName, draftStore, onSent });
  const selectId = useId();
  const { effective } = s;
  // As Classic: nothing while the senders load, or when no source has this channel.
  if (s.hidden) return null;
  return (
    <div className={styles.root}>
      <div className={styles.senderRow}>
        <label htmlFor={selectId}>{t('unified.send.from_label')}</label>
        <select id={selectId} className={styles.select} value={effective?.sourceId ?? ''} onChange={(e) => s.pick(e.target.value)}>
          {!effective && <option value="" disabled>{t('unified.send.no_sender')}</option>}
          {s.listed.map(({ r }) =>
            r.canSend ? (
              <option key={r.sourceId} value={r.sourceId}>
                {t('unified.send.option', { source: r.sourceName, kind: s.kindLabel(r.sendKind) })}
              </option>
            ) : (
              <option key={r.sourceId} value={r.sourceId} disabled>
                {t('unified.send.option_blocked', { source: r.sourceName, reason: s.reasonLabel(r.sendBlockedReason) })}
              </option>
            ),
          )}
        </select>
      </div>
      {s.notice && <p className={styles.notice} role="status">{s.notice}</p>}
      {s.error && (
        <p className={styles.error} role="alert">
          <UiIcon name="alert" size={16} />
          <span className={styles.errorText}>{s.error.text}</span>
          <button type="button" className={styles.dismiss} onClick={s.dismissError} aria-label={t('unified.send.error.dismiss')}>
            <UiIcon name="close" size={16} />
          </button>
        </p>
      )}
      <ComposeDraftContext.Provider value={draftStore}>
        <Composer
          // No sender: the box is off with the reason, so the channel number is never read.
          target={{ kind: 'channel', channel: effective?.channelNumber ?? -1, name: channelName }}
          maxBytes={s.maxBytes}
          sending={s.sending}
          sends={
            effective
              ? t('workspace.overview.sends_from', { channel: channelName.replace(/^#/, ''), source: effective.sourceName, kind: s.kindLabel(effective.sendKind) })
              : undefined
          }
          disabledReason={effective ? undefined : t('unified.send.none_can_send')}
          canTranslate={false}
          mentionCandidates={NO_MENTIONS}
          homoglyphEnabled={false}
          allowNewlines={s.kind !== 'meshcore'}
          inputRef={s.textareaRef}
          onSend={() => s.send()}
        />
      </ComposeDraftContext.Provider>
    </div>
  );
}
