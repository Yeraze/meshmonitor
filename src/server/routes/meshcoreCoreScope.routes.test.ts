/** CoreScope URL route (#7015): who may see and set it, per source, and that it never leaks elsewhere. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import configRoutes from './meshcoreConfigRoutes.js';
import settingsRoutes from './settingsRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { CORESCOPE_URL_SETTING_KEY } from '../services/meshcoreCoreScopeService.js';

// An IP literal: the save check resolves host names, and tests have no DNS.
const URL_A = 'http://192.168.1.5:3000';

describe('/meshcore/corescope', () => {
  let harness: RouteTestHarness;
  const path = (sourceId: string) => `/api/sources/${sourceId}/meshcore/corescope`;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => {
        app.use('/api/sources/:id/meshcore', configRoutes);
        app.use('/api/settings', settingsRoutes);
      },
    });
  });
  afterEach(async () => {
    for (const id of [harness.sourceA, harness.sourceB]) await harness.db.settings.setSourceSetting(id, CORESCOPE_URL_SETTING_KEY, '');
    await harness.cleanup();
  });

  it('an admin saves and reads it, per source', async () => {
    const admin = await harness.loginAs(harness.admin);
    const put = await admin.put(path(harness.sourceA)).send({ url: `${URL_A}/` });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ success: true, data: { url: URL_A } });
    expect((await admin.get(path(harness.sourceA))).body.data.url).toBe(URL_A);
    expect((await admin.get(path(harness.sourceB))).body.data.url).toBe('');
    expect((await admin.put(path(harness.sourceA)).send({ url: '' })).body.data.url).toBe('');
  });

  it('settings:write is not enough to save or read it', async () => {
    await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    expect((await agent.put(path(harness.sourceA)).send({ url: URL_A })).status).toBe(403);
    expect((await agent.get(path(harness.sourceA))).status).toBe(403);
    expect(await harness.db.settings.getSettingForSource(harness.sourceA, CORESCOPE_URL_SETTING_KEY)).toBeFalsy();
  });

  it.each(['read', 'write'] as const)('settings:%s and anonymous never see it, here or in GET /api/settings', async (action) => {
    await harness.db.settings.setSourceSetting(harness.sourceA, CORESCOPE_URL_SETTING_KEY, URL_A);
    await harness.grant(harness.limited.id, 'settings', action, harness.sourceA);
    for (const user of [harness.limited, null]) {
      const agent = await harness.loginAs(user);
      expect([401, 403]).toContain((await agent.get(path(harness.sourceA))).status);
      for (const q of ['', `?sourceId=${harness.sourceA}`]) {
        expect(JSON.stringify((await agent.get(`/api/settings${q}`)).body)).not.toContain('192.168.1.5');
      }
    }
  });

  it('the generic settings POST cannot write it', async () => {
    const agent = await harness.loginAs(harness.admin);
    await agent.post(`/api/settings?sourceId=${harness.sourceA}`).send({ [CORESCOPE_URL_SETTING_KEY]: 'http://169.254.169.254' });
    expect((await agent.get(path(harness.sourceA))).body.data.url).toBe('');
  });

  it.each([
    ['ftp://192.168.1.5', 'INVALID_URL'],
    ['not a url', 'INVALID_URL'],
    ['http://me:pw@192.168.1.5', 'INVALID_URL'],
    ['http://169.254.169.254/latest', 'URL_NOT_ALLOWED'],
  ])('refuses %s', async (url, code) => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.put(path(harness.sourceA)).send({ url });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
  });
});
