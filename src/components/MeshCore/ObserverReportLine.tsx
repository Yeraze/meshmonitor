/**
 * "Heard by 7 observers · MCO (4), TPA (3)" under one of our own sends (#7015):
 * how many CoreScope observers received it, by region. Draws nothing without a
 * result. Classic and Workspace both use it.
 */
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import type { MeshCoreObserverReport } from '../../utils/meshcoreObserverReport';
import styles from './ObserverReportLine.module.css';

export function ObserverReportLine({ report }: { report?: MeshCoreObserverReport | null }) {
  const { t } = useTranslation();
  if (!report) return null;
  const regions = report.regions.map((r) => `${r.code} (${r.count})`).join(', ');
  return (
    <p
      className={styles.line}
      data-testid="mc-observer-report"
      title={t('meshcore.observer_report.tooltip', 'CoreScope observers that received this message')}
    >
      <UiIcon name="visibility" size={13} />
      <span>
        {t('meshcore.observer_report.count', { count: report.count, defaultValue: 'Heard by {{count}} observers' })}
        {regions && ` · ${regions}`}
      </span>
    </p>
  );
}
