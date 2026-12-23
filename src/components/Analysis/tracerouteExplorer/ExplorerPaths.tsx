/**
 * Traceroute Explorer — Paths view (#6813): pick two nodes and see every
 * stored path between them, as one graph and as a table per direction. With
 * "Any node" as A, it shows every route into B as a flow diagram.
 * Reads the runs the explorer already loaded; sends nothing to any node.
 */
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../icons';
import { formatDateTime, formatRelativeTime } from '../../../utils/datetime';
import { formatSnr, nodeLabel, nodeLongLabel, snrBand } from './explorerModel';
import { PathChips } from './ExplorerTable';
import {
  buildPathGraph,
  clipLabel,
  MAX_FLOW_PATHS,
  MAX_GRAPH_PATHS,
  nodesOnLegs,
  nodesSharingLeg,
  observedPaths,
  withDistinctLabels,
  type GraphEdge,
  type LinkSide,
  type PathDirection,
} from './pathGraph';
import type { TracerouteExplorerState } from './useTracerouteExplorer';
import styles from './ExplorerPaths.module.css';

/** Picker value for "Any node"; node keys all carry a `mt:`/`mc:` prefix. */
const ANY = 'any';

function SideLabel({ arrow, side, x, y }: { arrow: string; side: LinkSide; x: number; y: number }) {
  return (
    <text x={x} y={y} className={`${styles.snr} ${styles[`snr_${snrBand(side.medianSnr)}`]}`}>
      {`${arrow} ${formatSnr(side.medianSnr)} (${side.count})`}
    </text>
  );
}

export const ExplorerPaths: React.FC<{ x: TracerouteExplorerState }> = ({ x }) => {
  const { t } = useTranslation();
  const { tableRuns: runs, nodes, pairs, selectedRun, timeFormat, dateFormat, query } = x;
  const [pickedA, setPickedA] = useState<string | null>(null);
  const [pickedB, setPickedB] = useState<string | null>(null);

  const byName = useMemo(() => {
    const name = (k: string) => nodeLongLabel(nodes, k);
    return (keys: Iterable<string>) => [...keys].sort((m, n) => name(m).localeCompare(name(n)));
  }, [nodes]);

  // Until the user picks, show the selected run's pair, else the newest answered pair.
  const preset = selectedRun?.answered ? selectedRun : pairs.find(p => p.latestAnswered);
  const aOptions = useMemo(() => byName(nodesOnLegs(runs)), [byName, runs]);
  const flow = pickedA === ANY;
  const a = flow ? ANY : pickedA && aOptions.includes(pickedA) ? pickedA : preset?.fromKey ?? aOptions[0] ?? '';
  const shared = useMemo(() => nodesSharingLeg(runs, a), [runs, a]);
  const bOptions = useMemo(() => (flow ? aOptions : byName(shared.keys())), [flow, aOptions, byName, shared]);
  const b =
    [pickedB, preset?.toKey].find(k => k && bOptions.includes(k)) ??
    [...shared].sort((m, n) => n[1] - m[1])[0]?.[0] ??
    (flow ? aOptions[0] : undefined) ??
    '';

  const paths = useMemo(() => observedPaths(runs, flow ? null : a, b), [runs, flow, a, b]);
  const maxPaths = flow ? MAX_FLOW_PATHS : MAX_GRAPH_PATHS;
  const graph = useMemo(() => buildPathGraph(paths.slice(0, maxPaths), flow), [paths, maxPaths, flow]);
  const labelNodes = useMemo(() => withDistinctLabels(nodes, paths.flatMap(p => p.nodes)), [nodes, paths]);
  const usedBy = (e: GraphEdge) => (e.out?.count ?? 0) + (e.back?.count ?? 0);
  const maxCount = Math.max(1, ...graph.edges.map(usedBy));
  // A flow link grows 3px per traceroute until the busiest one is 20px wide.
  const widthOf = (e: GraphEdge) => 1.5 + (flow ? usedBy(e) * Math.min(3, 20 / maxCount) : (usedBy(e) / maxCount) * 5);

  if (query.isLoading) {
    return <div className={styles.empty}>{t('analysis.traceroute_explorer.loading', 'Loading traceroutes…')}</div>;
  }
  if (aOptions.length === 0) {
    return (
      <div className={styles.empty}>
        {t('analysis.traceroute_explorer.empty', 'No traceroutes match these filters. Try a wider time range or clear the node filter.')}
      </div>
    );
  }

  const anyNode = t('analysis.traceroute_explorer.paths_any_node', 'Any node');
  const longLabel = (k: string) => (k === ANY ? anyNode : nodeLongLabel(nodes, k));
  const picker = (id: string, label: string, value: string, options: string[], onChange: (v: string) => void) => (
    <label className={styles.picker}>
      <span>{label}</span>
      <select id={id} value={value} onChange={e => onChange(e.target.value)}>
        {options.map(k => (
          <option key={k} value={k}>
            {k === ANY ? anyNode : `${nodeLongLabel(nodes, k)} (${nodeLabel(nodes, k)})`}
          </option>
        ))}
      </select>
    </label>
  );

  const table = (direction: PathDirection) => {
    const rows = paths.filter(p => p.direction === direction);
    const [from, to] = direction === 'ab' ? [a, b] : [b, a];
    return (
      <section className={styles.direction}>
        <h3>
          {t('analysis.traceroute_explorer.hint_run', '{{from}} to {{to}}', {
            from: longLabel(from),
            to: longLabel(to),
          })}
        </h3>
        {rows.length === 0 ? (
          <p className={styles.note}>{t('analysis.traceroute_explorer.paths_none', 'No path recorded in this direction.')}</p>
        ) : (
          <table className={styles.table} data-testid={`explorer-paths-${direction}`}>
            <thead>
              <tr>
                <th>{t('analysis.traceroute_explorer.paths_col_path', 'Path (median SNR dB)')}</th>
                <th>{t('analysis.traceroute_explorer.paths_col_count', 'Times seen')}</th>
                <th>{t('analysis.traceroute_explorer.paths_col_last', 'Last seen')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(p => (
                <tr key={p.key}>
                  <td><PathChips seq={p.nodes} snr={p.medianSnr} nodes={labelNodes} /></td>
                  <td>{p.count}</td>
                  <td title={formatDateTime(new Date(p.lastSeen), timeFormat, dateFormat)}>
                    {formatRelativeTime(p.lastSeen, timeFormat, dateFormat)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    );
  };

  return (
    <div className={styles.paths} data-testid="explorer-paths">
      <div className={styles.pickers}>
        {picker('trx-path-a', t('analysis.traceroute_explorer.paths_node_a', 'Node A'), a, [ANY, ...aOptions], v => {
          setPickedA(v);
          // The flow view can keep any B; a new A may share no path with it.
          setPickedB(v === ANY ? b : null);
        })}
        {picker('trx-path-b', t('analysis.traceroute_explorer.paths_node_b', 'Node B'), b, bOptions, v => {
          setPickedA(a);
          setPickedB(v);
        })}
        {x.full && (
          <button type="button" className="reports-btn reports-btn--ghost" onClick={() => x.setFull(false)}>
            <UiIcon name="minimize" size={14} /> {t('analysis.traceroute_explorer.exit_full_screen', 'Exit full screen')}
          </button>
        )}
      </div>
      <div className={styles.graphScroll}>
        <svg
          role="img"
          aria-label={t('analysis.traceroute_explorer.paths_graph_label', 'Paths between {{a}} and {{b}}. The tables below list the same paths.', {
            a: longLabel(a),
            b: nodeLongLabel(nodes, b),
          })}
          width={graph.width}
          height={graph.height}
          viewBox={`0 0 ${graph.width} ${graph.height}`}
        >
          {graph.edges.map(e => {
            const noSnr = e.out?.medianSnr == null && e.back?.medianSnr == null;
            return (
              <polyline
                key={e.id}
                className={styles.edge}
                points={e.points.map(p => `${p.x},${p.y}`).join(' ')}
                strokeWidth={widthOf(e)}
                strokeDasharray={noSnr ? '6 5' : undefined}
              />
            );
          })}
          {graph.nodes.map(n => {
            const end = n.nodeKey === a || n.nodeKey === b;
            return (
              <g key={n.id} data-testid="explorer-path-node">
                <title>{nodeLongLabel(nodes, n.nodeKey)}</title>
                <circle cx={n.x} cy={n.y} r={end ? 11 : 8} className={end ? styles.endNode : styles.node} />
                <text x={n.x} y={n.y + 25} className={styles.nodeLabel}>{clipLabel(nodeLabel(labelNodes, n.nodeKey))}</text>
              </g>
            );
          })}
          {graph.edges.map(e => {
            const p = e.label;
            const clear = flow ? widthOf(e) / 2 : 0;
            const [first, last] = [e.points[0], e.points[e.points.length - 1]];
            // SVG text can't hold a UiIcon, so the direction is a text arrow.
            // Nodes in one column are joined by a vertical link.
            // eslint-disable-next-line meshmonitor-ui/no-hardcoded-ui-glyph -- #6813 arrow inside SVG text
            const arrows = first.x !== last.x ? ['→', '←'] : first.y < last.y ? ['↓', '↑'] : ['↑', '↓'];
            return (
              <g key={e.id}>
                {e.out && <SideLabel arrow={arrows[0]} side={e.out} x={p.x} y={p.y - 6 - clear} />}
                {e.back && <SideLabel arrow={arrows[1]} side={e.back} x={p.x} y={p.y + 14} />}
              </g>
            );
          })}
        </svg>
      </div>
      <p className={styles.note}>
        {t(
          'analysis.traceroute_explorer.paths_legend',
          'Each link shows median SNR in dB per direction, with times seen in brackets. Dashed: no SNR reported, often an MQTT hop. "?" is a relay that hid its identity.',
        )}
        {paths.length > maxPaths && (
          <>
            {' '}
            {t('analysis.traceroute_explorer.paths_capped', 'The graph draws the {{shown}} most used of {{total}} paths; the tables list all of them.', {
              shown: maxPaths,
              total: paths.length,
            })}
          </>
        )}
      </p>
      <div className={styles.directions}>
        {table('ab')}
        {!flow && table('ba')}
      </div>
    </div>
  );
};
