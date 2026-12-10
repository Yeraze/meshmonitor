import { describe, it, expect } from 'vitest';
import { resolveLastHopName, type LastHopCandidate } from './lastHop.js';

const node = (over: Partial<LastHopCandidate> & { nodeNum: number }): LastHopCandidate => ({
  shortName: null,
  role: null,
  hopsAway: null,
  lastHeard: null,
  ...over,
});

describe('resolveLastHopName', () => {
  it('relay byte 0xFF matches a node ending in 0x00 (#6785)', () => {
    expect(resolveLastHopName(0xff, [node({ nodeNum: 0xaabb6e00, shortName: 'ZERO' })])).toBe('ZERO');
  });

  it("returns 'unknown' when there is no relay info", () => {
    expect(resolveLastHopName(undefined, [])).toBe('unknown');
    expect(resolveLastHopName(null, [])).toBe('unknown');
    expect(resolveLastHopName(0, [node({ nodeNum: 0x1234ab00 })])).toBe('unknown');
  });

  it('returns the short name of a node matching the relay low byte', () => {
    // relay byte 0x4f matches nodeNum ...4f
    const nodes = [node({ nodeNum: 0xaabbcc4f, shortName: 'RLY1', hopsAway: 0 })];
    expect(resolveLastHopName(0x4f, nodes)).toBe('RLY1');
  });

  it('matches an exact full nodeNum when given one (defensive)', () => {
    const nodes = [node({ nodeNum: 0xaabbcc4f, shortName: 'FULL' })];
    expect(resolveLastHopName(0xaabbcc4f, nodes)).toBe('FULL');
  });

  it('falls back to the hex byte when the byte is known but no named node matches', () => {
    expect(resolveLastHopName(0x4f, [])).toBe('0x4F');
    // matching node exists but has no short name → still hex byte
    expect(resolveLastHopName(0x4f, [node({ nodeNum: 0x0000004f, shortName: '' })])).toBe('0x4F');
  });

  it('zero-pads and upper-cases the hex byte', () => {
    expect(resolveLastHopName(0x0a, [])).toBe('0x0A');
    expect(resolveLastHopName(0xff, [])).toBe('0xFF');
  });

  it('excludes CLIENT_MUTE nodes (role 1) from relay matching', () => {
    const nodes = [node({ nodeNum: 0x1111114f, shortName: 'MUTE', role: 1 })];
    // The only byte match is CLIENT_MUTE → no named match → hex byte
    expect(resolveLastHopName(0x4f, nodes)).toBe('0x4F');
  });

  it('keeps REPEATER nodes (role 4) as relay candidates', () => {
    const nodes = [node({ nodeNum: 0x1111114f, shortName: 'RPT', role: 4 })];
    expect(resolveLastHopName(0x4f, nodes)).toBe('RPT');
  });

  it('prefers a plausible (≤1 hop) candidate over a distant one on byte collision', () => {
    const nodes = [
      node({ nodeNum: 0xaaaaaa4f, shortName: 'FAR', hopsAway: 5, lastHeard: 9999 }),
      node({ nodeNum: 0xbbbbbb4f, shortName: 'NEAR', hopsAway: 1, lastHeard: 1 }),
    ];
    expect(resolveLastHopName(0x4f, nodes)).toBe('NEAR');
  });

  it('breaks ties among plausible candidates by most-recently-heard', () => {
    const nodes = [
      node({ nodeNum: 0xaaaaaa4f, shortName: 'OLD', hopsAway: 0, lastHeard: 100 }),
      node({ nodeNum: 0xbbbbbb4f, shortName: 'RECENT', hopsAway: 0, lastHeard: 200 }),
    ];
    expect(resolveLastHopName(0x4f, nodes)).toBe('RECENT');
  });
});

import { resolveUniqueRelayNode } from './lastHop.js';

describe('resolveUniqueRelayNode', () => {
  const n = (nodeNum: number, role: number | null = null): LastHopCandidate => ({ nodeNum, role });

  it('returns the one node with that low byte', () => {
    expect(resolveUniqueRelayNode(0x4f, [n(0xaabbcc4f), n(0x11223301)], [])).toEqual({ nodeNum: 0xaabbcc4f, matches: 1 });
  });

  it('returns null with 0 matches', () => {
    expect(resolveUniqueRelayNode(0x4f, [n(0x11223301)], [])).toEqual({ nodeNum: null, matches: 0 });
  });

  it('never guesses on 2 or more matches', () => {
    expect(resolveUniqueRelayNode(0x4f, [n(0xaabbcc4f), n(0x1122334f)], [])).toEqual({ nodeNum: null, matches: 2 });
  });

  it('drops CLIENT_MUTE (role 1), the local node and the sender', () => {
    const cands = [n(0xaabbcc4f, 1), n(0x1122334f), n(0x5566774f)];
    expect(resolveUniqueRelayNode(0x4f, cands, [0x1122334f])).toEqual({ nodeNum: 0x5566774f, matches: 1 });
    expect(resolveUniqueRelayNode(0x4f, cands, [0x1122334f, 0x5566774f])).toEqual({ nodeNum: null, matches: 0 });
  });

  it('counts a duplicated nodeNum once', () => {
    expect(resolveUniqueRelayNode(0x4f, [n(0xaabbcc4f), n(0xaabbcc4f)], [])).toEqual({ nodeNum: 0xaabbcc4f, matches: 1 });
  });
});
