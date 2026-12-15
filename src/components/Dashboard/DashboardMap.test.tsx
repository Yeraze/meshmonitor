/**
 * @vitest-environment jsdom
 */
import { useEffect, useRef } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import DashboardMap from './DashboardMap';
import { darkOverlayColors } from '../../config/overlayColors';
// D3's most-permissive cross-source rule (#4412 Phase 3): DashboardMap itself
// takes maxNodeAgeHours as a plain prop (unchanged by Phase 3), but the value
// DashboardPage feeds it is `maxAcross(...)` over every source in view. Using
// the real exported helper here — rather than a disconnected literal — ties
// these tests to the actual rule instead of a number that happens to match it.
import { maxAcross } from '../../hooks/useNodeDisplaySettings';
import { NODE_DISPLAY_NUMERIC_DEFAULTS } from '../../constants/nodeDisplayDefaults';

// Shared, mutable mocks for the map instance and settings so individual tests
// can assert fitBounds behavior and toggle the Default Map Center (issue #4125).
const mocks = vi.hoisted(() => ({
  fitBounds: vi.fn(),
  // Counts Marker renders, for the marker memoization test.
  markerRenders: 0,
  settings: {
    mapPinStyle: 'official' as string,
    overlayColors: undefined as unknown,
    setMapTileset: undefined as unknown,
    defaultMapCenterLat: null as number | null,
    defaultMapCenterLon: null as number | null,
    defaultMapCenterZoom: null as number | null,
    activeStyleJson: null as Record<string, unknown> | null,
  },
  // #4704: terrain capabilities gate the 2D/3D toggle. Default unavailable so
  // existing tests stay on the 2D BaseMap; the 3D tests flip it on.
  terrainCaps: { enabled: false, terrainTiles: false, isLoading: false },
  rendered3DNodes: [] as unknown[][],
  // #6826: each source's "Node dimming" settings (empty = nothing dims).
  dimmingBySource: new Map<string, { enabled: boolean; startHours: number; minOpacity: number }>(),
  geoJsonLayers: [] as Array<{ id: string; name: string; visible: boolean; style: { color: string } }>,
  // #5097: the Show RF / UDP / MQTT toggles have to vary per test to exercise
  // the route-segment transport filter. Defaults match what the static mock
  // used before, so every pre-existing test is unaffected.
  mapContext: {
    showPaths: false,
    showRoute: false,
    showRfNodes: true,
    showUdpNodes: true,
    showMqttNodes: true,
    // #5364/#5365 Phase 2 "Show aged-out".
    showAgedOutAircraft: false,
    // #5364/#5365 Phase 3 flight trails.
    aircraftDisplayMode: 'mark' as string,
    showRepeatersOnly: false,
    showAircraftTrails: false,
    colorNodesByGateway: false,
    // #5561 cross-source "heard here" edges.
    showCrossSourceLinks: false,
    // #5580 traceroute-confirmed sub-toggle (default on in the real context).
    showTracerouteConfirmedLinks: true,
    // #5734 ducting overlay toggle.
    showDucting: false,
  },
  // #5734: the admin's ductingOverlayEnabled switch, as the hook reads it.
  ductingEnabled: false,
  setShowDucting: vi.fn(),
  setShowRepeatersOnly: vi.fn(),
  setShowCrossSourceLinks: vi.fn(),
  setShowTracerouteConfirmedLinks: vi.fn(),
  // #5580: props the map hands the confirmed-links layer (null = not mounted).
  confirmedLayerProps: null as null | { enabled: boolean; sourceIds: string[]; lookbackHours: number },
  // #5561: props the map hands the cross-source layer (null = not mounted).
  crossSourceLayerProps: null as null | { enabled: boolean; sourceIds: string[]; lookbackHours: number },
  // #5364/#5365 Phase 3: what `useAircraftTrails` returns, the args it was
  // last called with, and the descriptors the trails layer last received.
  aircraftTrails: [] as Array<{ sourceId: string; nodeNum: number; points: Array<{ lat: number; lon: number; alt: number | null; ts: number }> }>,
  aircraftTrailArgs: null as null | { enabled: boolean; hours: number; sourceIds?: string[] | null },
  renderedTrails: [] as Array<{ key: string; label: string; times: number[] }>,
  // Segments handed to the shared TraceroutePathsLayer on the last render.
  tracerouteSegments: [] as Array<{ fromNodeNum: number; toNodeNum: number; isMqtt: boolean }>,
  // #5283: sources backing `useDashboardSources()`, so tests can select a
  // `mqtt_bridge`/`mqtt_broker` source by id and exercise the MQTT-only
  // transport-filter bypass. Empty by default (pre-existing behaviour).
  dashboardSources: [] as Array<{ id: string; name: string; type: string; enabled: boolean }>,
}));

// #5097: DashboardMap builds its own per-record traceroute segments (it renders
// individual traceroutes rather than aggregating by node pair, so it cannot
// share `useTraceroutePaths`). Stub the shared layer to capture what it is
// handed — that list IS the filter's output. No pre-existing test renders
// traceroutes (`defaultProps.traceroutes` is empty), so this affects nothing else.
vi.mock('../map/layers/TraceroutePathsLayer', () => ({
  TraceroutePathsLayer: ({ segments }: { segments: Array<{ fromNodeNum: number; toNodeNum: number; isMqtt: boolean }> }) => {
    mocks.tracerouteSegments = segments;
    return <div data-testid="traceroute-paths-layer" data-count={segments.length} />;
  },
}));

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// DashboardMap now composes the shared `BaseMap` shell (#4047 Phase 7 WP7/10)
// instead of its own MapContainer/TileLayer. BaseMap transitively imports
// VectorTileLayer (real module pulls in maplibre-gl side effects) and the
// side-effecting leafletDefaultIcon module (mutates L.Icon.Default, which the
// `leaflet` mock below doesn't provide) — both are stubbed the same way
// BaseMap.test.tsx does it, so this bare-component render stays dependency-free.
// #4704: the 3D surface (Base3DMap → maplibre-gl) is heavy and irrelevant to
// these DOM-light 2D tests. Stub Map3DView, exposing the props the 3D tests
// assert on. Also short-circuit basemap3d/init so DashboardMap's unconditional
// 3D-basemap derivation and `appBasename` import don't pull real modules.
vi.mock('../map/Map3DView', () => ({
  Map3DView: ({ nodes, sourceIds, showNeighbors, showTraceroutes }: any) => {
    mocks.rendered3DNodes.push(nodes);
    return (
      <div
        data-testid="map-3d-view"
        data-node-count={nodes.length}
        data-source-ids={JSON.stringify(sourceIds)}
        data-show-neighbors={String(showNeighbors)}
        data-show-traceroutes={String(showTraceroutes)}
      />
    );
  },
}));
vi.mock('../../config/basemap3d', () => ({
  resolve3DBasemap: () => ({ tiles: [], attribution: '', maxZoom: 19, usedFallback: false }),
  buildTerrainTileUrl: () => '/api/elevation/tiles/{z}/{x}/{y}',
}));
vi.mock('../../init', () => ({ appBasename: '' }));
vi.mock('../../hooks/useTerrainCapabilities', () => ({
  useTerrainCapabilities: () => mocks.terrainCaps,
}));

vi.mock('../VectorTileLayer', () => ({
  // Surfaces styleJson as a data attribute (issue #4348) so tests can assert
  // DashboardMap forwards the active MapLibre style through to the vector
  // tile layer, matching NodesTab's behavior.
  VectorTileLayer: ({ styleJson }: { styleJson?: Record<string, unknown> }) => (
    <div data-testid="vector-tile-layer" data-style-json={styleJson ? JSON.stringify(styleJson) : ''} />
  ),
}));
vi.mock('../map/leafletDefaultIcon', () => ({}));

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  Marker: ({ children, opacity, ref }: any) => {
    // The shared NodeMarkersLayer (#4047 Phase 4 WP5) forwards a ref to
    // register each marker with the (mocked) spiderfier hook below. A plain
    // function component can't accept `ref` for real, so invoke it manually
    // on mount/unmount with a minimal fake marker — mirrors the pattern in
    // src/components/map/layers/NodeMarkersLayer.test.tsx.
    mocks.markerRenders++;
    const instRef = useRef<any>(null);
    if (!instRef.current) instRef.current = { openPopup: vi.fn(), off: vi.fn() };
    useEffect(() => {
      ref?.(instRef.current);
      return () => ref?.(null);
    }, [ref]);
    return <div data-testid="map-marker" data-opacity={opacity}>{children}</div>;
  },
  Popup: ({ children }: any) => <div data-testid="map-popup">{children}</div>,
  // #4042: expose resolved positions so tests can assert a neighbor line
  // terminates at a node's rendered marker position (not the link's raw
  // embedded lat/lng) — mirrors NeighborLinksLayer.test.tsx's mock.
  Polyline: ({ positions }: any) => (
    <div data-testid="map-polyline" data-positions={JSON.stringify(positions)} />
  ),
  Rectangle: () => <div data-testid="map-rectangle" />,
  // Required, not optional: the #4794 test below pushes a *visible* geoJsonLayer,
  // so DashboardMap renders <GeoJsonOverlay>, which reads `GeoJSON` off this
  // mock. Omitting it made vitest throw "No \"GeoJSON\" export is defined on the
  // react-leaflet mock" from inside GeoJsonOverlay's render — asynchronously,
  // after `findByLabelText('Coverage overlay')` had already resolved. The throw
  // tore down the tree, so the very next query failed with an empty <body> and
  // a misleading "Unable to find a label with the text of: 3D Terrain".
  // It only surfaced on slower runners, which made it read as a flake for days.
  // Mirrors EmbedMap.test.tsx's mock.
  GeoJSON: () => <div data-testid="geojson" />,
  useMap: () => ({ fitBounds: mocks.fitBounds, setView: vi.fn() }),
}));

// MapContext is normally provided by DashboardPage; in tests we mock the hook
// directly so the toggles default to a known state and don't fire any server
// preference fetches. Defaults below: RF/UDP/MQTT all visible (so transport
// filtering doesn't drop existing fixture nodes), traceroute/accuracy off.
vi.mock('../../contexts/MapContext', () => ({
  useMapContext: () => ({
    showPaths: mocks.mapContext.showPaths,
    setShowPaths: vi.fn(),
    showRoute: mocks.mapContext.showRoute,
    setShowRoute: vi.fn(),
    showAccuracyRegions: false,
    setShowAccuracyRegions: vi.fn(),
    showRfNodes: mocks.mapContext.showRfNodes,
    setShowRfNodes: vi.fn(),
    showUdpNodes: mocks.mapContext.showUdpNodes,
    setShowUdpNodes: vi.fn(),
    showMqttNodes: mocks.mapContext.showMqttNodes,
    setShowMqttNodes: vi.fn(),
    showNeighborInfo: true,
    setShowNeighborInfo: vi.fn(),
    showWaypoints: false,
    setShowWaypoints: vi.fn(),
    showLocalMarkers: false,
    setShowLocalMarkers: vi.fn(),
    showPolarGrid: false,
    setShowPolarGrid: vi.fn(),
    showCrossSourceLinks: mocks.mapContext.showCrossSourceLinks,
    setShowCrossSourceLinks: mocks.setShowCrossSourceLinks,
    showTracerouteConfirmedLinks: mocks.mapContext.showTracerouteConfirmedLinks,
    setShowTracerouteConfirmedLinks: mocks.setShowTracerouteConfirmedLinks,
    showDucting: mocks.mapContext.showDucting,
    setShowDucting: mocks.setShowDucting,
    ductingHoursAhead: 0,
    setDuctingHoursAhead: vi.fn(),
    showAgedOutAircraft: mocks.mapContext.showAgedOutAircraft,
    setShowAgedOutAircraft: vi.fn(),
    aircraftDisplayMode: mocks.mapContext.aircraftDisplayMode,
    showRepeatersOnly: mocks.mapContext.showRepeatersOnly,
    setShowRepeatersOnly: mocks.setShowRepeatersOnly,
    setAircraftDisplayMode: vi.fn(),
    showAircraftTrails: mocks.mapContext.showAircraftTrails,
    colorNodesByGateway: mocks.mapContext.colorNodesByGateway,
    setColorNodesByGateway: vi.fn(),
    setShowAircraftTrails: vi.fn(),
    aircraftTrailHours: 6,
    setAircraftTrailHours: vi.fn(),
  }),
}));

// #5364/#5365 Phase 3: stub the trails query (no QueryClient in this suite)
// and capture what the trails layer is handed.
vi.mock('../../hooks/useAircraftTrails', () => ({
  useAircraftTrails: (args: { enabled: boolean; hours: number; sourceIds?: string[] | null }) => {
    mocks.aircraftTrailArgs = args;
    return { data: args.enabled ? mocks.aircraftTrails : undefined };
  },
}));
// #5561: stub the cross-source layer (it runs a query; no QueryClient here)
// and capture its props.
vi.mock('../map/layers/CrossSourceLinksLayer', () => ({
  CrossSourceLinksLayer: (p: { enabled: boolean; sourceIds: string[]; lookbackHours: number }) => {
    mocks.crossSourceLayerProps = p;
    return <div data-testid="cross-source-links" />;
  },
}));
// #5580: likewise for the traceroute-confirmed sibling layer.
vi.mock('../map/layers/TracerouteConfirmedLinksLayer', () => ({
  TracerouteConfirmedLinksLayer: (p: { enabled: boolean; sourceIds: string[]; lookbackHours: number }) => {
    mocks.confirmedLayerProps = p;
    return <div data-testid="traceroute-confirmed-links" />;
  },
}));
// #5734: the ducting hooks run queries (no QueryClient here). The real
// control renders against these; the layer is a marker div.
vi.mock('../../hooks/useDuctingForecast', () => ({
  DUCTING_MAX_HOURS_AHEAD: 72,
  DUCTING_STEP_HOURS: 3,
  useDuctingEnabled: () => mocks.ductingEnabled,
  useDuctingForecast: () => ({ data: undefined, error: null, isFetching: false, isPlaceholderData: false }),
}));
vi.mock('../map/layers/DuctingLayer', () => ({
  default: () => <div data-testid="ducting-layer" />,
}));
vi.mock('../map/layers/AircraftTrailsLayer', () => ({
  default: (p: { trails: Array<{ key: string; label: string; times: number[] }> }) => {
    mocks.renderedTrails = p.trails;
    return <div data-testid="aircraft-trails" data-count={p.trails.length} />;
  },
}));

// #5364/#5365 Phase 2: expose the props the map hands the shared aircraft
// control, so the "N aged out" count can be asserted without i18n text.
vi.mock('../map/MapAircraftDisplayControl', () => ({
  default: (p: any) => (
    <div
      data-testid="aircraft-control"
      data-aged-out-count={String(p.agedOutCount)}
      data-show-aged-out={String(p.showAgedOut)}
      data-has-toggle={String(typeof p.onShowAgedOutChange === 'function')}
    />
  ),
}));

// Polar grid (#3971) pulls the source list + per-source status to resolve each
// source's own-node position. Mock the data hooks so the bare component renders
// without a QueryClient/AuthProvider; empty data ⇒ no grid, existing assertions
// (marker/polyline counts) are unaffected.
vi.mock('../../hooks/useDashboardData', () => ({
  useDashboardSources: () => ({ data: mocks.dashboardSources }),
  useSourceStatuses: () => new Map(),
  UNIFIED_SOURCE_ID: '__unified__',
}));

// #6826: per-source dimming settings come from a query (no QueryClient here).
vi.mock('../../hooks/useNodeDisplaySettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useNodeDisplaySettings')>()),
  useNodeDimmingBySource: () => mocks.dimmingBySource,
}));

// CSRF + api are provided by the app shell in production; mock them so the bare
// component renders and the GeoJSON layer fetch is inert in tests.
vi.mock('../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('../../services/api', () => ({
  default: {
    getBaseUrl: vi.fn().mockResolvedValue(''),
    get: vi.fn().mockImplementation(() => Promise.resolve(mocks.geoJsonLayers)),
  },
}));

// The marker popup (DashboardNodePopup) reads time/date format from
// SettingsContext; mock the display-settings hook so tests don't need a
// SettingsProvider.
vi.mock('../../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useDisplaySettings: () => ({ timeFormat: '24', dateFormat: 'MM/DD/YYYY' }),
  useSettings: () => mocks.settings,
}));

vi.mock('leaflet', () => ({
  default: {
    divIcon: () => ({}),
    latLngBounds: (...args: any[]) => ({ isValid: () => args.length > 0 }),
  },
  divIcon: () => ({}),
  latLngBounds: (...args: any[]) => ({ isValid: () => args.length > 0 }),
}));

const createNodeIconMock = vi.fn(() => ({}));
vi.mock('../../utils/mapIcons', () => ({
  createNodeIcon: (...args: any[]) => createNodeIconMock(...args),
  getHopColor: () => '#000',
}));

vi.mock('../../config/tilesets', () => ({
  // Resolves the fixture vector tileset (below) as a vector tileset so
  // BaseMap takes its VectorTileLayer branch (issue #4348 problem 4); every
  // other id keeps the pre-existing raster stub the rest of this file relies on.
  getTilesetById: (id: string) => (
    id === 'custom-vector-1'
      ? { url: 'http://tileserver.local/data/v3/{z}/{x}/{y}.pbf', attribution: '', maxZoom: 19, isVector: true }
      : { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OSM', maxZoom: 19 }
  ),
  DEFAULT_TILESET_ID: 'osm',
}));

vi.mock('./DashboardWaypoints', () => ({
  default: () => <div data-testid="dashboard-waypoints" />,
}));

// DashboardAtakContacts' import chain (AtakContactsLayer → useAtakContacts)
// reaches `../init`, which calls `api.setBaseUrl(...)` at module scope — a
// method the lean api mock above deliberately omits. Mock it out like
// DashboardWaypoints (#3691).
vi.mock('./DashboardAtakContacts', () => ({
  default: () => <div data-testid="dashboard-atak-contacts" />,
}));

// useMarkerSpiderfier drives the real Leaflet OverlappingMarkerSpiderfier,
// which needs a live map instance. DashboardMap no longer wires this itself
// (#4047 Phase 4 WP5) — it renders the shared NodeMarkersLayer, which calls
// the hook directly. In these DOM-light tests the map is mocked, so stub the
// hook to inert no-ops; addMarker is asserted below to prove every rendered
// marker still registers with the spiderfier (#3612).
const addMarkerMock = vi.fn();
const addListenerMock = vi.fn();
vi.mock('../../hooks/useMarkerSpiderfier', () => ({
  useMarkerSpiderfier: () => ({
    addMarker: addMarkerMock,
    removeMarker: vi.fn(),
    addListener: addListenerMock,
    removeListener: vi.fn(),
  }),
  SHARED_SPIDERFIER_OPTIONS: {},
}));

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const nowSeconds = Math.floor(Date.now() / 1000);
const recent = nowSeconds - 60; // 1 minute ago — well inside 24h window
const stale = nowSeconds - 60 * 60 * 48; // 48h ago — outside default 24h window

const nodeWithPosition = {
  user: { id: 'node-1', shortName: 'N1', longName: 'Node One' },
  position: { latitude: 35.0, longitude: -80.0 },
  hopsAway: 1,
  role: 1,
  lastHeard: recent,
};

const nodeWithoutPosition = {
  user: { id: 'node-2', shortName: 'N2', longName: 'Node Two' },
  position: null,
  hopsAway: 2,
  role: 1,
  lastHeard: recent,
};

const nodeWithZeroPosition = {
  user: { id: 'node-3', shortName: 'N3', longName: 'Node Three' },
  position: { latitude: 0, longitude: 0 },
  hopsAway: 3,
  role: 1,
  lastHeard: recent,
};

// #5283: an MQTT-transport node, used to prove the transport filter is
// skipped outright on an MQTT-only source rather than gated on showMqttNodes.
const mqttNodeWithPosition = {
  user: { id: 'node-mqtt', shortName: 'M1', longName: 'MQTT Node One' },
  position: { latitude: 37.0, longitude: -82.0 },
  hopsAway: 1,
  role: 1,
  lastHeard: recent,
  transportMechanism: 5, // TX_MQTT
};

const ignoredNodeWithPosition = {
  user: { id: 'node-4', shortName: 'N4', longName: 'Ignored Node' },
  position: { latitude: 36.5, longitude: -81.5 },
  hopsAway: 1,
  role: 1,
  lastHeard: recent,
  isIgnored: true,
};

const staleNodeWithPosition = {
  user: { id: 'node-5', shortName: 'N5', longName: 'Stale Node' },
  position: { latitude: 36.0, longitude: -81.0 },
  hopsAway: 1,
  role: 1,
  lastHeard: stale,
};

const staleFavoriteNodeWithPosition = {
  user: { id: 'node-6', shortName: 'N6', longName: 'Stale Favorite' },
  position: { latitude: 36.2, longitude: -81.2 },
  hopsAway: 1,
  role: 1,
  lastHeard: stale,
  isFavorite: true,
};

const neighborLinkWithPositions = {
  nodeNum: 1,
  neighborNodeNum: 2,
  nodeLatitude: 35.0,
  nodeLongitude: -80.0,
  neighborLatitude: 36.0,
  neighborLongitude: -81.0,
  bidirectional: true,
  snr: 5,
};

// #4042 fixtures: a node whose rendered marker position (100) DIFFERS from
// the neighbor-link's own embedded coordinates, to prove endpoint resolution
// prefers the marker. neighborNum 999 has no corresponding node/marker, so
// its endpoint must fall back to the link's embedded coordinates.
const nodeWithMergedPosition = {
  user: { id: 'node-7', shortName: 'N7', longName: 'Merged Position Node' },
  position: { latitude: 40.0, longitude: -90.0 },
  hopsAway: 1,
  role: 1,
  lastHeard: recent,
  nodeNum: 100,
};

const neighborLinkStaleEmbeddedCoords = {
  nodeNum: 100,
  neighborNodeNum: 999,
  // Stale/source-specific coordinates for nodeNum 100 — should be ignored in
  // favor of its rendered marker position (40.0, -90.0) above.
  nodeLatitude: 10.0,
  nodeLongitude: -20.0,
  // neighborNodeNum 999 has no node/marker on the map, so this embedded
  // fallback coordinate IS expected to be used.
  neighborLatitude: 50.0,
  neighborLongitude: -100.0,
  bidirectional: true,
  snr: 5,
};

const neighborLinkMissingPositions = {
  nodeNum: 3,
  neighborNodeNum: 4,
  nodeLatitude: null,
  nodeLongitude: null,
  neighborLatitude: 36.0,
  neighborLongitude: -81.0,
  bidirectional: false,
  snr: 3,
};

const defaultProps = {
  nodes: [],
  neighborInfo: [],
  meshcoreNeighbors: [],
  traceroutes: [],
  channels: [],
  tilesetId: 'osm',
  customTilesets: [],
  defaultCenter: { lat: 35.0, lng: -80.0 },
  sourceId: null,
  maxNodeAgeHours: NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours,
  maxInfraNodeAgeHours: 720, // #4899 infra window (30 days)
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('DashboardMap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    // #5097: back to the pre-existing defaults for every test that doesn't opt in.
    mocks.mapContext = {
      showPaths: false,
      showRoute: false,
      showRfNodes: true,
      showUdpNodes: true,
      showMqttNodes: true,
      showAgedOutAircraft: false,
      aircraftDisplayMode: 'mark',
      showRepeatersOnly: false,
      showAircraftTrails: false,
      colorNodesByGateway: false,
      showCrossSourceLinks: false,
      showTracerouteConfirmedLinks: true,
      showDucting: false,
    };
    mocks.ductingEnabled = false;
    mocks.crossSourceLayerProps = null;
    mocks.confirmedLayerProps = null;
    mocks.aircraftTrails = [];
    mocks.aircraftTrailArgs = null;
    mocks.renderedTrails = [];
    mocks.tracerouteSegments = [];
    // Reset the shared settings mock to "no Default Map Center configured".
    mocks.settings.mapPinStyle = 'official';
    mocks.settings.overlayColors = darkOverlayColors;
    mocks.settings.setMapTileset = vi.fn();
    mocks.settings.defaultMapCenterLat = null;
    mocks.settings.defaultMapCenterLon = null;
    mocks.settings.defaultMapCenterZoom = null;
    mocks.settings.activeStyleJson = null;
    // Default: terrain unavailable ⇒ no 3D toggle, stays on 2D BaseMap.
    mocks.terrainCaps = { enabled: false, terrainTiles: false, isLoading: false };
    mocks.rendered3DNodes.length = 0;
    mocks.dimmingBySource = new Map();
    mocks.geoJsonLayers.length = 0;
    mocks.dashboardSources = [];
  });

  // --- Default Map Center vs auto-fit (issue #4125) ---------------------------

  it('auto-fits bounds to node positions when no Default Map Center is configured', () => {
    render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
    expect(mocks.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('does not auto-fit bounds when a Default Map Center is configured (issue #4125)', () => {
    mocks.settings.defaultMapCenterLat = 27.5;
    mocks.settings.defaultMapCenterLon = -82.5;
    mocks.settings.defaultMapCenterZoom = 8;
    render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
    // A configured default center must win over auto-fit — otherwise the map
    // pans/zooms out to include stray out-of-region nodes (the reported bug).
    expect(mocks.fitBounds).not.toHaveBeenCalled();
  });

  // --- Zoom to fit (#4898) ---------------------------------------------------

  it('renders an enabled Zoom to fit button when nodes have positions (#4898)', () => {
    render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
    const btn = screen.getByLabelText('Zoom to fit all nodes') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.disabled).toBe(false);
  });

  it('disables Zoom to fit when no nodes have positions (#4898)', () => {
    render(<DashboardMap {...defaultProps} nodes={[]} />);
    const btn = screen.getByLabelText('Zoom to fit all nodes') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  // --- Features panel collapse (#3912) ---------------------------------------

  it('shows the Features panel toggles by default', () => {
    render(<DashboardMap {...defaultProps} />);
    expect(screen.getByText('Show Traceroute')).toBeInTheDocument();
  });

  it('#5561: has a Show Cross-Source Links toggle that is off by default and mounts no layer', () => {
    render(<DashboardMap {...defaultProps} />);
    const toggle = screen.getByRole('checkbox', { name: /map\.cross_source\.toggle|Show Cross-Source Links/ });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByTestId('cross-source-links')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(mocks.setShowCrossSourceLinks).toHaveBeenCalledWith(true);
  });

  it('#5561: mounts the cross-source layer for the map\'s sources once the toggle is on', () => {
    mocks.mapContext.showCrossSourceLinks = true;
    render(<DashboardMap {...defaultProps} sourceId="src-1" />);
    expect(screen.getByTestId('cross-source-links')).toBeInTheDocument();
    expect(mocks.crossSourceLayerProps).toMatchObject({ enabled: true, sourceIds: ['src-1'] });
  });

  describe('#5734: ducting overlay toggle', () => {
    it('is hidden, and no layer mounts, while the admin switch is off', () => {
      mocks.mapContext.showDucting = true;
      render(<DashboardMap {...defaultProps} />);
      expect(screen.queryByTestId('ducting-control')).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /map\.ducting\.toggle|Ducting/ })).not.toBeInTheDocument();
    });

    it('shows the toggle once the admin switch is on, and mounts the layer while ticked', () => {
      mocks.ductingEnabled = true;
      const { unmount } = render(<DashboardMap {...defaultProps} />);
      const toggle = screen.getByRole('checkbox', { name: /map\.ducting\.toggle|Ducting/ });
      expect(toggle).not.toBeChecked();
      expect(screen.queryByTestId('ducting-layer')).not.toBeInTheDocument();
      fireEvent.click(toggle);
      expect(mocks.setShowDucting).toHaveBeenCalledWith(true);
      unmount();

      mocks.mapContext.showDucting = true;
      render(<DashboardMap {...defaultProps} />);
      expect(screen.getByTestId('ducting-layer')).toBeInTheDocument();
      expect(screen.getByRole('slider', { name: /map\.ducting\.scrubber_label|Forecast time/ })).toBeInTheDocument();
    });
  });

  describe('#5580: traceroute-confirmed links sub-toggle', () => {
    const subToggle = () =>
      screen.queryByRole('checkbox', { name: /map\.traceroute_confirmed\.toggle|Traceroute-Confirmed Links/ });

    it('is hidden, and its layer unmounted, while Show Cross-Source Links is off', () => {
      render(<DashboardMap {...defaultProps} sourceId="src-1" />);
      expect(subToggle()).not.toBeInTheDocument();
      expect(screen.queryByTestId('traceroute-confirmed-links')).not.toBeInTheDocument();
    });

    it('appears checked under the parent, and mounts the sibling layer for the map\'s sources', () => {
      mocks.mapContext.showCrossSourceLinks = true;
      render(<DashboardMap {...defaultProps} sourceId="src-1" />);
      expect(subToggle()).toBeChecked();
      expect(screen.getByTestId('traceroute-confirmed-links')).toBeInTheDocument();
      expect(mocks.confirmedLayerProps).toMatchObject({ enabled: true, sourceIds: ['src-1'] });
      // The parent layer is still there: the two are siblings.
      expect(screen.getByTestId('cross-source-links')).toBeInTheDocument();
    });

    it('unticking it calls the setter; when off the sibling layer is not mounted but the parent stays', () => {
      mocks.mapContext.showCrossSourceLinks = true;
      const { unmount } = render(<DashboardMap {...defaultProps} sourceId="src-1" />);
      fireEvent.click(subToggle()!);
      expect(mocks.setShowTracerouteConfirmedLinks).toHaveBeenCalledWith(false);
      unmount();

      mocks.mapContext.showTracerouteConfirmedLinks = false;
      render(<DashboardMap {...defaultProps} sourceId="src-1" />);
      expect(subToggle()).not.toBeChecked();
      expect(screen.queryByTestId('traceroute-confirmed-links')).not.toBeInTheDocument();
      expect(screen.getByTestId('cross-source-links')).toBeInTheDocument();
    });
  });

  it('collapses the map controls sidebar when the collapse button is clicked (#4909)', () => {
    render(<DashboardMap {...defaultProps} />);
    fireEvent.click(screen.getByTitle('Hide Map controls'));
    expect(screen.queryByText('Show Traceroute')).not.toBeInTheDocument();
    // Collapsed → only the reopen toggle remains.
    expect(screen.getByTitle('Show Map controls')).toBeInTheDocument();
  });

  it('restores the collapsed sidebar from localStorage (#4909)', () => {
    localStorage.setItem('mm-dashboard-map-sidebar', 'true');
    render(<DashboardMap {...defaultProps} />);
    expect(screen.queryByText('Show Traceroute')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Show Map controls'));
    expect(screen.getByText('Show Traceroute')).toBeInTheDocument();
  });

  it('renders the map container', () => {
    render(<DashboardMap {...defaultProps} />);
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
    expect(screen.getByTestId('tile-layer')).toBeInTheDocument();
  });

  it('registers node markers with the shared spiderfier so co-located markers fan out (#3612)', () => {
    render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
    expect(addMarkerMock).toHaveBeenCalledTimes(1);
  });

  it('renders markers for nodes with valid positions', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithPosition]}
      />,
    );
    const markers = screen.getAllByTestId('map-marker');
    expect(markers.length).toBe(1);
  });

  it('fades markers by recency and keeps favorites fully opaque (#3886)', () => {
    // #6826: the fade follows the source's "Node dimming" settings.
    mocks.dimmingBySource = new Map([['src-a', { enabled: true, startHours: 0, minOpacity: 0.25 }]]);
    render(
      <DashboardMap
        {...defaultProps}
        sourceId="src-a"
        // 72h window so the 48h-old stale node survives the cutoff and can fade.
        maxNodeAgeHours={72}
        nodes={[nodeWithPosition, staleNodeWithPosition, staleFavoriteNodeWithPosition]}
      />,
    );
    const opacities = screen
      .getAllByTestId('map-marker')
      .map((m) => Number(m.getAttribute('data-opacity')));
    expect(opacities).toHaveLength(3);
    const [fresh, staleOpacity, favorite] = opacities;
    // Freshly heard node is ~fully opaque; the 48h-old node is clearly faded
    // but above the floor; the stale favorite bypasses the age fade entirely.
    expect(fresh).toBeGreaterThan(0.99);
    expect(favorite).toBe(1);
    expect(staleOpacity).toBeGreaterThan(0.25);
    // Strictly and clearly dimmer than fresh — guards against an inverted fade
    // (newer = more transparent) slipping through, which `< fresh` alone would
    // miss for a node heard just inside a wide window.
    expect(staleOpacity).toBeLessThan(0.7);
  });

  describe("per-source Node dimming (#6826)", () => {
    const at = (id: string, sourceId: string, hoursAgo: number, lat: number) => ({
      user: { id, shortName: id, longName: id },
      position: { latitude: lat, longitude: -80.0 },
      hopsAway: 1,
      role: 1,
      nodeNum: lat * 1000,
      sourceId,
      lastHeard: nowSeconds - hoursAgo * 3600,
    });
    const nodes = [at('A', 'src-a', 36, 35.1), at('B', 'src-b', 36, 35.2), at('C', 'src-c', 36, 35.3)];

    beforeEach(() => {
      mocks.dimmingBySource = new Map([
        ['src-a', { enabled: true, startHours: 0, minOpacity: 0.2 }],
        ['src-b', { enabled: true, startHours: 12, minOpacity: 0.6 }],
        ['src-c', { enabled: false, startHours: 0, minOpacity: 0.2 }],
      ]);
    });

    it('draws every marker at full opacity when its source has dimming off', () => {
      mocks.dimmingBySource = new Map([['src-a', { enabled: false, startHours: 0, minOpacity: 0.2 }]]);
      render(<DashboardMap {...defaultProps} maxNodeAgeHours={72} sourceId="src-a" nodes={[staleNodeWithPosition]} />);
      expect(screen.getByTestId('map-marker').getAttribute('data-opacity')).toBe('1');
    });

    it("fades each 2D marker by its own source's settings", () => {
      render(<DashboardMap {...defaultProps} maxNodeAgeHours={72} nodes={nodes} />);
      const opacities = screen.getAllByTestId('map-marker').map((m) => Number(m.getAttribute('data-opacity')));
      // 36 h of a 72 h window. A: 1 - 0.5 * 0.8. B: 1 - (24/60) * 0.4. C: off.
      expect(opacities).toEqual([0.6, 0.84, 1]);
    });

    it('gives the 3D markers the same per-source opacities', () => {
      mocks.terrainCaps = { enabled: true, terrainTiles: true, isLoading: false };
      render(<DashboardMap {...defaultProps} maxNodeAgeHours={72} nodes={nodes} />);
      fireEvent.click(screen.getByLabelText('3D Terrain'));
      const rendered = mocks.rendered3DNodes.at(-1) as Array<{ opacity: number }>;
      expect(rendered.map((n) => Math.round(n.opacity * 100) / 100)).toEqual([0.6, 0.84, 1]);
    });
  });

  // #4899: MeshCore infrastructure (advType 2/3) uses the separate infra
  // window on the cross-source Dashboard map, so repeaters/room servers don't
  // vanish between adverts even though they're past the companion window.
  describe('MeshCore infrastructure age window (#4899)', () => {
    const meshcoreRepeaterStale = {
      user: { id: 'mc-rpt', shortName: 'RPT', longName: 'Repeater' },
      position: { latitude: 36.1, longitude: -81.1 },
      hopsAway: 0, role: 0, lastHeard: stale, isMeshCore: true, advType: 2,
    };
    const meshcoreCompanionStale = {
      user: { id: 'mc-cmp', shortName: 'CMP', longName: 'Companion' },
      position: { latitude: 36.3, longitude: -81.3 },
      hopsAway: 0, role: 0, lastHeard: stale, isMeshCore: true, advType: 1,
    };

    it('keeps a stale repeater (past companion window, within infra window) but hides a stale companion', () => {
      // Defaults: companion 24h, infra 720h. Both nodes are 48h old.
      render(
        <DashboardMap
          {...defaultProps}
          nodes={[meshcoreRepeaterStale, meshcoreCompanionStale]}
        />,
      );
      expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
    });

    it('hides even a repeater once it is past the infra window', () => {
      render(
        <DashboardMap
          {...defaultProps}
          maxInfraNodeAgeHours={24}
          nodes={[meshcoreRepeaterStale]}
        />,
      );
      expect(screen.queryAllByTestId('map-marker')).toHaveLength(0);
    });

    it('never hides infrastructure when the infra window is 0 (never)', () => {
      const ancientRepeater = {
        ...meshcoreRepeaterStale,
        lastHeard: nowSeconds - 60 * 60 * 5000, // ~208 days old
      };
      render(
        <DashboardMap
          {...defaultProps}
          maxInfraNodeAgeHours={0}
          nodes={[ancientRepeater]}
        />,
      );
      expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
    });
  });

  it('forwards the configured map pin style to createNodeIcon (issue #3364)', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithPosition]}
      />,
    );
    expect(createNodeIconMock).toHaveBeenCalledWith(
      expect.objectContaining({ pinStyle: 'official' }),
    );
  });

  it('marks CLIENT_BASE as infrastructure and passes TRACKER its badge category (#6008)', () => {
    const clientBase = { ...nodeWithPosition, user: { id: 'node-base', shortName: 'BS', longName: 'Base' }, role: 12 };
    const tracker = { ...nodeWithPosition, user: { id: 'node-trk', shortName: 'TR', longName: 'Tracker' }, role: 5, position: { latitude: 35.1, longitude: -80.1 } };
    createNodeIconMock.mockClear();
    render(<DashboardMap {...defaultProps} nodes={[clientBase, tracker]} />);
    expect(createNodeIconMock).toHaveBeenCalledWith(
      expect.objectContaining({ shortName: 'BS', isRouter: true, roleCategory: 'mtClientBase' }),
    );
    expect(createNodeIconMock).toHaveBeenCalledWith(
      expect.objectContaining({ shortName: 'TR', isRouter: false, roleCategory: 'mtTracker' }),
    );
  });

  it('does not render markers for nodes without positions', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithoutPosition, nodeWithZeroPosition]}
      />,
    );
    expect(screen.queryAllByTestId('map-marker')).toHaveLength(0);
  });

  it('renders polylines for neighbor links that have positions', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithPosition]}
        neighborInfo={[neighborLinkWithPositions, neighborLinkMissingPositions]}
      />,
    );
    const polylines = screen.getAllByTestId('map-polyline');
    // Only the link with valid positions should be rendered. Interactive
    // links render two polylines since the thin-line click-target fix
    // (visible line + invisible wide hit companion sharing its positions).
    expect(polylines.length).toBe(2);
    expect(new Set(polylines.map((p) => p.getAttribute('data-positions'))).size).toBe(1);
  });

  it('resolves a neighbor-link endpoint to the rendered marker position when present, falling back to the embedded coordinate otherwise (#4042)', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithMergedPosition]}
        neighborInfo={[neighborLinkStaleEmbeddedCoords]}
      />,
    );
    // Interactive links render visible + hit-companion polylines with the
    // same positions since the thin-line click-target fix — check the first.
    const polyline = screen.getAllByTestId('map-polyline')[0];
    const positions = JSON.parse(polyline.getAttribute('data-positions') ?? 'null');
    // nodeNum 100 has a rendered marker at [40.0, -90.0] — the resolved
    // endpoint uses that marker position, NOT the link's stale embedded
    // [10.0, -20.0].
    expect(positions[0]).toEqual([40.0, -90.0]);
    // neighborNodeNum 999 has no node/marker on the map — its endpoint falls
    // back to the link's embedded coordinate.
    expect(positions[1]).toEqual([50.0, -100.0]);
  });

  it('shows empty state overlay when no nodes have positions', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithoutPosition, nodeWithZeroPosition]}
      />,
    );
    expect(screen.getByText('No node positions')).toBeInTheDocument();
    expect(
      screen.getByText(/Select a source with nodes that have GPS positions/),
    ).toBeInTheDocument();
  });

  it('does not show empty state when at least one node has a position', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithPosition, nodeWithoutPosition]}
      />,
    );
    expect(screen.queryByText('No node positions')).not.toBeInTheDocument();
  });

  // --- Loading overlay (initial-fetch spinner) --------------------------------

  it('shows the loading overlay instead of the empty state while isLoading is true', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithoutPosition, nodeWithZeroPosition]}
        isLoading
      />,
    );
    expect(screen.getByTestId('map-loading-overlay')).toBeInTheDocument();
    expect(screen.queryByText('No node positions')).not.toBeInTheDocument();
  });

  it('shows the empty state (not the loading overlay) once loading resolves with no positioned nodes', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithoutPosition, nodeWithZeroPosition]}
        isLoading={false}
      />,
    );
    expect(screen.queryByTestId('map-loading-overlay')).not.toBeInTheDocument();
    expect(screen.getByText('No node positions')).toBeInTheDocument();
  });

  it('shows neither overlay once loading resolves with positioned nodes', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithPosition]}
        isLoading={false}
      />,
    );
    expect(screen.queryByTestId('map-loading-overlay')).not.toBeInTheDocument();
    expect(screen.queryByText('No node positions')).not.toBeInTheDocument();
  });

  it('does not render markers for ignored nodes even when they have a position', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[nodeWithPosition, ignoredNodeWithPosition]}
      />,
    );
    const markers = screen.getAllByTestId('map-marker');
    expect(markers.length).toBe(1);
  });

  describe('Show aged-out (#5364/#5365 Phase 2)', () => {
    // Aged out long ago: older than the map window, which it must bypass.
    const agedOutAircraft = {
      user: { id: 'node-ac', shortName: 'AC', longName: 'Aged Aircraft' },
      position: { latitude: 36.8, longitude: -81.8 },
      hopsAway: 1,
      role: 1,
      lastHeard: stale,
      isIgnored: true,
      likelyAircraft: true,
      aircraftAgedOutAt: Date.now() - 3600_000,
    };
    // Ignored for another reason (manual/geo): never shown by this toggle.
    const otherIgnoredAircraft = { ...ignoredNodeWithPosition, likelyAircraft: true };

    it('hides aged-out aircraft by default but still counts them for the hint', () => {
      render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition, agedOutAircraft, otherIgnoredAircraft]} />);
      expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
      const ctl = screen.getByTestId('aircraft-control');
      expect(ctl.getAttribute('data-has-toggle')).toBe('true');
      expect(ctl.getAttribute('data-show-aged-out')).toBe('false');
      expect(ctl.getAttribute('data-aged-out-count')).toBe('1');
    });

    it('draws aged-out aircraft dimmed when on; manual/geo ignores stay hidden', () => {
      mocks.mapContext.showAgedOutAircraft = true;
      render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition, agedOutAircraft, otherIgnoredAircraft]} />);
      const markers = screen.getAllByTestId('map-marker');
      expect(markers).toHaveLength(2);
      expect(markers.map((m) => m.getAttribute('data-opacity'))).toContain('0.45');
      expect(screen.getByTestId('aircraft-control').getAttribute('data-aged-out-count')).toBe('1');
    });

    it('counts only aged-out nodes the map would draw (transport filter applies)', () => {
      mocks.mapContext.showAgedOutAircraft = true;
      mocks.mapContext.showRfNodes = false;
      mocks.mapContext.showUdpNodes = false;
      mocks.mapContext.showMqttNodes = false;
      render(<DashboardMap {...defaultProps} nodes={[agedOutAircraft]} />);
      expect(screen.queryAllByTestId('map-marker')).toHaveLength(0);
      expect(screen.getByTestId('aircraft-control').getAttribute('data-aged-out-count')).toBe('0');
    });
  });

  describe('Flight trails (#5364/#5365 Phase 3)', () => {
    const plane = {
      nodeNum: 0x7a000001,
      sourceId: 'src-a',
      user: { id: '!7a000001', shortName: 'PL', longName: 'Plane' },
      position: { latitude: 36.0, longitude: -81.0 },
      hopsAway: 1,
      role: 1,
      lastHeard: recent,
      likelyAircraft: true,
    };
    const favPlane = { ...plane, nodeNum: 0x7a000002, user: { id: '!7a000002', shortName: 'FP', longName: 'Fav Plane' }, isFavorite: true };
    const agedOut = {
      ...plane,
      nodeNum: 0x7a000003,
      user: { id: '!7a000003', shortName: 'AO', longName: 'Aged Plane' },
      lastHeard: stale,
      isIgnored: true,
      aircraftAgedOutAt: Date.now() - 3600_000,
    };
    const trailFor = (nodeNum: number, sourceId = 'src-a', base = 0) => ({
      sourceId,
      nodeNum,
      points: [
        { lat: 36, lon: -81, alt: null, ts: base + 1_000 },
        { lat: 36.1, lon: -81.1, alt: null, ts: base + 60_000 },
      ],
    });
    const drawnTrailNodes = () => mocks.renderedTrails.map((t) => t.key).sort();

    beforeEach(() => {
      mocks.aircraftTrails = [trailFor(plane.nodeNum), trailFor(favPlane.nodeNum), trailFor(agedOut.nodeNum)];
    });

    it('draws nothing and does not query while the toggle is off', () => {
      render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[plane]} />);
      expect(screen.queryByTestId('aircraft-trails')).not.toBeInTheDocument();
      expect(mocks.aircraftTrailArgs?.enabled).toBe(false);
    });

    it('draws a trail for each drawn aircraft on a per-source map', () => {
      mocks.mapContext.showAircraftTrails = true;
      render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[plane, favPlane, nodeWithPosition]} />);
      expect(mocks.aircraftTrailArgs).toMatchObject({ enabled: true, hours: 6, sourceIds: ['src-a'] });
      expect(drawnTrailNodes()).toEqual([`aircraft-trail-${plane.nodeNum}`, `aircraft-trail-${favPlane.nodeNum}`].sort());
    });

    it('Hide mode removes trails with the markers, except a favourite', () => {
      mocks.mapContext.showAircraftTrails = true;
      mocks.mapContext.aircraftDisplayMode = 'hide';
      render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[plane, favPlane]} />);
      expect(drawnTrailNodes()).toEqual([`aircraft-trail-${favPlane.nodeNum}`]);
    });

    it('aged-out aircraft get a trail only while Show aged-out is on', () => {
      mocks.mapContext.showAircraftTrails = true;
      const { unmount } = render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[plane, agedOut]} />);
      expect(drawnTrailNodes()).toEqual([`aircraft-trail-${plane.nodeNum}`]);
      unmount();

      mocks.mapContext.showAgedOutAircraft = true;
      render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[plane, agedOut]} />);
      expect(drawnTrailNodes()).toEqual([`aircraft-trail-${plane.nodeNum}`, `aircraft-trail-${agedOut.nodeNum}`].sort());
    });

    it('drops another source\'s trail on a per-source map', () => {
      mocks.mapContext.showAircraftTrails = true;
      mocks.aircraftTrails = [trailFor(plane.nodeNum, 'src-b')];
      render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[plane]} />);
      expect(mocks.renderedTrails).toEqual([]);
    });

    it('Unified merges one aircraft heard by two sources into one trail', () => {
      mocks.mapContext.showAircraftTrails = true;
      mocks.aircraftTrails = [trailFor(plane.nodeNum, 'src-a'), trailFor(plane.nodeNum, 'src-b', 2_000)];
      render(<DashboardMap {...defaultProps} sourceId="__unified__" nodes={[plane]} />);
      expect(mocks.aircraftTrailArgs?.sourceIds ?? null).toBeNull();
      expect(mocks.renderedTrails).toHaveLength(1);
      // 1_000 kept, 3_000 within 5 s dropped, 60_000 kept, 62_000 dropped.
      expect(mocks.renderedTrails[0].times).toEqual([1_000, 60_000]);
      expect(mocks.renderedTrails[0].label).toBe('Plane');
    });
  });

  describe('Repeaters only chip (#5891)', () => {
    const at = (n: number, extra: Record<string, unknown>) => ({
      nodeNum: 0x5a000000 + n,
      user: { id: `!5a00000${n}`, shortName: `R${n}`, longName: `Node ${n}` },
      position: { latitude: 35 + n * 0.1, longitude: -80 - n * 0.1 },
      hopsAway: 1,
      role: 0,
      lastHeard: recent,
      ...extra,
    });
    const mixed = [
      at(1, { role: 2 }),
      at(2, { role: 0 }),
      at(3, { role: 0, isFavorite: true }),
      at(4, { role: 0, isLocal: true }),
      at(5, { isMeshCore: true, advType: 2, role: undefined }),
      at(6, { isMeshCore: true, advType: 1, role: undefined }),
    ];

    it('off keeps every node', () => {
      render(<DashboardMap {...defaultProps} nodes={mixed} />);
      expect(screen.getAllByTestId('map-marker')).toHaveLength(6);
    });

    it('on keeps repeaters and the local node only, favourites included in the cut', () => {
      mocks.mapContext.showRepeatersOnly = true;
      render(<DashboardMap {...defaultProps} nodes={mixed} />);
      expect(screen.getAllByTestId('map-marker')).toHaveLength(3);
    });

    it('the header toggle reports the opposite value', () => {
      render(<DashboardMap {...defaultProps} nodes={mixed} />);
      const chip = document.querySelector('button[aria-pressed]') as HTMLButtonElement;
      expect(chip.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(chip);
      expect(mocks.setShowRepeatersOnly).toHaveBeenCalledWith(true);
    });
  });

  it('shows empty state when the only positioned node is ignored', () => {
    render(
      <DashboardMap
        {...defaultProps}
        nodes={[ignoredNodeWithPosition]}
      />,
    );
    expect(screen.getByText('No node positions')).toBeInTheDocument();
  });

  it('does not render markers for stale (inactive) nodes outside the maxNodeAgeHours window', () => {
    // Single source in view: D3's max-across rule over one value is a no-op,
    // but driving the prop through the real `maxAcross` helper — rather than
    // a disconnected literal — ties this test to the actual rule.
    const maxNodeAgeHours = maxAcross([NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours]);
    render(
      <DashboardMap
        {...defaultProps}
        maxNodeAgeHours={maxNodeAgeHours}
        nodes={[nodeWithPosition, staleNodeWithPosition]}
      />,
    );
    const markers = screen.getAllByTestId('map-marker');
    expect(markers.length).toBe(1);
  });

  it('renders markers for stale nodes that are favorites (favorites bypass age filter)', () => {
    const maxNodeAgeHours = maxAcross([NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours]);
    render(
      <DashboardMap
        {...defaultProps}
        maxNodeAgeHours={maxNodeAgeHours}
        nodes={[staleFavoriteNodeWithPosition]}
      />,
    );
    const markers = screen.getAllByTestId('map-marker');
    expect(markers.length).toBe(1);
  });

  // --- D3 most-permissive rule (#4412 Phase 3) --------------------------------
  //
  // DashboardMap merges nodes from every source into one view, so it cannot
  // use a single source's maxNodeAgeHours. DashboardPage instead feeds it
  // `maxAcross(...)` over every source's window (D3: "never hide a node a
  // source-scoped view would show"). These two tests exercise that rule at
  // the DashboardMap boundary directly.

  it('D3: with sources A=6h and B=72h in view, a node last heard 48h ago still renders', () => {
    const maxNodeAgeHours = maxAcross([6, 72]);
    render(
      <DashboardMap
        {...defaultProps}
        maxNodeAgeHours={maxNodeAgeHours}
        nodes={[staleNodeWithPosition]}
      />,
    );
    const markers = screen.getAllByTestId('map-marker');
    expect(markers.length).toBe(1);
  });

  it('D3 inverse: with every source at 6h, a node last heard 48h ago does not render', () => {
    const maxNodeAgeHours = maxAcross([6, 6]);
    render(
      <DashboardMap
        {...defaultProps}
        maxNodeAgeHours={maxNodeAgeHours}
        nodes={[staleNodeWithPosition]}
      />,
    );
    expect(screen.queryAllByTestId('map-marker')).toHaveLength(0);
  });

  // --- MeshCore neighbor links ------------------------------------------------

  const mcNodeA = {
    isMeshCore: true, publicKey: 'AAAA', nodeNum: 0,
    user: { id: 'mc:s:AAAA', shortName: 'A', longName: 'MC A' },
    position: { latitude: 35.0, longitude: -80.0 },
    hopsAway: 0, role: 0, lastHeard: recent,
  };
  const mcNodeB = {
    isMeshCore: true, publicKey: 'BBBB', nodeNum: 0,
    user: { id: 'mc:s:BBBB', shortName: 'B', longName: 'MC B' },
    position: { latitude: 36.0, longitude: -81.0 },
    hopsAway: 0, role: 0, lastHeard: recent,
  };
  const mcEdge = { id: 1, publicKey: 'AAAA', neighborPublicKey: 'BBBB', sourceId: 's', snr: 5, timestamp: recent * 1000 };

  it('renders a MeshCore neighbor link between two positioned MeshCore nodes', () => {
    render(
      <DashboardMap {...defaultProps} nodes={[mcNodeA, mcNodeB]} meshcoreNeighbors={[mcEdge]} />,
    );
    expect(screen.getAllByTestId('map-marker')).toHaveLength(2);
    // One MeshCore neighbor polyline (no traceroute/meshtastic-neighbor lines here).
    expect(screen.getAllByTestId('map-polyline')).toHaveLength(1);
  });

  it('does not render a MeshCore neighbor link when one endpoint node is not visible', () => {
    render(
      <DashboardMap {...defaultProps} nodes={[mcNodeA]} meshcoreNeighbors={[mcEdge]} />,
    );
    expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
    expect(screen.queryAllByTestId('map-polyline')).toHaveLength(0);
  });

  describe('Hide nodes without a current position advert (#5578)', () => {
    const mcStale = { ...mcNodeB, lastAdvertHadPosition: false, positionSource: 'contact' };
    const hideToggle = () => screen.getByRole('checkbox', { name: 'map.hidePositionlessAdverts' });

    it('is not offered when the map has no MeshCore nodes', () => {
      render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
      expect(screen.queryByRole('checkbox', { name: 'map.hidePositionlessAdverts' })).not.toBeInTheDocument();
    });

    it('is off by default: a node whose latest advert had no position is still drawn', () => {
      render(<DashboardMap {...defaultProps} nodes={[mcNodeA, mcStale]} />);
      expect(hideToggle()).not.toBeChecked();
      expect(screen.getAllByTestId('map-marker')).toHaveLength(2);
    });

    it('hides that marker when on, but keeps its neighbour line', () => {
      render(<DashboardMap {...defaultProps} nodes={[mcNodeA, mcStale]} meshcoreNeighbors={[mcEdge]} />);
      expect(screen.getAllByTestId('map-polyline')).toHaveLength(1);
      fireEvent.click(hideToggle());
      expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
      expect(screen.getAllByTestId('map-polyline')).toHaveLength(1);
      expect(localStorage.getItem('meshmonitor-meshcore-hidePositionlessAdverts')).toBe('true');
    });

    it('reads the same saved choice as the MeshCore map', () => {
      localStorage.setItem('meshmonitor-meshcore-hidePositionlessAdverts', 'true');
      render(<DashboardMap {...defaultProps} nodes={[mcNodeA, mcStale]} />);
      expect(hideToggle()).toBeChecked();
      expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
    });

    it('keeps unknown, telemetry-positioned and non-MeshCore nodes', () => {
      localStorage.setItem('meshmonitor-meshcore-hidePositionlessAdverts', 'true');
      const mcUnknown = { ...mcNodeA, lastAdvertHadPosition: null };
      const mcTelemetry = { ...mcNodeB, lastAdvertHadPosition: false, positionSource: 'telemetry' };
      // A Meshtastic node never carries the field; a stray false must not hide it.
      const meshtastic = { ...nodeWithPosition, lastAdvertHadPosition: false };
      render(<DashboardMap {...defaultProps} nodes={[mcUnknown, mcTelemetry, meshtastic]} />);
      expect(screen.getAllByTestId('map-marker')).toHaveLength(3);
    });
  });

  it('deduplicates a MeshCore link reported by multiple sources (drawn once)', () => {
    const reverseEdge = { id: 2, publicKey: 'BBBB', neighborPublicKey: 'AAAA', sourceId: 's2', snr: 4, timestamp: recent * 1000 };
    render(
      <DashboardMap {...defaultProps} nodes={[mcNodeA, mcNodeB]} meshcoreNeighbors={[mcEdge, reverseEdge]} />,
    );
    expect(screen.getAllByTestId('map-polyline')).toHaveLength(1);
  });

  // --- MeshCore marker keying (#4234) ----------------------------------------

  // Real API rows (buildSourceNodes / /api/nodes) always carry sourceId AND
  // nodeNum: 0 for MeshCore nodes — unlike mcNodeA/mcNodeB above, which have no
  // sourceId. Under the old `${sourceId}:${nodeNum}` key scheme every MeshCore
  // node on a source collapsed onto the same React key (`<sourceId>:0`), and
  // React's duplicate-key reconciliation duplicated markers / failed to unmount
  // them when the selected source changed — MeshCore ghost markers showed up on
  // every source's map.
  const mcApiNodeA = {
    nodeId: 'mc:src-mc:AAAA', nodeNum: 0, sourceId: 'src-mc', isMeshCore: true, publicKey: 'AAAA',
    user: { id: 'mc:src-mc:AAAA', shortName: 'A', longName: 'MC A' },
    position: { latitude: 35.0, longitude: -80.0 },
    hopsAway: 0, role: 0, lastHeard: recent,
  };
  const mcApiNodeB = {
    nodeId: 'mc:src-mc:BBBB', nodeNum: 0, sourceId: 'src-mc', isMeshCore: true, publicKey: 'BBBB',
    user: { id: 'mc:src-mc:BBBB', shortName: 'B', longName: 'MC B' },
    position: { latitude: 36.0, longitude: -81.0 },
    hopsAway: 0, role: 0, lastHeard: recent,
  };

  it('keys MeshCore markers uniquely despite shared sourceId + nodeNum 0 (#4234)', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<DashboardMap {...defaultProps} nodes={[mcApiNodeA, mcApiNodeB]} />);
      expect(screen.getAllByTestId('map-marker')).toHaveLength(2);
      const duplicateKeyErrors = consoleErrorSpy.mock.calls.filter((call) =>
        call.some((arg) => typeof arg === 'string' && arg.includes('same key')),
      );
      expect(duplicateKeyErrors).toHaveLength(0);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('removes MeshCore markers when the node list switches to another source (#4234)', () => {
    const { rerender } = render(
      <DashboardMap {...defaultProps} nodes={[mcApiNodeA, mcApiNodeB]} />,
    );
    expect(screen.getAllByTestId('map-marker')).toHaveLength(2);
    // Simulate picking a Meshtastic source in the sidebar: same map component,
    // new nodes prop. Every MeshCore marker must unmount.
    rerender(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
    const markers = screen.getAllByTestId('map-marker');
    expect(markers).toHaveLength(1);
    expect(markers[0].textContent).not.toContain('MC');
  });

  // --- Active Map Style passthrough (issue #4348 problem 4) --------------
  // DashboardMap previously never applied a custom MapLibre style at all —
  // it didn't consume activeStyleJson from SettingsContext or forward it to
  // BaseMap. These tests guard the fix: the vector tile layer must receive
  // whatever style is currently active, and must not blow up when none is.

  const vectorCustomTileset = {
    id: 'custom-vector-1',
    name: 'Self-hosted vector',
    url: 'http://tileserver.local/data/v3/{z}/{x}/{y}.pbf',
    attribution: '',
    isVector: true,
    createdAt: 0,
    updatedAt: 0,
  };

  it('forwards the active map style JSON into the vector tile layer', async () => {
    const styleJson = { version: 8, sources: {}, layers: [] };
    mocks.settings.activeStyleJson = styleJson;
    render(
      <DashboardMap
        {...defaultProps}
        tilesetId={vectorCustomTileset.id}
        customTilesets={[vectorCustomTileset]}
      />,
    );
    expect((await screen.findByTestId('vector-tile-layer')).dataset.styleJson).toBe(JSON.stringify(styleJson));
  });

  it('renders the vector tile layer without a style when no map style is active', async () => {
    render(
      <DashboardMap
        {...defaultProps}
        tilesetId={vectorCustomTileset.id}
        customTilesets={[vectorCustomTileset]}
      />,
    );
    expect((await screen.findByTestId('vector-tile-layer')).dataset.styleJson).toBe('');
  });

  // --- 2D/3D toggle (#4704) ---------------------------------------------------

  it('renders the 2D BaseMap and hides the 3D toggle when terrain is unavailable', () => {
    render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
    expect(screen.queryByTestId('map-3d-view')).not.toBeInTheDocument();
    expect(screen.queryByText('3D Terrain')).not.toBeInTheDocument();
  });

  it('offers the 3D toggle only when terrain tiles are available', () => {
    mocks.terrainCaps = { enabled: true, terrainTiles: true, isLoading: false };
    render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition]} />);
    expect(screen.getByText('3D Terrain')).toBeInTheDocument();
    // Starts in 2D until toggled.
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
    expect(screen.queryByTestId('map-3d-view')).not.toBeInTheDocument();
  });

  it('renders Map3DView (not BaseMap) after toggling 3D, for a single source', () => {
    mocks.terrainCaps = { enabled: true, terrainTiles: true, isLoading: false };
    render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[nodeWithPosition]} />);
    const toggle = screen.getByText('3D Terrain').previousSibling as HTMLInputElement;
    fireEvent.click(toggle);
    const view = screen.getByTestId('map-3d-view');
    expect(view).toBeInTheDocument();
    expect(screen.queryByTestId('map-container')).not.toBeInTheDocument();
    // Single-source map scopes the 3D lines to just that source.
    expect(JSON.parse(view.dataset.sourceIds ?? 'null')).toEqual(['src-a']);
    expect(view.dataset.nodeCount).toBe('1');
  });

  it('renders Map3DView on the Unified map after toggling 3D', () => {
    mocks.terrainCaps = { enabled: true, terrainTiles: true, isLoading: false };
    render(<DashboardMap {...defaultProps} sourceId="__unified__" nodes={[nodeWithPosition]} />);
    const toggle = screen.getByText('3D Terrain').previousSibling as HTMLInputElement;
    fireEvent.click(toggle);
    expect(screen.getByTestId('map-3d-view')).toBeInTheDocument();
    expect(screen.queryByTestId('map-container')).not.toBeInTheDocument();
  });

  it('disables 2D-only controls with a clear tooltip while 3D is active (#4794)', async () => {
    mocks.terrainCaps = { enabled: true, terrainTiles: true, isLoading: false };
    mocks.geoJsonLayers.push({
      id: 'coverage',
      name: 'Coverage overlay',
      visible: true,
      style: { color: '#ff0000' },
    });
    const secondNode = {
      ...nodeWithPosition,
      user: { id: 'node-2', shortName: 'N2', longName: 'Node Two' },
      position: { latitude: 35.1, longitude: -80.1 },
    };
    render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition, secondNode]} />);

    const controlNames = [
      'Measure Distance',
      'Show Accuracy Regions',
      'Show Waypoints',
      'Show Local Markers',
      'Show ATAK Contacts',
      'Show Polar Grid',
      'Show Legend',
      'Coverage overlay',
    ];
    await screen.findByLabelText('Coverage overlay');
    fireEvent.click(screen.getByLabelText('3D Terrain'));

    for (const name of controlNames) {
      const control = screen.getByLabelText(name) as HTMLInputElement;
      expect(control.disabled).toBe(true);
      expect(control.closest('label')?.getAttribute('title')).toBe('Not available in 3D');
    }
  });

  it('keeps the 3D node input stable across unrelated parent rerenders (#4794)', () => {
    mocks.terrainCaps = { enabled: true, terrainTiles: true, isLoading: false };
    const stableNodes = [nodeWithPosition];
    const { rerender } = render(<DashboardMap {...defaultProps} nodes={stableNodes} />);
    fireEvent.click(screen.getByLabelText('3D Terrain'));
    const first3DNodes = mocks.rendered3DNodes.at(-1);

    rerender(<DashboardMap {...defaultProps} nodes={stableNodes} isLoading />);

    expect(mocks.rendered3DNodes.at(-1)).toBe(first3DNodes);
  });

  it('forces 2D when terrain capabilities are lost after selecting 3D', () => {
    mocks.terrainCaps = { enabled: true, terrainTiles: true, isLoading: false };
    const { rerender } = render(
      <DashboardMap {...defaultProps} sourceId="src-a" nodes={[nodeWithPosition]} />,
    );
    const toggle = screen.getByText('3D Terrain').previousSibling as HTMLInputElement;
    fireEvent.click(toggle);
    expect(screen.getByTestId('map-3d-view')).toBeInTheDocument();
    // Capabilities resolve unavailable (e.g. elevation disabled) — the map must
    // drop back to 2D on the spot rather than strand the user in 3D.
    mocks.terrainCaps = { enabled: false, terrainTiles: false, isLoading: false };
    rerender(<DashboardMap {...defaultProps} sourceId="src-a" nodes={[nodeWithPosition]} />);
    expect(screen.queryByTestId('map-3d-view')).not.toBeInTheDocument();
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
  });
  describe('marker memoization (dashboard perf)', () => {
    it('re-renders only the markers whose node changed', () => {
      const other = {
        ...nodeWithPosition,
        user: { id: 'node-memo', shortName: 'NM', longName: 'Node Memo' },
        position: { latitude: 35.5, longitude: -80.5 },
      };
      const { rerender } = render(<DashboardMap {...defaultProps} nodes={[nodeWithPosition, other]} />);
      expect(screen.getAllByTestId('map-marker')).toHaveLength(2);
      const afterMount = mocks.markerRenders;

      // Unrelated prop change, same nodes array: no marker renders.
      rerender(<DashboardMap {...defaultProps} nodes={[nodeWithPosition, other]} isLoading />);
      expect(mocks.markerRenders).toBe(afterMount);

      // A new array holding the same node objects (a poll that changed
      // nothing for these nodes): still no marker renders.
      rerender(<DashboardMap {...defaultProps} nodes={[nodeWithPosition, other]} />);
      expect(mocks.markerRenders).toBe(afterMount);

      // One node moved: only its marker renders.
      const moved = { ...other, position: { latitude: 35.6, longitude: -80.5 } };
      rerender(<DashboardMap {...defaultProps} nodes={[nodeWithPosition, moved]} />);
      expect(mocks.markerRenders).toBe(afterMount + 1);
    });
  });
});

// ---------------------------------------------------------------------------
// #5097 — Show RF / UDP / MQTT on route segments
// ---------------------------------------------------------------------------
// DashboardMap builds its own per-record traceroute segments rather than going
// through `useTraceroutePaths` (it renders individual traceroutes; the Nodes map
// aggregates them by node pair). That means the transport filter is wired up in
// two places, and these tests cover the Dashboard's copy — the hook's copy is
// covered by useTraceroutePaths.transportFilter.test.tsx.
describe('DashboardMap — route segment transport filter (#5097)', () => {
  const TX_LORA = 1;
  const TX_MQTT = 5;
  const TX_MULTICAST_UDP = 6;
  const RAW_SENTINEL = -128; // INT8_MIN; /4 == the firmware unknown-SNR sentinel
  const RAW_GOOD = 40; // 10 dB

  const trNodes = [
    { nodeNum: 100, user: { id: '!64', shortName: 'A', longName: 'A' }, position: { latitude: 35.0, longitude: -80.0 }, hopsAway: 1, role: 1, lastHeard: recent },
    { nodeNum: 200, user: { id: '!c8', shortName: 'B', longName: 'B' }, position: { latitude: 35.2, longitude: -80.2 }, hopsAway: 1, role: 1, lastHeard: recent },
  ];

  /** One direct traceroute 100 <-> 200, carrying a record transport. */
  function trace(transportMechanism: number | null, snrRaw = RAW_GOOD) {
    return {
      id: 1,
      sourceId: 'src-a',
      fromNodeNum: 100,
      toNodeNum: 200,
      route: '[]',
      routeBack: '[]',
      snrTowards: JSON.stringify([snrRaw]),
      snrBack: JSON.stringify([snrRaw]),
      transportMechanism,
      // Milliseconds, unlike the `recent` node fixture above, which is a
      // `lastHeard` value in SECONDS. DashboardMap compares a traceroute's
      // timestamp against `Date.now() - maxAge`, so a seconds value reads as
      // 1970 and the row is dropped by the age filter before any transport
      // filtering happens — which would make every assertion here vacuous.
      timestamp: Date.now(),
      createdAt: Date.now(),
    };
  }

  function renderWith(traceroutes: unknown[]) {
    mocks.mapContext.showPaths = true;
    render(<DashboardMap {...defaultProps} sourceId="src-a" nodes={trNodes} traceroutes={traceroutes} />);
    return mocks.tracerouteSegments;
  }

  it('draws the segments when every toggle is on', () => {
    // A positive control for the four negative assertions below: without it,
    // an empty `segments` for any reason (age filter, unresolved positions)
    // would make every "is filtered out" test pass vacuously.
    expect(renderWith([trace(TX_MULTICAST_UDP)]).length).toBeGreaterThan(0);
  });

  it('hides a UDP-delivered traceroute when Show UDP is off', () => {
    mocks.mapContext.showUdpNodes = false;
    expect(renderWith([trace(TX_MULTICAST_UDP)])).toHaveLength(0);
  });

  it('hides an MQTT-delivered traceroute when Show MQTT is off', () => {
    mocks.mapContext.showMqttNodes = false;
    expect(renderWith([trace(TX_MQTT)])).toHaveLength(0);
  });

  it('keeps a pre-migration traceroute, which reads as RF', () => {
    // Upgrade safety on the Dashboard too: NULL must not mean "hidden".
    mocks.mapContext.showMqttNodes = false;
    mocks.mapContext.showUdpNodes = false;
    expect(renderWith([trace(null)]).length).toBeGreaterThan(0);
  });

  it('hides a sentinel hop of an RF traceroute when Show MQTT is off', () => {
    // Per-hop beats per-record: the traceroute arrived over LoRa, but the hop
    // itself carries the firmware unknown-SNR sentinel.
    mocks.mapContext.showMqttNodes = false;
    expect(renderWith([trace(TX_LORA, RAW_SENTINEL)])).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// #5283 maintainer review — MQTT-only sources bypass the transport filters
// ---------------------------------------------------------------------------
// mqtt_bridge/mqtt_broker sources have no RF path: every node on them arrived
// over MQTT, so the RF/UDP/MQTT toggles (and the saved `showMqttNodes`
// preference in particular) must not be able to blank the map. This is
// resolved from `useDashboardSources()` (not SourceContext — the Dashboard
// route renders outside any SourceProvider), so it exercises the
// `allSources`/`sourceId` lookup added in DashboardMap itself.
describe('DashboardMap — MQTT-only source bypasses transport filters (#5283)', () => {
  it('shows an MQTT-transport node even with every toggle off (the exact stored-false repro)', () => {
    mocks.mapContext.showRfNodes = false;
    mocks.mapContext.showUdpNodes = false;
    mocks.mapContext.showMqttNodes = false;
    mocks.dashboardSources = [
      { id: 'mqtt-src', name: 'MQTT Bridge', type: 'mqtt_bridge', enabled: true },
    ];

    render(<DashboardMap {...defaultProps} sourceId="mqtt-src" nodes={[mqttNodeWithPosition]} />);

    expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
    expect(screen.queryByText('No node positions')).not.toBeInTheDocument();
  });

  it('hides the RF/UDP/MQTT toggles in the Map Features panel for an mqtt_bridge source', () => {
    mocks.dashboardSources = [
      { id: 'mqtt-src', name: 'MQTT Bridge', type: 'mqtt_bridge', enabled: true },
    ];
    render(<DashboardMap {...defaultProps} sourceId="mqtt-src" />);

    expect(screen.queryByText('Show RF')).not.toBeInTheDocument();
    expect(screen.queryByText('Show UDP')).not.toBeInTheDocument();
    expect(screen.queryByText('Show MQTT')).not.toBeInTheDocument();
    // Unrelated toggles stay — this isn't hiding the whole panel.
    expect(screen.getByText('Show Traceroute')).toBeInTheDocument();
  });

  it('hides the toggles for an mqtt_broker source too', () => {
    mocks.mapContext.showRfNodes = false;
    mocks.mapContext.showUdpNodes = false;
    mocks.mapContext.showMqttNodes = false;
    mocks.dashboardSources = [
      { id: 'broker-src', name: 'MQTT Broker', type: 'mqtt_broker', enabled: true },
    ];

    render(<DashboardMap {...defaultProps} sourceId="broker-src" nodes={[mqttNodeWithPosition]} />);

    expect(screen.queryByText('Show MQTT')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
  });

  it('keeps the toggles and the #3112 defaults for a non-MQTT (RF) source', () => {
    mocks.mapContext.showMqttNodes = false;
    mocks.dashboardSources = [
      { id: 'rf-src', name: 'RF Source', type: 'meshtastic_tcp', enabled: true },
    ];

    render(<DashboardMap {...defaultProps} sourceId="rf-src" nodes={[mqttNodeWithPosition]} />);

    expect(screen.getByText('Show RF')).toBeInTheDocument();
    expect(screen.getByText('Show UDP')).toBeInTheDocument();
    expect(screen.getByText('Show MQTT')).toBeInTheDocument();
    // showMqttNodes=false on an RF source still filters MQTT-transport nodes
    // (#3112 behaviour, unaffected by the MQTT-only bypass above).
    expect(screen.queryAllByTestId('map-marker')).toHaveLength(0);
  });

  it('does not bypass the filter on the Unified map, which mixes sources by design', () => {
    mocks.mapContext.showMqttNodes = false;
    mocks.dashboardSources = [
      { id: 'mqtt-src', name: 'MQTT Bridge', type: 'mqtt_bridge', enabled: true },
    ];

    render(<DashboardMap {...defaultProps} sourceId="__unified__" nodes={[mqttNodeWithPosition]} />);

    expect(screen.getByText('Show MQTT')).toBeInTheDocument();
    expect(screen.queryAllByTestId('map-marker')).toHaveLength(0);
  });
});

// #5344: the Map Features age filter is the shared MapAgeFilterControl (also
// used by NodesTab). The global i18n mock echoes keys, so this pins which
// label the top ("All") stop picks; en.json wording is covered by
// MapAgeFilterControl.test.tsx.
describe('DashboardMap — Map age filter names the Settings window (#5344)', () => {
  it('reads "All (… from Settings)" at the top stop for a finite Settings window', () => {
    render(<DashboardMap {...defaultProps} maxNodeAgeHours={24} />);
    const slider = screen.getByRole('slider', { name: 'map.ageFilter' });
    expect(slider).toHaveAttribute('aria-valuetext', 'map.ageAllFromSettings');
    expect(screen.getByTestId('map-age-showing')).toBeInTheDocument();
    expect(screen.getByText('map.ageFilterHint')).toBeInTheDocument();
  });

  it('reads "no limit in Settings" when the Settings window is 0 (show all)', () => {
    render(<DashboardMap {...defaultProps} maxNodeAgeHours={0} />);
    const slider = screen.getByRole('slider', { name: 'map.ageFilter' });
    expect(slider).toHaveAttribute('aria-valuetext', 'map.ageAllUnlimited');
  });

  // #6386: the gateway legend shows a known name, keeping the raw id in parens
  // and in the tooltip; an unknown gateway falls back to its raw id.
  it('#6386: gateway legend shows the gateway name with its id, or the raw id when unknown', () => {
    mocks.mapContext.colorNodesByGateway = true;
    const gateways = [
      { sourceId: 'mqtt', gatewayId: '!04e36b84', gatewayNodeNum: 0x04e36b84, receptionCount: 1, lastHeard: recent },
      { sourceId: 'mqtt', gatewayId: '!0000beef', gatewayNodeNum: null, receptionCount: 1, lastHeard: recent },
    ];
    const relayed = { ...nodeWithPosition, nodeNum: 1, gateways };
    const gatewayNode = {
      nodeNum: 0x04e36b84,
      user: { id: '!04e36b84', shortName: 'GW1', longName: 'Hilltop Gateway' },
      position: null,
      lastHeard: recent,
    };
    render(<DashboardMap {...defaultProps} sourceId="__unified__" nodes={[relayed, gatewayNode]} />);
    const legend = screen.getByRole('note', { name: 'Node gateway colours' });
    const named = within(legend).getByText('Hilltop Gateway (!04e36b84)');
    expect(named).toHaveAttribute('title', '!04e36b84');
    expect(within(legend).getByText('!0000beef')).toBeInTheDocument();
  });
});
