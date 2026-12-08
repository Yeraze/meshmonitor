/**
 * @vitest-environment jsdom
 *
 * Path segments learned passively from received relay paths: fetched from
 * `/meshcore/path-links` and drawn under Show Paths (on by default), separate
 * from the neighbour lines.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
vi.mock('./hooks/useMeshCoreEstimatedPositions', () => ({ useMeshCoreEstimatedPositions: () => [] }));
import { MeshCoreMap } from './MeshCoreMap';

// WP3 (#6260): the map now pulls in the 3D toggle, local-marker authoring and
// permission hooks. Stub them so these suites stay about their own feature.
vi.mock('../../init', () => ({ appBasename: '' }));
vi.mock('../map/MapInstanceBridge', () => ({ MapInstanceBridge: () => null }));
vi.mock('../map/LocalMarkerPlacementBridge', () => ({ default: () => null }));
vi.mock('../map/layers/MapMarkersLayer', () => ({ LocalMarkers: () => null }));
vi.mock('../map/layers/CrossSourceLinksLayer', () => ({ CrossSourceLinksLayer: () => null }));
vi.mock('../../hooks/useTerrainCapabilities', () => ({
  useTerrainCapabilities: () => ({ enabled: false, terrainTiles: false, isLoading: false }),
}));
vi.mock('../../hooks/useMapMarkers', () => ({
  useMapMarkers: () => ({ markers: [], isLoading: false, create: vi.fn(), update: vi.fn(), remove: vi.fn() }),
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ hasPermission: () => false }),
}));


// #4835: the live packet traffic layer pulls in the socket context; off by default here.
// #5972: the ducting hooks need a QueryClient; with the admin switch off the
// control renders nothing and the layer never mounts.
vi.mock('../../hooks/useDuctingForecast', () => ({
  useDuctingEnabled: () => false,
  useDuctingForecast: () => ({ data: undefined }),
  DUCTING_MAX_HOURS_AHEAD: 72,
  DUCTING_STEP_HOURS: 3,
}));
vi.mock('../map/layers/PacketFlightsLayer', () => ({ PacketFlightsLayer: () => null }));

vi.mock('../map/BaseMap', () => ({
  BaseMap: ({ children }: { children: ReactNode }) => <div data-testid="base-map">{children}</div>,
}));

vi.mock('../map/layers/NodeMarkersLayer', () => ({
  NodeMarkersLayer: ({ markers }: { markers: Array<{ key: string }> }) => (
    <div data-testid="node-markers-layer" data-keys={markers.map((m) => m.key).join(',')} />
  ),
}));

vi.mock('../map/layers/NeighborLinksLayer', () => ({
  NeighborLinksLayer: ({ links }: { links: Array<{ key: string; children?: ReactNode }> }) => (
    <div data-testid="neighbor-links-layer" data-keys={links.map((l) => l.key).join(',')}>
      {links.map((l) => <div key={l.key} data-testid="neighbor-link-label">{l.children}</div>)}
    </div>
  ),
}));

vi.mock('../map/layers/MeshCorePathLinksLayer', () => ({
  MeshCorePathLinksLayer: ({ links, positionByKey }: { links: Array<{ nodeAPublicKey: string; nodeBPublicKey: string }>; positionByKey: Map<string, unknown> }) => (
    <div
      data-testid="path-links-layer"
      data-count={links.length}
      data-ends={links.map((l) => [l.nodeAPublicKey, l.nodeBPublicKey].every((k) => positionByKey.has(k))).join(',')}
    />
  ),
}));

vi.mock('../GeoJsonOverlay', () => ({ default: () => null }));
vi.mock('../MapLegend', () => ({ default: () => null }));
vi.mock('../MeasureDistanceController', () => ({ default: () => null }));
vi.mock('../PolarGridOverlay', () => ({ default: () => null }));

vi.mock('react-leaflet', () => ({
  Popup: ({ children }: { children: ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  Polyline: () => null,
}));

vi.mock('../../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ mapTileset: 'osm', customTilesets: [], setMapTileset: vi.fn() }),
  useDisplaySettings: () => ({ timeFormat: '24', dateFormat: 'MM/DD/YYYY' }),
}));

vi.mock('../../contexts/SourceContext', () => ({
  useSource: () => ({ sourceId: 'src-1' }),
}));

const KEY_A = 'f4'.repeat(32);
const KEY_B = '9e'.repeat(32);
const calls = vi.hoisted(() => ({ urls: [] as string[] }));

vi.mock('../../services/api', () => ({
  default: {
    getBaseUrl: vi.fn().mockResolvedValue(''),
    get: vi.fn().mockImplementation((url: string) => {
      calls.urls.push(url);
      return Promise.resolve(
        url.includes('/meshcore/path-links')
          ? { success: true, data: { items: [{ nodeAPublicKey: KEY_B, nodeBPublicKey: KEY_A, observations: 4, firstSeenAt: 1, lastSeenAt: Date.now() }] } }
          : { success: true, data: { items: [] } },
      );
    }),
  },
}));

vi.mock('../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => vi.fn().mockResolvedValue({ ok: true }),
}));

const contacts = [
  { publicKey: KEY_A, advName: 'R1', advType: 2, latitude: 49.6, longitude: 36.1 },
  { publicKey: KEY_B, advName: 'R2', advType: 2, latitude: 49.9, longitude: 36.3 },
];

describe('MeshCoreMap — passive path segments', () => {
  beforeEach(() => {
    localStorage.clear();
    calls.urls.length = 0;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
  });

  it('fetches the source path links and draws them under Show Paths', async () => {
    render(<MeshCoreMap contacts={contacts} selectedPublicKey={null} />);
    await waitFor(() => expect(screen.getByTestId('path-links-layer').getAttribute('data-count')).toBe('1'));
    expect(screen.getByTestId('path-links-layer').getAttribute('data-ends')).toBe('true');
    expect(calls.urls).toContain('/api/sources/src-1/meshcore/path-links');
    // Neighbour lines stay separate: no path segment lands in that layer.
    expect(screen.getByTestId('neighbor-links-layer').getAttribute('data-keys')).toBe('');
  });
});
