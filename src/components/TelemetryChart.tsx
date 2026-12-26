/**
 * TelemetryChart - Individual telemetry chart component with data fetching
 *
 * This component encapsulates:
 * - Telemetry data fetching via useTelemetry hook
 * - Chart rendering with Recharts
 * - Drag and drop support
 *
 * Each chart manages its own data fetching, which provides:
 * - Automatic caching via TanStack Query
 * - Request deduplication (same node won't be fetched twice)
 * - Independent loading states per chart
 * - Better separation of concerns
 */

import React, { useMemo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ComposedChart, Line, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useTelemetry, useTelemetryWindow, useSolarIrradiance, type TelemetryData } from '../hooks/useTelemetry';
import { type TemperatureUnit, formatTemperature, getTemperatureUnit, isTemperatureType } from '../utils/temperature';
import { formatChartAxisTimestamp, formatInTimeZone, formatTime } from '../utils/datetime';
import { useSettings, type TimeFormat } from '../contexts/SettingsContext';
import type { TelemetryNodeInfo } from '../types/device';
import type { ChartData } from '../types/ui';
import { useWidgetMode } from '../hooks/useWidgetMode';
import { useWidgetRange } from '../hooks/useWidgetRange';
import { useSource } from '../contexts/SourceContext';
import { getLatestValue } from '../utils/telemetry';
import { telemetryDotProp } from '../utils/telemetryChartDensity';
import { telemetryDisplayScale, formatTelemetryNumber } from '../utils/telemetryFormat';
import { buildTelemetryFilename, telemetrySeriesToCsv } from '../utils/telemetryChartCsv';
import { downloadTextFile } from '../utils/nodeExport';
import TelemetryGauge from './TelemetryGauge';
import NodeTimezoneControl from './NodeTimezoneControl';
import { useNodeTimezone } from '../hooks/useNodeTimezone';
import TelemetryNumericLabel from './TelemetryNumericLabel';
import { UiIcon } from './icons';
import SolarCredit from './SolarCredit';
import { formatSunlight } from '../utils/solarGrid';
import DeviceCounterNote from './DeviceCounterNote';
import { isDeviceCounterType } from '../utils/deviceCounters';
import { chartYDomain, hasFixedYBound, type ChartYRange } from '../utils/chartYRange';
import ChartYRangeEditor from './ChartYRangeEditor/ChartYRangeEditor';
import yRangeStyles from './ChartYRangeEditor/ChartYRangeEditor.module.css';
import TelemetryDetailModal from './TelemetryDetailModal/TelemetryDetailModal';
import { chemistryFor, useBatteryChemistryMap } from '../hooks/useBatteryChemistry';
import { parseNeighborSnrType } from '../utils/meshcoreNeighborSnr';
import { deriveEstimatedBatteryRows, ESTIMATED_BATTERY_TELEMETRY_TYPE } from '../utils/batteryChemistry';

interface FavoriteChart {
  nodeId: string;
  telemetryType: string;
}

/** Chart tooltip time label, as `toLocaleString([], …)` drew it before #6523. */
const TOOLTIP_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

interface TelemetryChartProps {
  id: string;
  favorite: FavoriteChart;
  node: TelemetryNodeInfo | undefined;
  temperatureUnit: TemperatureUnit;
  hours: number;
  baseUrl: string;
  globalTimeRange: [number, number] | null;
  globalMinTime: number | undefined;
  onRemove: (nodeId: string, telemetryType: string) => void;
  /** Workspace board (Task 8.1): the body only, without the card, drag handle, title and remove button. */
  bare?: boolean;
  onDataLoaded?: (key: string, data: TelemetryData[]) => void;
  showSolar?: boolean;
  onToggleSolar?: (nodeId: string, telemetryType: string, show: boolean) => void;
  solarMonitoringEnabled?: boolean;
  /** Fixed Y-axis bounds in the series' stored unit (#6348); absent = auto. */
  yRange?: ChartYRange | null;
  /** Save a new Y range (stored unit), or null for auto. Absent: no editor. */
  onYRangeChange?: (nodeId: string, telemetryType: string, range: ChartYRange | null) => void;
}

// Translation keys for telemetry types
const TELEMETRY_LABEL_KEYS: Record<string, string> = {
  batteryLevel: 'telemetry.battery_level',
  battery_estimated: 'telemetry.battery_estimated',
  voltage: 'telemetry.voltage',
  channelUtilization: 'telemetry.channel_utilization',
  airUtilTx: 'telemetry.air_util_tx',
  temperature: 'telemetry.temperature',
  humidity: 'telemetry.humidity',
  pressure: 'telemetry.barometric_pressure',
  ch1Voltage: 'telemetry.ch1_voltage',
  ch1Current: 'telemetry.ch1_current',
  paxcounterWifi: 'telemetry.paxcounter_wifi',
  paxcounterBle: 'telemetry.paxcounter_ble',
  paxcounterUptime: 'telemetry.paxcounter_uptime',
  // Traffic Management stats (firmware TrafficManagementStats telemetry)
  tmPacketsInspected: 'telemetry.tm_packets_inspected',
  tmPositionDedupDrops: 'telemetry.tm_position_dedup_drops',
  tmNodeinfoCacheHits: 'telemetry.tm_nodeinfo_cache_hits',
  tmRateLimitDrops: 'telemetry.tm_rate_limit_drops',
  tmUnknownPacketDrops: 'telemetry.tm_unknown_packet_drops',
  tmHopExhaustedPackets: 'telemetry.tm_hop_exhausted_packets',
  tmRouterHopsPreserved: 'telemetry.tm_router_hops_preserved',
};

// Fallback labels (used when translation is not available or for sorting/filtering)
const TELEMETRY_LABELS: Record<string, string> = {
  batteryLevel: 'Battery Level',
  battery_estimated: 'Battery (estimated)',
  voltage: 'Voltage',
  channelUtilization: 'Channel Utilization',
  airUtilTx: 'Air Utilization (TX)',
  temperature: 'Temperature',
  humidity: 'Humidity',
  pressure: 'Barometric Pressure',
  ch1Voltage: 'Channel 1 Voltage',
  ch1Current: 'Channel 1 Current',
  paxcounterWifi: 'Paxcounter WiFi',
  paxcounterBle: 'Paxcounter BLE',
  paxcounterUptime: 'Paxcounter Uptime',
  // LocalStats metrics (from connected Meshtastic device)
  uptimeSeconds: 'Device Uptime',
  numOnlineNodes: 'Online Nodes (Device)',
  numTotalNodes: 'Total Nodes (Device)',
  numPacketsTx: 'Packets TX (Device)',
  numPacketsRx: 'Packets RX (Device)',
  numPacketsRxBad: 'Bad Packets RX (Device)',
  numRxDupe: 'Duplicate Packets (Device)',
  numTxRelay: 'Relayed TX (Device)',
  numTxRelayCanceled: 'Canceled Relay TX (Device)',
  numTxDropped: 'Dropped TX (Device)',
  heapTotalBytes: 'Heap Total (Device)',
  heapFreeBytes: 'Heap Free (Device)',
  noiseFloor: 'Noise Floor (Device)',
  // Traffic Management stats (firmware TrafficManagementStats telemetry). The
  // "Traffic Mgmt:" prefix keeps them grouped in the alphabetical graph order.
  tmPacketsInspected: 'Traffic Mgmt: Packets Inspected',
  tmPositionDedupDrops: 'Traffic Mgmt: Position Dedup Drops',
  tmNodeinfoCacheHits: 'Traffic Mgmt: NodeInfo Cache Hits',
  tmRateLimitDrops: 'Traffic Mgmt: Rate Limit Drops',
  tmUnknownPacketDrops: 'Traffic Mgmt: Unknown Packet Drops',
  tmHopExhaustedPackets: 'Traffic Mgmt: Hop-Exhausted Packets',
  tmRouterHopsPreserved: 'Traffic Mgmt: Router Hops Preserved',
  // MeshMonitor system metrics (calculated by MeshMonitor)
  systemNodeCount: 'Active Nodes (MeshMonitor)',
  systemDirectNodeCount: 'Direct Nodes (MeshMonitor)',
  // MeshMonitor-computed per-transport traffic series (#5101 Phase 3)
  transportNodesHeard: 'Nodes Heard by Transport (MeshMonitor)',
  transportPacketsRx: 'Packets RX by Transport (MeshMonitor)',
  systemNodesHeardRf: 'Nodes Heard RF (MeshMonitor)',
  systemNodesHeardUdp: 'Nodes Heard UDP (MeshMonitor)',
  systemNodesHeardMqtt: 'Nodes Heard MQTT (MeshMonitor)',
  systemPacketsRxRf: 'Packets RX RF (MeshMonitor)',
  systemPacketsRxUdp: 'Packets RX UDP (MeshMonitor)',
  systemPacketsRxMqtt: 'Packets RX MQTT (MeshMonitor)',
  // Signal quality
  snr: 'Signal-to-Noise Ratio (SNR)',
  snr_local: 'SNR - Local (Our Measurements)',
  snr_remote: 'SNR - Remote (Node Reports)',
  rssi: 'Signal Strength (RSSI)',
  linkQuality: 'Link Quality',
  messageHops: 'Message Hops',
  // Additional Power Metrics channels (ch1 above)
  ch2Voltage: 'Channel 2 Voltage',
  ch2Current: 'Channel 2 Current',
  ch3Voltage: 'Channel 3 Voltage',
  ch3Current: 'Channel 3 Current',
  ch4Voltage: 'Channel 4 Voltage',
  ch4Current: 'Channel 4 Current',
  ch5Voltage: 'Channel 5 Voltage',
  ch5Current: 'Channel 5 Current',
  ch6Voltage: 'Channel 6 Voltage',
  ch6Current: 'Channel 6 Current',
  ch7Voltage: 'Channel 7 Voltage',
  ch7Current: 'Channel 7 Current',
  ch8Voltage: 'Channel 8 Voltage',
  ch8Current: 'Channel 8 Current',
  // GPS
  altitude: 'Altitude',
  sats_in_view: 'GPS Satellites',
  // Air quality
  pm10Standard: 'PM1.0 (Standard)',
  pm25Standard: 'PM2.5 (Standard)',
  pm100Standard: 'PM10 (Standard)',
  pm10Environmental: 'PM1.0 (Environmental)',
  pm25Environmental: 'PM2.5 (Environmental)',
  pm100Environmental: 'PM10 (Environmental)',
  particles03um: 'Particles 0.3µm',
  particles05um: 'Particles 0.5µm',
  particles10um: 'Particles 1.0µm',
  particles25um: 'Particles 2.5µm',
  particles50um: 'Particles 5.0µm',
  particles100um: 'Particles 10µm',
  co2: 'CO₂',
  co2Temperature: 'CO₂ Sensor Temperature',
  co2Humidity: 'CO₂ Sensor Humidity',
  pm40Standard: 'PM4.0 (Standard)',
  particles40um: 'Particles 4.0µm',
  particlesTps: 'Typical Particle Size',
  formFormaldehyde: 'Formaldehyde',
  formHumidity: 'Formaldehyde Sensor Humidity',
  formTemperature: 'Formaldehyde Sensor Temperature',
  pmTemperature: 'PM Sensor Temperature',
  pmHumidity: 'PM Sensor Humidity',
  pmVocIdx: 'PM VOC Index',
  pmNoxIdx: 'PM NOx Index',
  // Clock sync (Meshtastic)
  timeOffset: 'Clock Offset (Server − Node)',
  // HostMetrics (Linux device hosts)
  hostUptimeSeconds: 'Host Uptime',
  hostFreememBytes: 'Host Free Memory',
  hostLoad1: 'Host Load (1 min)',
  hostLoad5: 'Host Load (5 min)',
  hostLoad15: 'Host Load (15 min)',
  // Extended environment
  gasResistance: 'Gas Resistance',
  iaq: 'Indoor Air Quality (IAQ)',
  lux: 'Ambient Light',
  whiteLux: 'White Light',
  irLux: 'Infrared Light',
  uvLux: 'UV Light',
  windDirection: 'Wind Direction',
  windSpeed: 'Wind Speed',
  windGust: 'Wind Gust',
  windLull: 'Wind Lull',
  rainfall1h: 'Rainfall (1 hour)',
  rainfall24h: 'Rainfall (24 hours)',
  soilMoisture: 'Soil Moisture',
  soilTemperature: 'Soil Temperature',
  radiation: 'Radiation',
  distance: 'Distance (Water Level)',
  weight: 'Weight',
  envVoltage: 'Environment Voltage',
  envCurrent: 'Environment Current',
  // ---------------------------------------------------------------------
  // MeshCore — base names (without `_ch<N>` suffix). The label lookup
  // below strips that suffix and re-appends the channel as "(ch<N>)" so
  // we don't have to enumerate every type×channel combination here.
  // ---------------------------------------------------------------------
  // LPP types from meshcoreRemoteTelemetryScheduler.LPP_TYPE_NAMES
  mc_analog_input: 'Analog Input',
  mc_analog_output: 'Analog Output',
  mc_illuminance: 'Illuminance',
  mc_presence: 'Presence',
  mc_temperature: 'Temperature',
  mc_humidity: 'Humidity',
  mc_barometer: 'Pressure',
  mc_battery_volts: 'Battery',
  mc_current: 'Current',
  mc_frequency: 'Frequency',
  mc_percentage: 'Battery %',
  mc_altitude: 'Altitude',
  mc_load: 'Load',
  mc_concentration: 'Concentration',
  mc_power: 'Power',
  mc_distance: 'Distance',
  mc_energy: 'Energy',
  mc_time: 'Time',
  // Status fields from meshcoreRemoteTelemetryScheduler.STATUS_FIELD_MAP
  mc_status_battery_volts: 'Battery (status)',
  mc_status_uptime_secs: 'Uptime',
  mc_status_queue_len: 'Queue Length',
  mc_status_noise_floor: 'Noise Floor',
  mc_status_last_rssi: 'Last RSSI',
  mc_status_last_snr: 'Last SNR',
  // #5550: the remote-status (mc_status_*) and local-poller (mc_pkt_*, mc_*_air_secs)
  // names hold the same firmware counters, so equivalent pairs share one label.
  mc_status_packets_recv: 'Packets Received (total)',
  mc_status_packets_sent: 'Packets Sent (total)',
  mc_status_air_time_secs: 'TX Air Time',
  mc_status_sent_flood: 'Sent (Flood)',
  mc_status_sent_direct: 'Sent (Direct)',
  mc_status_recv_flood: 'Received (Flood)',
  mc_status_recv_direct: 'Received (Direct)',
  mc_status_errors: 'Errors',
  mc_status_direct_dups: 'Duplicates (Direct)',
  mc_status_flood_dups: 'Duplicates (Flood)',
  mc_status_rx_air_time_secs: 'RX Air Time',
  mc_status_recv_errors: 'Receive Errors',
  // Local-node poller types (meshcoreTelemetryPoller) — shorter names than
  // the remote-status path above; both can appear in the telemetry store.
  mc_queue_len: 'Queue Length',
  mc_noise_floor: 'Noise Floor',
  mc_last_rssi: 'Last RSSI',
  mc_last_snr: 'Last SNR',
  mc_uptime_secs: 'Uptime',
  mc_tx_duty_pct: 'TX Duty Cycle',
  mc_rx_duty_pct: 'RX Duty Cycle',
  mc_pkt_sent_rate: 'Packets Sent Rate',
  mc_pkt_recv_rate: 'Packets Received Rate',
  mc_rtc_drift_secs: 'RTC Drift',
  mc_errors: 'Errors',
  mc_battery_mv: 'Battery (mV)',
  mc_firmware_ver: 'Firmware Version',
  // Cumulative counters
  mc_pkt_recv: 'Packets Received (total)',
  mc_pkt_sent: 'Packets Sent (total)',
  mc_pkt_flood_tx: 'Sent (Flood)',
  mc_pkt_direct_tx: 'Sent (Direct)',
  mc_pkt_flood_rx: 'Received (Flood)',
  mc_pkt_direct_rx: 'Received (Direct)',
  mc_pkt_recv_errors: 'Receive Errors',
  mc_tx_air_secs: 'TX Air Time',
  mc_rx_air_secs: 'RX Air Time',
};

// MeshCore LPP records embed the Cayenne channel byte in the telemetry
// type as `_ch<N>` (see #3139). We label them by stripping the suffix,
// looking up the base name, and re-appending "(ch<N>)". Multi-axis
// LPP types (gps, accelerometer) have a further `_<axisKey>` suffix
// that lands AFTER the channel byte; we strip and re-append that too.
const MC_CHANNEL_SUFFIX_RE = /^(mc_[a-z_]+?)_ch(\d+)(_[a-z]+)?$/i;

// Export for external use (returns English labels for sorting/filtering compatibility)
const getTelemetryLabel = (type: string): string => {
  // Fast path — exact match
  if (TELEMETRY_LABELS[type]) return TELEMETRY_LABELS[type];

  // MeshCore channel-suffixed types: e.g. mc_battery_volts_ch2 → "Battery (ch2)"
  const m = type.match(MC_CHANNEL_SUFFIX_RE);
  if (m) {
    const base = TELEMETRY_LABELS[m[1]];
    if (base) {
      const channel = `ch${m[2]}`;
      const axisSuffix = m[3]; // e.g. "_latitude" for gps
      return axisSuffix
        ? `${base} ${axisSuffix.slice(1)} (${channel})`
        : `${base} (${channel})`;
    }
  }

  // A MeshCore neighbour link (#6948): the type carries the neighbour's key.
  const neighborKey = parseNeighborSnrType(type);
  if (neighborKey) return `Neighbor SNR: ${neighborKey.slice(0, 8)}`;

  return type;
};

const TELEMETRY_COLORS: Record<string, string> = {
  batteryLevel: '#82ca9d',
  battery_estimated: '#82ca9d',
  voltage: '#8884d8',
  channelUtilization: '#ffc658',
  airUtilTx: '#ff7c7c',
  temperature: '#ff8042',
  humidity: '#00c4cc',
  pressure: '#a28dff',
  ch1Voltage: '#d084d8',
  ch1Current: '#ff6b9d',
  paxcounterWifi: '#ff9500',
  paxcounterBle: '#17c0fa',
  paxcounterUptime: '#9c88ff',
  // MeshMonitor system metrics
  systemNodeCount: '#89b4fa',
  systemDirectNodeCount: '#a6e3a1',
};

const getColor = (type: string): string => TELEMETRY_COLORS[type] || '#8884d8';

/**
 * Format node name with both longName and shortName
 */
const formatNodeName = (node: TelemetryNodeInfo | undefined, fallbackId: string): string => {
  if (!node?.user) return fallbackId;

  if (node.user.longName && node.user.shortName) {
    return `${node.user.longName} (${node.user.shortName})`;
  }
  return node.user.longName || node.user.shortName || fallbackId;
};

/**
 * Prepare chart data with the sunlight (W/m²) overlay
 */
const prepareChartData = (
  data: TelemetryData[],
  isTemperature: boolean,
  temperatureUnit: TemperatureUnit,
  solarEstimates: Map<number, number>,
  globalMinTime: number | undefined,
  timeFormat: TimeFormat,
  timeZone: string | undefined
): ChartData[] => {
  const allTimestamps = new Map<number, ChartData>();

  // Calculate minimum telemetry time
  let minTelemetryTime = Infinity;
  data.forEach(item => {
    if (item.timestamp < minTelemetryTime) minTelemetryTime = item.timestamp;
  });

  const effectiveMinTime = globalMinTime !== undefined ? globalMinTime : minTelemetryTime;

  // Add telemetry data points
  data.forEach(item => {
    allTimestamps.set(item.timestamp, {
      timestamp: item.timestamp,
      value: isTemperature ? formatTemperature(item.value, 'C', temperatureUnit) : item.value,
      time: formatTime(new Date(item.timestamp), timeFormat, timeZone),
    });
  });

  // Add solar data points within telemetry time range
  if (solarEstimates.size > 0 && effectiveMinTime !== Infinity) {
    const now = Date.now() + 5 * 60 * 1000; // 5-minute buffer

    solarEstimates.forEach((wattsPerM2, timestamp) => {
      if (timestamp < effectiveMinTime || timestamp > now) return;

      if (allTimestamps.has(timestamp)) {
        allTimestamps.get(timestamp)!.solarEstimate = wattsPerM2;
      } else {
        allTimestamps.set(timestamp, {
          timestamp,
          value: null,
          time: formatTime(new Date(timestamp), timeFormat, timeZone),
          solarEstimate: wattsPerM2,
        });
      }
    });
  }

  // Sort and insert gaps for breaks > 3 hours
  const sortedData = Array.from(allTimestamps.values()).sort((a, b) => a.timestamp - b.timestamp);
  const threeHours = 3 * 60 * 60 * 1000;
  const dataWithGaps: ChartData[] = [];

  for (let i = 0; i < sortedData.length; i++) {
    dataWithGaps.push(sortedData[i]);

    if (i < sortedData.length - 1) {
      const timeDiff = sortedData[i + 1].timestamp - sortedData[i].timestamp;
      if (timeDiff > threeHours) {
        dataWithGaps.push({
          timestamp: sortedData[i].timestamp + 1,
          value: null,
          time: '',
          solarEstimate: undefined,
        });
      }
    }
  }

  return dataWithGaps;
};

const EMPTY_SOLAR = new Map<number, number>();

const TelemetryChart: React.FC<TelemetryChartProps> = React.memo(
  ({
    id,
    favorite,
    node,
    temperatureUnit,
    hours,
    baseUrl,
    globalTimeRange,
    globalMinTime,
    onRemove,
    bare = false,
    onDataLoaded,
    showSolar = true,
    onToggleSolar,
    solarMonitoringEnabled = false,
    yRange = null,
    onYRangeChange,
  }) => {
    const { t } = useTranslation();
    const { timeFormat } = useSettings();
    const { sourceId } = useSource();

    // Helper to get translated telemetry label
    const getTranslatedLabel = useCallback(
      (type: string): string => {
        const key = TELEMETRY_LABEL_KEYS[type];
        if (key) return t(key);
        return getTelemetryLabel(type);
      },
      [t]
    );

    // A MeshCore neighbour link (#6948) has no telemetry rows: the window
    // route serves it from the neighbour SNR history.
    const isNeighborSnr = parseNeighborSnrType(favorite.telemetryType) !== null;
    const nodeQuery = useTelemetry({
      nodeId: favorite.nodeId,
      hours,
      baseUrl,
      sourceId,
      enabled: !isNeighborSnr,
    });
    const neighborQuery = useTelemetryWindow({
      nodeId: favorite.nodeId,
      // A live window: only the span matters, the hook ends it at now.
      start: 0,
      end: hours * 3_600_000,
      types: [favorite.telemetryType],
      baseUrl,
      sourceId,
      live: true,
      enabled: isNeighborSnr,
    });
    const rawTelemetryData = isNeighborSnr ? neighborQuery.data?.points : nodeQuery.data;
    const { isLoading, error } = isNeighborSnr ? neighborQuery : nodeQuery;
    const neighborName = neighborQuery.data?.neighborName;

    // This node's Open-Meteo sunlight curve (W/m², #6523). Same source as
    // the telemetry read; no request while the overlay is off.
    const nowSec = Math.floor(Date.now() / 1000);
    const { data: solarEstimates = EMPTY_SOLAR } = useSolarIrradiance({
      baseUrl,
      sourceId,
      nodeId: favorite.nodeId,
      startTimestamp: nowSec - Math.round(hours * 3600),
      endTimestamp: nowSec,
      enabled: solarMonitoringEnabled && showSolar,
    });

    // The node's zone (#6523): every time on this chart is drawn in it.
    const { data: nodeTimezone } = useNodeTimezone({ baseUrl, sourceId, nodeId: favorite.nodeId });
    const timeZone = nodeTimezone?.timeZone;

    const isPaxcounterCombined = favorite.telemetryType === 'paxcounterWifi';

    // A favorited battery estimate (#6674) has no stored rows: derive it from
    // the node's voltage rows, as the node-detail graphs do.
    const isEstimatedBattery = favorite.telemetryType === ESTIMATED_BATTERY_TELEMETRY_TYPE;
    const batteryChemistry = chemistryFor(useBatteryChemistryMap(), favorite.nodeId);

    // Filter data to only the specific telemetry type
    const telemetryData = useMemo(() => {
      if (!rawTelemetryData) return [];
      if (isEstimatedBattery) return deriveEstimatedBatteryRows(rawTelemetryData, batteryChemistry);
      return rawTelemetryData.filter(d => d.telemetryType === favorite.telemetryType);
    }, [rawTelemetryData, favorite.telemetryType, isEstimatedBattery, batteryChemistry]);

    // For combined paxcounter chart, also get BLE data
    const paxBleData = useMemo(() => {
      if (!isPaxcounterCombined || !rawTelemetryData) return [];
      return rawTelemetryData.filter(d => d.telemetryType === 'paxcounterBle');
    }, [rawTelemetryData, isPaxcounterCombined]);

    // Notify parent of loaded data for global time range calculation
    React.useEffect(() => {
      if (telemetryData.length > 0 && onDataLoaded) {
        onDataLoaded(`${favorite.nodeId}-${favorite.telemetryType}`, telemetryData);
      }
    }, [telemetryData, favorite.nodeId, favorite.telemetryType, onDataLoaded]);

    // Drag and drop
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });

    const handleRemoveClick = useCallback(() => {
      onRemove(favorite.nodeId, favorite.telemetryType);
    }, [favorite.nodeId, favorite.telemetryType, onRemove]);

    const [yRangeEditorOpen, setYRangeEditorOpen] = useState(false);
    // Enlarged view with its own range and raw points (#6598).
    const [detailOpen, setDetailOpen] = useState(false);

    const handleSolarToggle = useCallback(() => {
      if (onToggleSolar) {
        onToggleSolar(favorite.nodeId, favorite.telemetryType, !showSolar);
      }
    }, [favorite.nodeId, favorite.telemetryType, showSolar, onToggleSolar]);

    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.5 : 1,
    };

    const nodeName = formatNodeName(node, favorite.nodeId);
    const isTemperature = isTemperatureType(favorite.telemetryType);
    const color = getColor(favorite.telemetryType);
    const label = isPaxcounterCombined
      ? 'Paxcounter'
      : isNeighborSnr && neighborName
        ? t('meshcore.neighbor_snr.chart_label', 'Neighbor SNR: {{name}}', { name: neighborName })
        : getTranslatedLabel(favorite.telemetryType);

    // Widget mode and range (per-widget persistence in localStorage)
    const [mode, setMode] = useWidgetMode(favorite.nodeId, favorite.telemetryType, baseUrl);
    const [range, setRange] = useWidgetRange(favorite.nodeId, favorite.telemetryType, baseUrl);

    // Humanize uptime and auto-scale current/power (#3261). Shared with the
    // per-node graphs (TelemetryGraphs) so the two surfaces cannot drift.
    // Temperature keeps its own C/F handling below.
    const display = useMemo(
      () => telemetryDisplayScale(
        favorite.telemetryType,
        telemetryData.map(d => d.value),
        telemetryData[0]?.unit || ''
      ),
      [favorite.telemetryType, telemetryData]
    );
    const unit = isTemperature ? getTemperatureUnit(temperatureUnit) : display.unit;

    // Built once per data change rather than on every render (this walks and
    // labels every point). Declared above the early returns so the hook order
    // stays fixed.
    const scaledChartData = useMemo(() => {
      if (telemetryData.length === 0) return [];
      const chartData = prepareChartData(telemetryData, isTemperature, temperatureUnit, solarEstimates, globalMinTime, timeFormat, timeZone);

      // For combined paxcounter chart, merge BLE data
      if (isPaxcounterCombined) {
        const bleByTimestamp = new Map<number, number>();
        paxBleData.forEach(item => bleByTimestamp.set(item.timestamp, item.value));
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
            time: formatTime(new Date(timestamp), timeFormat, timeZone),
            paxWifi: null,
            paxBle: value,
          };
          chartData.push(point);
        });
        chartData.sort((a, b) => a.timestamp - b.timestamp);
      }

      // Apply the chart's display scale to the plotted series. The solar overlay
      // lives on its own axis (watt-hours) and is left untouched.
      return !isTemperature && display.factor !== 1
        ? chartData.map((d) => ({ ...d, value: d.value == null ? d.value : d.value * display.factor }))
        : chartData;
    }, [telemetryData, isTemperature, temperatureUnit, solarEstimates, globalMinTime, timeFormat, timeZone, isPaxcounterCombined, paxBleData, display.factor]);

    // Loading state
    if (isLoading) {
      return (
        <div ref={bare ? undefined : setNodeRef} style={bare ? undefined : style} className={bare ? undefined : 'dashboard-chart-container'}>
          {!bare && (
            <div className="dashboard-chart-header">
              <div className="dashboard-drag-handle" {...attributes} {...listeners}>
                ⋮⋮
              </div>
              <h3 className="dashboard-chart-title" title={`${nodeName} - ${label}`}>
                {nodeName} - {label}
              </h3>
              <button
                className="dashboard-remove-btn"
                onClick={handleRemoveClick}
                aria-label={t('dashboard.remove_from_dashboard')}
              >
                <UiIcon name="close" size={15} />            </button>
            </div>
          )}
          <div className="dashboard-loading-chart">{t('dashboard.loading_chart')}</div>
        </div>
      );
    }

    // Error state
    if (error) {
      return (
        <div ref={bare ? undefined : setNodeRef} style={bare ? undefined : style} className={bare ? undefined : 'dashboard-chart-container'}>
          {!bare && (
            <div className="dashboard-chart-header">
              <div className="dashboard-drag-handle" {...attributes} {...listeners}>
                ⋮⋮
              </div>
              <h3 className="dashboard-chart-title" title={`${nodeName} - ${label}`}>
                {nodeName} - {label}
              </h3>
              <button
                className="dashboard-remove-btn"
                onClick={handleRemoveClick}
                aria-label={t('dashboard.remove_from_dashboard')}
              >
                <UiIcon name="close" size={15} />            </button>
            </div>
          )}
          <div className="dashboard-error-chart">{t('dashboard.error_chart')}</div>
        </div>
      );
    }

    // No data state
    if (telemetryData.length === 0) {
      return (
        <div ref={bare ? undefined : setNodeRef} style={bare ? undefined : style} className={bare ? undefined : 'dashboard-chart-container'}>
          {!bare && (
            <div className="dashboard-chart-header">
              <div className="dashboard-drag-handle" {...attributes} {...listeners}>
                ⋮⋮
              </div>
              <h3 className="dashboard-chart-title" title={`${nodeName} - ${label}`}>
                {nodeName} - {label}
              </h3>
              <button
                className="dashboard-remove-btn"
                onClick={handleRemoveClick}
                aria-label={t('dashboard.remove_from_dashboard')}
              >
                <UiIcon name="close" size={15} />            </button>
            </div>
          )}
          <div className="dashboard-no-data">{t('dashboard.no_chart_data')}</div>
        </div>
      );
    }

    const latest = getLatestValue(telemetryData);

    const canExportCsv = scaledChartData.length > 0;
    const handleExportCsv = () => {
      if (!canExportCsv) return;
      const rows = scaledChartData.map((d) => {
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
      const csv = telemetrySeriesToCsv(rows, {
        nodeId: favorite.nodeId,
        telemetryType: favorite.telemetryType,
        unit,
        hours,
      });
      downloadTextFile(
        buildTelemetryFilename(favorite.nodeId, favorite.telemetryType, hours),
        `\uFEFF${csv}`,
        'text/csv;charset=utf-8',
      );
    };

    // Gauge/numeric modes display a single raw value, so convert it (and the
    // gauge range) to the display unit. Ranges persist in base units (Celsius
    // for temperature, the stored A/W for current/power), so edits made in the
    // displayed unit are converted back before saving.
    const toDisplay = (v: number) =>
      isTemperature ? formatTemperature(v, 'C', temperatureUnit) : v * display.factor;
    const toStored = (v: number) =>
      isTemperature ? formatTemperature(v, temperatureUnit, 'C') : v / display.factor;
    const handleRangeChange = (r: { min: number; max: number }) =>
      setRange({ min: toStored(r.min), max: toStored(r.max) });

    // Fixed Y-axis bounds (#6348) persist in the stored unit like the gauge
    // range; the editor and the axis work in the displayed unit.
    const yRangeFixed = hasFixedYBound(yRange);
    const yDomain = chartYDomain(yRange, toDisplay);
    const yRangeDisplay: ChartYRange | null = yRangeFixed
      ? {
          ...(yRange?.min !== undefined ? { min: toDisplay(yRange.min) } : {}),
          ...(yRange?.max !== undefined ? { max: toDisplay(yRange.max) } : {}),
        }
      : null;
    const handleYRangeApply = (r: ChartYRange | null) => {
      if (!onYRangeChange) return;
      const stored: ChartYRange | null = r
        ? {
            ...(r.min !== undefined ? { min: toStored(r.min) } : {}),
            ...(r.max !== undefined ? { max: toStored(r.max) } : {}),
          }
        : null;
      onYRangeChange(favorite.nodeId, favorite.telemetryType, stored);
    };

    // Display formatter for uptime metrics: humanize seconds in the gauge,
    // the numeric label, the Y-axis ticks and the tooltip (#3261).
    const uptimeFormatter = display.formatValue;

    return (
      <div ref={bare ? undefined : setNodeRef} style={bare ? undefined : style} className={bare ? undefined : 'dashboard-chart-container'}>
        <div className="dashboard-chart-header">
          {!bare && (
            <div className="dashboard-drag-handle" {...attributes} {...listeners}>
              ⋮⋮
            </div>
          )}
          {!bare && (
            <h3 className="dashboard-chart-title" title={`${nodeName} - ${label} ${unit ? `(${unit})` : ''}`}>
              {nodeName} - {label} {unit && `(${unit})`}
            </h3>
          )}
          <div className="dashboard-chart-actions">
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
            {solarMonitoringEnabled && (
              <button
                className={`solar-toggle-btn ${showSolar ? 'active' : ''}`}
                onClick={handleSolarToggle}
                aria-label={showSolar ? t('dashboard.hide_solar') : t('dashboard.show_solar')}
                title={showSolar ? t('dashboard.hide_solar') : t('dashboard.show_solar')}
              >
                <UiIcon name={showSolar ? 'sun' : 'visibilityOff'} size={15} />
              </button>
            )}
            {onYRangeChange && mode === 'chart' && (
              <button
                className={`telemetry-export-btn ${yRangeFixed ? yRangeStyles.toggleActive : ''}`}
                onClick={() => setYRangeEditorOpen(v => !v)}
                aria-expanded={yRangeEditorOpen}
                aria-label={t('chart_y_range.title')}
                title={t('chart_y_range.title')}
              >
                <UiIcon name="ruler" size={15} />
              </button>
            )}
            <button
              className="telemetry-export-btn"
              onClick={() => setDetailOpen(true)}
              aria-label={t('telemetry_detail.open')}
              title={t('telemetry_detail.open')}
            >
              <UiIcon name="maximize" size={15} />
            </button>
            <button
              className="telemetry-export-btn"
              onClick={handleExportCsv}
              disabled={!canExportCsv}
              aria-label={t('dashboard.export_csv')}
              title={t('dashboard.export_csv')}
            >
              <UiIcon name="downloadData" size={15} />
            </button>
            {!bare && (
              <button
                className="dashboard-remove-btn"
                onClick={handleRemoveClick}
                aria-label={t('dashboard.remove_from_dashboard')}
              >
                <UiIcon name="close" size={15} />            </button>
            )}
          </div>
        </div>

        {yRangeEditorOpen && onYRangeChange && mode === 'chart' && (
          <ChartYRangeEditor
            value={yRangeDisplay}
            onApply={handleYRangeApply}
            onClose={() => setYRangeEditorOpen(false)}
          />
        )}

        {isDeviceCounterType(favorite.telemetryType) && (
          <DeviceCounterNote text={t('telemetry.device_counter_note')} />
        )}

        {mode === 'gauge' ? (
          latest ? (
            <TelemetryGauge
              value={toDisplay(latest.value)}
              min={toDisplay(range.min)}
              max={toDisplay(range.max)}
              unit={unit}
              color={color}
              timestamp={latest.timestamp}
              timeZone={timeZone}
              nodeId={favorite.nodeId}
              onRangeChange={handleRangeChange}
              formatValue={uptimeFormatter}
            />
          ) : (
            <div className="dashboard-no-data">{t('dashboard.no_chart_data')}</div>
          )
        ) : mode === 'numeric' ? (
          latest ? (
            <TelemetryNumericLabel
              value={toDisplay(latest.value)}
              unit={unit}
              color={color}
              timestamp={latest.timestamp}
              timeZone={timeZone}
              formatValue={uptimeFormatter}
            />
          ) : (
            <div className="dashboard-no-data">{t('dashboard.no_chart_data')}</div>
          )
        ) : (
          <>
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
                domain={yDomain}
                allowDataOverflow={yRangeFixed}
                tickFormatter={uptimeFormatter}
              />
              <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 12 }} domain={['auto', 'auto']} hide={true} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#1e1e2e',
                  border: '1px solid #45475a',
                  borderRadius: '4px',
                  color: '#cdd6f4',
                }}
                labelStyle={{ color: '#cdd6f4' }}
                formatter={(value, name) =>
                  // Sunlight overlay reads as W/m² (#6523); round the rest
                  // (bucket averages are long floats, #4173 review L20).
                  name === 'solarEstimate'
                    ? [formatSunlight(value), t('solar.tooltip_label')]
                    : typeof value !== 'number'
                      ? value
                      : (uptimeFormatter ?? formatTelemetryNumber)(value)
                }
                labelFormatter={value => formatInTimeZone(new Date(value as number), TOOLTIP_TIME_OPTIONS, timeZone)}
              />
              {showSolar && solarEstimates.size > 0 && (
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
                    dot={telemetryDotProp(scaledChartData.length, 0, getColor('paxcounterWifi'))}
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
                    dot={telemetryDotProp(scaledChartData.length, 0, getColor('paxcounterBle'))}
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
                  dot={telemetryDotProp(scaledChartData.length, 0, color)}
                  activeDot={{ r: 5 }}
                  connectNulls={true}
                  isAnimationActive={false}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
          {showSolar && solarEstimates.size > 0 && <SolarCredit />}
          <NodeTimezoneControl baseUrl={baseUrl} sourceId={sourceId} nodeId={favorite.nodeId} timezone={nodeTimezone} readOnly />
          </>
        )}

        {detailOpen && (
          <TelemetryDetailModal
            nodeId={favorite.nodeId}
            telemetryType={favorite.telemetryType}
            secondaryType={isPaxcounterCombined ? 'paxcounterBle' : undefined}
            title={`${nodeName} - ${label}`}
            unit={unit}
            color={isPaxcounterCombined ? getColor('paxcounterWifi') : color}
            secondaryColor={isPaxcounterCombined ? getColor('paxcounterBle') : undefined}
            seriesName={isPaxcounterCombined ? 'WiFi' : label}
            secondaryName={isPaxcounterCombined ? 'BLE' : undefined}
            baseUrl={baseUrl}
            sourceId={sourceId}
            timeZone={timeZone}
            initialHours={hours}
            toDisplay={toDisplay}
            formatValue={uptimeFormatter}
            onClose={() => setDetailOpen(false)}
          />
        )}
      </div>
    );
  }
);

TelemetryChart.displayName = 'TelemetryChart';

export default TelemetryChart;
export { getTelemetryLabel, getColor };
export type { FavoriteChart, TelemetryNodeInfo as NodeInfo };
