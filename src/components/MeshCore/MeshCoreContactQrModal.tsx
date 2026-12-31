/**
 * MeshCore contact QR code & signed meshcore:// URL dialog (#6257).
 *
 * Exports a contact (or the local Companion radio via `'self'`) through the
 * existing `/api/sources/:id/meshcore/contacts/:publicKey/export` endpoint and
 * presents a scannable QR code alongside a selectable URL, Copy URL button,
 * and PNG download. Reads locally from the Companion radio — zero RF airtime.
 *
 * `MeshCoreContactQrBody` is shared between the Classic `<Modal>` wrapper
 * (`MeshCoreContactQrModal`) and Workspace `<Sheet>` callers so both layouts
 * stay identical in behaviour.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../common/Modal';
import { QrCodeCanvas } from '../common/QrCodeCanvas';
import { UiIcon } from '../icons';
import { copyTextToClipboard } from '../../utils/clipboard';
import { meshcoreRoleIconName, meshcoreRoleLabel, meshcoreRoleLabelKey } from './meshcoreRole';
import {
  formatMeshCoreContactUrl,
  meshcoreContactQrFilename,
  type ExportContactOptions,
} from './meshcoreContactQr';
import styles from './MeshCoreContactQrModal.module.css';

function formatShortPublicKey(publicKey: string): string {
  return publicKey.length > 16
    ? `${publicKey.slice(0, 8)}…${publicKey.slice(-8)}`
    : publicKey;
}

export interface MeshCoreContactQrBodyProps {
  /** Human-readable contact or local node name shown above the QR code. */
  contactName: string;
  /** Key passed to `onExport` — a 64-char hex public key or `'self'`. */
  exportKey: string;
  /** Public key shown in the summary card (falls back to `exportKey` unless `'self'`). */
  displayPublicKey?: string | null;
  /** MeshCore advert device type (1=Companion, 2=Repeater, 3=Room Server, 4=Sensor). */
  advType?: number;
  /** Calls the Companion export endpoint and resolves to signed advert bytes. */
  onExport: (publicKey: string, opts?: ExportContactOptions) => Promise<number[] | null>;
}

type ActionErrorKind = 'copy_error' | 'download_error';

export const MeshCoreContactQrBody: React.FC<MeshCoreContactQrBodyProps> = ({
  contactName,
  exportKey,
  displayPublicKey,
  advType,
  onExport,
}) => {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportFailed, setExportFailed] = useState(false);
  const [exportServerError, setExportServerError] = useState<string | null>(null);
  const [qrRenderFailed, setQrRenderFailed] = useState(false);
  const [actionErrorKind, setActionErrorKind] = useState<ActionErrorKind | null>(null);
  const [copied, setCopied] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const qrContainerRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onExportRef = useRef(onExport);

  // Sync ref in effect declared before the export effect so it runs first on
  // each render without a render-phase ref write.
  useEffect(() => {
    onExportRef.current = onExport;
  }, [onExport]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let serverError: string | null = null;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setLoading(true);
    setUrl(null);
    setExportFailed(false);
    setExportServerError(null);
    setQrRenderFailed(false);
    setActionErrorKind(null);
    setCopied(false);

    Promise.resolve()
      .then(() =>
        onExportRef.current(exportKey, {
          quiet: true,
          onError: (msg) => {
            serverError = msg;
          },
        }),
      )
      .then((bytes) => {
        if (cancelled) return;
        if (!bytes || bytes.length === 0) {
          setExportServerError(serverError);
          setExportFailed(true);
          return;
        }
        setUrl(formatMeshCoreContactUrl(bytes));
      })
      .catch(() => {
        if (cancelled) return;
        setExportServerError(serverError);
        setExportFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [exportKey, retryNonce]);

  const handleQrError = useCallback(() => {
    setQrRenderFailed(true);
  }, []);

  const handleCopy = async () => {
    if (!url) return;
    setActionErrorKind(null);
    try {
      if (!(await copyTextToClipboard(url))) throw new Error('Clipboard copy failed');
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
      setActionErrorKind('copy_error');
    }
  };

  const resolvedPublicKey =
    displayPublicKey ?? (exportKey !== 'self' ? exportKey : null);

  const handleDownloadPng = () => {
    if (!url || qrRenderFailed) return;
    setActionErrorKind(null);
    const canvas = qrContainerRef.current?.querySelector('canvas');
    if (!canvas) {
      setActionErrorKind('download_error');
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/png');
      if (!dataUrl.startsWith('data:image/png;base64,')) {
        throw new Error('Unexpected QR image data URL');
      }
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = meshcoreContactQrFilename(contactName, resolvedPublicKey);
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      setActionErrorKind('download_error');
    }
  };

  const roleIcon = typeof advType === 'number' ? meshcoreRoleIconName(advType) : null;
  const roleLabel =
    typeof advType === 'number'
      ? t(meshcoreRoleLabelKey(advType), meshcoreRoleLabel(advType))
      : null;

  const exportErrorText = exportFailed
    ? exportServerError ??
      t(
        'meshcore.contact_qr.export_failed',
        'Could not export this contact. Make sure the Companion radio is connected and holds this contact.',
      )
    : null;

  const actionErrorText =
    actionErrorKind === 'copy_error'
      ? t(
          'meshcore.contact_qr.copy_error',
          'Could not copy automatically. Select the URL above to copy it manually.',
        )
      : actionErrorKind === 'download_error'
        ? t('meshcore.contact_qr.download_error', 'Could not download QR image.')
        : null;

  return (
    <div className={styles.body}>
      <div className={styles.identity}>
        <div className={styles.identityRow}>
          <span className={styles.name}>{contactName}</span>
          {roleLabel && (
            <span className={styles.roleBadge}>
              {roleIcon && <UiIcon name={roleIcon} size={13} />}
              {roleLabel}
            </span>
          )}
        </div>
        {resolvedPublicKey && (
          <code className={styles.publicKey} title={resolvedPublicKey}>
            {formatShortPublicKey(resolvedPublicKey)}
          </code>
        )}
      </div>

      {loading && (
        <p className={styles.status} role="status">
          {t('meshcore.contact_qr.loading', 'Exporting signed contact from radio…')}
        </p>
      )}

      {!loading && exportErrorText && (
        <div className={styles.errorBox}>
          <p className={styles.error} role="alert">{exportErrorText}</p>
          <button
            type="button"
            className={styles.button}
            onClick={() => setRetryNonce((n) => n + 1)}
          >
            <UiIcon name="refresh" size={15} />
            {t('common.retry', 'Retry')}
          </button>
        </div>
      )}

      {!loading && url && (
        <>
          <p className={styles.instructions}>
            {t(
              'meshcore.contact_qr.instructions',
              'Scan this QR code in the MeshCore app, or copy the meshcore:// URL below to add this contact.',
            )}
          </p>
          {qrRenderFailed ? (
            <p className={styles.error} role="alert">
              {t('meshcore.contact_qr.qr_error', 'Failed to render QR code.')}
            </p>
          ) : (
            <div className={styles.qr} ref={qrContainerRef}>
              <QrCodeCanvas
                value={url}
                size={256}
                className={styles.canvas}
                ariaLabel={t('meshcore.contact_qr.qr_label', 'MeshCore contact QR code for {{name}}', { name: contactName })}
                onError={handleQrError}
              />
            </div>
          )}
          <input
            type="text"
            className={styles.urlInput}
            value={url}
            readOnly
            aria-label={t('meshcore.contact_qr.url_label', 'MeshCore contact URL')}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
          />
          {actionErrorText && (
            <p className={styles.error} role="alert">{actionErrorText}</p>
          )}
          <span className={styles.srOnly} role="status" aria-live="polite">
            {copied ? t('meshcore.contact_qr.copied', 'Copied') : ''}
          </span>
          <div className={styles.actions}>
            <button
              type="button"
              className={`${styles.button} ${styles.primary}`}
              onClick={() => void handleCopy()}
            >
              <UiIcon name={copied ? 'check' : 'copy'} size={15} />
              {copied
                ? t('meshcore.contact_qr.copied', 'Copied')
                : t('meshcore.contact_qr.copy_url', 'Copy URL')}
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={qrRenderFailed}
              onClick={handleDownloadPng}
            >
              <UiIcon name="download" size={15} />
              {t('meshcore.contact_qr.download_png', 'Download PNG')}
            </button>
          </div>
        </>
      )}

      <p className={styles.hint}>
        {t(
          'meshcore.contact_qr.local_hint',
          'Read locally from the Companion radio. Nothing is sent over the air.',
        )}
      </p>
    </div>
  );
};

export interface MeshCoreContactQrModalProps extends MeshCoreContactQrBodyProps {
  isOpen: boolean;
  onClose: () => void;
}

export const MeshCoreContactQrModal: React.FC<MeshCoreContactQrModalProps> = ({
  isOpen,
  onClose,
  contactName,
  exportKey,
  displayPublicKey,
  advType,
  onExport,
}) => {
  const { t } = useTranslation();

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('meshcore.contact_qr.title', 'Contact QR code')}
      maxWidth="440px"
    >
      {isOpen && (
        <MeshCoreContactQrBody
          contactName={contactName}
          exportKey={exportKey}
          displayPublicKey={displayPublicKey}
          advType={advType}
          onExport={onExport}
        />
      )}
    </Modal>
  );
};

export default MeshCoreContactQrModal;
