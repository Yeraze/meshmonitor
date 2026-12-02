/**
 * POST /maintenance/run is admin-only (#6647).
 *
 * Maintenance purges every source's messages, traceroutes, neighbour info and
 * the audit log, so a single-source `configuration:write` grant must not run it.
 *
 * Real session, real auth middleware, real permission rows (route harness).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const maintenance = vi.hoisted(() => ({
  runMaintenance: vi.fn(),
}));

vi.mock('../services/databaseMaintenanceService.js', () => ({
  databaseMaintenanceService: {
    getStatus: vi.fn(),
    getDatabaseSizeAsync: vi.fn(),
    formatBytes: (n: number) => `${n} B`,
    runMaintenance: maintenance.runMaintenance,
  },
}));

import maintenanceRoutes from './maintenanceRoutes.js';

const STATS = {
  messagesDeleted: 0,
  traceroutesDeleted: 0,
  routeSegmentsDeleted: 0,
  neighborInfoDeleted: 0,
  sizeBefore: 0,
  sizeAfter: 0,
};

describe('POST /maintenance/run — admin only (#6647)', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    maintenance.runMaintenance.mockReset().mockResolvedValue(STATS);
    harness = await createRouteTestApp({
      mount: (app) => app.use('/maintenance', maintenanceRoutes),
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('lets an admin run maintenance', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/maintenance/run');
    expect(res.status).toBe(200);
    expect(maintenance.runMaintenance).toHaveBeenCalledTimes(1);
  });

  it('refuses a non-admin with a single-source configuration:write grant', async () => {
    await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post('/maintenance/run');
    expect(res.status).toBe(403);
    expect(maintenance.runMaintenance).not.toHaveBeenCalled();
  });
});
