import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import type { DeviceInfo } from '../types/device.js';
import { nodePositionSource } from './nodePositionSource.js';

const t = ((key: string, fallback?: string) => fallback ?? key) as unknown as TFunction;
const override = { nodeNum: 1, positionIsOverride: true, positionPrecisionBits: 32 } as unknown as DeviceInfo;

// A signed-out viewer of a public instance gets coarsened positions, overrides included
// (Yeraze/meshmonitor#6784 / #6798 known open bug): such a pin is not "Exact".
describe('nodePositionSource for an override', () => {
  it('is exact for a viewer who sees the real position', () => {
    expect(nodePositionSource(override, t, 'km')).toMatchObject({ kind: 'override', exact: true, accuracy: null });
  });

  it('is not exact, and gives the coarse radius, for a coarsened view', () => {
    const source = nodePositionSource(override, t, 'km', true);
    expect(source.kind).toBe('override');
    expect(source.exact).toBe(false);
    expect(source.accuracy).toMatch(/km|m/);
  });
});
