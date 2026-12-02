/**
 * Read gate for action.aiSummarize (follow-up to #6650).
 *
 * The step reads channel messages and hands the summary to Notify / Send a
 * message, and automations run as the system. A user with only the global
 * `automations:write` grant must not be able to save, import, duplicate,
 * enable or run-now a rule that summarizes a channel or source they cannot
 * read. Admins pass.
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

const mockedGetEngine = getAutomationEngine as unknown as ReturnType<typeof vi.fn>;

const MC_SOURCE = 'rt-summarize-meshcore';
const MQTT_SOURCE = 'rt-summarize-mqtt';

function summarize(sourceIds: string[], channels: Array<{ name: string; protocol?: string }>) {
  return {
    version: 1,
    nodes: [
      { id: 't', type: 'trigger.schedule', params: { cron: '0 8 * * *' } },
      { id: 'a', type: 'action.aiSummarize', params: { sourceIds, channels, outputName: 'summary', window: 'hours', lookbackHours: 24 } },
      { id: 'n', type: 'action.notify', params: { title: 'Digest', body: '{{ steps.summary.output }}' } },
    ],
    edges: [{ from: 't', to: 'a' }, { from: 'a', to: 'n' }],
  };
}

describe('action.aiSummarize read gate (follow-up to #6650)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/api/automations', automationRouter) });
    for (const sid of [harness.sourceA, harness.sourceB]) {
      await databaseService.channels.upsertChannel({ id: 0, name: 'Primary', role: 1 }, sid);
      await databaseService.channels.upsertChannel({ id: 1, name: 'Ops', role: 2 }, sid);
      await databaseService.channels.upsertChannel({ id: 2, name: 'Secret', role: 2 }, sid);
    }
  });

  afterEach(async () => {
    await databaseService.sources.deleteSource(MC_SOURCE).catch(() => {});
    await databaseService.sources.deleteSource(MQTT_SOURCE).catch(() => {});
    await harness.cleanup();
    vi.clearAllMocks();
  });

  /** automations:write plus channel_0 + channel_1 read on source A only. */
  const opsReader = async () => {
    await harness.grant(harness.limited.id, 'automations', 'write');
    await harness.grant(harness.limited.id, 'channel_0', 'read', harness.sourceA);
    await harness.grant(harness.limited.id, 'channel_1', 'read', harness.sourceA);
    return harness.loginAs(harness.limited);
  };

  it('allows summarizing a channel the user can read', async () => {
    const agent = await opsReader();
    const res = await agent.post('/api/automations').send({ name: 'x', config: summarize([harness.sourceA], [{ name: 'Ops' }]) });
    expect(res.status).toBe(201);
  });

  it('refuses another channel on the same source', async () => {
    const agent = await opsReader();
    const before = (await databaseService.automations.listAutomations()).length;
    const res = await agent.post('/api/automations').send({ name: 'x', config: summarize([harness.sourceA], [{ name: 'secret' }]) });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ success: false, code: 'SUMMARIZE_CHANNEL_FORBIDDEN' });
    expect(res.body.denied).toEqual([{ nodeId: 'a', sourceId: harness.sourceA, channel: 2 }]);
    expect(await databaseService.automations.listAutomations()).toHaveLength(before);
  });

  it('refuses the same channel on another source, and allows it once granted', async () => {
    const agent = await opsReader();
    const refused = await agent.post('/api/automations').send({ name: 'x', config: summarize([harness.sourceA, harness.sourceB], [{ name: 'Ops' }]) });
    expect(refused.status).toBe(403);
    expect(refused.body.denied).toEqual([{ nodeId: 'a', sourceId: harness.sourceB, channel: 1 }]);

    await harness.grant(harness.limited.id, 'channel_0', 'read', harness.sourceB);
    await harness.grant(harness.limited.id, 'channel_1', 'read', harness.sourceB);
    const ok = await (await harness.loginAs(harness.limited))
      .post('/api/automations').send({ name: 'x', config: summarize([harness.sourceA, harness.sourceB], [{ name: 'Ops' }]) });
    expect(ok.status).toBe(201);
  });

  it('a Meshtastic channel grant without the channel_0 read gate is not enough', async () => {
    await harness.grant(harness.limited.id, 'automations', 'write');
    await harness.grant(harness.limited.id, 'channel_1', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post('/api/automations').send({ name: 'x', config: summarize([harness.sourceA], [{ name: 'Ops' }]) });
    expect(res.status).toBe(403);
  });

  it('a channel name that matches nothing needs read on every channel of the source', async () => {
    const agent = await opsReader();
    const refused = await agent.post('/api/automations').send({ name: 'x', config: summarize([harness.sourceA], [{ name: 'NotYet' }]) });
    expect(refused.status).toBe(403);
    expect(refused.body.denied).toEqual([{ nodeId: 'a', sourceId: harness.sourceA, channel: 'any' }]);

    for (let n = 2; n <= 7; n++) await harness.grant(harness.limited.id, `channel_${n}`, 'read', harness.sourceA);
    const ok = await (await harness.loginAs(harness.limited))
      .post('/api/automations').send({ name: 'x', config: summarize([harness.sourceA], [{ name: 'NotYet' }]) });
    expect(ok.status).toBe(201);
  });

  it('a source that does not exist is refused', async () => {
    const agent = await opsReader();
    const res = await agent.post('/api/automations').send({ name: 'x', config: summarize(['no-such-source'], [{ name: 'Ops' }]) });
    expect(res.status).toBe(403);
    expect(res.body.denied).toEqual([{ nodeId: 'a', sourceId: 'no-such-source', channel: 'any' }]);
  });

  it('MeshCore: channel_N read or messages read on the source', async () => {
    await databaseService.sources.createSource({ id: MC_SOURCE, name: 'MC', type: 'meshcore', config: {}, enabled: true });
    await databaseService.channels.upsertChannel({ id: 3, name: 'Mesh', role: 2 }, MC_SOURCE);
    const agent = await opsReader();
    const cfg = summarize([MC_SOURCE], [{ name: 'Mesh', protocol: 'meshcore' }]);
    const refused = await agent.post('/api/automations').send({ name: 'x', config: cfg });
    expect(refused.status).toBe(403);
    expect(refused.body.denied).toEqual([{ nodeId: 'a', sourceId: MC_SOURCE, channel: 3 }]);

    await harness.grant(harness.limited.id, 'channel_3', 'read', MC_SOURCE);
    const ok = await (await harness.loginAs(harness.limited)).post('/api/automations').send({ name: 'x', config: cfg });
    expect(ok.status).toBe(201);
  });

  it('MQTT: a meshtastic selection reads the MQTT source, so it needs channel read there', async () => {
    await databaseService.sources.createSource({ id: MQTT_SOURCE, name: 'MQTT', type: 'mqtt_bridge', config: {}, enabled: true });
    await databaseService.channels.upsertChannel({ id: 0, name: 'Primary', role: 1 }, MQTT_SOURCE);
    await databaseService.channels.upsertChannel({ id: 1, name: 'Ops', role: 2 }, MQTT_SOURCE);
    const agent = await opsReader();
    const cfg = summarize([harness.sourceA, MQTT_SOURCE], [{ name: 'Ops', protocol: 'meshtastic' }]);
    const refused = await agent.post('/api/automations').send({ name: 'x', config: cfg });
    expect(refused.status).toBe(403);
    expect(refused.body.denied).toEqual([{ nodeId: 'a', sourceId: MQTT_SOURCE, channel: 1 }]);

    await harness.grant(harness.limited.id, 'channel_0', 'read', MQTT_SOURCE);
    await harness.grant(harness.limited.id, 'channel_1', 'read', MQTT_SOURCE);
    const ok = await (await harness.loginAs(harness.limited)).post('/api/automations').send({ name: 'x', config: cfg });
    expect(ok.status).toBe(201);
  });

  it('admins pass', async () => {
    const res = await (await harness.loginAs(harness.admin)).post('/api/automations')
      .send({ name: 'x', config: summarize([harness.sourceA, harness.sourceB], [{ name: 'Secret' }, { name: 'NotYet' }]) });
    expect(res.status).toBe(201);
  });

  describe('import, duplicate, enable, run-now', () => {
    const seed = () => databaseService.automations.createAutomation({
      name: 'seeded', enabled: false, config: JSON.stringify(summarize([harness.sourceB], [{ name: 'Ops' }])), createdByUserId: null,
    });

    it('import is refused', async () => {
      const agent = await opsReader();
      const res = await agent.post('/api/automations/import').send({ name: 'x', config: summarize([harness.sourceB], [{ name: 'Ops' }]) });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('SUMMARIZE_CHANNEL_FORBIDDEN');
    });

    it('duplicate is refused', async () => {
      const a = await seed();
      const agent = await opsReader();
      const res = await agent.post(`/api/automations/${a.id}/duplicate`).send({});
      expect(res.status).toBe(403);
    });

    it('enable is refused', async () => {
      const a = await seed();
      const agent = await opsReader();
      const res = await agent.post(`/api/automations/${a.id}/enable`).send({});
      expect(res.status).toBe(403);
      expect((await databaseService.automations.getAutomation(a.id))?.enabled).toBeFalsy();
    });

    it('run-now is refused and the engine is not called', async () => {
      const runNow = vi.fn().mockResolvedValue({ ran: true, status: 'completed', actions: [], steps: [] });
      mockedGetEngine.mockReturnValue({ runNow });
      const a = await seed();
      const agent = await opsReader();
      const res = await agent.post(`/api/automations/${a.id}/run-now`).send({});
      expect(res.status).toBe(403);
      expect(runNow).not.toHaveBeenCalled();
    });
  });
});
