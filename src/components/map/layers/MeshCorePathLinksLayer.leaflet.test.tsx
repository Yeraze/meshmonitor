/**
 * @vitest-environment jsdom
 *
 * Real-Leaflet integration contract for MeshCorePathLinksLayer: exercises real
 * `L.map`, `L.canvas`, `L.polyline`, and `L.Tooltip` (stubbing only jsdom's
 * missing CanvasRenderingContext2D) to verify canvas DOM creation, zero SVG
 * `<path>` emission, lazy XSS-safe tooltip evaluation on every hover/open,
 * empty-state detach + re-attach, and clean unmount teardown.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import L from 'leaflet';
import { MeshCorePathLinksLayer } from './MeshCorePathLinksLayer';

const harness = vi.hoisted(() => {
  let map: L.Map | null = null;
  const tSpy = vi.fn((_key: string, defaultValue?: string, opts?: Record<string, unknown>) => {
    let out = defaultValue ?? _key;
    if (opts) {
      for (const [k, v] of Object.entries(opts)) {
        out = out.replace(`{{${k}}}`, String(v));
      }
    }
    return out;
  });
  return {
    getMap: () => map,
    setMap: (m: L.Map | null) => { map = m; },
    tSpy,
  };
});

vi.mock('react-leaflet', () => ({
  useMap: () => harness.getMap(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: harness.tSpy }),
}));

const KA = 'aa'.repeat(32);
const KB = 'bb'.repeat(32);

function makeStub2dContext(): Partial<CanvasRenderingContext2D> {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
  };
}

describe('MeshCorePathLinksLayer — real Leaflet Canvas integration', () => {
  let container: HTMLDivElement;
  let getContextSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    harness.tSpy.mockClear();
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(makeStub2dContext() as unknown as CanvasRenderingContext2D);

    container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    document.body.appendChild(container);
    const map = L.map(container, { preferCanvas: false, zoomAnimation: false, fadeAnimation: false }).setView([37.4, -122.1], 10);
    harness.setMap(map);
  });

  afterEach(() => {
    cleanup();
    const map = harness.getMap();
    if (map) {
      map.remove();
      harness.setMap(null);
    }
    container.remove();
    getContextSpy.mockRestore();
  });

  it('mounts one real <canvas>, emits zero SVG paths, evaluates XSS-safe tooltips lazily on every open, and detaches cleanly when empty or unmounted', () => {
    const map = harness.getMap()!;
    const now = Date.now();
    const { rerender, unmount } = render(
      <MeshCorePathLinksLayer
        links={[{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 7, firstSeenAt: now - 60_000, lastSeenAt: now - 120_000 }]}
        positionByKey={new Map<string, [number, number]>([[KA, [37.42, -122.14]], [KB, [37.45, -122.10]]])}
        nameByKey={new Map([[KA, '<img src=x onerror=alert(1)>'], [KB, 'Ridge']])}
      />,
    );

    const overlayPane = container.querySelector('.leaflet-overlay-pane')!;
    expect(overlayPane.querySelectorAll('canvas')).toHaveLength(1);
    expect(overlayPane.querySelectorAll('svg path')).toHaveLength(0);
    expect(harness.tSpy).not.toHaveBeenCalled();

    // Find the real L.Polyline on the map and exercise real L.Tooltip open/close/re-open.
    let poly: L.Polyline | null = null;
    map.eachLayer((layer) => {
      if (layer instanceof L.Polyline) poly = layer;
    });
    expect(poly).not.toBeNull();

    poly!.openTooltip();
    expect(harness.tSpy).toHaveBeenCalledTimes(1);
    const tooltipEl = container.querySelector('.leaflet-tooltip');
    expect(tooltipEl).not.toBeNull();
    expect(tooltipEl!.querySelector('img')).toBeNull();
    expect(tooltipEl!.textContent).toBe('<img src=x onerror=alert(1)> – Ridge: Times heard: 7, last 2 min ago');

    // Closing and re-opening re-invokes the callback (fresh age on every hover).
    poly!.closeTooltip();
    poly!.openTooltip();
    expect(harness.tSpy).toHaveBeenCalledTimes(2);
    poly!.closeTooltip();

    // Dropping all links detaches the canvas from the DOM.
    rerender(
      <MeshCorePathLinksLayer
        links={[]}
        positionByKey={new Map<string, [number, number]>([[KA, [37.42, -122.14]], [KB, [37.45, -122.10]]])}
      />,
    );
    expect(overlayPane.querySelectorAll('canvas')).toHaveLength(0);

    // Restoring links re-attaches the canvas cleanly.
    rerender(
      <MeshCorePathLinksLayer
        links={[{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 8, firstSeenAt: now - 60_000, lastSeenAt: now - 120_000 }]}
        positionByKey={new Map<string, [number, number]>([[KA, [37.42, -122.14]], [KB, [37.45, -122.10]]])}
      />,
    );
    expect(overlayPane.querySelectorAll('canvas')).toHaveLength(1);

    // Unmounting leaves zero canvases in overlayPane.
    unmount();
    expect(overlayPane.querySelectorAll('canvas')).toHaveLength(0);
  });

  it('paints links that return after the layer was empty, without waiting for a map move', async () => {
    const ctx = makeStub2dContext();
    getContextSpy.mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const now = Date.now();
    const links = [{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 7, firstSeenAt: now, lastSeenAt: now }];
    const positions = new Map<string, [number, number]>([[KA, [37.42, -122.14]], [KB, [37.45, -122.10]]]);
    const { rerender } = render(<MeshCorePathLinksLayer links={links} positionByKey={positions} />);
    await vi.waitFor(() => expect(ctx.stroke).toHaveBeenCalled());

    rerender(<MeshCorePathLinksLayer links={[]} positionByKey={positions} />);
    vi.mocked(ctx.stroke!).mockClear();
    rerender(<MeshCorePathLinksLayer links={links} positionByKey={positions} />);
    await vi.waitFor(() => expect(ctx.stroke).toHaveBeenCalled());
  });
});
