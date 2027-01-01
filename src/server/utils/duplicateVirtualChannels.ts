/**
 * Virtual channels that only repeat a radio slot (#7025).
 *
 * A server-decrypted message that belongs to a radio slot is stored on that
 * slot and again, as a `_dbchan` copy, on the entry's virtual channel (#2375,
 * #2413). In a single source's view that lists one channel twice and counts its
 * unread messages twice. The unified view and the stored rows stay as they are.
 */
import databaseService from '../../services/database.js';
import { CHANNEL_DB_OFFSET } from '../constants/meshtastic.js';
import { matchDeviceChannelForDbChannel } from './deviceChannelMatch.js';
import { loadChannelPresetNames } from './unifiedChannelNames.js';
import { canReadVirtualChannel, type ReadableVirtualIds } from './virtualChannelPermissions.js';

/** The row check runs with polling, so its answer is kept this long. */
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; duplicate: Promise<boolean> }>();

/** For tests: forget every cached answer. */
export function clearDuplicateVirtualChannelCache(): void {
  cache.clear();
}

function onlyRepeatsSlots(sourceId: string, channel: number, slots: number[]): Promise<boolean> {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now - entry.at >= CACHE_MS) cache.delete(key);
  }
  const key = `${sourceId}|${channel}|${slots.join(',')}`;
  const hit = cache.get(key);
  if (hit) return hit.duplicate;
  const duplicate = databaseService.messages
    .hasRowsWithoutOriginal(channel, slots, sourceId)
    .then((has) => !has);
  cache.set(key, { at: now, duplicate });
  duplicate.catch(() => cache.delete(key));
  return duplicate;
}

/**
 * The virtual channel numbers to leave out of this viewer's view of one source:
 * the entry matches an active slot the viewer can read, by name and key, and
 * every message stored on it has its original on such a slot. Anything else
 * stays visible, so no message becomes unreachable.
 */
export async function loadDuplicateVirtualChannels(
  sourceId: string,
  canReadSlot: (slot: number) => boolean,
  readableVirtual: ReadableVirtualIds,
): Promise<number[]> {
  // An MQTT source has no radio slots; its virtual channels are the real list.
  const source = await databaseService.sources.getSource(sourceId);
  if (source?.type !== 'meshtastic_tcp') return [];

  const deviceChannels = await databaseService.channels.getAllChannels(sourceId);
  const readable = deviceChannels.filter((c) => c.role !== 0 && canReadSlot(c.id));
  if (!readable.some((c) => c.psk)) return [];

  const [entries, presetNameOf] = await Promise.all([
    databaseService.channelDatabase.getAllAsync(),
    loadChannelPresetNames(readable, () => sourceId),
  ]);
  const primary = readable.find((c) => c.id === 0);
  const presetName = primary ? presetNameOf(primary) : null;
  const slots = readable.map((c) => c.id).sort((a, b) => a - b);

  const candidates = entries
    .filter((e) => e.id != null && canReadVirtualChannel(e.id, readableVirtual))
    .filter((e) => matchDeviceChannelForDbChannel(e, readable, presetName))
    .map((e) => CHANNEL_DB_OFFSET + e.id!);
  const duplicate = await Promise.all(candidates.map((c) => onlyRepeatsSlots(sourceId, c, slots)));
  return candidates.filter((_, i) => duplicate[i]);
}
