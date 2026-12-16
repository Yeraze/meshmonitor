/**
 * #6800: confirm before turning Lookup-only ON for an existing bridge. Its
 * next retention sweep deletes nodes older than the retention window, with
 * their messages, telemetry and traceroutes, and afterwards it keeps only
 * NodeInfo and map reports. Shared by the Classic and Workspace bridge settings.
 *
 * #6841: the settings pages ask in the app's own confirm dialog, not
 * `window.confirm`, which iOS Safari could swallow and leave the box unchecked.
 * This helper only builds the dialog's text.
 */
import type { TFunction } from 'i18next';
import { resolveLookupRetentionDays } from '../../utils/lookupOnlySource';

export function lookupOnlyConfirmMessage(t: TFunction, retentionDays: string | undefined): string {
  const days = resolveLookupRetentionDays({ lookupRetentionDays: retentionDays });
  return t('mqtt_bridge_config.lookup_only_confirm', { days });
}
