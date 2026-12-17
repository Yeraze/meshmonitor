/**
 * Recently sent custom tapback emojis (#6858), kept per browser in
 * localStorage, newest first. Only emojis sent through the custom input are
 * recorded; both pickers show them in a "Recent" row for one-tap reuse.
 */
export const TAPBACK_RECENTS_KEY = 'meshmonitor_tapback_recents';
export const TAPBACK_RECENTS_MAX = 8;

export function readTapbackRecents(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TAPBACK_RECENTS_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((e): e is string => typeof e === 'string').slice(0, TAPBACK_RECENTS_MAX) : [];
  } catch {
    return [];
  }
}

export function addTapbackRecent(emoji: string): void {
  const next = [emoji, ...readTapbackRecents().filter((e) => e !== emoji)].slice(0, TAPBACK_RECENTS_MAX);
  try {
    localStorage.setItem(TAPBACK_RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: recents are a convenience only.
  }
}

/** Recents worth showing: allowed here and not already in the picker's set. */
export function visibleTapbackRecents(shown: string[], isAllowed: (emoji: string) => boolean): string[] {
  return readTapbackRecents().filter((e) => !shown.includes(e) && isAllowed(e));
}
