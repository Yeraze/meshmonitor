/**
 * An unnamed primary channel is labelled with its own source's modem preset on
 * every route that lists channels (#7024). `/poll`, `/channels/all`, the
 * unscoped `/channels` and the v1 API used to answer "Primary".
 *
 * Real auth middleware and real SQLite; nothing is sent to a radio.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import pollRoutes from './pollRoutes.js';
import channelRoutes from './channelRoutes.js';
import v1ChannelRoutes from './v1/channels.js';
import { attachSource } from './v1/sourceParam.js';
import { createRouteTestApp, type RouteTestHarness, type SeededUser } from '../test-helpers/routeTestApp.js';
import { optionalAuth } from '../auth/authMiddleware.js';
// Registers the real `fallbackManager` the poll resolves to with no source.
import '../meshtasticManager.js';

interface Row { id: number; name: string; displayName: string; psk?: string }

const NARROW_FAST = '12';
const MEDIUM_FAST = '4';

describe('unnamed primary channel display name (#7024)', () => {
  let harness: RouteTestHarness;
  let A: string;
  let B: string;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => {
        app.use('/', pollRoutes);
        app.use('/channels', channelRoutes);
        app.use('/v1/:sourceId/channels', optionalAuth(), attachSource('channel_0', 'read'), v1ChannelRoutes);
      },
    });
    A = harness.sourceA;
    B = harness.sourceB;
    for (const sourceId of [A, B]) {
      await harness.db.channels.upsertChannel({ id: 0, name: '', psk: 'AQ==', role: 1 }, sourceId);
      await harness.db.channels.upsertChannel({ id: 1, name: 'LongFast', psk: 'AQ==', role: 2 }, sourceId);
    }
    await harness.db.settings.setSetting(`lora.preset.${A}`, NARROW_FAST);
    await harness.db.settings.setSetting(`lora.preset.${B}`, MEDIUM_FAST);
  });

  afterEach(async () => {
    for (const sourceId of [A, B]) await harness.db.settings.deleteSetting(`lora.preset.${sourceId}`);
    await harness.cleanup();
  });

  const SCOPED: Array<[string, (sourceId: string) => string]> = [
    ['/poll', (s) => `/poll?sourceId=${s}`],
    ['/channels', (s) => `/channels?sourceId=${s}`],
    ['/channels/all', (s) => `/channels/all?sourceId=${s}`],
    ['v1 channels', (s) => `/v1/${s}/channels`],
  ];

  const rows = async (user: SeededUser, url: string): Promise<Row[]> => {
    const res = await (await harness.loginAs(user)).get(url);
    expect(res.status).toBe(200);
    return Array.isArray(res.body) ? res.body : res.body.channels ?? res.body.data;
  };
  const labels = (list: Row[]): string[] => list.map((c) => `${c.displayName} #${c.id}`).sort();

  describe.each(SCOPED)('%s', (_name, url) => {
    it('uses the named source\'s own preset and keeps explicit names', async () => {
      expect(labels(await rows(harness.admin, url(A)))).toEqual(['LongFast #1', 'NarrowFast #0']);
      expect(labels(await rows(harness.admin, url(B)))).toEqual(['LongFast #1', 'MediumFast #0']);
    });

    it('leaves the raw name empty', async () => {
      expect((await rows(harness.admin, url(A))).find((c) => c.id === 0)?.name).toBe('');
    });

    it('falls back to Primary for a missing or invalid preset', async () => {
      await harness.db.settings.deleteSetting(`lora.preset.${A}`);
      await harness.db.settings.setSetting(`lora.preset.${B}`, 'not-a-number');
      expect(labels(await rows(harness.admin, url(A)))).toContain('Primary #0');
      expect(labels(await rows(harness.admin, url(B)))).toContain('Primary #0');
    });

    it('labels for a read-only caller without adding channels or the PSK', async () => {
      await harness.grant(harness.limited.id, 'channel_0', 'read', A);
      const list = await rows(harness.limited, url(A));
      expect(labels(list)).toEqual(['NarrowFast #0']);
      expect(list[0]).not.toHaveProperty('psk');
    });
  });

  it.each(['/poll', '/channels', '/channels/all'])('%s with no sourceId labels each row by its own source', async (url) => {
    expect(labels(await rows(harness.admin, url)).filter((l) => l.endsWith('#0'))).toEqual(['MediumFast #0', 'NarrowFast #0']);
  });

  it('v1 single channel', async () => {
    const res = await (await harness.loginAs(harness.admin)).get(`/v1/${A}/channels/0`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: '', displayName: 'NarrowFast' });
  });
});
