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
