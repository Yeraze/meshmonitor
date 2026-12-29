import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MeshCoreActions } from './hooks/useMeshCore';
import type { DeviceManagementCapabilities } from './deviceManagementCapabilities';
import { ConfigSection } from '../shared/config/ConfigSection';
import { CopyPrivateKeyButton, PublicKeyField } from '../shared/config/DeviceKeyFields';
import { TypedConfirmDialog } from '../common/TypedConfirmDialog';
import { UiIcon } from '../icons';
import { MESHCORE_SECURITY_SECTION_ID, type useMeshCoreKeyExport } from './useMeshCoreKeyExport';
import styles from './MeshCoreSecuritySection.module.css';

interface Props {
  actions: Pick<MeshCoreActions, 'importPrivateKey'>;
  keyExport: ReturnType<typeof useMeshCoreKeyExport>;
  deviceName?: string;
  /** The device's real key; null until a Repeater has reported it. */
  publicKey: string | null;
  capabilities: DeviceManagementCapabilities;
  /** Private key controls: an admin, on a connected device with write access (#6649). */
  canManagePrivateKey: boolean;
  isCompanion: boolean;
}

/** The device's identity keys, laid out like the Meshtastic Security section (#6964). */
export const MeshCoreSecuritySection: React.FC<Props> = ({
  actions,
  keyExport,
  deviceName,
  publicKey,
  capabilities,
  canManagePrivateKey,
  isCompanion,
}) => {
  const { t } = useTranslation();
  const { exportedKey, exporting, failed, readKey, forgetKey } = keyExport;
  const [shown, setShown] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  // The validated key waiting on the typed-name dialog.
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  // The typed word: the device name, or a public-key prefix when it has none.
  const typedWord = (deviceName ?? '').trim() || (publicKey ?? '').slice(0, 8);

  const closeEditor = () => {
    setEditing(false);
    setDraft('');
    setError(null);
  };

  /** Validates the draft, then asks for the typed name. Sends nothing. */
  const requestImport = () => {
    const hex = draft.trim();
    if (!/^[0-9a-fA-F]{128}$/.test(hex)) {
      setError(t('meshcore.config.import_key_invalid', 'Key must be a 128-character hex string.'));
      return;
    }
    setError(null);
    setPendingKey(hex);
  };

  const importKey = async () => {
    if (!pendingKey || importing) return;
    setImporting(true);
    try {
      if (await actions.importPrivateKey(pendingKey, { confirm: true })) {
        closeEditor();
        forgetKey();
      } else {
        setError(t('meshcore.config.import_key_failed', 'Import failed.'));
      }
    } finally {
      setImporting(false);
      setPendingKey(null);
    }
  };

  return (
    <div id={MESHCORE_SECURITY_SECTION_ID} className={styles.section}>
      <ConfigSection title={t('security_config.title')}>
        <PublicKeyField
          id="meshcorePublicKey"
          value={publicKey}
          description={t('meshcore.security.public_key_description', "This device's public key. Other nodes know the device by it and use it to send encrypted direct messages.")}
        />

        {canManagePrivateKey && (
          <div className="setting-item">
            <label htmlFor="meshcorePrivateKey">
              {t('security_config.private_key')}
              <span className="setting-description">
                {t('meshcore.security.private_key_description', "This device's private key. It is the device's identity. MeshMonitor reads it from the radio only when you ask.")}
              </span>
            </label>
            <div className={styles.row}>
              {!editing && exportedKey && (
                <>
                  <input
                    id="meshcorePrivateKey"
                    type={shown ? 'text' : 'password'}
                    value={exportedKey}
                    readOnly
                    autoComplete="off"
                    className={`setting-input ${styles.key}`}
                  />
                  <CopyPrivateKeyButton value={exportedKey} />
                  <button type="button" className="btn-secondary" aria-pressed={shown} onClick={() => setShown(!shown)}>
                    <UiIcon name={shown ? 'visibilityOff' : 'visibility'} /> {t(shown ? 'channel_key.hide' : 'channel_key.show')}
                  </button>
                </>
              )}
              {!editing && !exportedKey && (
                <button
                  id="meshcorePrivateKey"
                  type="button"
                  className="btn-secondary"
                  onClick={() => { setShown(false); void readKey(); }}
                  disabled={exporting || !capabilities.keyExport}
                  title={capabilities.reasons?.keyExport}
                >
                  {exporting
                    ? t('meshcore.config.exporting_key', 'Exporting…')
                    : t('meshcore.config.export_key_button', 'Backup Private Key')}
                </button>
              )}
              {!editing && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setEditing(true)}
                  disabled={!capabilities.keyImport || typedWord === ''}
                  title={capabilities.reasons?.keyImport}
                  data-testid="meshcore-import-key-button"
                >
                  <UiIcon name="edit" /> {t('meshcore.config.import_key_button', 'Restore Private Key')}
                </button>
              )}
              {editing && (
                <>
                  <input
                    id="meshcorePrivateKey"
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    disabled={importing}
                    placeholder={t('meshcore.security.private_key_placeholder', 'Paste a hex private key (128 characters)')}
                    aria-label={t('meshcore.config.import_key_input', 'Private key (hex)')}
                    spellCheck={false}
                    autoComplete="off"
                    className={`setting-input ${styles.key}`}
                  />
                  <button type="button" className="btn-secondary" onClick={closeEditor} disabled={importing}>
                    {t('meshcore.config.cancel', 'Cancel')}
                  </button>
                  <button type="button" className={`btn-primary ${styles.danger}`} onClick={requestImport} disabled={importing || draft.trim() === ''}>
                    {importing
                      ? t('meshcore.config.importing_key', 'Importing…')
                      : t('meshcore.config.import_key_confirm_button', 'Import Key')}
                  </button>
                </>
              )}
            </div>
            {error && <div className={styles.error} role="alert">{error}</div>}
            {failed && !editing && (
              <div className={styles.error} role="alert">
                {t('meshcore.security.read_failed', 'The device did not give its private key. The message at the top of the page says why.')}
              </div>
            )}
            <span className={`setting-description ${styles.warning}`}>
              <UiIcon name="alert" />{' '}
              {editing
                ? t('meshcore.config.import_key_warning', 'This replaces the device identity. All contacts will need to re-discover this node.')
                : t('security_config.private_key_warning')}
            </span>
          </div>
        )}
      </ConfigSection>

      <TypedConfirmDialog
        isOpen={pendingKey !== null}
        title={t('meshcore.config.import_key_dialog_title', 'Replace the device identity?')}
        confirmWord={typedWord}
        confirmLabel={t('meshcore.config.import_key_confirm_button', 'Import Key')}
        danger
        busy={importing}
        onConfirm={() => { void importKey(); }}
        onCancel={() => setPendingKey(null)}
      >
        <p>
          {t(
            'meshcore.config.import_key_dialog_body',
            'This REPLACES the device identity with the imported private key. Every contact will need to re-discover this node. It cannot be undone without the old key.',
          )}
        </p>
        {!isCompanion && (
          <p>
            {t(
              'meshcore.config.import_key_repeater_note',
              'The repeater reboots to apply the key. Saved remote-admin credentials for the old key stop working.',
            )}
          </p>
        )}
        <p>
          {t('meshcore.config.import_key_type_name', {
            name: deviceName || typedWord,
            defaultValue: 'Type the device name to confirm.',
          })}
        </p>
      </TypedConfirmDialog>
    </div>
  );
};
