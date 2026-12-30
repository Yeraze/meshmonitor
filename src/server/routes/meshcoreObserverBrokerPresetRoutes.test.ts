/**
 * Saved MeshCore Analyzer Observer brokers: the CRUD routes and who may use them.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import meshcoreObserverBrokerPresetRoutes, { parseObserverPresetBody } from './meshcoreObserverBrokerPresetRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const FL_MESH = {
  name: 'FL Mesh',
  url: 'wss://mcmqtt.jntconnections.com:443',
  authMode: 'token',
  tokenAudience: 'mcmqtt.jntconnections.com',
  verifyTls: true,
};

describe('parseObserverPresetBody', () => {
  it('accepts a signed-token broker and trims it', () => {
    const { input } = parseObserverPresetBody({ ...FL_MESH, name: '  FL Mesh  ', tokenAudience: ' mcmqtt.jntconnections.com ' });
    expect(input).toEqual({ ...FL_MESH, authMode: 'token' });
  });

  it('accepts a username/password broker with no audience', () => {
    const { input } = parseObserverPresetBody({ name: 'Regional', url: 'mqtts://broker.example.org:8883', authMode: 'password' });
    expect(input).toEqual({
      name: 'Regional',
      url: 'mqtts://broker.example.org:8883',
      authMode: 'password',
      tokenAudience: null,
      verifyTls: true,
    });
  });

  it('defaults to token mode, which needs an audience', () => {
    expect(parseObserverPresetBody({ name: 'x', url: 'wss://a.example:443' }).error).toMatch(/tokenAudience/);
  });

  it.each([
    [{ ...FL_MESH, name: '' }, 'INVALID_INPUT'],
    [{ ...FL_MESH, name: 'x'.repeat(65) }, 'INVALID_INPUT'],
    [{ ...FL_MESH, url: 'https://broker.example' }, 'INVALID_BROKER_URL'],
    [{ ...FL_MESH, url: '' }, 'INVALID_PARAMETER'],
    [{ ...FL_MESH, url: 'mqtts://user:secret@broker.example:8883' }, 'INVALID_BROKER_URL'],
    [{ ...FL_MESH, url: 'user:secret@broker.example:8883' }, 'INVALID_BROKER_URL'],
    [{ ...FL_MESH, url: 'wss://broker.example:443/mqtt?token=secret' }, 'INVALID_BROKER_URL'],
    [{ ...FL_MESH, authMode: 'none' }, 'INVALID_OBSERVER_AUTH_MODE'],
    [{ ...FL_MESH, tokenAudience: 'has space' }, 'INVALID_INPUT'],
    [{ ...FL_MESH, verifyTls: 'yes' }, 'INVALID_INPUT'],
    [null, 'INVALID_INPUT'],
  ])('rejects %j with %s', (body, code) => {
    const result = parseObserverPresetBody(body);
    expect(result.input).toBeUndefined();
    expect(result.code).toBe(code);
  });

  it('keeps a WebSocket path', () => {
    const url = 'wss://us-east.meshomatic.net:443/mqtt';
    expect(parseObserverPresetBody({ ...FL_MESH, url }).input?.url).toBe(url);
  });

  it('keeps verifyTls off when asked', () => {
    expect(parseObserverPresetBody({ ...FL_MESH, verifyTls: false }).input?.verifyTls).toBe(false);
  });
});

describe('meshcore observer broker preset routes', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => app.use('/meshcore-observer-broker-presets', meshcoreObserverBrokerPresetRoutes),
    });
    for (const p of await harness.db.meshcoreObserverBrokerPresets.listAsync()) {
      await harness.db.meshcoreObserverBrokerPresets.deleteAsync(p.id);
    }
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('lets an admin create, list, replace and delete', async () => {
    const admin = await harness.loginAs(harness.admin);

    const created = await admin.post('/meshcore-observer-broker-presets').send(FL_MESH);
    expect(created.status).toBe(200);
    expect(created.body.data).toMatchObject(FL_MESH);
    const id = created.body.data.id;

    const listed = await admin.get('/meshcore-observer-broker-presets');
    expect(listed.status).toBe(200);
    expect(listed.body.data.canManage).toBe(true);
    expect(listed.body.data.presets).toHaveLength(1);

    const replaced = await admin
      .put(`/meshcore-observer-broker-presets/${id}`)
      .send({ ...FL_MESH, name: 'FL Mesh (US)', verifyTls: false });
    expect(replaced.status).toBe(200);
    expect(replaced.body.data).toMatchObject({ id, name: 'FL Mesh (US)', verifyTls: false });

    const deleted = await admin.delete(`/meshcore-observer-broker-presets/${id}`);
    expect(deleted.status).toBe(200);
    expect(await harness.db.meshcoreObserverBrokerPresets.listAsync()).toEqual([]);
  });

  it('refuses a second broker with the same name, ignoring case', async () => {
    const admin = await harness.loginAs(harness.admin);
    await admin.post('/meshcore-observer-broker-presets').send(FL_MESH);
    const dup = await admin.post('/meshcore-observer-broker-presets').send({ ...FL_MESH, name: 'fl mesh' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('OBSERVER_BROKER_PRESET_NAME_TAKEN');
  });

  it('answers 400 for an invalid body and 404 for an unknown id', async () => {
    const admin = await harness.loginAs(harness.admin);
    const bad = await admin.post('/meshcore-observer-broker-presets').send({ ...FL_MESH, url: 'ftp://x' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_BROKER_URL');
    expect((await admin.put('/meshcore-observer-broker-presets/999').send(FL_MESH)).status).toBe(404);
    expect((await admin.delete('/meshcore-observer-broker-presets/999')).status).toBe(404);
    expect((await admin.delete('/meshcore-observer-broker-presets/abc')).status).toBe(400);
  });

  it('lets a user who can edit a source read the list, but not change it', async () => {
    await harness.db.meshcoreObserverBrokerPresets.createAsync({ ...FL_MESH, authMode: 'token' });
    await harness.grant(harness.limited.id, 'sources', 'write', harness.sourceA);
    const user = await harness.loginAs(harness.limited);

    const listed = await user.get('/meshcore-observer-broker-presets');
    expect(listed.status).toBe(200);
    expect(listed.body.data.canManage).toBe(false);
    expect(listed.body.data.presets.map((p: { name: string }) => p.name)).toEqual(['FL Mesh']);

    expect((await user.post('/meshcore-observer-broker-presets').send({ ...FL_MESH, name: 'Other' })).status).toBe(403);
    const id = listed.body.data.presets[0].id;
    expect((await user.delete(`/meshcore-observer-broker-presets/${id}`)).status).toBe(403);
  });

  it('refuses the list to a user with no grant that can edit a broker list', async () => {
    const user = await harness.loginAs(harness.limited);
    const listed = await user.get('/meshcore-observer-broker-presets');
    expect(listed.status).toBe(403);
  });
});
