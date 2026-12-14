import { useMemo } from 'react';
import { useSettingsOptional } from '../contexts/SettingsContext';
import { telemetryRangePresets } from '../utils/telemetryRangePresets';

/**
 * Range buttons that fit the configured retention windows (#6829). Outside a
 * SettingsProvider it falls back to the default 7-day buttons.
 */
export function useTelemetryRangePresets(): { label: string; hours: number }[] {
  const s = useSettingsOptional();
  const retentionDays = s?.telemetryRetentionDays;
  const favoriteDays = s?.favoriteTelemetryStorageDays;
  return useMemo(() => telemetryRangePresets(retentionDays, favoriteDays), [retentionDays, favoriteDays]);
}
