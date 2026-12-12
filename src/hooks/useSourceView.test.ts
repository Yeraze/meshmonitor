/**
 * Tests for useSourceView — the shared node/traceroute/map orchestration
 * hook extracted from App.tsx (#3962 5.4 PR4).
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type React from 'react';
import type { DeviceInfo } from '../types/device';
import type { NodeFilters } from '../types/ui';
import { pendingFavoriteRequests } from '../utils/pendingToggles';
import { setNodeQuickAgeHours } from './useNodeQuickAgeFilter';

const mockUseSource = vi.fn();
const mockUseData = vi.fn();
const mockUseNodes = vi.fn();
const mockSetNodeFieldInCache = vi.fn();
const mockUseQueryClient = vi.fn();
const mockUseMessaging = vi.fn();
const mockUseSettings = vi.fn();
const mockUseUI = vi.fn();
const mockUseMapContext = vi.fn();
const mockUseTelemetryNodes = vi.fn();
const mockUseToast = vi.fn();
const mockUseTraceroutePaths = vi.fn();

vi.mock('../contexts/SourceContext', () => ({ useSource: () => mockUseSource() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => mockUseData() }));
vi.mock('../contexts/MessagingContext', () => ({ useMessaging: () => mockUseMessaging() }));
vi.mock('../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome', useSettings: () => mockUseSettings() }));
vi.mock('../contexts/UIContext', () => ({ useUI: () => mockUseUI() }));
vi.mock('../contexts/MapContext', () => ({ useMapContext: () => mockUseMapContext() }));
// nodes now come from useNodes() (poll cache) instead of useData() (#3962
// 5.4 PR8); setNodeFieldInCache is the query-cache write toggleFavorite/
// toggleFavoriteLock use instead of the old setNodes.
vi.mock('./useServerData', () => ({
  useNodes: () => mockUseNodes(),
  useTelemetryNodes: () => mockUseTelemetryNodes(),
  setNodeFieldInCache: (...args: unknown[]) => mockSetNodeFieldInCache(...args),
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => mockUseQueryClient() }));
vi.mock('../components/ToastContainer', () => ({ useToast: () => mockUseToast() }));
vi.mock('./useTraceroutePaths', () => ({
  useTraceroutePaths: (params: unknown) => mockUseTraceroutePaths(params),
}));

import { useSourceView, type UseSourceViewParams } from './useSourceView';

function makeNode(overrides: Partial<DeviceInfo> = {}): DeviceInfo {
  return {
    nodeNum: 100,
    user: { id: '!64', longName: 'Node A', shortName: 'NDA' },
    lastHeard: Math.floor(Date.now() / 1000),
    isFavorite: false,
    viaMqtt: false,
    ...overrides,
  } as DeviceInfo;
}

const defaultNodeFilters: NodeFilters = {
  filterMode: 'show',
  showMqtt: false,
  showTelemetry: false,
  showEnvironment: false,
  powerSource: 'both',
  showPosition: false,
  minHops: 0,
  maxHops: 99,
  showPKI: false,
  showRemoteAdmin: false,
  showUnknown: false,
  showIgnored: false,
  showFavoriteLocked: false,
  showHiddenFromMap: false,
  deviceRoles: [],
  channels: [],
};

function baseParams(overrides: Partial<UseSourceViewParams> = {}): UseSourceViewParams {
  return {
    baseUrl: 'http://localhost:3001',
    authFetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
    refetchPoll: vi.fn(),
    nodeFilters: defaultNodeFilters,
    mergedThemeColors: {
      mauve: '#cba6f7',
      red: '#f38ba8',
      blue: '#89b4fa',
      overlay0: '#6c7086',
    },
    setSelectedRouteSegment: vi.fn(),
    setShowPurgeDataModal: vi.fn(),
    ...overrides,
  };
}

describe('useSourceView', () => {
  let nodes: DeviceInfo[];
  let setMapCenterTarget: ReturnType<typeof vi.fn>;
  let setSelectedNodeId: ReturnType<typeof vi.fn>;
  let setTracerouteLoading: ReturnType<typeof vi.fn>;
  let showToast: ReturnType<typeof vi.fn>;
  let setSelectedDMNode: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    // pendingFavoriteRequests is a module-level singleton (persists across
    // remounts by design, #4240) — clear the key this suite exercises so
    // tests don't leak state into each other.
    pendingFavoriteRequests.delete('src-1:100');

    nodes = [makeNode()];
    setMapCenterTarget = vi.fn();
    setSelectedNodeId = vi.fn();
    setTracerouteLoading = vi.fn();
    showToast = vi.fn();
    setSelectedDMNode = vi.fn();

    mockUseSource.mockReturnValue({ sourceId: 'src-1', sourceName: 'Test', sourceType: 'meshtastic_tcp' });
    // nodes come from useNodes() (poll cache), not useData() (#3962 5.4 PR8).
    mockUseData.mockReturnValue({ currentNodeId: '!64', connectionStatus: 'connected' });
    mockUseNodes.mockReturnValue({ nodes, isLoading: false, error: null });
    mockUseQueryClient.mockReturnValue({});
    mockUseMessaging.mockReturnValue({ selectedDMNode: null, setSelectedDMNode });
    // showIncompleteNodes now comes from useSettings() (SettingsContext), not
    // useUI() — it moved out of UIContext entirely (#4412 Phase 3 WP3). The
    // useUI() mock deliberately does NOT supply this key: if a read site were
    // missed and still called useUI() for it, that site would see `undefined`
    // here and the affected test would fail instead of silently passing.
    mockUseSettings.mockReturnValue({ maxNodeAgeHours: 24, distanceUnit: 'metric', showIncompleteNodes: true });
    mockUseUI.mockReturnValue({
      activeTab: 'nodes',
      nodesNodeFilter: '',
      sortField: 'longName',
      sortDirection: 'asc',
      setTracerouteLoading,
    });
    mockUseMapContext.mockReturnValue({
      showPaths: false,
      showRoute: false,
      showMqttNodes: true,
      showUdpNodes: true,
      showRfNodes: true,
      showEstimatedPositions: true,
      setMapCenterTarget,
      traceroutes: [],
      selectedNodeId: null,
      setSelectedNodeId,
      mapZoom: 10,
      mapMaxAgeHours: null,
    });
    mockUseTelemetryNodes.mockReturnValue({
      nodesWithTelemetry: new Set<string>(),
      nodesWithWeather: new Set<string>(),
      nodesWithEstimatedPosition: new Set<string>(),
      nodesWithPKC: new Set<string>(),
    });
    mockUseToast.mockReturnValue({ showToast });
    mockUseTraceroutePaths.mockReturnValue({
      traceroutePathsElements: null,
      selectedNodeTraceroute: null,
      tracerouteNodeNums: null,
      tracerouteBounds: null,
    });
  });

  describe('processedNodes', () => {
    it('filters out stale non-favorite nodes but always keeps favorites', () => {
      const stale = makeNode({ nodeNum: 200, isFavorite: false, lastHeard: 0 });
      const staleFavorite = makeNode({ nodeNum: 300, isFavorite: true, lastHeard: 0 });
      mockUseNodes.mockReturnValue({
        nodes: [makeNode(), stale, staleFavorite],
        isLoading: false,
        error: null,
      });

      const { result } = renderHook(() => useSourceView(baseParams()));

      const nodeNums = result.current.processedNodes.map(n => n.nodeNum);
      expect(nodeNums).toContain(100);
      expect(nodeNums).toContain(300); // stale favorite stays
      expect(nodeNums).not.toContain(200); // stale non-favorite is dropped
    });

    it('never lists the broadcast pseudo-node, even when it is favorited (#6771)', () => {
      const broadcast = makeNode({
        nodeNum: 0xffffffff,
        isFavorite: true,
        lastHeard: 0,
        user: { id: '!ffffffff', longName: 'Broadcast', shortName: 'BCAST' },
      });
      mockUseNodes.mockReturnValue({ nodes: [makeNode(), broadcast], isLoading: false, error: null });

      const { result } = renderHook(() => useSourceView(baseParams()));

      expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);
    });

    it('never lists the broadcast pseudo-node when max node age is zero (#6771)', () => {
      const broadcast = makeNode({
        nodeNum: 0xffffffff,
        isFavorite: true,
        lastHeard: 0,
        user: { id: '!ffffffff', longName: 'Broadcast', shortName: 'BCAST' },
      });
      mockUseNodes.mockReturnValue({ nodes: [makeNode(), broadcast], isLoading: false, error: null });
      mockUseSettings.mockReturnValue({ maxNodeAgeHours: 0, distanceUnit: 'metric', showIncompleteNodes: true });

      const { result } = renderHook(() => useSourceView(baseParams()));

      expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);
    });

    it('keeps all nodes when max node age is zero (#5338)', () => {
      const stale = makeNode({ nodeNum: 200, lastHeard: 1 });
      const neverHeard = makeNode({ nodeNum: 300, lastHeard: 0 });
      mockUseNodes.mockReturnValue({ nodes: [makeNode(), stale, neverHeard], isLoading: false, error: null });
      mockUseSettings.mockReturnValue({ maxNodeAgeHours: 0, distanceUnit: 'metric', showIncompleteNodes: true });

      const { result } = renderHook(() => useSourceView(baseParams()));

      expect(result.current.processedNodes.map(n => n.nodeNum).sort()).toEqual([100, 200, 300]);
    });

    describe('Nodes tab quick age filter (#5387)', () => {
      afterEach(() => {
        act(() => setNodeQuickAgeHours(null));
      });
      const threeDaysAgo = () => Math.floor(Date.now() / 1000) - 72 * 3600;

      it('widens the Settings window on the Nodes tab, and "Setting" restores it', () => {
        const older = makeNode({ nodeNum: 200, lastHeard: threeDaysAgo() });
        mockUseNodes.mockReturnValue({ nodes: [makeNode(), older], isLoading: false, error: null });
        const { result } = renderHook(() => useSourceView(baseParams()));
        expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);

        act(() => setNodeQuickAgeHours(168));
        expect(result.current.processedNodes.map(n => n.nodeNum).sort()).toEqual([100, 200]);

        act(() => setNodeQuickAgeHours(null));
        expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);
      });

      it('narrows the window, and 0 (All) removes the cutoff', () => {
        const sixHoursAgo = makeNode({ nodeNum: 200, lastHeard: Math.floor(Date.now() / 1000) - 6 * 3600 });
        const ancient = makeNode({ nodeNum: 300, lastHeard: 1 });
        mockUseSettings.mockReturnValue({ maxNodeAgeHours: 720, distanceUnit: 'metric', showIncompleteNodes: true });
        mockUseNodes.mockReturnValue({ nodes: [makeNode(), sixHoursAgo, ancient], isLoading: false, error: null });

        act(() => setNodeQuickAgeHours(0));
        const { result } = renderHook(() => useSourceView(baseParams()));
        expect(result.current.processedNodes.map(n => n.nodeNum).sort()).toEqual([100, 200, 300]);

        act(() => setNodeQuickAgeHours(24));
        expect(result.current.processedNodes.map(n => n.nodeNum).sort()).toEqual([100, 200]);
      });

      it('does not apply off the Nodes tab (processedNodes also feeds Messages)', () => {
        const older = makeNode({ nodeNum: 200, lastHeard: threeDaysAgo() });
        mockUseNodes.mockReturnValue({ nodes: [makeNode(), older], isLoading: false, error: null });
        mockUseUI.mockReturnValue({
          activeTab: 'messages',
          nodesNodeFilter: '',
          sortField: 'longName',
          sortDirection: 'asc',
          setTracerouteLoading,
        });
        act(() => setNodeQuickAgeHours(168));
        const { result } = renderHook(() => useSourceView(baseParams()));
        expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);
      });

      it('uses nodeDetailsMaxAgeHours on the Messages (Node Details) tab independently of maxNodeAgeHours (#5728)', () => {
        const older = makeNode({ nodeNum: 200, lastHeard: threeDaysAgo() });
        mockUseNodes.mockReturnValue({ nodes: [makeNode(), older], isLoading: false, error: null });
        mockUseSettings.mockReturnValue({
          maxNodeAgeHours: 24,
          nodeDetailsMaxAgeHours: 168,
          distanceUnit: 'km',
          showIncompleteNodes: true,
        });
        mockUseUI.mockReturnValue({
          activeTab: 'messages',
          nodesNodeFilter: '',
          sortField: 'longName',
          sortDirection: 'asc',
          setTracerouteLoading,
        });
        const { result: onMessages } = renderHook(() => useSourceView(baseParams()));
        expect(onMessages.current.processedNodes.map(n => n.nodeNum).sort()).toEqual([100, 200]);

        mockUseUI.mockReturnValue({
          activeTab: 'nodes',
          nodesNodeFilter: '',
          sortField: 'longName',
          sortDirection: 'asc',
          setTracerouteLoading,
        });
        const { result: onNodes } = renderHook(() => useSourceView(baseParams()));
        expect(onNodes.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);
      });
    });

    it('applies nodesNodeFilter text search only when activeTab is "nodes"', () => {
      const nodeA = makeNode({ nodeNum: 100, user: { id: '!64', longName: 'Alpha', shortName: 'A' } });
      const nodeB = makeNode({ nodeNum: 200, user: { id: '!c8', longName: 'Bravo', shortName: 'B' } });
      mockUseNodes.mockReturnValue({ nodes: [nodeA, nodeB], isLoading: false, error: null });
      mockUseUI.mockReturnValue({
        activeTab: 'nodes',
        nodesNodeFilter: 'Alpha',
        sortField: 'longName',
        sortDirection: 'asc',
        setTracerouteLoading,
      });

      const { result: onNodesTab } = renderHook(() => useSourceView(baseParams()));
      expect(onNodesTab.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);

      mockUseUI.mockReturnValue({
        activeTab: 'messages',
        nodesNodeFilter: 'Alpha',
        sortField: 'longName',
        sortDirection: 'asc',
        setTracerouteLoading,
      });
      const { result: onMessagesTab } = renderHook(() => useSourceView(baseParams()));
      // messagesNodeFilter is separate — nodesNodeFilter text search is skipped off the nodes tab
      expect(onMessagesTab.current.processedNodes.map(n => n.nodeNum).sort()).toEqual([100, 200]);
    });

    describe('agedOutAircraftNodes (#5364/#5365 Phase 2 "Show aged-out")', () => {
      const oldSec = Math.floor(Date.now() / 1000) - 72 * 3600; // older than the 24 h window

      it('lists aged-out aircraft that processedNodes drops, skipping the age window', () => {
        const agedOut = makeNode({ nodeNum: 200, isIgnored: true, likelyAircraft: true, aircraftAgedOutAt: 1, lastHeard: oldSec });
        const manual = makeNode({ nodeNum: 300, isIgnored: true, lastHeard: oldSec });
        const fresh = makeNode({ nodeNum: 100 });
        mockUseNodes.mockReturnValue({ nodes: [fresh, agedOut, manual], isLoading: false, error: null });

        const { result } = renderHook(() => useSourceView(baseParams()));
        expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);
        // Only the aged-out one; a manual ignore never comes back through this list.
        expect(result.current.agedOutAircraftNodes.map(n => n.nodeNum)).toEqual([200]);
      });

      it('an aircraft flagged but not ignored is not in the aged-out list', () => {
        const flagged = makeNode({ nodeNum: 200, isIgnored: false, likelyAircraft: true, aircraftAgedOutAt: 1 });
        mockUseNodes.mockReturnValue({ nodes: [flagged], isLoading: false, error: null });
        const { result } = renderHook(() => useSourceView(baseParams()));
        expect(result.current.agedOutAircraftNodes).toEqual([]);
      });

      it('applies the other node filters to aged-out nodes (text search)', () => {
        const a = makeNode({ nodeNum: 200, isIgnored: true, aircraftAgedOutAt: 1, lastHeard: oldSec, user: { id: '!c8', longName: 'Alpha', shortName: 'A' } });
        const b = makeNode({ nodeNum: 300, isIgnored: true, aircraftAgedOutAt: 1, lastHeard: oldSec, user: { id: '!12c', longName: 'Bravo', shortName: 'B' } });
        mockUseNodes.mockReturnValue({ nodes: [a, b], isLoading: false, error: null });
        mockUseUI.mockReturnValue({
          activeTab: 'nodes',
          nodesNodeFilter: 'Bravo',
          sortField: 'longName',
          sortDirection: 'asc',
          setTracerouteLoading,
        });
        const { result } = renderHook(() => useSourceView(baseParams()));
        expect(result.current.agedOutAircraftNodes.map(n => n.nodeNum)).toEqual([300]);
      });

      it('does not repeat a node already in processedNodes (showIgnored on)', () => {
        const agedOut = makeNode({ nodeNum: 200, isIgnored: true, aircraftAgedOutAt: 1 });
        mockUseNodes.mockReturnValue({ nodes: [agedOut], isLoading: false, error: null });
        const { result } = renderHook(() =>
          useSourceView(baseParams({ nodeFilters: { ...defaultNodeFilters, showIgnored: true } })),
        );
        expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([200]);
        expect(result.current.agedOutAircraftNodes).toEqual([]);
      });
    });

    describe('Hidden from map filter (#5952)', () => {
      const hidden = () => makeNode({ nodeNum: 200, hideFromMap: true, user: { id: '!c8', longName: 'Hidden', shortName: 'H' } });
      const shown = () => makeNode({ nodeNum: 100, user: { id: '!64', longName: 'Shown', shortName: 'S' } });

      it('keeps hidden-from-map nodes in the list when the filter is off', () => {
        mockUseNodes.mockReturnValue({ nodes: [shown(), hidden()], isLoading: false, error: null });
        const { result } = renderHook(() => useSourceView(baseParams()));
        expect(result.current.processedNodes.map(n => n.nodeNum).sort()).toEqual([100, 200]);
      });

      it('show mode lists only the nodes marked Hide from Map', () => {
        mockUseNodes.mockReturnValue({ nodes: [shown(), hidden()], isLoading: false, error: null });
        const { result } = renderHook(() =>
          useSourceView(baseParams({ nodeFilters: { ...defaultNodeFilters, showHiddenFromMap: true } })),
        );
        expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([200]);
      });

      it('hide mode drops the nodes marked Hide from Map', () => {
        mockUseNodes.mockReturnValue({ nodes: [shown(), hidden()], isLoading: false, error: null });
        const { result } = renderHook(() =>
          useSourceView(
            baseParams({ nodeFilters: { ...defaultNodeFilters, filterMode: 'hide', showHiddenFromMap: true } }),
          ),
        );
        expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([100]);
      });
    });

    it('sorts favorites before non-favorites', () => {
      const favorite = makeNode({ nodeNum: 200, isFavorite: true, user: { id: '!c8', longName: 'Zeta', shortName: 'Z' } });
      const nonFavorite = makeNode({ nodeNum: 100, isFavorite: false, user: { id: '!64', longName: 'Alpha', shortName: 'A' } });
      mockUseNodes.mockReturnValue({ nodes: [nonFavorite, favorite], isLoading: false, error: null });

      const { result } = renderHook(() => useSourceView(baseParams()));
      expect(result.current.processedNodes.map(n => n.nodeNum)).toEqual([200, 100]);
    });
  });

  describe('traceroute selection state transitions', () => {
    it('onSelectRouteSegment (wired into useTraceroutePaths callbacks) calls setSelectedRouteSegment', () => {
      const setSelectedRouteSegment = vi.fn();
      renderHook(() => useSourceView(baseParams({ setSelectedRouteSegment })));

      expect(mockUseTraceroutePaths).toHaveBeenCalledTimes(1);
      const passedParams = mockUseTraceroutePaths.mock.calls[0][0];
      passedParams.callbacks.onSelectRouteSegment(111, 222);

      expect(setSelectedRouteSegment).toHaveBeenCalledWith({ nodeNum1: 111, nodeNum2: 222 });
    });

    it('onSelectNode (wired into useTraceroutePaths callbacks) selects the node and centers the map', () => {
      renderHook(() => useSourceView(baseParams()));

      const passedParams = mockUseTraceroutePaths.mock.calls[0][0];
      passedParams.callbacks.onSelectNode('!abc', [40.1, -75.2]);

      expect(setSelectedNodeId).toHaveBeenCalledWith('!abc');
      expect(setMapCenterTarget).toHaveBeenCalledWith([40.1, -75.2]);
    });

    it('passes visibleNodeNums through to useTraceroutePaths, excluding hidden/incomplete/off-transport nodes', () => {
      const visible = makeNode({ nodeNum: 100, position: { latitude: 40, longitude: -75 } as any });
      const hidden = makeNode({ nodeNum: 200, position: { latitude: 41, longitude: -76 } as any, hideFromMap: true } as any);
      mockUseNodes.mockReturnValue({ nodes: [visible, hidden], isLoading: false, error: null });

      renderHook(() => useSourceView(baseParams()));

      const passedParams = mockUseTraceroutePaths.mock.calls[0][0];
      expect(passedParams.visibleNodeNums.has(100)).toBe(true);
      expect(passedParams.visibleNodeNums.has(200)).toBe(false);
    });

    it('excludes incomplete nodes from visibleNodeNums using showIncompleteNodes from useSettings(), not useUI() (#4412 Phase 3 WP3)', () => {
      const complete = makeNode({
        nodeNum: 100,
        position: { latitude: 40, longitude: -75 } as any,
        user: { id: '!64', longName: 'Alpha', shortName: 'ALFA', hwModel: 1 } as any,
      });
      const incomplete = makeNode({
        nodeNum: 200,
        position: { latitude: 41, longitude: -76 } as any,
        user: { id: '!c8', longName: 'Node !0000c8', shortName: '00C8' },
      });
      mockUseNodes.mockReturnValue({ nodes: [complete, incomplete], isLoading: false, error: null });

      // useUI() (see beforeEach) supplies no showIncompleteNodes key at all —
      // proves the hook isn't still reading it from there.
      mockUseSettings.mockReturnValue({ maxNodeAgeHours: 24, distanceUnit: 'metric', showIncompleteNodes: false });
      const { result: hidden } = renderHook(() => useSourceView(baseParams()));
      expect(hidden.current.visibleNodeNums.has(100)).toBe(true);
      expect(hidden.current.visibleNodeNums.has(200)).toBe(false);

      mockUseSettings.mockReturnValue({ maxNodeAgeHours: 24, distanceUnit: 'metric', showIncompleteNodes: true });
      const { result: shown } = renderHook(() => useSourceView(baseParams()));
      expect(shown.current.visibleNodeNums.has(100)).toBe(true);
      expect(shown.current.visibleNodeNums.has(200)).toBe(true);
    });
  });

  // #5283 maintainer review: mqtt_bridge/mqtt_broker sources have no RF path
  // — every node on them arrived over MQTT — so the RF/UDP/MQTT toggles (and
  // the saved showMqttNodes preference in particular) must not gate
  // visibility there. This mirrors the exact bug report: a stored
  // showMqttNodes=false must not blank an MQTT source's map.
  describe('MQTT-only sources bypass the RF/UDP/MQTT transport filter (#5283)', () => {
    it('keeps an MQTT-transport node in visibleNodeNums even with every toggle off, on an mqtt_bridge source', () => {
      mockUseSource.mockReturnValue({ sourceId: 'src-1', sourceName: 'Bridge', sourceType: 'mqtt_bridge' });
      mockUseMapContext.mockReturnValue({
        showPaths: false,
        showRoute: false,
        // The exact repro: a stored preference of false for all three.
        showMqttNodes: false,
        showUdpNodes: false,
        showRfNodes: false,
        showEstimatedPositions: true,
        setMapCenterTarget,
        traceroutes: [],
        selectedNodeId: null,
        setSelectedNodeId,
        mapZoom: 10,
        mapMaxAgeHours: null,
      });
      const mqttNode = makeNode({
        nodeNum: 100,
        position: { latitude: 40, longitude: -75 } as any,
        viaMqtt: true,
      });
      mockUseNodes.mockReturnValue({ nodes: [mqttNode], isLoading: false, error: null });

      const { result } = renderHook(() => useSourceView(baseParams()));

      expect(result.current.visibleNodeNums.has(100)).toBe(true);
    });

    it('keeps the toggles in effect on a non-MQTT-only source (meshtastic_tcp)', () => {
      mockUseSource.mockReturnValue({ sourceId: 'src-1', sourceName: 'RF', sourceType: 'meshtastic_tcp' });
      mockUseMapContext.mockReturnValue({
        showPaths: false,
        showRoute: false,
        showMqttNodes: false,
        showUdpNodes: false,
        showRfNodes: false,
        showEstimatedPositions: true,
        setMapCenterTarget,
        traceroutes: [],
        selectedNodeId: null,
        setSelectedNodeId,
        mapZoom: 10,
        mapMaxAgeHours: null,
      });
      const mqttNode = makeNode({
        nodeNum: 100,
        position: { latitude: 40, longitude: -75 } as any,
        viaMqtt: true,
      });
      mockUseNodes.mockReturnValue({ nodes: [mqttNode], isLoading: false, error: null });

      const { result } = renderHook(() => useSourceView(baseParams()));

      // Unchanged #3112 behaviour: an RF source still honors showMqttNodes=false.
      expect(result.current.visibleNodeNums.has(100)).toBe(false);
    });

    it('passes an all-true transportFlags to useTraceroutePaths on an mqtt_broker source, ignoring the stored toggles', () => {
      mockUseSource.mockReturnValue({ sourceId: 'src-1', sourceName: 'Broker', sourceType: 'mqtt_broker' });
      mockUseMapContext.mockReturnValue({
        showPaths: false,
        showRoute: false,
        showMqttNodes: false,
        showUdpNodes: false,
        showRfNodes: false,
        showEstimatedPositions: true,
        setMapCenterTarget,
        traceroutes: [],
        selectedNodeId: null,
        setSelectedNodeId,
        mapZoom: 10,
        mapMaxAgeHours: null,
      });

      renderHook(() => useSourceView(baseParams()));

      const passedParams = mockUseTraceroutePaths.mock.calls[0][0];
      expect(passedParams.transportFlags).toEqual({
        showRfNodes: true,
        showUdpNodes: true,
        showMqttNodes: true,
      });
    });
  });

  describe('centerMapOnNode', () => {
    it('centers the map on the node effective position', () => {
      const { result } = renderHook(() => useSourceView(baseParams()));

      act(() => {
        result.current.centerMapOnNode(makeNode({ position: { latitude: 12.5, longitude: -34.5 } as any } as any));
      });

      expect(setMapCenterTarget).toHaveBeenCalledWith([12.5, -34.5]);
    });
  });

  describe('handleTraceroute', () => {
    it('sets loading state and POSTs to /api/traceroute for the target node', async () => {
      const authFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
      const { result } = renderHook(() => useSourceView(baseParams({ authFetch })));

      await act(async () => {
        await result.current.handleTraceroute('!64');
      });

      expect(setTracerouteLoading).toHaveBeenCalledWith('!64');
      expect(authFetch).toHaveBeenCalledWith(
        'http://localhost:3001/api/traceroute',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ destination: 100, sourceId: 'src-1' }),
        })
      );
    });

    it('is a no-op when not connected', async () => {
      mockUseData.mockReturnValue({ currentNodeId: '!64', connectionStatus: 'disconnected' });
      const authFetch = vi.fn();
      const { result } = renderHook(() => useSourceView(baseParams({ authFetch })));

      await act(async () => {
        await result.current.handleTraceroute('!64');
      });

      expect(authFetch).not.toHaveBeenCalled();
      expect(setTracerouteLoading).not.toHaveBeenCalled();
    });
  });

  describe('toggleFavorite pending-request dedup (#4240)', () => {
    it('skips a second toggle while one is already in flight for the same source+node', async () => {
      const authFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
      const { result } = renderHook(() => useSourceView(baseParams({ authFetch })));
      const node = makeNode({ nodeNum: 100, isFavorite: false });
      const event = { stopPropagation: vi.fn() } as unknown as React.MouseEvent;

      // Prime the pending map as if a request is already in flight for this source+node.
      pendingFavoriteRequests.set('src-1:100', true);

      await act(async () => {
        await result.current.toggleFavorite(node, event);
      });

      expect(authFetch).not.toHaveBeenCalled();
    });

    it('sends the favorite toggle when no request is pending', async () => {
      const authFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ deviceSync: undefined }) });
      const { result } = renderHook(() => useSourceView(baseParams({ authFetch })));
      const node = makeNode({ nodeNum: 100, isFavorite: false });
      const event = { stopPropagation: vi.fn() } as unknown as React.MouseEvent;

      await act(async () => {
        await result.current.toggleFavorite(node, event);
      });

      expect(authFetch).toHaveBeenCalledWith(
        'http://localhost:3001/api/nodes/!64/favorite',
        expect.objectContaining({ method: 'POST' })
      );
    });

    // Pin for #3962 5.4 PR8: toggleFavorite used to write the optimistic
    // update via DataContext's setNodes; it now writes straight into the
    // poll query cache via setNodeFieldInCache (src/hooks/useServerData.ts).
    // These two tests pin that the optimistic-write/revert-on-error
    // behavior survived the migration instead of silently disappearing.
    it('optimistically writes isFavorite into the query cache before the request resolves', async () => {
      const authFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ deviceSync: undefined }) });
      const { result } = renderHook(() => useSourceView(baseParams({ authFetch })));
      const node = makeNode({ nodeNum: 100, isFavorite: false });
      const event = { stopPropagation: vi.fn() } as unknown as React.MouseEvent;

      await act(async () => {
        await result.current.toggleFavorite(node, event);
      });

      expect(mockSetNodeFieldInCache).toHaveBeenCalledWith(
        expect.anything(),
        'src-1',
        100,
        { isFavorite: true }
      );
    });

    it('reverts the optimistic write when the server rejects the toggle', async () => {
      const authFetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
      const { result } = renderHook(() => useSourceView(baseParams({ authFetch })));
      const node = makeNode({ nodeNum: 100, isFavorite: false });
      const event = { stopPropagation: vi.fn() } as unknown as React.MouseEvent;

      await act(async () => {
        await result.current.toggleFavorite(node, event);
      });

      // First call is the optimistic flip to true; the last call reverts
      // back to the original (false) once the request fails.
      const calls = mockSetNodeFieldInCache.mock.calls;
      expect(calls[0]).toEqual([expect.anything(), 'src-1', 100, { isFavorite: true }]);
      expect(calls[calls.length - 1]).toEqual([expect.anything(), 'src-1', 100, { isFavorite: false }]);
    });
  });
});
