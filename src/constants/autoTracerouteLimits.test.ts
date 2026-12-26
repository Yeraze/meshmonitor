import { describe, it, expect } from 'vitest';
import { clampTracerouteDailyCap, tracerouteBackoffHours } from './autoTracerouteLimits';

describe('tracerouteBackoffHours (#4959)', () => {
  it('waits the normal expiry for one miss, then doubles up to a week', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map((m) => tracerouteBackoffHours(m, 24))).toEqual([0, 0, 48, 96, 168, 168, 168]);
  });

  it('still backs off when the expiry is 0', () => {
    expect([1, 2, 3, 9].map((m) => tracerouteBackoffHours(m, 0))).toEqual([0, 2, 4, 168]);
  });
});

describe('clampTracerouteDailyCap (#4959)', () => {
  it('reads missing or bad input as the default, never as "no cap"', () => {
    for (const raw of [null, undefined, '', 'abc', NaN]) expect(clampTracerouteDailyCap(raw)).toBe(48);
  });

  it('keeps 0 and clamps the ends', () => {
    expect(['0', '96', -5, 9999].map(clampTracerouteDailyCap)).toEqual([0, 96, 0, 480]);
  });
});
