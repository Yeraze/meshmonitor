/**
 * @vitest-environment jsdom
 *
 * Thin render test for selection dimming (issue #3788 WP-C, spec test #6).
 * `NodeMarkersLayer` is spiderfy/leaflet-heavy, so everything except the
 * opacity computation under test is mocked out — this only proves the
 * `isNodeEmphasized`/`selectionOpacity` wiring at the `<Marker opacity>` prop,
 * not marker/spiderfy behavior (already covered by other suites).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MapAnalysisProvider } from '../MapAnalysisContext';
import NodeMarkersLayer from './NodeMarkersLayer';
import { AnalysisSurfaceContext, type AnalysisSurface } from '../analysisSurface';

// The map's width in px, as Leaflet reports it (the popup needs its pan padding plus its own width clear).
let mapWidth = 1200;
const mapContainer = document.createElement('div');
vi.mock('react-leaflet', () => ({
  useMap: () => ({ getSize: () => ({ x: mapWidth, y: 800 }), getContainer: () => mapContainer, on: () => undefined, off: () => undefined }),
  Marker: (p: { opacity?: number; children?: React.ReactNode }) => (
    <div data-testid="marker" data-opacity={p.opacity}>
      {p.children}
    </div>
  ),
  Popup: (p: { autoPanPaddingTopLeft?: unknown; autoPanPaddingBottomRight?: unknown }) => (
    <div data-testid="popup" data-tl={JSON.stringify(p.autoPanPaddingTopLeft ?? null)} data-br={JSON.stringify(p.autoPanPaddingBottomRight ?? null)} />
  ),
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));
vi.mock('../../../hooks/useMarkerSpiderfier', () => ({
  useMarkerSpiderfier: () => ({
    addMarker: vi.fn(),
    removeMarker: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    getSpiderfier: vi.fn(),
  }),
  SHARED_SPIDERFIER_OPTIONS: {},
}));
vi.mock('../../../hooks/useMapAnalysisData', () => ({
  useHopCounts: () => ({ data: undefined }),
}));
vi.mock('../../../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ mapPinStyle: 'pin' }),
}));
vi.mock('../../../hooks/useDashboardData', () => ({
  useDashboardSources: () => ({ data: [{ id: 'a', name: 'A' }] }),
}));
vi.mock('../../Dashboard/DashboardNodePopup', () => ({
  default: () => null,
}));

const MOCK_ANALYSIS_NODES = [
  { node: { nodeNum: 1, sourceId: 'a', isMeshCore: false }, latLng: [30, -90] as [number, number], key: 'mt:1' },
  { node: { nodeNum: 2, sourceId: 'a', isMeshCore: false }, latLng: [31, -91] as [number, number], key: 'mt:2' },
];
vi.mock('../useAnalysisNodes', () => ({
  useAnalysisNodes: () => MOCK_ANALYSIS_NODES,
}));

function renderLayer(surface: AnalysisSurface = {}) {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <AnalysisSurfaceContext.Provider value={surface}>
        <MapAnalysisProvider>
          <NodeMarkersLayer />
        </MapAnalysisProvider>
      </AnalysisSurfaceContext.Provider>
    </QueryClientProvider>,
  );
}

describe('NodeMarkersLayer selection dimming', () => {
  beforeEach(() => localStorage.clear());

  it('renders both markers at full opacity with an empty selection', () => {
    renderLayer();
    const markers = screen.getAllByTestId('marker');
    expect(markers).toHaveLength(2);
    expect(markers.map((m) => m.getAttribute('data-opacity'))).toEqual(['1', '1']);
  });

  it('dims the unselected marker and keeps the selected one at full opacity', () => {
    localStorage.setItem(
      'mapAnalysis.config.v1',
      JSON.stringify({
        version: 1,
        layers: {
          markers: { enabled: true, lookbackHours: null },
          traceroutes: { enabled: false, lookbackHours: 24 },
          neighbors: { enabled: false, lookbackHours: 24 },
          heatmap: { enabled: false, lookbackHours: 24 },
          trails: { enabled: false, lookbackHours: 24 },
          hopShading: { enabled: false, lookbackHours: null },
          snrOverlay: { enabled: false, lookbackHours: null },
          waypoints: { enabled: true, lookbackHours: null },
          polarGrid: { enabled: false, lookbackHours: null },
        },
        sources: [],
        timeSlider: { enabled: false },
        inspectorOpen: true,
        selectedNodeIds: ['mt:1'],
      }),
    );
    renderLayer();
    const markers = screen.getAllByTestId('marker');
    expect(markers).toHaveLength(2);
    const opacities = markers.map((m) => m.getAttribute('data-opacity'));
    expect(opacities).toEqual(['1', String(0.3)]);
  });
});

describe('NodeMarkersLayer popup (what the surface asks for)', () => {
  beforeEach(() => localStorage.clear());

  it('Classic: the popup with Leaflet\'s default pan padding', () => {
    renderLayer();
    const popups = screen.getAllByTestId('popup');
    expect(popups).toHaveLength(2);
    expect(popups[0]).toHaveAttribute('data-tl', 'null');
  });

  it('pads the popup\'s auto-pan clear of the surface\'s overlays', () => {
    renderLayer({ nodePopup: { autoPanPaddingTopLeft: [12, 172], autoPanPaddingBottomRight: [364, 12] } });
    const [popup] = screen.getAllByTestId('popup');
    expect(popup).toHaveAttribute('data-tl', '[12,172]');
    expect(popup).toHaveAttribute('data-br', '[364,12]');
  });

  it('a map too narrow for the popup between its pan paddings still opens it, with the side paddings shrunk to fit', () => {
    const nodePopup = { autoPanPaddingTopLeft: [272, 172] as [number, number], autoPanPaddingBottomRight: [364, 12] as [number, number] };
    mapWidth = 758; // 1100 px window less the rail and sidebar
    renderLayer({ nodePopup });
    expect(screen.getAllByTestId('marker')).toHaveLength(2);
    const [narrow] = screen.getAllByTestId('popup');
    // 758 - 300 px of popup leaves 458 px for the two side paddings, shared as the surface asked (272 : 364).
    expect(narrow).toHaveAttribute('data-tl', '[195,172]');
    expect(narrow).toHaveAttribute('data-br', '[262,12]');
    mapWidth = 938; // 1280 px window
    renderLayer({ nodePopup });
    const wide = screen.getAllByTestId('popup').at(-1)!;
    expect(wide).toHaveAttribute('data-tl', '[272,172]');
    expect(wide).toHaveAttribute('data-br', '[364,12]');
    mapWidth = 1200;
  });

  it('a map narrower than the popup itself opens it with no side padding', () => {
    const nodePopup = { autoPanPaddingTopLeft: [272, 172] as [number, number], autoPanPaddingBottomRight: [364, 12] as [number, number] };
    mapWidth = 280;
    renderLayer({ nodePopup });
    const [popup] = screen.getAllByTestId('popup');
    expect(popup).toHaveAttribute('data-tl', '[0,172]');
    expect(popup).toHaveAttribute('data-br', '[0,12]');
    mapWidth = 1200;
  });

  it('re-measures when a panel narrows or widens the map (no window resize, so no Leaflet resize event)', () => {
    const callbacks: Array<() => void> = [];
    const RO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) { callbacks.push(cb); }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const nodePopup = { autoPanPaddingTopLeft: [272, 172] as [number, number], autoPanPaddingBottomRight: [364, 12] as [number, number] };
      mapWidth = 758;
      renderLayer({ nodePopup });
      expect(screen.getAllByTestId('popup')[0]).toHaveAttribute('data-tl', '[195,172]');
      // The side panel closes: the container widens. jsdom has no layout, so clientWidth is 0 and the
      // layer falls back to getSize(), which this stub answers with the new width.
      mapWidth = 938;
      act(() => callbacks.forEach((cb) => cb()));
      expect(screen.getAllByTestId('popup')).toHaveLength(2);
      expect(screen.getAllByTestId('popup')[0]).toHaveAttribute('data-tl', '[272,172]');
    } finally {
      globalThis.ResizeObserver = RO;
      mapWidth = 1200;
    }
  });

  it('no popup when the surface shows the node elsewhere', () => {
    renderLayer({ nodePopup: false });
    expect(screen.getAllByTestId('marker')).toHaveLength(2);
    expect(screen.queryByTestId('popup')).toBeNull();
  });
});
