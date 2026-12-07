import React from 'react';
import { useTranslation } from 'react-i18next';
import { NumberInput } from '../common/NumberInput';
import { UiIcon } from '../icons';
import {
  AUTO_FLOOD_BUDGET_MAX,
  AUTO_FLOOD_BUDGET_MIN,
  AUTO_FLOOD_BUDGET_WARN_ABOVE,
  estimateAutoPathfindingFloodsPerDay,
  estimateAutoPathfindingPeakHourFloods,
} from '../../utils/meshcoreAutoFloodBudget';
import styles from './MeshCoreAutoFloodBudget.module.css';

/** Last-24 h counters from GET /automation/pathfinding (#6748). */
export interface AutoFloodStatsView {
  budget: number;
  sent: { total: number; pathDiscovery: number; neighbours: number; telemetry: number };
  answered: number;
  gaveUpContacts: number;
  skipped: { pathKnown: number; gaveUp: number; budget: number };
  floodCandidates: number;
}

interface Props {
  budget: number;
  onBudgetChange: (value: number) => void;
  canWrite: boolean;
  intervalMinutes: number;
  repeatHours: number;
  pathDiscoveryEnabled: boolean;
  stats: AutoFloodStatsView | null;
}

/**
 * Daily automatic-flood budget for a MeshCore source (#6748): the input, a
 * shared-infrastructure warning above 24, a floods-per-day estimate from the
 * current settings, and the last-24 h counters.
 */
export const MeshCoreAutoFloodBudget: React.FC<Props> = ({
  budget, onBudgetChange, canWrite, intervalMinutes, repeatHours, pathDiscoveryEnabled, stats,
}) => {
  const { t } = useTranslation();
  // Recomputed on every render, so it tracks unsaved edits to the interval,
  // repeat and budget inputs.
  const estimate = stats ? (() => {
    const candidates = pathDiscoveryEnabled ? stats.floodCandidates : 0;
    const perDay = estimateAutoPathfindingFloodsPerDay({ floodCandidates: candidates, intervalMinutes, repeatHours, budget });
    return {
      perDay,
      perHour: Number((perDay / 24).toPrecision(2)),
      peakHour: estimateAutoPathfindingPeakHourFloods({ floodCandidates: candidates, intervalMinutes, budget }),
    };
  })() : null;

  const statItems: Array<{ key: string; value: number; label: string }> = stats ? [
    { key: 'sent', value: stats.sent.total, label: t('meshcore.automation.flood_budget.stat_sent', 'Floods sent') },
    { key: 'answered', value: stats.answered, label: t('meshcore.automation.flood_budget.stat_answered', 'Discoveries answered') },
    { key: 'path_known', value: stats.skipped.pathKnown, label: t('meshcore.automation.flood_budget.stat_skipped_path_known', 'Skipped: path known') },
    { key: 'gave_up', value: stats.skipped.gaveUp, label: t('meshcore.automation.flood_budget.stat_skipped_gave_up', 'Skipped: gave up') },
    { key: 'budget', value: stats.skipped.budget, label: t('meshcore.automation.flood_budget.stat_skipped_budget', 'Skipped: budget spent') },
  ] : [];

  return (
    <div className={styles.panel} data-testid="meshcore-auto-flood-budget">
      <label htmlFor="meshcoreAutoFloodBudget">
        <strong>{t('meshcore.automation.flood_budget.title', 'Daily automatic-flood budget')}</strong>
        <span className={styles.description}>
          {t('meshcore.automation.flood_budget.description',
            'Most automatic floods this source may send in any 24 hours, shared by path discovery and by neighbour and telemetry requests to nodes with no known path. Requests on a known path and manual actions are not counted. 0 turns automatic floods off.')}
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

      {estimate !== null && (
        <div className={styles.estimate} data-testid="meshcore-auto-flood-estimate" aria-live="polite">
          <strong>
            {t('meshcore.automation.flood_budget.estimate_per_hour',
              'Approximately {{perHour}} floods per hour',
              { perHour: estimate.perHour })}
          </strong>
          {' '}
          {pathDiscoveryEnabled
            ? t('meshcore.automation.flood_budget.estimate_detail',
              '({{perDay}} per day, up to {{peakHour}} in the busiest hour) from path discovery with these settings, for {{candidates}} companions with no known path. Neighbour and telemetry requests to nodes with no known path add more, within the same budget of {{budget}} per day.',
              { perDay: estimate.perDay, peakHour: estimate.peakHour, candidates: stats?.floodCandidates ?? 0, budget })
            : t('meshcore.automation.flood_budget.estimate_detail_no_discovery',
              'from path discovery, which is off. Neighbour and telemetry requests to nodes with no known path can still flood, up to the budget of {{budget}} per day.',
              { budget })}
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
            {t('meshcore.automation.flood_budget.stats_note',
              'Last 24 hours. {{gaveUp}} contacts ignored a discovery and get no more until they are heard again.',
              { gaveUp: stats.gaveUpContacts })}
          </p>
        </>
      )}

      <p className={styles.note}>
        {t('meshcore.automation.flood_budget.passive_tip',
          'Path discovery only targets companions with no known path. Passive traffic (adverts, messages) and MQTT observers give most of the same data without any floods.')}
      </p>
    </div>
  );
};

/**
 * Mesh-impact disclaimer for Auto-Pathfinding. Shown above the settings, outside
 * the dimmed body, so it is readable before the feature is turned on.
 */
export const MeshCoreAutoPathfindingImpactWarning: React.FC = () => {
  const { t } = useTranslation();
  return (
    <div className={styles.impactWarning} role="note" data-testid="meshcore-pathfinding-impact-warning">
      <UiIcon name="alert" size={16} />
      <div>
        <strong>{t('meshcore.automation.pathfinding.impact_title', 'Mesh impact')}</strong>
        <p>
          {t('meshcore.automation.pathfinding.impact_body',
            'Path discovery, and requests to nodes with no known path, are sent as floods. Every repeater that hears a flood re-broadcasts it, so one flood can use airtime across the whole mesh and drain the battery of repeaters other people run, many of them on solar. Some regions run firmware that drops this traffic. Turn this on only if you need it, and keep the budget low.')}
        </p>
      </div>
    </div>
  );
};

/**
 * Red notice above the Auto-Pathfinding settings: the data it gathers also
 * arrives passively, so it adds little while costing the mesh a lot.
 */
export const MeshCoreAutoPathfindingLowValueWarning: React.FC = () => {
  const { t } = useTranslation();
  return (
    <div className={styles.lowValueWarning} role="note" data-testid="meshcore-pathfinding-low-value-warning">
      <UiIcon name="alert" size={18} />
      <div>
        <strong>{t('meshcore.automation.pathfinding.low_value_title', 'You probably do not need this')}</strong>
        <p>
          {t('meshcore.automation.pathfinding.low_value_body',
            'MeshMonitor already collects and shows the same paths and neighbor data passively, from normal mesh traffic and adverts. Turning on Auto-Pathfinding adds very little on top of that, while it adds significantly to mesh congestion.')}
        </p>
      </div>
    </div>
  );
};

