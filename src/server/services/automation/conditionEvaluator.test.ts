import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { AutomationVariablesRepository } from '../../../db/repositories/automationVariables.js';
import { VariableResolver } from './variableResolver.js';
import { evaluateCondition } from './conditionEvaluator.js';
import { resolveVarValue, interpolateAsync, type EngineEvalContext } from './engineContext.js';
import type { TriggerContext } from './triggerContext.js';
import type { AutomationNode } from '../../../types/automation.js';
import * as schema from '../../../db/schema/index.js';
import { createTestDb } from '../../test-helpers/testDb.js';

describe('evaluateCondition', () => {
  let db: ReturnType<typeof createTestDb>['sqlite'];
  let drizzleDb: BetterSQLite3Database<typeof schema>;
  let repo: AutomationVariablesRepository;
  let resolver: VariableResolver;

  beforeEach(() => {
    const t = createTestDb();
    db = t.sqlite;
    drizzleDb = t.db;
    repo = new AutomationVariablesRepository(drizzleDb, 'sqlite');
    resolver = new VariableResolver(repo);
  });
  afterEach(() => db.close());

  function ctx(
    fields: Record<string, unknown>,
    opts: { sourceId?: string | null; nodeNum?: number | null; now?: number; node?: any; telemetry?: Record<string, number> } = {},
  ): EngineEvalContext {
    const trigger: TriggerContext = {
      triggerType: 'trigger.message',
      sourceId: opts.sourceId ?? 'default',
      subjectNodeNum: opts.nodeNum ?? 111,
      timestamp: opts.now ?? 1000,
      fields,
    };
    return {
      trigger,
      vars: resolver,
      data: {
        getNode: async () => opts.node ?? null,
        getTelemetry: async (_s, _n, type) => opts.telemetry?.[type] ?? null,
      },
      varCtx: { sourceId: trigger.sourceId, nodeNum: trigger.subjectNodeNum },
      now: opts.now ?? 1000,
    };
  }
  const node = (type: string, params: Record<string, unknown>): AutomationNode =>
    ({ id: 'c', type: type as any, params });

  it('always: passes unconditionally regardless of trigger/fields', async () => {
    expect(await evaluateCondition(node('condition.always', {}), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.always', {}), ctx({ event: 'bootup' }))).toBe(true);
  });

  it('sourceFilter: empty = pass; membership respected', async () => {
    expect(await evaluateCondition(node('condition.sourceFilter', {}), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.sourceFilter', { sourceIds: ['default'] }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.sourceFilter', { sourceIds: ['other'] }), ctx({}))).toBe(false);
  });

  it('numeric: compares a trigger field (hops == 0)', async () => {
    expect(await evaluateCondition(node('condition.numeric', { field: 'hops', op: '==', value: 0 }), ctx({ hops: 0 }))).toBe(true);
    expect(await evaluateCondition(node('condition.numeric', { field: 'hops', op: '==', value: 0 }), ctx({ hops: 2 }))).toBe(false);
  });

  it('numeric: compares a hydrated node field (battery < 20)', async () => {
    const n = node('condition.numeric', { field: 'node.batteryLevel', op: '<', value: 20 });
    expect(await evaluateCondition(n, ctx({}, { node: { nodeNum: 111, batteryLevel: 15 } }))).toBe(true);
    expect(await evaluateCondition(n, ctx({}, { node: { nodeNum: 111, batteryLevel: 80 } }))).toBe(false);
  });

  it('numeric: compares any telemetry metric (not just the trigger field)', async () => {
    const n = node('condition.numeric', { field: 'telemetry.temperature', op: '>', value: 30 });
    expect(await evaluateCondition(n, ctx({}, { telemetry: { temperature: 35 } }))).toBe(true);
    expect(await evaluateCondition(n, ctx({}, { telemetry: { temperature: 20 } }))).toBe(false);
  });

  it('numeric: node age in minutes (calculated from lastHeard)', async () => {
    const now = 10_000_000; // ms
    const n = node('condition.numeric', { field: 'node.ageMinutes', op: '>', value: 30 });
    const lastHeardSec = (now / 1000) - 60 * 60; // 60 minutes ago
    expect(await evaluateCondition(n, ctx({}, { now, node: { nodeNum: 111, lastHeard: lastHeardSec } }))).toBe(true);
  });

  it('string: compares node longName and roleName', async () => {
    expect(await evaluateCondition(node('condition.string', { field: 'node.longName', op: 'contains', value: 'base' }),
      ctx({}, { node: { nodeNum: 111, longName: 'Base Station' } }))).toBe(true);
    expect(await evaluateCondition(node('condition.string', { field: 'node.roleName', op: 'eq', value: 'ROUTER' }),
      ctx({}, { node: { nodeNum: 111, role: 2 } }))).toBe(true);
  });

  it('distance: uses the hydrated node position', async () => {
    const n = node('condition.distance', { op: '<', km: 5, lat: 0, lon: 0 });
    expect(await evaluateCondition(n, ctx({}, { node: { nodeNum: 111, latitude: 0.01, longitude: 0 } }))).toBe(true);
    expect(await evaluateCondition(n, ctx({}, { node: { nodeNum: 111, latitude: 1, longitude: 0 } }))).toBe(false);
  });

  it('numeric: resolves a {{ var }} threshold', async () => {
    await repo.createVariable({ name: 'lowBatt', type: 'integer', scope: 'global', readonly: true, config: JSON.stringify({ defaultValue: 20 }) });
    const n = node('condition.numeric', { field: 'value', op: '<', value: '{{ var.lowBatt }}' });
    expect(await evaluateCondition(n, ctx({ value: 18 }))).toBe(true);
    expect(await evaluateCondition(n, ctx({ value: 25 }))).toBe(false);
  });

  it('string: contains (case-insensitive) and regex', async () => {
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'contains', value: 'PING' }), ctx({ text: 'a ping b' }))).toBe(true);
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'regex', value: '^(test|ping)' }), ctx({ text: 'ping' }))).toBe(true);
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'eq', value: 'ping' }), ctx({ text: 'pong' }))).toBe(false);
  });

  it('json variable: nested access via {{ var.x.y.z }} and condition.variable', async () => {
    await repo.createVariable({ name: 'obj', type: 'json', scope: 'global', config: '{}' });
    await resolver.setValue('obj', { greeting: 'hi', stats: { count: 3 } }, { sourceId: 'default', nodeNum: 111 }, 1000);
    const c = ctx({});
    // direct traversal helper
    expect(await resolveVarValue(resolver, 'obj.stats.count', c.varCtx, c.now)).toBe(3);
    expect(await resolveVarValue(resolver, 'obj.missing.x', c.varCtx, c.now)).toBeUndefined();
    // interpolation: nested scalar, and whole object as JSON
    expect(await interpolateAsync('say {{ var.obj.greeting }} ({{ var.obj.stats.count }})', c)).toBe('say hi (3)');
    expect(await interpolateAsync('{{ var.obj.stats }}', c)).toBe('{"count":3}');
    // condition.variable on a nested numeric field
    expect(await evaluateCondition(node('condition.variable', { variable: 'obj.stats.count', op: '>', value: 2 }), c)).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'obj.stats.count', op: '>', value: 5 }), c)).toBe(false);
  });

  it('variable: is-set check and comparison', async () => {
    await repo.createVariable({ name: 'welcomed', type: 'flag', scope: 'node' });
    const isSet = node('condition.variable', { variable: 'welcomed' });
    expect(await evaluateCondition(isSet, ctx({}, { nodeNum: 5 }))).toBe(false);
    await resolver.setFlag('welcomed', { nodeNum: 5 });
    expect(await evaluateCondition(isSet, ctx({}, { nodeNum: 5 }))).toBe(true);
    expect(await evaluateCondition(isSet, ctx({}, { nodeNum: 6 }))).toBe(false); // per-node

    await repo.createVariable({ name: 'count', type: 'integer', scope: 'global' });
    await resolver.setValue('count', 3, {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'count', op: '>=', value: 2 }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'count', op: '==', value: '3' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'count', op: '>', value: '2' }), ctx({}))).toBe(true);
  });

  it('variable: == and != work on string and boolean variables', async () => {
    await repo.createVariable({ name: 'mode', type: 'string', scope: 'global' });
    await resolver.setValue('mode', 'armed', {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'mode', op: '==', value: 'armed' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'mode', op: '==', value: 'idle' }), ctx({}))).toBe(false);
    expect(await evaluateCondition(node('condition.variable', { variable: 'mode', op: '!=', value: 'idle' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'mode', op: '!=', value: 'armed' }), ctx({}))).toBe(false);

    await repo.createVariable({ name: 'enabled', type: 'boolean', scope: 'global' });
    await resolver.setValue('enabled', true, {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'enabled', op: '==', value: 'true' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'enabled', op: '!=', value: 'false' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'enabled', op: '==', value: '1' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'enabled', op: '==', value: 1 }), ctx({}))).toBe(true);

    await resolver.setValue('enabled', false, {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'enabled', op: '==', value: 'false' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'enabled', op: '==', value: '0' }), ctx({}))).toBe(true);
  });

  it('variable: explicit string operators bypass numericCompare on numeric-looking values', async () => {
    await repo.createVariable({ name: 'code', type: 'string', scope: 'global' });
    await resolver.setValue('code', '42', {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'code', op: 'eq', value: '42' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'code', op: 'neq', value: '99' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'code', op: 'contains', value: '4' }), ctx({}))).toBe(true);
    expect(await evaluateCondition(node('condition.variable', { variable: 'code', op: 'startsWith', value: '4' }), ctx({}))).toBe(true);

    await resolver.setValue('code', '007', {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'code', op: 'eq', value: '7' }), ctx({}))).toBe(false);
  });

  it('variable & numeric: blank/whitespace strings do not coerce to 0', async () => {
    await repo.createVariable({ name: 'note', type: 'string', scope: 'global' });
    await resolver.setValue('note', '', {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'note', op: '==', value: '0' }), ctx({}))).toBe(false);
    expect(await evaluateCondition(node('condition.variable', { variable: 'note', op: '==', value: '' }), ctx({}))).toBe(true);

    await resolver.setValue('note', '   ', {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'note', op: '==', value: '0' }), ctx({}))).toBe(false);

    await repo.createVariable({ name: 'zero', type: 'integer', scope: 'global' });
    await resolver.setValue('zero', 0, {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'zero', op: '==', value: '' }), ctx({}))).toBe(false);

    expect(await evaluateCondition(node('condition.numeric', { field: 'hops', op: '==', value: 0 }), ctx({ hops: '' }))).toBe(false);
    expect(await evaluateCondition(node('condition.numeric', { field: 'hops', op: '==', value: 0 }), ctx({ hops: '   ' }))).toBe(false);
    expect(await evaluateCondition(node('condition.distance', { op: '<', km: 5, lat: '', lon: 0 }), ctx({ latitude: 0, longitude: 0 }))).toBe(false);
    expect(await evaluateCondition(node('condition.distance', { op: '<', km: '', lat: 0, lon: 0 }), ctx({ latitude: 0, longitude: 0 }))).toBe(false);
  });

  it('variable: unset, cleared, or unknown variables evaluate false for numeric/equality ops', async () => {
    await repo.createVariable({ name: 'armedFlag', type: 'flag', scope: 'global' });
    expect(await evaluateCondition(node('condition.variable', { variable: 'armedFlag', op: '!=', value: 0 }), ctx({}))).toBe(false);
    expect(await evaluateCondition(node('condition.variable', { variable: 'armedFlag', op: '!=', value: 'false' }), ctx({}))).toBe(false);

    await repo.createVariable({ name: 'unsetInt', type: 'integer', scope: 'global' });
    expect(await evaluateCondition(node('condition.variable', { variable: 'unsetInt', op: '!=', value: 0 }), ctx({}))).toBe(false);
    expect(await evaluateCondition(node('condition.variable', { variable: 'unsetInt', op: '!=', value: 5 }), ctx({}))).toBe(false);

    await repo.createVariable({ name: 'unsetStr', type: 'string', scope: 'global' });
    expect(await evaluateCondition(node('condition.variable', { variable: 'unsetStr', op: '!=', value: 'idle' }), ctx({}))).toBe(false);
    expect(await evaluateCondition(node('condition.variable', { variable: 'unsetStr', op: '==', value: '' }), ctx({}))).toBe(false);

    expect(await evaluateCondition(node('condition.variable', { variable: 'noSuchVar', op: '!=', value: 'idle' }), ctx({}))).toBe(false);

    // Missing RHS operand also evaluates false for equality/numeric ops
    await resolver.setValue('unsetStr', 'armed', {});
    expect(await evaluateCondition(node('condition.variable', { variable: 'unsetStr', op: '!=' }), ctx({}))).toBe(false);
  });

  it('distance: haversine vs threshold (coords from fields)', async () => {
    // ~111km/deg of latitude; 1 deg apart > 5km
    const far = node('condition.distance', { op: '<', km: 5, lat: 0, lon: 0 });
    expect(await evaluateCondition(far, ctx({ latitude: 1, longitude: 0 }))).toBe(false);
    const near = node('condition.distance', { op: '<', km: 5, lat: 0, lon: 0 });
    expect(await evaluateCondition(near, ctx({ latitude: 0.01, longitude: 0 }))).toBe(true);
    // missing coords → false
    expect(await evaluateCondition(near, ctx({}))).toBe(false);
  });

  it('timeRange: inside vs outside, with overnight wrap', async () => {
    // 2021-01-01T12:30:00Z — but Date uses local; build a known local time via ms
    const noonish = new Date(2021, 0, 1, 12, 30).getTime();
    expect(await evaluateCondition(node('condition.timeRange', { start: '10:00', end: '14:00' }), ctx({}, { now: noonish }))).toBe(true);
    expect(await evaluateCondition(node('condition.timeRange', { start: '13:00', end: '14:00' }), ctx({}, { now: noonish }))).toBe(false);
    // overnight window 22:00–06:00 at 12:30 → false
    expect(await evaluateCondition(node('condition.timeRange', { start: '22:00', end: '06:00' }), ctx({}, { now: noonish }))).toBe(false);
    const lateNight = new Date(2021, 0, 1, 23, 30).getTime();
    expect(await evaluateCondition(node('condition.timeRange', { start: '22:00', end: '06:00' }), ctx({}, { now: lateNight }))).toBe(true);
  });

  it('meshcoreScope: unscoped / scoped modes key off scopeCode', async () => {
    const unscoped = node('condition.meshcoreScope', { mode: 'unscoped' });
    expect(await evaluateCondition(unscoped, ctx({ scopeCode: 0 }))).toBe(true);
    expect(await evaluateCondition(unscoped, ctx({ scopeCode: 42, scopeName: 'de' }))).toBe(false);
    // Meshtastic message (no scopeCode field) → never matches.
    expect(await evaluateCondition(unscoped, ctx({}))).toBe(false);

    const scoped = node('condition.meshcoreScope', { mode: 'scoped' });
    expect(await evaluateCondition(scoped, ctx({ scopeCode: 42, scopeName: 'de' }))).toBe(true);
    expect(await evaluateCondition(scoped, ctx({ scopeCode: 0 }))).toBe(false);
    expect(await evaluateCondition(scoped, ctx({}))).toBe(false);
  });

  it('meshcoreScope: named matches listed regions (case-insensitive, comma list)', async () => {
    const n = node('condition.meshcoreScope', { mode: 'named', regions: 'de, eu' });
    expect(await evaluateCondition(n, ctx({ scopeCode: 42, scopeName: 'DE' }))).toBe(true);
    expect(await evaluateCondition(n, ctx({ scopeCode: 7, scopeName: 'eu' }))).toBe(true);
    expect(await evaluateCondition(n, ctx({ scopeCode: 7, scopeName: 'fr' }))).toBe(false);
    // scoped but region unresolved (no scopeName) → cannot match a name.
    expect(await evaluateCondition(n, ctx({ scopeCode: 7 }))).toBe(false);
    // unscoped is NOT matched by named alone.
    expect(await evaluateCondition(n, ctx({ scopeCode: 0 }))).toBe(false);
  });

  it('meshcoreScope: named + includeUnscoped matches "region OR unscoped" (the #3914 case)', async () => {
    const n = node('condition.meshcoreScope', { mode: 'named', regions: 'de', includeUnscoped: true });
    expect(await evaluateCondition(n, ctx({ scopeCode: 42, scopeName: 'de' }))).toBe(true); // the region
    expect(await evaluateCondition(n, ctx({ scopeCode: 0 }))).toBe(true);                    // OR unscoped
    expect(await evaluateCondition(n, ctx({ scopeCode: 7, scopeName: 'fr' }))).toBe(false);  // other region
    expect(await evaluateCondition(n, ctx({}))).toBe(false);                                 // Meshtastic
  });

  it('string: in / notIn membership (#4340 Phase 3)', async () => {
    const inList = (value: string) => node('condition.string', { field: 'fromId', op: 'in', value });
    const notInList = (value: string) => node('condition.string', { field: 'fromId', op: 'notIn', value });

    // comma list
    expect(await evaluateCondition(inList('!aabbccdd,!11223344'), ctx({ fromId: '!aabbccdd' }))).toBe(true);
    expect(await evaluateCondition(inList('!aabbccdd,!11223344'), ctx({ fromId: '!deadbeef' }))).toBe(false);
    // whitespace list
    expect(await evaluateCondition(inList('!aabbccdd !11223344'), ctx({ fromId: '!11223344' }))).toBe(true);
    // mixed separators
    expect(await evaluateCondition(inList('!aabbccdd, !11223344  !99887766'), ctx({ fromId: '!99887766' }))).toBe(true);

    // case-insensitive on both sides
    expect(await evaluateCondition(inList('!AABBCCDD'), ctx({ fromId: '!aabbccdd' }))).toBe(true);
    expect(await evaluateCondition(notInList('!AABBCCDD'), ctx({ fromId: '!aabbccdd' }))).toBe(false);

    // exact-token match, not substring
    expect(await evaluateCondition(inList('!aabbccddee'), ctx({ fromId: '!aabbccdd' }))).toBe(false);
    expect(await evaluateCondition(inList('!aabbccdd'), ctx({ fromId: '!aabbccddee' }))).toBe(false);

    // empty value: `in` never matches, `notIn` always matches — unset ignore list ignores nobody
    expect(await evaluateCondition(inList(''), ctx({ fromId: '!aabbccdd' }))).toBe(false);
    expect(await evaluateCondition(notInList(''), ctx({ fromId: '!aabbccdd' }))).toBe(true);

    // left operand missing: `in` false, `notIn` true
    expect(await evaluateCondition(inList('!aabbccdd'), ctx({}))).toBe(false);
    expect(await evaluateCondition(notInList('!aabbccdd'), ctx({}))).toBe(true);

    // notIn as an AutoAck ignore-list reproduction: excluded sender is filtered, others pass
    expect(await evaluateCondition(notInList('!aabbccdd, !11223344'), ctx({ fromId: '!aabbccdd' }))).toBe(false);
    expect(await evaluateCondition(notInList('!aabbccdd, !11223344'), ctx({ fromId: '!deadbeef' }))).toBe(true);
  });

  it('string: every pre-existing op still behaves unchanged alongside the new in/notIn cases', async () => {
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'eq', value: 'ping' }), ctx({ text: 'ping' }))).toBe(true);
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'neq', value: 'ping' }), ctx({ text: 'pong' }))).toBe(true);
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'startsWith', value: 'PI' }), ctx({ text: 'ping' }))).toBe(true);
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'endsWith', value: 'NG' }), ctx({ text: 'ping' }))).toBe(true);
    expect(await evaluateCondition(node('condition.string', { field: 'text', op: 'notContains', value: 'xyz' }), ctx({ text: 'ping' }))).toBe(true);
  });

  it('string: notRegex is the negation of regex, case-sensitive, and fails CLOSED on a bad pattern (#6667)', async () => {
    const notRegex = (value: string) => node('condition.string', { field: 'text', op: 'notRegex', value });
    expect(await evaluateCondition(notRegex('^pi'), ctx({ text: 'ping' }))).toBe(false);
    expect(await evaluateCondition(notRegex('^po'), ctx({ text: 'ping' }))).toBe(true);
    expect(await evaluateCondition(notRegex('^PI'), ctx({ text: 'ping' }))).toBe(true);
    expect(await evaluateCondition(notRegex('(?i)^PI'), ctx({ text: 'ping' }))).toBe(false);
    // An unclosed group and an RE2-unsupported lookahead both block, not pass.
    expect(await evaluateCondition(notRegex('(unclosed'), ctx({ text: 'ping' }))).toBe(false);
    expect(await evaluateCondition(notRegex('^(?!x)'), ctx({ text: 'ping' }))).toBe(false);
  });

  /**
   * #4507: casing is NOT uniform across the string operators, and nothing in the
   * builder said so. `contains`/`startsWith`/`endsWith`/`in` lower-case both
   * sides; `eq`/`neq`/`regex` compare raw. The builder's copy now states this,
   * so pin the behaviour that copy describes.
   */
  it('string: contains-family ignores case but eq and regex do not (#4507)', async () => {
    const str = (op: string, value: string, text: string) =>
      evaluateCondition(node('condition.string', { field: 'text', op, value }), ctx({ text }));

    // Case-insensitive family.
    expect(await str('contains', 'ping', 'PING the mesh')).toBe(true);
    expect(await str('startsWith', 'ping', 'PING the mesh')).toBe(true);
    expect(await str('endsWith', 'mesh', 'PING the MESH')).toBe(true);
    expect(await str('in', 'ping, test', 'PING')).toBe(true);

    // Case-sensitive family — the surprise that got reported.
    expect(await str('eq', 'ping', 'PING')).toBe(false);
    expect(await str('regex', '^(test|ping)', 'PING')).toBe(false);
  });

  it('string: (?i) makes a regex case-insensitive — the workaround the builder suggests (#4507)', async () => {
    // Load-bearing on the engine being RE2 (src/utils/safeRegex.ts). JavaScript's
    // own RegExp throws on inline flags, so swapping the engine back would make
    // both this test and the builder's hint wrong at the same time.
    const rx = (value: string, text: string) =>
      evaluateCondition(node('condition.string', { field: 'text', op: 'regex', value }), ctx({ text }));

    expect(await rx('(?i)^(test|ping)', 'PING')).toBe(true);
    expect(await rx('(?i)^(test|ping)', 'Test 123')).toBe(true);
    expect(await rx('(?i)^(test|ping)', 'pong')).toBe(false);
  });

  it('node.completeness: `in complete, unknown` reproduces AutoAck\'s skip-incomplete gate (#4340 Phase 3)', async () => {
    const gate = node('condition.string', { field: 'node.completeness', op: 'in', value: 'complete, unknown' });
    // complete row → passes
    expect(await evaluateCondition(gate, ctx({}, { node: { nodeNum: 111, longName: 'Base Station', shortName: 'BASE', hwModel: 9 } }))).toBe(true);
    // no row at all (unknown) → passes — AutoAck does NOT skip an unknown sender
    expect(await evaluateCondition(gate, ctx({}, { node: null }))).toBe(true);
    // incomplete row → fails — AutoAck DOES skip an incomplete sender
    expect(await evaluateCondition(gate, ctx({}, { node: { nodeNum: 111, longName: 'Node !aabbccdd' } }))).toBe(false);
  });

  it('numeric: isDM / viaMqtt compared as 1/0, including the undefined→NaN→both-false case', async () => {
    const isDmTrue = node('condition.numeric', { field: 'isDM', op: '==', value: 1 });
    const isDmFalse = node('condition.numeric', { field: 'isDM', op: '==', value: 0 });
    expect(await evaluateCondition(isDmTrue, ctx({ isDM: true }))).toBe(true);
    expect(await evaluateCondition(isDmFalse, ctx({ isDM: true }))).toBe(false);
    expect(await evaluateCondition(isDmTrue, ctx({ isDM: false }))).toBe(false);
    expect(await evaluateCondition(isDmFalse, ctx({ isDM: false }))).toBe(true);
    // undefined (field absent) → NaN → both comparisons false, per §9.9's documented behaviour
    expect(await evaluateCondition(isDmTrue, ctx({}))).toBe(false);
    expect(await evaluateCondition(isDmFalse, ctx({}))).toBe(false);

    const viaMqttTrue = node('condition.numeric', { field: 'viaMqtt', op: '==', value: 1 });
    const viaMqttFalse = node('condition.numeric', { field: 'viaMqtt', op: '==', value: 0 });
    expect(await evaluateCondition(viaMqttTrue, ctx({ viaMqtt: true }))).toBe(true);
    expect(await evaluateCondition(viaMqttFalse, ctx({ viaMqtt: false }))).toBe(true);
    expect(await evaluateCondition(viaMqttTrue, ctx({}))).toBe(false);
    expect(await evaluateCondition(viaMqttFalse, ctx({}))).toBe(false);
  });

  it('logical: AND / OR / NOT over sub-conditions', async () => {
    const t = { type: 'condition.numeric', params: { field: 'v', op: '==', value: 1 } };
    const f = { type: 'condition.numeric', params: { field: 'v', op: '==', value: 9 } };
    const c = ctx({ v: 1 });
    expect(await evaluateCondition(node('condition.logical', { op: 'AND', conditions: [t, f] }), c)).toBe(false);
    expect(await evaluateCondition(node('condition.logical', { op: 'OR', conditions: [t, f] }), c)).toBe(true);
    expect(await evaluateCondition(node('condition.logical', { op: 'NOT', conditions: [f] }), c)).toBe(true);
  });
});
