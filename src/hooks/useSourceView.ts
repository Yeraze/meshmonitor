/**
 * Shared node/traceroute/map orchestration for the (Meshtastic) source view.
 *
 * Extracted from App.tsx (#3962 Phase 5.4 PR4, task54_spec.md §3/§7) as part
 * of migrating the `nodes` tab to a route. `nodes` is the default/index tab
 * and is entangled with the map + traceroute machinery — this hook is the
 * "shared-orchestration core" the census in task54_spec.md §1.3 describes:
 * `processedNodes` (filter/sort), marker refs, traceroute path rendering,
 * and the favorite/delete/purge handlers.
 *
 * These values are consumed by the `nodes` route (NodesTab) AND by several
 * not-yet-migrated surfaces still living in App.tsx (the inline `messages`
 * tab block, the global PurgeDataModal, and NodePopup) — App destructures
 * this hook's return value into the same local names those consumers
 * already close over, so nothing downstream needs to change.
 *
 * Most inputs come from the same React Contexts App.tsx already reads
 * (useSource/useData/useMapContext/useSettings/useUI/useMessaging) — calling
 * them again here is a plain second `useContext` subscriber, not a
 * duplicate side effect, so behavior is unchanged. The handful of genuinely
 * App-local values (baseUrl, authFetch, refetchPoll, nodeFilters,
 * mergedThemeColors, and two modal/route-segment setters) are passed in
 * explicitly.
 */

import React, { useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type L from 'leaflet';

import { DeviceInfo } from '../types/device';
import { SortField, SortDirection, NodeFilters } from '../types/ui';
import { useSettings } from '../contexts/SettingsContext';
import { useMapContext } from '../contexts/MapContext';
import { useMapViewSelector } from '../contexts/mapViewStore';
import { useData } from '../contexts/DataContext';
import { useMessaging } from '../contexts/MessagingContext';
import { useUI } from '../contexts/UIContext';
import { useSource } from '../contexts/SourceContext';
import { useToast } from '../components/ToastContainer';
import { useNodes, useTelemetryNodes } from './useServerData';
import { useTraceroutePaths, type ThemeColors } from './useTraceroutePaths';
import { TRACEROUTE_LOW_ZOOM } from '../utils/tracerouteSegments';
import { isNodeComplete, getEffectivePosition } from '../utils/nodeHelpers';
import { effectiveMapMaxAgeHours } from '../utils/mapAge';
import { resolveNodeListAgeHours } from '../utils/nodeQuickAgeFilter';
import { useNodeQuickAgeFilter } from './useNodeQuickAgeFilter';
import { nodePassesTransportFilter, transportCutoffSec, isMqttOnlySourceType } from '../utils/nodeTransport';
import { useMeshtasticNodeActions } from './useMeshtasticNodeActions';
import { isAgedOutAircraft } from '../components/map/agedOutAircraft';
import { passesNodeFilters, toMeshtasticFilterSubject } from '../utils/nodeAdvancedFilter';
import { BROADCAST_NODE_NUM } from '../utils/broadcastNode';

export interface UseSourceViewParams {
  /** The deployment base path — App passes `appBasename` (#3962 5.4 PR8
   *  deleted the App-local detectBaseUrl duplicate; see src/init.ts). */
  baseUrl: string;
  /** App-local useCallback — CSRF-aware fetch wrapper. */
  authFetch: (url: string, options?: RequestInit, retryCount?: number, timeoutMs?: number) => Promise<Response>;
  /** App-local — refetch fn from the already-instantiated usePoll() call. */
  refetchPoll: () => unknown;
  /** App-local useState — advanced node filters (persisted to localStorage). */
  nodeFilters: NodeFilters;
  /** App-local useMemo — theme colors merged with overlay scheme colors. */
  mergedThemeColors: ThemeColors;
  /** App-local useState setter — opens RouteSegmentTraceroutesModal. */
  setSelectedRouteSegment: (segment: { nodeNum1: number; nodeNum2: number } | null) => void;
  /** App-local useState setter — closes PurgeDataModal on delete/purge success. */
  setShowPurgeDataModal: (show: boolean) => void;
}

// Helper function to sort nodes
const sortNodes = (nodes: DeviceInfo[], field: SortField, direction: SortDirection): DeviceInfo[] => {
  return [...nodes].sort((a, b) => {
    let aVal: string | number, bVal: string | number;

    switch (field) {
      case 'longName':
        aVal = a.user?.longName || `Node ${a.nodeNum}`;
        bVal = b.user?.longName || `Node ${b.nodeNum}`;
        break;
      case 'shortName':
        aVal = a.user?.shortName || '';
        bVal = b.user?.shortName || '';
        break;
      case 'id':
        aVal = a.user?.id || a.nodeNum;
        bVal = b.user?.id || b.nodeNum;
        break;
      case 'lastHeard':
        aVal = a.lastHeard || 0;
        bVal = b.lastHeard || 0;
        break;
      case 'snr':
        aVal = a.snr || -999;
        bVal = b.snr || -999;
        break;
      case 'battery':
        aVal = a.deviceMetrics?.batteryLevel || -1;
        bVal = b.deviceMetrics?.batteryLevel || -1;
        break;
      case 'hwModel':
        aVal = a.user?.hwModel || 0;
        bVal = b.user?.hwModel || 0;
        break;
      case 'hops': {
        // For nodes without hop data, use fallback values that push them to bottom
        // Ascending: use 999 (high value = bottom), Descending: use -1 (low value = bottom)
        const noHopFallback = direction === 'asc' ? 999 : -1;
        aVal = a.hopsAway !== undefined && a.hopsAway !== null ? a.hopsAway : noHopFallback;
        bVal = b.hopsAway !== undefined && b.hopsAway !== null ? b.hopsAway : noHopFallback;
        break;
      }
      default:
        return 0;
    }

    if (typeof aVal === 'string' && typeof bVal === 'string') {
      const comparison = aVal.toLowerCase().localeCompare(bVal.toLowerCase());
      return direction === 'asc' ? comparison : -comparison;
    } else {
      const comparison = aVal < bVal ? -1 : aVal > bVal ? 1 : 0;
      return direction === 'asc' ? comparison : -comparison;
    }
  });
};

// Helper function to filter nodes
const filterNodes = (nodes: DeviceInfo[], filter: string): DeviceInfo[] => {
  if (!filter.trim()) return nodes;

  const lowerFilter = filter.toLowerCase();
  return nodes.filter(node => {
    const longName = (node.user?.longName || '').toLowerCase();
    const shortName = (node.user?.shortName || '').toLowerCase();
    const id = (node.user?.id || '').toLowerCase();

    return longName.includes(lowerFilter) || shortName.includes(lowerFilter) || id.includes(lowerFilter);
  });
};

export function useSourceView(params: UseSourceViewParams) {
  const { baseUrl, authFetch, refetchPoll, nodeFilters, mergedThemeColors, setSelectedRouteSegment, setShowPurgeDataModal } = params;

  const { t } = useTranslation();
  const { showToast } = useToast();
  const { sourceId, sourceType } = useSource();
  const { currentNodeId, connectionStatus } = useData();
  // nodes is sourced from the poll cache (#3962 5.4 PR8 — DataContext no
  // longer mirrors it).
  const { nodes } = useNodes();
  const { selectedDMNode, setSelectedDMNode } = useMessaging();
  const { maxNodeAgeHours, nodeDetailsMaxAgeHours, distanceUnit, showIncompleteNodes } = useSettings();
  const {
    activeTab,
    nodesNodeFilter,
    sortField,
    sortDirection,
  } = useUI();
  // Nodes tab quick age filter (#5387): a view-only override of the Settings
  // window, applied ONLY while the Nodes tab is active. The Messages (Node
  // Details & DM) tab uses its own independent window (#5728), which defaults
  // to maxNodeAgeHours when unset.
  const [quickAgeHours] = useNodeQuickAgeFilter();
  const listAgeHours = activeTab === 'nodes'
    ? resolveNodeListAgeHours(quickAgeHours, maxNodeAgeHours)
    : activeTab === 'messages'
      ? (nodeDetailsMaxAgeHours ?? maxNodeAgeHours)
      : maxNodeAgeHours;
  const {
    showPaths,
    showRoute,
    showMqttNodes: rawShowMqttNodes,
    showUdpNodes: rawShowUdpNodes,
    showRfNodes: rawShowRfNodes,
    showEstimatedPositions,
    setMapCenterTarget,
    traceroutes,
    selectedNodeId,
    setSelectedNodeId,
    mapMaxAgeHours,
  } = useMapContext();
  // useTraceroutePaths only cares which side of its low-zoom threshold the map
  // is on. Subscribing to that boolean (not the raw zoom, which isn't on
  // MapContext any more) means App re-renders when it flips, not on every
  // zoom step or pan.
  const belowTracerouteLowZoom = useMapViewSelector(s => s.zoom < TRACEROUTE_LOW_ZOOM);
  const mapZoom = belowTracerouteLowZoom ? TRACEROUTE_LOW_ZOOM - 1 : TRACEROUTE_LOW_ZOOM;
  // mqtt_bridge/mqtt_broker sources have no RF path — every node on them
  // arrived over MQTT, so the RF/UDP/MQTT toggles (and their saved
  // preferences) have no meaning and can only blank the map. Skip them
  // outright rather than trusting `showMqttNodes` et al (#5283 review).
  const isMqttOnlySource = isMqttOnlySourceType(sourceType);
  const showMqttNodes = isMqttOnlySource ? true : rawShowMqttNodes;
  const showUdpNodes = isMqttOnlySource ? true : rawShowUdpNodes;
  const showRfNodes = isMqttOnlySource ? true : rawShowRfNodes;
  const { nodesWithTelemetry, nodesWithWeather: nodesWithWeatherTelemetry, nodesWithEstimatedPosition, nodesWithPKC } =
    useTelemetryNodes();

  const markerRefs = useRef<Map<string, L.Marker>>(new Map());

  // Helper to check if we should show cached data
  const shouldShowData = useCallback(() => {
    return connectionStatus === 'connected' || connectionStatus === 'user-disconnected';
  }, [connectionStatus]);

  const nodeActions = useMeshtasticNodeActions({ baseUrl, authFetch, refetchPoll });

  const handleDeleteNode = useCallback(
    async (nodeNum: number) => {
      const node = nodes.find(n => n.nodeNum === nodeNum);
      const nodeName = node?.user?.shortName || node?.user?.longName || `Node ${nodeNum}`;

      // #5354: a manual delete is still allowed for a tracked asset, but say
      // plainly that its retained history goes with it.
      const assetWarning = node?.asset
        ? `${t('purgeModal.assetWarning', 'This node is a tracked asset. Deleting it also removes its retained history.')}\n\n`
        : '';
      if (
        !window.confirm(
          `${assetWarning}Are you sure you want to DELETE ${nodeName} from the local database?\n\nThis will remove:\n- The node from the map and node list\n- All messages with this node\n- All traceroutes for this node\n- All telemetry data for this node\n\nThis action cannot be undone.`
        )
      ) {
        return;
      }

      try {
        const response = await authFetch(`${baseUrl}/api/messages/nodes/${nodeNum}`, {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ sourceId }),
        });

        if (response.ok) {
          const data = await response.json();
          showToast(
            t('toast.deleted_node', {
              node: nodeName,
              messages: data.messagesDeleted,
              traceroutes: data.traceroutesDeleted,
              telemetry: data.telemetryDeleted,
            }),
            'success'
          );
          // Close the purge data modal if open
          setShowPurgeDataModal(false);
          // Clear the selected DM node if it's the one being deleted
          const deletedNode = nodes.find(n => n.nodeNum === nodeNum);
          if (deletedNode && selectedDMNode === deletedNode.user?.id) {
            setSelectedDMNode('');
          }
          // Refresh data from backend to ensure consistency
          void refetchPoll();
        } else {
          const errorData = await response.json();
          showToast(t('toast.failed_delete_node', { error: errorData.message || t('errors.unknown') }), 'error');
        }
      } catch (err) {
        showToast(
          t('toast.failed_delete_node', { error: err instanceof Error ? err.message : t('errors.network') }),
          'error'
        );
      }
    },
    [nodes, authFetch, baseUrl, sourceId, showToast, t, setShowPurgeDataModal, selectedDMNode, setSelectedDMNode, refetchPoll]
  );

  const handlePurgeNodeFromDevice = useCallback(
    async (nodeNum: number) => {
      const node = nodes.find(n => n.nodeNum === nodeNum);
      const nodeName = node?.user?.shortName || node?.user?.longName || `Node ${nodeNum}`;

      const assetWarning = node?.asset
        ? `${t('purgeModal.assetWarning', 'This node is a tracked asset. Deleting it also removes its retained history.')}\n\n`
        : '';
      if (
        !window.confirm(
          `${assetWarning}Are you sure you want to PURGE ${nodeName} from BOTH the connected device AND the local database?\n\nThis will:\n- Send an admin command to remove the node from the device NodeDB\n- Remove the node from the map and node list\n- Delete all messages with this node\n- Delete all traceroutes for this node\n- Delete all telemetry data for this node\n\nThis action cannot be undone and affects both the device and local database.`
        )
      ) {
        return;
      }

      try {
        const response = await authFetch(`${baseUrl}/api/messages/nodes/${nodeNum}/purge-from-device`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ sourceId }),
        });

        if (response.ok) {
          const data = await response.json();
          showToast(
            t('toast.purged_node_device', {
              node: nodeName,
              messages: data.messagesDeleted,
              traceroutes: data.traceroutesDeleted,
              telemetry: data.telemetryDeleted,
            }),
            'success'
          );
          // Close the purge data modal if open
          setShowPurgeDataModal(false);
          // Clear the selected DM node if it's the one being deleted
          const purgedNode = nodes.find(n => n.nodeNum === nodeNum);
          if (purgedNode && selectedDMNode === purgedNode.user?.id) {
            setSelectedDMNode('');
          }
          // Refresh data from backend to ensure consistency
          void refetchPoll();
        } else {
          const errorData = await response.json();
          showToast(t('toast.failed_purge_node_device', { error: errorData.message || t('errors.unknown') }), 'error');
        }
      } catch (err) {
        showToast(
          t('toast.failed_purge_node_device', { error: err instanceof Error ? err.message : t('errors.network') }),
          'error'
        );
      }
    },
    [nodes, authFetch, baseUrl, sourceId, showToast, t, setShowPurgeDataModal, selectedDMNode, setSelectedDMNode, refetchPoll]
  );

  // Get processed (filtered and sorted) nodes
  // #5364/#5365 Phase 2: `agedOutAircraftNodes` is the set the NodesTab map
  // adds when "Show aged-out" is on — ignored-by-age-out aircraft that pass
  // every OTHER filter here, so the map and its "N aged out" hint agree.
  const { processedNodes, agedOutAircraftNodes } = useMemo((): {
    processedNodes: DeviceInfo[];
    agedOutAircraftNodes: DeviceInfo[];
  } => {
    const cutoffTime = Date.now() / 1000 - listAgeHours * 60 * 60;

    // A window of 0 = "never / show all" (#4947). Keep this per-source view
    // aligned with useProcessedNodes. listAgeHours is maxNodeAgeHours unless
    // the Nodes tab quick filter overrides it (#5387).
    // #6771: the broadcast address (!ffffffff) is stored as a node row so
    // messages.toNodeNum has a valid FK target. It isn't a real node, so keep
    // it out of the list and the DM picker even when it is (auto-)favorited.
    // Same guard as useProcessedNodes.
    const realNodes = nodes.filter(node => node.nodeNum !== BROADCAST_NODE_NUM);
    const ageFiltered =
      listAgeHours <= 0
        ? realNodes
        : realNodes.filter(node => {
            if (node.isFavorite) return true;
            // #5317: keep an imported-but-never-heard node visible — see the same
            // guard in useProcessedNodes.
            if (node.importedAt && !node.lastHeard) return true;
            if (!node.lastHeard) return false;
            return node.lastHeard >= cutoffTime;
          });

    // Only apply nodesNodeFilter when Nodes tab is active
    // Messages tab will apply its own messagesNodeFilter
    const textFiltered = activeTab === 'nodes' ? filterNodes(ageFiltered, nodesNodeFilter) : ageFiltered;

    // Apply advanced filters (shared predicate, #6259)
    const filterSets = { nodesWithTelemetry, nodesWithWeather: nodesWithWeatherTelemetry, nodesWithPKC };
    const passesAdvancedFilters = (node: DeviceInfo, allowAgedOut: boolean): boolean =>
      passesNodeFilters(toMeshtasticFilterSubject(node, filterSets), nodeFilters, { allowAgedOut });
    const advancedFiltered = textFiltered.filter(node => passesAdvancedFilters(node, false));

    // Aged-out aircraft skip the age window (they are older than it by
    // definition) but pass the text and advanced filters like any other node.
    // Nodes already in the list (showIgnored on, still inside the window) are
    // not repeated.
    const inList = new Set(advancedFiltered.map(node => node.nodeNum));
    const agedOutCandidates = realNodes.filter(node => isAgedOutAircraft(node) && !inList.has(node.nodeNum));
    const agedOutText = activeTab === 'nodes' ? filterNodes(agedOutCandidates, nodesNodeFilter) : agedOutCandidates;
    const agedOut = agedOutText.filter(node => passesAdvancedFilters(node, true));

    // Separate favorites from non-favorites
    const favorites = advancedFiltered.filter(node => node.isFavorite);
    const nonFavorites = advancedFiltered.filter(node => !node.isFavorite);

    // Sort each group independently
    const sortedFavorites = sortNodes(favorites, sortField, sortDirection);
    const sortedNonFavorites = sortNodes(nonFavorites, sortField, sortDirection);

    // Concatenate: favorites first, then non-favorites
    return {
      processedNodes: [...sortedFavorites, ...sortedNonFavorites],
      agedOutAircraftNodes: agedOut,
    };
  }, [
    nodes,
    listAgeHours,
    activeTab,
    nodesNodeFilter,
    sortField,
    sortDirection,
    nodeFilters,
    nodesWithTelemetry,
    nodesWithWeatherTelemetry,
    nodesWithPKC,
  ]);

  // Function to center map on a specific node
  const centerMapOnNode = useCallback(
    (node: DeviceInfo) => {
      const effectivePos = getEffectivePosition(node);
      if (effectivePos.latitude != null && effectivePos.longitude != null) {
        setMapCenterTarget([effectivePos.latitude, effectivePos.longitude]);
      }
    },
    [setMapCenterTarget]
  );

  // traceroute/favorite/favorite-lock bodies moved to useMeshtasticNodeActions
  // (#6365 Task 2.2); these keep the Classic signatures (node id, click event).
  const handleTraceroute = nodeActions.byNodeId.traceroute;
  const { toggleFavorite: toggleFavoriteNode, toggleFavoriteLock: toggleFavoriteLockNode } = nodeActions;
  const toggleFavorite = useCallback(
    (node: DeviceInfo, event: React.MouseEvent) => {
      event.stopPropagation(); // Prevent node selection when clicking star
      return toggleFavoriteNode(node);
    },
    [toggleFavoriteNode]
  );
  const toggleFavoriteLock = useCallback(
    (node: DeviceInfo, event: React.MouseEvent) => {
      event.stopPropagation();
      return toggleFavoriteLockNode(node);
    },
    [toggleFavoriteLockNode]
  );

  // Effective map age cap for traceroute/route-segment visibility (#3322):
  // the Map Features age slider, clamped to [1, listAgeHours]. null = follow
  // the source's setting (per-source since #4412 Phase 3), or the Nodes tab
  // quick filter when one is picked (#5387), so default behavior is unchanged.
  const effectiveMapMaxAge = effectiveMapMaxAgeHours(mapMaxAgeHours, listAgeHours);

  // Create stable digests of nodes and traceroutes that only change when relevant data changes
  // This prevents unnecessary recalculation of traceroutePathsElements
  // Uses getEffectivePosition to respect position overrides (Issue #1526)
  const nodesPositionDigest = useMemo(() => {
    return nodes.map(n => {
      const effectivePos = getEffectivePosition(n);
      return {
        nodeNum: n.nodeNum,
        position: effectivePos.latitude != null && effectivePos.longitude != null
          ? {
              latitude: effectivePos.latitude,
              longitude: effectivePos.longitude,
            }
          : undefined,
        user: n.user
          ? {
              longName: n.user.longName,
              shortName: n.user.shortName,
              id: n.user.id,
            }
          : undefined,
        viaMqtt: n.viaMqtt ?? false,
      };
    });
  }, [nodes.map(n => {
    const pos = getEffectivePosition(n);
    return `${n.nodeNum}-${pos.latitude}-${pos.longitude}-${n.viaMqtt ? '1' : '0'}`;
  }).join(',')]);

  const traceroutesDigest = useMemo(() => {
    return traceroutes.map(tr => ({
      fromNodeNum: tr.fromNodeNum,
      toNodeNum: tr.toNodeNum,
      fromNodeId: tr.fromNodeId,
      toNodeId: tr.toNodeId,
      route: tr.route,
      routeBack: tr.routeBack,
      snrTowards: tr.snrTowards,
      snrBack: tr.snrBack,
      timestamp: tr.timestamp,
      createdAt: tr.createdAt,
      // #5097 — drives the Show RF / UDP / MQTT filter on route segments.
      transportMechanism: tr.transportMechanism,
    }));
  }, [
    traceroutes
      .map(tr => `${tr.fromNodeNum}-${tr.toNodeNum}-${tr.route}-${tr.routeBack}-${tr.timestamp || tr.createdAt}-${tr.transportMechanism ?? ''}`)
      .join(','),
  ]);

  // Traceroute paths rendering - extracted to useTraceroutePaths hook
  const tracerouteCallbacks = useMemo(
    () => ({
      onSelectNode: (nodeId: string, position: [number, number]) => {
        setSelectedNodeId(nodeId);
        setMapCenterTarget(position);
      },
      onSelectRouteSegment: (nodeNum1: number, nodeNum2: number) => {
        setSelectedRouteSegment({ nodeNum1, nodeNum2 });
      },
    }),
    [setSelectedNodeId, setMapCenterTarget, setSelectedRouteSegment]
  );

  // Compute visible node numbers for neighbor-info line and traceroute path filtering.
  // Must mirror the per-marker filter in NodesTab so that lines are hidden whenever
  // their endpoint nodes are hidden (Issues #1102, #3147).
  const visibleNodeNums = useMemo(() => {
    // #4240: one clock read per recompute. Deliberately computed INSIDE the memo
    // rather than listed as a dependency — a fresh timestamp every render would
    // invalidate this memo on every render.
    const transportCutoff = transportCutoffSec(effectiveMapMaxAge);
    const visibleNodes = processedNodes.filter(node => {
      if (!node.position?.latitude || !node.position?.longitude) return false;
      // #4162/#3549: "Hide from Map" suppresses the marker (NodesTab drops it
      // at nodesWithPosition), so it must also drop from this visible set —
      // otherwise route-segment / neighbor lines dangle to a marker-less node.
      if (node.hideFromMap) return false;
      if (!nodePassesTransportFilter(node, { showRfNodes, showUdpNodes, showMqttNodes }, transportCutoff)) return false;
      if (!showIncompleteNodes && !isNodeComplete(node)) return false;
      if (!showEstimatedPositions && node.user?.id && nodesWithEstimatedPosition.has(node.user.id)) return false;
      return true;
    });
    return new Set(visibleNodes.map(n => n.nodeNum));
  }, [processedNodes, showRfNodes, showUdpNodes, showMqttNodes, showIncompleteNodes, showEstimatedPositions, nodesWithEstimatedPosition, effectiveMapMaxAge]);

  // #5097 — memoized so the identity is stable; `useTraceroutePaths` lists it
  // as a memo dependency, and a fresh object each render would rebuild every
  // segment on the map.
  const transportFlags = useMemo(
    () => ({ showRfNodes, showUdpNodes, showMqttNodes }),
    [showRfNodes, showUdpNodes, showMqttNodes],
  );

  const { traceroutePathsElements, selectedNodeTraceroute, tracerouteNodeNums, tracerouteBounds } = useTraceroutePaths({
    showPaths,
    showRoute,
    selectedNodeId,
    currentNodeId,
    nodesPositionDigest,
    traceroutesDigest,
    distanceUnit,
    maxNodeAgeHours: effectiveMapMaxAge,
    themeColors: mergedThemeColors,
    callbacks: tracerouteCallbacks,
    visibleNodeNums,
    mapZoom,
    transportFlags,
  });

  return {
    processedNodes,
    agedOutAircraftNodes,
    shouldShowData,
    centerMapOnNode,
    toggleFavorite,
    toggleFavoriteLock,
    markerRefs,
    traceroutePathsElements,
    selectedNodeTraceroute,
    visibleNodeNums,
    tracerouteNodeNums,
    tracerouteBounds,
    handleTraceroute,
    handleDeleteNode,
    handlePurgeNodeFromDevice,
    nodeActions,
  };
}
