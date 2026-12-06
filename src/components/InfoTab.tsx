import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import NetworkSurveyPanel from './survey/NetworkSurveyPanel';
import { UiIcon } from './icons';
import { DeviceInfo, Channel } from '../types/device';
import { MeshMessage } from '../types/message';
import { ConnectionStatus } from '../types/ui';
import { TemperatureUnit } from '../utils/temperature';
import { TimeFormat, DateFormat } from '../contexts/SettingsContext';
import { formatDateTime } from '../utils/datetime';
import TelemetryGraphs from './TelemetryGraphs';
import PacketRateGraphs from './PacketRateGraphs';
import TransportSeriesGraphs from './TransportSeriesGraphs';
import { version } from '../../package.json';
import apiService, { type MessageCounts, type RouteSegmentRecords, type RouteSegmentView } from '../services/api';
import { logger } from '../utils/logger';
import { useToast } from './ToastContainer';
import { getDeviceRoleName } from '../utils/deviceRole';
import { getHardwareModelName } from '../utils/hardwareModel';
import { formatBootloaderVersion } from '../utils/bootloaderVersion';
import { getPacketDistributionStats } from '../services/packetApi';
import { PacketDistributionStats } from '../types/packet';
import PacketStatsChart, { ChartDataEntry, DISTRIBUTION_COLORS } from './PacketStatsChart';
import { useSource } from '../contexts/SourceContext';
import { useAuth } from '../contexts/AuthContext';
import { useDashboardSources } from '../hooks/useDashboardData';
import { getSourceEndpointLabel } from '../utils/sourceEndpoint';
import TransportBreakdown from './TransportBreakdown';
import RouteSegmentRecord from './RouteSegmentRecord';
import DeviceCounterNote from './DeviceCounterNote';
import { countNodesByTransport, transportCutoffSec, isMqttOnlySourceType, type NodeTransportClass } from '../utils/nodeTransport';

const TRANSPORT_FILTER_OPTIONS = ['all', 'rf', 'udp', 'mqtt'] as const;
const ROUTE_SEGMENT_TRANSPORT_ORDER: NodeTransportClass[] = ['rf', 'udp', 'mqtt'];

interface InfoTabProps {
  connectionStatus: ConnectionStatus;
  nodeAddress: string;
  deviceInfo: any;
  deviceConfig: any;
  nodes: DeviceInfo[];
  channels: Channel[];
  messages: MeshMessage[];
  channelMessages?: { [key: number]: MeshMessage[] };
  currentNodeId: string;
  temperatureUnit: TemperatureUnit;
  telemetryHours: number;
  baseUrl: string;
  getAvailableChannels: () => number[];
  distanceUnit?: 'km' | 'mi';
  timeFormat?: TimeFormat;
  dateFormat?: DateFormat;
  isAuthenticated?: boolean;
  /** Active-window cutoff for the transport breakdown decay (#5101), from `useSettings()`. */
  maxNodeAgeHours?: number;
}

const InfoTab: React.FC<InfoTabProps> = React.memo(({
  connectionStatus,
  nodeAddress,
  deviceInfo,
  deviceConfig: deviceConfigProp,
  nodes,
  channels,
  messages,
  channelMessages = {},
  currentNodeId,
  temperatureUnit,
  telemetryHours,
  baseUrl,
  getAvailableChannels,
  distanceUnit = 'km',
  timeFormat = '24',
  dateFormat = 'MM/DD/YYYY',
  isAuthenticated = false,
  maxNodeAgeHours
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { sourceId: activeSourceId, sourceType } = useSource();
  const { hasPermission } = useAuth();
  const canReadTraceroute = hasPermission('traceroute', 'read');
  const canWriteTraceroute = hasPermission('traceroute', 'write');
  const isMqttOnlySource = isMqttOnlySourceType(sourceType);
  const showTransport = !isMqttOnlySource;
  // An MQTT broker/bridge source has no local node, so it has no device
  // identity or config of its own. Never render one for it, even if a
  // stale or misrouted payload carries another source's (#5367).
  const deviceConfig = isMqttOnlySource ? null : deviceConfigProp;
  const { data: dashboardSources = [] } = useDashboardSources();
  const activeSource = activeSourceId
    ? dashboardSources.find((s) => s.id === activeSourceId)
    : undefined;
  // `nodeAddress` is the server's Meshtastic node IP (the env default when the
  // source row has no host). An MQTT-only source has no node, so only show
  // an address its own config supplies (#5367).
  // The server withholds the address from a viewer without `sources:read` and
  // says so with `endpointHidden`. Show that, not the global fallback.
  const endpointHidden = activeSource?.endpointHidden === true && !isMqttOnlySource;
  const displayNodeAddress = endpointHidden
    ? t('info.node_address_hidden', 'Hidden')
    : getSourceEndpointLabel(activeSource) ?? (isMqttOnlySource ? null : nodeAddress);
  const [longestActiveSegment, setLongestActiveSegment] = useState<RouteSegmentRecords | null>(null);
  const [recordHolderSegment, setRecordHolderSegment] = useState<RouteSegmentRecords | null>(null);
  const [loadingSegments, setLoadingSegments] = useState(false);
  const [clearTarget, setClearTarget] = useState<NodeTransportClass | 'all' | null>(null);
  const [virtualNodeStatus, setVirtualNodeStatus] = useState<any>(null);
  const [loadingVirtualNode, setLoadingVirtualNode] = useState(false);
  const [serverInfo, setServerInfo] = useState<any>(null);
  const [loadingServerInfo, setLoadingServerInfo] = useState(false);
  const [localStats, setLocalStats] = useState<any>(null);
  const [securityKeys, setSecurityKeys] = useState<{ publicKey: string | null; privateKey: string | null } | null>(null);
  const [loadingSecurityKeys, setLoadingSecurityKeys] = useState(false);
  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [packetDistribution, setPacketDistribution] = useState<PacketDistributionStats | null>(null);
  const [distributionTimeRange, setDistributionTimeRange] = useState<'hour' | '24h' | 'all'>('24h');
  const [distributionTransport, setDistributionTransport] = useState<'all' | NodeTransportClass>('all');
  const [loadingDistribution, setLoadingDistribution] = useState(false);
  const [selectedPortnum, setSelectedPortnum] = useState<number | null>(4); // Default to NODEINFO_APP
  const [portnumNodeDistribution, setPortnumNodeDistribution] = useState<PacketDistributionStats | null>(null);
  const [loadingPortnumNodes, setLoadingPortnumNodes] = useState(false);
  const [messageCounts, setMessageCounts] = useState<MessageCounts | null>(null);

  const nodeTransportTally = useMemo(
    () => countNodesByTransport(nodes, maxNodeAgeHours ? transportCutoffSec(maxNodeAgeHours) : undefined),
    [nodes, maxNodeAgeHours]
  );

  const fetchVirtualNodeStatus = async () => {
    if (connectionStatus !== 'connected') return;

    setLoadingVirtualNode(true);
    try {
      const status = await apiService.getVirtualNodeStatus();
      setVirtualNodeStatus(status);
    } catch (error) {
      logger.error('Error fetching virtual node status:', error);
    } finally {
      setLoadingVirtualNode(false);
    }
  };

  const fetchServerInfo = async () => {
    if (connectionStatus !== 'connected') return;

    setLoadingServerInfo(true);
    try {
      const info = await apiService.getServerInfo();
      setServerInfo(info);
    } catch (error) {
      logger.error('Error fetching server info:', error);
    } finally {
      setLoadingServerInfo(false);
    }
  };

  const fetchLocalStats = async () => {
    if (connectionStatus !== 'connected' || !currentNodeId) return;

    try {
      const srcQs = activeSourceId ? `&sourceId=${encodeURIComponent(activeSourceId)}` : '';
      const data = await apiService.get<Array<{ telemetryType: string; timestamp: number; value: number }>>(
        `/api/telemetry/${currentNodeId}?hours=1${srcQs}`,
      );

      // Extract the latest value for each LocalStats and HostMetrics metric
      const stats: any = {};
      const metrics = [
        // LocalStats metrics
        'uptimeSeconds', 'channelUtilization', 'airUtilTx',
        'numPacketsTx', 'numPacketsRx', 'numPacketsRxBad',
        'numOnlineNodes', 'numTotalNodes', 'numRxDupe',
        'numTxRelay', 'numTxRelayCanceled', 'heapTotalBytes',
        'heapFreeBytes', 'numTxDropped', 'noiseFloor',
        // HostMetrics metrics (for Linux devices)
        'hostUptimeSeconds', 'hostFreememBytes', 'hostDiskfree1Bytes',
        'hostDiskfree2Bytes', 'hostDiskfree3Bytes', 'hostLoad1',
        'hostLoad5', 'hostLoad15'
      ];

      metrics.forEach(metric => {
        const entries = data.filter((item) => item.telemetryType === metric);
        if (entries.length > 0) {
          // Get the most recent value
          const latest = entries.reduce((prev, current) =>
            current.timestamp > prev.timestamp ? current : prev
          );
          stats[metric] = latest.value;
        }
      });

      setLocalStats(stats);
    } catch (error) {
      logger.error('Error fetching local stats:', error);
    }
  };

  const fetchRouteSegments = async () => {
    if (connectionStatus !== 'connected' || !canReadTraceroute) return;

    setLoadingSegments(true);
    try {
      const [longest, recordHolder] = await Promise.all([
        apiService.getLongestActiveRouteSegment(activeSourceId),
        apiService.getRecordHolderRouteSegment(activeSourceId)
      ]);
      setLongestActiveSegment(longest);
      setRecordHolderSegment(recordHolder);
    } catch (error) {
      logger.error('Error fetching route segments:', error);
    } finally {
      setLoadingSegments(false);
    }
  };

  const fetchSecurityKeys = async () => {
    if (connectionStatus !== 'connected' || !isAuthenticated || isMqttOnlySource) return;

    setLoadingSecurityKeys(true);
    try {
      const keys = await apiService.getSecurityKeys(activeSourceId);
      setSecurityKeys(keys);
    } catch (error) {
      logger.error('Error fetching security keys:', error);
    } finally {
      setLoadingSecurityKeys(false);
    }
  };

  const fetchPacketDistribution = useCallback(async () => {
    if (connectionStatus !== 'connected') return;

    setLoadingDistribution(true);
    try {
      // Calculate 'since' timestamp based on time range
      let since: number | undefined;
      const now = Math.floor(Date.now() / 1000);
      if (distributionTimeRange === 'hour') {
        since = now - 3600; // 1 hour ago
      } else if (distributionTimeRange === '24h') {
        since = now - 86400; // 24 hours ago
      }
      // 'all' = undefined (no since filter)

      const transport = distributionTransport === 'all' ? undefined : distributionTransport;
      const distribution = await getPacketDistributionStats(since, undefined, undefined, activeSourceId ?? undefined, transport);
      setPacketDistribution(distribution);
    } catch (error) {
      logger.error('Error fetching packet distribution:', error);
    } finally {
      setLoadingDistribution(false);
    }
  }, [connectionStatus, distributionTimeRange, activeSourceId, distributionTransport]);

  const fetchPortnumNodeDistribution = useCallback(async () => {
    if (connectionStatus !== 'connected' || selectedPortnum === null) return;

    setLoadingPortnumNodes(true);
    try {
      let since: number | undefined;
      const now = Math.floor(Date.now() / 1000);
      if (distributionTimeRange === 'hour') {
        since = now - 3600;
      } else if (distributionTimeRange === '24h') {
        since = now - 86400;
      }

      const transport = distributionTransport === 'all' ? undefined : distributionTransport;
      const distribution = await getPacketDistributionStats(since, undefined, selectedPortnum, activeSourceId ?? undefined, transport);
      setPortnumNodeDistribution(distribution);
    } catch (error) {
      logger.error('Error fetching portnum node distribution:', error);
    } finally {
      setLoadingPortnumNodes(false);
    }
  }, [connectionStatus, selectedPortnum, distributionTimeRange, activeSourceId, distributionTransport]);

  const fetchMessageCounts = useCallback(async () => {
    if (connectionStatus !== 'connected' || !activeSourceId) {
      setMessageCounts(null);
      return;
    }
    try {
      const counts = await apiService.getMessageCounts(activeSourceId);
      setMessageCounts(counts);
    } catch (error) {
      logger.error('Error fetching message counts:', error);
    }
  }, [connectionStatus, activeSourceId]);

  const handleClearRecordHolder = async (target: NodeTransportClass | 'all') => {
    setClearTarget(target);
  };

  const confirmClearRecordHolder = async () => {
    const target = clearTarget;
    setClearTarget(null);
    if (!target) return;
    try {
      await apiService.clearRecordHolderSegment(activeSourceId, target === 'all' ? undefined : target);
      // Re-fetch rather than clearing local state: clearing one class must
      // leave the other classes' records on screen (§4.6).
      await fetchRouteSegments();
      showToast(
        target === 'all' ? t('info.record_cleared') : t('info.record_cleared_transport', { transport: t(`transport.${target}`) }),
        'success'
      );
    } catch (error) {
      logger.error('Error clearing record holder:', error);
      if (error instanceof Error && error.message.includes('403')) {
        showToast(t('info.record_clear_permission'), 'error');
      } else {
        showToast(t('info.record_clear_failed'), 'error');
      }
    }
  };

  useEffect(() => {
    void fetchRouteSegments();
    const interval = setInterval(fetchRouteSegments, 60000); // Refresh every minute
    return () => clearInterval(interval);
  }, [connectionStatus, activeSourceId, canReadTraceroute]);

  useEffect(() => {
    void fetchVirtualNodeStatus();
    const interval = setInterval(fetchVirtualNodeStatus, 60000); // Refresh every minute
    return () => clearInterval(interval);
  }, [connectionStatus]);

  useEffect(() => {
    void fetchServerInfo();
    const interval = setInterval(fetchServerInfo, 60000); // Refresh every minute
    return () => clearInterval(interval);
  }, [connectionStatus]);

  useEffect(() => {
    void fetchLocalStats();
    const interval = setInterval(fetchLocalStats, 60000); // Refresh every minute
    return () => clearInterval(interval);
  }, [connectionStatus, currentNodeId, activeSourceId]);

  useEffect(() => {
    void fetchSecurityKeys();
    // Only fetch once when connected and authenticated - keys don't change frequently
  }, [connectionStatus, isAuthenticated, activeSourceId]);

  useEffect(() => {
    void fetchPacketDistribution();
    const interval = setInterval(fetchPacketDistribution, 60000); // Refresh every minute
    return () => clearInterval(interval);
  }, [fetchPacketDistribution]);

  useEffect(() => {
    if (selectedPortnum !== null) {
      void fetchPortnumNodeDistribution();
      const interval = setInterval(fetchPortnumNodeDistribution, 60000);
      return () => clearInterval(interval);
    }
  }, [fetchPortnumNodeDistribution, selectedPortnum]);

  useEffect(() => {
    void fetchMessageCounts();
    const interval = setInterval(fetchMessageCounts, 60000); // Refresh every minute
    return () => clearInterval(interval);
  }, [fetchMessageCounts]);

  // Helper function to format uptime
  const formatUptime = (uptimeSeconds: number): string => {
    const days = Math.floor(uptimeSeconds / 86400);
    const hours = Math.floor((uptimeSeconds % 86400) / 3600);
    const minutes = Math.floor((uptimeSeconds % 3600) / 60);
    const seconds = Math.floor(uptimeSeconds % 60);

    const parts = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
    if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);

    return parts.join(' ');
  };

  // Stable callbacks
  const handleClearRecordClick = useCallback((target: NodeTransportClass | 'all') => {
    void handleClearRecordHolder(target);
  }, [handleClearRecordHolder]);

  const handleCancelConfirm = useCallback(() => {
    setClearTarget(null);
  }, []);

  const handleConfirmClear = useCallback(() => {
    void confirmClearRecordHolder();
  }, [confirmClearRecordHolder]);

  // Renders a "Longest Active" / "Record Holder" card: one labelled
  // RouteSegmentRecord per non-null byTransport class (RF -> UDP -> MQTT),
  // or a single unlabelled record for MQTT-only sources (#5101 P2 §4.6).
  const renderRouteSegmentCard = (
    data: RouteSegmentRecords | null,
    timeLabel: string,
    noDataText: string,
    opts: { showTrophy?: boolean; withClear?: boolean } = {}
  ): React.ReactNode => {
    if (!data) {
      return <p className="no-data">{noDataText}</p>;
    }

    const legacyNote = opts.withClear ? t('info.record_legacy_transport_note') : undefined;

    if (!showTransport) {
      return (
        <RouteSegmentRecord
          segment={data}
          timeLabel={timeLabel}
          distanceUnit={distanceUnit}
          timeFormat={timeFormat}
          dateFormat={dateFormat}
          showTrophy={opts.showTrophy}
          legacyNote={legacyNote}
          onClear={opts.withClear && canWriteTraceroute ? () => handleClearRecordClick('all') : undefined}
          clearLabel={t('info.clear_record')}
          testId="route-segment-record-unlabelled"
        />
      );
    }

    const entries = ROUTE_SEGMENT_TRANSPORT_ORDER
      .map((cls) => [cls, data.byTransport[cls]] as const)
      .filter((entry): entry is [NodeTransportClass, RouteSegmentView] => entry[1] !== null);

    if (entries.length === 0) {
      return <p className="no-data">{noDataText}</p>;
    }

    return (
      <>
        {entries.map(([cls, segment]) => (
          <RouteSegmentRecord
            key={cls}
            segment={segment}
            transportLabel={t(`transport.${cls}`)}
            timeLabel={timeLabel}
            distanceUnit={distanceUnit}
            timeFormat={timeFormat}
            dateFormat={dateFormat}
            showTrophy={opts.showTrophy}
            legacyNote={legacyNote}
            onClear={opts.withClear && canWriteTraceroute ? () => handleClearRecordClick(cls) : undefined}
            clearLabel={t('info.clear_record')}
            testId={`route-segment-record-${cls}`}
          />
        ))}
      </>
    );
  };

  return (
    <div className="tab-content">
      <h2>{t('info.title')}</h2>
      <div className="device-info">
        <div className="info-section">
          <h3>{t('info.connection_status')}</h3>
          {isAuthenticated && displayNodeAddress && (
            <p><strong>{t('info.node_address')}</strong> {displayNodeAddress}</p>
          )}
          {isMqttOnlySource && (
            <p className="info-no-local-node" data-testid="info-no-local-node">
              {t('info.no_local_node', 'This source is an MQTT feed. It has no local node, so there is no node identity or device configuration to show.')}
            </p>
          )}
          {deviceConfig?.basic?.nodeId && (
            <p><strong>{t('info.node_id')}</strong> {deviceConfig.basic.nodeId}</p>
          )}
          {deviceConfig?.basic?.nodeName && (
            <p><strong>{t('info.node_name')}</strong> {deviceConfig.basic.nodeName}</p>
          )}
          {deviceConfig?.basic && (
            <p><strong>{t('info.firmware_version')}</strong> {deviceConfig.basic.firmwareVersion || t('info.not_available')}</p>
          )}
          <p><strong>{t('info.connection_status_label')}</strong> <span className={`status-text ${connectionStatus}`}>{connectionStatus}</span></p>
          {(localStats?.uptimeSeconds !== undefined || localStats?.hostUptimeSeconds !== undefined) && (
            <p><strong>{t('info.uptime')}</strong> {formatUptime(localStats.hostUptimeSeconds ?? localStats.uptimeSeconds)}</p>
          )}
          <p><strong>{t('info.uses_tls')}</strong> {deviceInfo?.meshtasticUseTls ? t('common.yes') : t('common.no')}</p>
          {deviceInfo?.deviceMetadata?.rebootCount !== undefined && (
            <p><strong>{t('info.reboot_count')}</strong> {deviceInfo.deviceMetadata.rebootCount}</p>
          )}
          {typeof deviceInfo?.deviceMetadata?.bleAddress === 'string' && deviceInfo.deviceMetadata.bleAddress && (
            <p><strong>{t('info.ble_address')}</strong> {deviceInfo.deviceMetadata.bleAddress}</p>
          )}
          {formatBootloaderVersion(deviceInfo?.deviceMetadata?.bootloaderVersion) && (
            <p><strong>{t('info.bootloader_version')}</strong> {formatBootloaderVersion(deviceInfo.deviceMetadata.bootloaderVersion)}</p>
          )}
        </div>

        {deviceConfig && (
          <>
            <div className="info-section">
              <h3>{t('info.lora_config')}</h3>
              {(() => {
                const localNode = nodes.find(n => n.user?.id === currentNodeId);
                const roleName = getDeviceRoleName(localNode?.user?.role);
                return <p><strong>{t('info.device_role')}</strong> {roleName}</p>;
              })()}
              <p><strong>{t('info.region')}</strong> {deviceConfig.radio?.region || t('info.unknown')}</p>
              <p><strong>{t('info.modem_preset')}</strong> {deviceConfig.radio?.modemPreset || t('info.unknown')}</p>
              <p><strong>{t('info.channel_number')}</strong> {deviceConfig.radio?.channelNum !== undefined ? deviceConfig.radio.channelNum : t('info.unknown')}</p>
              <p><strong>{t('info.frequency')}</strong> {deviceConfig.radio?.frequency || t('info.unknown')}</p>
              <p><strong>{t('info.hop_limit')}</strong> {deviceConfig.radio?.hopLimit !== undefined ? deviceConfig.radio.hopLimit : t('info.unknown')}</p>
              <p><strong>{t('info.tx_power')}</strong> {deviceConfig.radio?.txPower !== undefined ? `${deviceConfig.radio.txPower} dBm` : t('info.unknown')}</p>
              <p><strong>{t('info.tx_enabled')}</strong> {deviceConfig.radio?.txEnabled !== undefined ? (deviceConfig.radio.txEnabled ? t('common.yes') : t('common.no')) : t('info.unknown')}</p>
              <p><strong>{t('info.boosted_rx_gain')}</strong> {deviceConfig.radio?.sx126xRxBoostedGain !== undefined ? (deviceConfig.radio.sx126xRxBoostedGain ? t('common.yes') : t('common.no')) : t('info.unknown')}</p>
            </div>

            {isAuthenticated && (
              <div className="info-section">
                <h3>{t('info.mqtt_config')}</h3>
                <p><strong>{t('info.mqtt_enabled')}</strong> {deviceConfig.mqtt?.enabled ? t('common.yes') : t('common.no')}</p>
                <p><strong>{t('info.mqtt_server')}</strong> {deviceConfig.mqtt?.server || t('info.not_configured')}</p>
                <p><strong>{t('info.mqtt_username')}</strong> {deviceConfig.mqtt?.username || t('info.not_set')}</p>
                <p><strong>{t('info.mqtt_encryption')}</strong> {deviceConfig.mqtt?.encryption ? t('common.yes') : t('common.no')}</p>
                <p><strong>{t('info.mqtt_json')}</strong> {deviceConfig.mqtt?.json ? t('common.enabled') : t('common.disabled')}</p>
                <p><strong>{t('info.mqtt_tls')}</strong> {deviceConfig.mqtt?.tls ? t('common.yes') : t('common.no')}</p>
                <p><strong>{t('info.mqtt_root_topic')}</strong> {deviceConfig.mqtt?.rootTopic || 'msh'}</p>
              </div>
            )}

            {isAuthenticated && (
              <div className="info-section">
                <h3>{t('info.secrets')}</h3>
                {loadingSecurityKeys && <p>{t('common.loading_indicator')}</p>}
                {!loadingSecurityKeys && securityKeys && (
                  <>
                    <div style={{ marginBottom: '0.75rem' }}>
                      <p><strong>{t('info.public_key')}</strong></p>
                      <input
                        type="text"
                        readOnly
                        value={securityKeys.publicKey || t('info.not_available')}
                        style={{
                          width: '100%',
                          padding: '0.5rem',
                          fontSize: '0.85rem',
                          fontFamily: 'monospace',
                          backgroundColor: 'var(--color-surface)',
                          border: '1px solid var(--color-surface-active)',
                          borderRadius: '4px',
                          color: 'var(--color-text)'
                        }}
                      />
                    </div>
                    <div>
                      <p><strong>{t('info.private_key')}</strong></p>
                      <div style={{ position: 'relative' }}>
                        <input
                          type={showPrivateKey ? 'text' : 'password'}
                          readOnly
                          value={securityKeys.privateKey || t('info.not_available')}
                          style={{
                            width: '100%',
                            padding: '0.5rem',
                            paddingRight: '2.5rem',
                            fontSize: '0.85rem',
                            fontFamily: 'monospace',
                            backgroundColor: 'var(--color-surface)',
                            border: '1px solid var(--color-surface-active)',
                            borderRadius: '4px',
                            color: 'var(--color-text)'
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPrivateKey(!showPrivateKey)}
                          title={showPrivateKey ? t('info.hide_private_key', 'Hide') : t('info.show_private_key', 'Show')}
                          style={{
                            position: 'absolute',
                            right: '0.5rem',
                            top: '50%',
                            transform: 'translateY(-50%)',
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            padding: '0.25rem',
                            fontSize: '1rem',
                            color: 'var(--color-text-subtle)',
                            lineHeight: 1
                          }}
                        >
                          <UiIcon name={showPrivateKey ? 'visibilityOff' : 'visibility'} size={16} />
                        </button>
                      </div>
                    </div>
                  </>
                )}
                {!loadingSecurityKeys && !securityKeys && (
                  <p className="no-data">{t('info.secrets_unavailable')}</p>
                )}
              </div>
            )}
          </>
        )}

        <div className="info-section">
          <h3>{t('info.app_info')}</h3>
          <p><strong>{t('info.version')}</strong> {version}</p>
          {loadingServerInfo && <p>{t('common.loading_indicator')}</p>}
          {!loadingServerInfo && serverInfo && (
            <p>
              <strong>{t('info.timezone')}</strong> {serverInfo.timezone}
              {!serverInfo.timezoneProvided && (
                <span style={{ fontSize: '0.85em', color: '#888', marginLeft: '0.5rem' }}>
                  {t('info.timezone_default')}
                </span>
              )}
            </p>
          )}
        </div>

        {/* Network survey (#4726) — passive synthesis of what this radio can
            reach. Lives in Info because it describes the local network rather
            than acting on it. */}
        <div className="info-section">
          <NetworkSurveyPanel sourceId={activeSourceId} timeFormat={timeFormat} dateFormat={dateFormat} />
        </div>

        <div className="info-section">
          <h3>{t('info.virtual_node')}</h3>
          {loadingVirtualNode && <p>{t('common.loading_indicator')}</p>}
          {(() => {
            if (loadingVirtualNode) return null;
            const sources = Array.isArray(virtualNodeStatus?.sources) ? virtualNodeStatus.sources : [];
            const source = activeSourceId
              ? sources.find((s: any) => s.sourceId === activeSourceId)
              : sources[0];
            if (!source) {
              return <p className="no-data">{t('info.virtual_node_unavailable')}</p>;
            }
            return (
              <>
                <p><strong>{t('info.virtual_node_status')}</strong> {source.enabled ? t('common.enabled') : t('common.disabled')}</p>
                {source.enabled && (
                  <>
                    <p><strong>{t('info.server_running')}</strong> {source.isRunning ? t('common.yes') : t('common.no')}</p>
                    <p><strong>{t('info.virtual_node_admin_commands')}</strong> {source.allowAdminCommands ? t('info.virtual_node_admin_allowed') : t('info.virtual_node_admin_blocked')}</p>
                    {/* mDNS announcing (#6010). Absent on older servers and on MeshCore sources. */}
                    {source.mdns && (
                      <p>
                        <strong>{t('info.virtual_node_discovery', 'Network discovery:')}</strong>{' '}
                        {source.mdns.state === 'announced'
                          ? t('info.virtual_node_discovery_announced', 'Announced as "{{name}}"', { name: source.mdns.serviceName ?? '' })
                          : source.mdns.state === 'unavailable'
                            ? t('info.virtual_node_discovery_unavailable', 'Could not announce; see the server log')
                            : source.mdns.reason === 'source-disabled'
                              ? t('info.virtual_node_discovery_off_source', 'Off for this source')
                              : source.mdns.reason === 'process-disabled'
                                ? t('info.virtual_node_discovery_off_process', 'Off (MDNS_ANNOUNCE=false)')
                                : source.mdns.reason === 'not-running'
                                  ? t('info.virtual_node_discovery_not_running', 'Off; the Virtual Node is not running (see the server log)')
                                : source.mdns.reason === 'container'
                                  ? t('info.virtual_node_discovery_off_container', 'Off in a container; see the Virtual Node docs')
                                  : t('info.virtual_node_discovery_pending', 'Starting')}
                      </p>
                    )}
                    {/* MeshCore-only PKI export/import flags live on the MeshCore
                        Node Info view (MeshCoreVirtualNodeCard, #5380): a MeshCore
                        source never opens this tab. */}
                    <p><strong>{t('info.connected_clients')}</strong> {source.clientCount}</p>

                    {source.clients && source.clients.length > 0 && (
                      <div style={{ marginTop: '0.75rem', fontSize: '0.9em' }}>
                        <strong>{t('info.client_details')}</strong>
                        {source.clients.map((client: any) => (
                          <div key={client.id} style={{
                            marginTop: '0.5rem',
                            padding: '0.5rem',
                            backgroundColor: 'var(--color-surface)',
                            borderRadius: '4px'
                          }}>
                            <p style={{ margin: '0.25rem 0' }}><strong>{t('info.client_id')}</strong> {client.id}</p>
                            <p style={{ margin: '0.25rem 0' }}><strong>{t('info.client_ip')}</strong> {client.ip}</p>
                            <p style={{ margin: '0.25rem 0' }}><strong>{t('info.client_connected')}</strong> {formatDateTime(new Date(client.connectedAt), timeFormat, dateFormat)}</p>
                            <p style={{ margin: '0.25rem 0' }}><strong>{t('info.client_last_activity')}</strong> {formatDateTime(new Date(client.lastActivity), timeFormat, dateFormat)}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                <p style={{ fontSize: '0.9em', color: '#888', marginTop: '0.75rem' }}>
                  {t('info.virtual_node_description')}
                </p>
              </>
            );
          })()}
        </div>

        <div className="info-section">
          <h3>{t('info.network_stats')}</h3>
          <p><strong>{t('info.total_nodes')}</strong> {nodes.length}</p>
          {showTransport && nodes.length > 0 && (
            <TransportBreakdown
              label={t('info.heard_via')}
              counts={nodeTransportTally}
              note={
                nodeTransportTally.rf + nodeTransportTally.udp + nodeTransportTally.mqtt > nodes.length
                  ? t('info.transport_overlap_note')
                  : undefined
              }
              testId="info-nodes-transport"
            />
          )}
          <p><strong>{t('info.total_channels')}</strong> {channels.length}</p>
          <p><strong>{t('info.total_messages')}</strong> {activeSourceId ? (messageCounts?.total ?? '—') : messages.length}</p>
          {showTransport && messageCounts && messageCounts.total > 0 && (
            <TransportBreakdown
              counts={{ rf: messageCounts.byTransport.rf, udp: messageCounts.byTransport.udp ?? 0, mqtt: messageCounts.byTransport.mqtt }}
              testId="info-messages-transport"
            />
          )}
          <p><strong>{t('info.active_channels')}</strong> {getAvailableChannels().length}</p>
          {localStats?.numPacketsTx !== undefined && (
            <>
              <p><strong>{t('info.packets_tx')}</strong> {localStats.numPacketsTx.toLocaleString()}</p>
              <p><strong>{t('info.packets_rx')}</strong> {localStats.numPacketsRx?.toLocaleString() || t('info.na')}</p>
              <DeviceCounterNote text={t('info.device_counters_note')} testId="info-packets-device-note" />
            </>
          )}
          {localStats?.hostUptimeSeconds !== undefined && localStats?.numPacketsTx === undefined && (
            <p style={{ fontSize: '0.9em', color: '#888', marginTop: '0.5rem' }}>
              {t('info.packet_stats_unavailable')}
            </p>
          )}
        </div>

        {(() => {
          const counts = new Map<string, number>();
          for (const n of nodes) {
            const hw = n.user?.hwModel;
            if (hw === undefined || hw === 0) continue;
            const name = getHardwareModelName(hw);
            counts.set(name, (counts.get(name) ?? 0) + 1);
          }
          if (counts.size === 0) return null;

          const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
          const TOP_N = 10;
          const top = sorted.slice(0, TOP_N);
          const rest = sorted.slice(TOP_N);

          const hwData: ChartDataEntry[] = top.map(([name, value], i) => ({
            name,
            value,
            color: DISTRIBUTION_COLORS[i % DISTRIBUTION_COLORS.length],
          }));
          const otherCount = rest.reduce((sum, [, v]) => sum + v, 0);
          if (otherCount > 0) {
            hwData.push({
              name: t('info.other_devices'),
              value: otherCount,
              color: DISTRIBUTION_COLORS[10],
            });
          }

          const total = sorted.reduce((sum, [, v]) => sum + v, 0);

          return (
            <div className="info-section">
              <h3>{t('info.hw_model_distribution', 'Hardware Models')}</h3>
              <PacketStatsChart
                title={t('info.hw_model_breakdown', 'Nodes by hardware model')}
                data={hwData}
                total={total}
                chartId="hw-model"
                bare
                stacked
              />
            </div>
          );
        })()}

        {(localStats?.numPacketsRx > 0 || localStats?.numPacketsTx > 0) && (() => {
          const rxTotal = localStats.numPacketsRx || 0;
          const rxBad = localStats.numPacketsRxBad || 0;
          const rxDupe = localStats.numRxDupe || 0;
          const rxGood = Math.max(0, rxTotal - rxBad - rxDupe);
          const rxData: ChartDataEntry[] = [
            { name: t('info.rx_good'), value: rxGood, color: '#a6e3a1' },
            { name: t('info.rx_bad_short'), value: rxBad, color: '#f38ba8' },
            { name: t('info.rx_dupe_short'), value: rxDupe, color: '#fab387' },
          ];

          const txTotal = localStats.numPacketsTx || 0;
          const txDropped = localStats.numTxDropped || 0;
          const txRelay = localStats.numTxRelay || 0;
          // Note: numTxRelayCanceled is NOT part of numPacketsTx - it counts packets
          // that were never transmitted because another node relayed first
          const txDirect = Math.max(0, txTotal - txDropped - txRelay);
          const txData: ChartDataEntry[] = [
            { name: t('info.tx_direct'), value: txDirect, color: '#89b4fa' },
            { name: t('info.tx_relay_short'), value: txRelay, color: '#a6e3a1' },
            { name: t('info.tx_dropped_short'), value: txDropped, color: '#f38ba8' },
          ];

          return (
            <div className="info-section">
              <h3>{t('info.radio_statistics', 'Radio Statistics')}</h3>
              <DeviceCounterNote text={t('info.device_counters_note')} testId="info-radio-device-note" />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {rxTotal > 0 && (
                  <PacketStatsChart
                    title={t('info.rx_statistics')}
                    data={rxData}
                    total={rxTotal}
                    chartId="rx"
                    bare
                  />
                )}
                {txTotal > 0 && (
                  <PacketStatsChart
                    title={t('info.tx_statistics')}
                    data={txData}
                    total={txTotal}
                    chartId="tx"
                    bare
                  />
                )}
              </div>
            </div>
          );
        })()}

        {/* Packet Distribution Charts - only shown when packet monitor is enabled */}
        {packetDistribution?.enabled && (() => {
          // Prepare device data with "Other" grouping
          const deviceData: ChartDataEntry[] = packetDistribution.byDevice.map((d, i) => ({
            name: d.from_node_longName || d.from_node_id || `Node ${d.from_node}`,
            value: d.count,
            color: DISTRIBUTION_COLORS[i % DISTRIBUTION_COLORS.length]
          }));

          // Calculate "Other" if there are more devices beyond top 10
          const deviceTotal = deviceData.reduce((sum, d) => sum + d.value, 0);
          const otherCount = packetDistribution.total - deviceTotal;
          if (otherCount > 0) {
            deviceData.push({
              name: t('info.other_devices'),
              value: otherCount,
              color: DISTRIBUTION_COLORS[10] // Use the gray color for "Other"
            });
          }

          // Prepare type data
          const typeData: ChartDataEntry[] = packetDistribution.byType.map((p, i) => ({
            name: p.portnum_name.replace(/_APP$/, '').replace(/_/g, ' '),
            value: p.count,
            color: DISTRIBUTION_COLORS[i % DISTRIBUTION_COLORS.length]
          }));

          const timeRangeButtonStyle = (active: boolean): React.CSSProperties => ({
            padding: '0.25rem 0.75rem',
            fontSize: '0.85em',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
            fontWeight: active ? 600 : 400,
            background: active ? 'var(--color-accent)' : 'var(--color-surface-hover)',
            color: active ? 'var(--color-bg-sunken)' : 'var(--color-text-subtle)',
          });

          const timeRangeButtons = (
            // #5195: `flexWrap` on the group itself, so the three buttons drop
            // to a second line rather than running off the right of the card on
            // a phone. `marginLeft: auto` keeps them right-aligned on the one
            // line they fit on at desktop widths.
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginLeft: 'auto' }}>
              <button
                onClick={() => setDistributionTimeRange('hour')}
                style={timeRangeButtonStyle(distributionTimeRange === 'hour')}
              >
                {t('info.last_hour')}
              </button>
              <button
                onClick={() => setDistributionTimeRange('24h')}
                style={timeRangeButtonStyle(distributionTimeRange === '24h')}
              >
                {t('info.last_24_hours')}
              </button>
              <button
                onClick={() => setDistributionTimeRange('all')}
                style={timeRangeButtonStyle(distributionTimeRange === 'all')}
              >
                {t('info.all_data')}
              </button>
            </div>
          );

          // #5101: one shared selector drives both the donut cards below and
          // the per-portnum node dropdown further down, so they never disagree
          // about which transport slice they're showing. Hidden on MQTT-only
          // sources, where every packet is MQTT by construction (#5283).
          const transportButtons = showTransport ? (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {TRANSPORT_FILTER_OPTIONS.map((cls) => (
                <button
                  key={cls}
                  onClick={() => setDistributionTransport(cls)}
                  aria-pressed={distributionTransport === cls}
                  data-testid={`dist-transport-${cls}`}
                  style={timeRangeButtonStyle(distributionTransport === cls)}
                >
                  {t(`transport.${cls}`)}
                </button>
              ))}
            </div>
          ) : null;

          // #5101: the header row (title, total, both button groups) stays on
          // screen even when the current transport slice is empty — otherwise
          // picking "UDP" on a mesh with no UDP traffic would remove the very
          // buttons needed to undo it.
          return (
            <div className="info-section-wide">
              {/*
                * #5195: this row is title-plus-buttons with no wrap, and a
                * flex item will not shrink below its min-content width, so
                * on a phone the toggle group was clipped by the card edge
                * with "All Data" unreachable. Wrapping drops the group onto
                * its own line instead; `rowGap` keeps the two lines apart.
                */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', rowGap: '0.5rem', marginBottom: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem', flexWrap: 'wrap', minWidth: 0 }}>
                  <h3 style={{ margin: 0 }}>{t('info.packet_distribution', 'Packet Distribution')}</h3>
                  <span style={{ fontSize: '0.9em', color: 'var(--color-text-subtle)', fontWeight: 600 }}>
                    {t('info.total_packets', { count: packetDistribution.total, defaultValue: 'Total: {{count}} packets' })}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  {transportButtons}
                  {timeRangeButtons}
                </div>
              </div>

              {loadingDistribution && (
                <p>{t('common.loading_indicator')}</p>
              )}

              {!loadingDistribution && packetDistribution.total > 0 && (
                <div className="packet-distribution-grid">
                  <PacketStatsChart
                    title={t('info.packets_by_device')}
                    data={deviceData}
                    total={packetDistribution.total}
                    chartId="dist-device"
                    bare
                    stacked
                  />
                  <PacketStatsChart
                    title={t('info.packets_by_type')}
                    data={typeData}
                    total={packetDistribution.total}
                    chartId="dist-type"
                    bare
                    stacked
                  />
                </div>
              )}

              {!loadingDistribution && packetDistribution.total === 0 && (
                <p style={{ color: '#888', fontStyle: 'italic' }}>
                  {distributionTransport === 'all'
                    ? t('info.no_packet_data')
                    : t('info.no_packets_for_transport', { transport: t(`transport.${distributionTransport}`) })}
                </p>
              )}
            </div>
          );
        })()}

        {/* Per-portnum node distribution - separate section */}
        {packetDistribution?.enabled && packetDistribution.byType.length > 0 && (
          <div className="info-section">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
              <h3 style={{ margin: 0 }}>{t('info.packets_by_type_nodes')}</h3>
              <select
                id="portnum-select"
                value={selectedPortnum ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedPortnum(val ? parseInt(val, 10) : null);
                  if (!val) setPortnumNodeDistribution(null);
                }}
                style={{
                  padding: '0.25rem 0.5rem',
                  fontSize: '0.85em',
                  borderRadius: '4px',
                  border: '1px solid var(--color-surface-active)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text)',
                }}
              >
                <option value="">--</option>
                {[...packetDistribution.byType]
                  .sort((a, b) => b.count - a.count)
                  .map((p) => (
                    <option key={p.portnum} value={p.portnum}>
                      {p.portnum_name.replace(/_APP$/, '').replace(/_/g, ' ')} ({p.count})
                    </option>
                  ))}
              </select>
            </div>

            {selectedPortnum !== null && loadingPortnumNodes && (
              <p style={{ fontSize: '0.9em', color: '#888' }}>{t('common.loading_indicator')}</p>
            )}

            {selectedPortnum !== null && !loadingPortnumNodes && portnumNodeDistribution && (() => {
              if (portnumNodeDistribution.byDevice.length === 0) {
                return (
                  <p style={{ color: '#888', fontStyle: 'italic', fontSize: '0.9em' }}>
                    {t('info.no_packets_for_type')}
                  </p>
                );
              }

              const portnumDeviceData: ChartDataEntry[] = portnumNodeDistribution.byDevice.map((d, i) => ({
                name: d.from_node_longName || d.from_node_id || `Node ${d.from_node}`,
                value: d.count,
                color: DISTRIBUTION_COLORS[i % DISTRIBUTION_COLORS.length]
              }));

              const portnumDeviceTotal = portnumDeviceData.reduce((sum, d) => sum + d.value, 0);
              const portnumOtherCount = portnumNodeDistribution.total - portnumDeviceTotal;
              if (portnumOtherCount > 0) {
                portnumDeviceData.push({
                  name: t('info.other_devices'),
                  value: portnumOtherCount,
                  color: DISTRIBUTION_COLORS[10]
                });
              }

              const selectedTypeName = packetDistribution.byType
                .find((p) => p.portnum === selectedPortnum)
                ?.portnum_name.replace(/_APP$/, '').replace(/_/g, ' ') ?? `Port ${selectedPortnum}`;

              return (
                <PacketStatsChart
                  title={t('info.nodes_sending_type', { type: selectedTypeName })}
                  data={portnumDeviceData}
                  total={portnumNodeDistribution.total}
                  chartId="portnum-nodes"
                  bare
                  stacked
                />
              );
            })()}

            {selectedPortnum === null && (
              <p style={{ color: '#888', fontStyle: 'italic', fontSize: '0.9em' }}>
                {t('info.select_packet_type')}
              </p>
            )}
          </div>
        )}

        {localStats?.hostUptimeSeconds !== undefined && (
          <div className="info-section">
            <h3>{t('info.host_metrics')}</h3>
            <p style={{ fontSize: '0.9em', color: '#888', fontStyle: 'italic', marginBottom: '0.5rem' }}>
              {t('info.host_metrics_description')}
            </p>
            {localStats.hostUptimeSeconds !== undefined && (
              <p><strong>{t('info.host_uptime')}</strong> {formatUptime(localStats.hostUptimeSeconds)}</p>
            )}
            {localStats.hostFreememBytes !== undefined && (
              <p><strong>{t('info.free_memory')}</strong> {(localStats.hostFreememBytes / 1024 / 1024).toFixed(0)} MB</p>
            )}
            {localStats.hostDiskfree1Bytes !== undefined && (
              <p><strong>{t('info.disk_free_root')}</strong> {(localStats.hostDiskfree1Bytes / 1024 / 1024 / 1024).toFixed(2)} GB</p>
            )}
            {localStats.hostDiskfree2Bytes !== undefined && (
              <p><strong>{t('info.disk_free_2')}</strong> {(localStats.hostDiskfree2Bytes / 1024 / 1024 / 1024).toFixed(2)} GB</p>
            )}
            {localStats.hostDiskfree3Bytes !== undefined && (
              <p><strong>{t('info.disk_free_3')}</strong> {(localStats.hostDiskfree3Bytes / 1024 / 1024 / 1024).toFixed(2)} GB</p>
            )}
            {localStats.hostLoad1 !== undefined && (
              <p><strong>{t('info.load_average')}</strong> {(localStats.hostLoad1 / 100).toFixed(2)} / {(localStats.hostLoad5 / 100).toFixed(2)} / {(localStats.hostLoad15 / 100).toFixed(2)}</p>
            )}
          </div>
        )}

        <div className="info-section">
          <h3>{t('info.recent_activity')}</h3>
          <p><strong>{t('info.last_message')}</strong> {(() => {
            // Combine all messages from DMs and all channels
            const allMessages = [
              ...messages,
              ...Object.values(channelMessages).flat()
            ];
            if (allMessages.length === 0) return t('common.none');
            const mostRecent = allMessages.reduce((latest, msg) =>
              msg.timestamp.getTime() > latest.timestamp.getTime() ? msg : latest
            );
            return formatDateTime(mostRecent.timestamp, timeFormat, dateFormat);
          })()}</p>
          <p><strong>{t('info.most_active_node')}</strong> {
            nodes.length > 0 ?
            nodes.reduce((prev, current) =>
              (prev.lastHeard || 0) > (current.lastHeard || 0) ? prev : current
            ).user?.longName || nodes.reduce((prev, current) =>
              (prev.lastHeard || 0) > (current.lastHeard || 0) ? prev : current
            ).user?.shortName || t('info.unknown') : t('common.none')
          }</p>
        </div>

        {canReadTraceroute && (
          <div className="info-section">
            <h3>{t('info.longest_route')}</h3>
            {loadingSegments && <p>{t('common.loading_indicator')}</p>}
            {!loadingSegments && renderRouteSegmentCard(longestActiveSegment, t('info.last_seen'), t('info.no_active_routes'))}
          </div>
        )}

        {canReadTraceroute && (
          <div className="info-section">
            <h3>{t('info.record_holder')}</h3>
            {loadingSegments && <p>{t('common.loading_indicator')}</p>}
            {!loadingSegments && renderRouteSegmentCard(recordHolderSegment, t('info.achieved'), t('info.no_record_holder'), { showTrophy: true, withClear: true })}
          </div>
        )}

        {!deviceConfig && (
          <div className="info-section">
            <p className="no-data">{t('info.device_config_unavailable')}</p>
          </div>
        )}
      </div>

      {currentNodeId && connectionStatus === 'connected' && (
        <div className="info-section-full-width">
          <h3>{t('info.local_telemetry')}</h3>
          <TelemetryGraphs nodeId={currentNodeId} temperatureUnit={temperatureUnit} telemetryHours={telemetryHours} baseUrl={baseUrl} showTimeRangeSelector />
        </div>
      )}

      {currentNodeId && connectionStatus === 'connected' && (
        <div className="info-section-full-width">
          <PacketRateGraphs nodeId={currentNodeId} telemetryHours={telemetryHours} baseUrl={baseUrl} />
        </div>
      )}

      {showTransport && currentNodeId && connectionStatus === 'connected' && (
        <div className="info-section-full-width">
          <TransportSeriesGraphs nodeId={currentNodeId} telemetryHours={telemetryHours} baseUrl={baseUrl} />
        </div>
      )}

      {clearTarget && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000
        }}>
          <div style={{
            backgroundColor: 'var(--color-bg)',
            padding: '2rem',
            borderRadius: '8px',
            maxWidth: '400px',
            border: '1px solid var(--color-surface-active)'
          }}>
            <h3 style={{ marginTop: 0 }}>{t('info.clear_record_title')}</h3>
            <p>
              {clearTarget === 'all'
                ? t('info.clear_record_confirm')
                : t('info.clear_record_confirm_transport', { transport: t(`transport.${clearTarget}`) })}
            </p>
            <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end', marginTop: '1.5rem' }}>
              <button
                onClick={handleCancelConfirm}
                className="btn-secondary"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleConfirmClear}
                className="danger-button"
              >
                {t('info.clear_record')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

InfoTab.displayName = 'InfoTab';

export default InfoTab;
