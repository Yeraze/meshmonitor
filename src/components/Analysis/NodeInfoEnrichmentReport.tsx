/**
 * NodeInfoEnrichmentReport — cross-source NodeInfo enrichment analysis + apply.
 *
 * Finds nodes seen on multiple sources where one source is missing NodeInfo
 * fields (longName, hwModel, role, ...) that another source already has, and
 * lets the user copy the missing fields over — per-row or in bulk.
 *
 * Backend contract (Phase 1, #3837):
 *  - GET  /api/nodes/enrichment/analysis  -> { success, data: EnrichmentAnalysis }
 *  - POST /api/nodes/enrichment/apply     -> { success, data: ApplyResult }
 * `ApiService.request()` returns the raw envelope and does NOT unwrap `data`
 * (CLAUDE.md gotcha) — every call here reads `body.data` explicitly.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import { nodeInfoFieldLabel } from '../../utils/nodeInfoFields';
import { CopyNodeInfoModal } from '../CopyNodeInfoModal';
import { formatRelativeTime } from '../../utils/datetime';
import { ANALYSIS_KEY, fieldSourcesTitle, useNodeInfoEnrichment } from './useNodeInfoEnrichment';
import styles from './NodeInfoEnrichmentReport.module.css';

const NodeInfoEnrichmentReport: React.FC = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const {
    data, isLoading, error, isFetching, applyMutation, rows, pushToNodeDb, setPushToNodeDb, inFlightRowKey,
    previewRow, setPreviewRow, handleFixRow, handleFixAll,
  } = useNodeInfoEnrichment();

  const summary = data?.summary;

  return (
    <>
      <div>
        <h2 className="reports-section__title">
          <UiIcon name="identity" size={22} />
          {t('analysis.enrichment.title', 'NodeInfo Enrichment')}
        </h2>
        <p className="reports-section__subtitle">
          {t(
            'analysis.enrichment.description',
            'Fill blank NodeInfo fields (name, hardware, role, …) for nodes seen on multiple sources by copying from a source that already has the data.',
          )}
        </p>
      </div>

      {isLoading && (
        <div className="reports-banner">
          {t('analysis.enrichment.loading', 'Analyzing NodeInfo across sources…')}
        </div>
      )}

      {error && (
        <div className="reports-banner reports-banner--error">
          {(error as Error).message}
        </div>
      )}

      {!isLoading && !error && rows.length === 0 && (
        <div className="reports-banner reports-banner--empty">
          <div>{t('analysis.enrichment.empty', 'No nodes need enrichment.')}</div>
          <div className="reports-banner__hint">
            {t(
              'analysis.enrichment.empty_hint',
              "Enrichment compares NodeInfo across the sources you can read. If you're signed out or only have access to one source, sign in to see more.",
            )}
          </div>
        </div>
      )}

      {!isLoading && !error && rows.length > 0 && (
        <>
          <div className="reports-stats">
            <Stat label={t('analysis.enrichment.stat_nodes', 'Nodes')} value={String(summary?.nodeCount ?? 0)} />
            <Stat label={t('analysis.enrichment.stat_targets', 'Targets')} value={String(summary?.targetCount ?? 0)} />
            <Stat label={t('analysis.enrichment.stat_fields', 'Fillable fields')} value={String(summary?.fieldCount ?? 0)} />
          </div>

          <div className="reports-panel">
            <div className="reports-controls">
              <div className="reports-enrichment__push">
                <label>
                  <input
                    type="checkbox"
                    checked={pushToNodeDb}
                    onChange={(e) => setPushToNodeDb(e.target.checked)}
                    disabled={applyMutation.isPending}
                  />
                  {t('analysis.enrichment.push_to_device', 'Also push to device NodeDB')}
                </label>
                <span className="reports-enrichment__push-help">
                  {t(
                    'analysis.enrichment.push_to_device_help',
                    'Sends the copied fields to the target device over the mesh, in addition to updating the local database.',
                  )}
                </span>
              </div>
              <button
                type="button"
                className="reports-btn"
                onClick={handleFixAll}
                disabled={applyMutation.isPending || rows.length === 0}
              >
                <UiIcon name="sparkles" size={16} />
                {applyMutation.isPending && inFlightRowKey === null
                  ? t('analysis.enrichment.fixing_all', 'Fixing…')
                  : t('analysis.enrichment.fix_all', 'Fix All')}
              </button>
              <button
                type="button"
                className="reports-btn reports-btn--ghost"
                onClick={() => void qc.invalidateQueries({ queryKey: ANALYSIS_KEY })}
                disabled={isFetching}
              >
                <UiIcon name="refresh" size={16} />
                {t('analysis.enrichment.refresh', 'Refresh')}
              </button>
            </div>
          </div>

          <div className="reports-table-wrap">
            <table className="reports-table">
              <thead>
                <tr>
                  <th>{t('analysis.enrichment.col_node', 'Node')}</th>
                  <th>{t('analysis.enrichment.col_target', 'Target source')}</th>
                  <th>{t('analysis.enrichment.col_fields', 'Fillable fields')}</th>
                  <th>{t('analysis.enrichment.col_donor', 'Donor source')}</th>
                  <th>{t('analysis.enrichment.col_action', 'Action')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.rowKey}
                    className="reports-row--clickable"
                    onClick={() => setPreviewRow(row)}
                    title={t('analysis.enrichment.row_preview', 'Click to preview the copy')}
                  >
                    <td>
                      <div className="reports-node__name">{row.displayName}</div>
                      <div className="reports-node__meta">{row.nodeId}</div>
                    </td>
                    <td>{row.targetSourceName}</td>
                    <td>
                      {row.fillableFields.map((f) => (
                        <span key={f} className="reports-field-pill" title={fieldSourcesTitle(t, row, f)}>
                          {nodeInfoFieldLabel(f)}
                        </span>
                      ))}
                    </td>
                    <td>
                      <div>{row.donorSourceName}</div>
                      {row.donorUpdatedAt > 0 && (
                        <div className={styles.donorAge} data-testid="enrichment-donor-age">
                          {t('analysis.enrichment.donor_updated', 'Updated {{age}}', {
                            age: formatRelativeTime(row.donorUpdatedAt),
                          })}
                        </div>
                      )}
                      {row.keyConflict && (
                        <div className={styles.keyConflict} role="note" data-testid="enrichment-key-conflict">
                          {t('analysis.enrichment.key_conflict', 'Brokers disagree on the public key; key not copied')}
                        </div>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="reports-btn"
                        onClick={(e) => {
                          e.stopPropagation(); // don't also open the row's preview modal
                          handleFixRow(row);
                        }}
                        disabled={applyMutation.isPending}
                      >
                        <UiIcon name="copy" size={14} />
                        {applyMutation.isPending && inFlightRowKey === row.rowKey
                          ? t('analysis.enrichment.fixing', 'Fixing…')
                          : t('analysis.enrichment.fix', 'Fix')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <CopyNodeInfoModal
        isOpen={previewRow !== null}
        nodeNum={previewRow?.nodeNum ?? null}
        targetSourceId={previewRow?.targetSourceId ?? null}
        initialDonorSourceId={previewRow?.donorSourceId ?? null}
        preselectFields={previewRow?.fillableFields ?? null}
        onClose={() => setPreviewRow(null)}
        onCopied={() => void qc.invalidateQueries({ queryKey: ANALYSIS_KEY })}
      />
    </>
  );
};

const Stat: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="reports-stat">
    <div className="reports-stat__label">{label}</div>
    <div className="reports-stat__value">{value}</div>
  </div>
);

export default NodeInfoEnrichmentReport;
