/**
 * WaypointsLayer — renders one Marker per waypoint per visible source.
 *
 * Pulls the source list from `useDashboardSources` (the same source the other
 * map layers use) and fetches waypoints per-source via the `useWaypoints`
 * hook. Waypoints render as a leaflet `divIcon` using each waypoint's emoji,
 * with a popup that exposes name, description, owner, source, and an expires
 * countdown.
 *
 * Relocated from `MapAnalysis/layers/WaypointsLayer.tsx` (Map Consolidation
 * epic #4047, Phase 7, WP4) — already shared by MapAnalysis and Dashboard
 * (via `PerSourceWaypoints`), just living in the wrong directory. Clean move,
 * no behavior change: `MapAnalysisContext` is still MapAnalysis-owned, so the
 * default `WaypointsLayer` export (which reads `useMapAnalysisCtx`) remains
 * MapAnalysis-only; `PerSourceWaypoints` has no such dependency and is the
 * cross-surface piece Dashboard consumes directly.
 */
import { Fragment, useMemo, type ReactNode } from 'react';
import { Circle, Marker, Popup, Rectangle } from 'react-leaflet';
import L from 'leaflet';
import {
  useDashboardSources,
} from '../../../hooks/useDashboardData';
import { useMapAnalysisCtx } from '../../MapAnalysis/MapAnalysisContext';
import { useAnalysisSurface } from '../../MapAnalysis/analysisSurface';
import { useWaypoints } from '../../../hooks/useWaypoints';
import type { Waypoint } from '../../../types/waypoint';
import { UiIcon } from '../../icons';
import styles from './WaypointsLayer.module.css';
import { geofenceSummary } from './waypointGeofenceSummary';
import { escapeHtml } from '../../../utils/escapeHtml.js';

const FALLBACK_EMOJI = '\u{1F4CD}';

/**
 * The firmware geofence a waypoint carries (#5922), drawn under its pin.
 * Dashed and non-interactive, so it reads apart from automation geofences
 * and never steals a click from a node marker. Exported for tests.
 */
export function WaypointGeofenceRegion({ wp }: { wp: Waypoint }) {
  const box = wp.boundingBox;
  const drawBox = box && box.west < box.east && box.south < box.north;
  return (
    <>
      {wp.geofenceRadiusM != null && wp.geofenceRadiusM > 0 && (
        <Circle
          center={[wp.latitude, wp.longitude]}
          radius={wp.geofenceRadiusM}
          interactive={false}
          // A top-level prop: react-leaflet applies pathOptions through
          // setStyle, which never adds a class.
          className={styles.geofence}
          pathOptions={{ weight: 2, dashArray: '6 6', fillOpacity: 0.08 }}
        />
      )}
      {drawBox && (
        <Rectangle
          bounds={[[box.south, box.west], [box.north, box.east]]}
          interactive={false}
          className={styles.geofence}
          pathOptions={{ weight: 2, dashArray: '6 6', fillOpacity: 0.08 }}
        />
      )}
    </>
  );
}
const EMOJI_VS = '️'; // emoji-presentation variation selector

/** Force emoji (color) presentation for codepoints that default to text glyphs
 *  (e.g. ☠ U+2620). Appending VS-16 to a single-codepoint string is harmless
 *  for codepoints that are already emoji-presentation by default. */
function ensureEmojiPresentation(s: string): string {
  if (!s) return s;
  // Don't append if it's already there or if the string is multi-codepoint
  // (e.g. ZWJ sequences manage their own selectors).
  const cps = Array.from(s);
  if (cps.length !== 1) return s;
  if (s.endsWith(EMOJI_VS)) return s;
  return s + EMOJI_VS;
}

function emojiDivIcon(emoji: string | null | undefined, isLocked: boolean): L.DivIcon {
  const raw = emoji && emoji.length > 0 ? emoji : FALLBACK_EMOJI;
  // The codepoint comes off the mesh and could be '<' or '&': escape it (#6651).
  const display = escapeHtml(ensureEmojiPresentation(raw));
  const ring = isLocked
    ? 'box-shadow: 0 0 0 2px rgba(220,80,80,0.85);'
    : 'box-shadow: 0 0 0 2px rgba(255,255,255,0.85);';
  const html = `
    <div class="waypoint-pin" style="
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(255,255,255,0.9);
      ${ring}
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', 'Twemoji Mozilla', emoji, sans-serif;
      font-size: 20px;
      line-height: 1;
      pointer-events: auto;
    ">${display}</div>
  `;
  return L.divIcon({
    html,
    className: 'waypoint-icon',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16],
  });
}

function formatExpire(expireAt: number | null): string {
  if (expireAt === null || expireAt === 0) return 'never';
  const now = Math.floor(Date.now() / 1000);
  const remaining = expireAt - now;
  if (remaining <= 0) return 'expired';
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export interface SourceInfo {
  id: string;
  name?: string;
}

export interface WaypointPopupActions {
  /** Allowed to edit (write perm + not locked-to-other). Edit button hidden when false. */
  canEdit?: boolean;
  /** Allowed to delete (write perm + not locked-to-other). Delete button hidden when false. */
  canDelete?: boolean;
  /** Caller invokes edit flow with the chosen waypoint. */
  onEdit?: (wp: Waypoint) => void;
  /** Caller invokes delete flow with the chosen waypoint. */
  onDelete?: (wp: Waypoint) => void;
  /**
   * True when the waypoint is locked to a node other than this source's own
   * (#5685). Edit and Delete then draw disabled with the reason, instead of
   * live buttons the server would refuse. Omitted: buttons stay live and the
   * caller's handlers decide.
   */
  lockedToOther?: (wp: Waypoint) => boolean;
  /** Tooltip for the disabled buttons. */
  lockedTitle?: string;
  /**
   * Draws the popup's actions in place of the Edit / Delete buttons (the
   * Workspace map, #6365, shows the lock reason as text). Omitted: the
   * buttons above.
   */
  renderActions?: (wp: Waypoint, locked: boolean) => ReactNode;
}

export function PerSourceWaypoints({
  source,
  actions,
}: {
  source: SourceInfo;
  actions?: WaypointPopupActions;
}) {
  const { waypoints } = useWaypoints(source.id);
  // A surface that floats controls over the map (the Workspace Overview: its bar and chips sit above
  // Leaflet's popup pane) gives node popups pan padding clear of them; a waypoint popup takes the same.
  // Classic surfaces give none, and keep Leaflet's default.
  const { nodePopup } = useAnalysisSurface();
  const popupPad = nodePopup || undefined;

  if (!waypoints || waypoints.length === 0) return null;

  return (
    <>
      {waypoints.map((wp: Waypoint) => {
        const icon = emojiDivIcon(wp.iconEmoji, Boolean(wp.lockedTo));
        const locked = actions?.lockedToOther?.(wp) ?? false;
        const ownerLabel =
          wp.ownerNodeNum != null
            ? `!${Number(wp.ownerNodeNum).toString(16).padStart(8, '0')}`
            : 'unknown';
        return (
          <Fragment key={`${wp.sourceId}:${wp.waypointId}`}>
          <WaypointGeofenceRegion wp={wp} />
          <Marker
            position={[wp.latitude, wp.longitude]}
            icon={icon}
          >
            <Popup {...popupPad}>
              <div className="node-popup">
                <div
                  className="node-popup-header"
                  style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                >
                  <div
                    className="node-popup-title"
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {wp.name || `Waypoint ${wp.waypointId}`}
                  </div>
                  {wp.iconEmoji && (
                    <div className="node-popup-subtitle" style={{ flexShrink: 0 }}>
                      {wp.iconEmoji}
                    </div>
                  )}
                </div>

                <div className="node-popup-content">
                  {wp.description && (
                    <div className="node-popup-item" style={{ gridColumn: '1 / -1' }}>
                      <span className="node-popup-icon"><UiIcon name="text" size={15} /></span>
                      <span className="node-popup-value">{wp.description}</span>
                    </div>
                  )}

                  {geofenceSummary(wp) && (
                    <div className="node-popup-item" style={{ gridColumn: '1 / -1' }}>
                      <span className="node-popup-icon"><UiIcon name="location" size={15} /></span>
                      <span className="node-popup-value">{geofenceSummary(wp)}</span>
                    </div>
                  )}

                  <div className="node-popup-grid">
                    <div className="node-popup-item">
                      <span className="node-popup-icon"><UiIcon name="radio" size={15} /></span>
                      <span className="node-popup-value">{source.name ?? source.id}</span>
                    </div>
                    <div className="node-popup-item">
                      <span className="node-popup-icon"><UiIcon name="user" size={15} /></span>
                      <span className="node-popup-value">{ownerLabel}</span>
                    </div>
                    <div className="node-popup-item">
                      <span className="node-popup-icon"><UiIcon name="time" size={15} /></span>
                      <span className="node-popup-value">{formatExpire(wp.expireAt)}</span>
                    </div>
                    {wp.lockedTo && (
                      <div className="node-popup-item">
                        <span className="node-popup-icon"><UiIcon name="encrypted" size={15} /></span>
                        <span className="node-popup-value">
                          !{Number(wp.lockedTo).toString(16).padStart(8, '0')}
                        </span>
                      </div>
                    )}
                    {wp.isVirtual && (
                      <div className="node-popup-item">
                        <span className="node-popup-icon"><UiIcon name="visibilityOff" size={15} /></span>
                        <span className="node-popup-value">Virtual (local-only)</span>
                      </div>
                    )}
                  </div>

                  {actions?.renderActions?.(wp, locked)}
                  {!actions?.renderActions && (actions?.canEdit || actions?.canDelete) && (
                    <div className="waypoint-popup-actions">
                      {actions.canEdit && (
                        <button
                          type="button"
                          disabled={locked}
                          title={locked ? actions.lockedTitle : undefined}
                          onClick={() => actions.onEdit?.(wp)}
                        >
                          <UiIcon name="edit" size={14} /> Edit
                        </button>
                      )}
                      {actions.canDelete && (
                        <button
                          type="button"
                          className="danger"
                          disabled={locked}
                          title={locked ? actions.lockedTitle : undefined}
                          onClick={() => actions.onDelete?.(wp)}
                        >
                          <UiIcon name="delete" size={14} /> Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </Popup>
          </Marker>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * Map Analysis: waypoints for the sources in the analysis filter. `actionsFor`
 * gives the popup actions for one source, or undefined for a read-only popup
 * (#5685: write permission and the ability to send differ per source).
 */
export default function WaypointsLayer({ actionsFor }: {
  actionsFor?: (source: SourceInfo) => WaypointPopupActions | undefined;
} = {}) {
  const { config } = useMapAnalysisCtx();
  const { data: sources = [] } = useDashboardSources();
  const sourceList = sources as SourceInfo[];

  const visibleSources = useMemo(() => {
    if (config.sources.length === 0) return sourceList;
    return sourceList.filter((s) => config.sources.includes(s.id));
  }, [sourceList, config.sources]);

  return (
    <>
      {visibleSources.map((s) => (
        <PerSourceWaypoints key={s.id} source={s} actions={actionsFor?.(s)} />
      ))}
    </>
  );
}
