/**
 * Live panel for a host-GPS walkabout (#6604). The server reads the fixes, so
 * this panel only shows what the polled live endpoint reports; closing the
 * page does not stop the session.
 */
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import { formatClock } from '../../utils/walkaboutFormat';
import { WALKABOUT_MAX_ACCURACY_M, WALKABOUT_WARN_ACCURACY_M } from '../../utils/walkabout';
import type { WalkaboutHostGpsStatus, WalkaboutSessionDto, WalkaboutSkipCounts } from '../../types/walkabout';
import styles from './WalkaboutReport.module.css';

/** A fix older than this reads as "no recent fix". */
const STALE_FIX_MS = 30_000;

interface Props {
  session: WalkaboutSessionDto;
  hostGps: WalkaboutHostGpsStatus | null;
  skipped: WalkaboutSkipCounts | null;
  now: number;
  canStop: boolean;
  stopping: boolean;
  stopError: string | null;
  onStop: () => void;
}

export function WalkaboutHostLive({ session, hostGps, skipped, now, canStop, stopping, stopError, onStop }: Props) {
  const { t } = useTranslation();
  const accuracy = hostGps?.accuracyM ?? null;
  const fixAge = hostGps?.fixAgeMs ?? null;

  const statusLine = (): { warn: boolean; text: string } => {
    if (!hostGps) return { warn: true, text: t('analysis.walkabout.host_status_unknown', 'Host GPS status is not available on this server.') };
    if (hostGps.state === 'error') {
      return { warn: true, text: t('analysis.walkabout.host_status_error', 'Host GPS is not connected: {{error}}. Retrying.', { error: hostGps.error ?? '?' }) };
    }
    if (hostGps.state === 'connecting') return { warn: true, text: t('analysis.walkabout.host_status_connecting', 'Connecting to the host GPS.') };
    if (fixAge == null || fixAge > STALE_FIX_MS) {
      return { warn: true, text: t('analysis.walkabout.host_status_no_fix', 'Connected, waiting for a GPS fix.') };
    }
    return { warn: false, text: t('analysis.walkabout.host_status_ok', 'Host GPS fix {{seconds}} s old at the last check.', { seconds: Math.round(fixAge / 1000) }) };
  };
  const status = statusLine();

  return (
    <section className={styles.panel} data-testid="walkabout-host-live">
      <h3 className={styles.panelTitle}>{t('analysis.walkabout.host_live_title', 'Walkabout running (host GPS)')}</h3>
      <dl className={styles.stats}>
        <div className={styles.stat}>
          <dt>{t('analysis.walkabout.elapsed', 'Elapsed')}</dt>
          <dd>{formatClock(now - session.startedAt)}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{t('analysis.walkabout.remaining', 'Auto-ends in')}</dt>
          <dd>{formatClock(session.endsAt - now)}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{t('analysis.walkabout.samples', 'Samples')}</dt>
          <dd data-testid="walkabout-host-samples">{session.sampleCount}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{t('analysis.walkabout.receptions', 'Receptions')}</dt>
          <dd>{session.receptionCount}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{t('analysis.walkabout.nodes', 'Nodes heard')}</dt>
          <dd>{session.nodeCount}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{t('analysis.walkabout.accuracy', 'GPS accuracy')}</dt>
          <dd data-testid="walkabout-host-accuracy">{accuracy == null ? '–' : `${Math.round(accuracy)} m`}</dd>
        </div>
      </dl>
      <p className={status.warn ? styles.warn : styles.note} role="status" data-testid="walkabout-host-status">
        <UiIcon name={status.warn ? 'alert' : 'info'} size={16} /> {status.text}
      </p>
      {accuracy != null && accuracy > WALKABOUT_MAX_ACCURACY_M && (
        <p className={styles.warn} role="status">
          <UiIcon name="alert" size={16} />
          {t('analysis.walkabout.accuracy_wait', 'Waiting for a better GPS fix. Fixes worse than 100 m are not sent.')}
        </p>
      )}
      {accuracy != null && accuracy > WALKABOUT_WARN_ACCURACY_M && accuracy <= WALKABOUT_MAX_ACCURACY_M && (
        <p className={styles.warn} role="status">
          <UiIcon name="alert" size={16} />
          {t('analysis.walkabout.accuracy_warn', 'GPS accuracy is poor (over 30 m). Coverage points will be rough.')}
        </p>
      )}
      {skipped && (skipped.noFix + skipped.relayAmbiguous + skipped.relayUnknown + skipped.noSender) > 0 && (
        <p className={styles.note}>
          {t('analysis.walkabout.skipped', 'Not counted: {{noFix}} without a fresh fix, {{relay}} relayed by an unknown or shared relay, {{noSender}} without a sender.', {
            noFix: skipped.noFix,
            relay: skipped.relayAmbiguous + skipped.relayUnknown,
            noSender: skipped.noSender,
          })}
        </p>
      )}
      <p className={styles.note}>
        <UiIcon name="info" size={16} />{' '}
        {t('analysis.walkabout.host_live_close_ok', 'You can close this page. The server keeps recording until someone stops the session or 2 hours pass.')}
      </p>
      {stopError && <p className={styles.error} role="alert">{stopError}</p>}
      {canStop && (
        <div className={styles.actions}>
          <button type="button" className={styles.danger} disabled={stopping} onClick={onStop} data-testid="walkabout-host-stop">
            <UiIcon name="close" size={16} /> {t('analysis.walkabout.stop', 'Stop')}
          </button>
        </div>
      )}
    </section>
  );
}
