/**
 * Advisory banner listing MQTT overlap / loop warnings (#5794 Phase 3). It
 * never blocks a save: forms show it after the save has gone through.
 *
 * #6753: someone who may edit sources can dismiss a warning for everyone, or
 * restore it. Dismissed warnings fold into a "Show" toggle.
 */
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import {
  isDismissableOverlapWarning,
  overlapWarningKey,
  type MqttOverlapWarning,
} from '../../utils/mqttOverlap';
import { MQTT_SETUP_GUIDE_URL } from '../../utils/mqttProxyLink';
import { queryClient } from '../../config/queryClient';
import { setMqttOverlapDismissed } from '../../hooks/useMqttOverlapWarnings';
import { describeOverlapWarning } from './mqttOverlapText';
import styles from './MqttOverlapBanner.module.css';

interface MqttOverlapBannerProps {
  warnings: readonly MqttOverlapWarning[];
  /** Heading above the list. Defaults to the generic one. */
  title?: string;
  /** The viewer holds sources:write, so may dismiss and restore warnings. */
  canDismiss?: boolean;
  /** Start with dismissed warnings listed (opened from an "N dismissed" link). */
  initiallyShowDismissed?: boolean;
}

export const MqttOverlapBanner: React.FC<MqttOverlapBannerProps> = ({ warnings, title, canDismiss = false, initiallyShowDismissed = false }) => {
  const { t } = useTranslation();
  // Local result of a dismiss/restore, so the banner updates before a refetch.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [showDismissed, setShowDismissed] = useState(initiallyShowDismissed);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const isDismissed = (w: MqttOverlapWarning) => overrides[overlapWarningKey(w)] ?? w.dismissed === true;
  const active = warnings.filter((w) => !isDismissed(w));
  const dismissedCount = warnings.length - active.length;
  const shown = showDismissed ? warnings : active;
  if (warnings.length === 0) return null;

  // Dismissed items are accepted, so they do not raise the banner to a warning.
  const onlyInfo = shown.every((w) => w.severity === 'info' || isDismissed(w));

  const toggle = async (w: MqttOverlapWarning) => {
    const key = overlapWarningKey(w);
    const next = !isDismissed(w);
    setBusyKey(key);
    setFailed(false);
    try {
      await setMqttOverlapDismissed(queryClient, key, next);
      setOverrides((o) => ({ ...o, [key]: next }));
    } catch {
      setFailed(true);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div
      className={`${styles.banner}${onlyInfo ? ` ${styles.info}` : ''}`}
      role="status"
      data-testid="mqtt-overlap-banner"
    >
      <UiIcon name={onlyInfo ? 'info' : 'alert'} size={16} className={styles.icon} />
      <div className={styles.body}>
        <p className={styles.title}>
          {title ?? t('mqtt_overlap.title', 'Possible MQTT overlap')}
        </p>
        {shown.length > 0 && (
          <ul className={styles.list}>
            {shown.map((w) => {
              const key = overlapWarningKey(w);
              const dismissed = isDismissed(w);
              const itemClass = [
                w.severity === 'info' ? styles.itemInfo : '',
                dismissed ? styles.itemDismissed : '',
              ].filter(Boolean).join(' ');
              return (
                <li key={`${key}:${w.reason ?? ''}`} className={itemClass || undefined}>
                  <span>{describeOverlapWarning(t, w)}</span>
                  {canDismiss && isDismissableOverlapWarning(w) && (
                    <button
                      type="button"
                      className={styles.dismiss}
                      onClick={() => void toggle(w)}
                      disabled={busyKey === key}
                    >
                      {dismissed
                        ? t('mqtt_overlap.restore', 'Restore')
                        : t('mqtt_overlap.dismiss', 'Dismiss')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {dismissedCount > 0 && (
          <p className={styles.footer}>
            {t('mqtt_overlap.dismissed_count', '{{count}} dismissed.', { count: dismissedCount })}{' '}
            <button type="button" className={styles.linkButton} onClick={() => setShowDismissed((v) => !v)}>
              {showDismissed ? t('mqtt_overlap.hide_dismissed', 'Hide') : t('mqtt_overlap.show_dismissed', 'Show')}
            </button>
          </p>
        )}
        {failed && (
          <p className={styles.error} role="alert">
            {t('mqtt_overlap.dismiss_failed', 'Could not save. Try again.')}
          </p>
        )}
        <p className={styles.footer}>
          {t('mqtt_overlap.advisory', 'These are warnings only. Nothing was blocked.')}{' '}
          <a href={`${MQTT_SETUP_GUIDE_URL}#overlap-warnings`} target="_blank" rel="noopener noreferrer">
            {t('mqtt_overlap.learn_more', 'What these mean')}
          </a>
        </p>
      </div>
    </div>
  );
};

export default MqttOverlapBanner;
