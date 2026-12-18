/**
 * @vitest-environment jsdom
 *
 * OverviewMap's wiring around today's Map Analysis canvas (mocked here, to
 * read what the Overview gives it): a popup's source row opens that device,
 * and the admin's default landing page applies on `/` only. The map itself is
 * covered by the 5-01 … 5-06 board tests.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import { renderWorkspace, type RenderWorkspaceOptions } from '../../test/renderWorkspace';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { SettingsProvider } from '../../../contexts/SettingsContext';
import { ToastProvider } from '../../../components/ToastContainer';
import { useAnalysisSurface, type AnalysisSurface } from '../../../components/MapAnalysis/analysisSurface';
import { useMapAnalysisCtx } from '../../../components/MapAnalysis/MapAnalysisContext';
import { DEFAULT_CONFIG } from '../../../hooks/useMapAnalysisConfig';
import OverviewMap from '../OverviewMap';

const seen: { surface: AnalysisSurface | null; sources: string[] | null } = { surface: null, sources: null };
vi.mock('../../../components/MapAnalysis/MapAnalysisCanvas', () => ({
  default: function Canvas() {
    seen.surface = useAnalysisSurface();
    seen.sources = useMapAnalysisCtx().config.sources;
    return <div data-testid="analysis-canvas" />;
  },
}));
vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

beforeEach(() => {
  seen.surface = null;
  seen.sources = null;
  // SettingsContext caches the landing page in localStorage.
  localStorage.clear();
});

function RealUrl() {
  const { pathname } = useLocation();
  return <output data-testid="real-url">{pathname}</output>;
}

function renderMap(route: string, opts: RenderWorkspaceOptions & { landing?: boolean } = {}) {
  return renderWorkspace(
    <SettingsProvider>
      <ToastProvider>
        <OverviewMap landing={opts.landing} />
        <RealUrl />
      </ToastProvider>
    </SettingsProvider>,
    { route, ...opts },
  );
}

/** Opens the page as Classic's "Sources" button does: `/` with `state.showList`. */
function ShowList() {
  const navigate = useNavigate();
  // Once: a second navigation would undo the redirect this test checks for.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #6365 one-shot on mount
  useEffect(() => void navigate('/', { replace: true, state: { showList: true } }), []);
  return null;
}

/** The devices are listed once the unified read, which waits for them, has gone out. */
const devicesListed = () =>
  waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('/api/unified/dashboard'))).toBe(true), { timeout: 5000 });

const map = () => screen.findByTestId('analysis-canvas');
const realUrl = () => screen.getByTestId('real-url').textContent;
const withLanding = (value: string) => ({ 'GET /api/settings': () => ({ ...athensFixture.settings, defaultLandingPage: value }) });

describe('OverviewMap', () => {
  it('a popup\'s source row opens that device: a Meshtastic node page, a MeshCore device', async () => {
    renderMap('/overview/map');
    await map();
    seen.surface!.onSourceSelect!({ sourceId: SOURCE_IDS.g2, sourceName: 'Station G2', protocol: 'Meshtastic' }, '!a1b2c301');
    await waitFor(() => expect(realUrl()).toBe(`/source/${SOURCE_IDS.g2}/node/!a1b2c301`));
    seen.surface!.onSourceSelect!({ sourceId: SOURCE_IDS.heltec, sourceName: 'Heltec MeshCore', protocol: 'MeshCore' }, 'n1');
    await waitFor(() => expect(realUrl()).toBe(`/source/${SOURCE_IDS.heltec}`));
  });

  it('desktop: a node popup pans clear of the bar, chips, legend and inspector', async () => {
    renderMap('/overview/analysis');
    await map();
    expect(seen.surface!.nodePopup).toEqual({ autoPanPaddingTopLeft: [272, 172], autoPanPaddingBottomRight: [364, 12] });
  });

  it('phone: no map popup, the inspector sheet shows the node', async () => {
    renderMap('/overview/analysis', { phone: true });
    await map();
    expect(seen.surface!.nodePopup).toBe(false);
  });

  it.each([
    ['reports', '/reports'],
    ['unified-messages', '/unified/messages'],
    [SOURCE_IDS.rak, `/source/${SOURCE_IDS.rak}/`],
  ])('on / the default landing page %s moves to %s', async (value, to) => {
    renderMap('/', { landing: true, fixtures: withLanding(value) });
    await waitFor(() => expect(realUrl()).toBe(to));
  });

  it.each([
    ['/', true, 'unified'],
    ['/overview/map', false, 'reports'],
  ])('%s stays put (landing %s, setting %s)', async (route, landing, value) => {
    renderMap(route, { landing, fixtures: withLanding(value) });
    await map();
    // The landing hook has what it needs once the setting is stored and the devices are listed.
    await devicesListed();
    await waitFor(() => expect(localStorage.getItem('defaultLandingPage')).toBe(value), { timeout: 5000 });
    await waitFor(() => expect(realUrl()).toBe(route));
    await waitFor(() => expect(realUrl()).toBe(route));
  });

  it('/ with state.showList does not run the landing redirect', async () => {
    renderWorkspace(
      <SettingsProvider>
        <ToastProvider>
          <OverviewMap landing />
          <ShowList />
          <RealUrl />
        </ToastProvider>
      </SettingsProvider>,
      { route: '/', fixtures: withLanding('reports') },
    );
    await map();
    await devicesListed();
    await waitFor(() => expect(localStorage.getItem('defaultLandingPage')).toBe('reports'), { timeout: 5000 });
    await waitFor(() => expect(realUrl()).toBe('/'));
    await waitFor(() => expect(realUrl()).toBe('/'));
  });

  it('the "All sources" chip counts only the sources the viewer can read', async () => {
    renderMap('/overview/map', { permissions: { bySource: { [SOURCE_IDS.g2]: { nodes: { read: true, write: false } } } } as never });
    await map();
    expect(await screen.findByRole('button', { name: 'All sources (1)' })).toBeInTheDocument();
  });

  it('a saved source filter counts and queries only the sources the viewer can read, and keeps the rest saved', async () => {
    const saved = { ...DEFAULT_CONFIG, sources: [SOURCE_IDS.g2, SOURCE_IDS.heltec] };
    localStorage.setItem('mapAnalysis.config.v1', JSON.stringify(saved));
    renderMap('/overview/map', { permissions: { bySource: { [SOURCE_IDS.g2]: { nodes: { read: true, write: false } } } } as never });
    await map();
    expect(await screen.findByRole('button', { name: '1 source' })).toBeInTheDocument();
    await waitFor(() => expect(seen.sources).toEqual([SOURCE_IDS.g2]));
    // Another user of this browser may read the other one: the saved filter is left as it was.
    expect(JSON.parse(localStorage.getItem('mapAnalysis.config.v1')!).sources).toEqual([SOURCE_IDS.g2, SOURCE_IDS.heltec]);
    // Clear clears what this viewer sees, and still keeps the other one saved.
    fireEvent.click(screen.getByRole('button', { name: '1 source' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByRole('button', { name: 'All sources (1)' })).toBeInTheDocument();
    await waitFor(() => expect(seen.sources).toEqual([]));
    expect(JSON.parse(localStorage.getItem('mapAnalysis.config.v1')!).sources).toEqual([SOURCE_IDS.heltec]);
  });

  it('a saved filter of only unreadable sources reads as all sources', async () => {
    localStorage.setItem('mapAnalysis.config.v1', JSON.stringify({ ...DEFAULT_CONFIG, sources: [SOURCE_IDS.heltec] }));
    renderMap('/overview/map', { permissions: { bySource: { [SOURCE_IDS.g2]: { nodes: { read: true, write: false } } } } as never });
    await map();
    expect(await screen.findByRole('button', { name: 'All sources (1)' })).toBeInTheDocument();
    await waitFor(() => expect(seen.sources).toEqual([]));
  });

  it('an admin\'s chip counts every source', async () => {
    renderMap('/overview/map');
    await map();
    expect(await screen.findByRole('button', { name: 'All sources (5)' })).toBeInTheDocument();
  });
});
