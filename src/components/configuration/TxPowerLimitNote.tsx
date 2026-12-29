import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import { regionPowerLimitDbm } from './constants';
import styles from './LoRaConfigSection.module.css';

interface TxPowerLimitNoteProps {
  region: number;
  txPower: number;
  isLicensed: boolean;
}

/** What the firmware does with the transmit power in this region (#6961). */
export const TxPowerLimitNote: React.FC<TxPowerLimitNoteProps> = ({ region, txPower, isLicensed }) => {
  const { t } = useTranslation();
  const limit = regionPowerLimitDbm(region);
  if (limit === null) return null;
  return (
    <>
      <span className={styles.recipeNote}>
        {isLicensed
          ? t('lora_config.tx_power_limit_licensed', { limit })
          : t('lora_config.tx_power_limit', { limit })}
      </span>
      {!isLicensed && txPower > limit && (
        <span role="alert" className={styles.presetWarning}>
          <UiIcon name="alert" size={16} />
          <span>{t('lora_config.tx_power_over_limit', { limit, power: txPower })}</span>
        </span>
      )}
    </>
  );
};
