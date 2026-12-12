/**
 * Node Display defaults invariants (#4412 Phase 2 WP1).
 *
 * This module is the single source of truth for the ten Node Display keys'
 * hardcoded defaults and validation ranges. The whole point of WP1 is that
 * nothing else in the repo re-declares these literals, so the tests here
 * pin: the key list itself, agreement with migration 131's frozen seed
 * table, the stored-string convention (booleans are '0'/'1'), and the
 * parse/clamp helpers' behaviour on the edge cases the read-site conversion
 * (WP2-4) depends on.
 */
import { describe, it, expect } from 'vitest';
import {
  NODE_DISPLAY_SETTING_KEYS,
  NODE_DISPLAY_SEEDED_KEYS,
  AIRCRAFT_NODE_DISPLAY_KEYS,
  SIGN_FLIP_NODE_DISPLAY_KEYS,
  NODE_DISPLAY_DEFAULT_STRINGS,
  NODE_DISPLAY_NUMERIC_DEFAULTS,
  NODE_DISPLAY_BOOLEAN_DEFAULTS,
  NODE_DISPLAY_RANGES,
  parseNodeDisplayNumber,
  parseNodeDisplayBoolean,
  MAX_INFRA_NODE_AGE_HOURS_DEFAULT,
  MAX_INFRA_NODE_AGE_HOURS_RANGE,
  parseMaxInfraNodeAgeHours,
  NODE_DETAILS_MAX_AGE_HOURS_RANGE,
  parseNodeDetailsMaxAgeHours,
  parseTxTargetMaxAgeHoursWhenUnlimited,
  resolveTxTargetMaxAgeHours,
  SETTINGS_TAB_PER_SOURCE_KEYS,
  TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_DEFAULT,
} from './nodeDisplayDefaults.js';
import { NODE_DISPLAY_SEED } from '../server/migrations/131_seed_per_source_node_display.js';
import {
  PER_SOURCE_SETTINGS_KEYS,
  VALID_SETTINGS_KEYS,
} from '../server/constants/settings.js';

describe('NODE_DISPLAY_SEEDED_KEYS', () => {
  it('has exactly ten entries', () => {
    expect(NODE_DISPLAY_SEEDED_KEYS.length).toBe(10);
  });

  it('has no duplicates', () => {
    expect(new Set(NODE_DISPLAY_SEEDED_KEYS).size).toBe(NODE_DISPLAY_SEEDED_KEYS.length);
  });

  it('is a subset of PER_SOURCE_SETTINGS_KEYS', () => {
    const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
    for (const key of NODE_DISPLAY_SEEDED_KEYS) {
      expect(perSource.has(key)).toBe(true);
    }
  });

  it('is a subset of VALID_SETTINGS_KEYS', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    for (const key of NODE_DISPLAY_SEEDED_KEYS) {
      expect(valid.has(key)).toBe(true);
    }
  });
});

// #5364/#5365 Phase 1 WP5: the three unseeded likely-aircraft keys join the
// routed set without touching the frozen ten above.
// #5363: the four unseeded sign-flip keys follow them.
describe('NODE_DISPLAY_SETTING_KEYS (seeded + aircraft + sign-flip)', () => {
  it('equals NODE_DISPLAY_SEEDED_KEYS, then AIRCRAFT_NODE_DISPLAY_KEYS, then SIGN_FLIP_NODE_DISPLAY_KEYS', () => {
    expect(NODE_DISPLAY_SETTING_KEYS).toEqual([
      ...NODE_DISPLAY_SEEDED_KEYS,
      ...AIRCRAFT_NODE_DISPLAY_KEYS,
      ...SIGN_FLIP_NODE_DISPLAY_KEYS,
    ]);
  });

  it('has exactly twenty-one entries with no duplicates', () => {
    expect(NODE_DISPLAY_SETTING_KEYS.length).toBe(21);
    expect(new Set(NODE_DISPLAY_SETTING_KEYS).size).toBe(NODE_DISPLAY_SETTING_KEYS.length);
  });

  it('is a subset of PER_SOURCE_SETTINGS_KEYS and VALID_SETTINGS_KEYS', () => {
    const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    for (const key of NODE_DISPLAY_SETTING_KEYS) {
      expect(perSource.has(key)).toBe(true);
      expect(valid.has(key)).toBe(true);
    }
  });

  it('none of the three aircraft keys are in migration 131\'s frozen seed', () => {
    const seedKeys = new Set(NODE_DISPLAY_SEED.map(([k]) => k));
    for (const key of AIRCRAFT_NODE_DISPLAY_KEYS) {
      expect(seedKeys.has(key)).toBe(false);
      expect(NODE_DISPLAY_SEEDED_KEYS as readonly string[]).not.toContain(key);
    }
  });
});

describe('NODE_DISPLAY_DEFAULT_STRINGS', () => {
  it('deep-equals migration 131\'s frozen NODE_DISPLAY_SEED table', () => {
    const seedAsRecord: Record<string, string> = Object.fromEntries(NODE_DISPLAY_SEED);
    expect(NODE_DISPLAY_DEFAULT_STRINGS).toEqual(seedAsRecord);
  });

  it('has an entry for every key in NODE_DISPLAY_SEEDED_KEYS, and no extras', () => {
    const stringKeys = Object.keys(NODE_DISPLAY_DEFAULT_STRINGS).sort();
    expect(stringKeys).toEqual([...NODE_DISPLAY_SEEDED_KEYS].sort());
  });

  it('stores booleans as \'0\'/\'1\', never \'false\'/\'true\'', () => {
    expect(NODE_DISPLAY_DEFAULT_STRINGS.hideIncompleteNodes).toBe('0');
    expect(NODE_DISPLAY_DEFAULT_STRINGS.nodeDimmingEnabled).toBe('0');
    expect(NODE_DISPLAY_DEFAULT_STRINGS.hideIncompleteNodes).not.toBe('false');
    expect(NODE_DISPLAY_DEFAULT_STRINGS.nodeDimmingEnabled).not.toBe('false');
  });
});

describe('parseNodeDisplayNumber', () => {
  const cases: Array<[raw: string | null | undefined, expected: number]> = [
    [null, 24],
    [undefined, 24],
    ['', 24],
    ['abc', 24],
    ['0', 0], // 0 = never / show all (#4947), now a valid in-range value
    ['-5', 24], // negative is out of range -> clamps to default (NOT '-5' verbatim)
    ['24', 24],
    ['168', 168], // 1 week — still well within the 720h (30d) cap (#4770)
    ['720', 720], // upper bound, inclusive (30 days)
    ['721', 24], // above upper bound -> default
    ['1', 1], // lower bound, inclusive
  ];

  it.each(cases)('maxNodeAgeHours(%j) -> %j', (raw, expected) => {
    expect(parseNodeDisplayNumber('maxNodeAgeHours', raw)).toBe(expected);
  });

  it('localStatsIntervalMinutes: \'0\' resolves to 0, not clamped up to the default', () => {
    // localStatsIntervalMinutes' range is 0..60, so 0 is a legal, meaningful
    // value ("disabled") distinct from "unset". Must NOT collapse to 15.
    expect(parseNodeDisplayNumber('localStatsIntervalMinutes', '0')).toBe(0);
  });

  it('localStatsIntervalMinutes: negative and above-max clamp to the default (15)', () => {
    expect(parseNodeDisplayNumber('localStatsIntervalMinutes', '-1')).toBe(15);
    expect(parseNodeDisplayNumber('localStatsIntervalMinutes', '61')).toBe(15);
  });

  it('keys with no NODE_DISPLAY_RANGES entry are parsed but not bounds-checked', () => {
    expect(NODE_DISPLAY_RANGES.nodeDimmingStartHours).toBeUndefined();
    expect(NODE_DISPLAY_RANGES.nodeDimmingMinOpacity).toBeUndefined();
    expect(parseNodeDisplayNumber('nodeDimmingStartHours', '999')).toBe(999);
    expect(parseNodeDisplayNumber('nodeDimmingStartHours', '-5')).toBe(-5);
    expect(parseNodeDisplayNumber('nodeDimmingMinOpacity', '0.3')).toBe(0.3);
    expect(parseNodeDisplayNumber('nodeDimmingMinOpacity', null)).toBe(
      NODE_DISPLAY_NUMERIC_DEFAULTS.nodeDimmingMinOpacity,
    );
  });

  it('parses non-integer decimal values (e.g. nodeDimmingMinOpacity)', () => {
    expect(parseNodeDisplayNumber('nodeDimmingMinOpacity', '0.5')).toBe(0.5);
  });

  it('every default value in NODE_DISPLAY_NUMERIC_DEFAULTS is within its own range (or unranged)', () => {
    for (const [key, value] of Object.entries(NODE_DISPLAY_NUMERIC_DEFAULTS)) {
      const range = NODE_DISPLAY_RANGES[key as keyof typeof NODE_DISPLAY_NUMERIC_DEFAULTS];
      if (!range) continue;
      expect(value).toBeGreaterThanOrEqual(range.min);
      expect(value).toBeLessThanOrEqual(range.max);
    }
  });
});

describe('parseNodeDisplayBoolean', () => {
  it('parses \'1\' and \'true\' as true', () => {
    expect(parseNodeDisplayBoolean('hideIncompleteNodes', '1')).toBe(true);
    expect(parseNodeDisplayBoolean('hideIncompleteNodes', 'true')).toBe(true);
  });

  it('parses \'0\' and \'false\' as false', () => {
    expect(parseNodeDisplayBoolean('nodeDimmingEnabled', '0')).toBe(false);
    expect(parseNodeDisplayBoolean('nodeDimmingEnabled', 'false')).toBe(false);
  });

  it('anything else (null/undefined/garbage) resolves to the hardcoded default', () => {
    expect(parseNodeDisplayBoolean('hideIncompleteNodes', null)).toBe(
      NODE_DISPLAY_BOOLEAN_DEFAULTS.hideIncompleteNodes,
    );
    expect(parseNodeDisplayBoolean('hideIncompleteNodes', undefined)).toBe(
      NODE_DISPLAY_BOOLEAN_DEFAULTS.hideIncompleteNodes,
    );
    expect(parseNodeDisplayBoolean('nodeDimmingEnabled', 'garbage')).toBe(
      NODE_DISPLAY_BOOLEAN_DEFAULTS.nodeDimmingEnabled,
    );
  });

  it('both boolean defaults are false', () => {
    expect(NODE_DISPLAY_BOOLEAN_DEFAULTS.hideIncompleteNodes).toBe(false);
    expect(NODE_DISPLAY_BOOLEAN_DEFAULTS.nodeDimmingEnabled).toBe(false);
  });
});

// #4899 — standalone Infrastructure age cutoff, kept OUT of the frozen ten.
describe('maxInfraNodeAgeHours (#4899)', () => {
  it('is NOT one of the frozen ten Node Display keys (decoupled from migration 131)', () => {
    expect(NODE_DISPLAY_SETTING_KEYS as readonly string[]).not.toContain('maxInfraNodeAgeHours');
  });

  it('defaults to 720 (30 days) with a 0..8760 range where 0 = never', () => {
    expect(MAX_INFRA_NODE_AGE_HOURS_DEFAULT).toBe(720);
    expect(MAX_INFRA_NODE_AGE_HOURS_RANGE).toEqual({ min: 0, max: 8760, integer: true });
  });

  it('parses valid values, preserves 0 (never), and clamps invalid/out-of-range to the default', () => {
    expect(parseMaxInfraNodeAgeHours('168')).toBe(168);
    expect(parseMaxInfraNodeAgeHours('0')).toBe(0);            // never-expire, preserved
    expect(parseMaxInfraNodeAgeHours('8760')).toBe(8760);      // max, inclusive
    expect(parseMaxInfraNodeAgeHours(undefined)).toBe(720);
    expect(parseMaxInfraNodeAgeHours('')).toBe(720);
    expect(parseMaxInfraNodeAgeHours('garbage')).toBe(720);
    expect(parseMaxInfraNodeAgeHours('-1')).toBe(720);         // below min → default
    expect(parseMaxInfraNodeAgeHours('99999')).toBe(720);      // above max → default
    expect(parseMaxInfraNodeAgeHours('48.9')).toBe(48);        // truncated to integer
  });
});

describe('TX-target window when maxNodeAgeHours is 0 (#5376)', () => {
  it('parseTxTargetMaxAgeHoursWhenUnlimited: default 24, range 1..720, 0 is NOT valid', () => {
    expect(TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_DEFAULT).toBe(24);
    expect(parseTxTargetMaxAgeHoursWhenUnlimited(null)).toBe(24);
    expect(parseTxTargetMaxAgeHoursWhenUnlimited('')).toBe(24);
    expect(parseTxTargetMaxAgeHoursWhenUnlimited('garbage')).toBe(24);
    expect(parseTxTargetMaxAgeHoursWhenUnlimited('0')).toBe(24);   // the bound can't be "unlimited"
    expect(parseTxTargetMaxAgeHoursWhenUnlimited('721')).toBe(24);
    expect(parseTxTargetMaxAgeHoursWhenUnlimited('1')).toBe(1);
    expect(parseTxTargetMaxAgeHoursWhenUnlimited('720')).toBe(720);
    expect(parseTxTargetMaxAgeHoursWhenUnlimited('48.9')).toBe(48);
  });

  it('resolveTxTargetMaxAgeHours: node window when > 0, else the fallback', () => {
    expect(resolveTxTargetMaxAgeHours(72, 24)).toBe(72);
    expect(resolveTxTargetMaxAgeHours(0, 24)).toBe(24);
    expect(resolveTxTargetMaxAgeHours(0, 168)).toBe(168);
    expect(resolveTxTargetMaxAgeHours(-5, 24)).toBe(24);
    expect(resolveTxTargetMaxAgeHours(Number.NaN, 24)).toBe(24);
  });

  it('SETTINGS_TAB_PER_SOURCE_KEYS = the Node Display keys plus standalone per-source windows', () => {
    expect(SETTINGS_TAB_PER_SOURCE_KEYS).toEqual([
      ...NODE_DISPLAY_SETTING_KEYS,
      'nodeDetailsMaxAgeHours',
      'txTargetMaxAgeHoursWhenUnlimited',
    ]);
    // The frozen ten stay ten (migration 131 seed parity); the three
    // likely-aircraft keys (#5364/#5365) ride on top of them (3 in P1, 3 in P2),
    // then the four sign-flip keys (#5363).
    expect(NODE_DISPLAY_SEEDED_KEYS).toHaveLength(10);
    expect(NODE_DISPLAY_SETTING_KEYS).toHaveLength(21);
  });
});

describe('Independent Node Details window (#5728)', () => {
  it('parseNodeDetailsMaxAgeHours falls back to maxNodeAgeHours when unset/invalid and preserves 0', () => {
    expect(NODE_DETAILS_MAX_AGE_HOURS_RANGE).toEqual({ min: 0, max: 720, integer: true });
    expect(parseNodeDetailsMaxAgeHours(null, 48)).toBe(48);
    expect(parseNodeDetailsMaxAgeHours(undefined, 48)).toBe(48);
    expect(parseNodeDetailsMaxAgeHours('', 48)).toBe(48);
    expect(parseNodeDetailsMaxAgeHours('abc', 48)).toBe(48);
    expect(parseNodeDetailsMaxAgeHours('-1', 48)).toBe(48);
    expect(parseNodeDetailsMaxAgeHours('721', 48)).toBe(48);
    expect(parseNodeDetailsMaxAgeHours('0', 48)).toBe(0);
    expect(parseNodeDetailsMaxAgeHours('168', 24)).toBe(168);
    expect(parseNodeDetailsMaxAgeHours('720', 24)).toBe(720);
  });
});
