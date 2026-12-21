/**
 * Unified Messages picker lists MeshCore keyed channels (#6908): a MeshCore
 * Channel Database key (or another source's slot key) that decrypted messages
 * on a source gets a picker entry, merged by name with any real slot of the
 * same name, and is never sendable. Meshtastic Channel Database rows are not
 * listed under MeshCore sources.
 *
 * Real auth middleware and real SQL via the route harness.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import unifiedRoutes from './unifiedRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { channelKeyFingerprint, keyedChannelIndex } from '../services/meshcoreFrameIngest.js';
import { CHANNEL_DB_OFFSET } from '../constants/meshtastic.js';

const MC1 = 'rt-mc1-6908';
const MC2 = 'rt-mc2-6908';
const SECRET = 'fedcba9876543210fedcba9876543210';
const FP = channelKeyFingerprint(SECRET);
const IDX = keyedChannelIndex(SECRET);
const T0 = 1_760_000_000_000;

type Group = { name: string; sources: Array<{ sourceId: string; channelNumber: number }> };

describe('Unified picker: MeshCore keyed channels (#6908)', () => {
  let harness: RouteTestHarness;
  const vcIds: number[] = [];

  beforeEach(async () => {
    harness = await createRouteTestApp({
      useOptionalAuth: false,
      mount: (app) => app.use('/api/unified', unifiedRoutes),
    });
    for (const id of [MC1, MC2]) {
      await harness.db.sources.deleteSource(id).catch(() => {});
      await harness.db.sources.createSource({ id, name: id, type: 'meshcore', config: {}, enabled: true });
      await harness.db.meshcore.deleteAllMessagesForSource(id);
    }
    vcIds.push(await harness.db.channelDatabase.createAsync({
      name: 'Hiking', psk: Buffer.from(SECRET, 'hex').toString('base64'), pskLength: 16,
      protocol: 'meshcore', isEnabled: true,
    }));
    vcIds.push(await harness.db.channelDatabase.createAsync({
      name: 'MtOnly6908', psk: crypto.randomBytes(16).toString('base64'), pskLength: 16, isEnabled: true,
    }));
    // MC1 decrypted a message with the Channel Database key; MC2 holds a real
    // slot of the same name (different key).
    await harness.db.meshcore.insertMessage({
      id: 'mc1_keyed_6908', fromPublicKey: `channel-${IDX}`, fromName: 'Alice',
      text: 'keyed hello', timestamp: T0, messageType: 'channel',
      keyFingerprint: FP, createdAt: T0,
    }, MC1);
    await harness.db.channels.upsertChannel({ id: 2, name: 'hiking', role: 2 }, MC2);
  });

  afterEach(async () => {
    for (const id of vcIds.splice(0)) await harness.db.channelDatabase.deleteAsync(id).catch(() => {});
    for (const id of [MC1, MC2]) {
      await harness.db.meshcore.deleteAllMessagesForSource(id).catch(() => {});
      await harness.db.sources.deleteSource(id).catch(() => {});
    }
    await harness.cleanup();
  });

  const channels = async (user: Parameters<RouteTestHarness['loginAs']>[0]): Promise<Group[]> => {
    const res = await (await harness.loginAs(user)).get('/api/unified/channels');
    expect(res.status).toBe(200);
    return res.body;
  };

  it('lists the keyed channel and merges it with a same-name slot', async () => {
    const hiking = (await channels(harness.admin)).find((g) => g.name.toLowerCase() === 'hiking');
    expect(hiking).toBeDefined();
    expect(hiking!.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: MC1, channelNumber: IDX }),
      expect.objectContaining({ sourceId: MC2, channelNumber: 2 }),
    ]));
  });

  it('does not list Meshtastic Channel Database rows under MeshCore sources', async () => {
    const mt = (await channels(harness.admin)).find((g) => g.name === 'MtOnly6908');
    expect(mt).toBeDefined();
    expect(mt!.sources.some((r) => r.sourceId === MC1 || r.sourceId === MC2)).toBe(false);
    expect(mt!.sources.every((r) => r.channelNumber >= CHANNEL_DB_OFFSET)).toBe(true);
  });

  it('hides the keyed channel from a viewer without messages:read on the source', async () => {
    const groups = await channels(harness.limited);
    expect(groups.flatMap((g) => g.sources).some((r) => r.sourceId === MC1)).toBe(false);
  });

  it('hides the keyed channel from a viewer with messages:read but no key access', async () => {
    await harness.grant(harness.limited.id, 'messages', 'read', MC1);
    await harness.grant(harness.limited.id, 'messages', 'read', MC2);
    const refs = (await channels(harness.limited)).flatMap((g) => g.sources);
    // The real slot on MC2 is readable, so the gate is the key check, not the source grant.
    expect(refs.some((r) => r.sourceId === MC2 && r.channelNumber === 2)).toBe(true);
    expect(refs.some((r) => r.sourceId === MC1 && r.channelNumber === IDX)).toBe(false);
  });

  it('marks the keyed ref not sendable', async () => {
    const res = await (await harness.loginAs(harness.admin)).get('/api/unified/senders');
    expect(res.status).toBe(200);
    const refs = (res.body.data.channels as Array<{ sources: Array<Record<string, unknown>> }>)
      .flatMap((g) => g.sources);
    expect(refs.find((r) => r.sourceId === MC1 && r.channelNumber === IDX))
      .toMatchObject({ canSend: false, sendBlockedReason: 'VIRTUAL_CHANNEL', reactionsOutbound: null });
  });

  it('the picked name returns the keyed messages', async () => {
    const res = await (await harness.loginAs(harness.admin)).get('/api/unified/messages?channel=Hiking');
    expect(res.status).toBe(200);
    expect(res.body.map((m: { text: string }) => m.text)).toContain('keyed hello');
  });
});
