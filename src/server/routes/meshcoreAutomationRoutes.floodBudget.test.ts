/**
 * GET/POST /automation/flood-budget (#6748): the daily automatic-flood budget
 * is read with a default of 12, saved clamped to 0-48, and the GET carries the
 * last-24 h counters. Real harness; the MeshCore manager is a stub.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mgrState = vi.hoisted(() => ({
  getAutoFloodStats: vi.fn(async () => ({
    budget: 12,
    sent: { total: 1, neighbours: 1, telemetry: 0 },
    skipped: { budget: 0 },
  })),
}));

vi.mock('../sourceManagerRegistry.js', () => {
  const stub = (sourceId: string) => ({
    sourceId,
    sourceType: 'meshcore' as const,
    isReceiveOnly: () => false,
    canTransmit: () => true,
    getAutoFloodStats: mgrState.getAutoFloodStats,
  });
  const managers = new Map([
    ['rt-source-a', stub('rt-source-a')],
    ['rt-source-b', stub('rt-source-b')],
  ]);
  return {
    sourceManagerRegistry: {
      getManager: (id: string) => managers.get(id),
      getAllManagers: () => Array.from(managers.values()),
    },
  };
});

import meshcoreRoutes from './meshcoreRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

describe('/automation/flood-budget (#6748)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/sources/:id/meshcore', meshcoreRoutes) });
    await harness.db.settings.deleteSourceSettings(harness.sourceA);
    await harness.db.settings.deleteSourceSettings(harness.sourceB);
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await harness.db.settings.deleteSourceSettings(harness.sourceA);
    await harness.db.settings.deleteSourceSettings(harness.sourceB);
    await harness.cleanup();
  });

  const url = (src: string) => `/sources/${src}/meshcore/automation/flood-budget`;

  it('reads the default budget of 12 and the counters', async () => {
    const res = await (await harness.loginAs(harness.admin)).get(url(harness.sourceA));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ autoFloodBudgetPerDay: 12, floodStats: { sent: { total: 1, neighbours: 1 } } });
  });

  it.each([
    [6, '6'],
    [0, '0'],
    [500, '48'],
    [-3, '0'],
  ])('saves %s as %s, per source', async (input, stored) => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post(url(harness.sourceA)).send({ autoFloodBudgetPerDay: input });
    expect(res.status).toBe(200);
    expect(await harness.db.settings.getSettingForSource(harness.sourceA, 'meshcoreAutoFloodBudgetPerDay')).toBe(stored);
    expect(await harness.db.settings.getSettingForSource(harness.sourceB, 'meshcoreAutoFloodBudgetPerDay')).toBeNull();
  });

  it('a save does not clear the persisted send times', async () => {
    const sends = JSON.stringify([{ t: Date.now(), k: 'path_discovery' }]);
    await harness.db.settings.setSourceSetting(harness.sourceA, 'meshcoreAutoFloodSendTimes', sends);
    await (await harness.loginAs(harness.admin)).post(url(harness.sourceA)).send({ autoFloodBudgetPerDay: 4 });
    expect(await harness.db.settings.getSettingForSource(harness.sourceA, 'meshcoreAutoFloodSendTimes')).toBe(sends);
  });

  it('rejects a body without a numeric budget', async () => {
    const res = await (await harness.loginAs(harness.admin)).post(url(harness.sourceA)).send({});
    expect(res.status).toBe(400);
  });

  it('needs automation:write on that source', async () => {
    await harness.grant(harness.limited.id, 'automation', 'read', harness.sourceA);
    const res = await (await harness.loginAs(harness.limited)).post(url(harness.sourceA)).send({ autoFloodBudgetPerDay: 4 });
    expect(res.status).toBe(403);
  });
});
