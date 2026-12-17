/**
 * Lookup-only retention (#6800) — per-source isolation, on REAL repositories
 * over an in-memory SQLite DB built from the migration registry.
 *
 * The same nodeNum lives on a lookup-only bridge and on a normal source, both
 * stale. Only the lookup-only source's rows go; the run time is persisted per
 * source, so a second tick (as after a restart) does nothing until 6 h pass.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { NodesRepository } from '../../db/repositories/nodes.js';
import { SettingsRepository } from '../../db/repositories/settings.js';
import { SourcesRepository } from '../../db/repositories/sources.js';
import { LookupOnlyNodeKeysRepository } from '../../db/repositories/lookupOnlyNodeKeys.js';
import { ALL_SOURCES } from '../../db/repositories/base.js';
import { resetLookupOnlySourceIdsForTest, isLookupOnlySourceId } from '../../db/lookupOnlySourceIds.js';
import { createTestDb, type TestDb } from '../test-helpers/testDb.js';
import { LookupOnlyRetentionScheduler, LAST_RUN_AT_KEY, MIN_RUN_GAP_MS, BACKLOG_MARKER, isRetentionDue } from './lookupOnlyRetentionScheduler.js';

const LOOKUP = 'lookup-src';
const NORMAL = 'normal-src';
const DAY = 24 * 60 * 60_000;
const NOW = 1_800_000_000_000;

describe('LookupOnlyRetentionScheduler — per-source isolation', () => {
  let t: TestDb;

  beforeEach(() => resetLookupOnlySourceIdsForTest());
  afterEach(() => {
    t?.close();
    resetLookupOnlySourceIdsForTest();
  });

  async function setup(retentionDays?: number, opts?: ConstructorParameters<typeof LookupOnlyRetentionScheduler>[1]) {
    t = createTestDb();
    const sources = new SourcesRepository(t.db as any, 'sqlite');
    const nodes = new NodesRepository(t.db as any, 'sqlite');
    const settings = new SettingsRepository(t.db as any, 'sqlite');
    const keys = new LookupOnlyNodeKeysRepository(t.db as any, 'sqlite');
    await sources.createSource({
      id: LOOKUP,
      name: 'Country feed',
      type: 'mqtt_bridge',
      config: {
        upstream: { url: 'mqtt://example.invalid' },
        subscriptions: ['msh/CA/#'],
        lookupOnly: true,
        ...(retentionDays !== undefined ? { lookupRetentionDays: retentionDays } : {}),
      },
    });
    await sources.createSource({ id: NORMAL, name: 'Radio', type: 'meshtastic_tcp', config: {} });

    const setUpdatedAt = (nodeNum: number, sourceId: string, at: number) =>
      t.sqlite.prepare('UPDATE nodes SET updatedAt = ? WHERE nodeNum = ? AND sourceId = ?').run(at, nodeNum, sourceId);
    // Node 100: stale on both sources. Node 200: fresh on the lookup source.
    for (const src of [LOOKUP, NORMAL]) {
      await nodes.upsertNode({ nodeNum: 100, nodeId: '!00000064', longName: 'Old', shortName: 'OLD' }, src);
      setUpdatedAt(100, src, NOW - 10 * DAY);
    }
    await nodes.upsertNode({ nodeNum: 200, nodeId: '!000000c8', longName: 'Fresh', shortName: 'NEW' }, LOOKUP);
    setUpdatedAt(200, LOOKUP, NOW - 1 * DAY);

    let now = NOW;
    const deleted: Array<[number, string]> = [];
    const scheduler = new LookupOnlyRetentionScheduler({
      listSources: () => sources.getAllSources(),
      getLastRunAt: (id) => settings.getSettingForSource(id, LAST_RUN_AT_KEY),
      setLastRunAt: (id, v) => settings.setSourceSetting(id, LAST_RUN_AT_KEY, v),
      findStaleNodeNums: (id, cutoff, limit) => nodes.getNodeNumsUpdatedBefore(id, cutoff, limit),
      deleteNode: async (nodeNum, id) => {
        deleted.push([nodeNum, id]);
        return nodes.deleteNodeRecord(nodeNum, id);
      },
      pruneNodeKeys: (id, cutoff) => keys.deleteOlderThan(id, cutoff),
      now: () => now,
    }, { yieldFn: async () => undefined, ...opts });
    return { nodes, settings, keys, scheduler, deleted, advance: (ms: number) => { now += ms; } };
  }

  it('deletes only the lookup-only source rows older than the default 7 days', async () => {
    const { nodes, settings, scheduler, deleted } = await setup();
    await scheduler.tick();

    expect(deleted).toEqual([[100, LOOKUP]]);
    expect(await nodes.getNode(100, LOOKUP)).toBeNull();
    expect(await nodes.getNode(200, LOOKUP)).not.toBeNull();
    // The same node on the normal source is untouched, however old.
    expect(await nodes.getNode(100, NORMAL)).not.toBeNull();
    expect(await settings.getSettingForSource(LOOKUP, LAST_RUN_AT_KEY)).toBe(String(NOW));
    expect(await settings.getSettingForSource(NORMAL, LAST_RUN_AT_KEY)).toBeNull();
  });

  it('prunes per-broker key rows older than the window, on that source only (#6800 Phase 2B)', async () => {
    const { keys, scheduler } = await setup();
    await keys.upsertKey(LOOKUP, 100, 'mqtt://a:1883', 'OLDKEY', NOW - 10 * DAY);
    await keys.upsertKey(LOOKUP, 200, 'mqtt://a:1883', 'NEWKEY', NOW - 1 * DAY);
    await keys.upsertKey(NORMAL, 100, 'mqtt://a:1883', 'OTHER', NOW - 10 * DAY);
    await scheduler.tick();
    expect((await keys.listKeys([LOOKUP])).map((r) => r.publicKey)).toEqual(['NEWKEY']);
    expect(await keys.listKeys([NORMAL])).toHaveLength(1);
  });

  it('honours a shorter per-source retention', async () => {
    const { nodes, scheduler } = await setup(1);
    await scheduler.tick();
    // 1-day window: a row updated exactly at the cutoff stays (strictly older goes).
    expect(await nodes.getNode(100, LOOKUP)).toBeNull();
    expect(await nodes.getNode(200, LOOKUP)).not.toBeNull();
    expect(await nodes.getNode(100, NORMAL)).not.toBeNull();
  });

  it('does not sweep again before 6 h, even from a fresh scheduler (restart)', async () => {
    const { scheduler, deleted, advance, settings } = await setup();
    await scheduler.tick();
    expect(deleted).toHaveLength(1);
    advance(MIN_RUN_GAP_MS - 1);
    await scheduler.tick();
    expect(deleted).toHaveLength(1);
    // A restart reads the persisted run time, not an instance field.
    expect(isRetentionDue(await settings.getSettingForSource(LOOKUP, LAST_RUN_AT_KEY), NOW + MIN_RUN_GAP_MS - 1)).toBe(false);
    expect(isRetentionDue(await settings.getSettingForSource(LOOKUP, LAST_RUN_AT_KEY), NOW + MIN_RUN_GAP_MS)).toBe(true);
  });

  it('marks a backlog when the time budget runs out, and sweeps again on the next tick', async () => {
    const { nodes, settings, scheduler, deleted } = await setup(undefined, { batchSize: 1, budgetMs: 0 });
    // Two stale rows on the lookup source, one per batch.
    await nodes.upsertNode({ nodeNum: 300, nodeId: '!0000012c', longName: 'Old2', shortName: 'OLD2' }, LOOKUP);
    t.sqlite.prepare('UPDATE nodes SET updatedAt = ? WHERE nodeNum = 300 AND sourceId = ?').run(NOW - 20 * DAY, LOOKUP);

    await scheduler.tick();
    expect(deleted).toHaveLength(1);
    expect(await settings.getSettingForSource(LOOKUP, LAST_RUN_AT_KEY)).toBe(BACKLOG_MARKER);
    expect(isRetentionDue(BACKLOG_MARKER, NOW)).toBe(true);

    // No 6 h wait while a backlog remains.
    await scheduler.tick();
    await scheduler.tick();
    expect(deleted.map(([n]) => n).sort()).toEqual([100, 300]);
    expect(await settings.getSettingForSource(LOOKUP, LAST_RUN_AT_KEY)).toBe(String(NOW));
    expect(await nodes.getNode(100, NORMAL)).not.toBeNull();
  });

  it('keeps the lookup-only rows out of a cross-source (ALL_SOURCES) node read', async () => {
    const { nodes } = await setup();
    expect(isLookupOnlySourceId(LOOKUP)).toBe(true);
    const all = (await nodes.getAllNodes(ALL_SOURCES)) as Array<{ sourceId: string }>;
    expect(all.map((r) => r.sourceId)).toEqual([NORMAL]);
    // Naming the source still reads it (the enrichment donor path).
    const named = (await nodes.getAllNodes([LOOKUP, NORMAL])) as Array<{ sourceId: string }>;
    expect(named.map((r) => r.sourceId).sort()).toEqual([LOOKUP, LOOKUP, NORMAL].sort());
    expect((await nodes.getSourcesForNode(100)).map((r) => r.sourceId)).toEqual([NORMAL]);
  });
});
