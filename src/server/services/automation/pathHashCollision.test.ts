/**
 * trigger.pathHashCollision / pathHashCollisionCleared (#6803): width matching
 * (incl. "source's width"), detected vs cleared routing, tokens, sourceFilter,
 * bus routing, and graph validation.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { AutomationsRepository } from '../../../db/repositories/automations.js';
import { AutomationVariablesRepository } from '../../../db/repositories/automationVariables.js';
import { VariableResolver } from './variableResolver.js';
import { AutomationEngineService } from './automationEngineService.js';
import { routeEventToEngine } from './automationEngineSingleton.js';
import type { ActionDeps } from './actionExecutor.js';
import type { NodeDataProvider } from './engineContext.js';
import type { AutomationGraph } from '../../../types/automation.js';
import { validateAutomationGraph } from '../../../types/automation.js';
import type { PathHashCollisionData } from '../dataEventEmitter.js';
import * as schema from '../../../db/schema/index.js';
import { createTestDb } from '../../test-helpers/testDb.js';
import { automationTraceBus } from './automationTraceBus.js';

const KEY_A = 'ab' + '11'.repeat(31);
const KEY_B = 'ab' + '22'.repeat(31);

function recorder() {
  const calls: Array<{ fn: string; args: any }> = [];
  const mk = (fn: string, ret: unknown) => async (a: unknown) => { calls.push({ fn, args: a }); return ret as never; };
  const deps = {
    sendMessage: mk('sendMessage', 1), sendTapback: mk('sendTapback', 2), manageNode: mk('manageNode', 3),
    notify: mk('notify', 4), requestData: mk('requestData', 5), rebootDevice: mk('rebootDevice', 6),
    runScript: mk('runScript', { success: true, stdout: '' }),
  } as unknown as ActionDeps;
  return { calls, deps };
}

const BODY = '{{ trigger.hash }}|{{ trigger.width }}|{{ trigger.nodeNames }}|{{ trigger.nodeKeys }}|{{ trigger.count }}|{{ trigger.sourceId }}';

const graph = (type: 'trigger.pathHashCollision' | 'trigger.pathHashCollisionCleared', width?: string | number): AutomationGraph => ({
  version: 1,
  nodes: [
    { id: 't', type, params: width === undefined ? {} : { width } },
    { id: 'n', type: 'action.notify', params: { title: 'c', body: BODY } },
  ],
  edges: [{ from: 't', to: 'n' }],
});

const event = (over: Partial<PathHashCollisionData> = {}): PathHashCollisionData => ({
  kind: 'detected',
  width: 1,
  sourceWidth: 1,
  hash: 'ab',
  nodes: [{ publicKey: KEY_A, name: 'Hilltop' }, { publicKey: KEY_B, name: null }],
  ...over,
});

describe('trigger.pathHashCollision engine (#6803)', () => {
  let db: ReturnType<typeof createTestDb>['sqlite'];
  let drizzleDb: BetterSQLite3Database<typeof schema>;
  let autos: AutomationsRepository;
  let resolver: VariableResolver;

  beforeEach(() => {
    const t = createTestDb();
    db = t.sqlite;
    drizzleDb = t.db;
    autos = new AutomationsRepository(drizzleDb, 'sqlite');
    resolver = new VariableResolver(new AutomationVariablesRepository(drizzleDb, 'sqlite'));
  });
  afterEach(() => { db.close(); automationTraceBus.reset(); automationTraceBus.setSink(null); });

  const data: NodeDataProvider = {
    getNode: async () => null,
    getTelemetry: async () => null,
    getSelfPublicKey: async () => null,
  } as NodeDataProvider;
  const engineWith = (deps: ActionDeps) =>
    new AutomationEngineService({ automationsRepo: autos, varResolver: resolver, deps, data, now: () => 1_000 });
  const create = (name: string, g: AutomationGraph) => autos.createAutomation({ name, enabled: true, config: JSON.stringify(g) });

  it('fires detected with tokens; a nameless node falls back to its short key', async () => {
    const { calls, deps } = recorder();
    await create('c', graph('trigger.pathHashCollision'));
    const engine = engineWith(deps);
    await engine.load();
    expect(await engine.onPathHashCollision(event(), 'src')).toBe(1);
    expect(calls[0].args.body).toBe(`ab|1|Hilltop, ${KEY_B.slice(0, 8)}|${KEY_A}, ${KEY_B}|2|src`);
  });

  it('detected and cleared go to their own trigger only', async () => {
    const { calls, deps } = recorder();
    await create('det', graph('trigger.pathHashCollision'));
    await create('clr', graph('trigger.pathHashCollisionCleared'));
    const engine = engineWith(deps);
    await engine.load();
    expect(await engine.onPathHashCollision(event({ kind: 'cleared' }), 'src')).toBe(1);
    expect(await engine.onPathHashCollision(event({ kind: 'detected' }), 'src')).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it("matches the rule's width; blank and 'source' follow the source's width", async () => {
    const { calls, deps } = recorder();
    await create('blank', graph('trigger.pathHashCollision'));
    await create('source', graph('trigger.pathHashCollision', 'source'));
    await create('two', graph('trigger.pathHashCollision', '2'));
    await create('three', graph('trigger.pathHashCollision', 3));
    const engine = engineWith(deps);
    await engine.load();
    // source width 1, collision at 1: blank + source
    expect(await engine.onPathHashCollision(event({ width: 1, sourceWidth: 1 }), 'src')).toBe(2);
    // source width 2, collision at 2: blank + source + two
    expect(await engine.onPathHashCollision(event({ width: 2, sourceWidth: 2, hash: 'ab11' }), 'src')).toBe(3);
    // source width 1, collision at 3: three only
    expect(await engine.onPathHashCollision(event({ width: 3, sourceWidth: 1, hash: 'ab1111' }), 'src')).toBe(1);
    expect(calls).toHaveLength(6);
  });

  it('condition.sourceFilter scopes it to a source', async () => {
    const { calls, deps } = recorder();
    const g = graph('trigger.pathHashCollision');
    g.nodes.splice(1, 0, { id: 'c', type: 'condition.sourceFilter', params: { sourceIds: ['src-a'] } } as never);
    g.edges = [{ from: 't', to: 'c' }, { from: 'c', to: 'n' }];
    await create('scoped', g);
    const engine = engineWith(deps);
    await engine.load();
    await engine.onPathHashCollision(event(), 'src-b');
    expect(calls).toHaveLength(0);
    await engine.onPathHashCollision(event(), 'src-a');
    expect(calls).toHaveLength(1);
  });

  it('routes the bus event to the engine', async () => {
    const { calls, deps } = recorder();
    await create('c', graph('trigger.pathHashCollision'));
    const engine = engineWith(deps);
    await engine.load();
    await routeEventToEngine(engine, { type: 'meshcore:path_hash_collision', data: event(), timestamp: 1, sourceId: 'src' });
    expect(calls).toHaveLength(1);
  });

  it('validates width: blank / source / 1 / 2 / 3 only', () => {
    for (const ok of [undefined, '', 'source', 1, 2, 3, '1', '2', '3']) {
      expect(validateAutomationGraph(graph('trigger.pathHashCollision', ok as string)).valid).toBe(true);
      expect(validateAutomationGraph(graph('trigger.pathHashCollisionCleared', ok as string)).valid).toBe(true);
    }
    for (const bad of [0, 4, 'abc', 1.5]) {
      expect(validateAutomationGraph(graph('trigger.pathHashCollision', bad as number)).valid).toBe(false);
    }
  });
});
