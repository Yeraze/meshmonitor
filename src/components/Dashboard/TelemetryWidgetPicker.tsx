/**
 * TelemetryWidgetPicker — the Add Widget modal's "More..." flow (#6599).
 *
 * 1. Pick a node (search by long name, short name or node ID).
 * 2. Pick one of the metrics MeshMonitor already stores for it. Picking stars
 *    the metric through the same favorites setting the node-detail star uses,
 *    so a starred metric and its dashboard widget stay in sync.
 * 3. No telemetry yet: offer to ask the node, behind a confirm step that says
 *    it sends packets on the mesh. Meshtastic sends one request and watches
 *    the stored telemetry for 60 s; MeshCore runs the server-side cascade.
 * 4. Still nothing: say so, then "Track anyway" (widget waits for data) or
 *    Cancel.
 *
 * One component for every source kind; the per-source parts (node keys, how
 * to query) come from the `DashboardDataSource`.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../../services/api';
import { useResolvedSourceId } from '../../hooks/useResolvedSourceId';
import { getUserDisplayName } from '../../utils/nodeHelpers';
import { isTransportSeriesComponentType } from '../../utils/transportSeries';
import { getTelemetryLabel } from '../TelemetryChart';
import { UiIcon } from '../icons';
import type { DashboardDataSource } from './dataSources';
import type { FavoriteChart, NodeInfo } from './types';
import styles from './TelemetryWidgetPicker.module.css';

/** How far back the metric list looks for stored telemetry. */
const METRIC_LOOKBACK_HOURS = 7 * 24;
/** How often `poll` mode re-reads stored telemetry while it waits (local DB read, no RF). */
const REPLY_POLL_INTERVAL_MS = 5_000;
/** Node rows shown at once; the search narrows the rest. */
const MAX_LISTED_NODES = 50;

/** Stored types that never get their own chart (mirrors TelemetryGraphs). */
function isChartableType(type: string): boolean {
  if (type === 'latitude' || type === 'longitude' || type === 'paxcounterBle') return false;
  return !isTransportSeriesComponentType(type);
}

interface TelemetryRow {
  telemetryType: string;
}

type QueryState =
  | { kind: 'idle' }
  | { kind: 'confirm' }
  | { kind: 'waiting' }
  | { kind: 'no_reply' }
  | { kind: 'failed'; message: string };

export interface TelemetryWidgetPickerProps {
  nodes: Map<string, NodeInfo>;
  dataSource: DashboardDataSource;
  favorites: FavoriteChart[];
  /** Star the metric (adds the widget). */
  onAdd: (nodeId: string, telemetryType: string) => Promise<unknown> | void;
  onShowHelp: () => void;
  onBack: () => void;
  /** Close the modal after a widget was added. */
  onDone: () => void;
}

const TelemetryWidgetPicker: React.FC<TelemetryWidgetPickerProps> = ({
  nodes,
  dataSource,
  favorites,
  onAdd,
  onShowHelp,
  onBack,
  onDone,
}) => {
  const { t } = useTranslation();
  const sourceId = useResolvedSourceId() ?? null;
  const [search, setSearch] = useState('');
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState<QueryState>({ kind: 'idle' });
  const [queryKind, setQueryKind] = useState<string>(dataSource.telemetryQuery?.kinds[0] ?? '');
  const [trackType, setTrackType] = useState<string>(dataSource.trackAnywayTypes[0] ?? '');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // Bumped on every node change / unmount so a late reply or poll tick from an
  // earlier node is dropped instead of landing on the current one.
  const generation = useRef(0);

  useEffect(() => () => { generation.current++; }, []);

  const selectedNode = nodeId ? nodes.get(nodeId) : undefined;
  const nodeName = (n: NodeInfo | undefined, id: string) =>
    n ? getUserDisplayName(n.user, n.nodeNum) : id;

  const nodeList = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = [...nodes.entries()]
      .filter(([key, n]) => {
        if (!q) return true;
        return [n.user?.longName, n.user?.shortName, n.user?.id, key]
          .some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
      })
      .sort(([, a], [, b]) => (b.lastHeard ?? 0) - (a.lastHeard ?? 0));
    return { shown: all.slice(0, MAX_LISTED_NODES), total: all.length };
  }, [nodes, search]);

  const starred = useMemo(
    () => new Set(favorites.filter((f) => f.nodeId === nodeId).map((f) => f.telemetryType)),
    [favorites, nodeId],
  );

  /** Read the node's stored metric types. Local DB read; sends nothing. */
  const fetchMetrics = useCallback(async (id: string): Promise<string[]> => {
    if (!sourceId) return [];
    const rows = await api.get<TelemetryRow[]>(
      `/api/telemetry/${encodeURIComponent(id)}?hours=${METRIC_LOOKBACK_HOURS}&sourceId=${encodeURIComponent(sourceId)}`,
    );
    const types = new Set<string>();
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r?.telemetryType && isChartableType(r.telemetryType)) types.add(r.telemetryType);
    }
    return [...types].sort((a, b) => getTelemetryLabel(a).localeCompare(getTelemetryLabel(b)));
  }, [sourceId]);

  const selectNode = useCallback(async (id: string) => {
    const gen = ++generation.current;
    setNodeId(id);
    setMetrics(null);
    setLoadError(null);
    setQuery({ kind: 'idle' });
    try {
      const found = await fetchMetrics(id);
      if (gen === generation.current) setMetrics(found);
    } catch (err) {
      if (gen === generation.current) setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, [fetchMetrics]);

  const backToNodes = () => {
    generation.current++;
    setNodeId(null);
    setMetrics(null);
    setLoadError(null);
    setQuery({ kind: 'idle' });
  };

  const add = async (type: string) => {
    if (!nodeId || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      await onAdd(nodeId, type);
      onDone();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  };

  /** Send the query the user confirmed, then wait for its reply. */
  const runQuery = async () => {
    const q = dataSource.telemetryQuery;
    if (!q || !nodeId || !selectedNode) return;
    const gen = generation.current;
    const id = nodeId;
    setQuery({ kind: 'waiting' });
    try {
      const sent = await q.send(sourceId, selectedNode, queryKind || undefined);
      if (gen !== generation.current) return;
      if (q.mode === 'blocking') {
        const found = (sent.written ?? 0) > 0 ? await fetchMetrics(id) : [];
        if (gen !== generation.current) return;
        if (found.length > 0) {
          setMetrics(found);
          setQuery({ kind: 'idle' });
        } else {
          setQuery({ kind: 'no_reply' });
        }
        return;
      }
      // poll mode: re-read stored telemetry until rows show up or time runs out.
      const deadline = Date.now() + q.replyWaitMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, REPLY_POLL_INTERVAL_MS));
        if (gen !== generation.current) return;
        const found = await fetchMetrics(id).catch(() => [] as string[]);
        if (gen !== generation.current) return;
        if (found.length > 0) {
          setMetrics(found);
          setQuery({ kind: 'idle' });
          return;
        }
      }
      setQuery({ kind: 'no_reply' });
    } catch (err) {
      if (gen !== generation.current) return;
      setQuery({ kind: 'failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  if (!nodeId) {
    return (
      <div className={styles.picker}>
        <label className={styles.searchRow}>
          <UiIcon name="search" />
          <input
            type="search"
            className={styles.searchInput}
            placeholder={t('dashboard.telemetry_picker.search_placeholder')}
            aria-label={t('dashboard.telemetry_picker.search_placeholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoFocus
          />
        </label>
        {nodeList.total === 0 ? (
          <p className={styles.muted}>{t('dashboard.telemetry_picker.no_nodes')}</p>
        ) : (
          <ul className={styles.list}>
            {nodeList.shown.map(([key, n]) => (
              <li key={key}>
                <button type="button" className={styles.row} onClick={() => void selectNode(key)}>
                  <span className={styles.rowMain}>
                    <span className={styles.rowTitle}>{nodeName(n, key)}</span>
                    <span className={styles.rowSub}>
                      {[n.user?.shortName, key].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <UiIcon name="chevronRight" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {nodeList.total > nodeList.shown.length && (
          <p className={styles.muted}>
            {t('dashboard.telemetry_picker.more_nodes', { shown: nodeList.shown.length, total: nodeList.total })}
          </p>
        )}
        <div className={styles.footer}>
          <button type="button" className={styles.secondary} onClick={onBack}>
            <UiIcon name="back" /> {t('dashboard.telemetry_picker.back')}
          </button>
          <button type="button" className={styles.link} onClick={onShowHelp}>
            <UiIcon name="help" /> {t('dashboard.telemetry_picker.help_link')}
          </button>
        </div>
      </div>
    );
  }

  const name = nodeName(selectedNode, nodeId);
  const queryInfo = dataSource.telemetryQuery;

  return (
    <div className={styles.picker}>
      <h3 className={styles.heading}>{t('dashboard.telemetry_picker.metrics_title', { name })}</h3>

      {loadError && (
        <p className={styles.error} role="alert">{t('dashboard.telemetry_picker.load_failed', { error: loadError })}</p>
      )}

      {addError && (
        <p className={styles.error} role="alert">{t('dashboard.telemetry_picker.add_failed', { error: addError })}</p>
      )}

      {!loadError && metrics === null && <p className={styles.muted}>{t('dashboard.telemetry_picker.loading')}</p>}

      {metrics && metrics.length > 0 && (
        <ul className={styles.list}>
          {metrics.map((type) => {
            const on = starred.has(type);
            return (
              <li key={type}>
                <button
                  type="button"
                  className={styles.row}
                  disabled={adding}
                  onClick={() => (on ? onDone() : void add(type))}
                >
                  <span className={styles.rowMain}>
                    <span className={styles.rowTitle}>{getTelemetryLabel(type)}</span>
                    {on && <span className={styles.rowSub}>{t('dashboard.telemetry_picker.already_added')}</span>}
                  </span>
                  <UiIcon name={on ? 'check' : 'favorite'} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {metrics && metrics.length === 0 && query.kind === 'idle' && (
        <div className={styles.panel}>
          <p>{t('dashboard.telemetry_picker.no_telemetry')}</p>
          {queryInfo ? (
            <button type="button" className={styles.primary} onClick={() => setQuery({ kind: 'confirm' })}>
              <UiIcon name="radioSignal" /> {t('dashboard.telemetry_picker.query_button')}
            </button>
          ) : null}
          {renderTrackAnyway()}
        </div>
      )}

      {query.kind === 'confirm' && queryInfo && (
        <div className={styles.panel} role="alertdialog" aria-labelledby="telemetry-query-confirm-title">
          <p id="telemetry-query-confirm-title" className={styles.panelTitle}>
            <UiIcon name="alert" /> {t('dashboard.telemetry_picker.confirm_title')}
          </p>
          <p>
            {queryInfo.mode === 'blocking'
              ? t('dashboard.telemetry_picker.confirm_meshcore', { name })
              : t('dashboard.telemetry_picker.confirm_meshtastic', { name })}
          </p>
          {queryInfo.kinds.length > 1 && (
            <label className={styles.field}>
              <span>{t('dashboard.telemetry_picker.kind_label')}</span>
              <select value={queryKind} onChange={(e) => setQueryKind(e.target.value)}>
                {queryInfo.kinds.map((k) => (
                  <option key={k} value={k}>{t(`dashboard.telemetry_picker.kind.${k}`)}</option>
                ))}
              </select>
            </label>
          )}
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => void runQuery()}>
              {t('dashboard.telemetry_picker.confirm_send')}
            </button>
            <button type="button" className={styles.secondary} onClick={() => setQuery({ kind: 'idle' })}>
              {t('dashboard.telemetry_picker.cancel')}
            </button>
          </div>
        </div>
      )}

      {query.kind === 'waiting' && (
        <p className={styles.muted} role="status">
          <UiIcon name="time" /> {t('dashboard.telemetry_picker.waiting', { name })}
        </p>
      )}

      {(query.kind === 'no_reply' || query.kind === 'failed') && (
        <div className={styles.panel} role="alert">
          <p>
            {query.kind === 'failed'
              ? t('dashboard.telemetry_picker.query_failed', { error: query.message })
              : t('dashboard.telemetry_picker.no_reply', { name })}
          </p>
          {renderTrackAnyway()}
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={onDone}>
              {t('dashboard.telemetry_picker.cancel')}
            </button>
          </div>
        </div>
      )}

      <div className={styles.footer}>
        <button type="button" className={styles.secondary} onClick={backToNodes}>
          <UiIcon name="back" /> {t('dashboard.telemetry_picker.back')}
        </button>
      </div>
    </div>
  );

  function renderTrackAnyway() {
    if (dataSource.trackAnywayTypes.length === 0) return null;
    return (
      <div className={styles.trackAnyway}>
        <p className={styles.muted}>{t('dashboard.telemetry_picker.track_anyway_intro')}</p>
        <div className={styles.actions}>
          <select
            aria-label={t('dashboard.telemetry_picker.track_metric_label')}
            value={trackType}
            onChange={(e) => setTrackType(e.target.value)}
          >
            {dataSource.trackAnywayTypes.map((type) => (
              <option key={type} value={type}>{getTelemetryLabel(type)}</option>
            ))}
          </select>
          <button type="button" className={styles.secondary} disabled={adding || !trackType} onClick={() => void add(trackType)}>
            {t('dashboard.telemetry_picker.track_anyway')}
          </button>
        </div>
      </div>
    );
  }
};

export default TelemetryWidgetPicker;
