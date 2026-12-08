import type { TFunction } from 'i18next';

/**
 * Label for an auto-traceroute log row's pick reason (#6740). The server
 * stores `scheduled`, `queued: no route` or `queued: hops 2→4`; rows from
 * before the column have none. Shared by Classic's Auto Traceroute section and
 * the Workspace's Auto Traceroute page (#6365).
 */
export const formatPickReason = (
  reason: string | null | undefined,
  t: TFunction,
): string => {
  if (!reason) return '-';
  if (reason === 'scheduled') return t('automation.auto_traceroute.reason_scheduled');
  if (reason === 'queued: no route') return t('automation.auto_traceroute.reason_no_route');
  const hops = /^queued: hops (\d+)→(\d+)$/.exec(reason);
  if (hops) return t('automation.auto_traceroute.reason_hops', { from: hops[1], to: hops[2] });
  return reason;
};
