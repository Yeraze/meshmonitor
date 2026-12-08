/** Allowed per-user preference keys and value validation (#6365). */
export const MAX_PREFERENCE_BYTES = 65536;
/** Per-user caps: distinct keys, and total stored value bytes across them. */
export const MAX_PREFERENCE_KEYS_PER_USER = 200;
export const MAX_PREFERENCE_TOTAL_BYTES = 1024 * 1024;

const KEY_PATTERNS = [/^workspace\.[a-z0-9.-]{1,64}$/i, /^dashboard\.(overview|[A-Za-z0-9_-]{1,64})$/];

export function isAllowedUserPreferenceKey(key: string): boolean {
  return key === 'layout' || key === 'settings.pins' || KEY_PATTERNS.some(p => p.test(key));
}

/** Returns an error message, or null when valid. The message 'too large' means HTTP 413. */
export function validateUserPreferenceValue(key: string, value: unknown): string | null {
  if (key === 'layout' && value !== 'classic' && value !== 'workspace') {
    return "layout must be 'classic' or 'workspace'";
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
