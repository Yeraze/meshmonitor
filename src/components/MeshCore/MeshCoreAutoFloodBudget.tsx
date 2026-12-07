import React from 'react';
import { useTranslation } from 'react-i18next';
import { NumberInput } from '../common/NumberInput';
import { UiIcon } from '../icons';
import {
  AUTO_FLOOD_BUDGET_MAX,
  AUTO_FLOOD_BUDGET_MIN,
  AUTO_FLOOD_BUDGET_WARN_ABOVE,
} from '../../utils/meshcoreAutoFloodBudget';
import styles from './MeshCoreAutoFloodBudget.module.css';

/** Last-24 h counters from GET /automation/flood-budget (#6748). */
export interface AutoFloodStatsView {
  budget: number;
  sent: { total: number; neighbours: number; telemetry: number };
  skipped: { budget: number };
}

interface Props {
  budget: number;
  onBudgetChange: (value: number) => void;
  canWrite: boolean;
  stats: AutoFloodStatsView | null;
}

/**
 * Daily automatic-flood budget for a MeshCore source (#6748): the input, a
 * shared-infrastructure warning above 24, and the last-24 h counters.
 */
export const MeshCoreAutoFloodBudget: React.FC<Props> = ({
  budget, onBudgetChange, canWrite, stats,
}) => {
  const { t } = useTranslation();
  const statItems: Array<{ key: string; value: number; label: string }> = stats ? [
    { key: 'sent', value: stats.sent.total, label: t('meshcore.automation.flood_budget.stat_sent', 'Floods sent') },
    { key: 'neighbours', value: stats.sent.neighbours, label: t('meshcore.automation.flood_budget.stat_neighbours', 'Neighbor requests') },
    { key: 'telemetry', value: stats.sent.telemetry, label: t('meshcore.automation.flood_budget.stat_telemetry', 'Telemetry requests') },
    { key: 'budget', value: stats.skipped.budget, label: t('meshcore.automation.flood_budget.stat_skipped_budget', 'Skipped: budget spent') },
  ] : [];

  return (
    <div className={styles.panel} data-testid="meshcore-auto-flood-budget">
      <label htmlFor="meshcoreAutoFloodBudget">
        <strong>{t('meshcore.automation.flood_budget.title', 'Daily automatic-flood budget')}</strong>
        <span className={styles.description}>
          {t('meshcore.automation.flood_budget.description_v2',
            'Most automatic floods this source may send in any 24 hours, shared by neighbor and telemetry requests to nodes with no known path. Requests on a known path and manual actions are not counted. 0 turns automatic floods off.')}
        </span>
      </label>
      <NumberInput
        id="meshcoreAutoFloodBudget"
        min={AUTO_FLOOD_BUDGET_MIN}
        max={AUTO_FLOOD_BUDGET_MAX}
        integer
        value={budget}
        onChange={onBudgetChange}
        disabled={!canWrite}
        className={`setting-input ${styles.input}`}
      />

      {budget > AUTO_FLOOD_BUDGET_WARN_ABOVE && (
        <div className={styles.warning} role="note">
          <UiIcon name="alert" size={14} />
          <span>
            {t('meshcore.automation.flood_budget.warning',
              'Each flood is re-broadcast by every repeater in range. That is shared, often solar-powered infrastructure other people run; keep this low.')}
          </span>
        </div>
      )}

      {stats && (
        <>
          <div className={styles.stats} aria-label={t('meshcore.automation.flood_budget.stats_title', 'Last 24 hours')}>
            {statItems.map(item => (
              <div key={item.key} className={styles.stat}>
                <div className={styles.statValue}>{item.value}</div>
                <div className={styles.statLabel}>{item.label}</div>
              </div>
            ))}
          </div>
          <p className={styles.note}>
            {t('meshcore.automation.flood_budget.stats_note_24h', 'Last 24 hours.')}
          </p>
        </>
      )}

      <p className={styles.note}>
        {t('meshcore.automation.flood_budget.passive_tip_v2',
          'Passive traffic (adverts, messages) and MQTT observers give most of the same data without any floods.')}
      </p>
    </div>
  );
};
