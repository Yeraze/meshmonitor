/**
 * Block a Reticulum destination (#6743), as today's ReticulumBlockDialog:
 * future messages from it are dropped for every user of this source; the
 * choice adds "and delete history". Asks first, Enter does not confirm. The
 * caller's `onConfirm` throws on failure so the sheet shows the error.
 * Database only: nothing goes over RNS or LXMF.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmSheet from '../patterns/ConfirmSheet';
import styles from './Reticulum.module.css';

export interface BlockSheetProps {
  open: boolean;
  peerName: string;
  onConfirm(opts: { deleteHistory: boolean }): Promise<void>;
  onCancel(): void;
}

export default function BlockSheet({ open, peerName, onConfirm, onCancel }: BlockSheetProps) {
  const { t } = useTranslation();
  const [deleteHistory, setDeleteHistory] = useState(false);
  const close = () => {
    setDeleteHistory(false);
    onCancel();
  };
  return (
    <ConfirmSheet
      open={open}
      title={t('reticulum.block.title', 'Block {{peer}}?', { peer: peerName })}
      body={
        <>
          <p>{t('reticulum.block.help')}</p>
          <label className={styles.checkRow}>
            <input type="checkbox" checked={deleteHistory} onChange={(e) => setDeleteHistory(e.target.checked)} />
            <span>{t('reticulum.block.delete_help')}</span>
          </label>
        </>
      }
      confirmLabel={deleteHistory ? t('reticulum.block.confirm_delete', 'Block and delete history') : t('reticulum.block.confirm', 'Block')}
      danger
      submitOnEnter={false}
      onCancel={close}
      onConfirm={async () => {
        await onConfirm({ deleteHistory });
        setDeleteHistory(false);
      }}
    />
  );
}
