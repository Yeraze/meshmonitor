/**
 * Clearing the Auto Delete by Distance home point (#6365). A cleared home used
 * to be refused (or left out by the client), so the old home stayed and the
 * scheduled delete kept measuring from it. An empty value is now stored as
 * "no home", and the delete cycle skips a source with no home.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import settingsRoutes from './settingsRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

describe('autoDeleteByDistance home point on save', () => {
  let harness: RouteTestHarness;
  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/api/settings', settingsRoutes) });
  });
  afterEach(() => harness.cleanup());

  async function save(body: Record<string, string>) {
    const agent = await harness.loginAs(harness.admin);
    return agent.post(`/api/settings?sourceId=${harness.sourceA}`).send(body);
  }
  const stored = (key: string) => harness.db.settings.getSettingForSource(harness.sourceA, key);

  it('an empty lat and lon clear a saved home', async () => {
    expect((await save({ autoDeleteByDistanceLat: '37.98', autoDeleteByDistanceLon: '23.72' })).status).toBe(200);
    expect(await stored('autoDeleteByDistanceLat')).toBe('37.98');

    const res = await save({ autoDeleteByDistanceLat: '', autoDeleteByDistanceLon: '' });
    expect(res.status).toBe(200);
    expect(await stored('autoDeleteByDistanceLat')).toBe('');
    expect(await stored('autoDeleteByDistanceLon')).toBe('');
  });

  it.each([
    ['autoDeleteByDistanceLat', '91'],
    ['autoDeleteByDistanceLat', 'abc'],
    ['autoDeleteByDistanceLon', '-181'],
    ['autoDeleteByDistanceLon', 'abc'],
  ])('still rejects %s = %j', async (key, value) => {
    expect((await save({ [key]: value })).status).toBe(400);
  });
});
