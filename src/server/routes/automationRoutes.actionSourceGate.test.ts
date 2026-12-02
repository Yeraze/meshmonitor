/**
 * Per-source gate for actions that act on a source (#6650, N26/N37).
 *
 * Automations are global and run as the system, so a user holding only the
 * global `automations:write` grant must not be able to save, import, duplicate
 * or run-now a rule that sends messages, manages nodes or reboots a device on
 * a source where they lack the matching per-source grant. A step with no
 * target source acts on the triggering event's source (any source), so it
 * needs the grant on every source. Admins pass.
 *
 * Also covers N37: a non-admin `automations:read` holder sees a run's trigger
 * event only with `messages` read on the run's source.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

vi.mock('../services/automation/automationEngineSingleton.js', () => ({
  getAutomationEngine: vi.fn(),
  reloadAutomations: vi.fn().mockResolvedValue(undefined),
}));

import automationRouter from './automationRoutes.js';
import databaseService from '../../services/database.js';
import { getAutomationEngine } from '../services/automation/automationEngineSingleton.js';
import { TRACE_SCHEDULE_MIN_INTERVAL_MINUTES } from '../../types/tracePathSchedule.js';

const mockedGetEngine = getAutomationEngine as unknown as ReturnType<typeof vi.fn>;

function graph(action: { type: string; params: Record<string, unknown> }) {
  return {
    version: 1,
    nodes: [
      { id: 't', type: 'trigger.message', params: {} },
      { id: 'a', ...action },
    ],
    edges: [{ from: 't', to: 'a' }],
  };
}

const send = (params: Record<string, unknown>) => graph({ type: 'action.sendMessage', params: { text: 'hi', ...params } });
const manage = (params: Record<string, unknown>) => graph({ type: 'action.nodeManage', params: { op: 'delete', nodeNum: 1234, ...params } });
const reboot = (params: Record<string, unknown>) => graph({ type: 'action.deviceReboot', params: { seconds: 5, ...params } });
const tapback = (params: Record<string, unknown>) => graph({ type: 'action.tapback', params: { emoji: '👍', ...params } });
const request = (params: Record<string, unknown>) => graph({ type: 'action.requestData', params: { to: '1234', ...params } });
const tracePaths = (params: Record<string, unknown>) => graph({
  type: 'action.tracePathSchedule',
  params: { paths: [{ publicKey: 'ab'.repeat(32), intervalMinutes: TRACE_SCHEDULE_MIN_INTERVAL_MINUTES }], ...params },
});
const waypoint = (params: Record<string, unknown>) => graph({
  type: 'action.broadcastWaypoint',
  params: { waypointKey: 'k', latitude: 1, longitude: 2, name: 'wp', ...params },
});

describe('automation per-source action gate (#6650)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/api/automations', automationRouter) });
  });

  afterEach(async () => {
    await harness.cleanup();
    vi.clearAllMocks();
  });

  /** automations:write (global) plus `resource` write on the given sources. */
  const writer = async (resource: string | null, ...sources: string[]) => {
    await harness.grant(harness.limited.id, 'automations', 'write');
    if (resource) for (const s of sources) await harness.grant(harness.limited.id, resource, 'write', s);
    return harness.loginAs(harness.limited);
  };

  const allSourceIds = async () => (await databaseService.sources.getAllSources()).map((s) => s.id);

  describe('save (create)', () => {
    it('sendMessage to an explicit source is refused without messages write there', async () => {
      const agent = await writer(null);
      const before = (await databaseService.automations.listAutomations()).length;
      const res = await agent.post('/api/automations').send({ name: 'x', config: send({ sourceIds: [harness.sourceA] }) });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ success: false, code: 'ACTION_SOURCE_FORBIDDEN' });
      expect(res.body.denied).toEqual([{ nodeId: 'a', resource: 'messages', sourceId: harness.sourceA }]);
      expect(await databaseService.automations.listAutomations()).toHaveLength(before);
    });

    it('sendMessage to an explicit source is allowed with messages write there', async () => {
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.post('/api/automations').send({ name: 'x', config: send({ sourceIds: [harness.sourceA] }) });
      expect(res.status).toBe(201);
    });

    it('a grant on one source does not cover another', async () => {
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.post('/api/automations')
        .send({ name: 'x', config: send({ sourceIds: [harness.sourceA, harness.sourceB] }) });
      expect(res.status).toBe(403);
      expect(res.body.denied).toEqual([{ nodeId: 'a', resource: 'messages', sourceId: harness.sourceB }]);
    });

    it('a step with no target source needs the grant on every source', async () => {
      const partial = await writer('messages', harness.sourceA);
      const refused = await partial.post('/api/automations').send({ name: 'x', config: send({}) });
      expect(refused.status).toBe(403);
      expect(refused.body.denied.map((d: { sourceId: string }) => d.sourceId)).toContain(harness.sourceB);

      for (const s of await allSourceIds()) {
        if (s !== harness.sourceA) await harness.grant(harness.limited.id, 'messages', 'write', s);
      }
      const full = await harness.loginAs(harness.limited);
      const ok = await full.post('/api/automations').send({ name: 'x', config: send({}) });
      expect(ok.status).toBe(201);
    });

    it('a schedule rule step with no target source reaches no source, so needs no grant', async () => {
      const agent = await writer(null);
      const config = {
        version: 1,
        nodes: [
          { id: 't', type: 'trigger.schedule', params: { cron: '0 22 * * *' } },
          { id: 'a', type: 'action.sendMessage', params: { text: 'hi' } },
        ],
        edges: [{ from: 't', to: 'a' }],
      };
      const res = await agent.post('/api/automations').send({ name: 'x', config });
      expect(res.status).toBe(201);
      // …but a schedule step that names a source is still checked.
      config.nodes[1] = { id: 'a', type: 'action.sendMessage', params: { text: 'hi', sourceIds: [harness.sourceA] } as never };
      const refused = await agent.post('/api/automations').send({ name: 'x', config });
      expect(refused.status).toBe(403);
    });

    it('nodeManage needs nodes write on its source', async () => {
      const wrong = await writer('messages', harness.sourceA);
      const refused = await wrong.post('/api/automations').send({ name: 'x', config: manage({ sourceId: harness.sourceA }) });
      expect(refused.status).toBe(403);
      expect(refused.body.denied).toEqual([{ nodeId: 'a', resource: 'nodes', sourceId: harness.sourceA }]);

      await harness.grant(harness.limited.id, 'nodes', 'write', harness.sourceA);
      const ok = await (await harness.loginAs(harness.limited))
        .post('/api/automations').send({ name: 'x', config: manage({ sourceId: harness.sourceA }) });
      expect(ok.status).toBe(201);
    });

    it('a local deviceReboot needs configuration write; a remote one needs remote_admin write', async () => {
      const agent = await writer('configuration', harness.sourceA);
      const local = await agent.post('/api/automations').send({ name: 'x', config: reboot({ sourceIds: [harness.sourceA] }) });
      expect(local.status).toBe(201);

      const remote = await agent.post('/api/automations')
        .send({ name: 'x', config: reboot({ sourceIds: [harness.sourceA], targetNodeNum: 4242 }) });
      expect(remote.status).toBe(403);
      expect(remote.body.denied).toEqual([{ nodeId: 'a', resource: 'remote_admin', sourceId: harness.sourceA }]);
    });

    it('tapback needs messages write on its source', async () => {
      const wrong = await writer('nodes', harness.sourceA);
      const refused = await wrong.post('/api/automations').send({ name: 'x', config: tapback({ sourceIds: [harness.sourceA] }) });
      expect(refused.status).toBe(403);
      expect(refused.body.denied).toEqual([{ nodeId: 'a', resource: 'messages', sourceId: harness.sourceA }]);

      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      const ok = await (await harness.loginAs(harness.limited))
        .post('/api/automations').send({ name: 'x', config: tapback({ sourceIds: [harness.sourceA] }) });
      expect(ok.status).toBe(201);
    });

    it('a tapback with no target source needs messages write on every source', async () => {
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.post('/api/automations').send({ name: 'x', config: tapback({}) });
      expect(res.status).toBe(403);
      expect(res.body.denied.map((d: { sourceId: string }) => d.sourceId)).toContain(harness.sourceB);
    });

    it('requestData takes the grant its manual route takes, per op', async () => {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{}, 'messages'], // absent op = telemetry
        [{ op: 'telemetry' }, 'messages'],
        [{ op: 'position' }, 'messages'],
        [{ op: 'nodeinfo' }, 'messages'],
        [{ op: 'traceroute' }, 'traceroute'],
        [{ op: 'neighbors' }, 'traceroute'],
        [{ op: 'advert' }, 'connection'],
      ];
      const agent = await writer(null);
      for (const [params, resource] of cases) {
        const res = await agent.post('/api/automations')
          .send({ name: 'x', config: request({ ...params, sourceIds: [harness.sourceA] }) });
        expect(res.status, JSON.stringify(params)).toBe(403);
        expect(res.body.denied).toEqual([{ nodeId: 'a', resource, sourceId: harness.sourceA }]);
      }

      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      const ok = await (await harness.loginAs(harness.limited))
        .post('/api/automations').send({ name: 'x', config: request({ op: 'position', sourceIds: [harness.sourceA] }) });
      expect(ok.status).toBe(201);
    });

    it('tracePathSchedule needs traceroute write on its source', async () => {
      const agent = await writer('messages', harness.sourceA);
      const refused = await agent.post('/api/automations').send({ name: 'x', config: tracePaths({ sourceIds: [harness.sourceA] }) });
      expect(refused.status).toBe(403);
      expect(refused.body.denied).toEqual([{ nodeId: 'a', resource: 'traceroute', sourceId: harness.sourceA }]);

      await harness.grant(harness.limited.id, 'traceroute', 'write', harness.sourceA);
      const ok = await (await harness.loginAs(harness.limited))
        .post('/api/automations').send({ name: 'x', config: tracePaths({ sourceIds: [harness.sourceA] }) });
      expect(ok.status).toBe(201);
    });

    it('broadcastWaypoint needs waypoints write on its source; a templated source needs it everywhere', async () => {
      const agent = await writer('messages', harness.sourceA);
      const refused = await agent.post('/api/automations').send({ name: 'x', config: waypoint({ sourceId: harness.sourceA }) });
      expect(refused.status).toBe(403);
      expect(refused.body.denied).toEqual([{ nodeId: 'a', resource: 'waypoints', sourceId: harness.sourceA }]);

      await harness.grant(harness.limited.id, 'waypoints', 'write', harness.sourceA);
      const granted = await harness.loginAs(harness.limited);
      const ok = await granted.post('/api/automations').send({ name: 'x', config: waypoint({ sourceId: harness.sourceA }) });
      expect(ok.status).toBe(201);

      const templated = await granted.post('/api/automations')
        .send({ name: 'x', config: waypoint({ sourceId: '{{ var.wpSource }}' }) });
      expect(templated.status).toBe(403);
      expect(templated.body.denied.map((d: { sourceId: string }) => d.sourceId)).toContain(harness.sourceB);
    });

    it('admins pass', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.post('/api/automations').send({ name: 'x', config: send({}) });
      expect(res.status).toBe(201);
    });

    it('actions that act on no source are unaffected', async () => {
      const agent = await writer(null);
      const res = await agent.post('/api/automations')
        .send({ name: 'x', config: graph({ type: 'action.notify', params: { body: 'b' } }) });
      expect(res.status).toBe(201);
    });
  });

  describe('update, import, duplicate, enable, run-now', () => {
    const seed = async () => databaseService.automations.createAutomation({
      name: 'seeded', enabled: false, config: JSON.stringify(send({ sourceIds: [harness.sourceB] })), createdByUserId: null,
    });

    it('update with a new config is refused', async () => {
      const a = await databaseService.automations.createAutomation({
        name: 'n', enabled: false, config: JSON.stringify(graph({ type: 'action.notify', params: { body: 'b' } })), createdByUserId: null,
      });
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.put(`/api/automations/${a.id}`).send({ config: send({ sourceIds: [harness.sourceB] }) });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ACTION_SOURCE_FORBIDDEN');
    });

    it('import is refused', async () => {
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.post('/api/automations/import').send({ name: 'x', config: send({ sourceIds: [harness.sourceB] }) });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ACTION_SOURCE_FORBIDDEN');
    });

    it('duplicate of a stored rule is refused', async () => {
      const a = await seed();
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.post(`/api/automations/${a.id}/duplicate`).send({});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ACTION_SOURCE_FORBIDDEN');
    });

    it('enable of a stored rule is refused', async () => {
      const a = await seed();
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.post(`/api/automations/${a.id}/enable`).send({});
      expect(res.status).toBe(403);
      expect((await databaseService.automations.getAutomation(a.id))?.enabled).toBeFalsy();
    });

    it('run-now of a stored rule is refused and the engine is not called', async () => {
      const runNow = vi.fn().mockResolvedValue({ ran: true, status: 'completed', actions: [], steps: [] });
      mockedGetEngine.mockReturnValue({ runNow });
      const a = await seed();
      const agent = await writer('messages', harness.sourceA);
      const res = await agent.post(`/api/automations/${a.id}/run-now`).send({});
      expect(res.status).toBe(403);
      expect(runNow).not.toHaveBeenCalled();

      await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceB);
      const ok = await (await harness.loginAs(harness.limited)).post(`/api/automations/${a.id}/run-now`).send({});
      expect(ok.status).toBe(200);
      expect(runNow).toHaveBeenCalledWith(a.id);
    });
  });

  describe('run log (N37)', () => {
    it('hides the trigger event of a run from a source the viewer cannot read messages on', async () => {
      const a = await databaseService.automations.createAutomation({
        name: 'n', enabled: false, config: JSON.stringify(graph({ type: 'action.notify', params: { body: 'b' } })), createdByUserId: null,
      });
      const event = JSON.stringify({ text: 'secret text' });
      await databaseService.automations.createRun({ automationId: a.id, sourceId: harness.sourceA, status: 'completed', triggerEvent: event, log: '[]' });
      await databaseService.automations.createRun({ automationId: a.id, sourceId: harness.sourceB, status: 'completed', triggerEvent: event, log: '[]' });

      await harness.grant(harness.limited.id, 'automations', 'read');
      await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/automations/${a.id}/runs`);
      expect(res.status).toBe(200);
      const bySource = Object.fromEntries(res.body.map((r: { sourceId: string }) => [r.sourceId, r]));
      expect(bySource[harness.sourceA].triggerEvent).toBe(event);
      expect(bySource[harness.sourceB].triggerEvent).toBeNull();
      expect(bySource[harness.sourceB].redacted).toBe(true);

      const admin = await harness.loginAs(harness.admin);
      const all = await admin.get(`/api/automations/${a.id}/runs`);
      expect(all.body.every((r: { triggerEvent: string }) => r.triggerEvent === event)).toBe(true);
    });
  });
});
