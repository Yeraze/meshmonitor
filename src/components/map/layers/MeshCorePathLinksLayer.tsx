/**
 * MeshCorePathLinksLayer — MeshCore path segments learned passively from the
 * relay paths of received packets. Drawn under each map's "Show Paths"
 * toggle, beside the per-contact path lines. A child of the map.
 *
 * Presentational: the caller fetches the segments and supplies the marker
 * positions, so a segment shows only when both ends are on the map. Thin
 * dotted lines in the theme accent colour; weight and opacity grow with the
 * number of times the segment was heard.
 *
 * Renders imperatively through a dedicated Leaflet Canvas renderer
 * (`L.canvas({ padding: 0.1, tolerance: 6 })`): dense meshes accumulate
 * thousands of passive path links, where SVG polylines plus invisible hit-line
 * companions create thousands of `<path>` DOM nodes and stall pan/zoom.
 * Canvas collapses the layer to one `<canvas>`, clips off-screen segments
 * natively, handles hit tolerance without duplicate polylines, and evaluates
 * tooltips lazily on hover via `textContent` (no `innerHTML`, no upfront
 * `i18next.t()` work for un-hovered lines).
 */
import { memo, useEffect, useRef } from 'react';
import L from 'leaflet';
import { useMap } from 'react-leaflet';
import { useTranslation } from 'react-i18next';
import {
  formatPathLinkAge,
  meshcorePathLinkStyle,
  type MeshCorePathLinkDto,
} from '../../../utils/meshcorePathLinks';
import { resolveCssColor } from '../../../utils/sourceColors';

/** Hit radius around each canvas line (px), matching NeighborLinksLayer's 12 px hit-line. */
export const PATH_LINK_CANVAS_TOLERANCE = 6;
/**
 * Viewport overdraw margin (Leaflet's Renderer default). Keeping this at 0.1
 * rather than 0.5 avoids exceeding WebKit's 16.7 MP canvas backing-store cap
 * on HiDPI iPads/tablets and cuts moveend reallocation & overdraw ~2.8x.
 */
export const PATH_LINK_CANVAS_PADDING = 0.1;
/** Fallback stroke colour when `--color-accent` is unset (e.g. non-CSS test env). */
export const DEFAULT_PATH_LINK_COLOR = '#89b4fa';

export interface MeshCorePathLinksLayerProps {
  links: readonly MeshCorePathLinkDto[];
  /** Lower-case public key -> rendered marker position. */
  positionByKey: ReadonlyMap<string, [number, number]>;
  /** Lower-case public key -> display name (optional). */
  nameByKey?: ReadonlyMap<string, string>;
}

interface LinkEntry {
  poly: L.Polyline;
  latA: number;
  lngA: number;
  latB: number;
  lngB: number;
  weight: number;
  opacity: number;
  dashArray: string;
  nameA: string;
  nameB: string;
  observations: number;
  lastSeenAt: number;
}

interface CanvasLayerState {
  renderer: L.Canvas | null;
  group: L.LayerGroup;
  entries: Map<string, LinkEntry>;
  color: string;
}

function resolveAccentColor(): string {
  const resolved = resolveCssColor('var(--color-accent)');
  return resolved && !resolved.startsWith('var(') ? resolved : DEFAULT_PATH_LINK_COLOR;
}

/**
 * Leaflet returns `null` when Canvas is unavailable (`Browser.canvas === false`),
 * even though `@types/leaflet` types it as non-null. Callers then fall back to
 * the map's default renderer.
 */
function createRenderer(): L.Canvas | null {
  return (L.canvas({
    padding: PATH_LINK_CANVAS_PADDING,
    tolerance: PATH_LINK_CANVAS_TOLERANCE,
  }) as L.Canvas | null) ?? null;
}

function MeshCorePathLinksLayerImpl({ links, positionByKey, nameByKey }: MeshCorePathLinksLayerProps) {
  const map = useMap();
  const { t } = useTranslation();
  const tRef = useRef(t);
  const stateRef = useRef<CanvasLayerState | null>(null);

  useEffect(() => {
    tRef.current = t;
    const state = stateRef.current;
    if (!state) return;
    for (const entry of state.entries.values()) {
      if (entry.poly.isTooltipOpen?.()) entry.poly.getTooltip()?.update();
    }
  }, [t]);

  useEffect(() => {
    if (!map || typeof map.addLayer !== 'function') return;

    const group = L.layerGroup().addTo(map);
    const state: CanvasLayerState = {
      renderer: createRenderer(),
      group,
      entries: new Map(),
      color: resolveAccentColor(),
    };
    stateRef.current = state;

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      observer = new MutationObserver(() => {
        const nextColor = resolveAccentColor();
        if (nextColor === state.color) return;
        state.color = nextColor;
        for (const entry of state.entries.values()) {
          entry.poly.setStyle({ color: nextColor });
        }
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'style', 'class'],
      });
    }

    return () => {
      observer?.disconnect();
      for (const entry of state.entries.values()) {
        entry.poly.unbindTooltip();
      }
      state.entries.clear();
      // Detach the canvas renderer BEFORE removing polylines so
      // Canvas._requestRedraw sees `_map == null` and early-returns in O(1)
      // instead of extending redraw bounds for every removed polyline.
      state.renderer?.remove();
      group.remove();
      if (stateRef.current === state) stateRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;

    const seen = new Set<string>();
    for (const l of links) {
      const rawA = l.nodeAPublicKey.toLowerCase();
      const rawB = l.nodeBPublicKey.toLowerCase();
      if (rawA === rawB) continue;
      const [a, b] = rawA < rawB ? [rawA, rawB] : [rawB, rawA];
      const pa = positionByKey.get(a);
      const pb = positionByKey.get(b);
      if (!pa || !pb) continue;

      const key = `${a}|${b}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const nameA = nameByKey?.get(a) || a.substring(0, 8);
      const nameB = nameByKey?.get(b) || b.substring(0, 8);
      const style = meshcorePathLinkStyle(l.observations);
      const existing = state.entries.get(key);

      if (existing) {
        const tooltipChanged =
          existing.nameA !== nameA ||
          existing.nameB !== nameB ||
          !Object.is(existing.observations, l.observations) ||
          !Object.is(existing.lastSeenAt, l.lastSeenAt);
        existing.nameA = nameA;
        existing.nameB = nameB;
        existing.observations = l.observations;
        existing.lastSeenAt = l.lastSeenAt;

        if (
          !Object.is(existing.latA, pa[0]) ||
          !Object.is(existing.lngA, pa[1]) ||
          !Object.is(existing.latB, pb[0]) ||
          !Object.is(existing.lngB, pb[1])
        ) {
          existing.latA = pa[0];
          existing.lngA = pa[1];
          existing.latB = pb[0];
          existing.lngB = pb[1];
          existing.poly.setLatLngs([pa, pb]);
        }

        if (
          existing.weight !== style.weight ||
          existing.opacity !== style.opacity ||
          existing.dashArray !== style.dashArray
        ) {
          existing.weight = style.weight;
          existing.opacity = style.opacity;
          existing.dashArray = style.dashArray;
          existing.poly.setStyle({
            weight: style.weight,
            opacity: style.opacity,
            dashArray: style.dashArray,
          });
        }

        if (tooltipChanged && existing.poly.isTooltipOpen?.()) {
          existing.poly.getTooltip()?.update();
        }
        continue;
      }

      const poly = L.polyline([pa, pb], {
        ...(state.renderer ? { renderer: state.renderer } : {}),
        color: state.color,
        weight: style.weight,
        opacity: style.opacity,
        dashArray: style.dashArray,
        // 2-vertex straight segments cannot be simplified; skip Leaflet's
        // Douglas-Peucker allocation pass on every moveend.
        smoothFactor: 0,
      });
      const entry: LinkEntry = {
        poly,
        latA: pa[0],
        lngA: pa[1],
        latB: pb[0],
        lngB: pb[1],
        weight: style.weight,
        opacity: style.opacity,
        dashArray: style.dashArray,
        nameA,
        nameB,
        observations: l.observations,
        lastSeenAt: l.lastSeenAt,
      };
      poly.bindTooltip(() => {
        const heard = tRef.current('map.meshcore_paths.heard_tooltip', 'Times heard: {{times}}, last {{age}} ago', {
          times: entry.observations,
          age: formatPathLinkAge(entry.lastSeenAt, Date.now()),
        });
        const el = document.createElement('span');
        el.textContent = `${entry.nameA} – ${entry.nameB}: ${heard}`;
        return el;
      }, { sticky: true });
      poly.addTo(state.group);
      state.entries.set(key, entry);
    }

    for (const [key, entry] of state.entries) {
      if (!seen.has(key)) {
        entry.poly.unbindTooltip();
        state.group.removeLayer(entry.poly);
        state.entries.delete(key);
      }
    }

    // Release the canvas backing store (and stop mousemove scanning) when no
    // positioned links remain. Start over with a fresh renderer (no DOM until a
    // line uses it): a detached L.Canvas keeps its cancelled redraw id, so once
    // re-attached it would not paint again until the map moved.
    if (state.entries.size === 0 && state.renderer) {
      state.renderer.remove();
      state.renderer = createRenderer();
    }
  }, [map, links, positionByKey, nameByKey]);

  return null;
}

export const MeshCorePathLinksLayer = memo(MeshCorePathLinksLayerImpl);
