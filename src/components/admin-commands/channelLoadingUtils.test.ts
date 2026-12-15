import { describe, it, expect } from 'vitest';
import { createChannelFromResponse } from './channelLoadingUtils';

// A channel read with no position precision has location off (proto3 omits 0), not full precision.
describe('createChannelFromResponse position precision', () => {
  it('a missing precision is location off (0)', () => {
    expect(createChannelFromResponse({ name: 'Kifisia', psk: 'AQ==', role: 2 }, 2).positionPrecision).toBe(0);
  });
  it('a given precision is kept', () => {
    expect(createChannelFromResponse({ name: 'Athens', psk: 'AQ==', role: 2, positionPrecision: 13 }, 1).positionPrecision).toBe(13);
  });
});
