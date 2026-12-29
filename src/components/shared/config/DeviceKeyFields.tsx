/**
 * The device key controls that the Meshtastic and MeshCore Security sections
 * share (#6963, #6964).
 */
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../icons';
import { useCopyWithToast } from '../../../hooks/useCopyWithToast';
import { ConfirmDialog } from '../automation/ConfirmDialog';
import styles from './DeviceKeyFields.module.css';

interface PublicKeyFieldProps {
  id: string;
  value: string | null | undefined;
  description: React.ReactNode;
}

/** Read-only public key with a copy button. */
export const PublicKeyField: React.FC<PublicKeyFieldProps> = ({ id, value, description }) => {
  const { t } = useTranslation();
  const copy = useCopyWithToast();
  return (
    <div className="setting-item">
      <label htmlFor={id}>
        {t('security_config.public_key')}
        <span className="setting-description">{description}</span>
      </label>
      <div className={styles.row}>
        <input
          id={id}
          type="text"
          value={value || t('common.na')}
          readOnly
          className={`setting-input ${styles.input}`}
        />
        {value && (
          <button
            type="button"
            className={styles.button}
            onClick={() => void copy(value)}
            title={t('common.copy_to_clipboard')}
            aria-label={t('common.copy_to_clipboard')}
          >
            <UiIcon name="copy" />
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * Copies a private key after a confirm. The confirm is an in-app dialog, not
 * `window.confirm`: the write then runs inside the click on Copy, which iOS
 * Safari needs.
 */
export const CopyPrivateKeyButton: React.FC<{ value: string }> = ({ value }) => {
  const { t } = useTranslation();
  const copy = useCopyWithToast();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button
        type="button"
        className={styles.button}
        onClick={() => setAsking(true)}
        title={t('common.copy_to_clipboard')}
        aria-label={t('common.copy_to_clipboard')}
      >
        <UiIcon name="copy" />
      </button>
      {asking && (
        <ConfirmDialog
          title={t('workspace.settings.security.copy_key_title')}
          message={t('security_config.copy_private_key_confirm')}
          confirmLabel={t('common.copy')}
          cancelLabel={t('common.cancel')}
          onConfirm={() => {
            void copy(value);
            setAsking(false);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
};
