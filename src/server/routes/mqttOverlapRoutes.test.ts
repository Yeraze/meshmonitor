/**
 * GET /api/mqtt/overlaps (#5794 Phase 3): who gets warnings, and which
 * sources a warning may name. Real session + permission rows via the harness.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mqttOverlapRoutes, { MQTT_OVERLAP_DISMISSED_SETTING_KEY } from './mqttOverlapRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import databaseService from '../../services/database.js';

const { managers } = vi.hoisted(() => ({ managers: new Map<string, unknown>() }));

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn((id: string) => managers.get(id) ?? null),
  },
}));

const BRIDGE_1 = 'rt-overlap-bridge-1';
const BRIDGE_2 = 'rt-overlap-bridge-2';
const UPSTREAM = 'mqtt://alice:s3cret@upstream.example:1883';

interface Warning {
  kind: string;
  severity: string;
  sources: Array<{ id: string; name: string }>;
  reason?: string;
  topic?: string;
}

function setNodeMqtt(sourceId: string, mqtt: Record<string, unknown>) {
  managers.set(sourceId, {
    sourceId,
    sourceType: 'meshtastic_tcp',
    getActualModuleConfig: () => ({ mqtt }),
  });
}

describe('GET /api/mqtt/overlaps', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    managers.clear();
    harness = await createRouteTestApp({ mount: (app) => app.use('/overlaps', mqttOverlapRoutes) });
    for (const [id, name] of [[BRIDGE_1, 'Bridge One'], [BRIDGE_2, 'Bridge Two']]) {
      await databaseService.sources.deleteSource(id).catch(() => {});
      await databaseService.sources.createSource({
        id,
        name,
        type: 'mqtt_bridge',
        config: { upstream: { url: UPSTREAM, password: 'pw-secret' }, subscriptions: ['msh/US/#'] },
        enabled: true,
      });
    }
  });

  afterEach(async () => {
    await databaseService.sources.deleteSource(BRIDGE_1).catch(() => {});
    await databaseService.sources.deleteSource(BRIDGE_2).catch(() => {});
    await harness.cleanup();
  });

  const warningsOf = (body: { data: { warnings: Warning[] } }) => body.data.warnings;
  const named = (ws: Warning[]) => ws.flatMap((w) => w.sources.map((s) => s.id));

  it('refuses a caller without sources:read', async () => {
    const anon = await harness.loginAs(null);
    expect((await anon.get('/overlaps')).status).not.toBe(200);
    const limited = await harness.loginAs(harness.limited);
    expect((await limited.get('/overlaps')).status).toBe(403);
  });

  it('gives the anonymous account nothing, even with sources:read', async () => {
    await harness.grant(harness.anonymous.id, 'sources', 'read');
    const anon = await harness.loginAs(null);
    const res = await anon.get('/overlaps');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { available: false, warnings: [] } });
  });

  it('admin: names both bridges on one broker, with no host or credential', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.get('/overlaps');
    expect(res.status).toBe(200);
    expect(res.body.data.available).toBe(true);
    const shared = warningsOf(res.body).filter((w) => w.kind === 'shared_broker');
    expect(shared).toHaveLength(1);
    expect(shared[0].sources).toEqual([
      { id: BRIDGE_1, name: 'Bridge One' },
      { id: BRIDGE_2, name: 'Bridge Two' },
    ]);
    const text = JSON.stringify(res.body);
    for (const leak of ['upstream.example', 'alice', 's3cret', 'pw-secret']) expect(text).not.toContain(leak);
  });

  it('a viewer with sources:read but no grant on any source gets no warnings', async () => {
    await harness.grant(harness.limited.id, 'sources', 'read');
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/overlaps');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ available: true, warnings: [] });
  });

  it('never names a source the viewer holds no grant on', async () => {
    await harness.grant(harness.limited.id, 'sources', 'read');
    await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_1);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/overlaps');
    expect(named(warningsOf(res.body))).not.toContain(BRIDGE_2);
    expect(warningsOf(res.body)).toEqual([]);

    await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_2);
    const both = await agent.get('/overlaps');
    expect(warningsOf(both.body).map((w) => w.kind)).toEqual(['shared_broker']);
  });

  describe('node checks', () => {
    beforeEach(async () => {
      await databaseService.channels.upsertChannel(
        { id: 0, name: 'LongFast', role: 1, uplinkEnabled: true, downlinkEnabled: false },
        harness.sourceA,
      );
    });

    it('reports a node with no loaded config as unverified, not clear', async () => {
      const agent = await harness.loginAs(harness.admin);
      const ws = warningsOf((await agent.get('/overlaps')).body);
      expect(ws).toContainEqual(expect.objectContaining({
        kind: 'node_unverified',
        sources: [{ id: harness.sourceA, name: 'Source A' }],
        reason: 'not_loaded',
      }));
    });

    it("flags a node whose module goes straight to a bridge's server", async () => {
      setNodeMqtt(harness.sourceA, {
        enabled: true, proxyToClientEnabled: false, address: 'UPSTREAM.example', root: 'msh/US', tlsEnabled: false,
      });
      const agent = await harness.loginAs(harness.admin);
      const ws = warningsOf((await agent.get('/overlaps')).body);
      const direct = ws.filter((w) => w.kind === 'node_direct');
      expect(direct.map((w) => w.sources.map((s) => s.id))).toEqual([
        [harness.sourceA, BRIDGE_1],
        [harness.sourceA, BRIDGE_2],
      ]);
    });

    it('uses node config only with configuration:read on that source', async () => {
      setNodeMqtt(harness.sourceA, {
        enabled: true, proxyToClientEnabled: false, address: 'upstream.example', root: 'msh', tlsEnabled: false,
      });
      await harness.grant(harness.limited.id, 'sources', 'read');
      await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_1);
      await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
      const agent = await harness.loginAs(harness.limited);

      const before = warningsOf((await agent.get('/overlaps')).body);
      expect(before.map((w) => w.kind)).toEqual(['node_unverified']);
      expect(before[0].reason).toBe('no_permission');

      await harness.grant(harness.limited.id, 'configuration', 'read', harness.sourceA);
      const after = warningsOf((await agent.get('/overlaps')).body);
      expect(after.map((w) => w.kind)).toEqual(['node_direct']);
      expect(named(after)).not.toContain(BRIDGE_2);
      expect(named(after)).not.toContain(harness.sourceB);
    });
  });

  describe('dismissals (#6753)', () => {
    const SHARED_KEY = `shared_broker|${BRIDGE_1},${BRIDGE_2}|msh/US/#`;

    beforeEach(async () => {
      await databaseService.settings.deleteSetting(MQTT_OVERLAP_DISMISSED_SETTING_KEY);
    });

    const sharedOf = (body: { data: { warnings: Warning[] } }) =>
      warningsOf(body).find((w) => w.kind === 'shared_broker') as Warning & { dismissed?: boolean };

    it('marks a dismissed warning for every viewer, and restores it', async () => {
      const admin = await harness.loginAs(harness.admin);
      expect(sharedOf((await admin.get('/overlaps')).body).dismissed).toBeUndefined();

      const res = await admin.post('/overlaps/dismissals').send({ key: SHARED_KEY, dismissed: true });
      expect(res.status).toBe(200);
      expect(sharedOf((await admin.get('/overlaps')).body).dismissed).toBe(true);

      await harness.grant(harness.limited.id, 'sources', 'read');
      await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_1);
      await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_2);
      const viewer = await harness.loginAs(harness.limited);
      expect(sharedOf((await viewer.get('/overlaps')).body).dismissed).toBe(true);

      await admin.post('/overlaps/dismissals').send({ key: SHARED_KEY, dismissed: false });
      expect(sharedOf((await admin.get('/overlaps')).body).dismissed).toBeUndefined();
    });

    it('stores hashes only: no source id or topic in the public setting', async () => {
      const admin = await harness.loginAs(harness.admin);
      await admin.post('/overlaps/dismissals').send({ key: SHARED_KEY, dismissed: true });
      const raw = (await databaseService.settings.getSetting(MQTT_OVERLAP_DISMISSED_SETTING_KEY)) ?? '';
      expect(JSON.parse(raw)).toHaveLength(1);
      for (const leak of [BRIDGE_1, BRIDGE_2, 'msh/US']) expect(raw).not.toContain(leak);
    });

    it('brings the warning back when the topic changes', async () => {
      const admin = await harness.loginAs(harness.admin);
      await admin.post('/overlaps/dismissals').send({ key: SHARED_KEY, dismissed: true });
      for (const id of [BRIDGE_1, BRIDGE_2]) {
        await databaseService.sources.updateSource(id, {
          config: { upstream: { url: UPSTREAM, password: 'pw-secret' }, subscriptions: ['msh/EU/#'] },
        });
      }
      const shared = sharedOf((await admin.get('/overlaps')).body);
      expect(shared.topic).toBe('msh/EU/#');
      expect(shared.dismissed).toBeUndefined();
    });

    it('needs sources:write', async () => {
      await harness.grant(harness.limited.id, 'sources', 'read');
      await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_1);
      await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_2);
      const viewer = await harness.loginAs(harness.limited);
      const res = await viewer.post('/overlaps/dismissals').send({ key: SHARED_KEY, dismissed: true });
      expect(res.status).toBe(403);
      expect(await databaseService.settings.getSetting(MQTT_OVERLAP_DISMISSED_SETTING_KEY)).toBeNull();
    });

    it('refuses a key the caller cannot see, a "could not check" warning, and a bad body', async () => {
      await harness.grant(harness.limited.id, 'sources', 'read');
      await harness.grant(harness.limited.id, 'sources', 'write');
      await harness.grant(harness.limited.id, 'nodes', 'read', BRIDGE_1);
      const writer = await harness.loginAs(harness.limited);
      expect((await writer.post('/overlaps/dismissals').send({ key: SHARED_KEY, dismissed: true })).status).toBe(404);

      await databaseService.channels.upsertChannel(
        { id: 0, name: 'LongFast', role: 1, uplinkEnabled: true, downlinkEnabled: false },
        harness.sourceA,
      );
      const admin = await harness.loginAs(harness.admin);
      const unverified = warningsOf((await admin.get('/overlaps')).body).find((w) => w.kind === 'node_unverified');
      expect(unverified).toBeDefined();
      const key = `node_unverified|${harness.sourceA}|`;
      expect((await admin.post('/overlaps/dismissals').send({ key, dismissed: true })).status).toBe(404);

      expect((await admin.post('/overlaps/dismissals').send({ key: SHARED_KEY })).status).toBe(400);
      expect((await admin.post('/overlaps/dismissals').send({ key: 42, dismissed: true })).status).toBe(400);
    });
  });
});

