import { useMemo } from 'react';
import { MessageStatusIndicator } from '../MessageStatusIndicator';
import type { UnifiedMessage } from '../../pages/unifiedMessageTypes';
import styles from './UnifiedDeliveryStatus.module.css';

/** Delivery icon for our own sent rows. Own component so its hooks sit before no early return. */
export function UnifiedDeliveryStatus({ msg }: { msg: UnifiedMessage }) {
  const { deliveryState, ackFailed, routingErrorReceived, createdAt } = msg;
  const message = useMemo(
    () => ({ deliveryState, ackFailed, routingErrorReceived, timestamp: new Date(createdAt) }),
    [deliveryState, ackFailed, routingErrorReceived, createdAt],
  );
  return (
    <span className={styles.status}>
      <MessageStatusIndicator message={message} />
    </span>
  );
}
