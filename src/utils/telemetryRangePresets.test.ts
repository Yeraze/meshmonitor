import { describe, expect, it } from 'vitest';
import {
  clampTelemetryRetentionDays,
  TELEMETRY_RANGE_PRESETS,
  telemetryRangePresets,
} from './telemetryRangePresets';

describe('clampTelemetryRetentionDays (#6829)', () => {
  it.each([
    [undefined, 7], [null, 7], ['', 7], ['abc', 7],
    ['0', 1], ['-3', 1], ['1', 1], ['30', 30], ['14.9', 14], [730, 730], ['99999', 3650],
  ])('%s -> %d', (raw, expected) => {
    expect(clampTelemetryRetentionDays(raw)).toBe(expected);
  });
});

describe('telemetryRangePresets (#6829)', () => {
  const labels = (p: { label: string }[]) => p.map((x) => x.label);

  it('defaults to the old 15m-7d buttons', () => {
    expect(labels(TELEMETRY_RANGE_PRESETS)).toEqual(['15m', '1h', '3h', '6h', '12h', '24h', '48h', '3d', '7d']);
    expect(telemetryRangePresets()).toEqual(TELEMETRY_RANGE_PRESETS);
  });

  it('always keeps 7d, even with a shorter retention', () => {
    expect(labels(telemetryRangePresets(1)).at(-1)).toBe('7d');
  });

  it('grows with the longer of the plain and favorites windows', () => {
    expect(labels(telemetryRangePresets(30)).at(-1)).toBe('30d');
    expect(labels(telemetryRangePresets(7, 90)).at(-1)).toBe('90d');
    expect(labels(telemetryRangePresets(400, 7)).at(-1)).toBe('1y');
    expect(labels(telemetryRangePresets(20)).at(-1)).toBe('14d');
    // #6829: favorites can now outlive a year.
    expect(labels(telemetryRangePresets(7, 730)).at(-1)).toBe('2y');
    expect(labels(telemetryRangePresets(7, 3650)).at(-1)).toBe('2y');
  });
});
