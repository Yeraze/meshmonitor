/**
 * Quick messages (#6930): a user's saved chat templates, shared by the
 * composer and the server's preference validation. Pure: no DOM, no Node APIs.
 *
 * Stored per user under `chat.quickMessages` as an ordered `{ label, text }[]`.
 * A blank label means "show the text". The text limit is one Meshtastic packet,
 * so a template never has to be split into several sends.
 */
import { MESHTASTIC_MAX_TEXT_BYTES } from './messageSplitLimits.js';
import { getUtf8ByteLength } from './text.js';

export const QUICK_MESSAGES_KEY = 'chat.quickMessages';
export const MAX_QUICK_MESSAGES = 50;
export const MAX_QUICK_MESSAGE_LABEL_LENGTH = 32;
export const MAX_QUICK_MESSAGE_TEXT_BYTES = MESHTASTIC_MAX_TEXT_BYTES;
/** How many templates show as chips above the compose box: the first ones in the user's order. */
export const QUICK_MESSAGE_CHIPS = 4;

export interface QuickMessage {
  label: string;
  text: string;
}

function isQuickMessage(v: unknown): v is QuickMessage {
  if (typeof v !== 'object' || v === null) return false;
  const { label, text } = v as Record<string, unknown>;
  return typeof label === 'string' && typeof text === 'string' && text.trim() !== '';
}

/** Read a stored value; malformed entries are dropped. */
export function parseQuickMessages(value: unknown): QuickMessage[] {
  return Array.isArray(value) ? value.filter(isQuickMessage).map(({ label, text }) => ({ label, text })) : [];
}

/** Returns an error message, or null when `value` may be stored. */
export function validateQuickMessages(value: unknown): string | null {
  if (!Array.isArray(value)) return `${QUICK_MESSAGES_KEY} must be an array`;
  if (value.length > MAX_QUICK_MESSAGES) return `${QUICK_MESSAGES_KEY} may hold at most ${MAX_QUICK_MESSAGES} entries`;
  for (const entry of value) {
    if (!isQuickMessage(entry) || Object.keys(entry).length !== 2) {
      return `${QUICK_MESSAGES_KEY} entries must be { label, text } with a non-empty text`;
    }
    if (entry.label.length > MAX_QUICK_MESSAGE_LABEL_LENGTH) {
      return `${QUICK_MESSAGES_KEY} labels may be at most ${MAX_QUICK_MESSAGE_LABEL_LENGTH} characters`;
    }
    if (getUtf8ByteLength(entry.text) > MAX_QUICK_MESSAGE_TEXT_BYTES) {
      return `${QUICK_MESSAGES_KEY} texts may be at most ${MAX_QUICK_MESSAGE_TEXT_BYTES} bytes`;
    }
  }
  return null;
}

/** Lists for single channels (#6955): channel key → its own list, used instead of the shared one. */
export const QUICK_MESSAGES_BY_CHANNEL_KEY = 'chat.quickMessagesByChannel';
/** `usage` shows the most used first; anything else is the user's own order. */
export const QUICK_MESSAGE_SORT_KEY = 'chat.quickMessageSort';
/** Picks per conversation: channel key (or `''` for direct messages) → message id → count. */
export const QUICK_MESSAGE_USAGE_KEY = 'chat.quickMessageUsage';
export const MAX_QUICK_MESSAGE_CHANNELS = 50;
const MAX_CHANNEL_KEY_LENGTH = 64;
/** Direct messages have a scope of their own, hence the + 1. */
const MAX_USAGE_SCOPES = MAX_QUICK_MESSAGE_CHANNELS + 1;

export type QuickMessageUsage = Record<string, Record<string, number>>;

/**
 * A channel's identity for quick messages: its name, without case or a leading
 * `#`. By name and not slot, so a list works on every source and survives the
 * channel moving to another slot.
 */
export function quickMessageChannelKey(name: string | undefined): string {
  return (name ?? '').trim().replace(/^#/, '').toLowerCase().slice(0, MAX_CHANNEL_KEY_LENGTH);
}

/** Short id of a message text (FNV-1a), so the counts stay small. Editing the text starts a new count. */
export function quickMessageId(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** The channel's own list, or null when it uses the shared one. An empty own list is valid. */
export function parseChannelQuickMessages(value: unknown, channelKey: string): QuickMessage[] | null {
  if (channelKey === '' || !isRecord(value) || !Object.hasOwn(value, channelKey)) return null;
  return parseQuickMessages(value[channelKey]);
}

export function parseQuickMessageUsage(value: unknown): QuickMessageUsage {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((e): e is [string, Record<string, unknown>] => isRecord(e[1]))
      .map(([scope, counts]) => [scope, Object.fromEntries(Object.entries(counts).filter((e): e is [string, number] => isCount(e[1])))]),
  );
}

/** Most used first. Ties and unused messages keep the user's own order. */
export function sortByUsage(list: readonly QuickMessage[], usage: QuickMessageUsage, scope: string): QuickMessage[] {
  const counts = new Map(Object.entries(usage[scope] ?? {}));
  const count = (m: QuickMessage) => counts.get(quickMessageId(m.text)) ?? 0;
  return [...list].sort((a, b) => count(b) - count(a));
}

/** Count one pick. Counts of messages no longer in `list` go, and so does the oldest scope past the cap. */
export function countQuickMessagePick(
  usage: QuickMessageUsage, scope: string, text: string, list: readonly QuickMessage[],
): QuickMessageUsage {
  const ids = new Set(list.map((m) => quickMessageId(m.text)));
  const { [scope]: before = {}, ...others } = usage;
  const counts = Object.fromEntries(Object.entries(before).filter(([id]) => ids.has(id)));
  const id = quickMessageId(text);
  counts[id] = (counts[id] ?? 0) + 1;
  // Written last, so the first entries are the ones picked from longest ago.
  return Object.fromEntries([...Object.entries(others).slice(-(MAX_USAGE_SCOPES - 1)), [scope, counts]]);
}

export function validateQuickMessagesByChannel(value: unknown): string | null {
  if (!isRecord(value)) return `${QUICK_MESSAGES_BY_CHANNEL_KEY} must be an object`;
  const entries = Object.entries(value);
  if (entries.length > MAX_QUICK_MESSAGE_CHANNELS) return `${QUICK_MESSAGES_BY_CHANNEL_KEY} may hold at most ${MAX_QUICK_MESSAGE_CHANNELS} channels`;
  for (const [key, list] of entries) {
    if (key === '' || key !== quickMessageChannelKey(key)) return `${QUICK_MESSAGES_BY_CHANNEL_KEY} has an invalid channel name`;
    const err = validateQuickMessages(list);
    if (err) return err;
  }
  return null;
}

export function validateQuickMessageSort(value: unknown): string | null {
  return value === 'manual' || value === 'usage' ? null : `${QUICK_MESSAGE_SORT_KEY} must be manual or usage`;
}

export function validateQuickMessageUsage(value: unknown): string | null {
  const valid = isRecord(value) &&
    Object.keys(value).length <= MAX_USAGE_SCOPES &&
    Object.entries(value).every(([scope, counts]) =>
      scope === quickMessageChannelKey(scope) &&
      isRecord(counts) &&
      Object.keys(counts).length <= MAX_QUICK_MESSAGES &&
      Object.entries(counts).every(([id, n]) => /^[0-9a-z]{1,7}$/.test(id) && isCount(n)));
  return valid ? null : `${QUICK_MESSAGE_USAGE_KEY} must map channels to counts per message`;
}
