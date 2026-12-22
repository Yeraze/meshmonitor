import { useEffect, useMemo, useState } from 'react';
import { point } from 'leaflet';
import { Popup, useMap } from 'react-leaflet';
import { useNavigate } from 'react-router-dom';
import { useDashboardSources } from '../../../hooks/useDashboardData';
import { useHopByKey, lookupHops } from '../../../hooks/useHopByKey';
import { useSettings } from '../../../contexts/SettingsContext';
import { useMapAnalysisCtx } from '../MapAnalysisContext';
import { useAnalysisNodes, type NodeRecord } from '../useAnalysisNodes';
import { createNodeIcon } from '../../../utils/mapIcons';
import { markerRoleProps, isRepeaterClassNode } from '../../../utils/nodeTypeCategory';
import { markerAgeOpacity, MIN_MARKER_OPACITY } from '../../../utils/markerAgeOpacity';
import { isNodeEmphasized, selectionOpacity } from '../../../utils/nodeIdentity';
import DashboardNodePopup, { type NodeSourceRef } from '../../Dashboard/DashboardNodePopup';
import { NodeMarkersLayer as SharedNodeMarkersLayer, type NodeMarkerDescriptor } from '../../map/layers/NodeMarkersLayer';
import { useMapContextOptional } from '../../../contexts/MapContext';
import { DEFAULT_AIRCRAFT_DISPLAY_MODE } from '../../../utils/aircraftClassification';
import { isAgedOutAircraft, AGED_OUT_AIRCRAFT_OPACITY } from '../../map/agedOutAircraft';
import { applyNodeSourceRing } from '../../Dashboard/nodeSourceRing';
import { isHiddenByPositionlessAdvert } from '../../../utils/meshcoreAdvertPosition';
import { useAnalysisSurface, type AnalysisSurface } from '../analysisSurface';
import '../../../styles/nodes.css'; // `.node-popup-*` classes used by DashboardNodePopup

/** Leaflet's popup maxWidth: the room a popup needs across the map besides its pan padding. */
const POPUP_WIDTH = 300;

/**
 * A surface's popup pan padding for a map `width` px wide: as given when the popup fits between the side
 * paddings, else those two scaled down together (never below 0) to the room left beside the popup. Vertical
 * padding is kept. No padding (Classic) or no popup stays as it is.
 */
function fitPopupPadding(pad: AnalysisSurface['nodePopup'], width: number): AnalysisSurface['nodePopup'] {
  if (!pad || !pad.autoPanPaddingTopLeft || !pad.autoPanPaddingBottomRight) return pad;
  const tl = point(pad.autoPanPaddingTopLeft);
  const br = point(pad.autoPanPaddingBottomRight);
  const sides = tl.x + br.x;
  const room = Math.max(0, width - POPUP_WIDTH);
  if (sides <= room) return pad;
  const scale = room / sides;
  return {
    autoPanPaddingTopLeft: [Math.floor(tl.x * scale), tl.y],
    autoPanPaddingBottomRight: [Math.floor(br.x * scale), br.y],
  };
}

/**
 * Renders one Marker per node that has a position. When `config.sources` is
 * non-empty, only nodes whose sourceId is in the allow-list are shown; an
 * empty list means "all sources" (Unified semantics).
 *
 * When `config.layers.hopShading.enabled` is true, markers are rendered as a
 * colored divIcon tinted by the node's hop count from `/api/analysis/hopCounts`.
 *
 * Clicking a marker writes the selection into MapAnalysisContext so the
 * inspector panel can react.
 *
 * Thin adapter (#4047 Phase 4 WP3): maps `useAnalysisNodes()` output onto
 * `NodeMarkerDescriptor[]` and delegates spiderfy wiring, stable position/icon
 * caches, removal reconciliation, OMS-click, and the `_openPopup` strip to the
 * shared `src/components/map/layers/NodeMarkersLayer`. This file keeps only
 * consumer-specific concerns: keyOf, hop lookup, time-slider age fade,
 * selection-dim opacity, the click→setSelected handler, source-select
 * navigation, and the popup content.
 */
export default function NodeMarkersLayer() {
  const { config, selected, setSelected } = useMapAnalysisCtx();
  const { mapPinStyle, mapPinColorMode } = useSettings();
  const navigate = useNavigate();

  // Clicking a "Seen by" source row in the popup jumps to that source's view —
  // mirrors the Unified/Dashboard map (DashboardPage.handleNodeSourceSelect).
  const handleSourceSelect = (source: NodeSourceRef, nodeId: string | undefined) => {
    if (source.protocol === 'MeshCore') {
      void navigate(`/source/${source.sourceId}/`);
      return;
    }
    void navigate(`/source/${source.sourceId}/#messages`, {
      state: nodeId ? { focusDmNodeId: nodeId } : undefined,
    });
  };

  // Stable, UNIQUE spiderfier key per node. MeshCore nodes carry no Meshtastic
  // nodeNum, so `${sourceId}:${nodeNum}` collapses every MeshCore node in a
  // source onto one key (`…:undefined`) — only one would register with the
  // spiderfier and MeshCore piles never fan out. Fall back to the (unique)
  // nodeId for MeshCore, matching DashboardMap. Meshtastic/MQTT keys are
  // unchanged. (issue: spiderfy not working for MeshCore markers on Map Analysis)
  const keyOf = (n: NodeRecord): string =>
    n.isMeshCore ? `mc:${n.nodeId ?? n.nodeNum}` : `${n.sourceId ?? ''}:${n.nodeNum}`;

  const { data: sources = [] } = useDashboardSources();
  const sourceList = sources as Array<{ id: string; name: string }>;
  const sourceIds = sourceList.map((s) => s.id);
  const { hopByKey } = useHopByKey({
    enabled: config.layers.hopShading.enabled,
    sources: config.sources.length === 0 ? sourceIds : config.sources,
  });

  // Shared identity + visibility computation (issue #3788 WP-B) — the same
  // predicate the node picker (NodeMultiSelect) uses, so the two surfaces
  // never disagree about which nodes exist/are shown.
  const filteredNodes = useAnalysisNodes();
  // #5364/#5365 Phase 1 WP4: same mode useAnalysisNodes already used for the
  // Hide filter — 'show' never marks the badge either.
  const aircraftMode = useMapContextOptional()?.aircraftDisplayMode ?? DEFAULT_AIRCRAFT_DISPLAY_MODE;

  // #3886: when the time slider is on, fade markers by recency across its
  // window — fully opaque at the window's newest edge, fading toward a floor as
  // lastHeard approaches the oldest edge. Markers with no timestamp sit at the
  // floor. When the slider is off, every marker is fully opaque (unchanged).
  const ts = config.timeSlider;
  const fadeByAge =
    ts.enabled && ts.windowStartMs != null && ts.windowEndMs != null;
  const windowStartMs = ts.windowStartMs ?? 0;
  const windowEndMs = ts.windowEndMs ?? 0;

  // What the surface adds (analysisSurface): nothing on Classic Map Analysis.
  const surface = useAnalysisSurface();
  // A padded popup needs its pan padding plus Leaflet's popup width (maxWidth 300) clear across the map. On a
  // narrower map the side paddings shrink, in the surface's proportion, to what is left, so the popup still opens
  // (it may then sit partly under an overlay; the surface's inspector shows the node too).
  const map = useMap() as ReturnType<typeof useMap> | null; // null under some test stubs
  const [mapWidth, setMapWidth] = useState(() => map?.getSize().x ?? Infinity);
  useEffect(() => {
    if (!map) return;
    // Leaflet's `resize` fires only on a window resize, and getSize() is cached until then; a panel that
    // opens beside the map changes its width without either. Watch the container and read it directly.
    const container = typeof map.getContainer === 'function' ? map.getContainer() : null;
    const measure = () => setMapWidth(container?.clientWidth || map.getSize().x);
    map.on('resize', measure);
    const observer = container && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(container as HTMLElement);
    return () => {
      map.off('resize', measure);
      observer?.disconnect();
    };
  }, [map]);
  const showPopup = surface.nodePopup !== false;
  const popupPadding = useMemo(() => fitPopupPadding(surface.nodePopup, mapWidth), [surface.nodePopup, mapWidth]);
  // #5578 (Workspace Overview): the marker only; the node keeps its place in every other list.
  const markerNodes = filteredNodes.filter(({ node }) =>
    !(surface.hidePositionlessAdverts && node.isMeshCore && isHiddenByPositionlessAdvert(node as Parameters<typeof isHiddenByPositionlessAdvert>[0], true))
    && !(surface.repeatersOnly && !(node as { isLocal?: boolean }).isLocal && !isRepeaterClassNode(node as Parameters<typeof isRepeaterClassNode>[0])));
  const onSourceSelect = surface.onSourceSelect ?? handleSourceSelect;

  const markers: NodeMarkerDescriptor[] = markerNodes.map(({ node: n, latLng, key: unifiedKey }) => {
    const [lat, lon] = latLng;
    const sourceId = n.sourceId ?? '';
    const hopVal = lookupHops(hopByKey, sourceId, n);
    const hops =
      config.layers.hopShading.enabled && hopVal !== undefined ? hopVal : 999;
    // MeshCore nodes carry no usable nodeNum: match on the unified key.
    const isSelected =
      selected?.type === 'node' &&
      (selected.nodeKey !== undefined
        ? selected.nodeKey === unifiedKey
        : selected.nodeNum === Number(n.nodeNum)) &&
      (selected.sourceId ?? '') === sourceId;
    // #6008: shared role helper, matching every other map surface.
    const { isRouter, roleCategory } = markerRoleProps(n);
    const markerKey = keyOf(n);
    // Likely-aircraft badge (#5364/#5365 Phase 1 WP4): 'show' never marks.
    // Aged-out aircraft (Phase 2) are only here when "Show aged-out" is on:
    // always badged, and dimmed below.
    const agedOut = isAgedOutAircraft(n);
    const markAircraft = agedOut || (aircraftMode !== 'show' && n.likelyAircraft === true);
    // Reuse cached icon/position unless an input changed, so a poll that
    // returns identical data doesn't churn the marker and collapse an active
    // spiderfy fan. Selection IS part of the signature, so highlighting the
    // chosen node still re-renders just that marker.
    // #6125/#6175 (Workspace Overview): the colour ring, folded into the icon signature.
    const ringColor = surface.ringColor?.(n) ?? null;
    const iconSig = `${hops}|${isSelected ? 1 : 0}|${isRouter ? 1 : 0}|${roleCategory}|${n.isUnmessagable ? 1 : 0}|${markAircraft ? 1 : 0}|${n.shortName ?? ''}|${mapPinStyle}|${mapPinColorMode}${ringColor ? `|${ringColor}` : ''}`;
    // A missing lastHeard sits at the floor here (treated as "oldest
    // visible"), intentionally diverging from DashboardMap where a missing
    // timestamp stays fully opaque — that surface age-gates upstream, this
    // one fades every marker across the raw slider window instead.
    const markerOpacity = agedOut
      ? AGED_OUT_AIRCRAFT_OPACITY
      : !fadeByAge
        ? 1
        : n.lastHeard != null
          ? markerAgeOpacity(windowEndMs, windowStartMs, n.lastHeard * 1000)
          : MIN_MARKER_OPACITY;
    // Selection dimming (issue #3788 WP-C): applied via the leaflet `opacity`
    // prop only — NOT folded into `iconSig`/the divIcon — so the spiderfy fan
    // and icon cache don't churn when the selection changes. Empty selection
    // ⇒ isNodeEmphasized always true ⇒ finalOpacity === markerOpacity (today's
    // behavior, unchanged).
    const emphasized = isNodeEmphasized(unifiedKey, config.selectedNodeIds);
    const finalOpacity = selectionOpacity(markerOpacity, emphasized);

    return {
      key: markerKey,
      position: [lat, lon],
      iconSig,
      buildIcon: () =>
        applyNodeSourceRing(createNodeIcon({
          hops,
          isSelected,
          isRouter,
          roleCategory,
          isUnmessagable: !!n.isUnmessagable,
          isLikelyAircraft: markAircraft,
          shortName: n.shortName ?? undefined,
          showLabel: true,
          pinStyle: mapPinStyle,
          colorMode: mapPinColorMode,
          nodeNum: Number.isFinite(Number(n.nodeNum)) ? Number(n.nodeNum) : undefined,
        }), ringColor),
      opacity: finalOpacity,
      eventHandlers: {
        click: () =>
          setSelected({
            type: 'node',
            nodeNum: Number(n.nodeNum),
            sourceId,
            ...(unifiedKey ? { nodeKey: unifiedKey } : {}),
          }),
      },
      children: showPopup && (
        // Same rich card as the Unified/Dashboard map, incl. the "Seen by
        // N sources" list for multi-source nodes. Rendered in the default
        // popupPane (z-index 700): without this the Popup inherits the
        // surrounding <Pane name="markers"> (z600) from MapAnalysisCanvas
        // and the markers paint over it. Inject the hop count computed from
        // /api/analysis/hopCounts so the popup shows it.
        <Popup pane="popupPane" {...popupPadding}>
          <DashboardNodePopup
            node={hopVal !== undefined ? { ...n, hopsAway: hopVal } : n}
            pos={{ lat, lng: lon }}
            onSourceSelect={onSourceSelect}
          />
        </Popup>
      ),
    };
  });

  return <SharedNodeMarkersLayer markers={markers} />;
}
