/**
 * @vitest-environment jsdom
 *
 * MeshCore path segments (passive, from received relay paths): drawn on a
 * dedicated Leaflet Canvas renderer when both ends are positioned, scaled by
 * observation count, with lazy XSS-safe "Times heard: N" tooltips, incremental
 * updates, theme color sync, and clean teardown.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import {
  DEFAULT_PATH_LINK_COLOR,
  MeshCorePathLinksLayer,
  PATH_LINK_CANVAS_PADDING,
  PATH_LINK_CANVAS_TOLERANCE,
} from './MeshCorePathLinksLayer';
import { mergeMeshCorePathLinks, meshcorePathLinkStyle, formatPathLinkAge } from '../../../utils/meshcorePathLinks';

interface FakePolyline {
  latlngs: unknown;
  options: Record<string, unknown>;
  tooltipFn: (() => HTMLElement) | null;
  tooltipOptions: Record<string, unknown> | null;
  tooltipOpen: boolean;
  tooltipUpdate: ReturnType<typeof vi.fn>;
  setLatLngs: ReturnType<typeof vi.fn>;
  setStyle: ReturnType<typeof vi.fn>;
  bindTooltip: ReturnType<typeof vi.fn>;
  unbindTooltip: ReturnType<typeof vi.fn>;
  addTo: ReturnType<typeof vi.fn>;
  isTooltipOpen: ReturnType<typeof vi.fn>;
  getTooltip: ReturnType<typeof vi.fn>;
}

type TFunction = (key: string, defaultValue?: string, opts?: Record<string, unknown>) => string;

const mocks = vi.hoisted(() => {
  const createdCanvas: Array<{ options: Record<string, unknown>; remove: ReturnType<typeof vi.fn> }> = [];
  const createdGroups: Array<{
    layers: Set<FakePolyline>;
    addTo: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    removeLayer: ReturnType<typeof vi.fn>;
  }> = [];
  const createdPolylines: FakePolyline[] = [];
  const callOrder: string[] = [];
  const fakeMap = { addLayer: vi.fn(), removeLayer: vi.fn() };
  let activeMap: unknown = fakeMap;
  let canvasDisabled = false;
  const makeT = (prefix = ''): TFunction =>
    vi.fn((_key: string, defaultValue?: string, opts?: Record<string, unknown>) => {
      let out = `${prefix}${defaultValue ?? _key}`;
      if (opts) {
        for (const [k, v] of Object.entries(opts)) {
          out = out.replace(`{{${k}}}`, String(v));
        }
      }
      return out;
    });
  let currentT: TFunction = makeT();

  return {
    createdCanvas,
    createdGroups,
    createdPolylines,
    callOrder,
    fakeMap,
    getActiveMap: () => activeMap,
    setActiveMap: (m: unknown) => { activeMap = m; },
    getCanvasDisabled: () => canvasDisabled,
    setCanvasDisabled: (v: boolean) => { canvasDisabled = v; },
    makeT,
    getCurrentT: () => currentT,
    setCurrentT: (fn: TFunction) => { currentT = fn; },
  };
});

vi.mock('leaflet', () => ({
  default: {
    canvas: vi.fn((options: Record<string, unknown>) => {
      if (mocks.getCanvasDisabled()) return null;
      const c = {
        options,
        remove: vi.fn(() => { mocks.callOrder.push('canvas.remove'); }),
      };
      mocks.createdCanvas.push(c);
      return c;
    }),
    layerGroup: vi.fn(() => {
      const layers = new Set<FakePolyline>();
      const group = {
        layers,
        addTo: vi.fn().mockReturnThis(),
        remove: vi.fn(() => {
          mocks.callOrder.push('group.remove');
          layers.clear();
        }),
        removeLayer: vi.fn((layer: FakePolyline) => { layers.delete(layer); }),
      };
      mocks.createdGroups.push(group);
      return group;
    }),
    polyline: vi.fn((latlngs: unknown, options: Record<string, unknown>) => {
      const tooltipUpdate = vi.fn();
      const poly: FakePolyline = {
        latlngs,
        options: { ...options },
        tooltipFn: null,
        tooltipOptions: null,
        tooltipOpen: false,
        tooltipUpdate,
        setLatLngs: vi.fn((next: unknown) => { poly.latlngs = next; }),
        setStyle: vi.fn((patch: Record<string, unknown>) => { Object.assign(poly.options, patch); }),
        bindTooltip: vi.fn((fn: () => HTMLElement, opts: Record<string, unknown>) => {
          poly.tooltipFn = fn;
          poly.tooltipOptions = opts;
          return poly;
        }),
        unbindTooltip: vi.fn(() => { poly.tooltipFn = null; }),
        addTo: vi.fn((group: { layers: Set<FakePolyline> }) => {
          group.layers.add(poly);
          return poly;
        }),
        isTooltipOpen: vi.fn(() => poly.tooltipOpen),
        getTooltip: vi.fn(() => ({ update: tooltipUpdate })),
      };
      mocks.createdPolylines.push(poly);
      return poly;
    }),
  },
}));

vi.mock('react-leaflet', () => ({
  useMap: () => mocks.getActiveMap(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.getCurrentT() }),
}));

const KA = 'aa'.repeat(32);
const KB = 'bb'.repeat(32);
const KC = 'cc'.repeat(32);

describe('MeshCorePathLinksLayer', () => {
  beforeEach(() => {
    mocks.createdCanvas.length = 0;
    mocks.createdGroups.length = 0;
    mocks.createdPolylines.length = 0;
    mocks.callOrder.length = 0;
    mocks.setActiveMap(mocks.fakeMap);
    mocks.setCanvasDisabled(false);
    mocks.setCurrentT(mocks.makeT());
    document.documentElement.style.setProperty('--color-accent', '#89b4fa');
  });

  afterEach(() => {
    cleanup();
    document.documentElement.style.removeProperty('--color-accent');
    document.documentElement.style.removeProperty('--sidebar-width');
    document.documentElement.removeAttribute('data-theme');
  });

  it('draws positioned links on a dedicated L.canvas renderer with lazy XSS-safe sticky tooltips', () => {
    const now = Date.now();
    render(
      <MeshCorePathLinksLayer
        links={[
          { nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 12, firstSeenAt: now - 10_000, lastSeenAt: now - 120_000 },
          { nodeAPublicKey: KA, nodeBPublicKey: KC, observations: 1, firstSeenAt: now, lastSeenAt: now },
        ]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
        nameByKey={new Map([[KA, '<img src=x onerror=alert(1)>']])}
      />,
    );

    expect(mocks.createdCanvas).toHaveLength(1);
    expect(mocks.createdCanvas[0].options).toEqual({
      padding: PATH_LINK_CANVAS_PADDING,
      tolerance: PATH_LINK_CANVAS_TOLERANCE,
    });
    expect(mocks.createdGroups).toHaveLength(1);
    expect(mocks.createdGroups[0].addTo).toHaveBeenCalledWith(mocks.fakeMap);

    // Only KA–KB has both endpoints positioned; single Canvas polyline (no duplicate hit-line).
    expect(mocks.createdPolylines).toHaveLength(1);
    const poly = mocks.createdPolylines[0];
    expect(poly.latlngs).toEqual([[1, 2], [3, 4]]);
    expect(poly.options.renderer).toBe(mocks.createdCanvas[0]);
    expect(poly.options.color).toBe('#89b4fa');
    expect(poly.options.dashArray).toBe('2 6');
    expect(poly.options.smoothFactor).toBe(0);
    expect(poly.tooltipOptions).toEqual({ sticky: true });

    // Tooltip translation is lazy: zero t() calls until the user actually hovers.
    expect(mocks.getCurrentT()).not.toHaveBeenCalled();

    // Invoking the tooltip callback formats fresh text in an escaped DOM node (no innerHTML).
    const el = poly.tooltipFn!();
    expect(mocks.getCurrentT()).toHaveBeenCalledTimes(1);
    expect(el.tagName).toBe('SPAN');
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toBe(`<img src=x onerror=alert(1)> – ${KB.substring(0, 8)}: Times heard: 12, last 2 min ago`);
  });

  it('skips self-loops and deduplicates reversed/duplicate pairs', () => {
    const now = Date.now();
    render(
      <MeshCorePathLinksLayer
        links={[
          { nodeAPublicKey: KA, nodeBPublicKey: KA, observations: 5, firstSeenAt: now, lastSeenAt: now },
          { nodeAPublicKey: KB, nodeBPublicKey: KA, observations: 4, firstSeenAt: now, lastSeenAt: now },
          { nodeAPublicKey: KA.toUpperCase(), nodeBPublicKey: KB.toUpperCase(), observations: 9, firstSeenAt: now, lastSeenAt: now },
        ]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
      />,
    );
    expect(mocks.createdPolylines).toHaveLength(1);
    expect(mocks.createdPolylines[0].latlngs).toEqual([[1, 2], [3, 4]]);
  });

  it('skips setLatLngs, setStyle, and t() when position/name maps rebuild with unchanged values', () => {
    const now = Date.now();
    const links = [
      { nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 12, firstSeenAt: now - 60_000, lastSeenAt: now - 5_000 },
      { nodeAPublicKey: KB, nodeBPublicKey: KC, observations: 4, firstSeenAt: now - 60_000, lastSeenAt: now - 5_000 },
    ];
    const { rerender } = render(
      <MeshCorePathLinksLayer
        links={links}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]], [KC, [5, 6]]])}
        nameByKey={new Map([[KA, 'Alpha'], [KB, 'Beta'], [KC, 'Gamma']])}
      />,
    );
    expect(mocks.createdPolylines).toHaveLength(2);
    const [poly1, poly2] = mocks.createdPolylines;

    // Re-render with brand-new Maps and coordinate tuples holding identical values:
    // zero new polylines, zero setLatLngs/setStyle, zero t() calls.
    rerender(
      <MeshCorePathLinksLayer
        links={links}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]], [KC, [5, 6]]])}
        nameByKey={new Map([[KA, 'Alpha'], [KB, 'Beta'], [KC, 'Gamma']])}
      />,
    );
    expect(mocks.createdPolylines).toHaveLength(2);
    expect(poly1.setLatLngs).not.toHaveBeenCalled();
    expect(poly1.setStyle).not.toHaveBeenCalled();
    expect(poly2.setLatLngs).not.toHaveBeenCalled();
    expect(poly2.setStyle).not.toHaveBeenCalled();
    expect(mocks.getCurrentT()).not.toHaveBeenCalled();

    // Update only poly2 while poly1 tooltip is closed and poly2 tooltip is open.
    poly2.tooltipOpen = true;
    rerender(
      <MeshCorePathLinksLayer
        links={[
          { ...links[0], lastSeenAt: now - 1_000 }, // closed tooltip -> no update()
          { ...links[1], observations: 50 },
        ]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]], [KC, [7, 8]]])}
        nameByKey={new Map([[KA, 'Alpha'], [KB, 'Beta'], [KC, 'Gamma Renamed']])}
      />,
    );
    expect(poly1.setLatLngs).not.toHaveBeenCalled();
    expect(poly1.setStyle).not.toHaveBeenCalled();
    expect(poly1.tooltipUpdate).not.toHaveBeenCalled();
    expect(poly2.setLatLngs).toHaveBeenCalledWith([[3, 4], [7, 8]]);
    expect(poly2.setStyle).toHaveBeenCalledTimes(1);
    expect(poly2.tooltipUpdate).toHaveBeenCalledTimes(1);
    expect(poly2.tooltipFn!().textContent).toContain('Beta – Gamma Renamed: Times heard: 50');

    // A lastSeenAt-only update on an open tooltip refreshes it without setStyle/setLatLngs.
    poly2.tooltipUpdate.mockClear();
    poly2.setStyle.mockClear();
    poly2.setLatLngs.mockClear();
    rerender(
      <MeshCorePathLinksLayer
        links={[
          { ...links[0], lastSeenAt: now - 1_000 },
          { ...links[1], observations: 50, lastSeenAt: now },
        ]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]], [KC, [7, 8]]])}
        nameByKey={new Map([[KA, 'Alpha'], [KB, 'Beta'], [KC, 'Gamma Renamed']])}
      />,
    );
    expect(poly2.setStyle).not.toHaveBeenCalled();
    expect(poly2.setLatLngs).not.toHaveBeenCalled();
    expect(poly2.tooltipUpdate).toHaveBeenCalledTimes(1);

    // Removing all links unbinds tooltips, removes layers, and detaches the empty canvas.
    rerender(
      <MeshCorePathLinksLayer
        links={[]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]], [KC, [7, 8]]])}
      />,
    );
    expect(poly1.unbindTooltip).toHaveBeenCalledTimes(1);
    expect(poly2.unbindTooltip).toHaveBeenCalledTimes(1);
    expect(mocks.createdGroups[0].removeLayer).toHaveBeenCalledWith(poly1);
    expect(mocks.createdGroups[0].removeLayer).toHaveBeenCalledWith(poly2);
    expect(mocks.createdCanvas[0].remove).toHaveBeenCalledTimes(1);

    // Re-adding a link draws on a fresh renderer in the same group.
    rerender(
      <MeshCorePathLinksLayer
        links={[links[0]]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
      />,
    );
    expect(mocks.createdCanvas).toHaveLength(2);
    expect(mocks.createdGroups).toHaveLength(1);
    expect(mocks.createdPolylines).toHaveLength(3);
    expect(mocks.createdPolylines[2].options.renderer).toBe(mocks.createdCanvas[1]);
  });

  it('refreshes open tooltips when i18next t changes on language switch', () => {
    const now = Date.now();
    const { rerender } = render(
      <MeshCorePathLinksLayer
        links={[{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 3, firstSeenAt: now, lastSeenAt: now }]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
      />,
    );
    const poly = mocks.createdPolylines[0];
    poly.tooltipOpen = true;

    mocks.setCurrentT(mocks.makeT('[FR] '));
    rerender(
      <MeshCorePathLinksLayer
        links={[{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 3, firstSeenAt: now, lastSeenAt: now }]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
      />,
    );
    expect(poly.tooltipUpdate).toHaveBeenCalledTimes(1);
    expect(poly.tooltipFn!().textContent).toContain('[FR] Times heard: 3');
  });

  it('re-styles on theme change, ignores unrelated style mutations, falls back when --color-accent is unset, and detaches canvas before group on StrictMode unmount', async () => {
    document.documentElement.style.removeProperty('--color-accent');
    const now = Date.now();
    const { unmount } = render(
      <StrictMode>
        <MeshCorePathLinksLayer
          links={[{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 5, firstSeenAt: now, lastSeenAt: now }]}
          positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
        />
      </StrictMode>,
    );

    // StrictMode mounts, cleans up mount #1, then remounts mount #2 cleanly.
    expect(mocks.createdCanvas).toHaveLength(2);
    expect(mocks.createdCanvas[0].remove).toHaveBeenCalledTimes(1);
    expect(mocks.createdGroups[0].remove).toHaveBeenCalledTimes(1);
    expect(mocks.createdCanvas[1].remove).not.toHaveBeenCalled();

    const activePoly = mocks.createdPolylines[mocks.createdPolylines.length - 1];
    expect(activePoly.options.color).toBe(DEFAULT_PATH_LINK_COLOR);

    // Unrelated root inline CSS var mutation must NOT trigger setStyle.
    document.documentElement.style.setProperty('--sidebar-width', '320px');
    await Promise.resolve();
    expect(activePoly.setStyle).not.toHaveBeenCalled();

    // Flip theme accent color -> MutationObserver updates polyline stroke color.
    document.documentElement.style.setProperty('--color-accent', '#1e66f5');
    document.documentElement.setAttribute('data-theme', 'latte');
    await Promise.resolve();
    expect(activePoly.setStyle).toHaveBeenCalledWith({ color: '#1e66f5' });

    // Unmount detaches canvas renderer BEFORE group so Canvas._requestRedraw early-returns.
    mocks.callOrder.length = 0;
    unmount();
    expect(activePoly.unbindTooltip).toHaveBeenCalledTimes(1);
    expect(mocks.callOrder).toEqual(['canvas.remove', 'group.remove']);
  });

  it('degrades gracefully when L.canvas() returns null (no canvas support)', () => {
    mocks.setCanvasDisabled(true);
    const now = Date.now();
    const { unmount } = render(
      <MeshCorePathLinksLayer
        links={[{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 2, firstSeenAt: now, lastSeenAt: now }]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
      />,
    );
    expect(mocks.createdPolylines).toHaveLength(1);
    expect(mocks.createdPolylines[0].options.renderer).toBeUndefined();
    expect(() => unmount()).not.toThrow();
    expect(mocks.createdGroups[0].remove).toHaveBeenCalledTimes(1);
  });

  it('no-ops safely when useMap returns a stub without addLayer', () => {
    mocks.setActiveMap({ setView: vi.fn() });
    const now = Date.now();
    expect(() =>
      render(
        <MeshCorePathLinksLayer
          links={[{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 2, firstSeenAt: now, lastSeenAt: now }]}
          positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
        />,
      ),
    ).not.toThrow();
    expect(mocks.createdCanvas).toHaveLength(0);
    expect(mocks.createdPolylines).toHaveLength(0);
  });

  it('pins waypoint-placing CSS so canvas overlay stays click-through during marker placement', () => {
    const css = readFileSync(resolve(__dirname, '../../WaypointEditorModal.css'), 'utf8');
    const rule = css.match(/\.leaflet-container\.waypoint-placing\s+\.leaflet-overlay-pane\s+canvas\s*\{[^}]*\}/);
    expect(rule, 'pointer-events:none rule for .waypoint-placing .leaflet-overlay-pane canvas is missing').not.toBeNull();
    expect(rule![0]).toMatch(/pointer-events\s*:\s*none\s*!important/);
  });
});

describe('meshcorePathLinks helpers', () => {
  it('merges the same pair from several sources', () => {
    const out = mergeMeshCorePathLinks([
      { nodeAPublicKey: KB, nodeBPublicKey: KA, observations: 2, firstSeenAt: 5, lastSeenAt: 10 },
      { nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 3, firstSeenAt: 1, lastSeenAt: 20 },
    ]);
    expect(out).toEqual([{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 5, firstSeenAt: 1, lastSeenAt: 20 }]);
  });

  it('scales weight with observations and formats ages', () => {
    expect(meshcorePathLinkStyle(100).weight).toBeGreaterThan(meshcorePathLinkStyle(1).weight);
    expect(meshcorePathLinkStyle(1000).weight).toBe(meshcorePathLinkStyle(100).weight);
    expect(formatPathLinkAge(0, 30_000)).toBe('30 s');
    expect(formatPathLinkAge(0, 3 * 86_400_000)).toBe('3 d');
  });
});
