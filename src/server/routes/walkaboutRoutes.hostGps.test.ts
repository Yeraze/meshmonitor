/**
 * Walkabout host GPS routes (#6604): admin-only setting, readers see only the
 * provider kind, host sessions refuse browser posts. Real harness + repository;
 * the feed is mocked so no socket opens.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: { getManager: () => ({ sourceType: 'meshtastic_tcp' }) },
}));
vi.mock('../services/walkaboutHostGps.js', () => ({
  createHostGpsFeed: () => ({
    stop: () => {},
    status: () => ({ provider: 'gpsd', state: 'connected', lastFixAt: 123, fixAgeMs: 2000, accuracyM: 4, error: null }),
  }),
}));

import walkaboutRoutes from './walkaboutRoutes.js';
import { walkaboutService } from '../services/walkaboutService.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import databaseService from '../../services/database.js';

const GPSD = { provider: 'gpsd', host: 'gpsd.local', port: 2947 };

describe('walkabout host GPS routes', () => {
  let h: RouteTestHarness;
  const url = (src: string) => `/api/sources/${src}/walkabout/host-gps`;
  const sessions = (src: string) => `/api/sources/${src}/walkabout/sessions`;

  beforeEach(async () => {
    h = await createRouteTestApp({ mount: (app) => app.use('/api/sources/:id/walkabout', walkaboutRoutes) });
    await walkaboutService.init();
  });

  afterEach(async () => {
    for (const s of [h.sourceA, h.sourceB]) {
      await h.db.coverageWalkabout.deleteForSource(s);
      walkaboutService.forgetSource(s);
      await databaseService.settings.deleteSourceSettings(s);
    }
    await h.cleanup();
  });

  it('only an admin may set it; a reader sees the provider but not the host', async () => {
    await h.grant(h.limited.id, 'nodes', 'read', h.sourceA);
    const user = await h.loginAs(h.limited);
    expect((await user.put(url(h.sourceA)).send(GPSD)).status).toBe(403);
    expect((await user.get(url(h.sourceA))).body).toEqual({ success: true, data: { provider: 'browser' } });

    const admin = await h.loginAs(h.admin);
    const put = await admin.put(url(h.sourceA)).send(GPSD);
    expect(put.status).toBe(200);
    expect(put.body.data).toEqual({ provider: 'gpsd', config: GPSD });

    expect((await user.get(url(h.sourceA))).body).toEqual({ success: true, data: { provider: 'gpsd' } });
    expect((await admin.get(url(h.sourceA))).body.data).toEqual({ provider: 'gpsd', config: GPSD });
    // Per source: B is untouched.
    expect((await admin.get(url(h.sourceB))).body.data.provider).toBe('browser');
  });

  it('anonymous: 401 on read and write', async () => {
    const anon = await h.loginAs(null);
    expect((await anon.get(url(h.sourceA))).status).toBe(401);
    expect((await anon.put(url(h.sourceA)).send(GPSD)).status).toBe(401);
  });

  it('rejects bad configs and an unknown source', async () => {
    const admin = await h.loginAs(h.admin);
    for (const body of [
      {},
      { provider: 'gpsd', host: 'x', port: 0 },
      { provider: 'gpsd', host: 'bad host!', port: 2947 },
      { provider: 'serial', path: '/etc/passwd', baud: 9600 },
      { provider: 'serial', path: '/dev/../etc/passwd', baud: 9600 },
      { provider: 'serial', path: '/dev/ttyAMA0', baud: 1234 },
    ]) {
      const res = await admin.put(url(h.sourceA)).send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_WALKABOUT');
    }
    expect((await admin.put(url('no-such-source')).send(GPSD)).status).toBe(404);
  });

  it('a host session starts only when set up, reports feed status, and refuses browser posts', async () => {
    const admin = await h.loginAs(h.admin);
    const bad = await admin.post(sessions(h.sourceA)).send({ positionSource: 'satellite' });
    expect(bad.status).toBe(400);
    const none = await admin.post(sessions(h.sourceA)).send({ positionSource: 'host' });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('WALKABOUT_HOST_GPS_UNCONFIGURED');

    await admin.put(url(h.sourceA)).send(GPSD);
    const start = await admin.post(sessions(h.sourceA)).send({ positionSource: 'host' });
    expect(start.status).toBe(200);
    expect(start.body.data.session.positionSource).toBe('host');
    const id = start.body.data.session.id;

    const live = await admin.get(`${sessions(h.sourceA)}/live`);
    expect(live.body.data.hostGps).toEqual({ provider: 'gpsd', state: 'connected', lastFixAt: 123, fixAgeMs: 2000, accuracyM: 4, error: null });
    expect(JSON.stringify(live.body)).not.toContain('gpsd.local');

    const post = await admin.post(`${sessions(h.sourceA)}/${id}/samples`).send({
      samples: [{ latitude: 40, longitude: -75, accuracyM: 5, deviceFixAt: Date.now(), ageMs: 0 }],
    });
    expect(post.status).toBe(409);
    expect(post.body.code).toBe('WALKABOUT_HOST_GPS_SESSION');
    expect((await admin.post(`${sessions(h.sourceA)}/${id}/stop`).send({})).status).toBe(200);
  });

  it('a browser session reports positionSource browser and no host status', async () => {
    const admin = await h.loginAs(h.admin);
    const start = await admin.post(sessions(h.sourceA)).send({});
    expect(start.body.data.session.positionSource).toBe('browser');
    expect((await admin.get(`${sessions(h.sourceA)}/live`)).body.data.hostGps).toBeNull();
  });
});
