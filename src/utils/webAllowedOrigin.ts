/** nanopb `max_size:65` leaves 64 bytes; a longer string makes the node reject the whole config. */
export const WEB_ALLOWED_ORIGIN_MAX_BYTES = 64;

/**
 * Whether a value is usable as `NetworkConfig.web_allowed_origin`: empty, or
 * `http(s)://host[:port]` with no path (firmware ignores one trailing slash).
 */
export function isValidWebAllowedOrigin(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  if (new TextEncoder().encode(value).length > WEB_ALLOWED_ORIGIN_MAX_BYTES) return false;
  if (!/^https?:\/\/[^\s/?#@]+\/?$/i.test(value)) return false;
  try {
    return new URL(value).host !== '';
  } catch {
    return false;
  }
}
