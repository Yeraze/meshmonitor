import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AutomationVariablesRepository } from '../../../db/repositories/automationVariables.js';
import { simulateAutomation } from './automationSimulator.js';
import { createTestDb } from '../../test-helpers/testDb.js';
import type { AutomationGraph } from '../../../types/automation.js';

describe('simulateAutomation', () => {
  let db: ReturnType<typeof createTestDb>['sqlite'];
  let varsRepo: AutomationVariablesRepository;

  beforeEach(() => {
    const t = createTestDb();
    db = t.sqlite;
    varsRepo = new AutomationVariablesRepository(t.db, 'sqlite');
  });
  afterEach(() => db.close());

  it('message → numeric condition (true) → tapback: resolved params, no IO', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: { textContains: 'ping' } },
        { id: 'c', type: 'condition.numeric', params: { field: 'hops', op: '==', value: '0' } },
        { id: 'a', type: 'action.tapback', params: { emoji: '👍' } },
      ],
      edges: [{ from: 't', to: 'c' }, { from: 'c', to: 'a', port: 'true' }],
    };
    const r = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'message', text: 'ping me', from: 111, hopStart: 3, hopLimit: 3, packetId: 42 },
    });
    expect(r.matched).toBe(true);
    expect(r.status).toBe('completed');
    expect(r.conditionResults['c']).toBe(true);
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0].type).toBe('action.tapback');
    expect((r.actions[0].resolvedParams as any).emoji).toBe('👍');
    expect((r.actions[0].resolvedParams as any).replyId).toBe(42); // reply to triggering packet
  });

  // #4340 Phase 2: the simulator has no lastFired map and never gates on
  // cooldownScope — a dry-run must always show the operator what WOULD happen,
  // regardless of the rule's real-world cooldown state. Pinned so nobody adds
  // cooldown modelling to the tester later without a deliberate decision.
  it('cooldownScope is a no-op in the simulator: the same subject fires on every dry-run', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: { textContains: 'ping', cooldownSeconds: 60, cooldownScope: 'node' } },
        { id: 'a', type: 'action.tapback', params: { emoji: '👍' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const opts = { graph, varsRepo, event: { kind: 'message' as const, text: 'ping', from: 111 }, now: 1_000_000 };
    const first = await simulateAutomation(opts);
    const second = await simulateAutomation(opts); // same subject, same `now` — still fires
    expect(first.matched).toBe(true);
    expect(first.actions).toHaveLength(1);
    expect(second.matched).toBe(true);
    expect(second.actions).toHaveLength(1);
  });

  it('false branch is not taken (condition routes correctly)', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 'c', type: 'condition.numeric', params: { field: 'hops', op: '==', value: '0' } },
        { id: 'a', type: 'action.tapback', params: { emoji: '👍' } },
      ],
      edges: [{ from: 't', to: 'c' }, { from: 'c', to: 'a', port: 'true' }],
    };
    const r = await simulateAutomation({ graph, varsRepo, event: { kind: 'message', text: 'hi', hopStart: 3, hopLimit: 1 } });
    expect(r.conditionResults['c']).toBe(false); // hops = 2
    expect(r.actions).toHaveLength(0);
  });

  it('trigger pre-filter miss → skipped with no evaluation', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: { textContains: 'ping' } },
        { id: 'a', type: 'action.tapback', params: { emoji: '👍' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const r = await simulateAutomation({ graph, varsRepo, event: { kind: 'message', text: 'hello' } });
    expect(r.matched).toBe(false);
    expect(r.status).toBe('skipped');
    expect(r.actions).toHaveLength(0);
  });

  it('node.* condition resolves from supplied node facts', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.telemetry', params: {} },
        { id: 'c', type: 'condition.numeric', params: { field: 'node.batteryLevel', op: '<', value: '20' } },
        { id: 'a', type: 'action.notify', params: { body: 'low battery' } },
      ],
      edges: [{ from: 't', to: 'c' }, { from: 'c', to: 'a', port: 'true' }],
    };
    const r = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'telemetry', nodeNum: 5, telemetryType: 'batteryLevel', value: 14 },
      node: { batteryLevel: 14 },
    });
    expect(r.conditionResults['c']).toBe(true);
    expect(r.actions[0].type).toBe('action.notify');
    expect((r.actions[0].resolvedParams as any).body).toBe('low battery');
  });

  it('records simulated variable writes WITHOUT persisting them', async () => {
    await varsRepo.createVariable({ name: 'welcomed', type: 'flag', scope: 'node' });
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 'f', type: 'flow.setVar', params: { variable: 'welcomed', op: 'flag' } },
      ],
      edges: [{ from: 't', to: 'f' }],
    };
    const r = await simulateAutomation({ graph, varsRepo, event: { kind: 'message', from: 111, text: 'hi' } });
    expect(r.variableWrites).toEqual([{ name: 'welcomed', op: 'flag' }]);
    // Nothing was persisted: the flag is still unset.
    const def = await varsRepo.getVariableByName('welcomed');
    const stored = await varsRepo.getEffectiveValue(def!.id, 'node:111', Date.now());
    expect(stored).toBeNull();
  });

  it('applies variable overrides and interpolates action text', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.telemetry', params: {} },
        { id: 'c', type: 'condition.numeric', params: { field: 'value', op: '>', value: '{{ var.threshold }}' } },
        { id: 'a', type: 'action.sendMessage', params: { text: 'value {{ trigger.value }} over limit' } },
      ],
      edges: [{ from: 't', to: 'c' }, { from: 'c', to: 'a', port: 'true' }],
    };
    const r = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'telemetry', nodeNum: 7, telemetryType: 'temperature', value: 30 },
      variables: { threshold: 25 },
    });
    expect(r.conditionResults['c']).toBe(true);
    expect((r.actions[0].resolvedParams as any).text).toBe('value 30 over limit');
  });

  it('system upgrade-available: prefilter + version fields', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.system', params: { event: 'upgrade-available' } },
        { id: 'a', type: 'action.notify', params: { body: '{{ trigger.latestVersion }}' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const hit = await simulateAutomation({ graph, varsRepo, event: { kind: 'system', event: 'upgrade-available', latestVersion: '9.9.9' } });
    expect(hit.matched).toBe(true);
    expect((hit.actions[0].resolvedParams as any).body).toBe('9.9.9');

    const miss = await simulateAutomation({ graph, varsRepo, event: { kind: 'system', event: 'bootup' } });
    expect(miss.matched).toBe(false);
  });

  it('schedule trigger dry-runs as matched (cron tick assumed)', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.schedule', params: { cron: '0 * * * *' } },
        { id: 'a', type: 'action.notify', params: { body: 'tick' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const r = await simulateAutomation({ graph, varsRepo, event: { kind: 'schedule' } });
    expect(r.matched).toBe(true);
    expect(r.status).toBe('completed');
    expect(r.actions).toHaveLength(1);
  });

  it('sourceFilter: the test panel can set the event source so the condition can pass', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 'c', type: 'condition.sourceFilter', params: { sourceIds: ['src-A'] } },
        { id: 'a', type: 'action.tapback', params: { emoji: '👍' } },
      ],
      edges: [{ from: 't', to: 'c' }, { from: 'c', to: 'a', port: 'true' }],
    };
    const pass = await simulateAutomation({ graph, varsRepo, event: { kind: 'message', text: 'hi', sourceId: 'src-A' } });
    expect(pass.conditionResults['c']).toBe(true);
    expect(pass.actions).toHaveLength(1);

    const fail = await simulateAutomation({ graph, varsRepo, event: { kind: 'message', text: 'hi', sourceId: 'other' } });
    expect(fail.conditionResults['c']).toBe(false);
  });

  // ── action.tapback emojiMode=hopCount (#4340) ───────────────────────────
  it("tapback emojiMode 'hopCount': dry-run resolves the derived emoji, no IO", async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 'a', type: 'action.tapback', params: { emojiMode: 'hopCount' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const r = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'message', text: 'ping', from: 111, hopStart: 3, hopLimit: 0, packetId: 1 },
    });
    expect(r.status).toBe('completed');
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0].type).toBe('action.tapback');
    expect((r.actions[0].resolvedParams as any).emoji).toBe('3️⃣');
  });

  it("tapback emojiMode 'hopCount' with no hop fields: the recorded skip surfaces as the action's resolved params", async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 'a', type: 'action.tapback', params: { emojiMode: 'hopCount' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const r = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'message', text: 'ping', from: 111 }, // no hopStart/hopLimit
    });
    expect(r.status).toBe('completed');
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0].ok).toBe(true); // a recorded skip is not an execution failure
    expect(r.actions[0].resolvedParams).toMatchObject({ skipped: true, reason: expect.stringMatching(/no hop count/) });
  });

  // #4340 Phase 3, WP3: drift guard. automationSimulator.ts (the SOURCE file) is
  // NOT edited for this feature — recordingDeps().sendMessage already spreads
  // its received argument object (`{ action: 'sendMessage', ...a }`), so a new
  // ActionDeps.sendMessage field reaches the dry-run for free. This test pins
  // that so a future refactor of recordingDeps can't silently drop it.
  it('maxAttempts (#4340 Phase 3): dry-run surfaces it via the recordingDeps spread with no simulator source change', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 'a', type: 'action.sendMessage', params: { text: 'pong', to: '{{ trigger.from }}', maxAttempts: 2 } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const r = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'message', text: 'ping', from: 111, packetId: 1 },
    });
    expect(r.status).toBe('completed');
    expect(r.actions).toHaveLength(1);
    expect((r.actions[0].resolvedParams as any).maxAttempts).toBe(2);
    // Dry-run performs no real send: the recorded result carries no queue
    // artifact (messageId/queued) — proof no messageQueue was reached.
    expect((r.actions[0].resolvedParams as any).queued).toBeUndefined();
    expect((r.actions[0].resolvedParams as any).messageId).toBeUndefined();
  });

  it('senderName (#6341 P4): plannedParts uses the smaller raw cap', async () => {
    const run = async (params: Record<string, unknown>) => {
      const graph: AutomationGraph = {
        version: 1,
        nodes: [
          { id: 't', type: 'trigger.message', params: {} },
          { id: 'a', type: 'action.sendMessage', params: { text: 'x'.repeat(240), channel: 1, splitLongMessages: true, ...params } },
        ],
        edges: [{ from: 't', to: 'a' }],
      };
      const r = await simulateAutomation({ graph, varsRepo, event: { kind: 'message', text: 'ping', from: 111, packetId: 1 } });
      return (r.actions[0].resolvedParams as any).plannedParts;
    };
    expect(await run({})).toBe(2);
    expect(await run({ senderName: 'N'.repeat(31) })).toBe(3); // raw cap 122 < 127
  });

  describe('setAutomationEnabled (#5445)', () => {
    const graph = (params: Record<string, unknown>): AutomationGraph => ({
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 's', type: 'action.setAutomationEnabled', params },
        { id: 'n', type: 'action.notify', params: { body: 'after' } },
      ],
      edges: [{ from: 't', to: 's' }, { from: 's', to: 'n' }],
    });
    const rows: Record<string, { id: string; name: string; enabled: boolean }> = {
      b: { id: 'b', name: 'Rule B', enabled: true },
      self: { id: 'self', name: 'Me', enabled: true },
    };
    const lookupAutomation = async (id: string) => (rows[id] ? { ...rows[id] } : null);

    it('reports what would change without writing', async () => {
      const r = await simulateAutomation({
        graph: graph({ automationId: 'b', mode: 'toggle' }), varsRepo, lookupAutomation,
        event: { kind: 'message', text: 'hi' },
      });
      expect(r.actions[0]).toMatchObject({
        type: 'action.setAutomationEnabled', ok: true,
        resolvedParams: { automationId: 'b', name: 'Rule B', mode: 'toggle', enabled: false, previous: true },
      });
      expect(rows.b.enabled).toBe(true); // untouched
    });

    it('an unknown id fails the dry-run step', async () => {
      const r = await simulateAutomation({
        graph: graph({ automationId: 'zzz', enabled: false }), varsRepo, lookupAutomation,
        event: { kind: 'message', text: 'hi' },
      });
      expect(r.status).toBe('failed');
      expect(r.actions[0].error).toMatch(/no automation with id "zzz"/);
    });

    it('a self-disable stops the dry run like a real one', async () => {
      const r = await simulateAutomation({
        graph: graph({ automationId: 'self', enabled: false }), varsRepo, lookupAutomation, automationId: 'self',
        event: { kind: 'message', text: 'hi' },
      });
      expect(r.actions.map((a) => a.nodeId)).toEqual(['s']);
      expect(r.steps.at(-1)?.outcome).toBe('run:halted');
    });
  });

  it('runScript: dry-run records the action without spawning a process', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.message', params: {} },
        { id: 'a', type: 'action.runScript', params: { scriptPath: 'foo.sh' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const r = await simulateAutomation({ graph, varsRepo, event: { kind: 'message', text: 'hi' } });
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0].type).toBe('action.runScript');
    expect((r.actions[0].resolvedParams as any).scriptPath).toBe('foo.sh');
  });

  it('leftHome: dry-run matches only when watched node is beyond threshold', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.leftHome', params: { nodeNums: [7], thresholdMeters: 100 } },
        { id: 'a', type: 'action.notify', params: { body: '{{ node.longName }} {{ trigger.distanceMeters }}' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };

    const beyond = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'leftHome', nodeNum: 7, distanceMeters: 250 },
      node: { longName: 'Roof' },
    });
    expect(beyond.matched).toBe(true);
    expect(beyond.actions).toHaveLength(1);
    expect(beyond.fields.distanceMeters).toBe(250);
    expect(beyond.fields.thresholdMeters).toBe(100);
    expect(beyond.fields.distanceSource).toBe('distance');

    const within = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'leftHome', nodeNum: 7, distanceMeters: 50 },
    });
    expect(within.matched).toBe(false);
    expect(within.actions).toHaveLength(0);

    const wrongNode = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'leftHome', nodeNum: 99, distanceMeters: 999 },
    });
    expect(wrongNode.matched).toBe(false);

    // No distance and incomplete coords → 0 m / still at home.
    const atHome = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'leftHome', nodeNum: 7 },
      node: { latitude: 1, longitude: 2 },
    });
    expect(atHome.matched).toBe(false);
    expect(atHome.fields.distanceMeters).toBe(0);
    expect(atHome.fields.distanceSource).toBe('none');
  });

  it('leftHome: always uses automation threshold; coordinates beat distance', async () => {
    const graph: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.leftHome', params: { nodeNums: [7], thresholdMeters: 500 } },
        { id: 'a', type: 'action.notify', params: { body: 'x' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };

    // Event thresholdMeters must be ignored — automation says 500.
    const ignoreEvThr = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'leftHome', nodeNum: 7, distanceMeters: 250, thresholdMeters: 10 },
    });
    expect(ignoreEvThr.matched).toBe(false);
    expect(ignoreEvThr.fields.thresholdMeters).toBe(500);

    // Same home/current → ~0 m even if distanceMeters claims 9999.
    const coordsWin = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'leftHome', nodeNum: 7, distanceMeters: 9999, homeLat: 48.0, homeLon: 16.0 },
      node: { latitude: 48.0, longitude: 16.0 },
    });
    expect(coordsWin.matched).toBe(false);
    expect(coordsWin.fields.distanceSource).toBe('coordinates');
    expect(Number(coordsWin.fields.distanceMeters)).toBeLessThan(1);

    // Far coordinates → fire against automation threshold 500.
    const far = await simulateAutomation({
      graph, varsRepo,
      event: { kind: 'leftHome', nodeNum: 7, distanceMeters: 1, homeLat: 48.0, homeLon: 16.0 },
      node: { latitude: 48.1, longitude: 16.0 }, // ~11 km north
    });
    expect(far.matched).toBe(true);
    expect(far.fields.distanceSource).toBe('coordinates');
    expect(Number(far.fields.distanceMeters)).toBeGreaterThan(500);
  });

  it('becameMobile: empty watch list does not match (same as live)', async () => {
    const empty: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.becameMobile', params: { nodeNums: [] } },
        { id: 'a', type: 'action.notify', params: { body: 'x' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const miss = await simulateAutomation({
      graph: empty, varsRepo,
      event: { kind: 'becameMobile', nodeNum: 1 },
    });
    expect(miss.matched).toBe(false);

    const watched: AutomationGraph = {
      version: 1,
      nodes: [
        { id: 't', type: 'trigger.becameMobile', params: { nodeNums: [1] } },
        { id: 'a', type: 'action.notify', params: { body: 'x' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    };
    const hit = await simulateAutomation({
      graph: watched, varsRepo,
      event: { kind: 'becameMobile', nodeNum: 1 },
    });
    expect(hit.matched).toBe(true);
  });

  describe('flow.setVar error reporting', () => {
    const setVarGraph = (
      params: Record<string, unknown>,
      trigger: AutomationGraph['nodes'][number] = { id: 't', type: 'trigger.schedule', params: { cron: '0 * * * *' } },
    ): AutomationGraph => ({
      version: 1,
      nodes: [
        trigger,
        { id: 'sv', type: 'flow.setVar', params },
      ],
      edges: [{ from: 't', to: 'sv' }],
    });

    it('reports setVar:error and records no write for clear, flag, and increment on invalid targets', async () => {
      await varsRepo.createVariable({ name: 'roFlag', type: 'flag', scope: 'global', readonly: true });
      await varsRepo.createVariable({ name: 'roNum', type: 'integer', scope: 'global', readonly: true });
      await varsRepo.createVariable({ name: 'nodeFlag', type: 'flag', scope: 'node' });
      await varsRepo.createVariable({ name: 'nodeNum', type: 'integer', scope: 'node' });
      await varsRepo.createVariable({ name: 'label', type: 'string', scope: 'global' });

      const cases: Array<{ name: string; params: Record<string, unknown>; match: RegExp }> = [
        { name: 'clear-unknown', params: { variable: 'missing', op: 'clear' }, match: /unknown variable/ },
        { name: 'flag-unknown', params: { variable: 'missing', op: 'flag' }, match: /unknown variable/ },
        { name: 'inc-unknown', params: { variable: 'missing', op: 'increment', value: 1 }, match: /unknown variable/ },
        { name: 'clear-readonly', params: { variable: 'roFlag', op: 'clear' }, match: /readonly/ },
        { name: 'flag-readonly', params: { variable: 'roFlag', op: 'flag' }, match: /readonly/ },
        { name: 'inc-readonly', params: { variable: 'roNum', op: 'increment', value: 1 }, match: /readonly/ },
        { name: 'clear-scope', params: { variable: 'nodeFlag', op: 'clear' }, match: /missing scope context/ },
        { name: 'flag-scope', params: { variable: 'nodeFlag', op: 'flag' }, match: /missing scope context/ },
        { name: 'inc-scope', params: { variable: 'nodeNum', op: 'increment', value: 1 }, match: /missing scope context/ },
        { name: 'inc-non-numeric', params: { variable: 'label', op: 'increment', value: 1 }, match: /cannot increment a string variable/ },
      ];

      for (const c of cases) {
        const r = await simulateAutomation({
          graph: setVarGraph(c.params),
          varsRepo,
          event: { kind: 'schedule' },
        });
        const step = r.steps.find((s) => s.nodeId === 'sv');
        expect(step?.outcome, c.name).toBe('setVar:error');
        expect(step?.error, c.name).toMatch(c.match);
        expect(r.variableWrites, c.name).toEqual([]);
      }
    });

    it('succeeds when clearing an existing unset flag', async () => {
      await varsRepo.createVariable({ name: 'unsetFlag', type: 'flag', scope: 'global' });
      const r = await simulateAutomation({
        graph: setVarGraph({ variable: 'unsetFlag', op: 'clear' }),
        varsRepo,
        event: { kind: 'schedule' },
      });
      expect(r.steps.find((s) => s.nodeId === 'sv')?.outcome).toBe('setVar:ok');
      expect(r.variableWrites).toEqual([{ name: 'unsetFlag', op: 'clear' }]);
    });
  });
});
