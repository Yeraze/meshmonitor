/**
 * Firmware replaces a whole config section on save, so a field the form does
 * not know (or a newer firmware added) is cleared if we leave it out (#6947).
 * Start from what the node last reported and lay the submitted fields on top.
 */
export function preserveConfigFields<T extends object>(stored: unknown, submitted: T): T {
  if (!stored || typeof stored !== 'object') return submitted;
  return { ...(stored as object), ...submitted };
}
