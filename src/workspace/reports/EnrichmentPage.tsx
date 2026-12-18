/**
 * Overview › Reports › NodeInfo Enrichment (boards 6-07, 6-14; notes s6n0,
 * s6n1, s6n3). Today's analysis and actions (`useNodeInfoEnrichment`): the
 * three tiles, Refresh, "Also push to device NodeDB", Fix All and each row's
 * Fix — today's `POST /api/nodes/enrichment/apply`, sent on one click with no
 * confirm, as today — and a row's copy preview (CopyNodeInfoSheet, a confirm
 * sheet). Desktop draws today's table; the phone one ≥52 px row per target.
 *
 * Airtime (s6n1): with push on, Fix and Fix All send 1 NodeInfo request per
 * copied row from the target device on that node's channel, paced by the
 * server like a scheduled Auto-Enrichment run (#6365; the result toast says
 * how many go out now and how many are queued); the Sends line
 * says so next to Fix All while push is on, counting at most
 * ENRICHMENT_PUSH_CAP_PER_RUN rows now and naming what happens to the rest. Off, Fix writes MeshMonitor's
 * database only. No client gate: the server answers 403 without
 * `nodes:write` on the target, and the toast shows it, as today.
 */
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import { nodeInfoFieldLabel } from '../../utils/nodeInfoFields';
import { fieldSourcesTitle, useNodeInfoEnrichment, type EnrichmentRow } from '../../components/Analysis/useNodeInfoEnrichment';
import { formatRelativeTime } from '../../utils/datetime';
import { ENRICHMENT_PUSH_CAP_PER_RUN } from '../../utils/enrichmentPushPacing';
import CopyNodeInfoSheet from '../node-page/dialogs/CopyNodeInfoSheet';
import SendsLine from '../patterns/SendsLine';
import { useIsPhone } from '../shell/useIsPhone';
import ReportFrame from './ReportFrame';
import parts from './reportParts.module.css';
import styles from './EnrichmentPage.module.css';

export default function EnrichmentPage() {
  const { t } = useTranslation();
  const isPhone = useIsPhone();
  const u = useNodeInfoEnrichment();
  const { rows, applyMutation, inFlightRowKey } = u;
  const summary = u.data?.summary;
  const pending = applyMutation.isPending;
  // Fix All sends at most this many now, 30 s apart; the server holds the rest.
  const sendNow = Math.min(rows.length, ENRICHMENT_PUSH_CAP_PER_RUN);
  const sendLater = rows.length - sendNow;

  const fixLabel = (row: EnrichmentRow) =>
    pending && inFlightRowKey === row.rowKey ? t('analysis.enrichment.fixing', 'Fixing…') : t('analysis.enrichment.fix', 'Fix');
  const fixButton = (row: EnrichmentRow) => (
    <button
      type="button"
      className={parts.ghost}
      onClick={(e) => {
        e.stopPropagation(); // don't also open the row's preview
        u.handleFixRow(row);
      }}
      disabled={pending}
    >
      {fixLabel(row)}
    </button>
  );
  const fields = (row: EnrichmentRow) => (
    <span className={styles.pills}>
      {row.fillableFields.map((f) => (
        <span key={f} className={styles.pill} title={fieldSourcesTitle(t, row, f)}>{nodeInfoFieldLabel(f)}</span>
      ))}
    </span>
  );

  // #6800 Phase 2: donor age and the lookup-only key-conflict note.
  const provenance = (row: EnrichmentRow) => (
    <>
      {row.donorUpdatedAt > 0 && (
        <span className={styles.donorAge}>
          {t('analysis.enrichment.donor_updated', 'Updated {{age}}', { age: formatRelativeTime(row.donorUpdatedAt) })}
        </span>
      )}
      {row.keyConflict && (
        <span className={styles.keyConflict} role="note">
          {t('analysis.enrichment.key_conflict', 'Brokers disagree on the public key; key not copied')}
        </span>
      )}
    </>
  );

  return (
    <ReportFrame
      back="reports"
      title={t('analysis.enrichment.title', 'NodeInfo Enrichment')}
      subtitle={t('workspace.reports.coverage_live')}
      actions={
        <button type="button" className={parts.ghost} onClick={u.refresh} disabled={u.isFetching}>
          <UiIcon name="refresh" size={16} />
          {t('analysis.enrichment.refresh', 'Refresh')}
        </button>
      }
    >
      {u.isLoading && <p className={parts.banner}>{t('analysis.enrichment.loading', 'Analyzing NodeInfo across sources…')}</p>}
      {u.error && <p className={parts.error} role="alert">{(u.error as Error).message}</p>}
      {!u.isLoading && !u.error && rows.length === 0 && (
        <div className={parts.banner}>
          <p className={styles.bannerLine}>{t('analysis.enrichment.empty', 'No nodes need enrichment.')}</p>
          <p className={styles.bannerLine}>
            {t(
              'analysis.enrichment.empty_hint',
              "Enrichment compares NodeInfo across the sources you can read. If you're signed out or only have access to one source, sign in to see more.",
            )}
          </p>
        </div>
      )}

      {!u.isLoading && !u.error && rows.length > 0 && (
        <>
          {!isPhone && (
            <div className={parts.tiles}>
              {[
                [t('analysis.enrichment.stat_nodes', 'Nodes'), summary?.nodeCount],
                [t('analysis.enrichment.stat_targets', 'Targets'), summary?.targetCount],
                [t('analysis.enrichment.stat_fields', 'Fillable fields'), summary?.fieldCount],
              ].map(([label, value]) => (
                <div key={String(label)} className={parts.tile}>
                  <div className={parts.tileLabel}>{label}</div>
                  <div className={parts.tileValue}>{value ?? 0}</div>
                </div>
              ))}
            </div>
          )}

          <section className={styles.push} data-testid="enrichment-push">
            <div className={styles.pushText}>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={u.pushToNodeDb}
                  onChange={(e) => u.setPushToNodeDb(e.target.checked)}
                  disabled={pending}
                />
                {t('analysis.enrichment.push_to_device', 'Also push to device NodeDB')}
              </label>
              <p className={styles.help}>
                {t(
                  'analysis.enrichment.push_to_device_help',
                  'Sends the copied fields to the target device over the mesh, in addition to updating the local database.',
                )}
              </p>
              {u.pushToNodeDb && (
                <SendsLine>
                  {t('workspace.reports.enrichment_sends')} · {t('workspace.reports.enrichment_sends_all', { count: sendNow })}
                  {sendLater > 0 && <> · {t('workspace.reports.enrichment_sends_later', { count: sendLater })}</>}
                </SendsLine>
              )}
              {isPhone && (
                <p className={styles.help}>
                  {t('analysis.enrichment.stat_targets', 'Targets')} {summary?.targetCount ?? 0} ·{' '}
                  {t('analysis.enrichment.stat_fields', 'Fillable fields')} {summary?.fieldCount ?? 0}
                </p>
              )}
            </div>
            <button type="button" className={`${parts.primary} ${styles.fixAll}`} onClick={u.handleFixAll} disabled={pending}>
              <UiIcon name="sparkles" size={16} />
              {pending && inFlightRowKey === null
                ? t('analysis.enrichment.fixing_all', 'Fixing…')
                : t('analysis.enrichment.fix_all', 'Fix All')}
            </button>
          </section>

          {isPhone ? (
            <ul className={parts.list}>
              {rows.map((row) => (
                <li key={row.rowKey} className={parts.item}>
                  <button type="button" className={parts.rowButton} onClick={() => u.setPreviewRow(row)}>
                    <span className={parts.rowTitle}>{row.displayName}</span>
                    <span className={parts.rowMeta}>
                      {row.targetSourceName}
                      <UiIcon name="back" size={14} />
                      {t('analysis.enrichment.col_donor', 'Donor source')} {row.donorSourceName}
                    </span>
                    {fields(row)}
                    {provenance(row)}
                  </button>
                  {fixButton(row)}
                </li>
              ))}
            </ul>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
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
                    <tr key={row.rowKey} onClick={() => u.setPreviewRow(row)} title={t('analysis.enrichment.row_preview', 'Click to preview the copy')}>
                      <td>
                        {/* The row's click is the mouse's shortcut; this button is how the keyboard opens the preview. */}
                        <button
                          type="button"
                          className={styles.preview}
                          aria-label={t('workspace.reports.enrichment_preview_row', { name: row.displayName })}
                          onClick={(e) => {
                            e.stopPropagation(); // the row's own click would open it again
                            u.setPreviewRow(row);
                          }}
                        >
                          <span className={styles.name}>{row.displayName}</span>
                          <span className={styles.meta}>{row.nodeId}</span>
                        </button>
                      </td>
                      <td>{row.targetSourceName}</td>
                      <td>{fields(row)}</td>
                      <td>
                        <div>{row.donorSourceName}</div>
                        {provenance(row)}
                      </td>
                      <td>{fixButton(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!isPhone && <p className={styles.hint}>{t('analysis.enrichment.row_preview', 'Click to preview the copy')}</p>}
        </>
      )}

      {u.previewRow && (
        <CopyNodeInfoSheet
          open
          sourceId={u.previewRow.targetSourceId}
          nodeNum={u.previewRow.nodeNum}
          initialDonorSourceId={u.previewRow.donorSourceId}
          preselectFields={u.previewRow.fillableFields}
          onCopied={u.refresh}
          onClose={() => u.setPreviewRow(null)}
        />
      )}
    </ReportFrame>
  );
}
