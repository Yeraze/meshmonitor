/**
 * NodeInfo Enrichment's data and actions (NodeInfoEnrichmentReport's logic,
 * shared with the Workspace EnrichmentPage, #6365): the cross-source analysis,
 * the rows (one per node × target source), "Also push to device NodeDB", Fix
 * and Fix All (today's `POST /api/nodes/enrichment/apply`), and the row whose
 * copy is being previewed.
 *
 * With push on, the server sends 1 NodeInfo request per copied row from the
 * target device on that node's channel (nodeInfoCopyService), paced like a
 * scheduled Auto-Enrichment run (#6365): a capped batch goes out now, spread
 * out, and the rest wait in the Auto-Enrichment queue — or, when Auto-Enrichment
 * push is off and nothing would drain that queue, are reported not sent. Off, Fix writes
 * MeshMonitor's database only.
 */
import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import api, { ApiError } from '../../services/api';
import { useToast } from '../ToastContainer';

export interface EnrichmentTarget {
  targetSourceId: string;
  targetSourceName: string;
  fillableFields: string[];
  donorSourceId: string;
  donorSourceName: string;
  /** The donor row's `updatedAt`, in ms (#6800 Phase 2). */
  donorUpdatedAt: number;
  /** Per fillable field, the names of the readable sources holding the donor's value. */
  fieldSources: Partial<Record<string, string[]>>;
  /** Lookup-only sources disagree on the public key, so it is not copied. */
  keyConflict: boolean;
}

export interface EnrichmentNode {
  nodeNum: number;
  nodeId: string;
  displayName: string;
  targets: EnrichmentTarget[];
}

export interface EnrichmentSummary {
  nodeCount: number;
  targetCount: number;
  fieldCount: number;
  /** Targets whose key was withheld because lookup-only sources disagree. */
  keyConflictCount?: number;
}

export interface EnrichmentAnalysis {
  nodes: EnrichmentNode[];
  summary: EnrichmentSummary;
}

export interface ApplyItem {
  nodeNum: number;
  targetSourceId: string;
  donorSourceId: string;
}

export interface ApplyResult {
  // `error` is set per item by the server when that one copy threw; the batch
  // as a whole still reports success, so the toast has to read it (#5193).
  applied: Array<ApplyItem & { copiedFields: string[]; pushedToDevice: boolean; error?: string }>;
  totalFieldsCopied: number;
  /** With push on (#6365): requests going out now, spread out, in the background. */
  pushesSentNow?: number;
  /** Requests handed to the Auto-Enrichment queue for later runs. */
  pushesQueued?: number;
  /** Queued requests dropped to keep the queue under its limit. */
  pushesDropped?: number;
  /** Past the per-run cap and not queued: Auto-Enrichment (or its push) is off. */
  pushesNotSent?: number;
  /** Set when the pushes could not be scheduled at all; the copy still happened. */
  pushError?: string;
}

/**
 * The push half of an apply result, or null when nothing was pushed. Says the
 * requests are queued and spread out — the server paces them, so none of
 * them has necessarily gone out yet when this shows.
 */
export function pushResultMessage(t: TFunction, result: ApplyResult): string | null {
  if (result.pushError) {
    return t(
      'analysis.enrichment.push_failed',
      'The fields were copied, but the NodeInfo requests could not be scheduled, so none were sent. Check the server log.',
    );
  }
  const sentNow = result.pushesSentNow ?? 0;
  const queued = result.pushesQueued ?? 0;
  const dropped = result.pushesDropped ?? 0;
  const notSent = result.pushesNotSent ?? 0;
  if (sentNow + queued + dropped + notSent === 0) return null;
  const parts: string[] = [];
  if (sentNow > 0) {
    parts.push(t(
      'analysis.enrichment.push_paced_now',
      '{{count}} NodeInfo request(s) are queued to go out to the radio, spread out rather than all at once.',
      { count: sentNow },
    ));
  }
  if (queued > 0) {
    parts.push(t(
      'analysis.enrichment.push_paced_queued',
      '{{count}} more are waiting in the Auto-Enrichment queue and go out with later Auto-Enrichment runs.',
      { count: queued },
    ));
  }
  if (notSent > 0) {
    parts.push(t(
      'analysis.enrichment.push_not_sent',
      '{{count}} more were not sent, because Auto-Enrichment push is off and there is no queue to hold them. Their fields were still copied. Turn on Auto-Enrichment with push before a large Fix All to have the rest queued.',
      { count: notSent },
    ));
  }
  if (dropped > 0) {
    parts.push(t(
      'analysis.enrichment.push_paced_dropped',
      '{{count}} queued request(s) were dropped to stay under the Auto-Enrichment queue limit.',
      { count: dropped },
    ));
  }
  return parts.join(' ');
}

/** Toast severity for pushResultMessage: anything not sent is a warning. */
export function pushResultSeverity(result: ApplyResult): 'info' | 'warning' | 'error' {
  if (result.pushError) return 'error';
  return (result.pushesDropped ?? 0) > 0 || (result.pushesNotSent ?? 0) > 0 ? 'warning' : 'info';
}

export const ANALYSIS_KEY = ['nodeinfo-enrichment-analysis'] as const;

export interface EnrichmentRow extends EnrichmentTarget {
  nodeNum: number;
  nodeId: string;
  displayName: string;
  rowKey: string;
}

/**
 * Tooltip for a fillable-field pill (#6800 Phase 2): the readable sources that
 * hold the donor's value. Undefined when the server sent none.
 */
export function fieldSourcesTitle(t: TFunction, row: EnrichmentTarget, field: string): string | undefined {
  const names = row.fieldSources?.[field];
  if (!names || names.length === 0) return undefined;
  return t('analysis.enrichment.field_sources', 'Same value on: {{sources}}', { sources: names.join(', ') });
}

export function useNodeInfoEnrichment() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [pushToNodeDb, setPushToNodeDb] = useState(false);
  const [inFlightRowKey, setInFlightRowKey] = useState<string | null>(null);
  // Row whose copy diff is being previewed in the CopyNodeInfoModal.
  const [previewRow, setPreviewRow] = useState<EnrichmentRow | null>(null);

  const { data, isLoading, error, isFetching } = useQuery<EnrichmentAnalysis>({
    queryKey: ANALYSIS_KEY,
    queryFn: async () => {
      const body = await api.get<{ success: boolean; data: EnrichmentAnalysis }>(
        '/api/nodes/enrichment/analysis',
      );
      return body.data; // envelope not unwrapped by ApiService
    },
  });

  const applyMutation = useMutation<ApplyResult, ApiError, ApplyItem[]>({
    mutationFn: async (items) => {
      const body = await api.post<{ success: boolean; data: ApplyResult }>(
        '/api/nodes/enrichment/apply',
        { items, pushToNodeDb },
      );
      return body.data;
    },
    onSuccess: (result) => {
      // A 200 here only means the batch ran. Individual items can fail (the
      // server catches each one so a bad item never aborts the rest), and a
      // copy can legitimately land zero fields. Reporting either as a plain
      // success is what let #5193 look like "Fix All worked" while the count
      // bounced straight back.
      const failed = result.applied.filter((a) => a.error);
      if (failed.length > 0) {
        showToast(
          t(
            'analysis.enrichment.apply_partial',
            'Copied {{fields}} field(s); {{failed}} target(s) failed: {{reason}}',
            {
              fields: result.totalFieldsCopied,
              failed: failed.length,
              reason: failed[0].error,
            },
          ),
          'error',
        );
      } else if (result.totalFieldsCopied === 0) {
        showToast(
          t(
            'analysis.enrichment.apply_nothing_copied',
            'No fields were copied — the donor values are ones MeshMonitor cannot store. Check the server log.',
          ),
          'warning',
        );
      } else {
        showToast(
          t(
            'analysis.enrichment.apply_success',
            'Copied {{fields}} field(s) across {{targets}} target(s)',
            { fields: result.totalFieldsCopied, targets: result.applied.length },
          ),
          'success',
        );
      }
      const pushMessage = pushResultMessage(t, result);
      if (pushMessage) showToast(pushMessage, pushResultSeverity(result));
      void qc.invalidateQueries({ queryKey: ANALYSIS_KEY });
    },
    onError: (err) => {
      showToast(
        err?.message ?? t('analysis.enrichment.apply_error', 'Failed to apply enrichment'),
        'error',
      );
    },
    onSettled: () => {
      setInFlightRowKey(null);
    },
  });

  const rows = useMemo<EnrichmentRow[]>(
    () =>
      (data?.nodes ?? []).flatMap((n) =>
        n.targets.map((tg) => ({
          ...tg,
          nodeNum: n.nodeNum,
          nodeId: n.nodeId,
          displayName: n.displayName,
          rowKey: `${n.nodeNum}:${tg.targetSourceId}`,
        })),
      ),
    [data],
  );

  const toApplyItem = (row: EnrichmentRow): ApplyItem => ({
    nodeNum: row.nodeNum,
    targetSourceId: row.targetSourceId,
    donorSourceId: row.donorSourceId,
  });

  const handleFixRow = (row: EnrichmentRow) => {
    setInFlightRowKey(row.rowKey);
    applyMutation.mutate([toApplyItem(row)]);
  };

  const handleFixAll = () => {
    setInFlightRowKey(null);
    applyMutation.mutate(rows.map(toApplyItem));
  };

  const refresh = () => void qc.invalidateQueries({ queryKey: ANALYSIS_KEY });

  return {
    data, isLoading, error, isFetching, applyMutation, rows, pushToNodeDb, setPushToNodeDb, inFlightRowKey,
    previewRow, setPreviewRow, handleFixRow, handleFixAll, refresh,
  };
}
