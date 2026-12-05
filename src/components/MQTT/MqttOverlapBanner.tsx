/**
 * Advisory banner listing MQTT overlap / loop warnings (#5794 Phase 3). It
 * never blocks a save: forms show it after the save has gone through.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import type { MqttOverlapWarning } from '../../utils/mqttOverlap';
import { MQTT_SETUP_GUIDE_URL } from '../../utils/mqttProxyLink';
import { describeOverlapWarning } from './mqttOverlapText';
import styles from './MqttOverlapBanner.module.css';

interface MqttOverlapBannerProps {
  warnings: readonly MqttOverlapWarning[];
  /** Heading above the list. Defaults to the generic one. */
  title?: string;
}

export const MqttOverlapBanner: React.FC<MqttOverlapBannerProps> = ({ warnings, title }) => {
  const { t } = useTranslation();
  if (warnings.length === 0) return null;
  const onlyInfo = warnings.every((w) => w.severity === 'info');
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
        <ul className={styles.list}>
          {warnings.map((w) => (
            <li
              key={`${w.kind}:${w.reason ?? ''}:${w.sources.map((s) => s.id).join(',')}`}
              className={w.severity === 'info' ? styles.itemInfo : undefined}
            >
              {describeOverlapWarning(t, w)}
            </li>
          ))}
        </ul>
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
