/**
 * What the device map draws (boards Main, f2-layers, 15-09), built from the
 * same inputs and filters NodesTab uses for its map: useSourceView's
 * processed nodes, the MapContext toggles, the Settings window and Node
 * Display settings. A marker or link click opens its peek instead of
 * NodesTab's Leaflet popup (s15n4: NodePopup is the map peek).
 */
import { useMemo } from 'react';
import { Tooltip } from 'react-leaflet';
import { useMapContext, type EnrichedNeighborInfo } from '../../contexts/MapContext';
import { useMapViewSelector } from '../../contexts/mapViewStore';
import { useSettings } from '../../contexts/SettingsContext';
import { useSource } from '../../contexts/SourceContext';
import { useData } from '../../contexts/DataContext';
import { useTelemetryNodes } from '../../hooks/useServerData';
import { useNodeQuickAgeFilter } from '../../hooks/useNodeQuickAgeFilter';
import {
  buildAccuracyRegions,
  buildEstimatedRadii,
  buildNeighborLinks,
  countAgedOutOnMap,
  passesMapFilters as passesDeviceMapFilters,
  type MapNodeFilter,
} from '../../components/map/deviceMapModel';
import { isAgedOutAircraft, AGED_OUT_AIRCRAFT_OPACITY } from '../../components/map/agedOutAircraft';
import type { NodeMarkerDescriptor } from '../../components/map/layers/NodeMarkersLayer';
import type { NeighborLinkDescriptor } from '../../components/map/layers/NeighborLinksLayer';
import type { AccuracyRegionDescriptor } from '../../components/map/layers/AccuracyRegionsLayer';
import type { EstimatedPositionRadius } from '../../components/map/layers/EstimatedPositionRadiiLayer';
import type { Node3DFeature } from '../../components/map/Base3DMap';
import type { DeviceInfo } from '../../types/device';
import type { FlightNodeEntry } from '../../utils/packetFlightEdges';
import type { MeasurePoint } from '../../utils/measureDistance';
import { createNodeIcon, getHopColor } from '../../utils/mapIcons';
import { calculateNodeOpacity } from '../../utils/nodeDimming';
import { getEffectiveHops } from '../../utils/nodeHops';
import { getEffectivePosition, hasValidEffectivePosition, parseNodeId } from '../../utils/nodeHelpers';
import { categoryGlyphFamily, getNodeTypeCategory, markerRoleProps } from '../../utils/nodeTypeCategory';
import { isMqttOnlySourceType, transportCutoffSec } from '../../utils/nodeTransport';
import { applyPrecisionCellOffsets } from '../../utils/precisionOffset';
import { viewerPrecisionBits } from '../../utils/publicInstanceMode';
import { usePublicInstanceView } from '../../hooks/usePublicInstanceView';
import { effectiveMapMaxAgeHours } from '../../utils/mapAge';
import { resolveNodeListAgeHours } from '../../utils/nodeQuickAgeFilter';
import { resolveClusterZoomThreshold } from '../../utils/mapZoomAnimation';
import { unifiedNodeKey } from '../../utils/nodeIdentity';

export const markerKey = (node: DeviceInfo) => String(node.user?.id ?? node.nodeNum);

export interface DeviceMapInputs {
  processedNodes: DeviceInfo[];
  agedOutAircraftNodes?: DeviceInfo[];
  tracerouteNodeNums?: Set<number> | null;
  visibleNodeNums?: Set<number>;
  /** A node drawn whatever the map's filters say (the node page's own node); it still needs a position. */
  alwaysShowNodeNum?: number;
  onLinkClick(link: EnrichedNeighborInfo): void;
}

export function useDeviceMap({ processedNodes, agedOutAircraftNodes, tracerouteNodeNums, visibleNodeNums, alwaysShowNodeNum, onLinkClick }: DeviceMapInputs) {
  const map = useMapContext();
  const publicView = usePublicInstanceView();
  const settings = useSettings();
  const { sourceType } = useSource();
  const { currentNodeId } = useData();
  const { nodesWithEstimatedPosition, estimatedUncertainty } = useTelemetryNodes();
  const [quickAgeHours] = useNodeQuickAgeFilter();
  const showLabel = useMapViewSelector((s) => s.zoom >= 13);
  const zoomShowsNeighborLinks = useMapViewSelector((s) => s.zoom >= settings.neighborInfoMinZoom);

  const currentNodeNum = currentNodeId ? parseNodeId(currentNodeId) : null;
  // As NodesTab (#5283): an MQTT-only source skips the transport toggles.
  const mqttOnly = isMqttOnlySourceType(sourceType);
  const transport = {
    showRfNodes: mqttOnly || map.showRfNodes,
    showUdpNodes: mqttOnly || map.showUdpNodes,
    showMqttNodes: mqttOnly || map.showMqttNodes,
  };
  const listAgeHours = resolveNodeListAgeHours(quickAgeHours, settings.maxNodeAgeHours);
  const effectiveMapMaxAge = effectiveMapMaxAgeHours(map.mapMaxAgeHours, listAgeHours);
  const transportCutoff = transportCutoffSec(effectiveMapMaxAge);
  const mapAgeCutoffSeconds = Date.now() / 1000 - effectiveMapMaxAge * 60 * 60;
  const hopsOf = (node: DeviceInfo) =>
    node.user?.id === currentNodeId ? 0 : getEffectiveHops(node, settings.nodeHopsCalculation, map.traceroutes, currentNodeNum);

  // NodesTab's map set: positioned, not hidden from the map, aged-out aircraft only while shown.
  const positioned = (list: DeviceInfo[] | undefined) => (list ?? []).filter((n) => !n.hideFromMap && hasValidEffectivePosition(n));
  const agedOut = positioned(agedOutAircraftNodes);
  const nodesWithPosition = map.showAgedOutAircraft && agedOut.length > 0 ? [...positioned(processedNodes), ...agedOut] : positioned(processedNodes);

  const nodePositions = useMemo(() => {
    const offset = applyPrecisionCellOffsets(
      nodesWithPosition
        .map((node) => ({ node, eff: getEffectivePosition(node) }))
        .filter((e) => e.eff.latitude != null && e.eff.longitude != null)
        .map(({ node, eff }) => ({
          item: node,
          id: unifiedNodeKey(node) ?? String(node.nodeNum),
          latLng: [eff.latitude as number, eff.longitude as number] as [number, number],
          bits: viewerPrecisionBits(node.positionPrecisionBits, publicView.active),
          isOverride: !publicView.active && node.positionIsOverride,
        })),
      { enabled: map.spreadNodes },
    );
    return new Map(offset.map(({ item, latLng }) => [item.nodeNum, latLng] as const));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #6365 keyed on positions like NodesTab's memo
  }, [nodesWithPosition.map((n) => { const p = getEffectivePosition(n); return `${n.nodeNum}:${p.latitude}:${p.longitude}:${n.positionPrecisionBits}`; }).join(','), map.spreadNodes, publicView.active]);

  const mapNodeFilter: MapNodeFilter = {
    transport,
    transportCutoff,
    showIncompleteNodes: settings.showIncompleteNodes,
    showEstimatedPositions: map.showEstimatedPositions,
    nodesWithEstimatedPosition,
    tracerouteNodeNums,
    mapAgeCutoffSeconds,
    aircraftDisplayMode: map.aircraftDisplayMode,
    showRepeatersOnly: map.showRepeatersOnly,
    currentNodeId,
    publicViewActive: publicView.active,
  };
  const passesMapFilters = (node: DeviceInfo): boolean => node.nodeNum === alwaysShowNodeNum || passesDeviceMapFilters(node, mapNodeFilter);
  const visibleMapNodes = nodesWithPosition.filter(passesMapFilters);

  const nodeMarkers: NodeMarkerDescriptor[] = visibleMapNodes.map((node) => {
    const key = markerKey(node);
    const { isRouter, roleCategory } = markerRoleProps(node);
    const isSelected = map.selectedNodeId === node.user?.id;
    const hops = hopsOf(node);
    const animate = map.showAnimations && map.animatedNodes.has(node.user?.id || '');
    const aged = isAgedOutAircraft(node);
    const markAircraft = aged || (map.aircraftDisplayMode !== 'show' && node.likelyAircraft === true);
    return {
      key,
      position: nodePositions.get(node.nodeNum)!,
      iconSig: `${node.nodeNum}-${hops}-${isSelected}-${node.user?.role}-${node.isUnmessagable ? 1 : 0}-${markAircraft ? 1 : 0}-${node.user?.shortName}-${showLabel}-${animate}-${settings.mapPinStyle}-${settings.mapPinColorMode}`,
      buildIcon: () =>
        createNodeIcon({
          variant: 'meshtastic',
          hops,
          isSelected,
          isRouter,
          roleCategory,
          isUnmessagable: !!node.isUnmessagable,
          isLikelyAircraft: markAircraft,
          shortName: node.user?.shortName,
          showLabel: showLabel || animate,
          animate,
          highlightSelected: isSelected,
          pinStyle: settings.mapPinStyle,
          colorMode: settings.mapPinColorMode,
          nodeNum: node.nodeNum,
        }),
      opacity: aged
        ? AGED_OUT_AIRCRAFT_OPACITY
        : calculateNodeOpacity(node.lastHeard, settings.nodeDimmingEnabled, settings.nodeDimmingStartHours, settings.nodeDimmingMinOpacity, settings.maxNodeAgeHours),
      zIndexOffset: animate ? 10000 : 0,
      children: (
        <Tooltip direction="top" offset={[0, -20]} opacity={0.9}>
          {node.user?.longName || node.user?.shortName || `!${node.nodeNum.toString(16)}`}
        </Tooltip>
      ),
    };
  });

  const hopColor = (node: DeviceInfo) => getHopColor(hopsOf(node), settings.overlayColors.hopColors);
  const accuracyRegions: AccuracyRegionDescriptor[] = map.showAccuracyRegions
    ? buildAccuracyRegions(nodesWithPosition, mapNodeFilter, hopColor)
    : [];
  const estimatedRadii: EstimatedPositionRadius[] =
    map.showEstimatedPositions && map.showAccuracyRegions
      ? buildEstimatedRadii(nodesWithPosition, { ...mapNodeFilter, estimatedUncertainty }, hopColor)
      : [];

  const neighborLinks: NeighborLinkDescriptor[] =
    map.showNeighborInfo && zoomShowsNeighborLinks
      ? buildNeighborLinks(map.neighborInfo, {
          nodePositions,
          visibleNodeNums,
          tracerouteNodeNums,
          lineColor: settings.overlayColors.neighborLine,
          decorate: (ni) => ({ eventHandlers: { click: () => onLinkClick(ni) } }),
        })
      : [];

  const flightNodes: FlightNodeEntry[] = map.showPacketFlights
    ? visibleMapNodes.flatMap((n) => {
        const p = nodePositions.get(n.nodeNum);
        return p ? [{ nodeNum: n.nodeNum, lat: p[0], lng: p[1] }] : [];
      })
    : [];

  const node3DFeatures: Node3DFeature[] = visibleMapNodes.flatMap((node) => {
    const p = nodePositions.get(node.nodeNum);
    return p
      ? [{
          key: markerKey(node),
          lat: p[0],
          lng: p[1],
          label: node.user?.shortName ?? undefined,
          color: getHopColor(hopsOf(node)),
          category: categoryGlyphFamily(getNodeTypeCategory(node)),
          opacity: calculateNodeOpacity(node.lastHeard, settings.nodeDimmingEnabled, settings.nodeDimmingStartHours, settings.nodeDimmingMinOpacity, settings.maxNodeAgeHours),
        }]
      : [];
  });

  const measurePoints: MeasurePoint[] = nodesWithPosition.flatMap((node) => {
    const p = nodePositions.get(node.nodeNum);
    return p ? [{ id: markerKey(node), lat: p[0], lng: p[1], label: node.user?.shortName }] : [];
  });

  return {
    visibleMapNodes,
    nodePositions,
    nodeMarkers,
    accuracyRegions,
    estimatedRadii,
    neighborLinks,
    flightNodes,
    node3DFeatures,
    measurePoints,
    effectiveMapMaxAge,
    listAgeHours,
    hopsOf,
    mqttOnly,
    clusterZoomThreshold: resolveClusterZoomThreshold(settings.mapZoomGateThreshold, settings.mapClusteringEnabled),
    aircraftCount: nodesWithPosition.filter((n) => n.likelyAircraft === true && !isAgedOutAircraft(n)).length,
    agedOutCount: countAgedOutOnMap([...positioned(processedNodes), ...agedOut], mapNodeFilter),
  };
}
