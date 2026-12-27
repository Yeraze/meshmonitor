import React, { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import Modal from '../common/Modal';
import { UiIcon } from '../icons';
import { getUtf8ByteLength } from '../../utils/text';
import { MESHCORE_MAX_TEXT_BYTES } from '../../utils/meshcoreMessageLimits';
import {
  MAX_QUICK_MESSAGES,
  MAX_QUICK_MESSAGE_LABEL_LENGTH,
  MAX_QUICK_MESSAGE_TEXT_BYTES,
  QUICK_MESSAGE_CHIPS,
  type QuickMessage,
} from '../../utils/quickMessages';
import { useQuickMessages } from './useQuickMessages';
import styles from './QuickMessages.module.css';

interface QuickMessagesDialogProps {
  /** Display name of the channel; undefined in a direct message or room. */
  channel?: string;
  onPick: (text: string) => void;
  onClose: () => void;
}

type Row = QuickMessage & { id: number };

/** Pick a saved quick message, or edit the list (#6930). Picking fills the compose box; it never sends. */
const QuickMessagesDialog: React.FC<QuickMessagesDialogProps> = ({ channel, onPick, onClose }) => {
  const { t } = useTranslation();
  const { saved, shown, hasOwn, canHaveOwn, byUsage, isSuccess, isError, ...actions } = useQuickMessages(channel);
  const nextId = useRef(0);
  const statusId = useId();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  /** The edit goes to this channel's own list, not the shared one. */
  const [toOwn, setToOwn] = useState(false);
  const [confirmDrop, setConfirmDrop] = useState(false);

  const newRow = (m: QuickMessage): Row => ({ ...m, id: nextId.current++ });
  const startEdit = (own: boolean) => {
    setToOwn(own);
    setSaveFailed(false);
    setConfirmDrop(false);
    setRows(saved.length > 0 ? saved.map(newRow) : [newRow({ label: '', text: '' })]);
  };
  const update = (id: number, patch: Partial<QuickMessage>) =>
    setRows((cur) => cur && cur.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const move = (index: number, by: -1 | 1) =>
    setRows((cur) => {
      if (!cur) return cur;
      const next = [...cur];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });

  // A row left fully blank is dropped on save; a label with no text is a mistake to point out.
  const kept = (rows ?? []).filter((r) => r.label.trim() !== '' || r.text.trim() !== '');
  const canSave =
    !saving &&
    kept.every((r) => r.text.trim() !== '' && getUtf8ByteLength(r.text.trim()) <= MAX_QUICK_MESSAGE_TEXT_BYTES);

  const run = async (write: () => Promise<void>) => {
    setSaving(true);
    setSaveFailed(false);
    try {
      await write();
      setRows(null);
      setConfirmDrop(false);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const save = () => run(() => actions.save(kept.map((r) => ({ label: r.label.trim(), text: r.text.trim() })), toOwn));

  const failure = saveFailed && (
    <p className={styles.error} role="alert">
      {t('messages.quick_messages_save_failed', 'Could not save your quick messages. Try again.')}
    </p>
  );

  const picker = (
    <>
      {canHaveOwn && (
        <p className={styles.hint}>
          {hasOwn
            ? t('messages.quick_messages_own', '{{channel}} has its own list.', { channel })
            : t('messages.quick_messages_shared', '{{channel}} uses your shared list.', { channel })}
        </p>
      )}
      {saved.length === 0 ? (
        <p className={styles.hint}>{t('messages.quick_messages_empty', 'You have no quick messages yet.')}</p>
      ) : (
        <ul className={styles.list}>
          {shown.map((m, i) => (
            <li key={i}>
              <button type="button" className={styles.pick} onClick={() => { onPick(m.text); actions.countPick(m.text); }}>
                {m.label && <span className={styles.pickLabel}>{m.label}</span>}
                <span className={styles.pickText}>{m.text}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {saved.length > 1 && (
        <label className={styles.sort}>
          <input type="checkbox" checked={byUsage} disabled={saving} onChange={(e) => { const on = e.target.checked; void run(() => actions.setByUsage(on)); }} />
          {t('messages.quick_messages_most_used', 'Show the most used first')}
        </label>
      )}
      {confirmDrop && (
        <p className={styles.hint} role="alert">
          {t('messages.quick_messages_drop_warning', "This deletes {{channel}}'s own list. It will use the shared list again.", { channel })}
        </p>
      )}
      {failure}
      <div className={styles.footer}>
        <button type="button" className={styles.button} onClick={() => startEdit(hasOwn)}>
          <UiIcon name="edit" size={14} />{' '}
          {saved.length === 0
            ? t('messages.quick_messages_add', 'Add quick message')
            : t('messages.quick_messages_manage', 'Manage quick messages')}
        </button>
        {canHaveOwn && !hasOwn && (
          <button type="button" className={styles.button} onClick={() => startEdit(true)}>
            {t('messages.quick_messages_make_own', 'Make a list for this channel')}
          </button>
        )}
        {hasOwn && (
          <button type="button" className={styles.button} disabled={saving} onClick={() => (confirmDrop ? void run(actions.dropOwn) : setConfirmDrop(true))}>
            {confirmDrop
              ? t('messages.quick_messages_drop_confirm', 'Delete this list')
              : t('messages.quick_messages_use_shared', 'Use the shared list')}
          </button>
        )}
      </div>
    </>
  );

  const editor = rows && (
    <>
      {canHaveOwn && (
        <p className={styles.hint}>
          {toOwn
            ? t('messages.quick_messages_editing_own', 'These messages show only in {{channel}}.', { channel })
            : t('messages.quick_messages_editing_shared', 'These messages show in direct messages and in every channel without its own list.')}
        </p>
      )}
      <p className={styles.hint}>
        {byUsage ? t('messages.quick_messages_help_usage', 'Your {{count}} most used show as buttons above the message box. This order breaks ties.', {
          count: QUICK_MESSAGE_CHIPS,
        }) : t('messages.quick_messages_help', 'The first {{count}} show as buttons above the message box.', {
          count: QUICK_MESSAGE_CHIPS,
        })}
      </p>
      <ol className={styles.list}>
        {rows.map((r, i) => {
          const bytes = getUtf8ByteLength(r.text.trim());
          const over = bytes > MAX_QUICK_MESSAGE_TEXT_BYTES;
          const noText = r.label.trim() !== '' && r.text.trim() === '';
          return (
            <li key={r.id} className={styles.row}>
              <div className={styles.rowTop}>
                <input
                  type="text"
                  className={styles.input}
                  value={r.label}
                  maxLength={MAX_QUICK_MESSAGE_LABEL_LENGTH}
                  placeholder={t('messages.quick_messages_label', 'Button label (optional)')}
                  aria-label={t('messages.quick_messages_label', 'Button label (optional)')}
                  onChange={(e) => update(r.id, { label: e.target.value })}
                />
                <button type="button" className={styles.icon} disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('messages.quick_messages_up', 'Move up')}>
                  <UiIcon name="chevronUp" size={16} />
                </button>
                <button type="button" className={styles.icon} disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={t('messages.quick_messages_down', 'Move down')}>
                  <UiIcon name="chevronDown" size={16} />
                </button>
                <button type="button" className={styles.icon} onClick={() => setRows(rows.filter((x) => x.id !== r.id))} aria-label={t('messages.quick_messages_delete', 'Delete quick message')}>
                  <UiIcon name="delete" size={16} />
                </button>
              </div>
              <textarea
                className={styles.input}
                rows={2}
                value={r.text}
                placeholder={t('messages.quick_messages_text', 'Message text')}
                aria-label={t('messages.quick_messages_text', 'Message text')}
                aria-describedby={`${statusId}-${r.id}`}
                aria-invalid={over || noText || undefined}
                onChange={(e) => update(r.id, { text: e.target.value })}
              />
              <div id={`${statusId}-${r.id}`} className={over || noText ? styles.error : styles.hint}>
                {t('messages.quick_messages_bytes', '{{bytes}} of {{max}} bytes', { bytes, max: MAX_QUICK_MESSAGE_TEXT_BYTES })}
                {noText && ` · ${t('messages.quick_messages_no_text', 'Add the message text')}`}
                {!over && bytes > MESHCORE_MAX_TEXT_BYTES && ` · ${t('messages.quick_messages_meshcore', 'Too long for MeshCore')}`}
              </div>
            </li>
          );
        })}
      </ol>
      {failure}
      <div className={styles.footer}>
        <button
          type="button"
          className={styles.button}
          disabled={rows.length >= MAX_QUICK_MESSAGES}
          onClick={() => setRows([...rows, newRow({ label: '', text: '' })])}
        >
          <UiIcon name="plus" size={14} /> {t('messages.quick_messages_add', 'Add quick message')}
        </button>
        <span className={styles.spacer} />
        <button type="button" className={styles.button} disabled={saving} onClick={() => { setRows(null); setSaveFailed(false); }}>
          {t('common.cancel', 'Cancel')}
        </button>
        <button type="button" className={styles.primary} disabled={!canSave} onClick={() => void save()}>
          {t('common.save', 'Save')}
        </button>
      </div>
    </>
  );

  // Editing waits for the stored list: saving over one that failed to load would erase it.
  // A stray click or Escape does not throw edits away. Portalled so page-wide
  // `.x button` rules around a composer cannot restyle it.
  return createPortal(
    <Modal
      isOpen
      onClose={onClose}
      title={t('messages.quick_messages', 'Quick messages')}
      closeOnOverlayClick={!rows}
      closeOnEsc={!rows}
    >
      {editor ||
        (isSuccess ? (
          picker
        ) : (
          <p className={isError ? styles.error : styles.hint} role={isError ? 'alert' : undefined}>
            {isError
              ? t('messages.quick_messages_load_failed', 'Could not load your quick messages.')
              : t('common.loading', 'Loading')}
          </p>
        ))}
    </Modal>,
    document.body,
  );
};

export default QuickMessagesDialog;
