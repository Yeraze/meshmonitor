/**
 * The popup-family section registry (spec §2.2). Each section is a pure,
 * data-driven component that reads a `NodeCardModel` (+ its own props) and
 * emits the exact `.node-popup-*` markup/classes the canonical
 * `.node-popup-grid` card (nodes.css) already defines. Meshtastic vs
 * MeshCore differences are section COMPOSITION (which sections a consumer
 * renders), never branches inside a shared component.
 *
 * `IdentityItems` / `SignalItems` / `PositionItem` / `MeshCoreDetails` render
 * bare `.node-popup-item` fragments — no wrapping grid `<div>` — so a
 * consumer composes them inside its own `<div className="node-popup-grid">`,
 * matching the current markup where the grid is one contiguous block of
 * items.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import type { DeviceInfo } from '../../../types/device';
import type { DbTraceroute } from '../../../services/database';
import { formatDateTime, formatRelativeTime } from '../../../utils/datetime';
import { formatTracerouteRoute } from '../../../utils/traceroute';
import { formatPrecisionAccuracy } from '../../../utils/distance';
import { formatLocationSource } from '../../../utils/nodeHelpers';
import type { TimeFormat, DateFormat } from '../../../contexts/SettingsContext';
import { useNodeListStyle } from '../../../contexts/SettingsContext';
import { nodeColorStyle } from '../../../utils/nodeColor';
import type { NodeCardModel, NodeSourceRef, NodeGatewayRef } from './nodeCardModel';
import { useGatewayNameIndex, resolveGatewayLabel, gatewayChipText } from './gatewayLabel';
import { UiIcon, batteryIconName, type UiIconName } from '../../icons';
import { useBatteryEstimate } from '../../../hooks/useBatteryChemistry';
import { formatAircraftSummary } from '../../../utils/aircraftClassification';
import { SignFlipNotice } from '../../SignFlipNotice';
import FlightMatchLine from '../../FlightMatchLine';
import { useSource } from '../../../contexts/SourceContext';
import { hopCountLabel } from '../../../utils/hopLabel';
import { usePublicInstanceView } from '../../../hooks/usePublicInstanceView';

/* ------------------------------------------------------------------ */
/* Header                                                              */
/* ------------------------------------------------------------------ */

export interface NodeCardHeaderProps {
  model: NodeCardModel;
}

/** `.node-popup-header` + title + optional shortName badge. Byte-identical
 *  to `MapNodePopupContent`/`DashboardNodePopup`'s header markup (the
 *  canonical chrome per D3 — `NodePopup`'s `<h4>` header loses). */
export const NodeCardHeader: React.FC<NodeCardHeaderProps> = ({ model }) => {
  // #4880: tint the popup header with the node-list color when one is active.
  // Only the header is colored (not the whole popup body) so the themed detail
  // rows below stay readable. `nodeColorStyle` returns {} for monochrome / no
  // node number, leaving the original chrome untouched.
  const nodeListStyle = useNodeListStyle();
  const color = nodeColorStyle(nodeListStyle, {
    nodeNum: model.nodeNum ?? NaN,
    hopsAway: model.hops ?? undefined,
    isFavorite: model.isFavorite,
  });
  const headerStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    ...(color.background
      ? {
          background: color.background,
          color: color.text,
          padding: '4px 8px',
          borderRadius: '4px',
        }
      : {}),
  };
  return (
    <div className="node-popup-header" style={headerStyle}>
      <div
        className="node-popup-title"
        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: color.text }}
      >
        {model.longName}
      </div>
      {model.shortName && (
        <div className="node-popup-subtitle" style={{ flexShrink: 0, color: color.text }}>
          {model.shortName}
        </div>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

export interface IdentityItemsProps {
  model: NodeCardModel;
  /** DashboardNodePopup renders the node-ID item full-width; NodesTab (via
   *  the old `MapNodePopupContent`) does not. Default matches the
   *  non-full-width (NodesTab / NodePopup) behavior since it's the stricter
   *  pixel-identical requirement; Dashboard/MapAnalysis opt into full width. */
  idFullWidth?: boolean;
}

/** Node ID / role / hardware — shown by every Meshtastic consumer. */
export const IdentityItems: React.FC<IdentityItemsProps> = ({ model, idFullWidth = false }) => (
  <>
    {model.nodeId && (
      <div className={`node-popup-item${idFullWidth ? ' node-popup-item-full' : ''}`}>
        <span className="node-popup-icon"><UiIcon name="identity" /></span>
        <span className="node-popup-value">{model.nodeId}</span>
      </div>
    )}
    {model.roleName && (
      <div className="node-popup-item">
        <span className="node-popup-icon"><UiIcon name="user" /></span>
        <span className="node-popup-value">{model.roleName}</span>
      </div>
    )}
    {model.hwModelName && (
      <div className="node-popup-item node-popup-item-full">
        <span className="node-popup-icon"><UiIcon name="monitor" /></span>
        <span className="node-popup-value">{model.hwModelName}</span>
      </div>
    )}
  </>
);

/* ------------------------------------------------------------------ */
/* Signal / power                                                      */
/* ------------------------------------------------------------------ */

export interface SignalItemsProps {
  model: NodeCardModel;
  /** NodePopup (chat overlay) currently shows no hops row at all — pass
   *  `false` to preserve that; every other current renderer shows hops. */
  showHops?: boolean;
  /** Only DashboardNodePopup / (old) MapNodePopupContent show altitude. */
  showAltitude?: boolean;
  /** NodePopup special-cases battery === 101 as "Plugged In"; Dashboard
   *  (canonical) always shows the raw percentage. Off by default. */
  showPluggedIn?: boolean;
  /** R5: NodePopup renders `snr.toFixed(1)`; Dashboard renders the raw
   *  value. Pass a decimal count to round; omit to render raw (Dashboard's
   *  current, byte-identical behavior). */
  snrDecimals?: number;
  /** Distance unit for the position-accuracy readout (#4176). Coerced to
   *  'km'/'mi' for `formatPrecisionAccuracy` ('nm' falls back to metric). */
  distanceUnit?: 'km' | 'mi' | 'nm';
}

/** Battery percentage and/or voltage grid items. Voltage is set only for
 *  MeshCore (batteryMv/1000); Meshtastic models leave it unset. */
export const BatteryItem: React.FC<{ model: NodeCardModel; showPluggedIn?: boolean }> = ({
  model,
  showPluggedIn = false,
}) => {
  const { t } = useTranslation();
  const isPluggedIn = showPluggedIn && model.battery === 101;
  // #6600: a voltage-only node (MeshCore) gets a chemistry-based estimate.
  const estimate = useBatteryEstimate();
  const estimated = model.battery == null ? estimate(model.nodeId, model.voltage) : null;
  return (
    <>
      {estimated != null && (
        <div className="node-popup-item" title={t('nodes.battery_estimated', 'Estimated from voltage and battery chemistry')}>
          <span className="node-popup-icon"><UiIcon name={batteryIconName(estimated)} /></span>
          <span className="node-popup-value">~{estimated}%</span>
        </div>
      )}
      {model.battery != null && (
        <div className="node-popup-item">
          <span className="node-popup-icon"><UiIcon name={isPluggedIn ? 'batteryCharging' : batteryIconName(Math.min(model.battery, 100))} /></span>
          <span className="node-popup-value">
            {isPluggedIn ? t('node_popup.power_plugged', 'Plugged In') : `${model.battery}%`}
          </span>
        </div>
      )}
      {model.voltage != null && (
        <div className="node-popup-item">
          <span className="node-popup-icon"><UiIcon name="zap" /></span>
          <span className="node-popup-value">{model.voltage.toFixed(2)}V</span>
        </div>
      )}
    </>
  );
};

/** Hops / SNR / battery / altitude grid items. */
export const SignalItems: React.FC<SignalItemsProps> = ({
  model,
  showHops = true,
  showAltitude = false,
  showPluggedIn = false,
  snrDecimals,
  distanceUnit = 'km',
}) => {
  const { t } = useTranslation();
  const hops = model.hops;
  const hasAltitude = showAltitude && model.altitude != null;
  const showHopsRow = showHops && hops != null && hops < 999;
  // Position accuracy + location source (#4176). Hidden when unset/disabled.
  const precisionBits = model.positionPrecisionBits;
  const showPrecision = precisionBits != null && precisionBits > 0;
  const precisionUnit: 'km' | 'mi' = distanceUnit === 'mi' ? 'mi' : 'km';
  const locationSourceLabel = formatLocationSource(model.positionLocationSource);
  const { sourceId: contextSourceId } = useSource();

  return (
    <>
      {showHopsRow && hops != null && (
        <div className={`node-popup-item${!hasAltitude ? ' node-popup-item-full' : ''}`}>
          <span className="node-popup-icon"><UiIcon name="link" /></span>
          <span className="node-popup-value">
            {t('node_popup.hops', {
              count: hops,
              defaultValue: `${hops} hop${hops !== 1 ? 's' : ''}`,
            })}
          </span>
        </div>
      )}
      {model.snr != null && (
        <div className="node-popup-item">
          <span className="node-popup-icon"><UiIcon name="wifi" /></span>
          <span className="node-popup-value">
            {snrDecimals != null ? model.snr.toFixed(snrDecimals) : model.snr} dB
          </span>
        </div>
      )}
      <BatteryItem model={model} showPluggedIn={showPluggedIn} />
      {showAltitude && model.altitude != null && (
        <div className="node-popup-item">
          <span className="node-popup-icon"><UiIcon name="altitude" /></span>
          <span className="node-popup-value">{model.altitude}m</span>
        </div>
      )}
      {showAltitude && model.likelyAircraft && (
        <div className="node-popup-item node-popup-item-full">
          <span className="node-popup-icon"><UiIcon name="aircraft" /></span>
          <span className="node-popup-value">{formatAircraftSummary(model, t)}</span>
        </div>
      )}
      {/* #5374: ADS-B flight match, fetched only while this popup is open. */}
      {showAltitude && model.likelyAircraft && (
        <FlightMatchLine
          sourceId={contextSourceId ?? model.sourceId ?? model.sources?.find((src) => src.protocol === 'Meshtastic')?.sourceId ?? null}
          nodeNum={model.nodeNum}
          likelyAircraft
          variant="popup"
        />
      )}
      {/* #5364/#5365 Phase 2: age-out and fixed marks, same gate as above. */}
      {showAltitude && model.aircraftAgedOut && (
        <div className="node-popup-item node-popup-item-full" data-testid="node-popup-aircraft-aged-out">
          <span className="node-popup-icon"><UiIcon name="aircraft" /></span>
          <span className="node-popup-value">{t('node_popup.aircraft_aged_out', 'Aged out (likely aircraft)')}</span>
        </div>
      )}
      {/* #5715: a person's mark reads differently from the sweep's. */}
      {showAltitude && model.aircraftManualMark && (
        <div className="node-popup-item node-popup-item-full" data-testid="node-popup-aircraft-manual">
          <span className="node-popup-icon"><UiIcon name="aircraft" /></span>
          <span className="node-popup-value">
            {model.aircraftManualMark === 'not_aircraft'
              ? t('aircraft_mark.note_not_aircraft', 'Marked as not aircraft')
              : t('aircraft_mark.note_aircraft', 'Marked as aircraft')}
          </span>
        </div>
      )}
      {showAltitude && model.aircraftFixed && !model.aircraftManualMark && (
        <div className="node-popup-item node-popup-item-full" data-testid="node-popup-aircraft-fixed">
          <span className="node-popup-icon"><UiIcon name="aircraft" /></span>
          <span className="node-popup-value">{t('node_popup.aircraft_fixed', 'Reclassified as fixed')}</span>
        </div>
      )}
      {/* #5363: not gated on showAltitude, every popup should say it. */}
      {model.signFlipReported && (
        <SignFlipNotice
          variant="popup"
          reportedLatitude={model.signFlipReported.latitude}
          reportedLongitude={model.signFlipReported.longitude}
        />
      )}
      {showPrecision && (
        <div className="node-popup-item">
          <span className="node-popup-icon" title={t('node_popup.position_accuracy', 'Position accuracy')}><UiIcon name="target" /></span>
          <span className="node-popup-value">{formatPrecisionAccuracy(precisionBits, precisionUnit)}</span>
        </div>
      )}
      {locationSourceLabel && (
        <div className="node-popup-item">
          <span className="node-popup-icon" title={t('node_popup.location_source', 'Location source')}><UiIcon name="configuration" /></span>
          <span className="node-popup-value">{locationSourceLabel}</span>
        </div>
      )}
    </>
  );
};

/* ------------------------------------------------------------------ */
/* Position                                                            */
/* ------------------------------------------------------------------ */

export interface PositionItemProps {
  position: { lat: number; lng: number };
  /** Server rx time of the last position update, in **ms** (#4662). When set,
   *  a small "Updated {relative}" line is appended so a stale fix on an
   *  otherwise-chatty node reads at a glance. */
  positionTimestamp?: number | null;
  timeFormat?: TimeFormat;
  dateFormat?: DateFormat;
}

/** Full-width lat/lng (5-dp), Dashboard/MapAnalysis only. */
export const PositionItem: React.FC<PositionItemProps> = ({
  position,
  positionTimestamp,
  timeFormat = '24',
  dateFormat = 'MM/DD/YYYY',
}) => {
  const { t } = useTranslation();
  const publicView = usePublicInstanceView();
  return (
    <div className="node-popup-item node-popup-item-full">
      <span className="node-popup-icon"><UiIcon name="location" /></span>
      <span className="node-popup-value">
        {position.lat.toFixed(5)}, {position.lng.toFixed(5)}
        {positionTimestamp != null && (
          <span
            className="node-popup-position-updated"
            title={t('node_popup.position_updated_tooltip', 'When this node last reported its position (server receive time)')}
          >
            {' · '}
            {t('node_popup.position_updated', 'Updated {{when}}', {
              when: formatRelativeTime(positionTimestamp, timeFormat, dateFormat, false, { coarseHour: publicView.coarseTime }),
            })}
          </span>
        )}
      </span>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Last heard footer                                                   */
/* ------------------------------------------------------------------ */

export interface LastHeardFooterProps {
  /** Epoch SECONDS (matches `NodeCardModel.lastHeard`). */
  lastHeard?: number | null;
  /** #5390: epoch SECONDS (matches `NodeCardModel.firstHeard`). Shown as a
   *  second line under Last Heard when known. */
  firstHeard?: number | null;
  /** 'absolute' = NodesTab/NodePopup's `formatDateTime`; 'relative' =
   *  Dashboard/MapAnalysis's `formatRelativeTime(..., showAbsolute=true)`. */
  mode: 'absolute' | 'relative';
  timeFormat: TimeFormat;
  dateFormat: DateFormat;
}

/** `.node-popup-footer` last-heard/last-seen, shown by every consumer. */
export const LastHeardFooter: React.FC<LastHeardFooterProps> = ({
  lastHeard,
  firstHeard,
  mode,
  timeFormat,
  dateFormat,
}) => {
  const { t } = useTranslation();
  const publicView = usePublicInstanceView();
  if (lastHeard == null) return null;
  const format = (secs: number) => mode === 'relative'
    ? formatRelativeTime(secs * 1000, timeFormat, dateFormat, true, { coarseHour: publicView.coarseTime })
    : formatDateTime(new Date(secs * 1000), timeFormat, dateFormat);
  return (
    <>
      <div className="node-popup-footer">
        <span className="node-popup-icon"><UiIcon name="time" /></span>
        {format(lastHeard)}
      </div>
      {firstHeard != null && (
        <div className="node-popup-footer" data-testid="popup-first-heard">
          <span className="node-popup-icon"><UiIcon name="calendar" /></span>
          {t('node_details.first_heard', 'First Heard')}: {format(firstHeard)}
        </div>
      )}
    </>
  );
};

/* ------------------------------------------------------------------ */
/* Sources list (unified view)                                         */
/* ------------------------------------------------------------------ */

export interface SourcesListProps {
  sources?: NodeSourceRef[];
  /** Gateways that relayed this node, nested under their owning MQTT source (#6175). */
  gateways?: NodeGatewayRef[];
  nodeId?: string;
  onSourceSelect?: (source: NodeSourceRef, nodeId: string | undefined) => void;
}

/** "Seen by N sources" clickable rows, Dashboard/MapAnalysis (unified) only. */
export const SourcesList: React.FC<SourcesListProps> = ({ sources, gateways, nodeId, onSourceSelect }) => {
  const { t } = useTranslation();
  // #6386: show the gateway's short name on its chip when the viewer knows it.
  const gatewayNames = useGatewayNameIndex();
  if (!sources || sources.length === 0) return null;

  const label = t('node_popup.sources_seen_by', {
    count: sources.length,
    defaultValue: `Seen by ${sources.length} source${sources.length !== 1 ? 's' : ''}`,
  });

  // #6175: group gateway chips by their owning source so each MQTT source row
  // shows which gateway(s) relayed the node — the direct fix for "Seen by shows
  // only the broker". Newest gateway first (the merge already sorted them).
  const gatewaysBySource = new Map<string, NodeGatewayRef[]>();
  for (const g of gateways ?? []) {
    const bucket = gatewaysBySource.get(g.sourceId);
    if (bucket) bucket.push(g);
    else gatewaysBySource.set(g.sourceId, [g]);
  }

  return (
    <div className="node-popup-sources">
      <div className="node-popup-sources-title">{label}</div>
      {sources.map((s) => {
        const clickable = !!onSourceSelect;
        const sourceGateways = gatewaysBySource.get(s.sourceId) ?? [];
        return (
          <div key={s.sourceId} className="node-popup-source-group">
            <button
              type="button"
              className="node-popup-source-row node-popup-source-row-button"
              disabled={!clickable}
              onClick={clickable ? () => onSourceSelect!(s, nodeId) : undefined}
              title={clickable ? `Open Node Details for ${s.sourceName}` : undefined}
            >
              <span className={`node-popup-protocol-badge protocol-${s.protocol.toLowerCase()}`}>
                {s.protocol}
              </span>
              <span className="node-popup-source-name">{s.sourceName}</span>
            </button>
            {sourceGateways.length > 0 && (
              <div className="node-popup-gateways">
                <span className="node-popup-gateways-label">
                  {t('node_popup.gateways_via', {
                    count: sourceGateways.length,
                    defaultValue: `via ${sourceGateways.length} gateway${sourceGateways.length !== 1 ? 's' : ''}`,
                  })}
                </span>
                {sourceGateways.map((g) => {
                  const gw = resolveGatewayLabel(g.gatewayId, g.gatewayNodeNum, gatewayNames);
                  const named = gw.longName ?? gw.shortName;
                  return (
                    <span
                      key={`${g.sourceId}:${g.gatewayId}`}
                      className="node-popup-gateway-chip"
                      title={named ? `${named} (${g.gatewayId})` : g.gatewayId}
                    >
                      {gatewayChipText(gw)}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* MeshCore details                                                     */
/* ------------------------------------------------------------------ */

export interface MeshCoreDetailsProps {
  model: NodeCardModel;
}

/** Hardware literal + Key/RSSI/SNR/Path/Route grid items, MeshCore only. */
export const MeshCoreDetails: React.FC<MeshCoreDetailsProps> = ({ model }) => {
  const { t } = useTranslation();
  const mc = model.meshcore;
  if (!mc) return null;

  return (
    <>
      <div className="node-popup-item node-popup-item-full">
        <span className="node-popup-icon"><UiIcon name="monitor" /></span>
        <span className="node-popup-value">{t('node_popup.meshcore_device', 'MeshCore Device')}</span>
      </div>
      {mc.publicKey && (
        <div className="node-popup-item node-popup-item-full">
          <span className="node-popup-icon"><UiIcon name="identity" /></span>
          <span className="node-popup-value">{mc.publicKey.substring(0, 16)}…</span>
        </div>
      )}
      {mc.rssi != null && (
        <div className="node-popup-item">
          <span className="node-popup-icon"><UiIcon name="radioSignal" /></span>
          <span className="node-popup-value">{mc.rssi} dBm</span>
        </div>
      )}
      {mc.snr != null && (
        <div className="node-popup-item">
          <span className="node-popup-icon"><UiIcon name="wifi" /></span>
          <span className="node-popup-value">{mc.snr} dB</span>
        </div>
      )}
      {mc.pathLen != null && (
        <div className="node-popup-item">
          <span className="node-popup-icon"><UiIcon name="link" /></span>
          <span className="node-popup-value">{hopCountLabel(mc.pathLen)}</span>
        </div>
      )}
      <BatteryItem model={model} />
      {model.signFlipReported && (
        <SignFlipNotice
          variant="popup"
          reportedLatitude={model.signFlipReported.latitude}
          reportedLongitude={model.signFlipReported.longitude}
        />
      )}
      {mc.outPath && (
        <div className="node-popup-item node-popup-item-full">
          <span className="node-popup-icon"><UiIcon name="route" /></span>
          <span className="node-popup-value">{mc.outPath}</span>
        </div>
      )}
    </>
  );
};

/* ------------------------------------------------------------------ */
/* Traceroute body                                                     */
/* ------------------------------------------------------------------ */

export interface TracerouteBodyProps {
  recentTraceroute: DbTraceroute | null;
  nodes: DeviceInfo[];
  distanceUnit: 'km' | 'mi' | 'nm';
  /** Rendered only when both this AND a `recentTraceroute` are present
   *  (matches NodePopup's "View History" button; NodesTab passes nothing). */
  onViewHistory?: () => void;
  /** Rendered whenever provided — consumers gate on permission before
   *  passing it (NodeCard/family sections know nothing about permissions). */
  onRunTraceroute?: () => void;
  running?: boolean;
  runDisabled?: boolean;
  /** Explanatory tooltip for the run button when `runDisabled` is true (e.g. TX-disabled, epic #4294). */
  runDisabledReason?: string;
}

/** `.node-popup-traceroute` fwd/return summary + optional History/Run buttons. */
export const TracerouteBody: React.FC<TracerouteBodyProps> = ({
  recentTraceroute,
  nodes,
  distanceUnit,
  onViewHistory,
  onRunTraceroute,
  running = false,
  runDisabled = false,
  runDisabledReason,
}) => {
  const { t } = useTranslation();
  return (
    <>
      {recentTraceroute ? (
        <div className="node-popup-traceroute">
          <div className="traceroute-header">
            <strong>{t('node_popup.last_traceroute', 'Last Traceroute')}</strong>
            <span className="traceroute-age">
              ({formatRelativeTime(recentTraceroute.timestamp)})
            </span>
          </div>
          {recentTraceroute.route && recentTraceroute.route !== 'null' ? (
            <>
              <div className="traceroute-path">
                <span className="traceroute-label">{t('node_popup.forward_path', 'Forward')}:</span>
                <span className="traceroute-route">
                  {formatTracerouteRoute(
                    recentTraceroute.route,
                    recentTraceroute.snrTowards,
                    recentTraceroute.fromNodeNum,
                    recentTraceroute.toNodeNum,
                    nodes,
                    distanceUnit,
                  )}
                </span>
              </div>
              {recentTraceroute.routeBack && recentTraceroute.routeBack !== 'null' && (
                <div className="traceroute-path">
                  <span className="traceroute-label">{t('node_popup.return_path', 'Return')}:</span>
                  <span className="traceroute-route">
                    {formatTracerouteRoute(
                      recentTraceroute.routeBack,
                      recentTraceroute.snrBack,
                      recentTraceroute.toNodeNum,
                      recentTraceroute.fromNodeNum,
                      nodes,
                      distanceUnit,
                    )}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="traceroute-failed">
              {t('node_popup.traceroute_failed', 'No response received')}
            </div>
          )}
          {onViewHistory && (
            <button
              className="node-popup-btn traceroute-history-btn"
              onClick={onViewHistory}
            >
              {t('node_popup.view_traceroute_history', 'View History')}
            </button>
          )}
        </div>
      ) : (
        <div className="node-popup-no-traceroute">
          {t('node_popup.no_recent_traceroute', 'No recent traceroute data')}
        </div>
      )}

      {onRunTraceroute && (
        <button className="node-popup-btn" onClick={onRunTraceroute} disabled={runDisabled} title={runDisabledReason}>
          {running ? <span className="spinner"></span> : <UiIcon name="radioSignal" />} {t('node_popup.traceroute', 'Traceroute')}
        </button>
      )}
    </>
  );
};

/* ------------------------------------------------------------------ */
/* Actions                                                              */
/* ------------------------------------------------------------------ */

export type NodeActionKind =
  | 'more-details'
  | 'show-on-map'
  | 'copy-nodeinfo'
  | 'navigate-to-dm'
  | 'delete'
  | 'purge';

export interface NodeActionSpec {
  kind: NodeActionKind;
  onClick: () => void;
  disabled?: boolean;
}

interface ActionMeta {
  icon: UiIconName;
  key: string;
  defaultLabel: string;
  /** Which danger-tier class (if any) the button carries, matching
   *  `.popup-danger-btn` (delete) vs `.popup-danger-btn-severe` (purge). */
  danger?: 'red' | 'maroon';
}

const ACTION_META: Record<NodeActionKind, ActionMeta> = {
  'more-details': { icon: 'search', key: 'node_popup.more_details', defaultLabel: 'More Details' },
  'show-on-map': { icon: 'map', key: 'node_popup.show_on_map', defaultLabel: 'Show on Map' },
  'copy-nodeinfo': { icon: 'copy', key: 'nodes.copy_nodeinfo_title', defaultLabel: 'Copy NodeInfo' },
  // Deliberately shares `more-details`' icon and label: on a MeshCore contact
  // the DM thread IS that contact's detail view, so "More Details" is what the
  // action means to the user even though the handler navigates to the DM.
  'navigate-to-dm': { icon: 'search', key: 'node_popup.more_details', defaultLabel: 'More Details' },
  delete: { icon: 'delete', key: 'node_popup.delete_node', defaultLabel: 'Delete', danger: 'red' },
  purge: { icon: 'alert', key: 'node_popup.purge_node', defaultLabel: 'Purge from Device', danger: 'maroon' },
};

export interface NodeActionsProps {
  /** Each consumer supplies exactly its own button set — no boolean soup. */
  actions: NodeActionSpec[];
}

/**
 * One row of icon-only buttons (#5247).
 *
 * Previously these were full-width labelled buttons stacked vertically, with
 * delete/purge in a trailing block. Inside a scrolling popup body that made the
 * destructive pair the last thing on screen, so an overflowing popup clipped
 * them mid-button: a bare red sliver with no label, which is the worst possible
 * rendering for "Delete" and "Purge from Device". `NodeCard` now pins this row
 * in a footer outside the scroll box, and a single compact row is what lets it
 * sit there without eating the info area.
 *
 * Icon-only, so every button needs its label reachable another way: `title`
 * for pointer hover, `aria-label` for assistive tech. Both destructive actions
 * additionally confirm before doing anything (`window.confirm` naming the node
 * and its consequences — see `useSourceView.handleDeleteNode`), so a misclick
 * on an unlabelled icon is recoverable.
 */
export const NodeActions: React.FC<NodeActionsProps> = ({ actions }) => {
  const { t } = useTranslation();
  if (actions.length === 0) return null;

  return (
    <div
      className="node-popup-actions"
      role="toolbar"
      aria-label={t('node_popup.actions', 'Node actions')}
    >
      {actions.map((a) => {
        const meta = ACTION_META[a.kind];
        const label = t(meta.key, meta.defaultLabel);
        const dangerClass = meta.danger
          ? ` popup-danger-btn${meta.danger === 'maroon' ? ' popup-danger-btn-severe' : ''}`
          : '';
        return (
          <button
            key={a.kind}
            className={`node-popup-btn node-popup-btn--icon${dangerClass}`}
            onClick={a.onClick}
            disabled={a.disabled}
            title={label}
            aria-label={label}
          >
            <UiIcon name={meta.icon} />
          </button>
        );
      })}
    </div>
  );
};
