/**
 * Source-card MQTT overlap badge (#5794 Phase 3). #6753: a button that opens
 * the warnings under the card, where someone who may edit sources can dismiss
 * them. Once every warning on the source is dismissed, it shrinks to a muted
 * "N dismissed" link for those who may restore them.
 */
import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import type { MqttOverlapWarning } from '../../utils/mqttOverlap';
import { describeOverlapWarning } from '../MQTT/mqttOverlapText';
import { MqttOverlapBanner } from '../MQTT/MqttOverlapBanner';
import styles from './MqttOverlapBadge.module.css';

interface MqttOverlapBadgeProps {
  sourceId: string;
  /** The warnings naming this source, dismissed ones included. */
  warnings: readonly MqttOverlapWarning[];
  canDismiss: boolean;
  /** Extra classes from the card, for the shared badge look. */
  className?: string;
}

const MqttOverlapBadge: React.FC<MqttOverlapBadgeProps> = ({ sourceId, warnings, canDismiss, className }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const active = warnings.filter((w) => w.dismissed !== true);
  const dismissedCount = warnings.length - active.length;
  // All dismissed: someone who may restore them gets a quiet "N dismissed"
  // link; everyone else sees nothing.
  const onlyDismissed = active.length === 0;
  if (onlyDismissed && !(canDismiss && dismissedCount > 0)) return null;
  const onlyInfo = active.every((w) => w.severity === 'info');
  const dismissedLabel = t('mqtt_overlap.dismissed_badge', '{{count}} dismissed', { count: dismissedCount });
  const title = onlyDismissed ? dismissedLabel : active.map((w) => describeOverlapWarning(t, w)).join('\n');
  // The card itself is a button: keep clicks and keys inside this control.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <>
      <button
        type="button"
        className={onlyDismissed ? styles.dismissedLink : `${className ?? ''} ${styles.badge}`}
        title={title}
        aria-label={title}
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        data-testid={`mqtt-overlap-${sourceId}`}
        data-severity={onlyDismissed ? 'dismissed' : onlyInfo ? 'info' : 'warning'}
        onKeyDown={stop}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {onlyDismissed ? dismissedLabel : <UiIcon name={onlyInfo ? 'info' : 'alert'} size={12} />}
      </button>
      {open && (
        <div id={detailId} className={styles.detail} onClick={stop} onKeyDown={stop}>
          <MqttOverlapBanner warnings={warnings} canDismiss={canDismiss} initiallyShowDismissed={onlyDismissed} />
        </div>
      )}
    </>
  );
};

export default MqttOverlapBadge;
