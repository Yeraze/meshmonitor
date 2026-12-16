import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConfigIssue } from '../../hooks/useSecurityCheck';
import './AppBanners.css';
import styles from './AppBanners.module.css';
import { UiIcon } from '../icons';
import { txBannerTextKeys } from './useTxBannerDismissal';

/** Matches the server's `detectDeploymentMethod()` (src/server/utils/deployment.ts). */
export type DeploymentMethod = 'docker' | 'lxc' | 'kubernetes' | 'manual';

const UPDATING_DOCS_URL = 'https://yeraze.github.io/meshmonitor/configuration/updating';

/** localStorage key for the per-version dismissal of the update banner. */
export const DISMISSED_UPDATE_VERSION_KEY = 'meshmonitor_dismissed_update_version';

/**
 * localStorage key prefix for a dismissed config-issue banner (#6642). The
 * value is the message that was dismissed, so a changed message shows again.
 */
export const DISMISSED_CONFIG_ISSUE_KEY_PREFIX = 'meshmonitor_dismissed_config_issue:';

interface AppBannersProps {
  isTxDisabled: boolean;
  /**
   * Radio TX is off but UDP Broadcast relays sends through a LAN peer (#4394).
   * Mutually exclusive with `isTxDisabled` — sends work, so the banner says so
   * rather than claiming the device cannot send.
   */
  isUdpRelay?: boolean;
  /**
   * True when the current source is MeshCore. MeshCore has no LoRa
   * Configuration screen, so the TX-disabled banner swaps to the
   * receive-only wording that points at MeshCore Settings instead (#4547
   * Phase 2 WP5). Does not affect `showTxBanner` or any offset arithmetic.
   */
  isMeshCore?: boolean;
  /**
   * #6181: the Meshtastic node has LoRaConfig.transparent_mode on, so it hands
   * up raw encrypted frames and MeshMonitor decodes and sends nothing.
   */
  isTransparentMode?: boolean;
  /** #6845: the user hid the TX banner for this source (see useTxBannerDismissal). */
  txBannerDismissed?: boolean;
  /** #6845: hides the TX banner. Without it the banner has no close button. */
  onDismissTxBanner?: () => void;
  configIssues: ConfigIssue[];
  updateAvailable: boolean;
  latestVersion: string;
  releaseUrl: string;
  deploymentMethod: DeploymentMethod;
}

function readDismissedVersion(): string | null {
  try {
    return localStorage.getItem(DISMISSED_UPDATE_VERSION_KEY);
  } catch {
    return null;
  }
}

function readDismissedIssue(type: string): string | null {
  try {
    return localStorage.getItem(DISMISSED_CONFIG_ISSUE_KEY_PREFIX + type);
  } catch {
    return null;
  }
}

export const AppBanners: React.FC<AppBannersProps> = ({
  isTxDisabled,
  isUdpRelay = false,
  isMeshCore = false,
  isTransparentMode = false,
  txBannerDismissed = false,
  onDismissTxBanner,
  configIssues,
  updateAvailable,
  latestVersion,
  releaseUrl,
  deploymentMethod,
}) => {
  const { t } = useTranslation();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(readDismissedVersion);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  // Dismissals made this session, by issue type; storage covers earlier ones.
  const [dismissedIssues, setDismissedIssues] = useState<Record<string, string>>({});
  const visibleIssues = configIssues.filter(
    issue => (dismissedIssues[issue.type] ?? readDismissedIssue(issue.type)) !== issue.message
  );

  const handleDismissIssue = (issue: ConfigIssue) => {
    try {
      localStorage.setItem(DISMISSED_CONFIG_ISSUE_KEY_PREFIX + issue.type, issue.message);
    } catch {
      // Storage unavailable: hidden for this session only.
    }
    setDismissedIssues(prev => ({ ...prev, [issue.type]: issue.message }));
  };

  // Re-sync from storage if another tab dismissed/cleared it.
  useEffect(() => {
    setDismissedVersion(readDismissedVersion());
  }, [latestVersion]);

  const showUpdateBanner = updateAvailable && !!latestVersion && latestVersion !== dismissedVersion;

  const handleDismissUpdate = () => {
    try {
      localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, latestVersion);
    } catch {
      // localStorage unavailable (private browsing, quota, etc.) — dismissal
      // just won't persist across reloads, which is a harmless degradation.
    }
    setDismissedVersion(latestVersion);
  };

  const renderUpdateInstructions = () => {
    switch (deploymentMethod) {
      case 'docker':
        return (
          <>
            <code className="update-banner-command">
              docker compose pull && docker compose up -d
            </code>
            <span>
              {t('banners.update_docker_watchtower')}{' '}
              <a href={UPDATING_DOCS_URL} target="_blank" rel="noopener noreferrer">
                {t('banners.update_guide_link')}
              </a>
            </span>
          </>
        );
      case 'lxc':
        return <span>{t('banners.update_lxc')}</span>;
      case 'kubernetes':
        return <span>{t('banners.update_kubernetes')}</span>;
      case 'manual':
      default:
        return (
          <span>
            {t('banners.update_manual')}{' '}
            <a href={UPDATING_DOCS_URL} target="_blank" rel="noopener noreferrer">
              {t('banners.update_guide_link')}
            </a>
          </span>
        );
    }
  };

  // At most one TX banner shows: either sends are blocked, or the radio is off
  // but UDP Broadcast relays them (#4394). Both occupy the same slot, so the
  // offsets below count them as one.
  const showTxBanner = (isTxDisabled || isUdpRelay) && !txBannerDismissed;
  const txText = txBannerTextKeys(isTxDisabled, isMeshCore);
  // Banners stacked above the config-issue and update banners.
  const fixedBannersAbove = [showTxBanner, isTransparentMode].filter(Boolean).length;
  const offsetFor = (bannersAbove: number) =>
    bannersAbove === 0
      ? 'var(--app-header-height)'
      : `calc(var(--app-header-height) + (var(--banner-height) * ${bannersAbove}))`;

  return (
    <>
      {/* TX Disabled / UDP-relay Warning Banner */}
      {showTxBanner && (
        <div
          className="warning-banner"
          data-testid="tx-banner"
          style={{ top: 'var(--app-header-height)' }}
        >
          <UiIcon name="alert" />{' '}
          <span className={styles.txFull}>{t(txText.full)}</span>
          {/* One line on a phone, where the full text covered the page (#6845). */}
          <span className={styles.txShort} title={t(txText.full)}>
            {t(txText.short)}
          </span>
          {onDismissTxBanner && (
            <button
              className="banner-dismiss config-issue-dismiss"
              onClick={onDismissTxBanner}
              aria-label={t('banners.tx_dismiss')}
            >
              <UiIcon name="close" size={16} />
            </button>
          )}
        </div>
      )}

      {/* LoRa transparent mode Warning Banner (#6181) */}
      {isTransparentMode && (
        <div
          className="warning-banner"
          role="alert"
          data-testid="transparent-mode-banner"
          style={{ top: offsetFor(showTxBanner ? 1 : 0) }}
        >
          <UiIcon name="alert" /> {t('banners.transparent_mode')}
        </div>
      )}

      {/* Configuration Issue Warning Banners */}
      {visibleIssues.map((issue, index) => {
        // Calculate how many banners are above this one
        const topOffset = offsetFor(fixedBannersAbove + index);

        return (
          <div key={issue.type} className="warning-banner" style={{ top: topOffset }}>
            <UiIcon name="alert" /> {t('banners.config_error')}: {issue.message}{' '}
            <a
              href={issue.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: 'inherit', textDecoration: 'underline' }}
            >
              {t('banners.learn_more')} <UiIcon name="forward" size={14} />
            </a>
            <button
              className="banner-dismiss config-issue-dismiss"
              onClick={() => handleDismissIssue(issue)}
              aria-label={t('banners.config_dismiss')}
            >
              <UiIcon name="close" size={16} />
            </button>
          </div>
        );
      })}

      {/* Update Available Banner */}
      {showUpdateBanner &&
        (() => {
          // Calculate total warning banners above the update banner
          const topOffset = offsetFor(fixedBannersAbove + visibleIssues.length);

          return (
            <div className="update-banner" style={{ top: topOffset }}>
              <div className="update-banner-row">
                <span><UiIcon name="notifications" /> {t('banners.update_available', { version: latestVersion })}</span>
                <a
                  href={releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="update-banner-link"
                >
                  {t('banners.view_release_notes')} <UiIcon name="forward" size={14} />
                </a>
                <button
                  className="update-banner-toggle"
                  onClick={() => setDetailsExpanded(prev => !prev)}
                  aria-expanded={detailsExpanded}
                >
                  {detailsExpanded ? t('banners.update_hide_details') : t('banners.update_show_details')}
                </button>
                <button
                  className="banner-dismiss"
                  onClick={handleDismissUpdate}
                  aria-label={t('banners.update_dismiss')}
                >
                  ×
                </button>
              </div>
              {detailsExpanded && (
                <div className="update-banner-details">{renderUpdateInstructions()}</div>
              )}
            </div>
          );
        })()}
    </>
  );
};
