/**
 * A Meshtastic manager started at runtime (source create, enable, Connect)
 * gets the source's scheduler settings, as bootstrapSources does at startup
 * (#6365). It used to start on class defaults, so Auto Key Management stayed
 * off for a source connected by hand until the server restarted.
 *
 * Uses createRouteTestApp() per CLAUDE.md.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import sourceRoutes from './sourceRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';

const started: any[] = [];

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn().mockReturnValue(null),
    addManager: vi.fn().mockResolvedValue(undefined),
    removeManager: vi.fn().mockResolvedValue(undefined),
    startManager: vi.fn(),
    stopManager: vi.fn(),
  },
}));

vi.mock('../meshtasticManager.js', () => ({
  MeshtasticManager: vi.fn().mockImplementation(function (sourceId: string) {
    const m = {
      sourceId,
      start: vi.fn(),
      stop: vi.fn(),
      setTracerouteInterval: vi.fn(),
      setLocalStatsInterval: vi.fn(),
      setRemoteLocalStatsInterval: vi.fn(),
      setKeyRepairSettings: vi.fn(),
    };
    started.push(m);
    return m;
  }),
}));

describe('sourceRoutes — scheduler settings on a runtime start (#6365)', () => {
  let harness: RouteTestHarness;
  let n = 0;

  beforeEach(async () => {
    n += 1;
    started.length = 0;
    vi.mocked(sourceManagerRegistry.addManager).mockClear();
    harness = await createRouteTestApp({ mount: (app) => app.use('/', sourceRoutes) });
  });

  afterEach(async () => {
    await harness.db.settings.setSettings({ autoKeyManagementEnabled: 'false' });
    await harness.cleanup();
  });

  const tcpBody = (name: string, autoConnect: boolean) => ({
    name,
    type: 'meshtastic_tcp',
    config: { host: `sched-${n}-${name}.lan`, port: 4403, autoConnect },
  });

  it('a created source starts with the global key repair settings', async () => {
    await harness.db.settings.setSettings({
      autoKeyManagementEnabled: 'true',
      autoKeyManagementIntervalMinutes: '9',
    });
    const agent = await harness.loginAs(harness.admin);

    expect((await agent.post('/').send(tcpBody('create', true))).status).toBe(201);

    expect(started).toHaveLength(1);
    expect(started[0].setKeyRepairSettings).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, intervalMinutes: 9 }),
    );
    expect(sourceManagerRegistry.addManager).toHaveBeenCalledWith(started[0]);
  });

  it('Connect starts the manager with the source override', async () => {
    await harness.db.settings.setSettings({ autoKeyManagementEnabled: 'false' });
    const agent = await harness.loginAs(harness.admin);
    const created = await agent.post('/').send(tcpBody('connect', false));
    expect(created.status).toBe(201);
    const id = created.body.id ?? created.body.data?.id;
    expect(started).toHaveLength(0);
    await harness.db.settings.setSourceSettings(id, {
      autoKeyManagementEnabled: 'true',
      autoKeyManagementIntervalMinutes: '11',
    });

    expect((await agent.post(`/${id}/connect`)).status).toBe(200);

    expect(started).toHaveLength(1);
    expect(started[0].setKeyRepairSettings).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, intervalMinutes: 11 }),
    );
    expect(sourceManagerRegistry.addManager).toHaveBeenCalledWith(started[0]);
  });
});
