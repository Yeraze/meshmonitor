import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Filter, Trash2, ExternalLink, Download, Pause, Play, Circle, Square } from 'lucide-react';
import { PacketLog } from '../types/packet';
import { clearPackets } from '../services/packetApi';
import apiService from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useSettings } from '../contexts/SettingsContext';
import { useShellEmbedded } from '../contexts/ShellContext';
import { useInfiniteVirtualRows } from '../hooks/useInfiniteVirtualRows';
import PacketSearchInput from './packets/PacketSearchInput';
import TimeWindowSelect from './packets/TimeWindowSelect';
import { openPacketMonitorPopout } from '../utils/packetMonitorPopout';
import { formatDateTime } from '../utils/datetime';
import {
  getTransportMechanismName,
  getPortnumColor,
  toMs,
  formatPacketDateColumn,
  formatPacketTimestamp,
} from '../utils/packetFormat';
import RelayNodeModal from './RelayNodeModal';
import SearchableSelect from './common/SearchableSelect';
import './PacketMonitorPanel.css';
import { UiIcon } from './icons';
import PacketHiddenChip from './PacketHiddenChip';
import { formatAckProofStatus } from '../utils/ackProof';
import { mostLikelyRelayName, PORTNUM_FILTER_OPTIONS, relayModalNodes, usePacketMonitor } from './usePacketMonitor';
import { usePublicInstanceView } from '../hooks/usePublicInstanceView';

interface PacketMonitorPanelProps {
  onClose: () => void;
  onNodeClick?: (nodeId: string) => void;
  standalone?: boolean;
}

const PacketMonitorPanel: React.FC<PacketMonitorPanelProps> = ({ onClose, onNodeClick, standalone }) => {
  const { t } = useTranslation();
  const { authStatus } = useAuth();
  const publicView = usePublicInstanceView();
  const { timeFormat, dateFormat } = useSettings();
  // A pop-out's close button calls window.close(); inside the Workspace shell
  // (#6365) the page is not a pop-out window, so there is nothing to close.
  const hideClose = useShellEmbedded() && !!standalone;
  const {
    sourceId, canView, canWriteSettings, nodes, autoScroll, setAutoScroll, filters, setFilters, timeWindow, setTimeWindow,
    showFilters, setShowFilters, hideOwnPackets, setHideOwnPackets, captureEnabled, togglingCapture, handleToggleCapture,
    fromNodeOptions, relayFilterOptions, packets, hiddenCount, total, loading, loadingMore, hasMore, rateLimitError,
    loadMore, fetchPackets, handleExport,
  } = usePacketMonitor();
  const [selectedPacket, setSelectedPacket] = useState<PacketLog | null>(null);
  // Relay node modal state
  const [relayModalOpen, setRelayModalOpen] = useState(false);
  const [selectedRelayNode, setSelectedRelayNode] = useState<number | null>(null);
  const [selectedRxTime, setSelectedRxTime] = useState<Date | undefined>(undefined);
  const [selectedMessageRssi, setSelectedMessageRssi] = useState<number | undefined>(undefined);
  const [directNeighborStats, setDirectNeighborStats] = useState<Record<number, { avgRssi: number; packetCount: number; lastHeard: number }>>({});

  const parentRef = useRef<HTMLDivElement>(null);

  // Virtual scrolling with infinite loading (shared hook, #6262)
  const rowVirtualizer = useInfiniteVirtualRows({
    count: packets.length,
    hasMore,
    loadingMore,
    loadMore,
    estimateSize: 36,
    getScrollElement: () => parentRef.current,
  });

  // Fetch direct neighbor stats on mount for relay estimation: this source's
  // own radio only, as its RSSI is what places the relay (#6365).
  useEffect(() => {
    if (!canView) return;

    const fetchNeighborStats = async () => {
      try {
        const stats = await apiService.getDirectNeighborStats(24, sourceId ?? undefined);
        setDirectNeighborStats(stats);
      } catch (error) {
        console.error('Failed to fetch direct neighbor stats:', error);
      }
    };

    void fetchNeighborStats();
  }, [canView, sourceId]);

  // Helper function to truncate long names
  const truncateLongName = (longName: string | undefined, maxLength: number = 20): string | undefined => {
    if (!longName) return undefined;
    return longName.length > maxLength ? `${longName.substring(0, maxLength)}...` : longName;
  };

  // Handle clear packets
  const handleClear = async () => {
    if (!authStatus?.user?.isAdmin) {
      alert(t('packet_monitor.admin_only'));
      return;
    }

    if (!confirm(t('packet_monitor.confirm_clear'))) {
      return;
    }

    try {
      await clearPackets();
      void fetchPackets();
    } catch (error) {
      console.error('Failed to clear packets:', error);
      alert(t('packet_monitor.clear_failed'));
    }
  };

  // Handle node click
  const handleNodeClick = (nodeId: string, event: React.MouseEvent) => {
    event.stopPropagation(); // Prevent row click
    if (onNodeClick && nodeId && nodeId !== '!ffffffff') {
      onNodeClick(nodeId);
    }
  };

  // Handle relay node click - opens modal to show potential relay nodes
  const handleRelayClick = async (packet: PacketLog, event: React.MouseEvent) => {
    event.stopPropagation(); // Prevent row click
    // Set relay node to 0 if undefined/null (triggers "unknown relay" mode in modal)
    setSelectedRelayNode(packet.relay_node ?? 0);
    setSelectedRxTime(new Date(toMs(packet.timestamp)));
    setSelectedMessageRssi(packet.rssi ?? undefined);

    // Fetch direct neighbor stats (refresh to ensure up-to-date data)
    try {
      const stats = await apiService.getDirectNeighborStats(24, sourceId ?? undefined);
      setDirectNeighborStats(stats);
    } catch (error) {
      console.error('Failed to fetch direct neighbor stats:', error);
    }

    setRelayModalOpen(true);
  };

  // Map nodes to the format expected by RelayNodeModal
  const mappedNodes = relayModalNodes(nodes, directNeighborStats);

  // Locale-aware wrappers around the shared pure formatters.
  const formatDateColumn = (timestamp: number): string =>
    formatPacketDateColumn(timestamp, dateFormat, t('packet_monitor.today', 'Today'));
  const formatTimestamp = (timestamp: number): string =>
    formatPacketTimestamp(timestamp, timeFormat);

  // Calculate hops
  const calculateHops = (packet: PacketLog): number | null => {
    if (packet.hop_start !== undefined && packet.hop_limit !== undefined) {
      return packet.hop_start - packet.hop_limit;
    }
    return null;
  };

  // Get the most likely relay node name for a packet
  // Uses RSSI proximity to estimate the relay when there are multiple candidates or unknown relay byte
  const getMostLikelyRelayName = (relayNode: number | undefined | null, packetRssi: number | undefined | null): string | null =>
    mostLikelyRelayName(relayNode, packetRssi, nodes, directNeighborStats);

  // Pop-out to new window, for this panel's source: the window's per-source
  // packetmonitor:read check needs it (#6365).
  const handlePopout = () => openPacketMonitorPopout(sourceId);

  if (!canView) {
    return (
      <div className={`packet-monitor-panel${standalone ? ' packet-monitor-standalone' : ''}`}>
        <div className="packet-monitor-header">
          <h3>{t('packet_monitor.title')}</h3>
          {!hideClose && (
            <button className="close-btn" onClick={onClose} aria-label={t('common.close')}>
              ×
            </button>
          )}
        </div>
        <div className="packet-monitor-no-permission">
          <p>
            {t('packet_monitor.no_permission_read')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className={`packet-monitor-panel${standalone ? ' packet-monitor-standalone' : ''}`}>
        <div className="packet-monitor-header">
          <h3>{t('packet_monitor.title')}</h3>
          <div
            className="packet-count"
            title={t('packet_monitor.count_tooltip', { shown: packets.length, total })}
          >
            {t('packet_monitor.count', { shown: packets.length, total })}
          </div>
          <PacketHiddenChip count={hiddenCount} onClick={() => setShowFilters(true)} />
          <div className="header-controls">
            {canWriteSettings && captureEnabled !== null && (
              <button
                className={`control-btn${captureEnabled ? ' danger' : ''}`}
                onClick={handleToggleCapture}
                disabled={togglingCapture}
                title={captureEnabled ? t('packet_monitor.stop_capture', 'Stop capturing') : t('packet_monitor.start_capture', 'Start capturing')}
                aria-label={captureEnabled ? t('packet_monitor.stop_capture', 'Stop capturing') : t('packet_monitor.start_capture', 'Start capturing')}
              >
                {captureEnabled ? <Square size={14} /> : <Circle size={14} />}
              </button>
            )}
            <button
              className="control-btn"
              onClick={() => setAutoScroll(!autoScroll)}
              title={autoScroll ? t('packet_monitor.pause_autoscroll') : t('packet_monitor.resume_autoscroll')}
              aria-label={autoScroll ? t('packet_monitor.pause_autoscroll') : t('packet_monitor.resume_autoscroll')}
            >
              {autoScroll ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <button className="control-btn" onClick={() => setShowFilters(!showFilters)} title={t('packet_monitor.toggle_filters')} aria-label={t('packet_monitor.toggle_filters')}>
              <Filter size={14} />
            </button>
            {!publicView.active && (
            <button
              className="control-btn"
              onClick={handleExport}
              title={t('packet_monitor.export_title')}
              aria-label={t('packet_monitor.export_title')}
              disabled={total === 0}
            >
              <Download size={14} />
            </button>
            )}
            {authStatus?.user?.isAdmin && (
              <button className="control-btn" onClick={handleClear} title={t('packet_monitor.clear_all')} aria-label={t('packet_monitor.clear_all')}>
                <Trash2 size={14} />
              </button>
            )}
            <button className="control-btn" onClick={handlePopout} title={t('packet_monitor.popout')} aria-label={t('packet_monitor.popout')}>
              <ExternalLink size={14} />
            </button>
            {!hideClose && (
              <button className="close-btn" onClick={onClose} aria-label={t('common.close')}>
                ×
              </button>
            )}
          </div>
        </div>

        {showFilters && (
          <div className="packet-filters">
            <PacketSearchInput
              value={filters.search}
              onCommit={next => setFilters(f => (f.search === next ? f : { ...f, search: next }))}
              placeholder={t('packet_monitor.filter.search_placeholder', 'Search content / JSON…')}
              title={t('packet_monitor.filter.search_tooltip', 'Filters packets whose decoded content or metadata JSON contains this text (case-insensitive). Use this instead of the browser find, which cannot see off-screen rows.')}
            />
            <TimeWindowSelect
              value={timeWindow}
              onChange={setTimeWindow}
            />
            <select
              value={filters.portnum ?? ''}
              onChange={e => setFilters({ ...filters, portnum: e.target.value ? parseInt(e.target.value) : undefined })}
            >
              <option value="">{t('packet_monitor.filter.all_types')}</option>
              {PORTNUM_FILTER_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>

            <select
              value={filters.encrypted !== undefined ? (filters.encrypted ? 'true' : 'false') : ''}
              onChange={e =>
                setFilters({
                  ...filters,
                  encrypted: e.target.value ? e.target.value === 'true' : undefined,
                })
              }
            >
              <option value="">{t('packet_monitor.filter.all_packets')}</option>
              <option value="true">{t('packet_monitor.filter.encrypted_only')}</option>
              <option value="false">{t('packet_monitor.filter.decoded_only')}</option>
            </select>

            <select
              value={filters.transport_mechanism ?? ''}
              onChange={e =>
                setFilters({
                  ...filters,
                  transport_mechanism: e.target.value !== '' ? parseInt(e.target.value, 10) : undefined,
                })
              }
              title={t('packet_monitor.filter.transport_tooltip')}
            >
              <option value="">{t('packet_monitor.filter.all_transports')}</option>
              <option value="1">{t('packet_monitor.filter.transport_lora')}</option>
              <option value="6">{t('packet_monitor.filter.transport_udp')}</option>
              <option value="5">{t('packet_monitor.filter.transport_mqtt')}</option>
              <option value="7">{t('packet_monitor.filter.transport_api')}</option>
              <option value="0">{t('packet_monitor.filter.transport_internal')}</option>
            </select>

            {/* Type-to-filter rather than native selects: on a large mesh these
                lists run to hundreds of entries, and a native select gives no
                way to type-to-jump on mobile (#4512). */}
            <SearchableSelect
              value={filters.from_node !== undefined ? String(filters.from_node) : ''}
              onChange={val => setFilters({ ...filters, from_node: val ? parseInt(val) : undefined })}
              options={fromNodeOptions}
              emptyLabel={t('packet_monitor.filter.all_nodes')}
              placeholder={t('packet_monitor.filter.search_nodes', 'Search nodes…')}
              title={t('packet_monitor.filter.from_node_tooltip')}
              ariaLabel={t('packet_monitor.filter.from_node_tooltip')}
              noMatchesText={t('packet_monitor.filter.no_matches', 'No matches')}
              moreMatchesText={n => t('packet_monitor.filter.more_matches', {
                count: n,
                defaultValue: '…and {{count}} more — keep typing to narrow',
              })}
            />

            <SearchableSelect
              value={filters.relay_node !== undefined ? String(filters.relay_node) : ''}
              onChange={val => setFilters({
                ...filters,
                relay_node: val === '' ? undefined : val === 'unknown' ? 'unknown' : parseInt(val),
              })}
              options={relayFilterOptions}
              emptyLabel={t('packet_monitor.filter.all_last_hops')}
              placeholder={t('packet_monitor.filter.search_last_hops', 'Search last hops…')}
              title={t('packet_monitor.filter.last_hop_tooltip')}
              ariaLabel={t('packet_monitor.filter.last_hop_tooltip')}
              noMatchesText={t('packet_monitor.filter.no_matches', 'No matches')}
              moreMatchesText={n => t('packet_monitor.filter.more_matches', {
                count: n,
                defaultValue: '…and {{count}} more — keep typing to narrow',
              })}
            />

            <label
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
              title={t('packet_monitor.filter.hide_own_tooltip')}
            >
              <input
                type="checkbox"
                checked={hideOwnPackets}
                onChange={e => setHideOwnPackets(e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('packet_monitor.filter.hide_own')}</span>
            </label>

            <button onClick={() => { setFilters({}); setTimeWindow('all'); }} className="clear-filters-btn">
              {t('packet_monitor.filter.clear')}
            </button>
          </div>
        )}

        <div className="packet-table-container" ref={parentRef}>
          {rateLimitError && (
            <div
              className="rate-limit-warning"
              style={{
                padding: '1rem',
                margin: '1rem',
                backgroundColor: 'var(--warning-bg, #fff3cd)',
                color: 'var(--warning-text, #856404)',
                borderRadius: '4px',
                border: '1px solid var(--warning-border, #ffeaa7)',
              }}
            >
              <UiIcon name="alert" size={16} /> {t('packet_monitor.rate_limit_warning')}
            </div>
          )}
          {loading ? (
            <div className="loading">{t('packet_monitor.loading')}</div>
          ) : packets.length === 0 ? (
            <div className="no-packets">{t('packet_monitor.no_packets')}</div>
          ) : (
            <div style={{ width: '100%' }}>
              <table className="packet-table packet-table-fixed">
                <colgroup>
                  <col style={{ width: '60px' }} />   {/* # */}
                  <col style={{ width: '35px' }} />   {/* Dir */}
                  <col style={{ width: '45px' }} />   {/* Via */}
                  <col style={{ width: '55px' }} />   {/* Date */}
                  <col style={{ width: '110px' }} />  {/* Time */}
                  <col style={{ width: '140px' }} />  {/* From */}
                  <col style={{ width: '140px' }} />  {/* To */}
                  <col style={{ width: '120px' }} />  {/* Type */}
                  <col style={{ width: '110px' }} />  {/* Slot */}
                  <col style={{ width: '60px' }} />   {/* SNR */}
                  <col style={{ width: '60px' }} />   {/* RSSI */}
                  <col style={{ width: '60px' }} />   {/* Hops */}
                  <col style={{ width: '80px' }} />   {/* Last Hop */}
                  <col style={{ width: '60px' }} />   {/* Size */}
                  <col style={{ minWidth: '200px' }} /> {/* Content */}
                </colgroup>
                <thead>
                  <tr>
                    <th style={{ width: '60px' }}>#</th>
                    <th style={{ width: '35px' }}>{t('packet_monitor.column.dir')}</th>
                    <th style={{ width: '45px' }}>{t('packet_monitor.column.via')}</th>
                    <th style={{ width: '55px' }}>{t('packet_monitor.column.date')}</th>
                    <th style={{ width: '110px' }}>{t('packet_monitor.column.time')}</th>
                    <th style={{ width: '140px' }}>{t('packet_monitor.column.from')}</th>
                    <th style={{ width: '140px' }}>{t('packet_monitor.column.to')}</th>
                    <th style={{ width: '120px' }}>{t('packet_monitor.column.type')}</th>
                    <th style={{ width: '110px' }}>{t('packet_monitor.column.slot')}</th>
                    <th style={{ width: '60px' }}>{t('packet_monitor.column.snr')}</th>
                    <th style={{ width: '60px' }}>{t('packet_monitor.column.rssi')}</th>
                    <th style={{ width: '60px' }}>{t('packet_monitor.column.hops')}</th>
                    <th style={{ width: '80px' }}>{t('packet_monitor.column.last_hop')}</th>
                    <th style={{ width: '60px' }}>{t('packet_monitor.column.size')}</th>
                    <th style={{ minWidth: '200px' }}>{t('packet_monitor.column.content')}</th>
                  </tr>
                </thead>
              </table>
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                <table className="packet-table packet-table-fixed">
                  <colgroup>
                    <col style={{ width: '60px' }} />
                    <col style={{ width: '35px' }} />
                    <col style={{ width: '45px' }} />
                    {/* Date col was missing here while the header colgroup and the
                        row cells both have it, shifting every body column by one
                        (flagged in #4209 review; pre-existing). */}
                    <col style={{ width: '55px' }} />
                    <col style={{ width: '110px' }} />
                    <col style={{ width: '140px' }} />
                    <col style={{ width: '140px' }} />
                    <col style={{ width: '120px' }} />
                    <col style={{ width: '110px' }} />
                    <col style={{ width: '60px' }} />
                    <col style={{ width: '60px' }} />
                    <col style={{ width: '60px' }} />
                    <col style={{ width: '80px' }} />
                    <col style={{ width: '60px' }} />
                    <col style={{ minWidth: '200px' }} />
                  </colgroup>
                  <tbody>
                    {rowVirtualizer.getVirtualItems().map(virtualRow => {
                      const isLoaderRow = virtualRow.index > packets.length - 1;
                      const packet = packets[virtualRow.index];

                      if (isLoaderRow) {
                        return (
                          <tr
                            key="loader"
                            onClick={() => loadMore()}
                            style={{
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              width: '100%',
                              height: `${virtualRow.size}px`,
                              transform: `translateY(${virtualRow.start}px)`,
                              display: 'table',
                              tableLayout: 'fixed',
                              cursor: 'pointer',
                            }}
                          >
                            <td colSpan={14} style={{ textAlign: 'center', color: 'var(--color-accent)' }}>
                              {loadingMore ? t('packet_monitor.loading_more') : t('packet_monitor.load_more_click', 'Click to load more packets...')}
                            </td>
                          </tr>
                        );
                      }

                      const hops = calculateHops(packet);
                      return (
                        <tr
                          key={packet.id}
                          onClick={() => setSelectedPacket(packet)}
                          className={`${selectedPacket?.id === packet.id ? 'selected' : ''}${packet.spoof_suspected ? ' spoofed-row' : ''}`}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: `${virtualRow.size}px`,
                            transform: `translateY(${virtualRow.start}px)`,
                            display: 'table',
                            tableLayout: 'fixed',
                          }}
                        >
                          <td className="packet-number" style={{ width: '60px', textAlign: 'right' }}>
                            {virtualRow.index + 1}
                          </td>
                          <td
                            className={`direction ${packet.direction === 'tx' ? 'direction-tx' : 'direction-rx'}${packet.spoof_suspected ? ' spoofed' : ''}`}
                            style={{ width: '35px' }}
                            title={packet.spoof_suspected
                              ? t('packet_monitor.spoof_suspected', 'Possible impersonation: claims your node id but arrived over RF')
                              : (packet.direction === 'tx' ? t('packet_monitor.direction_tx') : t('packet_monitor.direction_rx'))}
                          >
                            {packet.spoof_suspected ? <UiIcon name="alert" size={15} /> : (packet.direction === 'tx' ? 'TX' : 'RX')}
                          </td>
                          <td
                            className={`transport-mechanism transport-${packet.transport_mechanism ?? 'unknown'}`}
                            style={{ width: '45px' }}
                            title={getTransportMechanismName(packet.transport_mechanism).full}
                          >
                            {getTransportMechanismName(packet.transport_mechanism).short}
                          </td>
                          <td
                            className="date"
                            style={{ width: '55px' }}
                          >
                            {formatDateColumn(packet.timestamp)}
                          </td>
                          <td
                            className="timestamp"
                            style={{ width: '110px' }}
                            title={formatDateTime(new Date(toMs(packet.timestamp)), timeFormat, dateFormat)}
                          >
                            {formatTimestamp(packet.timestamp)}
                          </td>
                          <td
                            className="from-node"
                            style={{ width: '140px' }}
                            title={packet.from_node_longName || packet.from_node_id || ''}
                          >
                            {packet.from_node_id && onNodeClick ? (
                              <span className="node-id-link" onClick={e => handleNodeClick(packet.from_node_id!, e)}>
                                {truncateLongName(packet.from_node_longName) || packet.from_node_id}
                              </span>
                            ) : (
                              truncateLongName(packet.from_node_longName) || packet.from_node_id || packet.from_node
                            )}
                          </td>
                          <td
                            className="to-node"
                            style={{ width: '140px' }}
                            title={packet.to_node_longName || packet.to_node_id || ''}
                          >
                            {packet.to_node_id === '!ffffffff' ? (
                              t('packet_monitor.broadcast')
                            ) : packet.to_node_id && onNodeClick ? (
                              <span className="node-id-link" onClick={e => handleNodeClick(packet.to_node_id!, e)}>
                                {truncateLongName(packet.to_node_longName) || packet.to_node_id}
                              </span>
                            ) : (
                              truncateLongName(packet.to_node_longName) || packet.to_node_id || packet.to_node || t('common.na')
                            )}
                          </td>
                          <td
                            className="portnum"
                            style={{ width: '120px', color: getPortnumColor(packet.portnum) }}
                            title={packet.portnum_name || ''}
                          >
                            {packet.portnum_name || packet.portnum}
                            {/* Firmware 2.8 XEdDSA: device verified the packet's signature (#3923) */}
                            {packet.xeddsa_signed && (
                              <span
                                className="xeddsa-shield"
                                title={t('packet_monitor.xeddsa_signed', 'Signed packet: XEdDSA signature verified by the device (firmware 2.8+)')}
                              >
                                {' '}<UiIcon name="securityCheck" size={14} />
                              </span>
                            )}
                            {/* Data.bitfield bit 2: sender flagged it as an automation send (#6449) */}
                            {packet.is_automation && (
                              <span
                                className="automation-badge"
                                title={t('packet_monitor.is_automation', 'Automation packet: the sender flagged it as sent by a bot or script')}
                                aria-label={t('packet_monitor.is_automation', 'Automation packet: the sender flagged it as sent by a bot or script')}
                                role="img"
                              >
                                {' '}<UiIcon name="bot" size={14} />
                              </span>
                            )}
                          </td>
                          <td className="channel" style={{ width: '110px' }} title={packet.encrypted && packet.channel !== undefined && packet.channel > 7 ? `Encrypted channel (hash: ${packet.channel})` : undefined}>
                            {packet.encrypted && packet.channel !== undefined && packet.channel > 7 ? `?? (ch: ${packet.channel})` : (packet.channel ?? t('common.na'))}
                          </td>
                          <td className="snr" style={{ width: '60px' }}>
                            {packet.snr !== null && packet.snr !== undefined ? `${packet.snr.toFixed(1)}` : t('common.na')}
                          </td>
                          <td className="rssi" style={{ width: '60px' }}>
                            {packet.rssi !== null && packet.rssi !== undefined ? `${packet.rssi.toFixed(0)}` : t('common.na')}
                          </td>
                          <td className="hops" style={{ width: '60px' }}>
                            {hops !== null ? (
                              packet.relay_node !== undefined && packet.relay_node !== null ? (
                                <span
                                  className="hops-link"
                                  onClick={(e) => handleRelayClick(packet, e)}
                                  title={t('packet_monitor.click_for_relay')}
                                >
                                  {hops}/{packet.hop_start}
                                </span>
                              ) : (
                                <>{hops}/{packet.hop_start}</>
                              )
                            ) : (
                              t('common.na')
                            )}
                          </td>
                          <td className="last-hop" style={{ width: '80px' }}>
                            {(() => {
                              if (hops === 0) {
                                // Direct packet (0 hops)
                                return t('packet_monitor.direct');
                              } else if (hops !== null && hops > 0) {
                                // Relayed packet - show most likely relay name
                                const relayName = getMostLikelyRelayName(packet.relay_node, packet.rssi);
                                const isEstimate = packet.relay_node === 0 || packet.relay_node === undefined || packet.relay_node === null;
                                return (
                                  <span
                                    className={`relay-link ${isEstimate ? 'estimated' : ''}`}
                                    onClick={(e) => handleRelayClick(packet, e)}
                                    title={isEstimate ? t('packet_monitor.estimated_relay') : t('packet_monitor.click_for_relay')}
                                  >
                                    {relayName || '?'}
                                  </span>
                                );
                              } else {
                                return t('common.na');
                              }
                            })()}
                          </td>
                          <td className="size" style={{ width: '60px' }}>
                            {packet.payload_size ?? t('common.na')}
                          </td>
                          <td className="content" style={{ minWidth: '200px' }}>
                            {packet.encrypted ? (
                              <span className="encrypted-indicator"><UiIcon name="encrypted" size={14} /> {t('packet_monitor.encrypted')}</span>
                            ) : (
                              <span className="content-preview">
                                {packet.decrypted_by === 'server' && (
                                  <span
                                    className="decryption-indicator server"
                                    title={t('packet_monitor.decrypted_by_server')}
                                    style={{
                                      marginRight: '0.25rem',
                                      color: 'var(--color-accent)',
                                      cursor: 'help'
                                    }}
                                  >
                                    <UiIcon name="key" size={14} />
                                  </span>
                                )}
                                {packet.decrypted_by === 'node' && (
                                  <span
                                    className="decryption-indicator node"
                                    title={t('packet_monitor.decrypted_by_node')}
                                    style={{
                                      marginRight: '0.25rem',
                                      color: 'var(--color-success)',
                                      cursor: 'help'
                                    }}
                                  >
                                    <UiIcon name="unlock" size={14} />
                                  </span>
                                )}
                                {packet.payload_preview || t('packet_monitor.no_preview')}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
      {/* Render modal as a portal to document.body to avoid overflow:hidden issues */}
      {selectedPacket &&
        createPortal(
          <div className="packet-detail-modal" onClick={() => setSelectedPacket(null)}>
            <div className="packet-detail-content" onClick={e => e.stopPropagation()}>
              <div className="packet-detail-header">
                <h4>{t('packet_monitor.details_title')}</h4>
                <button className="close-btn" onClick={() => setSelectedPacket(null)} aria-label={t('common.close')}>
                  ×
                </button>
              </div>
              <div className="packet-detail-body">
                {(() => {
                  // Parse metadata if available
                  let parsedMetadata: Record<string, unknown> | null = null;
                  if (selectedPacket.metadata) {
                    try {
                      parsedMetadata = JSON.parse(selectedPacket.metadata);
                    } catch (e) {
                      // Ignore parse errors
                    }
                  }

                  // Build display object with packet fields and expanded metadata
                  const displayData: Record<string, unknown> = {
                    id: selectedPacket.id,
                    packet_id: selectedPacket.packet_id,
                    timestamp: selectedPacket.timestamp,
                    from_node: selectedPacket.from_node,
                    from_node_id: selectedPacket.from_node_id,
                    from_node_longName: selectedPacket.from_node_longName,
                    to_node: selectedPacket.to_node,
                    to_node_id: selectedPacket.to_node_id,
                    to_node_longName: selectedPacket.to_node_longName,
                    channel: selectedPacket.channel,
                    portnum: selectedPacket.portnum,
                    portnum_name: selectedPacket.portnum_name,
                    encrypted: selectedPacket.encrypted,
                    decrypted_by: selectedPacket.decrypted_by,
                    decrypted_channel_id: selectedPacket.decrypted_channel_id,
                    snr: selectedPacket.snr,
                    rssi: selectedPacket.rssi,
                    hop_limit: selectedPacket.hop_limit,
                    hop_start: selectedPacket.hop_start,
                    relay_node: selectedPacket.relay_node,
                    payload_size: selectedPacket.payload_size,
                    want_ack: selectedPacket.want_ack,
                    priority: selectedPacket.priority,
                    // Firmware 2.8 XEdDSA signature flag (#3923); shown only
                    // when known (pre-2.8 packets have no value either way).
                    ...(selectedPacket.xeddsa_signed != null
                      ? { xeddsa_signed: selectedPacket.xeddsa_signed }
                      : {}),
                    // is_automation bit (#6449); shown only when the bitfield
                    // was present on the wire.
                    ...(selectedPacket.is_automation != null
                      ? { is_automation: selectedPacket.is_automation }
                      : {}),
                    payload_preview: selectedPacket.payload_preview,
                  };

                  // Add metadata fields (decoded_payload, rx_time, via_mqtt, etc.)
                  if (parsedMetadata) {
                     
                    const { decoded_payload, ...otherMetadata } = parsedMetadata as Record<string, unknown>;
                    // Add other metadata fields
                    Object.assign(displayData, otherMetadata);
                    // Ack proof verdict (#5279): stored as the enum number;
                    // show its name alongside so the row reads on its own.
                    if (displayData.ack_proof_status !== undefined) {
                      displayData.ack_proof_status =
                        formatAckProofStatus(displayData.ack_proof_status) ?? displayData.ack_proof_status;
                    }
                    // Add decoded payload last so it appears at the bottom
                    if (decoded_payload) {
                      displayData.decoded_payload = decoded_payload;
                    }
                  }

                  // Remove undefined values for cleaner display
                  const cleanedData = Object.fromEntries(
                    Object.entries(displayData).filter(([, v]) => v !== undefined && v !== null)
                  );

                  // Format field names for display (snake_case → Title Case)
                  const formatLabel = (key: string) => key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

                  return (
                    <div className="packet-detail-fields">
                      {Object.entries(cleanedData).map(([key, value]) => {
                        // Show decoded_payload and complex objects as formatted JSON
                        if (typeof value === 'object' && value !== null) {
                          return (
                            <div key={key} className="detail-row detail-row-full">
                              <span className="detail-label">{formatLabel(key)}</span>
                              <pre className="detail-value-json">{JSON.stringify(value, null, 2)}</pre>
                            </div>
                          );
                        }
                        return (
                          <div key={key} className="detail-row">
                            <span className="detail-label">{formatLabel(key)}</span>
                            <span className="detail-value">{String(value)}</span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>,
          document.body
        )}
      {/* Relay node modal */}
      {relayModalOpen && selectedRelayNode !== null && (
        <RelayNodeModal
          isOpen={relayModalOpen}
          onClose={() => {
            setRelayModalOpen(false);
            setSelectedRelayNode(null);
          }}
          relayNode={selectedRelayNode}
          rxTime={selectedRxTime}
          nodes={mappedNodes}
          messageRssi={selectedMessageRssi}
          onNodeClick={(nodeId) => {
            setRelayModalOpen(false);
            setSelectedRelayNode(null);
            if (onNodeClick) {
              onNodeClick(nodeId);
            }
          }}
        />
      )}
    </>
  );
};

export default PacketMonitorPanel;
