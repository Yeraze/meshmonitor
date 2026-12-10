/**
 * Which of a device's settings categories hold queued radio edits.
 * The frame that owns the save queue publishes here; the settings list reads it,
 * because the desktop sidebar is drawn by the shell outside that frame.
 * In memory only, like remoteTargetStore.
 */
import { useSyncExternalStore } from 'react';

const NONE: ReadonlySet<string> = new Set();
const dirty = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();

export function setDirtyCategories(sourceId: string, ids: readonly string[]): void {
  const prev = dirty.get(sourceId) ?? NONE;
  // Same ids, same Set: useSyncExternalStore re-renders (and would loop) on a new reference.
  if (prev.size === new Set(ids).size && ids.every((id) => prev.has(id))) return;
  if (ids.length === 0) dirty.delete(sourceId);
  else dirty.set(sourceId, new Set(ids));
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function useDirtyCategories(sourceId: string): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => dirty.get(sourceId) ?? NONE);
}
