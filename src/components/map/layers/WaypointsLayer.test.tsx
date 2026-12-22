/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MapAnalysisProvider } from '../../MapAnalysis/MapAnalysisContext';
import { AnalysisSurfaceContext } from '../../MapAnalysis/analysisSurface';

// Stub leaflet primitives so the tests don't need a real DOM map context.
vi.mock('react-leaflet', () => ({
  Marker: ({ children, position }: any) => (
    <div data-testid="waypoint-marker" data-pos={JSON.stringify(position)}>
      {children}
    </div>
  ),
  Popup: ({ children, autoPanPaddingTopLeft, autoPanPaddingBottomRight }: any) => (
    <div
      data-testid="waypoint-popup"
      data-pad={JSON.stringify({ tl: autoPanPaddingTopLeft ?? null, br: autoPanPaddingBottomRight ?? null })}
    >
      {children}
    </div>
  ),
}));

vi.mock('leaflet', () => ({
  default: {
    divIcon: vi.fn((opts: any) => opts),
  },
}));

vi.mock('../../../hooks/useDashboardData', () => ({
  useDashboardSources: () => ({
    data: [{ id: 'src-1', name: 'Source One' }],
  }),
}));

const sample = [
  {
    sourceId: 'src-1',
    waypointId: 1,
    ownerNodeNum: 555,
    latitude: 30,
    longitude: -90,
    expireAt: null,
    lockedTo: null,
    name: 'Camp',
    description: '',
    iconCodepoint: 0x1f3d5,
    iconEmoji: '🏕️',
    isVirtual: false,
    rebroadcastIntervalS: null,
    lastBroadcastAt: null,
    firstSeenAt: 1,
    lastUpdatedAt: 1,
  },
];

vi.mock('../../../hooks/useWaypoints', () => ({
  useWaypoints: () => ({
    waypoints: sample,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    create: { mutateAsync: vi.fn() },
    update: { mutateAsync: vi.fn() },
    remove: { mutateAsync: vi.fn() },
  }),
}));

import WaypointsLayer from './WaypointsLayer';

beforeEach(() => {
  localStorage.setItem(
    'mapAnalysis.config.v1',
    JSON.stringify({
      version: 1,
      layers: {
        markers: { enabled: false, lookbackHours: null },
        traceroutes: { enabled: false, lookbackHours: 24 },
        neighbors: { enabled: false, lookbackHours: 24 },
        heatmap: { enabled: false, lookbackHours: 24 },
        trails: { enabled: false, lookbackHours: 24 },
        hopShading: { enabled: false, lookbackHours: null },
        snrOverlay: { enabled: false, lookbackHours: 24 },
        waypoints: { enabled: true, lookbackHours: null },
      },
      sources: [],
      timeSlider: { enabled: false },
      inspectorOpen: true,
    }),
  );
});

describe('WaypointsLayer', () => {
  it('renders one marker per waypoint with the expected coordinates', () => {
    const qc = new QueryClient();
    const { getAllByTestId } = render(
      <QueryClientProvider client={qc}>
        <MapAnalysisProvider>
          <WaypointsLayer />
        </MapAnalysisProvider>
      </QueryClientProvider>,
    );
    const markers = getAllByTestId('waypoint-marker');
    expect(markers).toHaveLength(1);
    expect(markers[0].getAttribute('data-pos')).toBe('[30,-90]');
  });

  it('does not render Edit/Delete buttons when no actions are provided', async () => {
    const qc = new QueryClient();
    const { queryByText } = render(
      <QueryClientProvider client={qc}>
        <MapAnalysisProvider>
          <WaypointsLayer />
        </MapAnalysisProvider>
      </QueryClientProvider>,
    );
    expect(queryByText(/Edit$/)).toBeNull();
    expect(queryByText(/Delete$/)).toBeNull();
  });
});

describe('WaypointsLayer icon escaping (#6651)', () => {
  it('escapes a mesh-supplied icon codepoint before it reaches divIcon html', async () => {
    const L = (await import('leaflet')).default as unknown as { divIcon: ReturnType<typeof vi.fn> };
    L.divIcon.mockClear();
    const saved = sample[0].iconEmoji;
    sample[0].iconEmoji = '<';
    try {
      const qc = new QueryClient();
      render(
        <QueryClientProvider client={qc}>
          <MapAnalysisProvider>
            <WaypointsLayer />
          </MapAnalysisProvider>
        </QueryClientProvider>,
      );
      const html = (L.divIcon.mock.calls.at(-1)?.[0] as { html: string }).html;
      // ensureEmojiPresentation may append VS16 (U+FE0F) after the codepoint.
      expect(html).toMatch(/>&lt;️?<\/div>/);
    } finally {
      sample[0].iconEmoji = saved;
    }
  });
});

describe('PerSourceWaypoints — popup actions', () => {
  it('renders Edit and Delete buttons when canEdit/canDelete are true and wires them to callbacks', async () => {
    const { PerSourceWaypoints } = await import('./WaypointsLayer');
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const qc = new QueryClient();
    const { getByText } = render(
      <QueryClientProvider client={qc}>
        <PerSourceWaypoints
          source={{ id: 'src-1', name: 'Source One' }}
          actions={{ canEdit: true, canDelete: true, onEdit, onDelete }}
        />
      </QueryClientProvider>,
    );
    const editBtn = getByText(/Edit/);
    const deleteBtn = getByText(/Delete/);
    editBtn.click();
    expect(onEdit).toHaveBeenCalledWith(sample[0]);
    deleteBtn.click();
    expect(onDelete).toHaveBeenCalledWith(sample[0]);
  });

  it('hides Edit when canEdit is false but keeps Delete when canDelete is true', async () => {
    const { PerSourceWaypoints } = await import('./WaypointsLayer');
    const qc = new QueryClient();
    const { queryByText, getByText } = render(
      <QueryClientProvider client={qc}>
        <PerSourceWaypoints
          source={{ id: 'src-1', name: 'Source One' }}
          actions={{ canEdit: false, canDelete: true, onEdit: vi.fn(), onDelete: vi.fn() }}
        />
      </QueryClientProvider>,
    );
    expect(queryByText(/Edit/)).toBeNull();
    expect(getByText(/Delete/)).toBeTruthy();
  });
});

describe('WaypointsLayer — per-source popup actions (#5685)', () => {
  const renderLayer = (actionsFor: Parameters<typeof WaypointsLayer>[0]['actionsFor']) => {
    const qc = new QueryClient();
    return render(
      <QueryClientProvider client={qc}>
        <MapAnalysisProvider>
          <WaypointsLayer actionsFor={actionsFor} />
        </MapAnalysisProvider>
      </QueryClientProvider>,
    );
  };

  it('asks for actions per source and shows none when the source gets none', () => {
    const actionsFor = vi.fn(() => undefined);
    const { queryByText } = renderLayer(actionsFor);
    expect(actionsFor).toHaveBeenCalledWith(expect.objectContaining({ id: 'src-1' }));
    expect(queryByText(/Edit$/)).toBeNull();
    expect(queryByText(/Delete$/)).toBeNull();
  });

  it('shows live Edit and Delete for a writable source', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const { getByText } = renderLayer(() => ({
      canEdit: true, canDelete: true, onEdit, onDelete, lockedToOther: () => false,
    }));
    const edit = getByText(/Edit$/).closest('button') as HTMLButtonElement;
    expect(edit.disabled).toBe(false);
    edit.click();
    getByText(/Delete$/).closest('button')!.click();
    expect(onEdit).toHaveBeenCalledWith(sample[0]);
    expect(onDelete).toHaveBeenCalledWith(sample[0]);
  });

  it('disables both, with the reason, for a waypoint locked to another node', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const { getByText } = renderLayer(() => ({
      canEdit: true, canDelete: true, onEdit, onDelete,
      lockedToOther: () => true, lockedTitle: 'Locked to another node',
    }));
    const edit = getByText(/Edit$/).closest('button') as HTMLButtonElement;
    const del = getByText(/Delete$/).closest('button') as HTMLButtonElement;
    expect(edit.disabled).toBe(true);
    expect(del.disabled).toBe(true);
    expect(edit.title).toBe('Locked to another node');
    edit.click();
    del.click();
    expect(onEdit).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  // The Workspace Overview map floats its bar and chips over the map (above Leaflet's popup pane):
  // a waypoint popup pans clear of them with the surface's padding, as a node popup does.
  it('pans its popup clear of the surface\'s floating controls', () => {
    const qc = new QueryClient();
    const { getByTestId } = render(
      <QueryClientProvider client={qc}>
        <AnalysisSurfaceContext.Provider value={{ nodePopup: { autoPanPaddingTopLeft: [272, 172], autoPanPaddingBottomRight: [364, 12] } }}>
          <MapAnalysisProvider>
            <WaypointsLayer />
          </MapAnalysisProvider>
        </AnalysisSurfaceContext.Provider>
      </QueryClientProvider>,
    );
    expect(JSON.parse(getByTestId('waypoint-popup').getAttribute('data-pad')!)).toEqual({ tl: [272, 172], br: [364, 12] });
  });

  it('keeps Leaflet\'s own padding on Classic Map Analysis and where node popups are off', () => {
    for (const surface of [{}, { nodePopup: false as const }]) {
      const qc = new QueryClient();
      const { getByTestId, unmount } = render(
        <QueryClientProvider client={qc}>
          <AnalysisSurfaceContext.Provider value={surface}>
            <MapAnalysisProvider>
              <WaypointsLayer />
            </MapAnalysisProvider>
          </AnalysisSurfaceContext.Provider>
        </QueryClientProvider>,
      );
      expect(JSON.parse(getByTestId('waypoint-popup').getAttribute('data-pad')!)).toEqual({ tl: null, br: null });
      unmount();
    }
  });
});
