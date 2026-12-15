import { describe, it, expect } from 'vitest';
import {
  parseTelemetryWindow,
  windowFromDateInputs,
  toDateInputValue,
  earliestPickableDate,
  windowHours,
} from './telemetryCustomRange';
import { TELEMETRY_MAX_QUERY_HOURS } from './telemetryRangePresets';

const HOUR = 3_600_000;
const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();

describe('parseTelemetryWindow (#6829)', () => {
  it('accepts a valid pair', () => {
    expect(parseTelemetryWindow(String(NOW - HOUR), String(NOW), NOW)).toEqual({ startMs: NOW - HOUR, endMs: NOW });
  });

  it('rejects missing, non-numeric, negative and reversed pairs', () => {
    expect(parseTelemetryWindow(undefined, String(NOW), NOW)).toBeNull();
    expect(parseTelemetryWindow(String(NOW), '', NOW)).toBeNull();
    expect(parseTelemetryWindow('abc', String(NOW), NOW)).toBeNull();
    expect(parseTelemetryWindow('-5', String(NOW), NOW)).toBeNull();
    expect(parseTelemetryWindow(String(NOW), String(NOW), NOW)).toBeNull();
    expect(parseTelemetryWindow(String(NOW), String(NOW - 1), NOW)).toBeNull();
  });

  it('clamps the start to the longest retention window', () => {
    const w = parseTelemetryWindow('0', String(NOW), NOW)!;
    expect(w.startMs).toBe(NOW - TELEMETRY_MAX_QUERY_HOURS * HOUR);
    expect(w.endMs).toBe(NOW);
  });

  it('rejects a window that ends before the oldest servable row', () => {
    expect(parseTelemetryWindow('0', '1000', NOW)).toBeNull();
  });
});

describe('windowFromDateInputs (#6829)', () => {
  it('covers whole local days', () => {
    const w = windowFromDateInputs('2026-06-01', '2026-06-07', NOW)!;
    expect(w.startMs).toBe(new Date(2026, 5, 1).getTime());
    expect(w.endMs).toBe(new Date(2026, 5, 8).getTime() - 1);
    expect(Math.round(windowHours(w))).toBe(7 * 24);
  });

  it('stops at now when the end date is today', () => {
    expect(windowFromDateInputs('2026-06-14', '2026-06-15', NOW)!.endMs).toBe(NOW);
  });

  it('allows a single day', () => {
    expect(windowFromDateInputs('2026-06-10', '2026-06-10', NOW)).not.toBeNull();
  });

  it('rejects bad or reversed dates', () => {
    expect(windowFromDateInputs('', '2026-06-07', NOW)).toBeNull();
    expect(windowFromDateInputs('2026-06-07', 'nope', NOW)).toBeNull();
    expect(windowFromDateInputs('2026-06-08', '2026-06-07', NOW)).toBeNull();
  });
});

describe('date input helpers', () => {
  it('round-trips a local date', () => {
    expect(toDateInputValue(new Date(2026, 0, 5, 23, 59).getTime())).toBe('2026-01-05');
  });

  it('offers dates back to the longest window', () => {
    expect(earliestPickableDate(30, NOW)).toBe('2026-05-16');
  });
});
