/**
 * Daily automatic-flood budget (#6748): the pure helpers and the persisted,
 * locked per-source claim. Uses the singleton's in-memory SQLite settings.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import databaseService from '../../services/database.js';
import {
  claimAutoFloodSlot,
  autoFloodBudgetRemaining,
  readAutoFloodBudget,
  recentAutoFloods,
} from './meshcoreAutoFloodBudget.js';
import {
  AUTO_FLOOD_BUDGET_DEFAULT,
  AUTO_FLOOD_BUDGET_SETTING_KEY,
  AUTO_FLOOD_SEND_TIMES_SETTING_KEY,
  AUTO_FLOOD_WINDOW_MS,
  autoFloodsInWindow,
  clampAutoFloodBudget,
  estimateAutoPathfindingFloodsPerDay,
  estimateAutoPathfindingPeakHourFloods,
  hasKnownOutPath,
  parseAutoFloodSends,
} from '../../utils/meshcoreAutoFloodBudget.js';

const SRC = 'flood-budget-src';
const OTHER = 'flood-budget-other';
const NOW = 1_800_000_000_000;

describe('pure helpers', () => {
  it('clamps the budget to 0-48, garbage reads as the default 12', () => {
    expect(clampAutoFloodBudget(null)).toBe(AUTO_FLOOD_BUDGET_DEFAULT);
    expect(clampAutoFloodBudget('abc')).toBe(12);
    expect(clampAutoFloodBudget('0')).toBe(0);
    expect(clampAutoFloodBudget(-5)).toBe(0);
    expect(clampAutoFloodBudget(999)).toBe(48);
    expect(clampAutoFloodBudget('24.9')).toBe(24);
  });

  it('parses the stored list and keeps only the trailing 24 h', () => {
    const sends = parseAutoFloodSends(JSON.stringify([NOW - AUTO_FLOOD_WINDOW_MS - 1, { t: NOW - 1000, k: 'neighbours' }, 'junk', { t: NOW, k: 'bogus' }]));
    expect(sends).toHaveLength(3);
    expect(sends[2].k).toBe('path_discovery');
    expect(autoFloodsInWindow(sends, NOW).map((s) => s.k)).toEqual(['neighbours', 'path_discovery']);
    expect(parseAutoFloodSends('not json')).toEqual([]);
  });

  it('treats null / undefined pathLen as unknown and 0 as a known direct path', () => {
    expect(hasKnownOutPath({ pathLen: null })).toBe(false);
    expect(hasKnownOutPath({})).toBe(false);
    expect(hasKnownOutPath(undefined)).toBe(false);
    expect(hasKnownOutPath({ pathLen: 0 })).toBe(true);
    expect(hasKnownOutPath({ pathLen: 3 })).toBe(true);
    expect(hasKnownOutPath({ pathLen: -1 })).toBe(false);
  });

  it('estimates floods per day, capped by interval and budget', () => {
    expect(estimateAutoPathfindingFloodsPerDay({ floodCandidates: 5, intervalMinutes: 5, repeatHours: 24, budget: 12 })).toBe(5);
    expect(estimateAutoPathfindingFloodsPerDay({ floodCandidates: 175, intervalMinutes: 5, repeatHours: 24, budget: 12 })).toBe(12);
    expect(estimateAutoPathfindingFloodsPerDay({ floodCandidates: 10, intervalMinutes: 60, repeatHours: 1, budget: 48 })).toBe(24);
    expect(estimateAutoPathfindingFloodsPerDay({ floodCandidates: 10, intervalMinutes: 5, repeatHours: 24, budget: 0 })).toBe(0);
  });

  it('estimates the busiest hour: one per interval, capped by candidates and budget', () => {
    expect(estimateAutoPathfindingPeakHourFloods({ floodCandidates: 30, intervalMinutes: 5, budget: 12 })).toBe(12);
    expect(estimateAutoPathfindingPeakHourFloods({ floodCandidates: 30, intervalMinutes: 10, budget: 12 })).toBe(6);
    expect(estimateAutoPathfindingPeakHourFloods({ floodCandidates: 3, intervalMinutes: 5, budget: 12 })).toBe(3);
    expect(estimateAutoPathfindingPeakHourFloods({ floodCandidates: 30, intervalMinutes: 5, budget: 0 })).toBe(0);
  });
});

describe('claimAutoFloodSlot', () => {
  const setBudget = (v: string | null, src = SRC) =>
    databaseService.settings.setSourceSetting(src, AUTO_FLOOD_BUDGET_SETTING_KEY, v ?? '');

  beforeEach(async () => {
    for (const s of [SRC, OTHER]) {
      await databaseService.settings.setSourceSetting(s, AUTO_FLOOD_SEND_TIMES_SETTING_KEY, '[]');
      await setBudget(null, s);
    }
  });

  it('defaults to 12 per day and refuses the 13th', async () => {
    expect(await readAutoFloodBudget(SRC)).toBe(12);
    for (let i = 0; i < 12; i++) {
      expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW + i)).claimed).toBe(true);
    }
    const refused = await claimAutoFloodSlot(SRC, 'path_discovery', NOW + 100);
    expect(refused).toMatchObject({ claimed: false, used: 12, budget: 12 });
    expect(await autoFloodBudgetRemaining(SRC, NOW + 100)).toBe(0);
  });

  it('budget 0 allows no automatic floods', async () => {
    await setBudget('0');
    expect((await claimAutoFloodSlot(SRC, 'telemetry', NOW)).claimed).toBe(false);
  });

  it('a slot frees up once the oldest send leaves the 24 h window', async () => {
    await setBudget('1');
    expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW)).claimed).toBe(true);
    expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW + AUTO_FLOOD_WINDOW_MS - 1)).claimed).toBe(false);
    expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW + AUTO_FLOOD_WINDOW_MS + 1)).claimed).toBe(true);
  });

  it('survives a restart: the window is read back from the database', async () => {
    await setBudget('2');
    // Sends a previous process stored.
    await databaseService.settings.setSourceSetting(SRC, AUTO_FLOOD_SEND_TIMES_SETTING_KEY,
      JSON.stringify([{ t: NOW - 60_000, k: 'path_discovery' }, { t: NOW - 30_000, k: 'neighbours' }]));
    expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW)).claimed).toBe(false);
    expect((await recentAutoFloods(SRC, NOW)).map((s) => s.k)).toEqual(['path_discovery', 'neighbours']);
  });

  it('saving the budget does not reset the window', async () => {
    await setBudget('2');
    await claimAutoFloodSlot(SRC, 'path_discovery', NOW);
    await claimAutoFloodSlot(SRC, 'path_discovery', NOW + 1);
    await setBudget('2');
    expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW + 2)).claimed).toBe(false);
  });

  it('claims under a lock: concurrent claims never pass the budget', async () => {
    await setBudget('3');
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => claimAutoFloodSlot(SRC, 'neighbours', NOW + i)));
    expect(results.filter((r) => r.claimed)).toHaveLength(3);
    expect(await recentAutoFloods(SRC, NOW + 10)).toHaveLength(3);
  });

  it('a multi-flood claim needs room for all of it', async () => {
    await setBudget('3');
    expect((await claimAutoFloodSlot(SRC, 'telemetry', NOW, 2)).claimed).toBe(true);
    expect((await claimAutoFloodSlot(SRC, 'telemetry', NOW + 1, 2)).claimed).toBe(false);
    expect((await claimAutoFloodSlot(SRC, 'telemetry', NOW + 2, 1)).claimed).toBe(true);
  });

  it('budgets are per source', async () => {
    await setBudget('1', SRC);
    await setBudget('1', OTHER);
    expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW)).claimed).toBe(true);
    expect((await claimAutoFloodSlot(SRC, 'path_discovery', NOW + 1)).claimed).toBe(false);
    expect((await claimAutoFloodSlot(OTHER, 'path_discovery', NOW + 1)).claimed).toBe(true);
  });
});
