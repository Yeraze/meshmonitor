import { describe, it, expect } from 'vitest';
import { moveKey, parseTelemetryPanelOrder, sortBySavedOrder, withOrderedKeys } from './telemetryPanelOrder';

const id = (s: string) => s;

describe('telemetryPanelOrder (#6829)', () => {
  it('sorts saved keys first and keeps new keys after them in default order', () => {
    expect(sortBySavedOrder(['a', 'b', 'c', 'd'], id, ['c', 'a'])).toEqual(['c', 'a', 'b', 'd']);
  });

  it('ignores saved keys that no longer exist', () => {
    expect(sortBySavedOrder(['a', 'b'], id, ['gone', 'b', 'also-gone'])).toEqual(['b', 'a']);
  });

  it('with no saved order, keeps the default order', () => {
    expect(sortBySavedOrder(['x', 'y', 'z'], id, [])).toEqual(['x', 'y', 'z']);
  });

  it('moves a key to where another sits', () => {
    expect(moveKey(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(moveKey(['a', 'b', 'c'], 'a', 'b')).toEqual(['b', 'a', 'c']);
    expect(moveKey(['a', 'b'], 'a', 'missing')).toEqual(['a', 'b']);
  });

  it('saves one list without losing other entries, and caps the length', () => {
    expect(withOrderedKeys(['x', 'b', 'y', 'a'], ['a', 'b', 'c'], 100)).toEqual(['x', 'y', 'a', 'b', 'c']);
    expect(withOrderedKeys(['x', 'y'], ['a', 'b'], 3)).toEqual(['y', 'a', 'b']);
  });

  it('reads malformed stored values as no saved order', () => {
    expect(parseTelemetryPanelOrder(null)).toEqual({ sections: [], panels: [] });
    expect(parseTelemetryPanelOrder({ sections: 'power', panels: [1, 2] })).toEqual({ sections: [], panels: [] });
    expect(parseTelemetryPanelOrder({ sections: ['power'], panels: ['n|t'] })).toEqual({ sections: ['power'], panels: ['n|t'] });
  });
});
