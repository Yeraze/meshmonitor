/**
 * MeshCore Automation parity routes (#6224) — Auto Delete by Distance,
 * Time Sync overview, Remote Telemetry overview. Real session + real
 * permission checks via the route harness.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import automationRoutes from './meshcoreAutomationRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import databaseService from '../../services/database.js';
import { autoDeleteByDistanceService } from '../services/autoDeleteByDistanceService.js';

const base = (sourceId: string) => `/api/sources/${sourceId}/meshcore/automation`;

describe('meshcoreAutomationRoutes — automation parity (#6224)', () => {
  let harness: RouteTestHarness;
  const manager = {
    restartDistanceDeleteScheduler: vi.fn(async () => {}),
    isDistanceDeleteRunning: vi.fn(() => false),
    restartAutoFavoriteScheduler: vi.fn(async () => {}),
    isAutoFavoriteRunning: vi.fn(() => false),
    runAutoFavoriteSweep: vi.fn(async () => ({ favorited: 0, unfavorited: 0 })),
  };

  beforeEach(async () => {
    manager.restartDistanceDeleteScheduler.mockClear();
    manager.isDistanceDeleteRunning.mockReturnValue(false);
    manager.restartAutoFavoriteScheduler.mockClear();
    manager.isAutoFavoriteRunning.mockReturnValue(false);
    manager.runAutoFavoriteSweep.mockClear();
    manager.runAutoFavoriteSweep.mockResolvedValue({ favorited: 0, unfavorited: 0 });
    harness = await createRouteTestApp({
      mount: (app) => app.use(
        '/api/sources/:id/meshcore',
        (_req, res, next) => { res.locals.meshcoreManager = manager; next(); },
        automationRoutes,
      ),
    });
    await databaseService.auth.createPermission({
      userId: harness.limited.id,
      resource: 'automation',
      canRead: true,
      canWrite: true,
      canViewOnMap: false,
      sourceId: harness.sourceA,
      grantedAt: Date.now(),
      grantedBy: null,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await databaseService.settings.deleteSourceSettings(harness.sourceA);
    await databaseService.settings.deleteSourceSettings(harness.sourceB);
    await harness.cleanup();
  });

  // ---- Auto Delete by Distance ----

  it('reads auto-delete-distance defaults with the scheduler-running flag', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`${base(harness.sourceA)}/auto-delete-distance`);
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toEqual({
      enabled: false, intervalHours: 24, thresholdKm: 100, lat: null, lon: null, action: 'delete',
    });
    expect(res.body.data.running).toBe(false);
  });

  it('saves auto-delete-distance per source and re-arms the scheduler', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({
      enabled: true, intervalHours: 12, thresholdKm: 50, lat: 30, lon: -97, action: 'ignore',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toEqual({
      enabled: true, intervalHours: 12, thresholdKm: 50, lat: 30, lon: -97, action: 'ignore',
    });
    expect(manager.restartDistanceDeleteScheduler).toHaveBeenCalledTimes(1);
    // Turning it on re-arms like any other save: saving does not start a run (#6365).
    expect(manager.restartDistanceDeleteScheduler).toHaveBeenCalledWith();
    expect(await databaseService.settings.getSettingForSource(harness.sourceA, 'autoDeleteByDistanceEnabled')).toBe('true');
    // Source B untouched.
    expect(await databaseService.settings.getSettingForSource(harness.sourceB, 'autoDeleteByDistanceEnabled')).not.toBe('true');
  });

  it('every save re-arms the same way, whether it turns it on or not (#6365)', async () => {
    const agent = await harness.loginAs(harness.limited);
    await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ enabled: true });
    await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ enabled: true, thresholdKm: 80 });
    await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ thresholdKm: 90 });
    await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ enabled: false });
    await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ enabled: true });
    expect(manager.restartDistanceDeleteScheduler).toHaveBeenCalledTimes(5);
    for (const call of manager.restartDistanceDeleteScheduler.mock.calls) {
      expect(call).toEqual([]);
    }
  });

  it('clears the home coordinate when lat/lon are blank', async () => {
    const agent = await harness.loginAs(harness.limited);
    await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ lat: 10, lon: 20 });
    const res = await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ lat: null, lon: '' });
    expect(res.status).toBe(200);
    expect(res.body.data.settings.lat).toBeNull();
    expect(res.body.data.settings.lon).toBeNull();
  });

  it.each([
    ['interval under 6h', { intervalHours: 5 }, 'INVALID_INTERVAL'],
    ['threshold 0', { thresholdKm: 0 }, 'INVALID_THRESHOLD'],
    ['lat out of range', { lat: 120 }, 'INVALID_LAT'],
    ['bad action', { action: 'nuke' }, 'INVALID_ACTION'],
  ])('rejects %s and does not re-arm', async (_l, body, code) => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-delete-distance`).send({ enabled: true, ...body });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(manager.restartDistanceDeleteScheduler).not.toHaveBeenCalled();
  });

  it('runs the delete cycle now, scoped to the source', async () => {
    const spy = vi.spyOn(autoDeleteByDistanceService, 'runNow').mockResolvedValue({ deletedCount: 3 });
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-delete-distance/run`).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.deletedCount).toBe(3);
    expect(spy).toHaveBeenCalledWith(harness.sourceA);
  });

  it('refuses an auto-delete-distance save without a grant for the source', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceB)}/auto-delete-distance`).send({ enabled: true });
    expect(res.status).toBe(403);
  });

  // ---- Time Sync overview ----

  it('lists time-sync-enabled nodes', async () => {
    vi.spyOn(databaseService.meshcore, 'getTimeSyncEnabledNodes').mockResolvedValue([
      { publicKey: 'ab'.repeat(32), name: 'Repeater One', timeSyncIntervalMinutes: 720, lastTimeSyncAt: 1000 },
    ] as any);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`${base(harness.sourceA)}/time-sync`);
    expect(res.status).toBe(200);
    expect(res.body.data.nodes).toEqual([
      { publicKey: 'ab'.repeat(32), name: 'Repeater One', intervalMinutes: 720, lastSyncAt: 1000 },
    ]);
  });

  // ---- Remote Telemetry overview ----

  it('lists remote-telemetry-enabled nodes', async () => {
    vi.spyOn(databaseService.meshcore, 'getTelemetryEnabledNodes').mockResolvedValue([
      { publicKey: 'cd'.repeat(32), name: null, telemetryIntervalMinutes: 60, lastTelemetryRequestAt: 2000, lastTelemetrySuccessAt: 2500 },
    ] as any);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`${base(harness.sourceA)}/remote-telemetry`);
    expect(res.status).toBe(200);
    expect(res.body.data.nodes).toEqual([
      { publicKey: 'cd'.repeat(32), name: null, intervalMinutes: 60, lastRequestAt: 2000, lastSuccessAt: 2500 },
    ]);
  });

  it('refuses the overviews without a read grant for the source', async () => {
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.get(`${base(harness.sourceB)}/time-sync`)).status).toBe(403);
    expect((await agent.get(`${base(harness.sourceB)}/remote-telemetry`)).status).toBe(403);
  });

  // ---- Auto Favorite ----

  it('reads auto-favorite defaults with the running flag and tracked count', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`${base(harness.sourceA)}/auto-favorite`);
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toEqual({
      enabled: false, intervalHours: 6, staleHours: 72, trackedCount: 0,
    });
    expect(res.body.data.running).toBe(false);
  });

  it('saves auto-favorite per source and re-arms the scheduler', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-favorite`).send({
      enabled: true, intervalHours: 12, staleHours: 48,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toMatchObject({ enabled: true, intervalHours: 12, staleHours: 48 });
    expect(manager.restartAutoFavoriteScheduler).toHaveBeenCalledTimes(1);
    expect(await databaseService.settings.getSettingForSource(harness.sourceA, 'meshcoreAutoFavoriteEnabled')).toBe('true');
    // Source B untouched.
    expect(await databaseService.settings.getSettingForSource(harness.sourceB, 'meshcoreAutoFavoriteEnabled')).not.toBe('true');
  });

  it('reports the tracked count from the persisted set', async () => {
    await databaseService.settings.setSourceSetting(harness.sourceA, 'meshcoreAutoFavoriteNodes', JSON.stringify(['aa', 'bb', 'cc']));
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`${base(harness.sourceA)}/auto-favorite`);
    expect(res.body.data.settings.trackedCount).toBe(3);
  });

  it.each([
    ['interval over 48h', { intervalHours: 49 }, 'INVALID_INTERVAL'],
    ['interval under 1h', { intervalHours: 0 }, 'INVALID_INTERVAL'],
    ['stale under 1h', { staleHours: 0 }, 'INVALID_STALE'],
    ['enabled not boolean', { enabled: 'yes' }, 'INVALID_ENABLED'],
  ])('rejects %s and does not re-arm', async (_l, body, code) => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-favorite`).send(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(manager.restartAutoFavoriteScheduler).not.toHaveBeenCalled();
  });

  it('runs one sweep now and returns the counts', async () => {
    manager.runAutoFavoriteSweep.mockResolvedValue({ favorited: 4, unfavorited: 2 });
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-favorite/run`).send({});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ favorited: 4, unfavorited: 2 });
    expect(manager.runAutoFavoriteSweep).toHaveBeenCalledTimes(1);
  });

  it('refuses an auto-favorite save without a grant for the source', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceB)}/auto-favorite`).send({ enabled: true });
    expect(res.status).toBe(403);
  });

  // ---- Auto Welcome ----

  it('reads auto-welcome defaults', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get(`${base(harness.sourceA)}/auto-welcome`);
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toEqual({
      enabled: false,
      message: 'Welcome {NAME} to the mesh!',
      target: 'dm',
      channelNames: [],
      waitForName: true,
      maxHops: 3,
      delaySeconds: 10,
      maxPerHour: 6,
      advertBeforeWelcome: true,
      advertWaitSeconds: 60,
    });
  });

  it('saves auto-welcome per source', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-welcome`).send({
      enabled: true, message: 'Hi {NAME}', target: '2', waitForName: false, maxHops: 1, delaySeconds: 0, maxPerHour: 12,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toEqual({
      enabled: true, message: 'Hi {NAME}', target: '2', channelNames: [], waitForName: false, maxHops: 1, delaySeconds: 0, maxPerHour: 12,
      advertBeforeWelcome: true, advertWaitSeconds: 60,
    });
    expect(await databaseService.settings.getSettingForSource(harness.sourceA, 'meshcoreAutoWelcomeEnabled')).toBe('true');
    expect(await databaseService.settings.getSettingForSource(harness.sourceB, 'meshcoreAutoWelcomeEnabled')).not.toBe('true');
  });

  it('saves a channel target by name plus the advert settings (#6738/#6739)', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-welcome`).send({
      target: 'channel', channelNames: ['Public', '#local', 'Public'], advertBeforeWelcome: false, advertWaitSeconds: 120,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toMatchObject({
      target: 'channel', channelNames: ['Public', '#local'], advertBeforeWelcome: false, advertWaitSeconds: 120,
    });
  });

  it('trims channel names before dedupe and drops blank ones', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-welcome`).send({
      target: 'channel', channelNames: [' Public ', 'Public', '  ', '#local'],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.settings.channelNames).toEqual(['Public', '#local']);
  });

  it('normalises a dm target', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-welcome`).send({ target: 'dm' });
    expect(res.status).toBe(200);
    expect(res.body.data.settings.target).toBe('dm');
  });

  it.each([
    ['blank message', { message: '  ' }, 'INVALID_MESSAGE'],
    ['over-long message', { message: 'x'.repeat(201) }, 'INVALID_MESSAGE'],
    ['bad target', { target: 'everyone' }, 'INVALID_TARGET'],
    ['channel out of range', { target: '99' }, 'INVALID_TARGET'],
    ['maxHops too high', { maxHops: 8 }, 'INVALID_MAX_HOPS'],
    ['maxPerHour 0', { maxPerHour: 0 }, 'INVALID_MAX_PER_HOUR'],
    ['maxPerHour over 60', { maxPerHour: 61 }, 'INVALID_MAX_PER_HOUR'],
    ['delay over 600', { delaySeconds: 601 }, 'INVALID_DELAY'],
    ['channelNames not an array', { channelNames: 'Public' }, 'INVALID_CHANNEL_NAMES'],
    ['non-string channel name', { channelNames: [42] }, 'INVALID_CHANNEL_NAMES'],
    ['over-long channel name', { channelNames: ['x'.repeat(65)] }, 'INVALID_CHANNEL_NAMES'],
    ['advertBeforeWelcome not boolean', { advertBeforeWelcome: 'yes' }, 'INVALID_ADVERT_ENABLED'],
    ['advert wait under 10', { advertWaitSeconds: 5 }, 'INVALID_ADVERT_WAIT'],
    ['advert wait over 300', { advertWaitSeconds: 301 }, 'INVALID_ADVERT_WAIT'],
  ])('rejects %s', async (_l, body, code) => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceA)}/auto-welcome`).send(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
  });

  it('refuses an auto-welcome save without a grant for the source', async () => {
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.post(`${base(harness.sourceB)}/auto-welcome`).send({ enabled: true });
    expect(res.status).toBe(403);
  });
});
