/**
 * MeshCore contact QR code & signed meshcore:// URL dialog (#6257).
 *
 * Renders a scannable QR code in the official MeshCore mobile app format
 * (`meshcore://contact/add?name=<name>&public_key=<64 hex>&type=<1-4>`, per
 * MeshCore's `docs/qr_codes.md`) directly from known contact metadata — so it
 * works immediately for any node (DB-only, manually added without a stored
 * advert blob, disconnected, or Repeater sources).
 *
 * When a connected Companion export handler is supplied (`onExport`), the
 * dialog also fetches the signed advert biz-card URL (`meshcore://<hex>`) via
 * `/api/sources/:id/meshcore/contacts/:publicKey/export` for clipboard import
 * into MeshMonitor and other MeshCore clients. Reads locally — zero RF airtime.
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
  formatMeshCoreContactAddUrl,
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
  /** Human-readable contact or local node name shown above the QR code and encoded in `contact/add`. */
  contactName: string;
  /** Key passed to `onExport` — a 64-char hex public key or `'self'`. */
  exportKey: string;
  /** 64-char hex public key shown in the summary card and encoded in `contact/add` (falls back to `exportKey` unless `'self'`). */
  displayPublicKey?: string | null;
  /** MeshCore advert device type (1=Companion, 2=Repeater, 3=Room Server, 4=Sensor). */
  advType?: number;
  /** Optional Companion export handler resolving to signed advert bytes (`meshcore://<hex>`). */
  onExport?: (publicKey: string, opts?: ExportContactOptions) => Promise<number[] | null>;
}

type CopyTarget = 'qr' | 'signed';
type ActionErrorKind = 'copy_qr_error' | 'copy_signed_error' | 'download_error';

export const MeshCoreContactQrBody: React.FC<MeshCoreContactQrBodyProps> = ({
  contactName,
  exportKey,
  displayPublicKey,
  advType,
  onExport,
}) => {
  const { t } = useTranslation();
  const hasSignedExporter = typeof onExport === 'function';
  const [signedResult, setSignedResult] = useState<{ key: string; url: string } | null>(null);
  const signedUrl = signedResult && signedResult.key === exportKey ? signedResult.url : null;
  const hasSignedForKey = signedUrl !== null;
  const [signedLoading, setSignedLoading] = useState(hasSignedExporter);
  const [signedFailed, setSignedFailed] = useState(false);
  const [signedServerError, setSignedServerError] = useState<string | null>(null);
  const [failedQrUrl, setFailedQrUrl] = useState<string | null>(null);
  const [actionErrorKind, setActionErrorKind] = useState<ActionErrorKind | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<CopyTarget | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const qrContainerRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyGenRef = useRef(0);
  const mountedRef = useRef(true);
  const onExportRef = useRef(onExport);

  // Sync ref in effect declared before the export effect so it runs first on
  // each render without a render-phase ref write.
  useEffect(() => {
    onExportRef.current = onExport;
  }, [onExport]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const resolvedPublicKey =
    displayPublicKey ?? (exportKey !== 'self' ? exportKey : null);

  const qrUrl = formatMeshCoreContactAddUrl({
    name: contactName,
    publicKey: resolvedPublicKey,
    advType,
  });
  const qrRenderFailed = qrUrl !== null && failedQrUrl === qrUrl;

  useEffect(() => {
    copyGenRef.current += 1;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setSignedResult(null);
    setSignedFailed(false);
    setSignedServerError(null);
    setActionErrorKind(null);
    setCopiedTarget(null);
  }, [exportKey]);

  useEffect(() => {
    if (hasSignedForKey) {
      setSignedLoading(false);
      return;
    }
    const exporter = onExportRef.current;
    if (!exporter) {
      setSignedLoading(false);
      setSignedFailed(false);
      setSignedServerError(null);
      return;
    }

    let cancelled = false;
    let serverError: string | null = null;
    setSignedLoading(true);
    setSignedFailed(false);
    setSignedServerError(null);

    Promise.resolve()
      .then(() =>
        exporter(exportKey, {
          quiet: true,
          onError: (msg) => {
            serverError = msg;
          },
        }),
      )
      .then((bytes) => {
        if (cancelled) return;
        if (!bytes || bytes.length === 0) {
          setSignedServerError(serverError);
          setSignedFailed(true);
          return;
        }
        setSignedResult({ key: exportKey, url: formatMeshCoreContactUrl(bytes) });
      })
      .catch(() => {
        if (cancelled) return;
        setSignedServerError(serverError);
        setSignedFailed(true);
      })
      .finally(() => {
        if (!cancelled) setSignedLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [exportKey, hasSignedExporter, hasSignedForKey, retryNonce]);

  const handleQrError = useCallback(() => {
    setFailedQrUrl(qrUrl);
  }, [qrUrl]);

  const handleCopy = async (target: CopyTarget, value: string | null) => {
    if (!value) return;
    const gen = copyGenRef.current;
    setActionErrorKind(null);
    try {
      if (!(await copyTextToClipboard(value))) throw new Error('Clipboard copy failed');
      if (!mountedRef.current || copyGenRef.current !== gen) return;
      setCopiedTarget(target);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedTarget(null), 2200);
    } catch {
      if (!mountedRef.current || copyGenRef.current !== gen) return;
      setCopiedTarget(null);
      setActionErrorKind(target === 'signed' ? 'copy_signed_error' : 'copy_qr_error');
    }
  };

  const handleDownloadPng = () => {
    if (!qrUrl || qrRenderFailed) return;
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

  const actionErrorText =
    actionErrorKind === 'copy_qr_error' || actionErrorKind === 'copy_signed_error'
      ? t(
          'meshcore.contact_qr.copy_error',
          'Could not copy automatically. Select the URL above to copy it manually.',
        )
      : actionErrorKind === 'download_error'
        ? t('meshcore.contact_qr.download_error', 'Could not download QR image.')
        : null;

  const signedUnavailableText = signedFailed
    ? t(
        'meshcore.contact_qr.signed_unavailable',
        'No signed advert is stored on the radio for this contact — scan the QR code above in the MeshCore app, or wait for a new advert.',
      )
    : null;

  const showSignedSection = hasSignedExporter || signedUrl !== null;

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

      {qrUrl ? (
        <>
          <p className={styles.instructions}>
            {t(
              'meshcore.contact_qr.instructions',
              'Scan this QR code in the MeshCore mobile app to add this contact.',
            )}
          </p>
          {qrRenderFailed ? (
            <p className={styles.error} role="alert">
              {t('meshcore.contact_qr.qr_error', 'Failed to render QR code.')}
            </p>
          ) : (
            <div className={styles.qr} ref={qrContainerRef}>
              <QrCodeCanvas
                value={qrUrl}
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
            value={qrUrl}
            readOnly
            aria-label={t('meshcore.contact_qr.qr_url_label', 'MeshCore app contact URL')}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
          />
          <div className={styles.actions}>
            <button
              type="button"
              className={`${styles.button} ${styles.primary}`}
              onClick={() => void handleCopy('qr', qrUrl)}
            >
              <UiIcon name={copiedTarget === 'qr' ? 'check' : 'copy'} size={15} />
              {copiedTarget === 'qr'
                ? t('meshcore.contact_qr.copied', 'Copied')
                : t('meshcore.contact_qr.copy_qr_url', 'Copy QR URL')}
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
      ) : (
        <p className={styles.error} role="alert">
          {t(
            'meshcore.contact_qr.unavailable',
            'Needs a full public key and known contact type to build a QR code.',
          )}
        </p>
      )}

      {showSignedSection && (
        <div className={styles.signedSection}>
          <div className={styles.signedHeader}>
            <span className={styles.signedTitle}>
              {t('meshcore.contact_qr.signed_title', 'Signed advert URL (MeshMonitor import)')}
            </span>
          </div>
          {signedLoading && (
            <p className={styles.status} role="status">
              {t('meshcore.contact_qr.loading', 'Exporting signed contact from radio…')}
            </p>
          )}
          {!signedLoading && signedUrl && (
            <>
              <input
                type="text"
                className={styles.urlInput}
                value={signedUrl}
                readOnly
                aria-label={t('meshcore.contact_qr.url_label', 'MeshCore signed contact URL')}
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.currentTarget.select()}
              />
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.button}
                  onClick={() => void handleCopy('signed', signedUrl)}
                >
                  <UiIcon name={copiedTarget === 'signed' ? 'check' : 'copy'} size={15} />
                  {copiedTarget === 'signed'
                    ? t('meshcore.contact_qr.copied', 'Copied')
                    : t('meshcore.contact_qr.copy_url', 'Copy URL')}
                </button>
              </div>
            </>
          )}
          {!signedLoading && signedFailed && (
            <div className={styles.signedFallback}>
              <p className={styles.status} title={signedServerError ?? undefined}>
                {signedUnavailableText}
              </p>
              <button
                type="button"
                className={styles.retryButton}
                onClick={() => setRetryNonce((n) => n + 1)}
              >
                <UiIcon name="refresh" size={14} />
                {t('common.retry', 'Retry')}
              </button>
            </div>
          )}
        </div>
      )}

      {actionErrorText && (
        <p className={styles.error} role="alert">{actionErrorText}</p>
      )}
      <span className={styles.srOnly} role="status" aria-live="polite">
        {copiedTarget === 'signed'
          ? `${t('meshcore.contact_qr.url_label', 'MeshCore signed contact URL')}: ${t('meshcore.contact_qr.copied', 'Copied')}`
          : copiedTarget === 'qr'
            ? `${t('meshcore.contact_qr.qr_url_label', 'MeshCore app contact URL')}: ${t('meshcore.contact_qr.copied', 'Copied')}`
            : ''}
      </span>

      <p className={styles.hint}>
        {showSignedSection
          ? t(
              'meshcore.contact_qr.local_hint',
              'Generated locally; signed advert read from the Companion radio. Nothing is sent over the air.',
            )
          : t(
              'meshcore.contact_qr.local_only_hint',
              'Generated locally from known contact info. Nothing is sent over the air.',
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
