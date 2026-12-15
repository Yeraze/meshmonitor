/**
 * Shared refresh signal for the global script library (`/api/scripts`, #6834).
 *
 * Several panels each fetch the library on their own: the Meshtastic and
 * MeshCore Auto Responder (which also host Script Management), Timer Triggers
 * and Geofence Triggers. Whoever changes the library (import, delete) calls
 * `notifyScriptLibraryChanged()`; every picker adds `useScriptLibraryVersion()`
 * to its fetch effect's deps, so it refetches without a page reload.
 */
import { useSyncExternalStore } from 'react';

let version = 0;
const listeners = new Set<() => void>();

/** Tell every mounted script picker that the library changed. */
export function notifyScriptLibraryChanged(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getVersion = () => version;

/** A counter that changes each time the script library changes. */
export function useScriptLibraryVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}
