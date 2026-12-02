// @vitest-environment jsdom
/**
 * The geofence editor's node dots carry a Leaflet tooltip with the node's
 * long name. Leaflet renders a string tooltip via innerHTML, and the long name
 * is mesh-controlled, so it must be escaped (#6651).
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

const { bindTooltip, fakeMap } = vi.hoisted(() => ({
  bindTooltip: vi.fn(),
  fakeMap: {
    removeLayer: vi.fn(),
    fitBounds: vi.fn(),
    doubleClickZoom: { enable: vi.fn(), disable: vi.fn() },
  },
}));

vi.mock('leaflet', async (importOriginal) => {
  const real = (await importOriginal()) as { default: Record<string, unknown> };
  const circleMarker = vi.fn(() => {
    const m = { addTo: () => m, bindTooltip };
    return m;
  });
  return { ...real, default: { ...real.default, circleMarker } };
});

vi.mock('react-leaflet', () => ({
  useMap: () => fakeMap,
  useMapEvents: () => fakeMap,
}));

vi.mock('./map/BaseMap', () => ({
  BaseMap: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import GeofenceMapEditor from './GeofenceMapEditor';

describe('GeofenceMapEditor node tooltip (#6651)', () => {
  it('escapes the node long name before Leaflet renders it', () => {
    render(
      <GeofenceMapEditor
        shape={null}
        shapeType="circle"
        onShapeChange={vi.fn()}
        nodePositions={[{ nodeNum: 1, lat: 26, lng: -80, longName: '<img src=x onerror=alert(1)>' }]}
      />,
    );
    expect(bindTooltip).toHaveBeenCalledTimes(1);
    expect(bindTooltip.mock.calls[0][0]).toBe('&lt;img src=x onerror=alert(1)&gt;');
  });
});
