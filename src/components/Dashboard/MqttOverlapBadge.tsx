/**
 * Source-card MQTT overlap badge (#5794 Phase 3). #6753: a button that opens
 * the warnings under the card, where someone who may edit sources can dismiss
 * them. The badge shows only while a warning naming this source is not
 * dismissed.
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
  if (active.length === 0) return null;
  const onlyInfo = active.every((w) => w.severity === 'info');
  const title = active.map((w) => describeOverlapWarning(t, w)).join('\n');
  // The card itself is a button: keep clicks and keys inside this control.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <>
      <button
        type="button"
        className={`${className ?? ''} ${styles.badge}`}
        title={title}
        aria-label={title}
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        data-testid={`mqtt-overlap-${sourceId}`}
        data-severity={onlyInfo ? 'info' : 'warning'}
        onKeyDown={stop}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <UiIcon name={onlyInfo ? 'info' : 'alert'} size={12} />
      </button>
      {open && (
        <div id={detailId} className={styles.detail} onClick={stop} onKeyDown={stop}>
          <MqttOverlapBanner warnings={warnings} canDismiss={canDismiss} />
        </div>
      )}
    </>
  );
};

export default MqttOverlapBadge;
