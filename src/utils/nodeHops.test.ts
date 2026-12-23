import { describe, it, expect } from 'vitest';
import { getEffectiveHops, getMapHoverTooltipMeta } from './nodeHops';
import type { DeviceInfo } from '../types/device';

describe('getMapHoverTooltipMeta (issue #3925)', () => {
  it('shows SNR when heard directly (0 hops) and SNR is known', () => {
    const meta = getMapHoverTooltipMeta(0, -8.5);
    expect(meta).toEqual({ hops: 0, showSnr: true, snr: -8.5 });
  });

  it('shows SNR for an SNR value of 0 (falsy but valid)', () => {
    const meta = getMapHoverTooltipMeta(0, 0);
    expect(meta).toEqual({ hops: 0, showSnr: true, snr: 0 });
  });

  it('does not show SNR when heard directly but SNR is null', () => {
    const meta = getMapHoverTooltipMeta(0, null);
    expect(meta).toEqual({ hops: 0, showSnr: false, snr: null });
  });

  it('does not show SNR when heard directly but SNR is undefined', () => {
    const meta = getMapHoverTooltipMeta(0, undefined);
    expect(meta).toEqual({ hops: 0, showSnr: false, snr: null });
  });

  it('does not show SNR for multi-hop nodes even when SNR is present', () => {
    const meta = getMapHoverTooltipMeta(2, -12);
    expect(meta).toEqual({ hops: 2, showSnr: false, snr: null });
  });

  it('reports unknown hops (>= 999) as null and hides SNR', () => {
    const meta = getMapHoverTooltipMeta(999, -5);
    expect(meta).toEqual({ hops: null, showSnr: false, snr: null });
  });

  it('preserves a known multi-hop count', () => {
    const meta = getMapHoverTooltipMeta(3, undefined);
    expect(meta).toEqual({ hops: 3, showSnr: false, snr: null });
  });
});

describe('getEffectiveHops, traceroute mode (#6813)', () => {
  const node = { nodeNum: 40, hopsAway: 5 } as DeviceInfo;
  const hops = (routeBack: string | null, snrBack: string | null, route = '[20,30]') =>
    getEffectiveHops(node, 'traceroute', [{ fromNodeNum: 10, toNodeNum: 40, route, routeBack, snrBack }], 10);

  it('takes the shorter of two finished legs', () => {
    expect(hops('[20]', '[8,8]')).toBe(1);
    expect(hops('[]', '[8]')).toBe(0);
  });

  it('ignores a return leg that was never recorded or is unfinished', () => {
    expect(hops('[]', '[]')).toBe(2);
    expect(hops('[20]', '[8]')).toBe(2);
  });
});
