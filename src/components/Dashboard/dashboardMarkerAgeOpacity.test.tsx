/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { dashboardMarkerAgeOpacity, dashboardNodeSourceIds } from './dashboardMapLinks';
import type { NodeDimmingSettings } from '../../hooks/useNodeDisplaySettings';

// #6826: Dashboard markers fade across the window that gates them, following
// the "Node dimming" settings of the marker's own source.
const NOW_MS = 1_800_000_000_000;
const NOW_S = NOW_MS / 1000;
const HOUR = 3600;
const cutoffs = {
  ageCutoffTime: NOW_S - 24 * HOUR, // companion window: 24 h
  infraCutoffTime: NOW_S - 96 * HOUR, // infra window: 96 h
  infraNever: false,
};

// Start fading at once, floor 0.2: keeps the arithmetic easy to read.
const ON: NodeDimmingSettings = { enabled: true, startHours: 0, minOpacity: 0.2 };
const OFF: NodeDimmingSettings = { enabled: false, startHours: 0, minOpacity: 0.2 };
const dimming = new Map<string, NodeDimmingSettings>([['a', ON], ['off', OFF]]);
const half = 0.2 + 0.5 * (1 - 0.2);

const repeater = (hoursAgo: number, sourceId = 'a') => ({ isMeshCore: true, advType: 2, sourceId, lastHeard: NOW_S - hoursAgo * HOUR });
const roomServer = (hoursAgo: number, sourceId = 'a') => ({ isMeshCore: true, advType: 3, sourceId, lastHeard: NOW_S - hoursAgo * HOUR });
const companion = (hoursAgo: number, sourceId = 'a') => ({ isMeshCore: true, advType: 1, sourceId, lastHeard: NOW_S - hoursAgo * HOUR });
const meshtastic = (hoursAgo: number, sourceId = 'a') => ({ nodeNum: 1, sourceId, lastHeard: NOW_S - hoursAgo * HOUR });

describe('dashboardMarkerAgeOpacity', () => {
  it('fades a MeshCore repeater across the infra window, not the companion window', () => {
    // 48 h old: past the 24 h companion window but half-way through the 96 h infra window.
    expect(dashboardMarkerAgeOpacity(repeater(48), NOW_MS, cutoffs, dimming)).toBeCloseTo(half, 5);
  });

  it('treats room servers as infrastructure too', () => {
    expect(dashboardMarkerAgeOpacity(roomServer(48), NOW_MS, cutoffs, dimming)).toBeCloseTo(half, 5);
  });

  it('never fades infrastructure when the infra window is "never"', () => {
    expect(dashboardMarkerAgeOpacity(repeater(500), NOW_MS, { ...cutoffs, infraNever: true }, dimming)).toBe(1);
  });

  it('fades companions and Meshtastic nodes across the companion window', () => {
    expect(dashboardMarkerAgeOpacity(companion(12), NOW_MS, cutoffs, dimming)).toBeCloseTo(half, 5);
    expect(dashboardMarkerAgeOpacity(meshtastic(12), NOW_MS, cutoffs, dimming)).toBeCloseTo(half, 5);
    expect(dashboardMarkerAgeOpacity(companion(48), NOW_MS, cutoffs, dimming)).toBeCloseTo(0.2, 5);
  });

  it('keeps favorites and nodes without lastHeard fully opaque', () => {
    expect(dashboardMarkerAgeOpacity({ ...companion(23), isFavorite: true }, NOW_MS, cutoffs, dimming)).toBe(1);
    expect(dashboardMarkerAgeOpacity({ isMeshCore: true, advType: 2, sourceId: 'a' }, NOW_MS, cutoffs, dimming)).toBe(1);
  });

  it('renders a freshly heard repeater fully opaque', () => {
    expect(dashboardMarkerAgeOpacity(repeater(0), NOW_MS, cutoffs, dimming)).toBe(1);
  });

  it('draws full opacity when the source has dimming off', () => {
    expect(dashboardMarkerAgeOpacity(companion(23, 'off'), NOW_MS, cutoffs, dimming)).toBe(1);
    expect(dashboardMarkerAgeOpacity(repeater(90, 'off'), NOW_MS, cutoffs, dimming)).toBe(1);
    expect(dashboardMarkerAgeOpacity(meshtastic(23, 'off'), NOW_MS, cutoffs, dimming)).toBe(1);
  });

  it('draws full opacity when the source settings have not loaded', () => {
    expect(dashboardMarkerAgeOpacity(companion(23, 'unknown'), NOW_MS, cutoffs, dimming)).toBe(1);
    expect(dashboardMarkerAgeOpacity({ nodeNum: 1, lastHeard: NOW_S - 23 * HOUR }, NOW_MS, cutoffs, dimming)).toBe(1);
  });

  it("follows the source's start hours and minimum opacity", () => {
    const map = new Map([['s', { enabled: true, startHours: 4, minOpacity: 0.5 }]]);
    // Within the start threshold: no fade.
    expect(dashboardMarkerAgeOpacity(meshtastic(3, 's'), NOW_MS, cutoffs, map)).toBe(1);
    // Half-way from 4 h to the 24 h window end (14 h): 1 - 0.5 * (1 - 0.5).
    expect(dashboardMarkerAgeOpacity(meshtastic(14, 's'), NOW_MS, cutoffs, map)).toBeCloseTo(0.75, 5);
    // At the window end: the source's floor, not a fixed one.
    expect(dashboardMarkerAgeOpacity(meshtastic(24, 's'), NOW_MS, cutoffs, map)).toBeCloseTo(0.5, 5);
  });

  it('applies different settings to two sources on one Dashboard', () => {
    const map = new Map<string, NodeDimmingSettings>([
      ['x', { enabled: true, startHours: 0, minOpacity: 0.1 }],
      ['y', { enabled: true, startHours: 12, minOpacity: 0.6 }],
      ['z', OFF],
    ]);
    expect(dashboardMarkerAgeOpacity(meshtastic(24, 'x'), NOW_MS, cutoffs, map)).toBeCloseTo(0.1, 5);
    expect(dashboardMarkerAgeOpacity(meshtastic(24, 'y'), NOW_MS, cutoffs, map)).toBeCloseTo(0.6, 5);
    expect(dashboardMarkerAgeOpacity(meshtastic(24, 'z'), NOW_MS, cutoffs, map)).toBe(1);
  });

  it('takes the most opaque result for a node heard by several sources', () => {
    const map = new Map<string, NodeDimmingSettings>([
      ['x', { enabled: true, startHours: 0, minOpacity: 0.1 }],
      ['y', { enabled: true, startHours: 0, minOpacity: 0.6 }],
      ['z', OFF],
    ]);
    const node = (ids: string[]) => ({ nodeNum: 1, lastHeard: NOW_S - 24 * HOUR, sources: ids.map((sourceId) => ({ sourceId })) });
    expect(dashboardMarkerAgeOpacity(node(['x', 'y']), NOW_MS, cutoffs, map)).toBeCloseTo(0.6, 5);
    expect(dashboardMarkerAgeOpacity(node(['x', 'z']), NOW_MS, cutoffs, map)).toBe(1);
  });

  it("falls back to the map's source for a node with no source of its own", () => {
    const node = { nodeNum: 1, lastHeard: NOW_S - 12 * HOUR };
    expect(dashboardMarkerAgeOpacity(node, NOW_MS, cutoffs, dimming, 'a')).toBeCloseTo(half, 5);
    expect(dashboardMarkerAgeOpacity(node, NOW_MS, cutoffs, dimming, 'off')).toBe(1);
  });
});

describe('dashboardNodeSourceIds', () => {
  it('prefers the merged sources list, then sourceId, then the fallback', () => {
    expect(dashboardNodeSourceIds({ sourceId: 'a', sources: [{ sourceId: 'b' }, { sourceId: 'c' }] }, 'f')).toEqual(['b', 'c']);
    expect(dashboardNodeSourceIds({ sourceId: 'a' }, 'f')).toEqual(['a']);
    expect(dashboardNodeSourceIds({}, 'f')).toEqual(['f']);
    expect(dashboardNodeSourceIds({}, null)).toEqual([]);
  });
});
