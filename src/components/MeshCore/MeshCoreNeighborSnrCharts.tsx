/**
 * MeshCoreNeighborSnrCharts: SNR over time for each neighbour a repeater
 * reported (#6948), with the telemetry graphs' controls: time ranges,
 * full-size view, CSV export and the star that puts a chart on the dashboard.
 *
 * Reads stored polls under `nodes:read`. It sends nothing and arms no timer.
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import api from '../../services/api';
import { appBasename } from '../../init';
import { useFavorites, useToggleFavorite } from '../../hooks/useFavorites';
import { useNodeTimezone } from '../../hooks/useNodeTimezone';
import { formatChartAxisTimestamp, formatInTimeZone } from '../../utils/datetime';
import { formatDuration } from '../../utils/telemetryFormat';
import { downloadTelemetryCsv } from '../../utils/telemetrySeriesDisplay';
import { neighborSnrChartData, neighborSnrType, type NeighborSnrLink } from '../../utils/meshcoreNeighborSnr';
import FavoriteStarButton from '../FavoriteStarButton';
import NodeTimezoneControl from '../NodeTimezoneControl';
import TelemetryDetailModal from '../TelemetryDetailModal/TelemetryDetailModal';
import { useToast } from '../ToastContainer';
import { UiIcon } from '../icons';
import styles from './MeshCoreTraceSnrCharts.module.css';

const TOOLTIP_TIME_OPTIONS: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' };

const RANGES: ReadonlyArray<{ label: string; hours: number }> = [
  { label: '24h', hours: 24 },
  { label: '7d', hours: 24 * 7 },
  { label: '30d', hours: 24 * 30 },
  { label: '90d', hours: 24 * 90 },
];
const DEFAULT_HOURS = 24 * 7;
const STROKE = 'var(--chart-1)';
const asIs = (v: number): number => v;

export interface MeshCoreNeighborSnrChartsProps {
  sourceId: string | null;
  /** The repeater that reported the neighbours. */
  publicKey: string;
}

export const MeshCoreNeighborSnrCharts: React.FC<MeshCoreNeighborSnrChartsProps> = ({ sourceId, publicKey }) => {
  const key = publicKey.toLowerCase();
  const owner = `${sourceId ?? ''}|${key}`;
  const [hours, setHours] = useState(DEFAULT_HOURS);
  const [loaded, setLoaded] = useState<{ owner: string; hours: number; links: NeighborSnrLink[]; seen: boolean } | null>(null);

  useEffect(() => {
    if (!sourceId || !/^[0-9a-f]{64}$/.test(key)) return;
    let cancelled = false;
    void (async () => {
      try {
        const body = await api.get<{ data?: { links?: NeighborSnrLink[] } }>(
          `/api/sources/${encodeURIComponent(sourceId)}/meshcore/neighbor-snr?publicKey=${key}&hours=${hours}`,
        );
        if (cancelled) return;
        const links = body?.data?.links ?? [];
        setLoaded((prev) => ({ owner, hours, links, seen: links.length > 0 || (prev?.owner === owner && prev.seen) }));
      } catch (e) {
        // No nodes:read on this source, or a read error: show nothing new.
        console.debug('MeshCore neighbour SNR charts failed to load', e);
      }
    })();
    return () => { cancelled = true; };
  }, [sourceId, key, hours, owner]);

  // Hidden until this repeater has shown a link; after that an empty range
  // keeps the range control.
  if (!sourceId || !loaded || loaded.owner !== owner || !loaded.seen) return null;
  return <Charts sourceId={sourceId} publicKey={key} links={loaded.links} linksHours={loaded.hours} hours={hours} onHours={setHours} />;
};

function Charts({ sourceId, publicKey, links, linksHours, hours, onHours }: {
  sourceId: string;
  publicKey: string;
  links: NeighborSnrLink[];
  /** The range `links` covers; trails `hours` while a new range loads. */
  linksHours: number;
  hours: number;
  onHours: (hours: number) => void;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { data: nodeTimezone } = useNodeTimezone({ baseUrl: appBasename, sourceId, nodeId: publicKey });
  const timeZone = nodeTimezone?.timeZone;
  const { data: favorites = new Set<string>() } = useFavorites({ nodeId: publicKey, baseUrl: appBasename });
  const toggleFavorite = useToggleFavorite({
    baseUrl: appBasename,
    onError: () => showToast(t('telemetry.favorite_save_failed'), 'error'),
  });
  const [detail, setDetail] = useState<{ type: string; name: string } | null>(null);

  return (
    <section className={styles.section} data-testid="meshcore-neighbor-snr-charts">
      <div className={styles.header}>
        <h4 className={styles.title}>
          <UiIcon name="radioSignal" size={15} /> {t('meshcore.neighbor_snr.title', 'Neighbor SNR over time')}
        </h4>
        <div className={styles.ranges} role="group" aria-label={t('meshcore.trace_snr.charts.range_label', 'Time range')}>
          {RANGES.map((r) => (
            <button key={r.hours} type="button" aria-pressed={hours === r.hours}
              className={`${styles.rangeBtn} ${hours === r.hours ? styles.rangeBtnActive : ''}`}
              onClick={() => onHours(r.hours)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>
      {links.length === 0 ? (
        <p className={styles.empty}>{t('meshcore.trace_snr.charts.empty_range', 'No samples in this range.')}</p>
      ) : (
        <div className={styles.grid}>
          {links.map((link) => {
            const name = link.neighborName || `${link.neighborPublicKey.slice(0, 8)}…`;
            const type = neighborSnrType(link.neighborPublicKey);
            const data = neighborSnrChartData(link.points);
            const last = link.points[link.points.length - 1];
            const span: [number, number] | null = last ? [link.points[0].timestamp, last.timestamp] : null;
            return (
              <div key={link.neighborPublicKey} className={styles.chart} data-testid="meshcore-neighbor-snr-chart">
                <div className={styles.chartTitle}>
                  <span className={styles.swatch} aria-hidden="true" />
                  <span className={styles.chartLabel}>{name} (dB)</span>
                  <span className={styles.actions}>
                    <button type="button" className="telemetry-export-btn" onClick={() => setDetail({ type, name })}
                      aria-label={t('telemetry_detail.open')} title={t('telemetry_detail.open')}>
                      <UiIcon name="maximize" size={15} />
                    </button>
                    <button type="button" className="telemetry-export-btn"
                      onClick={() => downloadTelemetryCsv(
                        link.points.map((p) => ({ timestamp: p.timestamp, value: p.snr })),
                        { nodeId: publicKey, telemetryType: type, unit: 'dB', hours: linksHours },
                      )}
                      aria-label={t('telemetry.export_csv')} title={t('telemetry.export_csv')}>
                      <UiIcon name="download" size={15} />
                    </button>
                    <FavoriteStarButton graphName={name} favorited={favorites.has(type)}
                      onClick={() => toggleFavorite.mutate({ nodeId: publicKey, telemetryType: type, currentFavorites: favorites })} />
                  </span>
                </div>
                <div className={styles.meta}>
                  {t('meshcore.trace_snr.charts.stats', 'avg {{avg}} dB · {{min}} to {{max}} · {{count}} samples', {
                    avg: link.avgSnr.toFixed(1), min: link.minSnr.toFixed(1), max: link.maxSnr.toFixed(1), count: link.count,
                  })}
                  {last?.lastHeardSecs != null && (
                    <>{' · '}{t('meshcore.neighbor_snr.heard_before_poll', 'heard {{age}} before the last poll', { age: formatDuration(last.lastHeardSecs) })}</>
                  )}
                </div>
                <ResponsiveContainer width="100%" height={200}>
                  <LineChart data={data} margin={{ top: 5, right: 36, bottom: 5, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-surface-hover)" />
                    <XAxis dataKey="timestamp" type="number" domain={['dataMin', 'dataMax']} tick={{ fontSize: 11 }} minTickGap={24}
                      tickFormatter={(v: number) => formatChartAxisTimestamp(v, span, '24', timeZone)} />
                    <YAxis tick={{ fontSize: 11 }} domain={['auto', 'auto']} width={40} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--color-surface)',
                        border: '1px solid var(--color-surface-hover)',
                        borderRadius: '4px',
                        fontSize: '0.8em',
                      }}
                      itemStyle={{ color: 'var(--color-text)' }}
                      labelStyle={{ color: 'var(--color-text)' }}
                      labelFormatter={(v) => formatInTimeZone(new Date(Number(v)), TOOLTIP_TIME_OPTIONS, timeZone)}
                      formatter={(v) => [typeof v === 'number' ? `${v.toFixed(2)} dB` : '-', name]}
                    />
                    <Line type="linear" dataKey="snr" stroke={STROKE} strokeWidth={2}
                      dot={{ fill: STROKE, r: 2, strokeWidth: 0 }} activeDot={{ r: 4 }}
                      connectNulls={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            );
          })}
        </div>
      )}
      <NodeTimezoneControl baseUrl={appBasename} sourceId={sourceId} nodeId={publicKey} timezone={nodeTimezone} readOnly />
      {detail && (
        <TelemetryDetailModal
          nodeId={publicKey}
          telemetryType={detail.type}
          title={t('meshcore.neighbor_snr.chart_label', 'Neighbor SNR: {{name}}', { name: detail.name })}
          unit="dB"
          color={STROKE}
          baseUrl={appBasename}
          sourceId={sourceId}
          timeZone={timeZone}
          initialHours={hours}
          toDisplay={asIs}
          onClose={() => setDetail(null)}
        />
      )}
    </section>
  );
}
