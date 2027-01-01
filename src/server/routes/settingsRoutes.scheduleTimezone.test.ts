import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import databaseService from '../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import settingsRoutes, { setSettingsCallbacks } from './settingsRoutes.js';

describe('scheduleTimezone setting (#7019)', () => {
  let harness: RouteTestHarness;
  const applyScheduleTimezone = vi.fn();

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/', settingsRoutes) });
    applyScheduleTimezone.mockClear();
    setSettingsCallbacks({ applyScheduleTimezone });
  });
  afterEach(async () => {
    await databaseService.settings.setSetting('scheduleTimezone', '');
    setSettingsCallbacks({});
    await harness.cleanup();
  });

  it('re-arms schedules on a change only, and accepts blank', async () => {
    const admin = await harness.loginAs(harness.admin);
    expect((await admin.post('/').send({ scheduleTimezone: 'Europe/London' })).status).toBe(200);
    expect(applyScheduleTimezone).toHaveBeenCalledTimes(1);
    expect((await admin.post('/').send({ scheduleTimezone: 'Europe/London', timeFormat: '12' })).status).toBe(200);
    expect(applyScheduleTimezone).toHaveBeenCalledTimes(1);
    expect((await admin.post('/').send({ scheduleTimezone: '' })).status).toBe(200);
    expect(applyScheduleTimezone).toHaveBeenCalledTimes(2);
  });

  it('refuses a zone the server does not know', async () => {
    const admin = await harness.loginAs(harness.admin);
    const res = await admin.post('/').send({ scheduleTimezone: 'Mars/Olympus' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TIMEZONE');
    expect(applyScheduleTimezone).not.toHaveBeenCalled();
  });
});
