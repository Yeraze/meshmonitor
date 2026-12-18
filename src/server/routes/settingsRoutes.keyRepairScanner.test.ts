/**
 * Per-source Auto Key Management and Remote Admin Scanner (#6365). A save for
 * one source used to store the values and return without telling any manager,
 * so the source kept running on the global values. A per-source save now
 * re-applies that source's settings to its own manager; a global save
 * re-applies key repair to every source (each still resolving its own override
 * first) and never touches the scanner, which reads only a source's own row.
 * The callbacks only re-arm timers; nothing is sent on save.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import settingsRoutes, { setSettingsCallbacks } from './settingsRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

describe('per-source key repair and remote admin scanner saves', () => {
  let harness: RouteTestHarness;
  const applyKeyRepairSettings = vi.fn();
  const applyRemoteAdminScannerInterval = vi.fn();

  beforeEach(async () => {
    applyKeyRepairSettings.mockReset();
    applyRemoteAdminScannerInterval.mockReset();
    setSettingsCallbacks({ applyKeyRepairSettings, applyRemoteAdminScannerInterval });
    harness = await createRouteTestApp({ mount: (app) => app.use('/api/settings', settingsRoutes) });
  });
  afterEach(async () => {
    setSettingsCallbacks({});
    await harness.cleanup();
  });

  async function save(body: Record<string, string>, sourceId?: string) {
    const agent = await harness.loginAs(harness.admin);
    const url = sourceId ? `/api/settings?sourceId=${sourceId}` : '/api/settings';
    return agent.post(url).send(body);
  }

  it.each([
    'autoKeyManagementEnabled',
    'autoKeyManagementIntervalMinutes',
    'autoKeyManagementMaxExchanges',
    'autoKeyManagementAutoPurge',
    'autoKeyManagementImmediatePurge',
  ])('a per-source save of %s re-applies key repair for that source only', async (key) => {
    const value = key.endsWith('Minutes') || key.endsWith('Exchanges') ? '7' : 'true';
    const res = await save({ [key]: value }, harness.sourceA);

    expect(res.status).toBe(200);
    expect(await harness.db.settings.getSettingForSource(harness.sourceA, key)).toBe(value);
    expect(applyKeyRepairSettings).toHaveBeenCalledTimes(1);
    expect(applyKeyRepairSettings).toHaveBeenCalledWith(harness.sourceA);
    expect(applyRemoteAdminScannerInterval).not.toHaveBeenCalled();
  });

  it('a per-source save of the scanner interval re-applies it for that source only', async () => {
    const res = await save({ remoteAdminScannerIntervalMinutes: '15' }, harness.sourceA);

    expect(res.status).toBe(200);
    expect(await harness.db.settings.getSettingForSource(harness.sourceA, 'remoteAdminScannerIntervalMinutes')).toBe('15');
    expect(applyRemoteAdminScannerInterval).toHaveBeenCalledTimes(1);
    expect(applyRemoteAdminScannerInterval).toHaveBeenCalledWith(harness.sourceA);
    expect(applyKeyRepairSettings).not.toHaveBeenCalled();
  });

  it('a per-source save with an out-of-range scanner interval re-arms nothing', async () => {
    expect((await save({ remoteAdminScannerIntervalMinutes: '999' }, harness.sourceA)).status).toBe(200);
    expect(applyRemoteAdminScannerInterval).not.toHaveBeenCalled();
  });

  it('a global save re-applies key repair to every source (null = all) and re-arms no scanner', async () => {
    const res = await save({ autoKeyManagementEnabled: 'true', remoteAdminScannerIntervalMinutes: '20' });

    expect(res.status).toBe(200);
    expect(applyKeyRepairSettings).toHaveBeenCalledTimes(1);
    expect(applyKeyRepairSettings).toHaveBeenCalledWith(null);
    // The scanner reads only each source's own row, so a global value must
    // not start or re-time it anywhere.
    expect(applyRemoteAdminScannerInterval).not.toHaveBeenCalled();
  });

  it('a save that touches neither feature re-applies nothing', async () => {
    expect((await save({ hideIncompleteNodes: '1' }, harness.sourceA)).status).toBe(200);
    expect((await save({ autoAckEnabled: 'true' })).status).toBe(200);
    expect(applyKeyRepairSettings).not.toHaveBeenCalled();
    expect(applyRemoteAdminScannerInterval).not.toHaveBeenCalled();
  });

  it('a failing re-apply does not fail the save', async () => {
    applyKeyRepairSettings.mockRejectedValueOnce(new Error('boom'));
    const res = await save({ autoKeyManagementEnabled: 'true' }, harness.sourceA);
    expect(res.status).toBe(200);
    expect(await harness.db.settings.getSettingForSource(harness.sourceA, 'autoKeyManagementEnabled')).toBe('true');
  });
});
