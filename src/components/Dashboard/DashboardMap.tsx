/**
 * DashboardMap — self-contained map component for the Dashboard page.
 *
 * Renders node markers, marker popups, neighbor link polylines, traceroute
 * paths, and position-accuracy regions on a react-leaflet MapContainer.
 * Automatically fits the map bounds to nodes that have valid GPS positions.
 *
 * Map feature toggles (Show RF / UDP / MQTT, Show Traceroute, Show Route
 * Segments, Show Accuracy Regions) are read from MapContext so they
 * round-trip through `/api/user/map-preferences` alongside the per-source
 * NodesTab toggles. DashboardPage wraps this component in a MapProvider.
 */

import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import { Popup, useMap } from 'react-leaflet';
import type { PathOptions } from 'leaflet';
import L from 'leaflet';
import { createNodeIcon } from '../../utils/mapIcons';
import { markerAgeOpacity } from '../../utils/markerAgeOpacity';
import { getNodeTypeCategory, categoryGlyphFamily, markerRoleProps, isRepeaterClassNode } from '../../utils/nodeTypeCategory';
import { getHopColor } from '../../utils/mapIcons';
import { NodeMarkersLayer, type NodeMarkerDescriptor } from '../map/layers/NodeMarkersLayer';
import type { CustomTileset } from '../../config/tilesets';
import DashboardWaypoints from './DashboardWaypoints';
import { LocalMarkers } from '../map/layers/MapMarkersLayer';
import DashboardAtakContacts from './DashboardAtakContacts';
import DashboardNodePopup, { type NodeSourceRef } from './DashboardNodePopup';
import DashboardNeighborPopup from './DashboardNeighborPopup';
import GeoJsonOverlay from '../GeoJsonOverlay';
import PolarGridOverlay from '../PolarGridOverlay';
import MapLegend from '../MapLegend';
import MeasureDistanceController from '../MeasureDistanceController';
import type { MeasurePoint } from '../../utils/measureDistance';
import { precisionCellBounds, hasAccuracyCell, applyPrecisionCellOffsets } from '../../utils/precisionOffset';
import { unifiedNodeKey } from '../../utils/nodeIdentity';
import type { GeoJsonLayer } from '../../server/services/geojsonService.js';
import { useMapContext } from '../../contexts/MapContext';
import { useSettings } from '../../contexts/SettingsContext';
import {
  useDashboardSources,
  useSourceStatuses,
  UNIFIED_SOURCE_ID,
  type DashboardSource,
} from '../../hooks/useDashboardData';
import { getSourceColor, resolveSourceColor } from '../../utils/sourceColors';
import { nodeSourceRingColor, nodeGatewayRingColor, applyNodeSourceRing } from './nodeSourceRing';
import type { NodeGatewayRef } from '../../hooks/useDashboardData';
import {
  GatewayNameContext,
  buildGatewayNameIndex,
  resolveGatewayLabel,
  gatewayLegendText,
} from '../map/popups/gatewayLabel';
import { getOwnNodePositions } from '../../utils/ownNodePositions';
import { nodePassesTransportFilter, isMqttOnlySourceType } from '../../utils/nodeTransport';
import {
  hopTransportClass,
  segmentPassesTransportFilter,
  tracerouteTransportClass,
  transportFilterIsInert,
} from '../../utils/tracerouteTransport';
import { shouldDiscardPosition } from '../../utils/nullIsland';
import { getDiscardInvalidPositions } from '../../utils/positionDisplayConfig';
import { effectiveMapMaxAgeHours } from '../../utils/mapAge';
import { isMeshCoreInfrastructureAdvType } from '../MeshCore/meshcoreRole';
import {
  isHiddenByPositionlessAdvert,
  readHidePositionlessAdverts,
  writeHidePositionlessAdverts,
} from '../../utils/meshcoreAdvertPosition';
import MapAgeFilterControl from '../map/MapAgeFilterControl';
import MapAircraftDisplayControl from '../map/MapAircraftDisplayControl';
import { isAgedOutAircraft, AGED_OUT_AIRCRAFT_OPACITY } from '../map/agedOutAircraft';
import AircraftTrailsLayer from '../map/layers/AircraftTrailsLayer';
import { useAircraftTrailLayer } from '../map/useAircraftTrailLayer';
import { resolveMapEndpoint } from '../../utils/nodeHelpers';
import api from '../../services/api';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { BaseMap } from '../map/BaseMap';
import { MapSidebar } from '../map/MapSidebar';
import { Map3DView } from '../map/Map3DView';
import type { Node3DFeature } from '../map/Base3DMap';
import { TilesetSelector } from '../TilesetSelector';
import { useMap3DToggle } from '../../hooks/useMap3DToggle';
import { MapLoadingOverlay } from '../map/MapLoadingOverlay';
import { TraceroutePathsLayer } from '../map/layers/TraceroutePathsLayer';
import { NeighborLinksLayer, type NeighborLinkDescriptor } from '../map/layers/NeighborLinksLayer';
import { MeshCorePathLinksLayer } from '../map/layers/MeshCorePathLinksLayer';
import type { MeshCorePathLinkDto } from '../../utils/meshcorePathLinks';
import { CrossSourceLinksLayer } from '../map/layers/CrossSourceLinksLayer';
import { PacketFlightsLayer } from '../map/layers/PacketFlightsLayer';
import { PacketFlightsControl } from '../map/PacketFlightsControl';
import type { FlightNodeEntry, PacketFlightStats } from '../../utils/packetFlightEdges';
import { TracerouteConfirmedLinksLayer } from '../map/layers/TracerouteConfirmedLinksLayer';
import DuctingLayer from '../map/layers/DuctingLayer';
import { DuctingControl } from '../map/DuctingControl';
import subToggleStyles from '../map/MapSubToggle.module.css';
import { AccuracyRegionsLayer, type AccuracyRegionDescriptor } from '../map/layers/AccuracyRegionsLayer';
import { snrToNeighborOpacity, pairNeighborRecords } from '../../utils/neighborLinks';
import { UiIcon } from '../icons';
import MapRepeatersOnlyToggle from '../map/MapRepeatersOnlyToggle';
import {
  parseSnapshotRoutePositions,
  resolveSegmentPosition,
  buildLiveNodePositionMap,
  decomposeTraceroute,
  type TracerouteRenderSegment,
} from '../../utils/tracerouteSegments';
import { usePublicInstanceView } from '../../hooks/usePublicInstanceView';
import { viewerPrecisionBits } from '../../utils/publicInstanceMode';

export interface DashboardMapProps {
  nodes: any[];
  neighborInfo: any[];
  /**
   * MeshCore neighbor edges (from `/api/sources/:id/meshcore/neighbors`), keyed
   * by publicKey. Rendered as links between MeshCore node markers when the
   * "Show Neighbors" toggle is on. Empty for non-MeshCore sources.
   */
  meshcoreNeighbors?: any[];
  /**
   * MeshCore path segments learned passively from received relay paths
   * (`/api/sources/:id/meshcore/path-links`), drawn under "Show Paths".
   * Empty for non-MeshCore sources.
   */
  meshcorePathLinks?: MeshCorePathLinkDto[];
  traceroutes: any[];
  channels: any[];
  tilesetId: string;
  customTilesets: CustomTileset[];
  defaultCenter: { lat: number; lng: number };
  sourceId: string | null;
  /** Hours since lastHeard to count a node as "active". Favorites bypass this gate. */
  maxNodeAgeHours: number;
  /** #4899: separate (usually longer) window for MeshCore infrastructure
   *  (repeaters/room servers, advType 2/3). `0` = never expire. */
  maxInfraNodeAgeHours: number;
  /**
   * On the Unified map, called when a node popup's source row is clicked so the
   * page can navigate to that source's Node Details view for the node.
   */
  onNodeSourceSelect?: (source: NodeSourceRef, nodeId: string | undefined) => void;
  /**
   * True while the FIRST fetch of `nodes` for the current selection is still
   * in flight (from `useDashboardSourceData`/`useDashboardUnifiedData`'s
   * `isLoading`). Shows a loading overlay instead of the "No node positions"
   * empty state so a slow initial load doesn't flash a false-empty map.
   * Defaults to false so existing callers/tests are unaffected.
   */
  isLoading?: boolean;
}

/** Extract lat/lng from a node — handles both flat (API) and nested (position) shapes. */
function getNodeLatLng(node: any): { lat: number; lng: number } | null {
  // Flat shape from API: node.latitude, node.longitude
  const lat = node?.latitude ?? node?.position?.latitude;
  const lng = node?.longitude ?? node?.position?.longitude;
  // Skip "Null Island" (0,0) — uninitialized/stale GPS default (issue #3763).
  if (lat != null && lng != null && !shouldDiscardPosition(lat, lng, undefined, getDiscardInvalidPositions())) {
    return { lat, lng };
  }
  return null;
}

// ---------------------------------------------------------------------------
// MapBoundsUpdater — internal helper that calls fitBounds inside the map ctx
// ---------------------------------------------------------------------------

interface MapBoundsUpdaterProps {
  positions: [number, number][];
  sourceId: string | null;
  /**
   * When true, an admin has configured a Default Map Center (lat/lon/zoom), so
   * the map should open there and we must NOT auto-fit to node bounds. Mirrors
   * the per-source classic map priority in NodesTab (issue #4125).
   */
  skip: boolean;
}

function MapBoundsUpdater({ positions, sourceId, skip }: MapBoundsUpdaterProps) {
  const map = useMap();
  const hasFittedRef = useRef(false);

  useEffect(() => {
    // A configured Default Map Center wins over auto-fit (issue #4125).
    if (skip) return;
    // Only auto-fit once on initial load, then let the user control the view
    if (hasFittedRef.current) return;
    if (positions.length === 0) return;
    const bounds = L.latLngBounds(positions);
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [40, 40] });
      hasFittedRef.current = true;
    }
  }, [map, positions, sourceId, skip]);

  return null;
}

/**
 * One-tap "Zoom to fit" for the Dashboard / Unified map (#4898), mirroring the
 * classic /nodes map (#4496). `MapBoundsUpdater` only auto-fits once on load
 * (and not at all when a Default Map Center is set), so this gives an explicit
 * re-frame that always works. `request` is a monotonic counter so repeated
 * clicks re-fit even when the node set is unchanged.
 */
function FitAllNodesController({ request, positions }: { request: number; positions: Array<[number, number]> }) {
  const map = useMap();
  const lastHandled = useRef(0);

  useEffect(() => {
    if (request === 0 || request === lastHandled.current) return;
    lastHandled.current = request;
    if (positions.length === 0) return;
    if (positions.length === 1) {
      map.setView(positions[0], Math.max(map.getZoom(), 14), { animate: true });
      return;
    }
    map.fitBounds(positions, { padding: [50, 50], animate: true, duration: 0.5, maxZoom: 15 });
  }, [request, positions, map]);

  return null;
}

// ---------------------------------------------------------------------------
// DashboardMap
// ---------------------------------------------------------------------------

export default function DashboardMap({
  nodes,
  neighborInfo,
  meshcoreNeighbors = [],
  meshcorePathLinks = [],
  traceroutes,
  tilesetId,
  customTilesets,
  defaultCenter,
  sourceId,
  maxNodeAgeHours,
  maxInfraNodeAgeHours,
  onNodeSourceSelect,
  isLoading = false,
}: DashboardMapProps) {
  const {
    mapPinStyle,
    mapPinColorMode,
    setMapTileset,
    cartoApiKey,
    overlayColors,
    defaultMapCenterLat,
    defaultMapCenterLon,
    defaultMapCenterZoom,
    activeStyleJson,
  } = useSettings();

  // A Default Map Center is only "configured" when all three parts are set.
  // When configured, the map opens there and auto-fit-to-nodes is suppressed
  // (issue #4125 — parity with NodesTab.tsx's classic per-source map).
  const hasConfiguredDefaultCenter =
    defaultMapCenterLat != null &&
    defaultMapCenterLon != null &&
    defaultMapCenterZoom != null;

  // Polar grid (#3971): draw a grid centered on each source's own-node position.
  // On the Unified map (sourceId === UNIFIED_SOURCE_ID) that's every source, each
  // in its own color with a legend; on a single-source map it's just that source.
  const { data: allSources = [] } = useDashboardSources();
  const allSourceIds = allSources.map((s: DashboardSource) => s.id);
  // Stable, sorted id list drives per-source color assignment so a source keeps
  // the same color here as on the other Unified views.
  const colorSourceIds = [...allSourceIds].sort();
  const sourceNameById = new Map<string, string>(
    allSources.map((s: DashboardSource) => [s.id, s.name] as [string, string]),
  );
  const isUnified = sourceId === UNIFIED_SOURCE_ID;
  const polarSourceIds = isUnified ? allSourceIds : sourceId ? [sourceId] : [];
  const sourceStatuses = useSourceStatuses(polarSourceIds);
  // mqtt_bridge/mqtt_broker sources have no RF path — every node on them
  // arrived over MQTT, so the RF/UDP/MQTT toggles (and their saved
  // preferences) have no meaning and can only blank the map. Resolved from
  // `allSources` (not SourceContext — the Dashboard route renders outside any
  // SourceProvider, so `useSource()` would never see the selected source's
  // type here). Never true on the Unified map, which mixes sources by design.
  const selectedDashboardSource = allSources.find((s: DashboardSource) => s.id === sourceId);
  const isMqttOnlySource = !isUnified && isMqttOnlySourceType(selectedDashboardSource?.type);

  // Tile selector + legend overlays — hidden by default, toggled from the Map
  // Features panel. Persisted under the same localStorage keys the NodesTab map
  // uses so the preference is unified across every map surface.
  const [showTileSelector, setShowTileSelector] = useState(
    () => localStorage.getItem('meshmonitor-showTileSelector') === 'true',
  );
  const [showLegend, setShowLegend] = useState(
    () => localStorage.getItem('meshmonitor-showLegend') === 'true',
  );
  useEffect(() => {
    localStorage.setItem('meshmonitor-showTileSelector', String(showTileSelector));
  }, [showTileSelector]);
  useEffect(() => {
    localStorage.setItem('meshmonitor-showLegend', String(showLegend));
  }, [showLegend]);

  // #5578: hide MeshCore nodes whose latest advert had no position. Same
  // localStorage key as the MeshCore map, so the choice follows the browser.
  const [hidePositionlessAdverts, setHidePositionlessAdverts] = useState(readHidePositionlessAdverts);
  useEffect(() => {
    writeHidePositionlessAdverts(hidePositionlessAdverts);
  }, [hidePositionlessAdverts]);

  // Collapse the Features panel — shares the NodesTab map's localStorage key
  // so the preference is unified across every map surface (issue #3912: on
  // mobile the panel's full checkbox list has no way to be dismissed).
  // Collapse state now lives in MapSidebar (its own persisted toggle, #4909).
  // Monotonic counter driving the "Zoom to fit" button (#4898); each click
  // increments it so a re-frame fires even when the node set is unchanged.
  const [fitRequest, setFitRequest] = useState(0);

  // #3636: node-to-node LOS distance measurement tool.
  const [measureActive, setMeasureActive] = useState(false);

  // #4704: 2D/3D toggle. `viewMode` is ephemeral (not persisted) — the toggle
  // is only offered when the server can serve DEM terrain tiles, and any
  // capability loss forces 2D on the spot (mirrors `useEffectiveViewMode`).
  const { t } = useTranslation();
  const { canUse3D, viewMode, setViewMode, effective3D, basemap3D, terrainTileUrl } =
    useMap3DToggle(tilesetId, customTilesets, cartoApiKey);
  const unavailableIn3DTitle = effective3D ? 'Not available in 3D' : undefined;

  const {
    showPaths,
    setShowPaths,
    showRoute,
    setShowRoute,
    showAccuracyRegions,
    setShowAccuracyRegions,
    showRfNodes: rawShowRfNodes,
    setShowRfNodes,
    showUdpNodes: rawShowUdpNodes,
    setShowUdpNodes,
    showMqttNodes: rawShowMqttNodes,
    setShowMqttNodes,
    showNeighborInfo,
    setShowNeighborInfo,
    showCrossSourceLinks,
    setShowCrossSourceLinks,
    showTracerouteConfirmedLinks,
    setShowTracerouteConfirmedLinks,
    showPacketFlights,
    setShowPacketFlights,
    packetFlightRate,
    setPacketFlightRate,
    showDucting,
    setShowDucting,
    ductingHoursAhead,
    setDuctingHoursAhead,
    showWaypoints,
    setShowWaypoints,
    showLocalMarkers,
    setShowLocalMarkers,
    showAtakContacts,
    setShowAtakContacts,
    showPolarGrid,
    setShowPolarGrid,
    mapMaxAgeHours,
    setMapMaxAgeHours,
    spreadNodes,
    setSpreadNodes,
    colorNodesBySource,
    setColorNodesBySource,
    colorNodesByGateway,
    setColorNodesByGateway,
    aircraftDisplayMode,
    showRepeatersOnly,
    setShowRepeatersOnly,
    setAircraftDisplayMode,
    showAgedOutAircraft,
    setShowAgedOutAircraft,
    showAircraftTrails,
    setShowAircraftTrails,
    aircraftTrailHours,
    setAircraftTrailHours,
  } = useMapContext();
  const publicView = usePublicInstanceView();
  const showRfNodes = isMqttOnlySource ? true : rawShowRfNodes;
  const showUdpNodes = isMqttOnlySource ? true : rawShowUdpNodes;
  const showMqttNodes = isMqttOnlySource ? true : rawShowMqttNodes;

  // Effective map age cap from the Map Features age slider (#3322), clamped to
  // [1, maxNodeAgeHours]. null = follow the setting, so default is unchanged.
  const effectiveMaxAge = effectiveMapMaxAgeHours(mapMaxAgeHours, maxNodeAgeHours);
  // #4899: MeshCore infrastructure (repeaters/room servers, advType 2/3) uses a
  // separate, usually longer window so it doesn't vanish from the Dashboard map
  // between its infrequent adverts. `0` = never expire. The Map Features age
  // slider still narrows it when the operator explicitly sets one (an explicit
  // "show younger than X" is meant to narrow every marker), but at its default
  // (null → follow the setting) infra nodes get the full infra window.
  const infraNever = maxInfraNodeAgeHours <= 0;
  const effectiveInfraMaxAge = effectiveMapMaxAgeHours(mapMaxAgeHours, maxInfraNodeAgeHours);

  // GeoJSON overlay layers (global, file-based). Fetched here so the dashboard
  // map can render and toggle them, mirroring the per-source NodesTab map.
  const csrfFetch = useCsrfFetch();
  const [geoJsonLayers, setGeoJsonLayers] = useState<GeoJsonLayer[]>([]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await api.get<GeoJsonLayer[]>('/api/geojson/layers');
        if (!cancelled) setGeoJsonLayers(Array.isArray(data) ? data : []);
      } catch (err) {
        console.error('Failed to fetch GeoJSON layers:', err);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Toggle a layer's visibility and persist it (visible is global, shared with
  // the node map's control).
  const toggleGeoJsonLayer = (id: string, visible: boolean) => {
    setGeoJsonLayers(prev => prev.map(l => (l.id === id ? { ...l, visible } : l)));
    api.getBaseUrl().then(baseUrl => {
      csrfFetch(`${baseUrl}/api/geojson/layers/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible }),
      }).catch(err => console.error('Failed to update layer visibility:', err));
    }).catch(err => console.error('Failed to get base URL:', err));
  };

  // Build the positioned-node array only when one of its real inputs changes.
  // Besides avoiding the filtering/precision-offset work on unrelated renders,
  // this keeps every downstream 3D GeoJSON input referentially stable (#4794).
  // The age reference advances whenever node polling or a filter setting changes,
  // which is when the visible set can meaningfully change.
  const { nodesWithPosition, nowMs, cutoffTime, aircraftCountOnMap, agedOutCountOnMap } = useMemo(() => {
    const referenceNowMs = Date.now();
    const ageCutoffTime = referenceNowMs / 1000 - effectiveMaxAge * 60 * 60;
    const infraCutoffTime = referenceNowMs / 1000 - effectiveInfraMaxAge * 60 * 60;
    // #4899: per-node age gate — MeshCore infrastructure (advType 2/3) uses the
    // infra window (or never expires when it's 0); everything else uses the
    // companion window. Favorites bypass both, as before.
    const passesAgeGate = (n: typeof nodes[number]): boolean => {
      if (n.isFavorite) return true;
      // #5364/#5365 Phase 2: an aged-out aircraft is by definition older than
      // its age-out window, which is often the map window too. It is only
      // kept when "Show aged-out" is on (below), so let it past the age gate.
      if (isAgedOutAircraft(n)) return true;
      if (n.lastHeard == null) return false;
      if (n.isMeshCore && isMeshCoreInfrastructureAdvType(n.advType)) {
        return infraNever || n.lastHeard >= infraCutoffTime;
      }
      return n.lastHeard >= ageCutoffTime;
    };
    // #5364/#5365 Phase 2: ignored nodes are dropped, except aged-out aircraft,
    // which stay in `eligible` so the "N aged out" hint counts exactly what the
    // map would draw; they are dropped below unless "Show aged-out" is on.
    const eligible = nodes
      .filter((n) => !n.isIgnored || isAgedOutAircraft(n))
      .filter((n) => !n.hideFromMap) // #3549: per-node "Hide from Map" suppresses the marker only
      .filter(passesAgeGate)
      .filter((n) => nodePassesTransportFilter(n, { showRfNodes, showUdpNodes, showMqttNodes }, ageCutoffTime))
      .map((n) => ({ node: n, truePos: getNodeLatLng(n) }))
      .filter((e): e is { node: any; truePos: { lat: number; lng: number } } => e.truePos !== null);
    // Likely-aircraft count for the Map Features hint line (#5364/#5365 Phase 1
    // WP4): counted BEFORE the Hide filter so the number stays put when the
    // user toggles Hide, but after every other map filter so it only counts
    // nodes that would actually be drawn (the age window in particular).
    const agedOutCount = eligible.filter((e) => isAgedOutAircraft(e.node)).length;
    const aircraftCount = eligible.filter((e) => e.node.likelyAircraft === true && !isAgedOutAircraft(e.node)).length;
    // Likely-aircraft Hide: suppress the marker, except a favourite is never
    // hidden by this toggle. Aged-out aircraft follow "Show aged-out" only.
    const nodesWithTruePos = eligible.filter((e) => {
      // Repeaters only (#5891): the local node stays; favourites do not.
      if (showRepeatersOnly && !e.node.isLocal && !isRepeaterClassNode(e.node)) return false;
      if (isAgedOutAircraft(e.node)) return showAgedOutAircraft === true;
      return !(aircraftDisplayMode === 'hide' && e.node.likelyAircraft === true && !e.node.isFavorite);
    });

    // #4016/#4155: offset obscured low-precision markers within their accuracy cell
    // via the shared occupancy-gated helper — lone nodes stay centered, 2+ same-cell
    // nodes spread — identical to every other map surface. `pos` (used by the marker,
    // neighbor/traceroute endpoints, and the measurement tool) thus declutters. The
    // accuracy rectangle below recomputes the TRUE center from the node, so it stays put.
    const positionedNodes = applyPrecisionCellOffsets(
      nodesWithTruePos.map(({ node, truePos }) => ({
        item: node,
        id: unifiedNodeKey(node) ?? String(node.nodeNum),
        latLng: [truePos.lat, truePos.lng] as [number, number],
        bits: viewerPrecisionBits(node.positionPrecisionBits, publicView.active),
        isOverride: !publicView.active && node.positionIsOverride,
      })),
      // #5177: "Spread Nodes" off pins every marker on its reported point.
      { enabled: spreadNodes },
    ).map(({ item: node, latLng }) => ({ node, pos: { lat: latLng[0], lng: latLng[1] } }));

    return { nodesWithPosition: positionedNodes, nowMs: referenceNowMs, cutoffTime: ageCutoffTime, aircraftCountOnMap: aircraftCount, agedOutCountOnMap: agedOutCount };
  // `spreadNodes` (#5177) changes every resolved position without changing any
  // node, so it has to be a dependency or toggling it leaves the markers put.
  }, [nodes, effectiveMaxAge, effectiveInfraMaxAge, infraNever, showRfNodes, showUdpNodes, showMqttNodes, spreadNodes, aircraftDisplayMode, showAgedOutAircraft, showRepeatersOnly, publicView.active]);

  // #5578: nodes that get a MARKER. A MeshCore node whose latest advert had no
  // position loses its marker (and measure/3D point) when the toggle is on;
  // it stays in `nodesWithPosition`, so neighbour and path lines keep their
  // endpoints — the same split the MeshCore map makes for its type filter.
  const markerNodes = useMemo(
    () => (hidePositionlessAdverts
      ? nodesWithPosition.filter(({ node }) => !(node.isMeshCore && isHiddenByPositionlessAdvert(node, true)))
      : nodesWithPosition),
    [nodesWithPosition, hidePositionlessAdverts],
  );
  const hasMeshCoreNodes = useMemo(() => nodes.some((n) => n.isMeshCore), [nodes]);

  // #6175: stable, sorted gateway-id domain across every node that carries
  // gateway membership. Drives the per-gateway ring colour and the legend — the
  // same list keyed into `getSourceColor` so a gateway keeps one colour in both.
  // Built from all merged nodes (not just positioned ones) so the colour mapping
  // is stable as positionless nodes come and go across polls.
  const gatewayIds = useMemo(() => {
    const ids = new Set<string>();
    for (const n of nodes) {
      const gws = (n as { gateways?: NodeGatewayRef[] }).gateways;
      if (!Array.isArray(gws)) continue;
      for (const g of gws) if (g?.gatewayId) ids.add(g.gatewayId);
    }
    return Array.from(ids).sort();
  }, [nodes]);

  // #6386: nodeNum → known names, so the gateway legend and popup chips can
  // show a name instead of the raw id. Display-only — `gatewayIds` (the colour
  // domain) stays keyed on the raw id. Unified-only: only it carries gateways.
  const gatewayNameIndex = useMemo(
    () => (isUnified ? buildGatewayNameIndex(nodes) : null),
    [nodes, isUnified],
  );

  // #4835: live packet traffic resolves each flight against the markers this
  // map draws. Built only while the layer is on. The Unified map colours a
  // flight by its source, as it does the source's other overlays.
  const [packetFlightsStats, setPacketFlightsStats] = useState<PacketFlightStats | null>(null);
  const packetFlightNodes = useMemo<FlightNodeEntry[]>(() => {
    if (!showPacketFlights) return [];
    return markerNodes.map(({ node, pos }) => ({
      nodeNum: node.isMeshCore ? null : node.nodeNum,
      publicKey: node.isMeshCore ? node.publicKey : null,
      lat: pos.lat,
      lng: pos.lng,
    }));
  }, [showPacketFlights, markerNodes]);
  const packetFlightSourceColor = useCallback(
    (id: string) => (isUnified ? getSourceColor(id, colorSourceIds) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #4835 colorSourceIds is rebuilt each render; keyed on its contents
    [isUnified, colorSourceIds.join('|')],
  );

  // Flight trails (#5364/#5365 Phase 3): one per aircraft this map draws a
  // marker for — `nodesWithPosition` is already past Hide / age / transport /
  // "Show aged-out", so trails follow every one of those filters.
  const drawnNodesForTrails = useMemo(() => nodesWithPosition.map((e) => e.node), [nodesWithPosition]);
  const aircraftTrailLayer = useAircraftTrailLayer({
    drawnNodes: drawnNodesForTrails,
    mode: isUnified ? { kind: 'unified' } : sourceId ? { kind: 'source', sourceId } : null,
    available: !effective3D,
  });

  // Array form of node positions for MapBoundsUpdater (fit bounds).
  const nodePositions: [number, number][] = nodesWithPosition.map((e) => [e.pos.lat, e.pos.lng]);

  // #4704: node markers for the 3D surface — same visible+positioned node list
  // the 2D markers use, mapped to the shape `Base3DMap` expects. Computed
  // unconditionally (cheap map, no hooks); only consumed when `effective3D`.
  const node3DFeatures: Node3DFeature[] = useMemo(() => {
    // Computed once per recompute (not per render) — age dimming is approximate,
    // and pinning it to a dep-free `now` avoids re-setData churn (#4808).
    const now = Date.now();
    const cutoffMs = (now / 1000 - effectiveMaxAge * 60 * 60) * 1000;
    const infraCutoffMs = (now / 1000 - effectiveInfraMaxAge * 60 * 60) * 1000;
    return markerNodes.map(({ node, pos }) => {
      // #4899: dim infra survivors against the infra window (never fully faded
      // when the window is "never"), so a shown-but-old repeater isn't rendered
      // near-invisible on the globe.
      const isInfra = node.isMeshCore && isMeshCoreInfrastructureAdvType(node.advType);
      const lastHeardMs = node.lastHeard != null ? node.lastHeard * 1000 : null;
      // #5364/#5365 Phase 2: an aged-out aircraft shown by "Show aged-out"
      // gets the same fixed dim as the 2D marker, not the age fade.
      const opacity = isAgedOutAircraft(node)
        ? AGED_OUT_AIRCRAFT_OPACITY
        : node.isFavorite || (isInfra && infraNever)
          ? 1
          : markerAgeOpacity(now, isInfra ? infraCutoffMs : cutoffMs, lastHeardMs);
      return {
        key: unifiedNodeKey(node) ?? String(node.nodeNum ?? node.nodeId ?? node.user?.id),
        lat: pos.lat,
        lng: pos.lng,
        label: node.shortName ?? node.user?.shortName ?? undefined,
        // Match the 2D marker (#4808): hop color + glyph-family category + age dim.
        color: getHopColor(node.hopsAway ?? 999),
        category: categoryGlyphFamily(getNodeTypeCategory(node)),
        opacity,
      };
    });
  }, [markerNodes, effectiveMaxAge, effectiveInfraMaxAge, infraNever]);

  // Visible node numbers for gating the 3D neighbor/traceroute lines to the
  // rendered markers, matching 2D — also keeps a null-sourceId dashboard from
  // pulling every source's edges (#4808).
  const visible3DNodeNums = useMemo(
    () => new Set(nodesWithPosition.map(({ node }) => Number(node.nodeNum))),
    [nodesWithPosition],
  );

  // MeshCore analogue of `visible3DNodeNums` (#4808 follow-up): MeshCore nodes
  // have no nodeNum (the numeric set holds NaN for them), so their neighbor
  // edges are gated by the set of visible MeshCore public keys instead.
  const visible3DMeshCoreKeys = useMemo(
    () =>
      new Set(
        nodesWithPosition
          .filter(({ node }) => node.isMeshCore && typeof node.publicKey === 'string' && node.publicKey.length > 0)
          .map(({ node }) => node.publicKey as string),
      ),
    [nodesWithPosition],
  );

  // key → { node, pos } for resolving a clicked 3D marker back to its node so
  // the shared DashboardNodePopup can render on the 3D map too (#4808).
  const node3DByKey = useMemo(() => {
    const m = new Map<string, { node: (typeof nodesWithPosition)[number]['node']; pos: { lat: number; lng: number } }>();
    for (const { node, pos } of nodesWithPosition) {
      m.set(unifiedNodeKey(node) ?? String(node.nodeNum ?? node.nodeId ?? node.user?.id), { node, pos });
    }
    return m;
  }, [nodesWithPosition]);

  // #3636: measurement endpoints — nearest-node snapping picks from these.
  const measurePoints: MeasurePoint[] = markerNodes.map(({ node, pos }) => ({
    id: String(node.nodeId ?? node.user?.id ?? node.nodeNum),
    lat: pos.lat,
    lng: pos.lng,
    label: node.shortName ?? node.user?.shortName,
  }));

  // Own-node position per source for the polar grid. Resolved from the raw
  // `nodes` prop (not the age/transport-filtered marker list) so the grid center
  // survives even when the local node is stale or filtered off the map.
  const localNodeNumBySource = new Map<string, number | null | undefined>();
  for (const id of polarSourceIds) {
    localNodeNumBySource.set(id, sourceStatuses.get(id)?.nodeNum ?? null);
  }
  const ownNodePositions = getOwnNodePositions(nodes, localNodeNumBySource);
  const hasOwnNode = ownNodePositions.length > 0;

  // nodeNum → [lat, lng] map used to resolve traceroute hop positions. The
  // unified view merges per-source node rows by nodeNum (see mergeUnifiedSourceData
  // in useDashboardData.ts), so a single lookup table works across sources.
  // NOTE: `pos` here is the #4016 marker position, which for obscured low-precision
  // nodes is the within-cell OFFSET, not the true cell center. So neighbor/
  // traceroute polylines deliberately terminate at the (jittered) marker pin —
  // keeping edges visually attached to the markers. Only the accuracy Rectangle
  // re-derives the true center (getNodeLatLng) so the cell box stays put.
  const positionByNodeNum = useMemo(
    () =>
      buildLiveNodePositionMap(nodesWithPosition, ({ node, pos }) =>
        typeof node.nodeNum === 'number' ? { nodeNum: node.nodeNum, lat: pos.lat, lng: pos.lng } : null,
      ),
    [nodesWithPosition],
  );

  // publicKey → [lat, lng] for resolving MeshCore neighbor-link endpoints.
  // MeshCore nodes carry no meshtastic nodeNum; their stable identity (and the
  // key the neighbor edges reference) is the public key.
  const positionByPublicKey = useMemo(() => {
    const map = new Map<string, [number, number]>();
    for (const { node, pos } of nodesWithPosition) {
      if (node.isMeshCore && typeof node.publicKey === 'string' && node.publicKey.length > 0) {
        map.set(node.publicKey, [pos.lat, pos.lng]);
      }
    }
    return map;
  }, [nodesWithPosition]);

  // Lower-case key maps for the MeshCore path segments (Show Paths).
  const meshcorePathEnds = useMemo(() => {
    const pos = new Map<string, [number, number]>();
    const names = new Map<string, string>();
    for (const { node, pos: p } of nodesWithPosition) {
      if (!node.isMeshCore || typeof node.publicKey !== 'string' || node.publicKey.length === 0) continue;
      const k = node.publicKey.toLowerCase();
      pos.set(k, [p.lat, p.lng]);
      const name = node.longName || node.name || node.user?.longName;
      if (typeof name === 'string' && name) names.set(k, name);
    }
    return { pos, names };
  }, [nodesWithPosition]);

  // MeshCore neighbor links: one Polyline per edge whose BOTH endpoints resolve
  // to a currently-visible MeshCore node. Gated by the "Show Neighbors" toggle.
  // Endpoints are filtered through the same node pipeline above, so links to a
  // hidden node (stale / ignored / RF off) naturally drop out. Deduped by the
  // unordered {publicKey, neighborPublicKey} pair (shared `pairNeighborRecords`,
  // #6403; freshest direction wins) so the same link reported by multiple sources (Unified
  // view) draws once. Emits descriptors for the shared `NeighborLinksLayer` —
  // fixed cyan/dashed look preserved verbatim, no `children` (no popup).
  //
  // #4042 note: unlike the Meshtastic `neighborInfo` links below, MeshCore
  // neighbor edges (`meshcoreNeighbors`) carry no embedded per-edge lat/lng at
  // all — only `publicKey`/`neighborPublicKey`/`snr` (see meshcore_neighbor_info
  // schema + getNeighbors() repo query). Endpoints are already resolved
  // exclusively through `positionByPublicKey` (the rendered-marker-position
  // map below), so there is no stale-embedded-coordinate fallback to fix here.
  const meshcoreNeighborLinks = useMemo<NeighborLinkDescriptor[]>(() => {
    if (!showNeighborInfo) return [];
    // Untyped intermediate (publicKey/neighborPublicKey/positions/snr only —
    // no `edge` reference kept) so the dedup + descriptor steps below never
    // need an explicit `any`; matches the implicit-any the original inline
    // `for (const e of meshcoreNeighbors)` loop relied on.
    const withPositions: {
      publicKey: string;
      neighborPublicKey: string;
      a: [number, number];
      b: [number, number];
      snr: number | null;
      lastHeardSecs: number | null;
      timestamp: number | null;
    }[] = [];
    for (const e of (meshcoreNeighbors ?? [])) {
      const pk = e?.publicKey;
      const npk = e?.neighborPublicKey;
      if (typeof pk !== 'string' || typeof npk !== 'string') continue;
      const a = positionByPublicKey.get(pk);
      const b = positionByPublicKey.get(npk);
      if (!a || !b) continue;
      withPositions.push({
        publicKey: pk,
        neighborPublicKey: npk,
        a,
        b,
        snr: e?.snr ?? null,
        lastHeardSecs: e?.lastHeardSecs ?? null,
        timestamp: e?.timestamp ?? null,
      });
    }
    // #6403: pick the freshest direction per pair (not the first row), so the
    // link's opacity no longer flips between a stale and a current SNR.
    return pairNeighborRecords(withPositions).map(({ pairKey, primary }) => {
      const { a, b, snr } = primary;
      const positions: [[number, number], [number, number]] = [a, b];
      return {
        key: `mc-neighbor-${pairKey}`,
        positions,
        pathOptions: {
          color: '#06b6d4',
          weight: 1.5,
          opacity: snrToNeighborOpacity(snr),
          dashArray: '6 4',
        },
      };
    });
  }, [meshcoreNeighbors, positionByPublicKey, showNeighborInfo]);

  // Traceroute render segments: one TracerouteRenderSegment per hop, forward
  // AND return leg, built via the shared `decomposeTraceroute`.
  // `decomposeTraceroute` internally /4-scales `snrTowards`/`snrBack` — this
  // Dashboard's raw traceroute rows carry un-scaled SNR, unlike every other
  // consumer of this data — resolves #1862 snapshot positions ahead of live
  // `positionByNodeNum`, and gates the return leg on the #2051 guard. Empty
  // unless "Show Route Segments" or "Show Traceroute" is on. Each
  // traceroute's own key is prefixed onto the util's per-hop key
  // (`"forward:123-456"`) since multiple traceroute records can repeat the
  // same node pair and the util itself only decomposes one record at a time.
  // #5097 — memoized so `tracerouteRenderSegments` can list it as a dependency
  // without rebuilding every segment on each render.
  const transportFlags = useMemo(
    () => ({ showRfNodes, showUdpNodes, showMqttNodes }),
    [showRfNodes, showUdpNodes, showMqttNodes],
  );
  // All three on means the filter can remove nothing — skip the per-hop work.
  const transportFilterActive = !transportFilterIsInert(transportFlags);

  const tracerouteRenderSegments = useMemo<TracerouteRenderSegment[]>(() => {
    if (!showPaths && !showRoute) return [];
    // Map Features age slider (#3322): hide traceroutes/route segments older
    // than the chosen age. Default (slider at max) keeps the prior behavior.
    const trCutoffMs = Date.now() - effectiveMaxAge * 60 * 60 * 1000;
    const segs: TracerouteRenderSegment[] = [];
    for (const tr of (traceroutes ?? [])) {
      const trTimestamp = Number(tr?.timestamp ?? tr?.createdAt ?? 0);
      if (trTimestamp && trTimestamp < trCutoffMs) continue;
      const fromNum = Number(tr?.fromNodeNum);
      const toNum = Number(tr?.toNodeNum);
      if (!Number.isFinite(fromNum) || !Number.isFinite(toNum)) continue;
      const snapshot = parseSnapshotRoutePositions(tr?.routePositions);
      // #4162: gate on the rendered-marker map (`positionByNodeNum` is built
      // from `nodesWithPosition`, which excludes hidden/aged nodes) so route
      // segments never dangle to a node that has no marker.
      const resolvePosition = (nodeNum: number): [number, number] | null =>
        resolveSegmentPosition(nodeNum, snapshot, positionByNodeNum, true);
      const keyPrefix = `tr-${tr.sourceId ?? 'x'}-${tr.id}`;
      const decomposed = decomposeTraceroute(
        {
          fromNodeNum: fromNum,
          toNodeNum: toNum,
          route: tr?.route,
          routeBack: tr?.routeBack,
          snrTowards: tr?.snrTowards,
          snrBack: tr?.snrBack,
          timestamp: tr?.timestamp,
          createdAt: tr?.createdAt,
        },
        { resolvePosition },
      );
      // #5097 — Show RF / UDP / MQTT. One traceroute per iteration, so a hop's
      // class is this record's transport unless the hop's own unknown-SNR
      // sentinel says MQTT. Same rule the neighbor links above use, and the
      // same rule `useTraceroutePaths` applies on the Nodes map.
      const recordClass = tracerouteTransportClass(tr);
      for (const seg of decomposed) {
        if (
          transportFilterActive &&
          !segmentPassesTransportFilter([hopTransportClass(recordClass, seg.isMqtt)], transportFlags)
        ) {
          continue;
        }
        segs.push({ ...seg, key: `${keyPrefix}-${seg.key}` });
      }
    }
    return segs;
  }, [traceroutes, positionByNodeNum, showPaths, showRoute, effectiveMaxAge, transportFilterActive, transportFlags]);

  const hasNodes = nodesWithPosition.length > 0;

  // Node marker descriptors for the shared NodeMarkersLayer (#4047 Phase 4,
  // WP5) — the layer owns spiderfy wiring, stable icon/position caches,
  // removal reconciliation, OMS-click popup-open, and the `_openPopup` strip
  // that used to be duplicated inline here. `key` doubles as the spiderfier
  // tracking key (prefer the cross-source identity, fall back to nodeId so
  // MeshCore (no nodeNum) and unmerged rows still register).
  //
  // Memoized, and each descriptor (with its <Popup> element) is reused per key
  // while its node object, position and opacity are unchanged, so the
  // memoized markers in NodeMarkersLayer skip every node a poll didn't touch.
  const markerDescriptorCacheRef = useRef<Map<string, {
    node: unknown;
    lat: number;
    lng: number;
    opacity: number;
    ctx: string;
    onSelect: typeof onNodeSourceSelect;
    descriptor: NodeMarkerDescriptor;
  }>>(new Map());
  const nodeMarkers: NodeMarkerDescriptor[] = useMemo(() => {
    const prevCache = markerDescriptorCacheRef.current;
    const nextCache: typeof prevCache = new Map();
    // #6125: the per-source ring flag and the source ordering both change the
    // ring colour without changing the node reference, so they belong in `ctx`
    // — the per-marker cache below reuses a descriptor whenever `node` and
    // `ctx` match, so a toggle flip must invalidate every cached entry.
    const ctx = `${aircraftDisplayMode}|${mapPinStyle}|${mapPinColorMode}|${colorNodesBySource && isUnified ? 1 : 0}|${colorSourceIds.join(',')}|${colorNodesByGateway && isUnified ? 1 : 0}|${gatewayIds.join(',')}`;
    const descriptors = markerNodes.map(({ node, pos }): NodeMarkerDescriptor => {
      const hops = node.hopsAway ?? 999;
      const shortName = node.shortName ?? node.user?.shortName;
      const nodeId = node.nodeId ?? node.user?.id;
      // #6008: shared infrastructure rule (ROUTER, ROUTER_LATE, CLIENT_BASE and
      // the deprecated router roles), matching every other map surface. The role
      // category drives the glyph or corner badge, and is in iconSig below so the
      // icon cache tells it apart from a plain client with the same hops/name.
      const { isRouter, roleCategory } = markerRoleProps(node);
      // MeshCore nodes carry nodeNum 0 (they have no meshtastic nodeNum), so the
      // `${sourceId}:${nodeNum}` scheme would collapse EVERY MeshCore node on a
      // source onto the same key — React's duplicate-key reconciliation then
      // duplicates markers and leaks them across source switches (#4234: MeshCore
      // ghost markers visible on every source's map). Key them by their public-key
      // identity instead.
      const markerKey = String(
        node.isMeshCore
          ? unifiedNodeKey(node) ?? nodeId ?? node.publicKey
          : node.sourceId != null && node.nodeNum != null
            ? `${node.sourceId}:${node.nodeNum}`
            : nodeId ?? node.nodeNum,
      );
      // #3886: fade markers by recency instead of a flat opacity — full when
      // freshly heard, fading toward a floor as lastHeard nears the age cutoff
      // (cutoffTime, seconds). Favorites bypass the age gate above so they stay
      // fully opaque regardless of age. NOTE: here a missing lastHeard yields
      // full opacity ("assume fresh"), which differs on purpose from Map
      // Analysis where a missing timestamp sits at the floor — the Dashboard
      // already age-gates upstream, so anything that reaches this loop is
      // presumed current.
      // Rounded to 0.01 (no visible difference) so a 15 s poll, which moves
      // `nowMs` a hair, doesn't hand every marker a new opacity.
      const ageOpacity = node.isFavorite
        ? 1
        : Math.round(markerAgeOpacity(
            nowMs,
            cutoffTime * 1000,
            node.lastHeard != null ? node.lastHeard * 1000 : null,
          ) * 100) / 100;

      // Likely-aircraft badge (#5364/#5365 Phase 1 WP4): 'show' never marks.
      // An aged-out aircraft (Phase 2, only here when "Show aged-out" is on) is
      // always badged and dimmed so it reads as "not current".
      const agedOut = isAgedOutAircraft(node);
      const markAircraft = agedOut || (aircraftDisplayMode !== 'show' && node.likelyAircraft === true);
      const opacity = agedOut ? AGED_OUT_AIRCRAFT_OPACITY : ageOpacity;

      const cached = prevCache.get(markerKey);
      if (
        cached &&
        cached.node === node &&
        cached.lat === pos.lat &&
        cached.lng === pos.lng &&
        cached.opacity === opacity &&
        cached.ctx === ctx &&
        cached.onSelect === onNodeSourceSelect
      ) {
        nextCache.set(markerKey, cached);
        return cached.descriptor;
      }

      // #6125/#6175: the marker ring colour. Off / By source / By gateway are a
      // single 3-state mode (the two context booleans are mutually exclusive),
      // so at most one path produces a colour. "By source" is unchanged from
      // #6125; "By gateway" rings by the node's most-recent gateway (#6175).
      // Folded into iconSig so the icon rebuilds when the mode flips or a node's
      // source/gateway changes; NEVER folded into opacity/selection.
      const sourceRingColor = colorNodesByGateway
        ? nodeGatewayRingColor(colorNodesByGateway, isUnified, (node as { gateways?: NodeGatewayRef[] }).gateways, gatewayIds)
        : nodeSourceRingColor(colorNodesBySource, isUnified, node.sourceId, colorSourceIds);

      const descriptor: NodeMarkerDescriptor = {
        key: markerKey,
        position: [pos.lat, pos.lng],
        iconSig: `${hops}|${node.isLocal ? 'L' : ''}|${shortName ?? ''}|${isRouter ? 1 : 0}|${roleCategory}|${node.isUnmessagable ? 1 : 0}|${markAircraft ? 1 : 0}|${mapPinStyle}|${mapPinColorMode}|${sourceRingColor ?? ''}`,
        buildIcon: () =>
          applyNodeSourceRing(createNodeIcon({
            variant: 'meshtastic',
            hops,
            isSelected: false,
            isLocal: node.isLocal === true,
            isRouter,
            roleCategory,
            isUnmessagable: !!node.isUnmessagable,
            isLikelyAircraft: markAircraft,
            shortName,
            showLabel: true,
            pinStyle: mapPinStyle,
            colorMode: mapPinColorMode,
            nodeNum: Number.isFinite(Number(node.nodeNum)) ? Number(node.nodeNum) : undefined,
          }), sourceRingColor),
        opacity,
        children: (
          <Popup>
            <DashboardNodePopup node={node} pos={pos} onSourceSelect={onNodeSourceSelect} />
          </Popup>
        ),
      };
      nextCache.set(markerKey, {
        node,
        lat: pos.lat,
        lng: pos.lng,
        opacity,
        ctx,
        onSelect: onNodeSourceSelect,
        descriptor,
      });
      return descriptor;
    });
    markerDescriptorCacheRef.current = nextCache;
    return descriptors;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #6125/#6175 colorSourceIds/gatewayIds are fresh arrays each render (see line ~255), listed by their stable join like the sourceColorFor callback above (#4835); isUnified/colorNodesBySource/colorNodesByGateway drive the ring and are plain values.
  }, [markerNodes, nowMs, cutoffTime, aircraftDisplayMode, mapPinStyle, mapPinColorMode, onNodeSourceSelect, colorNodesBySource, colorNodesByGateway, isUnified, colorSourceIds.join(','), gatewayIds.join(',')]);

  // Position accuracy regions — drawn from precision_bits, mirroring NodesTab.
  // Shares the cell geometry with Map Analysis via `precisionCellBounds`. Uses
  // the shared layer's canonical gray default (#4047 Phase 7 WP7) — no
  // `pathOptions` override needed since it's byte-identical to the prior inline
  // style.
  const accuracyRegions: AccuracyRegionDescriptor[] = showAccuracyRegions
    ? nodesWithPosition
        .filter(({ node }) => hasAccuracyCell(viewerPrecisionBits(node.positionPrecisionBits, publicView.active), !publicView.active && node.positionIsOverride))
        .map(({ node }) => {
          // Center on the node's TRUE reported position, not the offset marker
          // pos, so the offset marker reads as sitting inside its cell (#4016).
          const center = getNodeLatLng(node);
          if (!center) return null;
          const bounds = precisionCellBounds(center.lat, center.lng, viewerPrecisionBits(node.positionPrecisionBits, publicView.active) as number);
          return {
            key: `accuracy-${node.nodeNum ?? node.nodeId ?? node.user?.id}`,
            bounds,
          };
        })
        .filter((d): d is AccuracyRegionDescriptor => d !== null)
    : [];

  // Meshtastic neighbor links, transport-filtered by the Map Features toggles.
  // Emits descriptors for the shared `NeighborLinksLayer` (#4047 Phase 7 WP7) —
  // bidirectional solid vs unidirectional dashed transport-colored look and the
  // `DashboardNeighborPopup` popup preserved verbatim.
  //
  // #4042: endpoints are resolved through `resolveMapEndpoint` against
  // `positionByNodeNum` (the same rendered-marker-position map traceroute
  // hops use, built above from `nodesWithPosition`) rather than the link's
  // own embedded lat/lng. When a node appears on multiple sources at
  // different GPS coordinates, the marker renders at the merged position,
  // but the neighbor record carries source-specific coordinates — preferring
  // the rendered marker position keeps the line's end attached to the pin.
  // The embedded coordinates remain a fallback for a node that currently has
  // no marker on the map (filtered off by age/transport/etc).
  const meshtasticNeighborLinks: NeighborLinkDescriptor[] = showNeighborInfo
    ? neighborInfo
        .filter((link: any) => {
          const tc = link.transportClass ?? 'rf';
          if (tc === 'mqtt' && !showMqttNodes) return false;
          if (tc === 'udp' && !showUdpNodes) return false;
          if (tc === 'rf' && !showRfNodes) return false;
          return true;
        })
        .map((link: any, idx: number): NeighborLinkDescriptor | null => {
          const nodeEndpoint = resolveMapEndpoint(positionByNodeNum, link.nodeNum, link.nodeLatitude, link.nodeLongitude);
          const neighborEndpoint = resolveMapEndpoint(positionByNodeNum, link.neighborNodeNum, link.neighborLatitude, link.neighborLongitude);
          // Skip if either endpoint has no resolvable position (no marker AND no embedded coords).
          if (!nodeEndpoint || !neighborEndpoint) {
            return null;
          }

          const positions: [[number, number], [number, number]] = [nodeEndpoint, neighborEndpoint];

          const tc = link.transportClass ?? 'rf';
          const colorByTransport = tc === 'mqtt' ? '#22c55e' : tc === 'udp' ? '#f97316' : 'blue';
          const pathOptions: PathOptions = link.bidirectional
            ? { color: colorByTransport, weight: 2, opacity: 0.6 }
            : { color: colorByTransport, weight: 1, opacity: 0.6, dashArray: '5, 5' };

          // Stable key by canonical node-pair (not array index) so the deduped
          // line keeps its identity across polls.
          const pairKey = link.nodeNum != null && link.neighborNodeNum != null
            ? `${Math.min(Number(link.nodeNum), Number(link.neighborNodeNum))}-${Math.max(Number(link.nodeNum), Number(link.neighborNodeNum))}`
            : `idx-${idx}`;

          return {
            key: `neighbor-link-${pairKey}`,
            positions,
            pathOptions,
            children: (
              <Popup>
                <DashboardNeighborPopup link={link} />
              </Popup>
            ),
          };
        })
        .filter((d): d is NeighborLinkDescriptor => d !== null)
    : [];

  return (
    <GatewayNameContext.Provider value={gatewayNameIndex}>
    <div className="dashboard-map-container" style={{ position: 'relative' }}>
      {effective3D ? (
        <>
          {/* #4704: 3D terrain surface. Shows nodes + traceroute + neighbor
              lines only (v1 non-goals: waypoints, ATAK, polar grid, accuracy
              regions, GeoJSON, measure tool). The tileset selector is a sibling
              because Base3DMap can't host it. */}
          <Map3DView
            center={[defaultCenter.lat, defaultCenter.lng]}
            zoom={hasConfiguredDefaultCenter ? defaultMapCenterZoom : 10}
            basemap={basemap3D}
            terrainTileUrl={terrainTileUrl}
            nodes={node3DFeatures}
            sourceIds={polarSourceIds}
            showNeighbors={showNeighborInfo}
            showTraceroutes={showPaths || showRoute}
            showCrossSourceLinks={showCrossSourceLinks === true && polarSourceIds.length > 0}
            showTracerouteConfirmedLinks={showCrossSourceLinks === true && showTracerouteConfirmedLinks === true && polarSourceIds.length > 0}
            lookbackHours={effectiveMaxAge}
            visibleNodeNums={visible3DNodeNums}
            visibleMeshCoreKeys={visible3DMeshCoreKeys}
            renderPopup={(key) => {
              const entry = node3DByKey.get(key);
              return entry ? (
                <DashboardNodePopup node={entry.node} pos={entry.pos} onSourceSelect={onNodeSourceSelect} />
              ) : null;
            }}
            onUnsupported={() => setViewMode('2d')}
          />
        </>
      ) : (
      <BaseMap
        center={[defaultCenter.lat, defaultCenter.lng]}
        zoom={hasConfiguredDefaultCenter ? defaultMapCenterZoom : 10}
        tilesetId={tilesetId}
        cartoApiKey={cartoApiKey}
        customTilesets={customTilesets}
        styleJson={activeStyleJson ?? undefined}
        zoomControl
      >
        {measureActive && (
          <MeasureDistanceController
            active={measureActive}
            points={measurePoints}
            onExit={() => setMeasureActive(false)}
          />
        )}

        <MapBoundsUpdater positions={nodePositions} sourceId={sourceId} skip={hasConfiguredDefaultCenter} />
        <FitAllNodesController request={fitRequest} positions={nodePositions} />

        {geoJsonLayers.length > 0 && <GeoJsonOverlay layers={geoJsonLayers} />}

        {/* Polar grid — one per source with a known own-node position, each in
            that source's color so overlapping grids stay distinguishable (#3971). */}
        {showPolarGrid && ownNodePositions.map((op) => (
          <PolarGridOverlay
            key={`polar-${op.sourceId}`}
            center={{ lat: op.lat, lng: op.lng }}
            color={resolveSourceColor(op.sourceId, colorSourceIds)}
          />
        ))}

        {showWaypoints && <DashboardWaypoints sourceId={sourceId} />}

        {/* #5686: local map markers, view-only here (edit them on a source's map). */}
        {showLocalMarkers && <LocalMarkers sourceId={sourceId} />}

        {showAtakContacts && <DashboardAtakContacts sourceId={sourceId} />}

        {/* Flight trails (#5364/#5365 Phase 3), below the node markers. */}
        {showAircraftTrails && (
          <AircraftTrailsLayer
            trails={aircraftTrailLayer.trails}
            formatTooltip={aircraftTrailLayer.formatTooltip}
          />
        )}

        <NodeMarkersLayer markers={nodeMarkers} />

        {/* Position accuracy regions — shared layer, canonical gray. */}
        <AccuracyRegionsLayer regions={accuracyRegions} />

        {/* Route segments — thin SNR-colored hop polylines (shared render
            layer). MQTT/unknown-SNR hops dash and get the distinguishing
            mqttColor, matching every other traceroute renderer. */}
        {showPaths && (
          <TraceroutePathsLayer
            segments={tracerouteRenderSegments}
            snrColors={overlayColors.snrColors}
            mqttColor={overlayColors.mqttSegment}
            colorMode="snr"
            weight={2}
            opacity={0.85}
            dashMode="mqtt-unknown"
          />
        )}

        {/* Traceroute overlay — thicker fixed-yellow highlight on top of the
            segments above. Highlight, not a data encoding, so it never dashes. */}
        {showRoute && (
          <TraceroutePathsLayer
            segments={tracerouteRenderSegments}
            snrColors={overlayColors.snrColors}
            colorMode="fixed"
            fixedColor="#facc15"
            weight={4}
            opacity={0.6}
            dashMode="never"
          />
        )}

        {/* MeshCore path segments learned from received relay paths. */}
        {showPaths && meshcorePathLinks.length > 0 && (
          <MeshCorePathLinksLayer
            links={meshcorePathLinks}
            positionByKey={meshcorePathEnds.pos}
            nameByKey={meshcorePathEnds.names}
          />
        )}

        {/* MeshCore neighbor links — cyan dashed, resolved by public key. */}
        <NeighborLinksLayer links={meshcoreNeighborLinks} />

        {/* Meshtastic neighbor links — transport-colored, bidirectional solid vs
            unidirectional dashed. */}
        <NeighborLinksLayer links={meshtasticNeighborLinks} />

        {/* Cross-source "heard here" edges (#5561). Mounted only while on, so
            it fetches nothing when off. */}
        {/* Live packet traffic (#4835): mounted only while on. */}
        {showPacketFlights && polarSourceIds.length > 0 && (
          <PacketFlightsLayer
            sourceIds={polarSourceIds}
            nodes={packetFlightNodes}
            maxPerSecond={packetFlightRate}
            sourceColor={packetFlightSourceColor}
            onStatsChange={setPacketFlightsStats}
          />
        )}
        {showCrossSourceLinks && polarSourceIds.length > 0 && (
          <CrossSourceLinksLayer enabled sourceIds={polarSourceIds} lookbackHours={effectiveMaxAge} />
        )}

        {/* Traceroute-confirmed reciprocal links (#5580): a sub-layer of the
            one above. Mounted only while both toggles are on. */}
        {showCrossSourceLinks && showTracerouteConfirmedLinks && polarSourceIds.length > 0 && (
          <TracerouteConfirmedLinksLayer enabled sourceIds={polarSourceIds} lookbackHours={effectiveMaxAge} />
        )}

        {/* Tropospheric ducting overlay (#5734): one atmosphere for every
            source. Mounted only while on. */}
        {showDucting === true && (
          <DuctingLayer hoursAhead={ductingHoursAhead ?? 0} />
        )}
      </BaseMap>
      )}

      {/* Polar grid legend — names each source whose grid is drawn, with its
          color swatch, so overlapping grids on the Unified map aren't confused.
          2D only: the 3D surface doesn't draw the polar grid. */}
      {!effective3D && showPolarGrid && ownNodePositions.length > 0 && (
        <div className="dashboard-polar-grid-legend" role="note" aria-label="Polar grid sources">
          <div className="dashboard-polar-grid-legend__title">Polar Grid</div>
          {ownNodePositions.map((op) => (
            <div key={`legend-${op.sourceId}`} className="dashboard-polar-grid-legend__row">
              <span
                className="dashboard-polar-grid-legend__swatch"
                style={{ background: getSourceColor(op.sourceId, colorSourceIds) }}
              />
              <span className="dashboard-polar-grid-legend__name">
                {sourceNameById.get(op.sourceId) ?? op.sourceId}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* #6125: source → colour key for the per-source ring. Reuses the polar
          grid legend's styling. Shown only on the Unified map while the toggle
          is on; moved to the top-left when the polar-grid legend already holds
          the bottom-left corner so the two never overlap. */}
      {isUnified && colorNodesBySource && colorSourceIds.length > 0 && (
        <div
          className="dashboard-polar-grid-legend dashboard-source-color-legend"
          role="note"
          aria-label="Node source colours"
          style={
            !effective3D && showPolarGrid && ownNodePositions.length > 0
              ? { bottom: 'auto', top: 12 }
              : undefined
          }
        >
          <div className="dashboard-polar-grid-legend__title">
            {t('map.colorNodesBySource', 'Colour nodes by source')}
          </div>
          {colorSourceIds.map((sid) => (
            <div key={`src-color-${sid}`} className="dashboard-polar-grid-legend__row">
              <span
                className="dashboard-polar-grid-legend__swatch"
                style={{ background: getSourceColor(sid, colorSourceIds) }}
              />
              <span className="dashboard-polar-grid-legend__name">
                {sourceNameById.get(sid) ?? sid}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* #6175: gateway → colour key for the per-gateway ring. Mirrors the
          source-colour legend above; shown only on the Unified map while the
          gateway mode is on and some node carries gateway membership. */}
      {isUnified && colorNodesByGateway && gatewayIds.length > 0 && (
        <div
          className="dashboard-polar-grid-legend dashboard-source-color-legend"
          role="note"
          aria-label="Node gateway colours"
          style={
            !effective3D && showPolarGrid && ownNodePositions.length > 0
              ? { bottom: 'auto', top: 12 }
              : undefined
          }
        >
          <div className="dashboard-polar-grid-legend__title">
            {t('map.colorNodesByGateway', 'Colour nodes by gateway')}
          </div>
          {gatewayIds.map((gid) => (
            <div key={`gw-color-${gid}`} className="dashboard-polar-grid-legend__row">
              <span
                className="dashboard-polar-grid-legend__swatch"
                style={{ background: getSourceColor(gid, gatewayIds) }}
              />
              <span className="dashboard-polar-grid-legend__name" title={gid}>
                {gatewayLegendText(resolveGatewayLabel(gid, null, gatewayNameIndex))}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Unified map controls sidebar (#4909): Features toggles + Hops legend +
          tileset picker in one collapsible right-edge panel (full-screen on
          mobile) instead of independently-floating, overlapping panels. */}
      <MapSidebar storageKey="mm-dashboard-map-sidebar" title="Map controls">
        <div className="map-controls-body">
          <div className="map-controls-header">
            <div className="map-controls-title">Features</div>
            {/* Zoom to fit all nodes (#4898). In the header so it stays reachable
                when the panel is collapsed — a one-tap re-frame. */}
            <button
              className="map-controls-fit-btn"
              onClick={() => setFitRequest(n => n + 1)}
              disabled={nodePositions.length === 0}
              title={
                nodePositions.length === 0
                  ? 'No positioned nodes to zoom to'
                  : `Zoom to fit all ${nodePositions.length} positioned nodes`
              }
              aria-label="Zoom to fit all nodes"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <UiIcon name="fitBounds" size={16} />
            </button>
            <MapRepeatersOnlyToggle active={showRepeatersOnly} onChange={setShowRepeatersOnly} />
          </div>
          <>
          {/* #3636: node-to-node LOS distance measurement toggle. Needs at least
              two positioned nodes to be meaningful. */}
          <label className="map-control-item" title={unavailableIn3DTitle ?? 'Measure straight-line distance between two nodes'}>
            <input
              type="checkbox"
              checked={measureActive}
              disabled={effective3D || measurePoints.length < 2}
              onChange={(e) => setMeasureActive(e.target.checked)}
            />
            <span>Measure Distance</span>
          </label>
          {/* #4704: 2D/3D toggle — only offered when the server can serve DEM
              terrain tiles (elevation enabled + terrarium tiles). */}
          {canUse3D && (
            <label className="map-control-item" title="Show terrain in a pitched 3D view">
              <input
                type="checkbox"
                checked={viewMode === '3d'}
                onChange={(e) => setViewMode(e.target.checked ? '3d' : '2d')}
              />
              <span>3D Terrain</span>
            </label>
          )}
          {/* Map Features age filter (#3322, #5344): hides node markers,
              traceroutes, and route segments older than the chosen age.
              Shared with NodesTab; can only narrow the Settings window. */}
          <MapAgeFilterControl
            maxNodeAgeHours={maxNodeAgeHours}
            effectiveMaxAgeHours={effectiveMaxAge}
            onChange={setMapMaxAgeHours}
          />
          {/* Likely aircraft (#5364/#5365 Phase 1 WP4): shared with NodesTab so
              Show/Mark/Hide can't drift between panels. */}
          <MapAircraftDisplayControl
            mode={aircraftDisplayMode}
            onChange={setAircraftDisplayMode}
            aircraftCount={aircraftCountOnMap}
            showAgedOut={showAgedOutAircraft}
            onShowAgedOutChange={setShowAgedOutAircraft}
            agedOutCount={agedOutCountOnMap}
            showTrails={showAircraftTrails}
            onShowTrailsChange={setShowAircraftTrails}
            trailHours={aircraftTrailHours}
            onTrailHoursChange={setAircraftTrailHours}
          />
          <label className="map-control-item">
            <input
              type="checkbox"
              checked={showPaths}
              onChange={(e) => setShowPaths(e.target.checked)}
            />
            <span>Show Route Segments</span>
          </label>
          <label className="map-control-item">
            <input
              type="checkbox"
              checked={showRoute}
              onChange={(e) => setShowRoute(e.target.checked)}
            />
            <span>Show Traceroute</span>
          </label>
          <label className="map-control-item">
            <input
              type="checkbox"
              checked={showNeighborInfo}
              onChange={(e) => setShowNeighborInfo(e.target.checked)}
            />
            <span>Show Neighbors</span>
          </label>
          <label
            className="map-control-item"
            title={t(
              'map.cross_source.toggle_hint',
              'One-way edges: one of your sources was heard by another. Dotted = likely relay (inferred). Dashed = heard by an MQTT gateway.',
            )}
          >
            <input
              type="checkbox"
              checked={showCrossSourceLinks === true}
              onChange={(e) => setShowCrossSourceLinks(e.target.checked)}
            />
            <span>{t('map.cross_source.toggle', 'Show Cross-Source Links')}</span>
          </label>
          {/* #5580: sub-toggle, offered only while the parent is on. */}
          {showCrossSourceLinks === true && (
            <label
              className={`map-control-item ${subToggleStyles.subToggle}`}
              title={t('map.traceroute_confirmed.toggle_hint', 'Links between one of your radios and a remote node that a traceroute used both ways: out and back through the same neighbour. Double-headed, dash-dot. Read from stored traceroutes; sends none.')}
            >
              <input
                type="checkbox"
                checked={showTracerouteConfirmedLinks === true}
                onChange={(e) => setShowTracerouteConfirmedLinks(e.target.checked)}
              />
              <span>{t('map.traceroute_confirmed.toggle', 'Traceroute-Confirmed Links')}</span>
            </label>
          )}
          {/* #4835: live packet traffic (dots flying to the receiver). */}
          <PacketFlightsControl
            checked={showPacketFlights === true}
            onCheckedChange={setShowPacketFlights}
            rate={packetFlightRate ?? 0}
            onRateChange={setPacketFlightRate}
            stats={packetFlightsStats}
            disabledTitle={unavailableIn3DTitle}
          />
          {/* #5734: tropospheric ducting overlay. Renders nothing unless an
              admin turned the overlay on. */}
          <DuctingControl
            checked={showDucting === true}
            onCheckedChange={setShowDucting}
            hoursAhead={ductingHoursAhead ?? 0}
            onHoursAheadChange={setDuctingHoursAhead}
            disabledTitle={unavailableIn3DTitle}
          />
          <label className="map-control-item" title={unavailableIn3DTitle}>
            <input
              type="checkbox"
              checked={showAccuracyRegions}
              disabled={effective3D}
              onChange={(e) => setShowAccuracyRegions(e.target.checked)}
            />
            <span>Show Accuracy Regions</span>
          </label>
          {/* #5177: obscured low-precision nodes are drawn at a stable offset
              inside their accuracy cell so same-cell markers don't stack
              (#4016/#4155). A reporter compared a pin to the node's reported
              GPS on OpenStreetMap and read that as the map lying, so it's now
              a choice. Off = every node sits exactly where it said it was. */}
          <label
            className="map-control-item"
            title="Offset low-precision nodes within their accuracy area so same-cell markers do not stack. Turn off to pin every node at exactly the position it reported."
          >
            <input
              type="checkbox"
              checked={spreadNodes}
              onChange={(e) => setSpreadNodes(e.target.checked)}
            />
            <span>Spread Nodes</span>
          </label>
          {/* #6125/#6175: coloured ring around each node marker — Off / By source
              / By gateway, a single 3-state mode. Unified map only (a
              single-source map has one colour, so the ring carries no
              information there). Keeps the role glyph and age opacity intact.
              "By gateway" needs the MQTT packet log enabled to have any data;
              with it off the gateway domain is empty and the ring draws
              nothing, so the map behaves exactly like "Off". */}
          {isUnified && (
            <div
              className="map-control-item map-control-item-group"
              role="radiogroup"
              aria-label={t('map.colorNodesBy', 'Colour nodes by')}
            >
              <span className="map-control-group-title">{t('map.colorNodesBy', 'Colour nodes by')}</span>
              <label
                className="map-control-subitem"
                title={t('map.colorNodesOffHelp', 'Draw no ring — every node marker keeps its role colour only.')}
              >
                <input
                  type="radio"
                  name="colorNodesMode"
                  checked={!colorNodesBySource && !colorNodesByGateway}
                  onChange={() => { setColorNodesBySource(false); setColorNodesByGateway(false); }}
                />
                <span>{t('map.colorNodesOff', 'Off')}</span>
              </label>
              <label
                className="map-control-subitem"
                title={t('map.colorNodesBySourceHelp', 'Draw a coloured ring around each node marker in its source’s colour, matching the colours used in Unified Messages and the map legend. The role glyph and age fade stay unchanged.')}
              >
                <input
                  type="radio"
                  name="colorNodesMode"
                  checked={colorNodesBySource && !colorNodesByGateway}
                  onChange={() => setColorNodesBySource(true)}
                />
                <span>{t('map.colorNodesBySource', 'Colour nodes by source')}</span>
              </label>
              <label
                className="map-control-subitem"
                title={t('map.colorNodesByGatewayHelp', 'Draw a coloured ring around each node in the colour of the gateway that last relayed it. Needs an MQTT source with the packet monitor enabled. A node heard by several gateways rings by its most recent one.')}
              >
                <input
                  type="radio"
                  name="colorNodesMode"
                  checked={colorNodesByGateway}
                  onChange={() => setColorNodesByGateway(true)}
                />
                <span>{t('map.colorNodesByGateway', 'Colour nodes by gateway')}</span>
              </label>
            </div>
          )}
          {/* RF/UDP/MQTT transport toggles have no meaning on an MQTT-only
              source (mqtt_bridge/mqtt_broker) — every node there arrived
              over MQTT, so the filter is skipped outright above and the
              controls are hidden rather than offering a toggle that can
              only blank the map (#5283 review). */}
          {!isMqttOnlySource && (
            <>
              <label className="map-control-item">
                <input
                  type="checkbox"
                  checked={showRfNodes}
                  onChange={(e) => setShowRfNodes(e.target.checked)}
                />
                <span>Show RF</span>
              </label>
              <label className="map-control-item">
                <input
                  type="checkbox"
                  checked={showUdpNodes}
                  onChange={(e) => setShowUdpNodes(e.target.checked)}
                />
                <span>Show UDP</span>
              </label>
              <label className="map-control-item">
                <input
                  type="checkbox"
                  checked={showMqttNodes}
                  onChange={(e) => setShowMqttNodes(e.target.checked)}
                />
                <span>Show MQTT</span>
              </label>
            </>
          )}
          <label className="map-control-item" title={unavailableIn3DTitle}>
            <input
              type="checkbox"
              checked={showWaypoints}
              disabled={effective3D}
              onChange={(e) => setShowWaypoints(e.target.checked)}
            />
            <span>Show Waypoints</span>
          </label>
          <label className="map-control-item" title={unavailableIn3DTitle}>
            <input
              type="checkbox"
              checked={showLocalMarkers}
              disabled={effective3D}
              onChange={(e) => setShowLocalMarkers(e.target.checked)}
            />
            <span>Show Local Markers</span>
          </label>
          <label className="map-control-item" title={unavailableIn3DTitle}>
            <input
              type="checkbox"
              checked={showAtakContacts}
              disabled={effective3D}
              onChange={(e) => setShowAtakContacts(e.target.checked)}
            />
            <span>Show ATAK Contacts</span>
          </label>
          {/* #5578: MeshCore only — offered when the map holds MeshCore nodes. */}
          {hasMeshCoreNodes && (
            <label
              className="map-control-item"
              title={t(
                'map.hidePositionlessAdvertsHelp',
                'Hide MeshCore nodes whose latest advert carried no position. They are otherwise drawn at their last known position. Nodes with a live telemetry position stay.',
              )}
            >
              <input
                type="checkbox"
                checked={hidePositionlessAdverts}
                onChange={(e) => setHidePositionlessAdverts(e.target.checked)}
              />
              <span>{t('map.hidePositionlessAdverts', 'Hide nodes without a current position advert')}</span>
            </label>
          )}
          <label className="map-control-item" title={unavailableIn3DTitle}>
            <input
              type="checkbox"
              checked={showPolarGrid && hasOwnNode}
              disabled={effective3D || !hasOwnNode}
              onChange={(e) => setShowPolarGrid(e.target.checked)}
            />
            <span title={unavailableIn3DTitle ?? (!hasOwnNode ? 'No source has a known own-node position' : undefined)}>
              Show Polar Grid
            </span>
          </label>
          <label className="map-control-item">
            <input
              type="checkbox"
              checked={showTileSelector}
              onChange={(e) => setShowTileSelector(e.target.checked)}
            />
            <span>Show Tile Selection</span>
          </label>
          <label className="map-control-item" title={unavailableIn3DTitle}>
            <input
              type="checkbox"
              checked={showLegend}
              disabled={effective3D}
              onChange={(e) => setShowLegend(e.target.checked)}
            />
            <span>Show Legend</span>
          </label>
          {/* GeoJSON overlay layers — per-layer on/off, mirroring NodesTab. */}
          {geoJsonLayers.map(layer => (
            <label key={layer.id} className="map-control-item" title={unavailableIn3DTitle}>
              <input
                type="checkbox"
                checked={layer.visible}
                disabled={effective3D}
                onChange={(e) => toggleGeoJsonLayer(layer.id, e.target.checked)}
              />
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <span style={{
                  display: 'inline-block', width: '8px', height: '8px',
                  borderRadius: '50%', backgroundColor: layer.style.color,
                }} />
                {layer.name}
              </span>
            </label>
          ))}
          </>
        </div>
        {/* Hops legend + tileset picker now live in the same sidebar (#4909). */}
        {!effective3D && showLegend && (
          // #6008: list the Meshtastic role markers when any Meshtastic node is
          // on the map (a MeshCore-only dashboard has no use for them).
          <MapLegend embedded showRoleMarkers={markerNodes.some(({ node }) => !node.isMeshCore)} />
        )}
        {showTileSelector && (
          <TilesetSelector selectedTilesetId={tilesetId} onTilesetChange={setMapTileset} embedded />
        )}
      </MapSidebar>

      {isLoading && <MapLoadingOverlay />}

      {!isLoading && !hasNodes && (
        <div className="dashboard-map-empty">
          <div className="dashboard-map-empty-content">
            <h3>No node positions</h3>
            <p>Select a source with nodes that have GPS positions to see them on the map.</p>
          </div>
        </div>
      )}
    </div>
    </GatewayNameContext.Provider>
  );
}
