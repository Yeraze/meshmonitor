import React from 'react';
import { useTranslation } from 'react-i18next';
import styles from './AppBanners.module.css';
import { UiIcon } from '../icons';
import { txBannerTextKeys } from './useTxBannerDismissal';

interface TxStatusChipProps {
  isTxDisabled: boolean;
  isMeshCore?: boolean;
  /** Shows the full banner again. */
  onRestore: () => void;
}

/**
 * Header chip that stands in for a dismissed Transmit Disabled banner (#6845).
 * The tooltip carries the full banner text; a tap brings the banner back,
 * since a phone has no hover.
 */
export const TxStatusChip: React.FC<TxStatusChipProps> = ({ isTxDisabled, isMeshCore = false, onRestore }) => {
  const { t } = useTranslation();
  const full = t(txBannerTextKeys(isTxDisabled, isMeshCore).full);
  return (
    <button
      type="button"
      className={styles.txChip}
      title={full}
      aria-label={full}
      onClick={onRestore}
      data-testid="tx-status-chip"
    >
      <UiIcon name="alert" size={14} />
      {t(isTxDisabled ? 'banners.tx_chip' : 'banners.tx_chip_udp_relay')}
    </button>
  );
};
