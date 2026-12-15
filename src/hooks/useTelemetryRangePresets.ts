import { useMemo } from 'react';
import { useSettingsOptional } from '../contexts/SettingsContext';
import { telemetryRangePresets, telemetryStoredDays } from '../utils/telemetryRangePresets';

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

/**
 * How far back telemetry may be stored, in days: the longer of the plain and
 * favorites windows (#6829). The custom date picker offers dates this far back.
 */
export function useTelemetryStoredDays(): number {
  const s = useSettingsOptional();
  return telemetryStoredDays(s?.telemetryRetentionDays, s?.favoriteTelemetryStorageDays);
}
