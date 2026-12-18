/**
 * Unified Packet Monitor Page
 *
 * Cross-source RF packet monitor (issue #3252). Replicates the single-source
 * Packet Monitor but merges packets from every source the user can read, tagged
 * with a colored Source badge. NO dedup — a packet heard by N sources shows as N
 * rows (one per receiving radio). Combines three views in one pane:
 *   - live virtualized packet stream (+ source/type filters)
 *   - distribution charts (by source / by device / by type)
 *   - packets-by-type breakdown
 *
 * Renders inside sharedProviders (Csrf/Auth/WebSocket) + the root
 * QueryClientProvider, but OUTSIDE SettingsProvider — so time/date prefs are read
 * straight from localStorage (same keys SettingsContext persists).
 */
import { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useShellEmbedded } from '../contexts/ShellContext';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { Filter, BarChart3, Pause, Play, Circle, Square } from 'lucide-react';
import { useInfiniteVirtualRows } from '../hooks/useInfiniteVirtualRows';
import { MESHCORE_PAYLOAD_TYPES, MESHCORE_ROUTE_TYPES } from '../utils/meshcorePacketDecode';
import { PacketLog, CrossSourcePacketFilter } from '../types/packet';
import PacketStatsChart from '../components/PacketStatsChart';
import {
  getTransportMechanismName,
  getPortnumColor,
  formatPacketDateColumn,
  formatPacketTimestamp,
} from '../utils/packetFormat';
import { getSourceColor } from '../utils/sourceColors';
import '../components/PacketMonitorPanel.css';
import './UnifiedPacketMonitorPage.css';
import { UiIcon } from '../components/icons';
import CrossSourcePacketTag from '../components/CrossSource/CrossSourcePacketTag';
import { RANGE_OPTIONS, useUnifiedPacketMonitor } from './useUnifiedPacketMonitor';
import WorkspaceBanner from '../components/WorkspaceBanner/WorkspaceBanner';

const ROW_HEIGHT = 36;

export default function UnifiedPacketMonitorPage() {
  const navigate = useNavigate();
  // Inside the Workspace shell (#6365) the shell owns the back navigation.
  const embedded = useShellEmbedded();
  const { t } = useTranslation();

  const {
    timeFormat, dateFormat, canView, canWriteSettings, filters, setFilters, updateFilter, showFilters, setShowFilters,
    showCharts, setShowCharts, paused, setPaused, rangeHours, setRangeHours, captureEnabled, togglingCapture,
    handleToggleCapture, packets, sources, loading, loadingMore, hasMore, rateLimitError, loadMore, sourceIds,
    bySourceData, byDeviceData, byTypeData, distTotal, hasMeshCoreSource, meshcoreFilterActive, meshtasticFilterActive,
  } = useUnifiedPacketMonitor();
  const [selectedPacket, setSelectedPacket] = useState<PacketLog | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);

  // ── Virtual scrolling + infinite load ────────────────────────────────────
  const rowVirtualizer = useInfiniteVirtualRows({
    count: packets.length,
    hasMore,
    loadingMore,
    loadMore,
    estimateSize: ROW_HEIGHT,
    getScrollElement: () => parentRef.current,
  });
  const virtualItems = rowVirtualizer.getVirtualItems();

  const calculateHops = (p: PacketLog): number | null =>
    p.hop_start !== undefined && p.hop_limit !== undefined ? p.hop_start - p.hop_limit : null;

  if (!canView) {
    return (
      <div className="unified-packets-page">
        <WorkspaceBanner inline />
        <div className="unified-packets-header">
          {!embedded && (
            <button className="unified-packets-back" onClick={() => navigate('/', { state: { showList: true } })}>
              {t('unified.back_to_sources')}
            </button>
          )}
          <h1>{t('unified.packets.title', 'Unified Packet Monitor')}</h1>
        </div>
        <div className="packet-monitor-no-permission">
          <p>{t('packet_monitor.no_permission_read')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="unified-packets-page">
      <WorkspaceBanner inline />
      <div className="unified-packets-header">
        {!embedded && (
          <button className="unified-packets-back" onClick={() => navigate('/', { state: { showList: true } })}>
            {t('unified.back_to_sources')}
          </button>
        )}
        <div className="unified-packets-title">
          <h1>{t('unified.packets.title', 'Unified Packet Monitor')}</h1>
          <p>{t('unified.packets.subtitle', 'Live packet stream across all sources')}</p>
        </div>
        <div className="unified-packets-count" title={t('unified.packets.count', { shown: packets.length })}>
          {t('unified.packets.count', { shown: packets.length })}
        </div>
        <div className="unified-packets-controls">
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
            className={`control-btn${paused ? '' : ' active'}`}
            onClick={() => setPaused((p) => !p)}
            title={paused ? t('packet_monitor.resume_autoscroll') : t('packet_monitor.pause_autoscroll')}
            aria-label={paused ? t('packet_monitor.resume_autoscroll') : t('packet_monitor.pause_autoscroll')}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
          <button
            className={`control-btn${showCharts ? ' active' : ''}`}
            onClick={() => setShowCharts((s) => !s)}
            title={t('unified.packets.toggle_charts', 'Toggle charts')}
            aria-label={t('unified.packets.toggle_charts', 'Toggle charts')}
          >
            <BarChart3 size={14} />
          </button>
          <button
            className={`control-btn${showFilters ? ' active' : ''}`}
            onClick={() => setShowFilters((s) => !s)}
            title={t('packet_monitor.toggle_filters')}
            aria-label={t('packet_monitor.toggle_filters')}
          >
            <Filter size={14} />
          </button>
        </div>
      </div>

      {showFilters && (
        <div className="packet-filters unified-packets-filters">
          <select
            value={filters.sourceId ?? ''}
            onChange={(e) => updateFilter('sourceId', e.target.value || undefined)}
            aria-label={t('unified.packets.filter_source', 'Filter by source')}
          >
            <option value="">{t('unified.telemetry.all_sources', 'All sources')}</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>

          <select
            value={filters.portnum ?? ''}
            onChange={(e) => updateFilter('portnum', e.target.value ? parseInt(e.target.value, 10) : undefined)}
            aria-label={t('unified.packets.filter_portnum', 'Meshtastic type')}
          >
            <option value="">{t('packet_monitor.filter.all_types')}</option>
            <option value="1">TEXT_MESSAGE</option>
            <option value="3">POSITION</option>
            <option value="4">NODEINFO</option>
            <option value="5">ROUTING</option>
            <option value="6">ADMIN</option>
            <option value="67">TELEMETRY</option>
            <option value="70">TRACEROUTE</option>
            <option value="71">NEIGHBORINFO</option>
          </select>

          {hasMeshCoreSource && (
            <>
              <select
                value={filters.payload_type ?? ''}
                onChange={(e) => updateFilter('payload_type', e.target.value ? parseInt(e.target.value, 10) : undefined)}
                aria-label={t('unified.packets.filter_payload_type', 'MeshCore payload type')}
                title={t('unified.packets.meshcore_filter_hint', 'MeshCore filters hide Meshtastic packets, and Meshtastic type filters hide MeshCore packets.')}
              >
                <option value="">{t('unified.packets.all_payload_types', 'All MeshCore payloads')}</option>
                {MESHCORE_PAYLOAD_TYPES.map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </select>
              <select
                value={filters.route_type ?? ''}
                onChange={(e) => updateFilter('route_type', e.target.value ? parseInt(e.target.value, 10) : undefined)}
                aria-label={t('unified.packets.filter_route_type', 'MeshCore route type')}
                title={t('unified.packets.meshcore_filter_hint', 'MeshCore filters hide Meshtastic packets, and Meshtastic type filters hide MeshCore packets.')}
              >
                <option value="">{t('unified.packets.all_route_types', 'All MeshCore routes')}</option>
                {MESHCORE_ROUTE_TYPES.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
              {meshcoreFilterActive && meshtasticFilterActive && (
                <span className="unified-packets-filter-hint" role="status">
                  {t('unified.packets.meshcore_filter_conflict', 'A MeshCore filter and a Meshtastic type filter together match nothing.')}
                </span>
              )}
            </>
          )}

          <select
            value={filters.encrypted !== undefined ? (filters.encrypted ? 'true' : 'false') : ''}
            onChange={(e) => updateFilter('encrypted', e.target.value ? e.target.value === 'true' : undefined)}
          >
            <option value="">{t('packet_monitor.filter.all_packets')}</option>
            <option value="true">{t('packet_monitor.filter.encrypted_only')}</option>
            <option value="false">{t('packet_monitor.filter.decoded_only')}</option>
          </select>

          <select
            value={filters.transport_mechanism ?? ''}
            onChange={(e) => updateFilter('transport_mechanism', e.target.value !== '' ? parseInt(e.target.value, 10) : undefined)}
            title={t('packet_monitor.filter.transport_tooltip')}
          >
            <option value="">{t('packet_monitor.filter.all_transports')}</option>
            <option value="1">{t('packet_monitor.filter.transport_lora')}</option>
            <option value="6">{t('packet_monitor.filter.transport_udp')}</option>
            <option value="5">{t('packet_monitor.filter.transport_mqtt')}</option>
            <option value="7">{t('packet_monitor.filter.transport_api')}</option>
            <option value="0">{t('packet_monitor.filter.transport_internal')}</option>
          </select>

          {sources.length > 1 && (
            <select
              value={filters.crossSource ?? ''}
              onChange={(e) => updateFilter('crossSource', (e.target.value || undefined) as CrossSourcePacketFilter | undefined)}
              aria-label={t('cross_source.filter_label', 'Cross-source')}
              title={t(
                'cross_source.filter_tooltip',
                'Packets another of your sources sent, or likely relayed (inferred from the relay byte), as heard by this source',
              )}
            >
              <option value="">{t('cross_source.filter_all', 'All packets')}</option>
              <option value="any">{t('cross_source.filter_any', 'From or relayed by our sources')}</option>
              <option value="origin">{t('cross_source.filter_origin', 'Sent by our sources')}</option>
              <option value="relay">{t('cross_source.filter_relay', 'Likely relayed by our sources')}</option>
            </select>
          )}

          <button onClick={() => setFilters({})} className="clear-filters-btn">
            {t('packet_monitor.filter.clear')}
          </button>
        </div>
      )}

      {showCharts && (
        <div className="unified-packets-charts">
          <div className="unified-packets-charts__range unified-btn-group">
            {RANGE_OPTIONS.map((r) => (
              <button key={r} className={rangeHours === r ? 'active' : ''} onClick={() => setRangeHours(r)}>
                {r === 0 ? t('unified.packets.range_all', 'All') : r === 1 ? '1h' : '24h'}
              </button>
            ))}
          </div>
          <div className="unified-packets-charts__grid">
            <PacketStatsChart bare stacked chartId="unified-by-source" title={t('unified.packets.by_source', 'By Source')} data={bySourceData} total={distTotal} />
            <PacketStatsChart bare stacked chartId="unified-by-device" title={t('unified.packets.by_device', 'By Device')} data={byDeviceData} total={distTotal} />
            <PacketStatsChart bare stacked chartId="unified-by-type" title={t('unified.packets.by_type', 'By Type')} data={byTypeData} total={distTotal} />
          </div>
        </div>
      )}

      <div className="packet-table-container unified-packets-table" ref={parentRef}>
        {rateLimitError && (
          <div className="rate-limit-warning" style={{ padding: '1rem', margin: '1rem' }}>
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
                <col style={{ width: '50px' }} />
                <col style={{ width: '200px' }} />
                <col style={{ width: '35px' }} />
                <col style={{ width: '45px' }} />
                <col style={{ width: '55px' }} />
                <col style={{ width: '110px' }} />
                <col style={{ width: '140px' }} />
                <col style={{ width: '140px' }} />
                <col style={{ width: '120px' }} />
                <col style={{ width: '70px' }} />
                <col style={{ width: '60px' }} />
                <col style={{ width: '60px' }} />
                <col style={{ width: '60px' }} />
                <col style={{ width: '60px' }} />
                <col style={{ minWidth: '200px' }} />
              </colgroup>
              <thead>
                <tr>
                  <th style={{ width: '50px' }}>#</th>
                  <th style={{ width: '200px' }}>{t('unified.packets.column_source', 'Source')}</th>
                  <th style={{ width: '35px' }}>{t('packet_monitor.column.dir')}</th>
                  <th style={{ width: '45px' }}>{t('packet_monitor.column.via')}</th>
                  <th style={{ width: '55px' }}>{t('packet_monitor.column.date')}</th>
                  <th style={{ width: '110px' }}>{t('packet_monitor.column.time')}</th>
                  <th style={{ width: '140px' }}>{t('packet_monitor.column.from')}</th>
                  <th style={{ width: '140px' }}>{t('packet_monitor.column.to')}</th>
                  <th style={{ width: '120px' }}>{t('packet_monitor.column.type')}</th>
                  <th style={{ width: '70px' }}>{t('packet_monitor.column.slot')}</th>
                  <th style={{ width: '60px' }}>{t('packet_monitor.column.snr')}</th>
                  <th style={{ width: '60px' }}>{t('packet_monitor.column.rssi')}</th>
                  <th style={{ width: '60px' }}>{t('packet_monitor.column.hops')}</th>
                  <th style={{ width: '60px' }}>{t('packet_monitor.column.size')}</th>
                  <th style={{ minWidth: '200px' }}>{t('packet_monitor.column.content')}</th>
                </tr>
              </thead>
            </table>
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
              <table className="packet-table packet-table-fixed">
                <colgroup>
                  <col style={{ width: '50px' }} />
                  <col style={{ width: '200px' }} />
                  <col style={{ width: '35px' }} />
                  <col style={{ width: '45px' }} />
                  <col style={{ width: '55px' }} />
                  <col style={{ width: '110px' }} />
                  <col style={{ width: '140px' }} />
                  <col style={{ width: '140px' }} />
                  <col style={{ width: '120px' }} />
                  <col style={{ width: '70px' }} />
                  <col style={{ width: '60px' }} />
                  <col style={{ width: '60px' }} />
                  <col style={{ width: '60px' }} />
                  <col style={{ width: '60px' }} />
                  <col style={{ minWidth: '200px' }} />
                </colgroup>
                <tbody>
                  {virtualItems.map((virtualRow) => {
                    const isLoaderRow = virtualRow.index > packets.length - 1;
                    const packet = packets[virtualRow.index];

                    if (isLoaderRow) {
                      return (
                        <tr
                          key="loader"
                          onClick={() => loadMore()}
                          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: `${virtualRow.size}px`, transform: `translateY(${virtualRow.start}px)`, display: 'table', tableLayout: 'fixed', cursor: 'pointer' }}
                        >
                          <td colSpan={15} style={{ textAlign: 'center', color: 'var(--color-accent)' }}>
                            {loadingMore ? t('packet_monitor.loading_more') : t('packet_monitor.load_more_click', 'Click to load more packets...')}
                          </td>
                        </tr>
                      );
                    }

                    const hops = calculateHops(packet);
                    const srcColor = packet.sourceId ? getSourceColor(packet.sourceId, sourceIds) : 'var(--text-secondary)';
                    return (
                      <tr
                        key={`${packet.sourceId}_${packet.id}`}
                        onClick={() => setSelectedPacket(packet)}
                        className={selectedPacket?.id === packet.id && selectedPacket?.sourceId === packet.sourceId ? 'selected' : ''}
                        style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: `${virtualRow.size}px`, transform: `translateY(${virtualRow.start}px)`, display: 'table', tableLayout: 'fixed' }}
                      >
                        <td className="packet-number" style={{ width: '50px', textAlign: 'right' }}>{virtualRow.index + 1}</td>
                        <td className="unified-packets-source-cell" style={{ width: '200px' }} title={packet.sourceName}>
                          <span
                            className="unified-packets-source-badge"
                            style={{ background: `color-mix(in srgb, ${srcColor} 18%, transparent)`, color: srcColor, border: `1px solid color-mix(in srgb, ${srcColor} 38%, transparent)` }}
                          >
                            {packet.sourceName}
                          </span>
                          <CrossSourcePacketTag packet={packet} />
                        </td>
                        <td className={`direction ${packet.direction === 'tx' ? 'direction-tx' : 'direction-rx'}`} style={{ width: '35px' }} title={packet.direction === 'tx' ? t('packet_monitor.direction_tx') : t('packet_monitor.direction_rx')}>
                          {packet.direction === 'tx' ? 'TX' : 'RX'}
                        </td>
                        <td className={`transport-mechanism transport-${packet.transport_mechanism ?? 'unknown'}`} style={{ width: '45px' }} title={getTransportMechanismName(packet.transport_mechanism).full}>
                          {getTransportMechanismName(packet.transport_mechanism).short}
                        </td>
                        <td className="date" style={{ width: '55px' }}>{formatPacketDateColumn(packet.timestamp, dateFormat, t('packet_monitor.today', 'Today'))}</td>
                        <td className="timestamp" style={{ width: '110px' }}>{formatPacketTimestamp(packet.timestamp, timeFormat)}</td>
                        <td className="from-node" style={{ width: '140px' }} title={packet.from_node_longName || packet.from_node_id || ''}>
                          {packet.from_node_longName || packet.from_node_id || packet.from_node || t('common.na')}
                        </td>
                        <td className="to-node" style={{ width: '140px' }} title={packet.to_node_longName || packet.to_node_id || ''}>
                          {packet.to_node_id === '!ffffffff'
                            ? t('packet_monitor.broadcast')
                            : packet.to_node_longName || packet.to_node_id || packet.to_node || t('common.na')}
                        </td>
                        <td className="portnum" style={{ width: '120px', color: getPortnumColor(packet.portnum) }} title={packet.portnum_name || ''}>
                          {packet.portnum_name || packet.portnum}
                        </td>
                        <td className="channel" style={{ width: '70px' }}>
                          {packet.encrypted && packet.channel !== undefined && packet.channel > 7 ? `?? (${packet.channel})` : (packet.channel ?? t('common.na'))}
                        </td>
                        <td className="snr" style={{ width: '60px' }}>{packet.snr !== null && packet.snr !== undefined ? packet.snr.toFixed(1) : t('common.na')}</td>
                        <td className="rssi" style={{ width: '60px' }}>{packet.rssi !== null && packet.rssi !== undefined ? packet.rssi.toFixed(0) : t('common.na')}</td>
                        <td className="hops" style={{ width: '60px' }}>{hops !== null ? `${hops}/${packet.hop_start}` : t('common.na')}</td>
                        <td className="size" style={{ width: '60px' }}>{packet.payload_size ?? t('common.na')}</td>
                        <td className="content" style={{ minWidth: '200px' }}>
                          {packet.encrypted ? (
                            <span className="encrypted-indicator"><UiIcon name="encrypted" size={14} /> {t('packet_monitor.encrypted')}</span>
                          ) : (
                            <span className="content-preview">{packet.payload_preview || t('packet_monitor.no_preview')}</span>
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

      {selectedPacket &&
        createPortal(
          <div className="packet-detail-modal" onClick={() => setSelectedPacket(null)}>
            <div className="packet-detail-content" onClick={(e) => e.stopPropagation()}>
              <div className="packet-detail-header">
                <h4>{t('packet_monitor.details_title')}</h4>
                <button className="close-btn" onClick={() => setSelectedPacket(null)} aria-label={t('common.close')}>×</button>
              </div>
              <div className="packet-detail-body">
                <div className="packet-detail-fields">
                  {Object.entries(selectedPacket)
                    .filter(([, v]) => v !== undefined && v !== null && typeof v !== 'object')
                    .map(([key, value]) => (
                      <div key={key} className="detail-row">
                        <span className="detail-label">{key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}</span>
                        <span className="detail-value">{String(value)}</span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
