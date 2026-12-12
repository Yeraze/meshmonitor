/**
 * #6800: confirm before turning Lookup-only ON for an existing bridge. Its
 * next retention sweep deletes nodes older than the retention window, with
 * their messages, telemetry and traceroutes, and afterwards it keeps only
 * NodeInfo and map reports. Shared by the Classic and Workspace bridge settings.
 */
import type { TFunction } from 'i18next';
import { resolveLookupRetentionDays } from '../../utils/lookupOnlySource';

export function confirmEnableLookupOnly(t: TFunction, retentionDays: string | undefined): boolean {
  const days = resolveLookupRetentionDays({ lookupRetentionDays: retentionDays });
  return window.confirm(t('mqtt_bridge_config.lookup_only_confirm', { days }));
}
