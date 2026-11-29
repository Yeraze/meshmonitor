import React, { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { QueryClientContext } from '@tanstack/react-query';
import { chemistryFor, useBatteryChemistryMap, useSetBatteryChemistry } from '../../hooks/useBatteryChemistry';
import {
  BATTERY_CHEMISTRIES,
  DEFAULT_BATTERY_CHEMISTRY,
  isBatteryChemistry,
  type BatteryChemistry,
} from '../../utils/batteryChemistry';

export interface BatteryChemistrySelectProps {
  /** Telemetry node id: Meshtastic `!xxxxxxxx` or MeshCore public key. */
  nodeId: string;
  /** Holds the global `settings:write` grant. Otherwise the value is read-only. */
  canEdit: boolean;
}

/** i18n key + English fallback per chemistry. */
const BATTERY_CHEMISTRY_LABELS: Record<BatteryChemistry, [string, string]> = {
  nmc: ['battery_chemistry.nmc', 'Li-ion (NMC)'],
  lipo: ['battery_chemistry.lipo', 'LiPo'],
  lipo_hv: ['battery_chemistry.lipo_hv', 'LiPo HV (4.35 V)'],
  lifepo4: ['battery_chemistry.lifepo4', 'LiFePO4'],
  unknown: ['battery_chemistry.unknown', 'Unknown (voltage only)'],
};

/**
 * Node-details card for a node's battery chemistry (#6600). Drives the
 * estimated battery percent shown wherever the node reports only voltage.
 */
export const BatteryChemistrySelect: React.FC<BatteryChemistrySelectProps> = (props) =>
  // Needs a QueryClient for the save; render nothing without one (bare tests).
  useContext(QueryClientContext) ? <BatteryChemistrySelectInner {...props} /> : null;

const BatteryChemistrySelectInner: React.FC<BatteryChemistrySelectProps> = ({ nodeId, canEdit }) => {
  const { t } = useTranslation();
  const map = useBatteryChemistryMap();
  const save = useSetBatteryChemistry();
  const current = chemistryFor(map, nodeId) ?? DEFAULT_BATTERY_CHEMISTRY;
  const label = (c: BatteryChemistry) => t(...BATTERY_CHEMISTRY_LABELS[c]);

  return (
    <div className="node-detail-card node-detail-card-2col" data-testid="battery-chemistry">
      <div className="node-detail-label">{t('battery_chemistry.label', 'Battery chemistry')}</div>
      <div className="node-detail-value">
        {canEdit ? (
          <select
            aria-label={t('battery_chemistry.label', 'Battery chemistry')}
            value={current}
            disabled={save.isPending}
            onChange={(e) => {
              const v = e.target.value;
              if (!isBatteryChemistry(v)) return;
              // Choosing the default clears the row, so a later default change applies.
              save.mutate({ nodeId, chemistry: v === DEFAULT_BATTERY_CHEMISTRY ? null : v });
            }}
          >
            {BATTERY_CHEMISTRIES.map((c) => (
              <option key={c} value={c}>
                {label(c)}
              </option>
            ))}
          </select>
        ) : (
          label(current)
        )}
        {save.isError && (
          <span className="node-detail-secondary"> {t('battery_chemistry.save_failed', 'Save failed')}</span>
        )}
      </div>
    </div>
  );
};
