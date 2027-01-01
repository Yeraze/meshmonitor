/**
 * #7026: channels reordered outside MeshMonitor (the Android app, through a
 * Virtual Node) are noticed at the next config sync. The sync then remapped the
 * bare global automation settings, while every automation reads its own source's
 * (`source:<id>:<key>`), so the selections stayed on the old slots.
 *
 * Runs against the real in-memory database so the key scoping is not mocked.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import databaseService from '../services/database.js';
import { MeshtasticManager } from './meshtasticManager.js';
import type { ChannelSnapshot } from './utils/channelMoveDetection.js';

const A = 'move-src-a';
const B = 'move-src-b';

interface SyncInternals {
  preConfigChannelSnapshot: ChannelSnapshot[];
  processChannelProtobuf(channel: unknown): Promise<void>;
  detectAndMigrateChannelChanges(): Promise<void>;
}

const channel = (index: number, name: string, key: number) => ({
  index,
  role: index === 0 ? 1 : 2,
  settings: { name, psk: new Uint8Array(16).fill(key) },
});

const layout = (...names: Array<[string, number]>) => names.map(([name, key], i) => channel(i, name, key));
const BEFORE = layout(['', 1], ['Alpha', 2], ['Bravo', 3], ['Charlie', 4]);
/** Charlie dragged to slot 1: a three-way rotation. */
const AFTER = layout(['', 1], ['Charlie', 4], ['Alpha', 2], ['Bravo', 3]);

describe('config sync migrates per-source automation channels (#7026)', () => {
  let manager: SyncInternals;
  const get = (sourceId: string, key: string) => databaseService.settings.getSettingForSource(sourceId, key);

  /** What one connection does: snapshot, receive channels, configComplete. */
  const sync = async (channels: unknown[]) => {
    manager.preConfigChannelSnapshot = (await databaseService.channels.getAllChannels(A))
      .map(ch => ({ id: ch.id, psk: ch.psk, name: ch.name }));
    for (const ch of channels) await manager.processChannelProtobuf(ch);
    await manager.detectAndMigrateChannelChanges();
  };

  beforeEach(async () => {
    await databaseService.waitForReady();
    // Baseline layout first: channel rows outlive a deleted source, so this
    // sync can itself look like a move and must not touch the seeded settings.
    manager = new MeshtasticManager(A) as unknown as SyncInternals;
    await sync(BEFORE);
    for (const id of [A, B]) {
      await databaseService.sources.deleteSource(id);
      await databaseService.sources.createSource({ id, name: id, type: 'meshtastic_tcp', config: {}, enabled: true });
      await databaseService.settings.setSourceSettings(id, {
        autoAckChannels: '1,3',
        autoAnnounceChannelIndexes: '[3]',
        timerTriggers: JSON.stringify([{ id: 't', channels: [2] }]),
      });
    }
    await databaseService.settings.setSetting('autoAckChannels', '1,3');
  });

  it('follows the channels on the reordered source only', async () => {
    await sync(AFTER);

    expect(await get(A, 'autoAckChannels')).toBe('2,1');
    expect(await get(A, 'autoAnnounceChannelIndexes')).toBe('[1]');
    expect(JSON.parse((await get(A, 'timerTriggers'))!)[0].channels).toEqual([3]);

    expect(await get(B, 'autoAckChannels')).toBe('1,3');
    expect(await get(B, 'autoAnnounceChannelIndexes')).toBe('[3]');
    expect(await databaseService.settings.getSetting('autoAckChannels')).toBe('1,3');
  });

  it('does not remap again when the same layout syncs again', async () => {
    await sync(AFTER);
    await sync(AFTER);
    expect(await get(A, 'autoAckChannels')).toBe('2,1');
  });
});
