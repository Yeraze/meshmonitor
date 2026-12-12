/**
 * Reloads the app starts itself (logout, Data › Reset) are marked, so the
 * settings leave guard's browser prompt does not ask before them: the person
 * chose the action, and the prompt would only stand in its way.
 */
let marked = false;

/** Marks the next page unload as the app's own. Returns an undo, for a reload that does not happen (a failed logout). */
export function markAppReload(): () => void {
  marked = true;
  return () => {
    marked = false;
  };
}

export const isAppReload = () => marked;

/** Reloads the page as the app's own reload. */
export function reloadApp(): void {
  markAppReload();
  window.location.reload();
}
