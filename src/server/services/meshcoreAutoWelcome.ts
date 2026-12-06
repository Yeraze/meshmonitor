/**
 * MeshCore Auto Welcome (#6224) — parity with the Meshtastic auto-welcome.
 *
 * When a genuinely-new, named contact is discovered on a source, greet it once
 * with a templated message (a DM by default, or a channel post). The decision
 * is a pure function (testable); the MeshCoreManager owns the race lock, the
 * optional pre-send delay, and the actual send.
 *
 * Mesh-safety (the user set these limits, see the #6224 work-up):
 *   - DM to a brand-new node usually FLOODS (no known forwarding path yet), so
 *     each welcome can cost several transmissions mesh-wide. We send ONCE with
 *     no retry-on-miss.
 *   - Welcome-once: a per-source tracked set (meshcoreAutoWelcomeWelcomed) names
 *     every key already greeted, so a re-advert never re-welcomes. Bounded by
 *     the device contact table; same pattern as meshcoreAutoFavoriteNodes.
 *   - Hourly cap: welcomes beyond maxPerHour are DROPPED, not queued, so a wave
 *     of new-node adverts cannot burst. The recent-send timestamps live in
 *     settings (meshcoreAutoWelcomeSendTimes), so the cap survives a restart.
 *     Welcomes still waiting out the pre-send delay hold a reserved slot, so a
 *     burst inside one delay window cannot pass the check before any send is
 *     recorded; the decision is re-run at send time.
 *   - Chat nodes only: Repeaters, Room Servers and Sensors are never greeted.
 *   - Hop gate: skip a node farther than maxHops. A node with no known path
 *     (pathLen null) PASSES the gate — a just-adverted node is usually near and
 *     its path is simply not cached yet — but it still counts against the cap.
 *
 *   - Pre-welcome flood advert (#6738): before each welcome the companion
 *     floods one advert, so the new node can store our contact (a MeshCore DM
 *     is unreadable until the receiver knows the sender). One advert per
 *     welcome EVENT (not per channel), capped at maxPerHour, with the send
 *     times persisted (meshcoreAutoWelcomeAdvertSendTimes) so a restart or a
 *     settings save never resets the cap. Over the advert cap the welcome is
 *     dropped, like the welcome cap.
 *   - Channel target by name (#6739): the saved value is a list of channel
 *     NAMES, resolved to the current slot at send time, so a reorder on the
 *     companion never posts to the wrong channel. A legacy saved index still
 *     works. Each channel counts as one send against the hourly cap.
 *
 * Airtime Cutoff / congestion gating is intentionally OUT OF SCOPE (#6224).
 */
import { logger } from '../../utils/logger.js';
import databaseService from '../../services/database.js';

export const AUTO_WELCOME_DEFAULT_MESSAGE = 'Welcome {NAME} to the mesh!';
export const AUTO_WELCOME_DEFAULT_TARGET = 'dm';
export const AUTO_WELCOME_DEFAULT_MAX_HOPS = 3;
export const AUTO_WELCOME_MAX_HOPS_CEIL = 7;
export const AUTO_WELCOME_DEFAULT_DELAY_SECONDS = 10;
export const AUTO_WELCOME_MAX_DELAY_SECONDS = 600;
export const AUTO_WELCOME_DEFAULT_MAX_PER_HOUR = 6;
export const AUTO_WELCOME_MIN_PER_HOUR = 1;
export const AUTO_WELCOME_MAX_PER_HOUR = 60;
export const AUTO_WELCOME_DEFAULT_ADVERT_WAIT_SECONDS = 60;
export const AUTO_WELCOME_MIN_ADVERT_WAIT_SECONDS = 10;
export const AUTO_WELCOME_MAX_ADVERT_WAIT_SECONDS = 300;
/** Ceiling on how many channels one welcome may post to. */
export const AUTO_WELCOME_MAX_CHANNELS = 16;
/** Longest channel name we store (MeshCore names are 32 bytes on the device). */
export const AUTO_WELCOME_MAX_CHANNEL_NAME = 64;
/** Cap on the tracked-welcomed set so a huge public mesh can't bloat settings. */
export const AUTO_WELCOME_TRACKED_CAP = 2000;

/** Minimal contact shape the decision needs. */
export interface AutoWelcomeContact {
  publicKey: string;
  advName?: string;
  name?: string;
  /** Hop count of the cached route; null/undefined = no known path (will flood). */
  pathLen?: number | null;
  /** MeshCore advert type: 1=Companion, 2=Repeater, 3=Room Server, 4=Sensor; 0/absent = unknown. */
  advType?: number | null;
}

/**
 * Advert types that never show chat, so a welcome DM to them is airtime spent
 * on nobody: Repeater (2), Room Server (3) and Sensor (4). An unknown type
 * (0/absent) is still greeted, since the first adverts often omit it.
 */
const NON_CHAT_ADV_TYPES: ReadonlySet<number> = new Set([2, 3, 4]);

export interface AutoWelcomeSettings {
  enabled: boolean;
  message: string;
  /**
   * 'dm' = direct message to the new node; 'channel' = post to every channel
   * named in `channelNames`. A bare number is a legacy saved channel index
   * (pre-#6739), still honoured.
   */
  target: string;
  /** Channel names to post to when target is 'channel' (#6739). */
  channelNames: string[];
  waitForName: boolean;
  maxHops: number;
  delaySeconds: number;
  maxPerHour: number;
  /** Flood an advert before each welcome, then wait advertWaitSeconds (#6738). */
  advertBeforeWelcome: boolean;
  advertWaitSeconds: number;
}

/** One channel slot of this source, as the name resolver sees it. */
export interface WelcomeChannelSlot {
  index: number;
  name: string;
}

/** A resolved channel post: the current slot and its name (null when unknown, legacy index). */
export interface WelcomeChannelTarget {
  channelIdx: number;
  name: string | null;
}

export type WelcomeDecision =
  | { action: 'send'; text: string; target: 'dm'; sendCount: number }
  | {
      action: 'send';
      text: string;
      target: 'channel';
      channels: WelcomeChannelTarget[];
      /** Saved names with no slot now; skipped with reason channel_missing. */
      missing: string[];
      sendCount: number;
    }
  | { action: 'skip'; reason: string; detail?: string };

/** The display name a contact carries, or null when still nameless. */
export function contactDisplayName(contact: AutoWelcomeContact): string | null {
  // `||` not `??`: firmware reports a nameless contact as "" (#3756).
  return contact.advName || contact.name || null;
}

/**
 * Decode a contact's cached-route hop count. Robust to either a small hop count
 * (2, 3, …) or the packed MeshCore pathLen byte (0xff = direct/0 hops; low 6
 * bits = hops). Returns null when there is no cached path at all.
 */
export function welcomeHopCount(pathLen: number | null | undefined): number | null {
  if (pathLen === null || pathLen === undefined) return null;
  if (pathLen === 0xff) return 0;
  return pathLen & 0x3f;
}

/** Replace the `{NAME}` token (case-insensitive) with the contact's display name. */
export function renderWelcomeMessage(template: string, contact: AutoWelcomeContact): string {
  const name = contactDisplayName(contact) ?? 'neighbor';
  return template.replace(/\{name\}/gi, name);
}

/** How many of the recent send timestamps fall inside the trailing hour from `now`. */
export function sendsInLastHour(sendTimes: number[], now: number): number[] {
  const cutoff = now - 3_600_000;
  return sendTimes.filter((t) => typeof t === 'number' && t > cutoff);
}

/** Label a channel for logs: `2 · #local`, or `2` when the name is unknown. */
export function welcomeChannelLabel(target: WelcomeChannelTarget): string {
  return target.name ? `${target.channelIdx} · ${target.name}` : String(target.channelIdx);
}

/**
 * Resolve the welcome's channel target to current slots. Names match exactly,
 * then case-insensitively. A legacy numeric target maps straight to its slot.
 */
export function resolveWelcomeChannels(
  settings: Pick<AutoWelcomeSettings, 'target' | 'channelNames'>,
  slots: WelcomeChannelSlot[],
): { channels: WelcomeChannelTarget[]; missing: string[] } | { error: 'bad_target' | 'no_channels' } {
  const named = slots.filter((s) => s.name.trim() !== '');
  if (settings.target === 'channel') {
    if (settings.channelNames.length === 0) return { error: 'no_channels' };
    const channels: WelcomeChannelTarget[] = [];
    const missing: string[] = [];
    const seen = new Set<number>();
    for (const raw of settings.channelNames) {
      const wanted = raw.trim();
      if (wanted === '') continue;
      const slot = named.find((s) => s.name.trim() === wanted)
        ?? named.find((s) => s.name.trim().toLowerCase() === wanted.toLowerCase());
      if (!slot) {
        missing.push(wanted);
      } else if (!seen.has(slot.index)) {
        seen.add(slot.index);
        channels.push({ channelIdx: slot.index, name: slot.name });
      }
    }
    return { channels, missing };
  }
  // Legacy: a channel index saved before #6739.
  const idx = Number.parseInt(settings.target, 10);
  // Round-trip check rejects parseInt's partial matches ('2abc', '1.5') as bad targets.
  if (!Number.isInteger(idx) || idx < 0 || String(idx) !== settings.target.trim()) return { error: 'bad_target' };
  const slot = named.find((s) => s.index === idx);
  return { channels: [{ channelIdx: idx, name: slot?.name ?? null }], missing: [] };
}

/**
 * Pure welcome decision. Given the resolved settings, the contact, whether it
 * was already welcomed, and the recent send timestamps, decide whether to send
 * (and the rendered text + target) or skip (with a reason, for logs/tests).
 */
export function decideAutoWelcome(opts: {
  settings: AutoWelcomeSettings;
  contact: AutoWelcomeContact;
  alreadyWelcomed: boolean;
  recentSendTimes: number[];
  now: number;
  /**
   * Welcomes already decided but not yet sent (waiting out the pre-send
   * delay). They count against the hourly cap so a burst of new contacts in
   * one delay window cannot all pass the check before any send is recorded.
   */
  reservedSlots?: number;
  /** This source's channel slots, for resolving a channel target by name. */
  channels?: WelcomeChannelSlot[];
  /**
   * Recent welcome-advert send times. When given and the pre-welcome advert is
   * on, a full advert budget skips with `advert_capped`. Omit it for the final
   * send-time check, after this welcome's own advert was already counted.
   */
  recentAdvertTimes?: number[];
}): WelcomeDecision {
  const { settings, contact, alreadyWelcomed, recentSendTimes, now } = opts;
  const reservedSlots = Math.max(0, opts.reservedSlots ?? 0);
  if (!settings.enabled) return { action: 'skip', reason: 'disabled' };
  if (!contact.publicKey) return { action: 'skip', reason: 'no_public_key' };
  if (alreadyWelcomed) return { action: 'skip', reason: 'already_welcomed' };
  if (contact.advType != null && NON_CHAT_ADV_TYPES.has(contact.advType)) {
    return { action: 'skip', reason: 'not_chat_node' };
  }

  const name = contactDisplayName(contact);
  if (settings.waitForName && !name) return { action: 'skip', reason: 'waiting_for_name' };

  const hops = welcomeHopCount(contact.pathLen);
  // A known path farther than the limit is skipped; an unknown path passes
  // (a fresh advert is usually near, its route just isn't cached yet).
  if (hops !== null && hops > settings.maxHops) return { action: 'skip', reason: 'too_far' };

  let resolved: { channels: WelcomeChannelTarget[]; missing: string[] } | null = null;
  if (settings.target !== 'dm') {
    const r = resolveWelcomeChannels(settings, opts.channels ?? []);
    if ('error' in r) return { action: 'skip', reason: r.error };
    if (r.channels.length === 0) return { action: 'skip', reason: 'channel_missing', detail: r.missing.join(', ') };
    resolved = r;
  }
  // Each channel post is one send against the hourly cap (#6739).
  const sendCount = resolved ? resolved.channels.length : 1;

  if (sendsInLastHour(recentSendTimes, now).length + reservedSlots + sendCount > settings.maxPerHour) {
    return { action: 'skip', reason: 'rate_capped' };
  }
  if (
    settings.advertBeforeWelcome
    && opts.recentAdvertTimes
    && sendsInLastHour(opts.recentAdvertTimes, now).length >= settings.maxPerHour
  ) {
    return { action: 'skip', reason: 'advert_capped' };
  }

  const text = renderWelcomeMessage(settings.message, contact);
  if (!resolved) return { action: 'send', text, target: 'dm', sendCount };
  return { action: 'send', text, target: 'channel', channels: resolved.channels, missing: resolved.missing, sendCount };
}

export function clampMaxHops(value: string | null | undefined): number {
  const n = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(n)) return AUTO_WELCOME_DEFAULT_MAX_HOPS;
  return Math.min(Math.max(n, 0), AUTO_WELCOME_MAX_HOPS_CEIL);
}

export function clampDelaySeconds(value: string | null | undefined): number {
  const n = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(n)) return AUTO_WELCOME_DEFAULT_DELAY_SECONDS;
  return Math.min(Math.max(n, 0), AUTO_WELCOME_MAX_DELAY_SECONDS);
}

export function clampMaxPerHour(value: string | null | undefined): number {
  const n = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(n)) return AUTO_WELCOME_DEFAULT_MAX_PER_HOUR;
  return Math.min(Math.max(n, AUTO_WELCOME_MIN_PER_HOUR), AUTO_WELCOME_MAX_PER_HOUR);
}

export function clampAdvertWaitSeconds(value: string | null | undefined): number {
  const n = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(n)) return AUTO_WELCOME_DEFAULT_ADVERT_WAIT_SECONDS;
  return Math.min(Math.max(n, AUTO_WELCOME_MIN_ADVERT_WAIT_SECONDS), AUTO_WELCOME_MAX_ADVERT_WAIT_SECONDS);
}

function parseKeyArray(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function parseNumberArray(raw: string | null): number[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number') : [];
  } catch {
    return [];
  }
}

/** Read and clamp the per-source Auto Welcome settings. */
export async function readAutoWelcomeSettings(sourceId: string): Promise<AutoWelcomeSettings> {
  const get = (key: string) => databaseService.settings.getSettingForSource(sourceId, key);
  const [
    enabled, message, target, channelNames, waitForName, maxHops, delaySeconds, maxPerHour,
    advertBeforeWelcome, advertWaitSeconds,
  ] = await Promise.all([
    get('meshcoreAutoWelcomeEnabled'),
    get('meshcoreAutoWelcomeMessage'),
    get('meshcoreAutoWelcomeTarget'),
    get('meshcoreAutoWelcomeChannelNames'),
    get('meshcoreAutoWelcomeWaitForName'),
    get('meshcoreAutoWelcomeMaxHops'),
    get('meshcoreAutoWelcomeDelaySeconds'),
    get('meshcoreAutoWelcomeMaxPerHour'),
    get('meshcoreAutoWelcomeAdvertEnabled'),
    get('meshcoreAutoWelcomeAdvertWaitSeconds'),
  ]);
  return {
    enabled: enabled === 'true',
    message: message || AUTO_WELCOME_DEFAULT_MESSAGE,
    target: target || AUTO_WELCOME_DEFAULT_TARGET,
    channelNames: parseKeyArray(channelNames).slice(0, AUTO_WELCOME_MAX_CHANNELS),
    // Default ON: MeshCore reports nameless nodes first, so without this a node
    // would be greeted as "neighbor" before its advert name arrives.
    waitForName: waitForName == null ? true : waitForName === 'true',
    maxHops: clampMaxHops(maxHops),
    delaySeconds: clampDelaySeconds(delaySeconds),
    maxPerHour: clampMaxPerHour(maxPerHour),
    // Default ON (#6738): without our advert a new node often cannot read the DM.
    advertBeforeWelcome: advertBeforeWelcome == null ? true : advertBeforeWelcome === 'true',
    advertWaitSeconds: clampAdvertWaitSeconds(advertWaitSeconds),
  };
}

/** Whether this public key has already been welcomed on this source. */
export async function wasWelcomed(sourceId: string, publicKey: string): Promise<boolean> {
  const set = parseKeyArray(await databaseService.settings.getSettingForSource(sourceId, 'meshcoreAutoWelcomeWelcomed'));
  return set.includes(publicKey.toLowerCase());
}

/** The recent send timestamps (ms) pruned to the trailing hour from `now`. */
export async function recentSendTimes(sourceId: string, now: number): Promise<number[]> {
  const times = parseNumberArray(await databaseService.settings.getSettingForSource(sourceId, 'meshcoreAutoWelcomeSendTimes'));
  return sendsInLastHour(times, now);
}

/** The recent welcome-advert send timestamps (ms) pruned to the trailing hour. */
export async function recentAdvertTimes(sourceId: string, now: number): Promise<number[]> {
  const times = parseNumberArray(await databaseService.settings.getSettingForSource(sourceId, 'meshcoreAutoWelcomeAdvertSendTimes'));
  return sendsInLastHour(times, now);
}

/**
 * Claim one pre-welcome advert slot (#6738): false when maxPerHour adverts
 * already went out in the trailing hour, else persist `now` and return true.
 * Claimed BEFORE the advert is sent, so two welcomes can never both pass the
 * check; a failed send still counts (errs toward fewer adverts). Call it only
 * inside {@link withAutoWelcomeLock}.
 */
export async function claimWelcomeAdvertSlotUnlocked(sourceId: string, maxPerHour: number, now: number): Promise<boolean> {
  const times = await recentAdvertTimes(sourceId, now);
  if (times.length >= maxPerHour) return false;
  times.push(now);
  await databaseService.settings.setSourceSetting(sourceId, 'meshcoreAutoWelcomeAdvertSendTimes', JSON.stringify(times));
  return true;
}

/** This source's channel slots from the synced channel table (no device round trip). */
export async function readWelcomeChannelSlots(sourceId: string): Promise<WelcomeChannelSlot[]> {
  const rows = await databaseService.channels.getAllChannels(sourceId);
  return rows
    .map((r) => ({ index: Number(r.id), name: r.name ?? '' }))
    .filter((r) => Number.isInteger(r.index) && r.index >= 0 && r.name.trim() !== '');
}

/** Per-source promise chain behind {@link withAutoWelcomeLock}. */
const welcomeLocks = new Map<string, Promise<void>>();

/**
 * Run `fn` with this source's Auto Welcome lock held. Every read-decide-reserve
 * step and every read-modify-write of the welcome settings runs through it, so
 * two contacts found at once cannot both read "5 sent" and both send the 6th,
 * and two sends finishing together cannot drop each other's entries. Not
 * re-entrant: never call it (or {@link recordWelcomeSend}) from inside `fn`.
 */
export function withAutoWelcomeLock<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
  const prev = welcomeLocks.get(sourceId) ?? Promise.resolve();
  const run = prev.then(fn);
  const tail = run.then(() => undefined, () => undefined);
  welcomeLocks.set(sourceId, tail);
  void tail.then(() => {
    if (welcomeLocks.get(sourceId) === tail) welcomeLocks.delete(sourceId);
  });
  return run;
}

/**
 * Record a successful welcome: mark the key welcomed (capped set) and append
 * one send timestamp per message sent (`count`, one per channel posted to),
 * pruned to the last hour. Persisted so both the once-guarantee and the hourly
 * cap survive a restart. Serialized per source.
 */
export function recordWelcomeSend(sourceId: string, publicKey: string, now: number, count: number = 1): Promise<void> {
  return withAutoWelcomeLock(sourceId, () => recordWelcomeSendUnlocked(sourceId, publicKey, now, count));
}

async function recordWelcomeSendUnlocked(sourceId: string, publicKey: string, now: number, count: number): Promise<void> {
  const settings = databaseService.settings;
  const key = publicKey.toLowerCase();

  const welcomed = parseKeyArray(await settings.getSettingForSource(sourceId, 'meshcoreAutoWelcomeWelcomed'));
  if (!welcomed.includes(key)) {
    welcomed.push(key);
    // Keep the newest if we somehow exceed the cap (drop oldest).
    const trimmed = welcomed.length > AUTO_WELCOME_TRACKED_CAP ? welcomed.slice(-AUTO_WELCOME_TRACKED_CAP) : welcomed;
    await settings.setSourceSetting(sourceId, 'meshcoreAutoWelcomeWelcomed', JSON.stringify(trimmed));
  }

  const times = sendsInLastHour(parseNumberArray(await settings.getSettingForSource(sourceId, 'meshcoreAutoWelcomeSendTimes')), now);
  for (let n = 0; n < Math.max(1, count); n++) times.push(now);
  await settings.setSourceSetting(sourceId, 'meshcoreAutoWelcomeSendTimes', JSON.stringify(times));
}

/** Manager surface the orchestration needs (kept thin for testability). */
export interface AutoWelcomeManager {
  sourceId: string;
  /** Send a DM (publicKey set) or a channel post (channelIdx set); send once, no retry. */
  sendMessage: (text: string, toPublicKey?: string, channelIdx?: number) => Promise<boolean>;
}

/**
 * Resolve the welcome decision for a freshly-discovered contact. Returns the
 * decision without sending — the manager applies the pre-send delay and does the
 * send, then calls {@link recordWelcomeSend}. Never throws.
 */
export async function resolveAutoWelcome(
  sourceId: string,
  contact: AutoWelcomeContact,
  now: number = Date.now(),
  reservedSlots: number = 0,
  opts: { checkAdvertCap?: boolean } = {},
): Promise<WelcomeDecision> {
  try {
    const settings = await readAutoWelcomeSettings(sourceId);
    if (!settings.enabled) return { action: 'skip', reason: 'disabled' };
    const [alreadyWelcomed, recent, channels, adverts] = await Promise.all([
      wasWelcomed(sourceId, contact.publicKey),
      recentSendTimes(sourceId, now),
      settings.target === 'dm' ? Promise.resolve([]) : readWelcomeChannelSlots(sourceId),
      opts.checkAdvertCap && settings.advertBeforeWelcome ? recentAdvertTimes(sourceId, now) : Promise.resolve(undefined),
    ]);
    return decideAutoWelcome({
      settings, contact, alreadyWelcomed, recentSendTimes: recent, now, reservedSlots, channels, recentAdvertTimes: adverts,
    });
  } catch (err) {
    logger.warn(`[MeshCoreAutoWelcome:${sourceId}] resolve failed: ${(err as Error).message}`);
    return { action: 'skip', reason: 'error' };
  }
}
