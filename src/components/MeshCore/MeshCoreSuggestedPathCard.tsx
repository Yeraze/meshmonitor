/**
 * Suggested DM path for a MeshCore contact (#6634).
 *
 * Shows the route the path suggester found (our node → repeaters → contact),
 * how reliable it looks and the evidence behind it, beside the current path.
 * Apply installs it through the existing out-path route; Edit opens the path
 * editor pre-filled with it. Nothing is sent over the air.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import type { PathSuggestion, PathEvaluation } from '../../server/services/meshcorePathSuggester.js';
import { UiIcon } from '../icons';
import styles from './MeshCoreSuggestedPathCard.module.css';

interface Props {
  contactName: string;
  data: PathSuggestion | null;
  loading: boolean;
  error: string | null;
  applying: boolean;
  onApply: (evaluation: PathEvaluation) => void;
  onEdit: (evaluation: PathEvaluation) => void;
  onClose: () => void;
}

const pct = (r: number) => `${Math.round(r * 100)}%`;

export const MeshCoreSuggestedPathCard: React.FC<Props> = ({
  contactName, data, loading, error, applying, onApply, onEdit, onClose,
}) => {
  const { t } = useTranslation();

  const route = (ev: PathEvaluation) => (
    <div className={styles.route}>
      <span className={styles.hop}>{t('meshcore.suggested_path.you', 'You')}</span>
      {ev.hops.map((h) => (
        <React.Fragment key={h.publicKey}>
          <span className={styles.arrow} aria-hidden="true"><UiIcon name="chevronRight" /></span>
          <span
            className={`${styles.hop} ${h.ambiguous ? styles.ambiguous : ''}`}
            title={h.ambiguous
              ? t('meshcore.suggested_path.ambiguous_hop', 'Another known repeater shares this hop ID, so it may relay too.')
              : h.publicKey}
          >
            {h.name || h.publicKey.slice(0, 8)}
            <span className={styles.token}>{h.token}</span>
          </span>
        </React.Fragment>
      ))}
      <span className={styles.arrow} aria-hidden="true"><UiIcon name="chevronRight" /></span>
      <span className={styles.hop}>{contactName}</span>
    </div>
  );

  let body: React.ReactNode;
  if (loading) {
    body = <div className={styles.meta}>{t('meshcore.suggested_path.loading', 'Looking for a better path…')}</div>;
  } else if (error) {
    body = <div className={styles.error}>{error}</div>;
  } else if (!data || !data.suggestion) {
    body = (
      <div className={styles.meta}>
        {t(
          'meshcore.suggested_path.no_route',
          'Not enough path data to suggest a route yet. MeshMonitor learns from routes it hears, neighbour lists, traces and your DMs.',
        )}
      </div>
    );
  } else {
    const s = data.suggestion;
    const ambiguous = s.hops.some((h) => h.ambiguous);
    body = (
      <>
        {s.hops.length === 0
          ? <div>{t('meshcore.suggested_path.direct', 'Direct (no repeaters): this contact hears you without a relay.')}</div>
          : route(s)}
        <div className={styles.meta}>
          {t('meshcore.suggested_path.summary', '{{hops}} hops · estimated {{reliability}} reliable', {
            hops: s.hops.length,
            reliability: pct(s.reliability),
          })}
          {data.current.evaluation && !data.sameAsCurrent && (
            <>
              {' · '}
              {t('meshcore.suggested_path.current_summary', 'current path: {{hops}} hops, {{reliability}}', {
                hops: data.current.evaluation.hops.length,
                reliability: pct(data.current.evaluation.reliability),
              })}
            </>
          )}
        </div>
        <div className={styles.meta}>
          {t('meshcore.suggested_path.based_on', 'Based on {{links}} known links and {{attempts}} of your recent DM attempts.', {
            links: data.stats.links,
            attempts: data.stats.dmAttempts,
          })}
        </div>
        {ambiguous && (
          <div className={styles.warning}>
            {t('meshcore.suggested_path.ambiguous_warning', 'A hop ID on this path is shared with another repeater. A wider hop size avoids that.')}
          </div>
        )}
        {data.sameAsCurrent ? (
          <div className={styles.meta}>
            {t('meshcore.suggested_path.same_as_current', 'This contact already uses this path.')}
          </div>
        ) : (
          <div className={styles.actions}>
            <button type="button" className="btn-primary" onClick={() => onApply(s)} disabled={applying}>
              {applying ? t('meshcore.suggested_path.applying', 'Applying…') : t('meshcore.suggested_path.apply', 'Apply')}
            </button>
            <button type="button" className="btn-secondary" onClick={() => onEdit(s)} disabled={applying}>
              {t('meshcore.suggested_path.edit', 'Edit…')}
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="node-detail-card node-detail-card-2col">
      <div className="node-detail-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        {t('meshcore.suggested_path.title', 'Suggested path')}
        <button type="button" className="btn-secondary" onClick={onClose} aria-label={t('common.close', 'Close')}>
          {t('common.close', 'Close')}
        </button>
      </div>
      <div className={`node-detail-value ${styles.card}`}>{body}</div>
    </div>
  );
};
