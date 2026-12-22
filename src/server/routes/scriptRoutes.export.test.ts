/**
 * POST /scripts/export input validation (#6365).
 *
 * The body is `{ scripts: string[] }` of `/data/scripts/...` paths. A client
 * that posts script metadata objects instead used to crash the handler
 * (`startsWith` on an object) and get a 500; it must get a 400 envelope.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import scriptRoutes from './scriptRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

describe('POST /scripts/export — input validation', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/api', scriptRoutes) });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('rejects a script entry that is not a path string with 400', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent
      .post('/api/scripts/export')
      .send({ scripts: [{ filename: 'a.js', path: '/data/scripts/a.js' }] });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('INVALID_INPUT');
    expect(typeof res.body.error).toBe('string');
  });

  it('rejects an empty scripts array with 400', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent.post('/api/scripts/export').send({ scripts: [] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_INPUT');
  });

  it('accepts an array of path strings', async () => {
    const agent = await harness.loginAs(harness.admin);
    const res = await agent
      .post('/api/scripts/export')
      .send({ scripts: ['/data/scripts/does-not-exist.js'] });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/zip/);
  });
});
