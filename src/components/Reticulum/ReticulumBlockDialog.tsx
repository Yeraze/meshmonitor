/**
 * ReticulumBlockDialog — the confirm step before blocking a Reticulum
 * destination (#6743). Shared by the Destinations and Messages views.
 *
 * "Block" drops future messages from the destination; "Block and delete
 * history" also deletes the stored conversation (#6741's delete route).
 */
import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './ReticulumBlockDialog.module.css';

export interface ReticulumBlockDialogProps {
  /** Display name (or short hash) of the destination. */
  peerName: string;
  /** Resolves `true` when the block (and optional delete) succeeded. */
  onConfirm: (opts: { deleteHistory: boolean }) => Promise<boolean>;
  onClose: () => void;
}

export const ReticulumBlockDialog: React.FC<ReticulumBlockDialogProps> = ({ peerName, onConfirm, onClose }) => {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);

  const confirm = async (deleteHistory: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await onConfirm({ deleteHistory })) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={styles.backdrop}
      onClick={e => { if (e.target === e.currentTarget) close(); }}
      onKeyDown={e => { if (e.key === 'Escape') close(); }}
    >
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reticulum-block-title"
        data-testid="reticulum-block-dialog"
      >
        <h3 id="reticulum-block-title" className={styles.title}>
          {t('reticulum.block.title', 'Block {{peer}}?', { peer: peerName })}
        </h3>
        <p className={styles.text}>
          {t('reticulum.block.help', 'Future messages from this destination are dropped: not stored, not shown, and no notifications. This applies to every user of this source. You can unblock it in this source\'s Settings.')}
        </p>
        <p className={styles.text}>
          {t('reticulum.block.delete_help', 'Block and delete history also permanently deletes the messages already stored.')}
        </p>
        <div className={styles.actions}>
          <button type="button" className={styles.button} onClick={close} disabled={busy} autoFocus>
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="button"
            className={`${styles.button} ${styles.danger}`}
            onClick={() => void confirm(false)}
            disabled={busy}
          >
            {t('reticulum.block.confirm', 'Block')}
          </button>
          <button
            type="button"
            className={`${styles.button} ${styles.danger}`}
            onClick={() => void confirm(true)}
            disabled={busy}
          >
            {t('reticulum.block.confirm_delete', 'Block and delete history')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ReticulumBlockDialog;
