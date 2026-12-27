/** Allowed per-user preference keys and value validation (#6365). */
import {
  TELEMETRY_PANEL_ORDER_KEY,
  MAX_TELEMETRY_ORDER_SECTIONS,
  MAX_TELEMETRY_ORDER_PANELS,
  MAX_TELEMETRY_ORDER_KEY_LENGTH,
} from '../../utils/telemetryPanelOrder.js';
import {
  QUICK_MESSAGES_BY_CHANNEL_KEY,
  QUICK_MESSAGES_KEY,
  QUICK_MESSAGE_SORT_KEY,
  QUICK_MESSAGE_USAGE_KEY,
  validateQuickMessages,
  validateQuickMessagesByChannel,
  validateQuickMessageSort,
  validateQuickMessageUsage,
} from '../../utils/quickMessages.js';

export const MAX_PREFERENCE_BYTES = 65536;
/** Per-user caps: distinct keys, and total stored value bytes across them. */
export const MAX_PREFERENCE_KEYS_PER_USER = 200;
export const MAX_PREFERENCE_TOTAL_BYTES = 1024 * 1024;

const KEY_PATTERNS = [/^workspace\.[a-z0-9.-]{1,64}$/i, /^dashboard\.(overview|[A-Za-z0-9_-]{1,64})$/];


const QUICK_MESSAGE_VALIDATORS = new Map<string, (value: unknown) => string | null>([
  [QUICK_MESSAGES_KEY, validateQuickMessages],
  [QUICK_MESSAGES_BY_CHANNEL_KEY, validateQuickMessagesByChannel],
  [QUICK_MESSAGE_SORT_KEY, validateQuickMessageSort],
  [QUICK_MESSAGE_USAGE_KEY, validateQuickMessageUsage],
]);

export function isAllowedUserPreferenceKey(key: string): boolean {
  return (
    key === 'layout' ||
    key === 'settings.pins' ||
    key === TELEMETRY_PANEL_ORDER_KEY ||
    QUICK_MESSAGE_VALIDATORS.has(key) ||
    KEY_PATTERNS.some(p => p.test(key))
  );
}

function validateTelemetryPanelOrder(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'telemetry.panelOrder must be an object with sections and panels';
  }
  const { sections, panels } = value as Record<string, unknown>;
  const lists: Array<[string, unknown, number]> = [
    ['sections', sections, MAX_TELEMETRY_ORDER_SECTIONS],
    ['panels', panels, MAX_TELEMETRY_ORDER_PANELS],
  ];
  for (const [name, list, max] of lists) {
    if (!Array.isArray(list)) return `telemetry.panelOrder.${name} must be an array`;
    if (list.length > max) return `telemetry.panelOrder.${name} may hold at most ${max} entries`;
    if (!list.every(k => typeof k === 'string' && k.length > 0 && k.length <= MAX_TELEMETRY_ORDER_KEY_LENGTH)) {
      return `telemetry.panelOrder.${name} must hold non-empty strings of at most ${MAX_TELEMETRY_ORDER_KEY_LENGTH} characters`;
    }
  }
  return null;
}

/** Returns an error message, or null when valid. The message 'too large' means HTTP 413. */
export function validateUserPreferenceValue(key: string, value: unknown): string | null {
  if (key === 'layout' && value !== 'classic' && value !== 'workspace') {
    return "layout must be 'classic' or 'workspace'";
  }
  if (key === TELEMETRY_PANEL_ORDER_KEY) {
    const err = validateTelemetryPanelOrder(value);
    if (err) return err;
  }
  const validateQuickMessageKey = QUICK_MESSAGE_VALIDATORS.get(key);
  if (typeof validateQuickMessageKey === 'function') {
    const err = validateQuickMessageKey(value);
    if (err) return err;
  }
  const json = JSON.stringify(value);
  if (json === undefined) return 'value must be JSON-serializable';
  if (Buffer.byteLength(json, 'utf8') > MAX_PREFERENCE_BYTES) return 'too large';
  return null;
}

/**
 * Would writing `value` to `key` take the user past a per-user cap? `sizes` is
 * the stored byte size of each key the user already has. Overwriting a key
 * counts only the change in size. Returns an error message, or null.
 */
export function checkUserPreferenceQuota(sizes: ReadonlyMap<string, number>, key: string, value: unknown): string | null {
  const existing = sizes.get(key);
  if (existing === undefined && sizes.size >= MAX_PREFERENCE_KEYS_PER_USER) {
    return `at most ${MAX_PREFERENCE_KEYS_PER_USER} preferences per user`;
  }
  let total = 0;
  for (const n of sizes.values()) total += n;
  const next = total - (existing ?? 0) + Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  if (next > MAX_PREFERENCE_TOTAL_BYTES) return `preferences may total at most ${MAX_PREFERENCE_TOTAL_BYTES} bytes per user`;
  return null;
}
