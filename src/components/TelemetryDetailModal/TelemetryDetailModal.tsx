/**
 * TelemetryDetailModal (#6598) — one Telemetry Dashboard panel, enlarged.
 *
 * Has its own time range (independent of the dashboard's), reads the window at
 * the finest resolution the server gives (raw rows when sparse enough), and
 * zooms by drag-selecting a span; double-click or "Reset zoom" returns. Each
 * zoom re-reads that narrower window, so it gets finer data, not just a crop.
 */
import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceArea,
} from 'recharts';
import Modal from '../common/Modal';
import { UiIcon } from '../icons';
import { useTelemetryWindow } from '../../hooks/useTelemetry';
import { useSettings } from '../../contexts/SettingsContext';
import { formatChartAxisTimestamp, formatInTimeZone } from '../../utils/datetime';
import { formatTelemetryNumber } from '../../utils/telemetryFormat';
import { telemetryDotProp } from '../../utils/telemetryChartDensity';
import { buildDetailSeries, DETAIL_RANGE_HOURS, useChartZoom } from './telemetryDetail';
import styles from './TelemetryDetailModal.module.css';

const HOUR_MS = 3_600_000;

const TOOLTIP_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

export interface TelemetryDetailModalProps {
  nodeId: string;
  telemetryType: string;
  /** A second series drawn on the same axis (paxcounter BLE). */
  secondaryType?: string;
  title: string;
  unit: string;
  color: string;
  secondaryColor?: string;
  /** Legend names when there are two series. */
  seriesName?: string;
  secondaryName?: string;
  baseUrl: string;
  sourceId: string | null;
  /** The node's zone (#6523); every time here is drawn in it. */
  timeZone?: string;
  /** Opening range, hours; usually the dashboard's. */
  initialHours: number;
  /** Stored value → displayed value (temperature unit, current scale). */
  toDisplay: (v: number) => number;
  formatValue?: (v: number) => string;
  onClose: () => void;
}

/**
 * The smallest offered range that covers the dashboard's (the longest when
 * none does), so the modal opens on a picker choice showing at least as much.
 */
const nearestRange = (hours: number): number =>
  DETAIL_RANGE_HOURS.find(h => h >= hours) ?? DETAIL_RANGE_HOURS[DETAIL_RANGE_HOURS.length - 1];

const TelemetryDetailModal: React.FC<TelemetryDetailModalProps> = ({
  nodeId,
  telemetryType,
  secondaryType,
  title,
  unit,
  color,
  secondaryColor,
  seriesName,
  secondaryName,
  baseUrl,
  sourceId,
  timeZone,
  initialHours,
  toDisplay,
  formatValue,
  onClose,
}) => {
  const { t } = useTranslation();
  const { timeFormat } = useSettings();
  const [hours, setHours] = useState(() => nearestRange(initialHours));
  // Open-time anchor. In live mode the hook keys on the span only and fetches
  // up to Date.now(), so this only sizes the request and seeds the first axis.
  const [anchor] = useState(() => Date.now());
  const zoomState = useChartZoom();
  const { zoom, selection, reset } = zoomState;

  const types = useMemo(() => (secondaryType ? [telemetryType, secondaryType] : [telemetryType]), [telemetryType, secondaryType]);
  const { data, isLoading, error } = useTelemetryWindow({
    nodeId,
    start: zoom ? zoom[0] : anchor - hours * HOUR_MS,
    end: zoom ? zoom[1] : anchor,
    types,
    baseUrl,
    sourceId,
    live: !zoom,
  });

  const points = useMemo(
    () => buildDetailSeries(data?.points ?? [], telemetryType, toDisplay, secondaryType),
    [data, telemetryType, toDisplay, secondaryType]
  );
  // The axis shows the window asked for. While a new window loads, the prior
  // reply stays on screen (keepPreviousData), so only trust its edges when
  // they match the live span being asked for.
  const liveSpan = hours * HOUR_MS;
  const domain: [number, number] = zoom
    ? zoom
    : data && data.end - data.start === liveSpan
      ? [data.start, data.end]
      : // Prior reply of another span: end on its (refetched) edge, not the
        // open-time anchor, which goes stale while the modal stays open.
        [(data?.end ?? anchor) - liveSpan, data?.end ?? anchor];
  const pointCount = points.filter(p => p.value !== null || (p.value2 ?? null) !== null).length;
  const fmt = formatValue ?? formatTelemetryNumber;

  const pickRange = (h: number) => {
    reset();
    setHours(h);
  };

  const rangeLabel = (h: number) =>
    h < 24 ? t('telemetry_detail.range_hours', { count: h }) : t('telemetry_detail.range_days', { count: h / 24 });

  const body = (
    <Modal isOpen onClose={onClose} title={title} maxWidth="1100px">
      <div className={styles.toolbar}>
        <div className={styles.ranges} role="group" aria-label={t('telemetry_detail.range_label')}>
          {DETAIL_RANGE_HOURS.map(h => (
            <button
              key={h}
              type="button"
              data-testid={`telemetry-detail-range-${h}`}
              className={`${styles.rangeBtn} ${!zoom && hours === h ? styles.rangeBtnActive : ''}`}
              aria-pressed={!zoom && hours === h}
              onClick={() => pickRange(h)}
            >
              {rangeLabel(h)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={styles.resetBtn}
          onClick={reset}
          disabled={!zoom}
          aria-label={t('telemetry_detail.reset_zoom')}
          title={t('telemetry_detail.reset_zoom')}
        >
          <UiIcon name="fitBounds" size={15} />
          <span>{t('telemetry_detail.reset_zoom')}</span>
        </button>
      </div>

      <div className={styles.meta}>
        {data && (
          <span data-testid="telemetry-detail-resolution">
            {data.bucketMinutes === 0
              ? t('telemetry_detail.resolution_raw')
              : t('telemetry_detail.resolution_bucket', { count: data.bucketMinutes })}
            {' · '}
            {t('telemetry_detail.points', { count: pointCount })}
            {unit ? ` · ${unit}` : ''}
          </span>
        )}
        <span className={styles.hint}>{t('telemetry_detail.zoom_hint')}</span>
      </div>

      <div className={styles.chart} onDoubleClick={reset} data-testid="telemetry-detail-chart">
        {isLoading && !data ? (
          <div className={styles.state}>{t('dashboard.loading_chart')}</div>
        ) : error ? (
          <div className={styles.state}>{t('dashboard.error_chart')}</div>
        ) : pointCount === 0 ? (
          <div className={styles.state}>{t('dashboard.no_chart_data')}</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={points}
              margin={{ top: 5, right: 20, bottom: 5, left: 0 }}
              onMouseDown={zoomState.onMouseDown}
              onMouseMove={zoomState.onMouseMove}
              onMouseUp={zoomState.onMouseUp}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
              <XAxis
                dataKey="timestamp"
                type="number"
                domain={domain}
                allowDataOverflow
                tick={{ fontSize: 12 }}
                tickFormatter={ts => formatChartAxisTimestamp(ts, domain, timeFormat, timeZone)}
              />
              <YAxis yAxisId="left" tick={{ fontSize: 12 }} domain={['auto', 'auto']} tickFormatter={fmt} />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'var(--color-surface)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '4px',
                  color: 'var(--color-text)',
                }}
                labelStyle={{ color: 'var(--color-text)' }}
                formatter={value => (typeof value === 'number' ? fmt(value) : value)}
                labelFormatter={value => formatInTimeZone(new Date(value as number), TOOLTIP_TIME_OPTIONS, timeZone)}
              />
              <Line
                yAxisId="left"
                type="monotone"
                dataKey="value"
                name={seriesName ?? title}
                stroke={color}
                strokeWidth={2}
                dot={telemetryDotProp(points.length, 0, color)}
                activeDot={{ r: 5 }}
                // One series: its only nulls are gap breaks. Two: a timestamp
                // may hold just one of them, so bridge the other's nulls.
                connectNulls={!!secondaryType}
                isAnimationActive={false}
              />
              {secondaryType && (
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="value2"
                  name={secondaryName ?? secondaryType}
                  stroke={secondaryColor ?? color}
                  strokeWidth={2}
                  dot={telemetryDotProp(points.length, 0, secondaryColor ?? color)}
                  activeDot={{ r: 5 }}
                  connectNulls
                  isAnimationActive={false}
                />
              )}
              {selection && (
                <ReferenceArea
                  yAxisId="left"
                  x1={selection[0]}
                  x2={selection[1]}
                  fill="var(--color-accent)"
                  fillOpacity={0.2}
                  stroke="var(--color-accent)"
                  strokeOpacity={0.6}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </Modal>
  );

  // Portal out of the sortable dashboard card: its transform would otherwise
  // pin the fixed overlay to the card instead of the viewport.
  return createPortal(body, document.body);
};

export default TelemetryDetailModal;
