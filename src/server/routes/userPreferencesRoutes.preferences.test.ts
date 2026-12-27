import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import userPreferencesRoutes from './userPreferencesRoutes.js';
import adminRoutes from './adminRoutes.js';
import settingsRoutes from './settingsRoutes.js';
import configRoutes from './configRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: { getManager: vi.fn().mockReturnValue(null), getAllManagers: vi.fn().mockReturnValue([]) },
}));

describe('user preferences API', () => {
  let h: RouteTestHarness;
  beforeEach(async () => {
    h = await createRouteTestApp({
      mount: app => {
        app.use('/api/user', userPreferencesRoutes);
        app.use('/api/admin', adminRoutes);
        app.use('/api/settings', settingsRoutes);
        app.use('/api/config', configRoutes);
      },
    });
    for (const u of [h.admin, h.limited]) {
      await h.db.deleteUserPreferenceAsync(u.id, 'layout');
    }
    await h.db.settings.setSetting('defaultLayout', 'classic');
  });
  afterEach(() => h.cleanup());

  it('anonymous GET returns empty preferences', async () => {
    const res = await (await h.loginAs(null)).get('/api/user/preferences');
    expect(res.body).toEqual({ success: true, data: { preferences: {} } });
  });

  it('anonymous PUT is 403 ANONYMOUS_USER', async () => {
    const res = await (await h.loginAs(null)).put('/api/user/preferences/layout').send({ value: 'workspace' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ANONYMOUS_USER');
  });

  it('stores and returns a layout preference, per user', async () => {
    const a = await h.loginAs(h.limited);
    expect((await a.put('/api/user/preferences/layout').send({ value: 'workspace' })).body).toEqual({ success: true });
    expect((await a.get('/api/user/preferences')).body.data.preferences).toEqual({ layout: 'workspace' });
    const other = await h.loginAs(h.admin);
    expect((await other.get('/api/user/preferences')).body.data.preferences).toEqual({});
    await a.delete('/api/user/preferences/layout').expect(200);
    expect((await a.get('/api/user/preferences')).body.data.preferences).toEqual({});
  });

  it('rejects bad value, bad key and oversize value', async () => {
    const a = await h.loginAs(h.limited);
    const bad = await a.put('/api/user/preferences/layout').send({ value: 'grid' });
    expect([bad.status, bad.body.code]).toEqual([400, 'INVALID_PREFERENCE_VALUE']);
    const key = await a.put('/api/user/preferences/foo').send({ value: 1 });
    expect([key.status, key.body.code]).toEqual([400, 'INVALID_PREFERENCE_KEY']);
    const big = await a.put('/api/user/preferences/settings.pins').send({ value: 'x'.repeat(70 * 1024) });
    expect([big.status, big.body.code]).toEqual([413, 'PREFERENCE_TOO_LARGE']);
    // cap is exactly 65,536 JSON bytes (2 quotes + 65,534 chars)
    const edge = await a.put('/api/user/preferences/settings.pins').send({ value: 'x'.repeat(65534) });
    expect(edge.status).toBe(200);
    const over = await a.put('/api/user/preferences/settings.pins').send({ value: 'x'.repeat(65535) });
    expect([over.status, over.body.code]).toEqual([413, 'PREFERENCE_TOO_LARGE']);
  });

  describe('chat.quickMessages (#6930)', () => {
    const KEY = 'chat.quickMessages';
    const PATH = `/api/user/preferences/${KEY}`;
    const ok = { label: 'OK', text: 'All good here' };
    afterEach(() => h.db.deleteUserPreferenceAsync(h.limited.id, KEY));

    it('saves and returns the list, in order, for the signed-in user only', async () => {
      const a = await h.loginAs(h.limited);
      const value = [{ label: '', text: 'On my way' }, ok];
      expect((await a.put(PATH).send({ value })).body).toEqual({ success: true });
      expect((await a.get('/api/user/preferences')).body.data.preferences[KEY]).toEqual(value);
      const other = await h.loginAs(h.admin);
      expect((await other.get('/api/user/preferences')).body.data.preferences[KEY]).toBeUndefined();
    });

    it('accepts each limit and rejects one past it, counting text in bytes', async () => {
      const a = await h.loginAs(h.limited);
      const atLimit = Array.from({ length: 50 }, () => ({ label: 'x'.repeat(32), text: 'é'.repeat(100) }));
      expect((await a.put(PATH).send({ value: atLimit })).status).toBe(200);
      for (const value of [
        [...atLimit, ok],
        [{ label: 'x'.repeat(33), text: 'hi' }],
        [{ label: '', text: 'é'.repeat(101) }],
        [{ label: '', text: '  ' }],
        [{ label: 'no text' }],
        [{ ...ok, extra: 1 }],
        ['hi'],
        { 0: ok },
      ]) {
        expect((await a.put(PATH).send({ value })).status, JSON.stringify(value).slice(0, 60)).toBe(400);
      }
    });

    it('anonymous cannot save', async () => {
      expect((await (await h.loginAs(null)).put(PATH).send({ value: [ok] })).status).toBe(403);
    });
  });

  describe('quick message channels, sort and usage (#6955)', () => {
    const ok = { label: 'OK', text: 'All good here' };
    const names = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
    const cases: Array<[string, unknown[], unknown[]]> = [
      ['chat.quickMessagesByChannel',
        [{}, { gauntlet: [ok], longfast: [] }, Object.fromEntries(names(50).map((c) => [c, [ok]]))],
        [[ok], { '': [ok] }, { '#Gauntlet': [ok] }, { a: [{ label: '', text: '' }] }, { a: 'x' }, Object.fromEntries(names(51).map((c) => [c, []]))]],
      ['chat.quickMessageSort', ['manual', 'usage'], ['other', 1]],
      ['chat.quickMessageUsage',
        [{}, { '': { abc: 1 }, gauntlet: { zz9: 12 } }],
        [[], { a: { abc: 0 } }, { a: { abc: 1.5 } }, { a: { 'not an id': 1 } }, { a: 1 }, Object.fromEntries(names(52).map((c) => [c, {}]))]],
    ];
    afterEach(async () => { for (const [key] of cases) await h.db.deleteUserPreferenceAsync(h.limited.id, key); });

    it.each(cases)('%s accepts valid values and rejects the rest', async (key, good, bad) => {
      const a = await h.loginAs(h.limited);
      const put = async (value: unknown) => (await a.put(`/api/user/preferences/${key}`).send({ value })).status;
      for (const value of good) expect(await put(value), JSON.stringify(value).slice(0, 60)).toBe(200);
      for (const value of bad) expect(await put(value), JSON.stringify(value).slice(0, 60)).toBe(400);
    });
  });

  describe('telemetry.panelOrder (#6829)', () => {
    const KEY = 'telemetry.panelOrder';
    afterEach(() => h.db.deleteUserPreferenceAsync(h.limited.id, KEY));

    it('saves and returns the panel order for the signed-in user only', async () => {
      const a = await h.loginAs(h.limited);
      const value = { sections: ['power', 'environment'], panels: ['!abcd1234|temperature', '!abcd1234|batteryLevel'] };
      expect((await a.put(`/api/user/preferences/${KEY}`).send({ value })).body).toEqual({ success: true });
      expect((await a.get('/api/user/preferences')).body.data.preferences[KEY]).toEqual(value);
      const other = await h.loginAs(h.admin);
      expect((await other.get('/api/user/preferences')).body.data.preferences[KEY]).toBeUndefined();
    });

    it('rejects a malformed order', async () => {
      const a = await h.loginAs(h.limited);
      for (const value of [['a'], { sections: ['power'] }, { sections: [], panels: [1] }, { sections: [], panels: [''] }]) {
        const res = await a.put(`/api/user/preferences/${KEY}`).send({ value });
        expect([res.status, res.body.code]).toEqual([400, 'INVALID_PREFERENCE_VALUE']);
      }
      const many = await a.put(`/api/user/preferences/${KEY}`).send({ value: { sections: [], panels: Array.from({ length: 1001 }, (_, i) => `n${i}|t`) } });
      expect([many.status, many.body.code]).toEqual([400, 'INVALID_PREFERENCE_VALUE']);
    });

    it('anonymous cannot save an order and reads none', async () => {
      const anon = await h.loginAs(null);
      const res = await anon.put(`/api/user/preferences/${KEY}`).send({ value: { sections: [], panels: [] } });
      expect([res.status, res.body.code]).toEqual([403, 'ANONYMOUS_USER']);
      expect((await anon.get('/api/user/preferences')).body.data.preferences).toEqual({});
    });
  });

  describe('per-user caps (200 keys, 1 MB total)', () => {
    const clear = async (userId: number) => {
      for (const k of Object.keys(await h.db.getUserPreferencesAsync(userId))) await h.db.deleteUserPreferenceAsync(userId, k);
    };
    beforeEach(() => clear(h.limited.id));
    afterEach(() => clear(h.limited.id));

    it('rejects a 201st key with 413 PREFERENCES_LIMIT but still updates an existing key', async () => {
      for (let i = 0; i < 200; i++) await h.db.setUserPreferenceAsync(h.limited.id, `workspace.k${i}`, i);
      const a = await h.loginAs(h.limited);
      const extra = await a.put('/api/user/preferences/workspace.extra').send({ value: 1 });
      expect([extra.status, extra.body.code]).toEqual([413, 'PREFERENCES_LIMIT']);
      const update = await a.put('/api/user/preferences/workspace.k7').send({ value: 'changed' });
      expect(update.status).toBe(200);
      expect((await h.db.getUserPreferencesAsync(h.limited.id))['workspace.k7']).toBe('changed');
    });

    it('rejects a write past 1 MB total, counting an overwrite by its change in size', async () => {
      const chunk = 'x'.repeat(65_000); // 65,002 bytes stored
      for (let i = 0; i < 16; i++) await h.db.setUserPreferenceAsync(h.limited.id, `workspace.big${i}`, chunk); // 1,040,032
      const a = await h.loginAs(h.limited);
      const extra = await a.put('/api/user/preferences/workspace.more').send({ value: 'y'.repeat(10_000) });
      expect([extra.status, extra.body.code]).toEqual([413, 'PREFERENCES_LIMIT']);
      // Overwrite: only the change in size counts (+534 bytes → 1,040,566).
      const grow = await a.put('/api/user/preferences/workspace.big0').send({ value: 'x'.repeat(65_534) });
      expect(grow.status).toBe(200);
      // New key: 8,002 bytes → 1,048,568, just under 1,048,576.
      const fits = await a.put('/api/user/preferences/workspace.more').send({ value: 'y'.repeat(8_000) });
      expect(fits.status).toBe(200);
      // Growing it by 18 bytes crosses the cap.
      const over = await a.put('/api/user/preferences/workspace.more').send({ value: 'y'.repeat(8_018) });
      expect([over.status, over.body.code]).toEqual([413, 'PREFERENCES_LIMIT']);
    });
  });

  it('layout-usage is admin only and honours defaultLayout', async () => {
    expect((await (await h.loginAs(h.limited)).get('/api/admin/layout-usage')).status).toBe(403);
    const now = Date.now();
    await h.db.auth.updateUser(h.admin.id, { lastLoginAt: now });
    await h.db.auth.updateUser(h.limited.id, { lastLoginAt: now });
    const admin = await h.loginAs(h.admin);
    const base = (await admin.get('/api/admin/layout-usage')).body.data;
    expect(base.windowDays).toBe(30);
    await h.db.setUserPreferenceAsync(h.limited.id, 'layout', 'workspace');
    const withPref = (await admin.get('/api/admin/layout-usage')).body.data;
    expect(withPref.workspace).toBe(base.workspace + 1);
    expect(withPref.classic).toBe(base.classic - 1);
    await h.db.settings.setSetting('defaultLayout', 'workspace');
    const dflt = (await admin.get('/api/admin/layout-usage')).body.data;
    expect(dflt.classic).toBe(0);
    expect(dflt.workspace + dflt.classic).toBe(withPref.workspace + withPref.classic);
  });

  it('layout-usage excludes deactivated users and logins older than 30 days', async () => {
    const admin = await h.loginAs(h.admin);
    const now = Date.now();
    await h.db.auth.updateUser(h.admin.id, { lastLoginAt: now });
    await h.db.auth.updateUser(h.limited.id, { lastLoginAt: now });
    const total = async () => {
      const d = (await admin.get('/api/admin/layout-usage')).body.data;
      return d.classic + d.workspace;
    };
    const base = await total();
    await h.db.auth.updateUser(h.limited.id, { lastLoginAt: now - 31 * 86_400_000 });
    expect(await total()).toBe(base - 1);
    await h.db.auth.updateUser(h.limited.id, { lastLoginAt: now, isActive: false });
    expect(await total()).toBe(base - 1);
    await h.db.auth.updateUser(h.limited.id, { isActive: true });
  });

  it('GET /api/config no longer carries the removed workspacePreview gate', async () => {
    const res = await (await h.loginAs(null)).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('workspacePreview');
  });

  it('settings POST rejects a non-boolean offerWorkspaceBanner', async () => {
    const admin = await h.loginAs(h.admin);
    const res = await admin.post('/api/settings').send({ offerWorkspaceBanner: 'yes' });
    expect([res.status, res.body.code]).toEqual([400, 'INVALID_BOOLEAN_SETTING']);
    await admin.post('/api/settings').send({ offerWorkspaceBanner: 'true' }).expect(200);
  });

  it('settings POST rejects an invalid defaultLayout', async () => {
    const admin = await h.loginAs(h.admin);
    const res = await admin.post('/api/settings').send({ defaultLayout: 'grid' });
    expect([res.status, res.body.code]).toEqual([400, 'INVALID_SETTING_VALUE']);
    await admin.post('/api/settings').send({ defaultLayout: 'workspace' }).expect(200);
  });
});
