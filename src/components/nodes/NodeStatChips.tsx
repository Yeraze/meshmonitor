import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon, batteryIconName } from '../icons';
import { useBatteryEstimate } from '../../hooks/useBatteryChemistry';

export interface NodeStatChipsProps {
  snr?: number | null;
  rssi?: number | null;
  batteryLevel?: number | null;
  voltage?: number | null;
  hops?: number | null;
  /** Telemetry node id (`!xxxxxxxx` / MeshCore public key). With a voltage and
   *  no batteryLevel, shows a percent estimated from the node's chemistry (#6600). */
  nodeId?: string | null;
  /** Appended inside the hops chip (e.g. a channel hint). */
  hopsSuffix?: React.ReactNode;
  /** Extra chips rendered after the standard ones. */
  children?: React.ReactNode;
}

/** The `.stat` chips (SNR, RSSI, battery, voltage, hops) of a node row. */
export const NodeStatChips: React.FC<NodeStatChipsProps> = ({
  snr,
  rssi,
  batteryLevel,
  voltage,
  hops,
  nodeId,
  hopsSuffix,
  children,
}) => {
  const { t } = useTranslation();
  const estimate = useBatteryEstimate();
  const estimated = batteryLevel == null ? estimate(nodeId, voltage) : null;
  return (
    <>
      {snr != null && (
        <span className="stat" title={t('nodes.snr')}>
          <UiIcon name="wifi" size={14} /> {snr.toFixed(1)}dB
        </span>
      )}
      {rssi != null && (
        <span className="stat" title={t('nodes.rssi')}>
          <UiIcon name="radioSignal" size={14} /> {rssi}dBm
        </span>
      )}
      {batteryLevel != null && (
        <span className="stat" title={batteryLevel === 101 ? t('nodes.plugged_in') : t('nodes.battery_level')}>
          <UiIcon name={batteryIconName(batteryLevel)} size={14} /> {batteryLevel === 101 ? t('nodes.plugged_in') : `${batteryLevel}%`}
        </span>
      )}
      {estimated != null && (
        <span className="stat" title={t('nodes.battery_estimated', 'Estimated from voltage and battery chemistry')}>
          <UiIcon name={batteryIconName(estimated)} size={14} /> ~{estimated}%
        </span>
      )}
      {voltage != null && (
        <span className="stat" title={t('nodes.voltage')}>
          <UiIcon name="zap" size={14} /> {voltage.toFixed(2)}V
        </span>
      )}
      {hops != null && hops < 999 && (
        <span className="stat" title={t('nodes.hops_away')}>
          <UiIcon name="link" size={14} /> {hops} {t('nodes.hop', { count: hops })}
          {hopsSuffix}
        </span>
      )}
      {children}
    </>
  );
};
