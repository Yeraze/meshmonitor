import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ComposedChart, Line, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import './TelemetryGraphs.css';
import { type TemperatureUnit, formatTemperature, isTemperatureType } from '../utils/temperature';
import { logger } from '../utils/logger';
import { useToast } from './ToastContainer';
import { useCsrfFetch } from '../hooks/useCsrfFetch';
import { useTelemetry, useTelemetryWindow, useSolarIrradiance, type TelemetryData } from '../hooks/useTelemetry';
import { useFavorites, useToggleFavorite } from '../hooks/useFavorites';
import { formatChartAxisTimestamp, formatInTimeZone, formatTime } from '../utils/datetime';
import { useSettings, type TimeFormat } from '../contexts/SettingsContext';
import { useAuth } from '../contexts/AuthContext';
import { ChartData } from '../types/ui';
import { useWidgetMode } from '../hooks/useWidgetMode';
import { useWidgetRange } from '../hooks/useWidgetRange';
import { useSource } from '../contexts/SourceContext';
import { useResolvedSourceId } from '../hooks/useResolvedSourceId';
import { getLatestValue } from '../utils/telemetry';
import { telemetryDotProp } from '../utils/telemetryChartDensity';
import { formatTelemetryNumber } from '../utils/telemetryFormat';
import TelemetryGauge from './TelemetryGauge';
import TelemetryNumericLabel from './TelemetryNumericLabel';
import { getTelemetryLabel } from './TelemetryChart';
import { compareTelemetryGraphs } from '../utils/telemetryGraphOrder';
import {
  TELEMETRY_CATEGORY_LABELS,
  TELEMETRY_CATEGORY_ORDER,
  getTelemetryCategory,
  type TelemetryCategory,
} from '../utils/telemetryCategory';
import { downloadTelemetryCsv, resolveSeriesDisplay } from '../utils/telemetrySeriesDisplay';
import { TELEMETRY_MAX_QUERY_HOURS, telemetryRangePresets, telemetryStoredDays } from '../utils/telemetryRangePresets';
import { formatTelemetryWindow, windowHours, type TelemetryWindow } from '../utils/telemetryCustomRange';
import TelemetryCustomRange from './telemetryRange/TelemetryCustomRange';
import { UiIcon } from './icons';
import SolarCredit from './SolarCredit';
import NodeTimezoneControl from './NodeTimezoneControl';
import { useNodeTimezone } from '../hooks/useNodeTimezone';
import { formatSunlight } from '../utils/solarGrid';
import DeviceCounterNote from './DeviceCounterNote';
import TelemetryOutlierDialog, { type TelemetryOutlierDialogProps } from './TelemetryOutlierDialog/TelemetryOutlierDialog';
import { isDeviceCounterType } from '../utils/deviceCounters';
import { isTransportSeriesComponentType } from '../utils/transportSeries';
import type { TranslateFn } from '../types/translate';
import { chemistryFor, useBatteryChemistryMap } from '../hooks/useBatteryChemistry';
import { deriveEstimatedBatteryRows, ESTIMATED_BATTERY_TELEMETRY_TYPE } from '../utils/batteryChemistry';

/** Chart tooltip time label, as `toLocaleString([], …)` drew it before #6523. */
const TOOLTIP_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

/** Telemetry types that represent discrete integer values where fractional display is meaningless */
const INTEGER_TELEMETRY_TYPES = new Set([
  'sats_in_view',
  'messageHops',
  'batteryLevel',
  'battery_estimated',
  'numOnlineNodes', 'numTotalNodes',
  'numPacketsTx', 'numPacketsRx', 'numPacketsRxBad',
  'numRxDupe', 'numTxRelay', 'numTxRelayCanceled', 'numTxDropped',
  'noiseFloor',
  'systemNodeCount', 'systemDirectNodeCount',
  'paxcounterWifi', 'paxcounterBle',
  // Particle counts are uint32 (particles40um added for #3507).
  'particles03um', 'particles05um', 'particles10um',
  'particles25um', 'particles40um', 'particles50um', 'particles100um',
  'co2', 'iaq',
  // pm40Standard is uint32 (#3507). The form*/pm*Idx/particlesTps fields are
  // floats and are intentionally NOT listed here.
  'pm40Standard',
  // Traffic Management stats — integer packet/hit/hop counters
  'tmPacketsInspected', 'tmPositionDedupDrops', 'tmNodeinfoCacheHits',
  'tmRateLimitDrops', 'tmUnknownPacketDrops', 'tmHopExhaustedPackets',
  'tmRouterHopsPreserved',
]);

interface TelemetryGraphsProps {
  nodeId: string;
  temperatureUnit?: TemperatureUnit;
  telemetryHours?: number;
  baseUrl?: string;
  /**
   * When true, render a row of time-range buttons (15m … 7d) above the graphs
   * that let the user choose how much history to load. The chosen range is
   * remembered in localStorage and shared across all surfaces that show the
   * selector: Device Info, Meshtastic node details, and MeshCore node details
   * (#4969). Usages that leave this off keep the fixed `telemetryHours`
   * window.
   */
  showTimeRangeSelector?: boolean;
  /**
   * What "Clean outliers…" opens: today's dialog unless a host draws its own
   * with the same props (the Workspace's outlier sheet, #6365).
   */
  OutlierDialog?: React.ComponentType<TelemetryOutlierDialogProps>;
}

/** localStorage key for the Device Info telemetry time-range selection. */
const TELEMETRY_RANGE_STORAGE_KEY = 'deviceInfoTelemetryHours';


/**
 * Helper function to calculate minimum timestamp from telemetry data
 * Returns Infinity if no valid timestamp found
 */
const getMinTimestamp = (data: TelemetryData[]): number => {
  let minTime = Infinity;
  data.forEach(item => {
    if (item.timestamp < minTime) minTime = item.timestamp;
  });
  return minTime;
};

/**
 * Build the plotted points for one chart: telemetry points (converted to the
 * display temperature unit), the solar overlay inside the telemetry window, and
 * a null gap point wherever samples are more than 3 hours apart.
 *
 * Pure, so the widget can memoize it on its inputs instead of re-running it
 * (and formatting a time label per point) on every render.
 */
const prepareChartData = (
  data: TelemetryData[],
  isTemperature: boolean,
  globalMinTime: number | undefined,
  temperatureUnit: TemperatureUnit,
  solarEstimates: Map<number, number>,
  timeFormat: TimeFormat,
  timeZone: string | undefined,
): ChartData[] => {
  // Create a map of all unique timestamps from both telemetry and solar data
  const allTimestamps = new Map<number, ChartData>();

  // Use global minimum time if provided (for uniform axes), otherwise use chart-specific minimum
  const minTelemetryTime = globalMinTime !== undefined ? globalMinTime : getMinTimestamp(data);
  const maxTelemetryTime = Date.now();

  // Add telemetry data points
  data.forEach(item => {
    allTimestamps.set(item.timestamp, {
      timestamp: item.timestamp,
      value: isTemperature ? formatTemperature(item.value, 'C', temperatureUnit) : item.value,
      time: formatTime(new Date(item.timestamp), timeFormat, timeZone),
    });
  });

  // Add solar data points (at their own timestamps)
  // Only include solar data within the GLOBAL telemetry time range
  // This prevents solar data from extending the time axis beyond actual telemetry data
  if (solarEstimates.size > 0 && minTelemetryTime !== Infinity) {
    // Use current time with a 5-minute buffer to account for minor clock differences
    const now = maxTelemetryTime + 5 * 60 * 1000;

    solarEstimates.forEach((wattsPerM2, timestamp) => {
      // Filter out data outside GLOBAL telemetry time bounds
      // Solar data should never extend the graph range beyond actual telemetry
      if (timestamp < minTelemetryTime || timestamp > now) return;

      if (allTimestamps.has(timestamp)) {
        // If telemetry exists at this timestamp, add solar data to it
        allTimestamps.get(timestamp)!.solarEstimate = wattsPerM2;
      } else {
        // Create a new point for solar-only data
        // Use null (not undefined) - Line will connect over these with connectNulls={true}
        allTimestamps.set(timestamp, {
          timestamp,
          value: null, // null = solar-only (will be skipped by Line with connectNulls)
          time: formatTime(new Date(timestamp), timeFormat, timeZone),
          solarEstimate: wattsPerM2,
        });
      }
    });
  }

  // Convert to array and sort by timestamp
  const sortedData = Array.from(allTimestamps.values()).sort((a, b) => a.timestamp - b.timestamp);

  // Insert gaps when telemetry points are more than 3 hours apart
  const threeHours = 3 * 60 * 60 * 1000; // 3 hours in milliseconds
  const dataWithGaps: ChartData[] = [];

  for (let i = 0; i < sortedData.length; i++) {
    dataWithGaps.push(sortedData[i]);

    // Check if we should insert a gap before the next point
    if (i < sortedData.length - 1) {
      const timeDiff = sortedData[i + 1].timestamp - sortedData[i].timestamp;

      if (timeDiff > threeHours) {
        // Insert a gap point to break the line
        dataWithGaps.push({
          timestamp: sortedData[i].timestamp + 1, // Just after current point
          value: null, // Use null to create a gap in the line
          time: '',
          solarEstimate: undefined,
        });
      }
    }
  }

  return dataWithGaps;
};

/** Shared empty defaults, so a missing value keeps the same identity across renders. */
const EMPTY_SOLAR_ESTIMATES = new Map<number, number>();
const EMPTY_TELEMETRY: TelemetryData[] = [];

const groupByType = (data: TelemetryData[]): Map<string, TelemetryData[]> => {
  const grouped = new Map<string, TelemetryData[]>();
  data.forEach(item => {
    if (!grouped.has(item.telemetryType)) {
      grouped.set(item.telemetryType, []);
    }
    grouped.get(item.telemetryType)!.push(item);
  });
  return grouped;
};

// Telemetry types that should show solar by default (power/environmental)
const SOLAR_DEFAULT_ON_TYPES = new Set([
  'batteryLevel',
  'battery_estimated',
  'voltage',
  'ch1Voltage',
  'ch1Current',
  'ch2Voltage',
  'ch2Current',
  'ch3Voltage',
  'ch3Current',
  'ch4Voltage',
  'ch4Current',
  'ch5Voltage',
  'ch5Current',
  'ch6Voltage',
  'ch6Current',
  'ch7Voltage',
  'ch7Current',
  'ch8Voltage',
  'ch8Current',
  'temperature',
  'humidity',
  'pressure',
  // Extended environment metrics affected by solar/weather
  'lux',
  'whiteLux',
  'irLux',
  'uvLux',
  'windSpeed',
  'windGust',
  'windLull',
  'soilTemperature',
  'soilMoisture',
]);

// Sub-component so hooks (useWidgetMode, useWidgetRange) can be called legally per widget
interface TelemetryGraphWidgetProps {
  nodeId: string;
  type: string;
  baseUrl: string;
  data: TelemetryData[];
  isPaxcounterCombined: boolean;
  bleData?: TelemetryData[];
  temperatureUnit: TemperatureUnit;
  globalTimeRange: [number, number] | null;
  globalMinTime: number | undefined;
  solarEstimates: Map<number, number>;
  solarMonitoringEnabled: boolean;
  getSolarVisibility: (type: string) => boolean;
  handleToggleSolar: (type: string) => void;
  favorites: Set<string>;
  createToggleFavorite: (type: string) => () => void;
  handleMenuClick: (e: React.MouseEvent<HTMLButtonElement>, type: string) => void;
  openMenu: string | null;
  menuPosition: { x: number; y: number } | null;
  handlePurgeData: (type: string) => void;
  /** Admin-only: open the outlier purge dialog for this chart (#5333). Absent ⇒ item hidden. */
  handleCleanOutliers?: (type: string) => void;
  chartColors: { bg: string; surface: string; text: string };
  getTelemetryLabel: (type: string) => string;
  getColor: (type: string) => string;
  timeFormat: TimeFormat;
  /** The node's zone (#6523); the browser's when undefined. */
  timeZone: string | undefined;
  hours: number;
  t: TranslateFn;
  canEditSettings: boolean;
}

const TelemetryGraphWidget: React.FC<TelemetryGraphWidgetProps> = ({
  nodeId,
  type,
  baseUrl,
  data,
  isPaxcounterCombined,
  bleData = EMPTY_TELEMETRY,
  temperatureUnit,
  globalTimeRange,
  globalMinTime,
  solarEstimates,
  solarMonitoringEnabled,
  getSolarVisibility,
  handleToggleSolar,
  favorites,
  createToggleFavorite,
  handleMenuClick,
  openMenu,
  menuPosition,
  handlePurgeData,
  handleCleanOutliers,
  chartColors,
  getTelemetryLabel,
  getColor,
  timeFormat,
  timeZone,
  hours,
  t,
  canEditSettings,
}) => {
  const [mode, setMode] = useWidgetMode(nodeId, type, baseUrl);
  const [range, setRange] = useWidgetRange(nodeId, type, baseUrl);

  /*
   * #5196: marker size has to answer to how much room each point actually gets,
   * and only the rendered card knows that — the same 24-hour series is legible
   * on a 600px desktop column and a solid blob in a ~300px phone card. Measure
   * the container and let `telemetryDotProp` scale the marker down (and off).
   * `chartWidth` starts at 0, which that helper reads as "not measured yet" and
   * answers with today's full-size markers, so the first paint is unchanged and
   * environments without ResizeObserver (jsdom) keep the old behaviour.
   */
  const chartWrapRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState(0);
  useEffect(() => {
    const el = chartWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width;
      if (typeof width === 'number') setChartWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [mode]);

  const isTemperature = isTemperatureType(type);
  // Humanize uptime, auto-scale current/power (#3261) and convert C/F, shared
  // with the cross-source dashboard (#5896).
  const display = useMemo(
    () => resolveSeriesDisplay(type, data.map(d => d.value), data[0]?.unit || '', temperatureUnit),
    [type, data, temperatureUnit]
  );
  const unit = display.unit;
  const label = isPaxcounterCombined ? 'Paxcounter' : getTelemetryLabel(type);
  const color = getColor(type);

  // Built once per data change, not on every render: the widget re-renders on
  // each parent update and on every chart-width measurement, and this walks
  // (and labels) every point.
  const scaledChartData = useMemo(() => {
    const chartData = prepareChartData(data, isTemperature, globalMinTime, temperatureUnit, solarEstimates, timeFormat, timeZone);

    if (isPaxcounterCombined) {
      const bleByTimestamp = new Map<number, number>();
      bleData.forEach(item => bleByTimestamp.set(item.timestamp, item.value));
      chartData.forEach(point => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const p = point as any;
        p.paxWifi = point.value;
        p.paxBle = bleByTimestamp.get(point.timestamp) ?? null;
        bleByTimestamp.delete(point.timestamp);
      });
      bleByTimestamp.forEach((value, timestamp) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const point: any = {
          timestamp,
          value: null,
          time: '',
          paxWifi: null,
          paxBle: value,
        };
        chartData.push(point);
      });
      chartData.sort((a, b) => a.timestamp - b.timestamp);
    }

    // Apply the display scale to the plotted series. The solar overlay lives on
    // its own axis (watt-hours) and is left untouched.
    return !isTemperature && display.factor !== 1
      ? chartData.map(d => ({ ...d, value: d.value == null ? d.value : d.value * display.factor }))
      : chartData;
  }, [data, isTemperature, globalMinTime, temperatureUnit, solarEstimates, timeFormat, timeZone, isPaxcounterCombined, bleData, display.factor]);

  const latest = getLatestValue(data);

  const canExportCsv = scaledChartData.length > 0;
  const handleExportCsv = () => {
    if (!canExportCsv) return;
    const rows = scaledChartData.map((d) => {
      // Paxcounter merge attaches paxWifi/paxBle on the chart point (same as plot).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const p = d as any;
      return {
        timestamp: d.timestamp,
        value: d.value,
        solarEstimate: d.solarEstimate,
        paxWifi: p.paxWifi as number | null | undefined,
        paxBle: p.paxBle as number | null | undefined,
      };
    });
    downloadTelemetryCsv(rows, { nodeId, telemetryType: type, unit, hours });
  };

  // Gauge/numeric modes display a single raw value, so convert it (and the
  // gauge range) to the selected unit. Ranges persist in base units (Celsius
  // for temperature, the stored A/W for current/power), so edits made in the
  // displayed unit are converted back before saving.
  const toDisplayTemp = display.toDisplay;
  const toStoredTemp = display.toStored;
  const handleRangeChange = (r: { min: number; max: number }) =>
    setRange({ min: toStoredTemp(r.min), max: toStoredTemp(r.max) });

  return (
    <div key={type} className="graph-container">
      <div className="graph-header">
        <h4 className="graph-title" title={`${label} ${unit ? `(${unit})` : ''}`}>
          {label} {unit && `(${unit})`}
        </h4>
        <div className="graph-actions">
          {canEditSettings && (
            <div className="mode-toggle-group" role="group" aria-label="Display mode">
              <button
                className={`mode-toggle-btn ${mode === 'chart' ? 'active' : ''}`}
                onClick={() => setMode('chart')}
                title="Chart"
                aria-label="Chart mode"
              >
                ~
              </button>
              <button
                className={`mode-toggle-btn ${mode === 'gauge' ? 'active' : ''}`}
                onClick={() => setMode('gauge')}
                title="Gauge"
                aria-label="Gauge mode"
              >
                ⊙
              </button>
              <button
                className={`mode-toggle-btn ${mode === 'numeric' ? 'active' : ''}`}
                onClick={() => setMode('numeric')}
                title="Numeric"
                aria-label="Numeric mode"
              >
                #
              </button>
            </div>
          )}
          {solarMonitoringEnabled && (
            <button
              className={`solar-toggle-btn ${getSolarVisibility(type) ? 'active' : ''}`}
              onClick={() => handleToggleSolar(type)}
              aria-label={getSolarVisibility(type) ? t('telemetry.hide_solar') : t('telemetry.show_solar')}
              title={getSolarVisibility(type) ? t('telemetry.hide_solar') : t('telemetry.show_solar')}
            >
              <UiIcon name={getSolarVisibility(type) ? 'sun' : 'visibilityOff'} size={15} />
            </button>
          )}
          <button
            className="telemetry-export-btn"
            onClick={handleExportCsv}
            disabled={!canExportCsv}
            aria-label={t('telemetry.export_csv')}
            title={t('telemetry.export_csv')}
          >
            <UiIcon name="downloadData" size={15} />
          </button>
          <button
            className={`favorite-btn ${favorites.has(type) ? 'favorited' : ''}`}
            onClick={createToggleFavorite(type)}
            aria-label={favorites.has(type) ? t('telemetry.remove_favorite') : t('telemetry.add_favorite')}
          >
            <UiIcon name={favorites.has(type) ? 'favorite' : 'favoriteOff'} size={15} />
          </button>
          {/* The estimate (#6674) has no stored rows, so there is nothing to purge or clean. */}
          {type !== ESTIMATED_BATTERY_TELEMETRY_TYPE && (<>
          <button
            className="graph-menu-btn"
            onClick={e => handleMenuClick(e, type)}
            aria-label={t('telemetry.more_options')}
          >
            ⋯
          </button>
          {openMenu === type && menuPosition && (
            <div
              className="telemetry-context-menu"
              style={{
                position: 'fixed',
                top: `${menuPosition.y}px`,
                left: `${menuPosition.x}px`,
              }}
              onClick={e => e.stopPropagation()}
            >
              {handleCleanOutliers && (
                <button className="context-menu-item" onClick={() => handleCleanOutliers(type)}>
                  {t('telemetry_outliers.menu_item')}
                </button>
              )}
              <button className="context-menu-item" onClick={() => handlePurgeData(type)}>
                {t('telemetry.purge_data')}
              </button>
            </div>
          )}
          </>)}
        </div>
      </div>

      {isDeviceCounterType(type) && <DeviceCounterNote text={t('telemetry.device_counter_note')} />}

      {mode === 'gauge' ? (
        latest ? (
          <TelemetryGauge
            value={toDisplayTemp(latest.value)}
            min={toDisplayTemp(range.min)}
            max={toDisplayTemp(range.max)}
            unit={unit}
            color={color}
            timestamp={latest.timestamp}
            timeZone={timeZone}
            nodeId={nodeId}
            onRangeChange={handleRangeChange}
            canEditRange={canEditSettings}
            formatValue={display.formatValue}
          />
        ) : (
          <div className="telemetry-no-data">{t('telemetry.no_data')}</div>
        )
      ) : mode === 'numeric' ? (
        latest ? (
          <TelemetryNumericLabel
            value={toDisplayTemp(latest.value)}
            unit={unit}
            color={color}
            timestamp={latest.timestamp}
            timeZone={timeZone}
            formatValue={display.formatValue}
          />
        ) : (
          <div className="telemetry-no-data">{t('telemetry.no_data')}</div>
        )
      ) : (
        <div ref={chartWrapRef}>
        <ResponsiveContainer width="100%" height={200}>
          <ComposedChart data={scaledChartData} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#ccc" />
            <XAxis
              dataKey="timestamp"
              type="number"
              domain={globalTimeRange || ['dataMin', 'dataMax']}
              tick={{ fontSize: 12 }}
              tickFormatter={timestamp => formatChartAxisTimestamp(timestamp, globalTimeRange, timeFormat, timeZone)}
            />
            <YAxis
              yAxisId="left"
              tick={{ fontSize: 12 }}
              domain={['auto', 'auto']}
              allowDecimals={!INTEGER_TELEMETRY_TYPES.has(type)}
              tickFormatter={
                display.formatValue ??
                (INTEGER_TELEMETRY_TYPES.has(type)
                  ? (v: number) => Math.round(v).toString()
                  : undefined)
              }
            />
            <YAxis
              yAxisId="right"
              orientation="right"
              tick={{ fontSize: 12 }}
              domain={['auto', 'auto']}
              hide={true}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: chartColors.bg,
                border: `1px solid ${chartColors.surface}`,
                borderRadius: '4px',
                color: chartColors.text,
              }}
              labelStyle={{ color: chartColors.text }}
              formatter={(value, name) =>
                // Sunlight overlay reads as W/m² (#6523); round the rest
                // (bucket averages are long floats, #4173 review L20).
                name === 'solarEstimate'
                  ? [formatSunlight(value), t('solar.tooltip_label')]
                  : typeof value !== 'number'
                    ? value
                    : (display.formatValue ?? formatTelemetryNumber)(value)
              }
              labelFormatter={value => formatInTimeZone(new Date(value as number), TOOLTIP_TIME_OPTIONS, timeZone)}
            />
            {getSolarVisibility(type) && solarEstimates.size > 0 && (
              <Area
                yAxisId="right"
                type="monotone"
                dataKey="solarEstimate"
                fill="#f9e2af"
                fillOpacity={0.3}
                stroke="#f9e2af"
                strokeOpacity={0.5}
                strokeWidth={1}
                connectNulls={true}
                isAnimationActive={false}
              />
            )}
            {isPaxcounterCombined ? (
              <>
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="paxWifi"
                  name="WiFi"
                  stroke={getColor('paxcounterWifi')}
                  strokeWidth={2}
                  dot={telemetryDotProp(scaledChartData.length, chartWidth, getColor('paxcounterWifi'))}
                  activeDot={{ r: 5 }}
                  connectNulls={true}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="paxBle"
                  name="BLE"
                  stroke={getColor('paxcounterBle')}
                  strokeWidth={2}
                  dot={telemetryDotProp(scaledChartData.length, chartWidth, getColor('paxcounterBle'))}
                  activeDot={{ r: 5 }}
                  connectNulls={true}
                  isAnimationActive={false}
                />
              </>
            ) : (
              <Line
                yAxisId="left"
                type="monotone"
                dataKey="value"
                stroke={color}
                strokeWidth={2}
                dot={telemetryDotProp(scaledChartData.length, chartWidth, color)}
                activeDot={{ r: 5 }}
                connectNulls={true}
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
        {getSolarVisibility(type) && solarEstimates.size > 0 && <SolarCredit />}
        </div>
      )}
    </div>
  );
};

const TelemetryGraphs: React.FC<TelemetryGraphsProps> = React.memo(
  ({ nodeId, temperatureUnit = 'C', telemetryHours = 24, baseUrl = '', showTimeRangeSelector = false, OutlierDialog = TelemetryOutlierDialog }) => {
    const { t } = useTranslation();
    const csrfFetch = useCsrfFetch();
    const { showToast } = useToast();
    const { solarMonitoringEnabled, timeFormat, telemetryRetentionDays, favoriteTelemetryStorageDays } = useSettings();
    const rangePresets = useMemo(
      () => telemetryRangePresets(telemetryRetentionDays, favoriteTelemetryStorageDays),
      [telemetryRetentionDays, favoriteTelemetryStorageDays],
    );
    const { hasPermission, authStatus } = useAuth();
    // The outlier purge routes are admin-only (#5333); hide the menu item otherwise.
    const isAdmin = authStatus?.user?.isAdmin ?? false;
    const [outlierType, setOutlierType] = useState<string | null>(null);
    // 'settings' is sourcey (Phase 6 #4416). This only toggles a local
    // chart/gauge display mode — it never calls a settings API — so
    // anySource is the closest mirror of "holds settings:write somewhere",
    // matching the general unscoped gate used elsewhere in this component tree.
    const canEditSettings = hasPermission('settings', 'write', { anySource: true });
    const { sourceId } = useSource();
    // The telemetry endpoints require a sourceId; mirror useTelemetry's
    // fallback so purge targets the same source the charts read (#4963).
    const fallbackSourceId = useResolvedSourceId();
    const effectiveSourceId = sourceId ?? fallbackSourceId;
    const [openMenu, setOpenMenu] = useState<string | null>(null);
    const [menuPosition, setMenuPosition] = useState<{
      x: number;
      y: number;
    } | null>(null);
    // Track solar visibility per telemetry type
    const [solarVisibility, setSolarVisibility] = useState<Map<string, boolean>>(new Map());

    // Selected telemetry window (hours). Only meaningful when the time-range
    // selector is shown; otherwise the fixed `telemetryHours` prop is used.
    // Seeds from the user's last Device Info choice (localStorage), falling
    // back to the configured default window.
    const [selectedHours, setSelectedHours] = useState<number>(() => {
      if (!showTimeRangeSelector) return telemetryHours;
      try {
        const stored = window.localStorage.getItem(TELEMETRY_RANGE_STORAGE_KEY);
        const parsed = stored !== null ? parseFloat(stored) : NaN;
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= TELEMETRY_MAX_QUERY_HOURS) {
          return parsed;
        }
      } catch {
        // localStorage may be unavailable (e.g. private mode); fall through.
      }
      return telemetryHours;
    });

    // A custom start/end window (#6829) replaces the preset while set. Not
    // persisted: a fixed past window would look stale on the next visit.
    const [customRange, setCustomRange] = useState<TelemetryWindow | null>(null);
    const storedDays = telemetryStoredDays(telemetryRetentionDays, favoriteTelemetryStorageDays);

    const effectiveHours = customRange
      ? windowHours(customRange)
      : showTimeRangeSelector ? selectedHours : telemetryHours;

    const handleSelectRange = useCallback((hours: number) => {
      setCustomRange(null);
      setSelectedHours(hours);
      try {
        window.localStorage.setItem(TELEMETRY_RANGE_STORAGE_KEY, String(hours));
      } catch {
        // Persisting is best-effort; ignore storage failures.
      }
    }, []);

    // Fetch telemetry data using TanStack Query
    const presetQuery = useTelemetry({
      nodeId,
      hours: effectiveHours,
      baseUrl,
      sourceId,
      enabled: !customRange,
    });
    // Custom range (#6829): the server averages the window to ~1000 points
    // per series, so a year-long range stays fast.
    const customQuery = useTelemetryWindow({
      nodeId,
      start: customRange?.startMs ?? 0,
      end: customRange?.endMs ?? 0,
      types: [],
      baseUrl,
      sourceId,
      enabled: !!customRange,
    });
    const telemetryData = (customRange ? customQuery.data?.points : presetQuery.data) ?? EMPTY_TELEMETRY;
    const loading = customRange ? customQuery.isLoading : presetQuery.isLoading;
    const telemetryError = customRange ? customQuery.error : presetQuery.error;
    const refetchTelemetry = customRange ? customQuery.refetch : presetQuery.refetch;
    const windowEndMs = customRange?.endMs;

    // Time bounds for the sunlight overlay, from the telemetry window
    const telemetryTimeBounds = useMemo(() => {
      if (telemetryData.length === 0) {
        return null;
      }

      const minTime = getMinTimestamp(telemetryData);
      if (minTime === Infinity) {
        return null;
      }

      return {
        start: Math.floor(minTime / 1000), // Convert to Unix timestamp (seconds)
        end: Math.floor((windowEndMs ?? Date.now()) / 1000),
      };
    }, [telemetryData, windowEndMs]);

    // This node's Open-Meteo sunlight curve (W/m², #6523)
    const { data: solarEstimates = EMPTY_SOLAR_ESTIMATES } = useSolarIrradiance({
      baseUrl,
      sourceId: effectiveSourceId,
      nodeId,
      startTimestamp: telemetryTimeBounds?.start,
      endTimestamp: telemetryTimeBounds?.end,
      enabled: solarMonitoringEnabled && !!telemetryTimeBounds,
    });

    // The node's zone (#6523): every time on this panel is drawn in it.
    const { data: nodeTimezone } = useNodeTimezone({ baseUrl, sourceId: effectiveSourceId, nodeId });
    const timeZone = nodeTimezone?.timeZone;

    // Fetch favorites using TanStack Query
    const { data: favorites = new Set<string>() } = useFavorites({
      nodeId,
      baseUrl,
    });

    // Mutation for toggling favorites with optimistic updates
    const toggleFavoriteMutation = useToggleFavorite({
      baseUrl,
      onError: message => {
        logger.error('Error saving favorite:', message);
        showToast(t('telemetry.favorite_save_failed'), 'error');
      },
    });

    // Convert error to string for display
    const error = telemetryError
      ? telemetryError instanceof Error
        ? telemetryError.message
        : t('telemetry.load_failed')
      : null;

    // Get computed CSS color values for chart styling (Recharts doesn't support CSS variables in inline styles)
    const [chartColors, setChartColors] = useState({
      bg: '#1e1e2e',
      surface: '#45475a',
      text: '#cdd6f4',
    });

    // Update chart colors when theme changes
    useEffect(() => {
      const updateColors = () => {
        const rootStyle = getComputedStyle(document.documentElement);
        const bg = rootStyle.getPropertyValue('--color-bg').trim();
        const surface = rootStyle.getPropertyValue('--color-surface').trim();
        const text = rootStyle.getPropertyValue('--color-text').trim();

        if (bg && surface && text) {
          setChartColors({ bg, surface, text });
        }
      };

      updateColors();

      // Listen for theme changes
      const observer = new MutationObserver(mutations => {
        mutations.forEach(mutation => {
          if (mutation.type === 'attributes' && mutation.attributeName === 'data-theme') {
            updateColors();
          }
        });
      });

      observer.observe(document.documentElement, { attributes: true });

      return () => observer.disconnect();
    }, []);

    // Create stable callback factory for favorite toggles
    const createToggleFavorite = useCallback(
      (type: string) => {
        return () =>
          toggleFavoriteMutation.mutate({
            nodeId,
            telemetryType: type,
            currentFavorites: favorites,
          });
      },
      [toggleFavoriteMutation, nodeId, favorites]
    );

    // Get solar visibility for a telemetry type (defaults based on type)
    const getSolarVisibility = useCallback(
      (type: string): boolean => {
        if (solarVisibility.has(type)) {
          return solarVisibility.get(type)!;
        }
        // Default: enabled for power/environmental, disabled for others
        return SOLAR_DEFAULT_ON_TYPES.has(type);
      },
      [solarVisibility]
    );

    // Toggle solar visibility for a telemetry type
    const handleToggleSolar = useCallback((type: string) => {
      setSolarVisibility(prev => {
        const next = new Map(prev);
        const currentValue = prev.has(type) ? prev.get(type)! : SOLAR_DEFAULT_ON_TYPES.has(type);
        next.set(type, !currentValue);
        return next;
      });
    }, []);

    // Handle menu open/close
    const handleMenuClick = (event: React.MouseEvent<HTMLButtonElement>, telemetryType: string) => {
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      setMenuPosition({ x: rect.left, y: rect.bottom });
      setOpenMenu(openMenu === telemetryType ? null : telemetryType);
    };

    // Close menu when clicking outside
    useEffect(() => {
      const handleClickOutside = () => {
        if (openMenu) {
          setOpenMenu(null);
          setMenuPosition(null);
        }
      };

      if (openMenu) {
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
      }
    }, [openMenu]);

    const handleCleanOutliers = (telemetryType: string) => {
      setOpenMenu(null);
      setMenuPosition(null);
      setOutlierType(telemetryType);
    };

    // Handle purge data
    const handlePurgeData = async (telemetryType: string) => {
      const confirmed = window.confirm(t('telemetry.purge_confirm', { type: getTelemetryLabel(telemetryType) }));

      if (!confirmed) {
        setOpenMenu(null);
        setMenuPosition(null);
        return;
      }

      try {
        // The DELETE endpoint rejects requests without a sourceId (400
        // MISSING_SOURCE_ID), which surfaced as "Failed to purge" on every
        // purge attempt (#4963).
        if (!effectiveSourceId) {
          showToast(t('telemetry.purge_failed'), 'error');
          return;
        }
        const response = await csrfFetch(
          `${baseUrl}/api/telemetry/${nodeId}/${telemetryType}?sourceId=${encodeURIComponent(effectiveSourceId)}`,
          { method: 'DELETE' },
        );

        if (!response.ok) {
          if (response.status === 403) {
            showToast(t('telemetry.purge_permission_denied'), 'error');
            return;
          }
          throw new Error(`Server returned ${response.status}`);
        }

        showToast(t('telemetry.purge_success', { type: getTelemetryLabel(telemetryType) }), 'success');

        // Refresh telemetry data using TanStack Query
        void refetchTelemetry();
      } catch (error) {
        logger.error('Error purging telemetry data:', error);
        showToast(t('telemetry.purge_failed'), 'error');
      } finally {
        setOpenMenu(null);
        setMenuPosition(null);
      }
    };

    const getColor = (type: string): string => {
      const colors: { [key: string]: string } = {
        batteryLevel: '#82ca9d',
        voltage: '#8884d8',
        channelUtilization: '#ffc658',
        airUtilTx: '#ff7c7c',
        temperature: '#ff8042',
        humidity: '#00c4cc',
        pressure: '#a28dff',
        snr: '#94e2d5', // Catppuccin teal - for signal quality (legacy)
        snr_local: '#89dceb', // Catppuccin sky - for local SNR measurements
        snr_remote: '#a6e3a1', // Catppuccin green - for remote SNR reports
        rssi: '#f9e2af', // Catppuccin yellow - for signal strength
        ch1Voltage: '#d084d8',
        ch1Current: '#ff6b9d',
        ch2Voltage: '#c084ff',
        ch2Current: '#ff6bcf',
        ch3Voltage: '#84d0c0',
        ch3Current: '#6bff8f',
        ch4Voltage: '#d8d084',
        ch4Current: '#ffcf6b',
        ch5Voltage: '#d88488',
        ch5Current: '#ff8b6b',
        ch6Voltage: '#8488d8',
        ch6Current: '#6b8bff',
        ch7Voltage: '#88d8c0',
        ch7Current: '#6bffcf',
        ch8Voltage: '#d8c088',
        ch8Current: '#ffbf6b',
        altitude: '#74c0fc',
        sats_in_view: '#f9e2af', // Yellow for satellite count
        // Air Quality metrics - using earthy/green tones for PM and blue/purple for particles
        pm10Standard: '#a6da95', // Light green
        pm25Standard: '#8bd5ca', // Teal
        pm100Standard: '#7dc4e4', // Blue
        pm10Environmental: '#91d7e3', // Sky
        pm25Environmental: '#7dc4e4', // Sapphire
        pm100Environmental: '#8aadf4', // Lavender
        particles03um: '#b7bdf8', // Lavender light
        particles05um: '#c6a0f6', // Mauve
        particles10um: '#f5bde6', // Pink
        particles25um: '#ee99a0', // Maroon
        particles50um: '#f5a97f', // Peach
        particles100um: '#eed49f', // Yellow
        co2: '#ed8796', // Red for CO2 (important air quality indicator)
        co2Temperature: '#f5a97f', // Peach
        co2Humidity: '#91d7e3', // Sky blue
        // Newer SEN5x-class AirQualityMetrics fields (#3507)
        pm40Standard: '#94e2d5', // Teal-green (between PM2.5 and PM10 tones)
        particles40um: '#f2a9c4', // Rose (between 2.5µm maroon and 5.0µm peach)
        particlesTps: '#cad3f5', // Text-light — typical particle size
        formFormaldehyde: '#e78284', // Red — formaldehyde concentration
        formHumidity: '#85c1dc', // Sky — formaldehyde sensor RH
        formTemperature: '#ef9f76', // Peach — formaldehyde sensor temp
        pmTemperature: '#f0a07a', // Peach variant — PM sensor temp
        pmHumidity: '#81c8be', // Teal — PM sensor RH
        pmVocIdx: '#a6d189', // Green — VOC index
        pmNoxIdx: '#e5c890', // Yellow — NOx index
        // Paxcounter metrics
        paxcounterWifi: '#ff9500', // Orange
        paxcounterBle: '#17c0fa', // Cyan
        paxcounterUptime: '#9c88ff', // Purple
        // MeshMonitor system metrics
        systemNodeCount: '#89b4fa', // Blue - system active nodes
        systemDirectNodeCount: '#a6e3a1', // Green - system direct nodes
        timeOffset: '#f2cdcd', // Catppuccin flamingo - clock offset
        // Extended Environment metrics
        gasResistance: '#cba6f7', // Mauve - air quality related
        iaq: '#f38ba8', // Red - important air quality indicator
        lux: '#f9e2af', // Yellow - light
        whiteLux: '#cdd6f4', // Light - white light
        irLux: '#f5c2e7', // Pink - infrared
        uvLux: '#b4befe', // Lavender - UV
        windDirection: '#94e2d5', // Teal - wind
        windSpeed: '#89dceb', // Sky - wind
        windGust: '#74c7ec', // Sapphire - wind
        windLull: '#89b4fa', // Blue - wind
        rainfall1h: '#74c7ec', // Sapphire - rain
        rainfall24h: '#7287fd', // Blue - rain
        soilMoisture: '#a6e3a1', // Green - soil
        soilTemperature: '#fab387', // Peach - soil temp
        radiation: '#eba0ac', // Maroon - radiation (warning color)
        distance: '#94e2d5', // Teal - distance/water level
        weight: '#cdd6f4', // Text - weight
        envVoltage: '#f5c2e7', // Pink - deprecated env voltage
        envCurrent: '#cba6f7', // Mauve - deprecated env current
      };
      return colors[type] || '#8884d8';
    };

    // Sub-hour windows (e.g. the 15-minute preset) read awkwardly as
    // fractional hours, so render those with a minutes-based title instead.
    const titleText = customRange
      ? t('telemetry.title_custom', { range: formatTelemetryWindow(customRange) })
      : effectiveHours < 1
      ? t('telemetry.title_minutes', { count: Math.round(effectiveHours * 60) })
      : t('telemetry.title', { count: effectiveHours });

    const header = (
      <div className="telemetry-graphs-header">
        <h3 className="telemetry-title">{titleText}</h3>
        <NodeTimezoneControl baseUrl={baseUrl} sourceId={effectiveSourceId} nodeId={nodeId} timezone={nodeTimezone} />
        {showTimeRangeSelector && (
          <div
            className="telemetry-range-selector"
            role="group"
            aria-label={t('telemetry.time_range')}
          >
            {rangePresets.map(preset => (
              <button
                key={preset.label}
                type="button"
                className={`telemetry-range-btn ${!customRange && effectiveHours === preset.hours ? 'active' : ''}`}
                onClick={() => handleSelectRange(preset.hours)}
                aria-pressed={!customRange && effectiveHours === preset.hours}
              >
                {preset.label}
              </button>
            ))}
            <TelemetryCustomRange
              value={customRange}
              onChange={setCustomRange}
              maxDays={storedDays}
              buttonClassName="telemetry-range-btn"
            />
          </div>
        )}
      </div>
    );

    // Memoized so each chart widget gets the same series arrays across renders
    // and its own memoized chart data survives unrelated parent updates.
    // #6600: nodes that report voltage but no battery percent get a derived
    // "Battery (estimated)" series from the node's battery chemistry.
    const batteryChemistry = chemistryFor(useBatteryChemistryMap(), nodeId);
    const groupedData = useMemo(
      () => groupByType([...telemetryData, ...deriveEstimatedBatteryRows(telemetryData, batteryChemistry)]),
      [telemetryData, batteryChemistry],
    );

    if (loading) {
      return <div className="telemetry-loading">{t('telemetry.loading')}</div>;
    }

    if (error) {
      return (
        <div className="telemetry-empty" style={{ color: '#f38ba8' }}>
          {t('common.error')}: {error}
        </div>
      );
    }

    if (telemetryData.length === 0) {
      // Keep the range selector reachable (#5498): the chosen range persists
      // across nodes, so a short window picked on another node can leave this
      // one empty. Without the header there'd be no way to widen it again.
      if (showTimeRangeSelector) {
        return (
          <div className="telemetry-graphs">
            {header}
            <div className="telemetry-empty">{t('telemetry.no_data')}</div>
          </div>
        );
      }
      return <div className="telemetry-empty">{t('telemetry.no_data')}</div>;
    }


    // Calculate global time range across all telemetry data (excluding solar)
    // Min time: earliest telemetry datapoint, Max time: current time
    // Solar data should not extend the time range beyond actual telemetry data
    const getGlobalTimeRange = (): [number, number] | null => {
      if (telemetryData.length === 0) {
        return null;
      }

      let minTime = Infinity;

      telemetryData.forEach(item => {
        if (item.timestamp < minTime) minTime = item.timestamp;
      });

      if (minTime === Infinity) {
        return null;
      }

      // Use current time as the maximum time, or the custom window's end
      const maxTime = customRange ? customRange.endMs : Date.now();

      return [minTime, maxTime];
    };

    const globalTimeRange = getGlobalTimeRange();
    const globalMinTime = globalTimeRange ? globalTimeRange[0] : undefined;

    // Filter out position telemetry (latitude, longitude)
    // Filter out altitude if it hasn't changed
    const filteredData = Array.from(groupedData.entries()).filter(([type, data]) => {
      // Never show latitude or longitude graphs
      if (type === 'latitude' || type === 'longitude') {
        return false;
      }

      // paxcounterBle is combined into the paxcounterWifi chart
      if (type === 'paxcounterBle') {
        return false;
      }

      // MeshMonitor-computed transport series component types are the raw
      // per-class rows behind the combined TransportSeriesGraphs charts
      // (#5101 Phase 3); only the local node ever has them, so they'd
      // otherwise clutter its graph list as six single-line charts.
      if (isTransportSeriesComponentType(type)) {
        return false;
      }

      // For altitude, only show if values have changed
      if (type === 'altitude') {
        const values = data.map(d => d.value);
        const uniqueValues = new Set(values);
        // If all values are the same, don't show the graph
        return uniqueValues.size > 1;
      }

      return true;
    })
      // Stable, deterministic order (#3436): favorited metrics first, then
      // alphabetical by display label. Previously the order came from the
      // grouping Map's insertion order, which reshuffled on almost every
      // telemetry update, making it hard to track a specific graph. New
      // metrics now slot into their alphabetical position instead of jumping
      // around.
      .sort(([typeA], [typeB]) => compareTelemetryGraphs(typeA, typeB, favorites, getTelemetryLabel));

    // Group by category (#4930) so weather graphs sit next to weather
    // graphs, power next to power, and so on. `Favorites` is a pinned
    // pseudo-category built from the same underlying entries; favorited
    // graphs also stay in their natural category below.
    const categoryBuckets = new Map<TelemetryCategory, Array<[string, TelemetryData[]]>>();
    for (const entry of filteredData) {
      const [type] = entry;
      const cat = getTelemetryCategory(type);
      const bucket = categoryBuckets.get(cat);
      if (bucket) bucket.push(entry);
      else categoryBuckets.set(cat, [entry]);
    }
    const favoriteEntries = filteredData.filter(([type]) => favorites.has(type));
    if (favoriteEntries.length > 0) {
      categoryBuckets.set('favorites', favoriteEntries);
    }
    const sectionedData: Array<{ category: TelemetryCategory; entries: Array<[string, TelemetryData[]]> }> = [];
    for (const cat of TELEMETRY_CATEGORY_ORDER) {
      const entries = categoryBuckets.get(cat);
      if (!entries || entries.length === 0) continue;
      sectionedData.push({ category: cat, entries });
    }

    return (
      <div className="telemetry-graphs">
        {header}
        {sectionedData.map(({ category, entries }) => (
          <section
            key={category}
            className="telemetry-category"
            aria-labelledby={`telemetry-cat-${category}`}
          >
            <h4 id={`telemetry-cat-${category}`} className="telemetry-category-title">
              {t(
                `telemetry.category.${category}`,
                TELEMETRY_CATEGORY_LABELS[category],
              )}
            </h4>
            <div className="graphs-grid">
              {entries.map(([type, data]) => (
                <TelemetryGraphWidget
                  key={`${category}-${type}`}
                  nodeId={nodeId}
                  type={type}
                  baseUrl={baseUrl}
                  data={data}
                  isPaxcounterCombined={type === 'paxcounterWifi'}
                  bleData={groupedData.get('paxcounterBle')}
                  temperatureUnit={temperatureUnit}
                  globalTimeRange={globalTimeRange}
                  globalMinTime={globalMinTime}
                  solarEstimates={solarEstimates}
                  solarMonitoringEnabled={solarMonitoringEnabled}
                  getSolarVisibility={getSolarVisibility}
                  handleToggleSolar={handleToggleSolar}
                  favorites={favorites}
                  createToggleFavorite={createToggleFavorite}
                  handleMenuClick={handleMenuClick}
                  openMenu={openMenu}
                  menuPosition={menuPosition}
                  handlePurgeData={handlePurgeData}
                  handleCleanOutliers={isAdmin && effectiveSourceId ? handleCleanOutliers : undefined}
                  chartColors={chartColors}
                  getTelemetryLabel={getTelemetryLabel}
                  getColor={getColor}
                  timeFormat={timeFormat}
                  timeZone={timeZone}
                  hours={effectiveHours}
                  t={t}
                  canEditSettings={canEditSettings}
                />
              ))}
            </div>
          </section>
        ))}
        {isAdmin && effectiveSourceId && (
          <OutlierDialog
            isOpen={outlierType !== null}
            onClose={() => setOutlierType(null)}
            sourceId={effectiveSourceId}
            telemetryType={outlierType ?? undefined}
            nodeId={nodeId}
            nodeLabel={nodeId}
            timeZone={timeZone}
            getTypeLabel={getTelemetryLabel}
            onPurged={() => void refetchTelemetry()}
          />
        )}
      </div>
    );
  }
);

TelemetryGraphs.displayName = 'TelemetryGraphs';

export default TelemetryGraphs;
