/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { dashboardMarkerAgeOpacity } from './dashboardMapLinks';
import { MIN_MARKER_OPACITY } from '../../utils/markerAgeOpacity';

// #6826: Dashboard markers fade across the window that gates them.
const NOW_MS = 1_800_000_000_000;
const NOW_S = NOW_MS / 1000;
const HOUR = 3600;
const cutoffs = {
  ageCutoffTime: NOW_S - 24 * HOUR, // companion window: 24 h
  infraCutoffTime: NOW_S - 96 * HOUR, // infra window: 96 h
  infraNever: false,
};

const repeater = (hoursAgo: number) => ({ isMeshCore: true, advType: 2, lastHeard: NOW_S - hoursAgo * HOUR });
const roomServer = (hoursAgo: number) => ({ isMeshCore: true, advType: 3, lastHeard: NOW_S - hoursAgo * HOUR });
const companion = (hoursAgo: number) => ({ isMeshCore: true, advType: 1, lastHeard: NOW_S - hoursAgo * HOUR });
const meshtastic = (hoursAgo: number) => ({ nodeNum: 1, lastHeard: NOW_S - hoursAgo * HOUR });

describe('dashboardMarkerAgeOpacity', () => {
  it('fades a MeshCore repeater across the infra window, not the companion window', () => {
    // 48 h old: past the 24 h companion window (would be the floor) but half-way
    // through the 96 h infra window.
    const o = dashboardMarkerAgeOpacity(repeater(48), NOW_MS, cutoffs);
    expect(o).toBeCloseTo(MIN_MARKER_OPACITY + 0.5 * (1 - MIN_MARKER_OPACITY), 5);
    expect(o).toBeGreaterThan(MIN_MARKER_OPACITY);
  });

  it('treats room servers as infrastructure too', () => {
    expect(dashboardMarkerAgeOpacity(roomServer(48), NOW_MS, cutoffs))
      .toBeCloseTo(dashboardMarkerAgeOpacity(repeater(48), NOW_MS, cutoffs), 5);
  });

  it('never fades infrastructure when the infra window is "never"', () => {
    expect(dashboardMarkerAgeOpacity(repeater(500), NOW_MS, { ...cutoffs, infraNever: true })).toBe(1);
  });

  it('fades companions and Meshtastic nodes across the companion window', () => {
    const half = MIN_MARKER_OPACITY + 0.5 * (1 - MIN_MARKER_OPACITY);
    expect(dashboardMarkerAgeOpacity(companion(12), NOW_MS, cutoffs)).toBeCloseTo(half, 5);
    expect(dashboardMarkerAgeOpacity(meshtastic(12), NOW_MS, cutoffs)).toBeCloseTo(half, 5);
    expect(dashboardMarkerAgeOpacity(companion(48), NOW_MS, cutoffs)).toBe(MIN_MARKER_OPACITY);
  });

  it('keeps favorites and nodes without lastHeard fully opaque', () => {
    expect(dashboardMarkerAgeOpacity({ ...companion(23), isFavorite: true }, NOW_MS, cutoffs)).toBe(1);
    expect(dashboardMarkerAgeOpacity({ isMeshCore: true, advType: 2 }, NOW_MS, cutoffs)).toBe(1);
  });

  it('renders a freshly heard repeater fully opaque', () => {
    expect(dashboardMarkerAgeOpacity(repeater(0), NOW_MS, cutoffs)).toBe(1);
  });
});
