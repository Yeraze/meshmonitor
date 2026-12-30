/**
 * Saved MeshCore Analyzer Observer brokers: the admin-curated list offered in
 * every MeshCore source's "Add a broker" picker, after the built-in presets.
 *
 * Same shape as useMqttBrokerPresets: a small module-level store shared by
 * every editor, loaded on first use and reloaded after each change made here.
 * A caller who may not read the list gets an empty list and
 * `canManage: false`, never an error: the saved entries simply do not appear.
 *
 * The routes answer `ok(res, …)`; `ApiService` returns the raw body, so
 * `data` is unwrapped here.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import apiService from '../services/api';

export interface SavedObserverBroker {
  id: number;
  name: string;
  url: string;
  authMode: 'token' | 'password';
  tokenAudience: string | null;
  verifyTls: boolean;
}

export interface SavedObserverBrokerList {
  canManage: boolean;
  presets: SavedObserverBroker[];
}

export interface SavedObserverBrokerBody {
  name: string;
  url: string;
  authMode: 'token' | 'password';
  tokenAudience: string | null;
  verifyTls: boolean;
}

const EMPTY: SavedObserverBrokerList = { canManage: false, presets: [] };
const BASE = '/api/meshcore-observer-broker-presets';
/** A reload older than this is repeated when another editor mounts. */
const STALE_MS = 30_000;

let snapshot: SavedObserverBrokerList = EMPTY;
let loadedAt = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(next: SavedObserverBrokerList): void {
  snapshot = next;
  for (const l of listeners) l();
}

/** Fetch the list again. Never throws. */
export function reloadSavedObserverBrokers(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const body = await apiService.get<{ data?: SavedObserverBrokerList }>(BASE);
      const data = body?.data;
      emit(data && Array.isArray(data.presets) ? { canManage: data.canManage === true, presets: data.presets } : EMPTY);
    } catch {
      emit(EMPTY);
    } finally {
      loadedAt = Date.now();
      inflight = null;
    }
  })();
  return inflight;
}

/** Tests only: forget the shared list, or seed it. */
export function resetSavedObserverBrokersForTests(seed: SavedObserverBrokerList = EMPTY): void {
  snapshot = seed;
  loadedAt = seed === EMPTY ? 0 : Date.now();
  inflight = null;
}

/** Current list without subscribing (for non-React callers such as the draft reducer). */
export function getSavedObserverBrokers(): SavedObserverBrokerList {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSavedObserverBrokers(): SavedObserverBrokerList {
  const list = useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
  useEffect(() => {
    if (Date.now() - loadedAt > STALE_MS) void reloadSavedObserverBrokers();
  }, []);
  return list;
}

function unwrap<T>(body: { data?: T } | undefined): T {
  return body?.data as T;
}

/** One admin change at a time, with its pending flag; the list reloads after it. */
function useSavedObserverBrokerAction<A, R>(run: (arg: A) => Promise<R>): {
  mutateAsync: (arg: A) => Promise<R>;
  isPending: boolean;
} {
  const [isPending, setPending] = useState(false);
  const mutateAsync = useCallback(
    async (arg: A) => {
      setPending(true);
      try {
        const result = await run(arg);
        await reloadSavedObserverBrokers();
        return result;
      } finally {
        setPending(false);
      }
    },
    [run],
  );
  return { mutateAsync, isPending };
}

const createSaved = async (body: SavedObserverBrokerBody) =>
  unwrap<SavedObserverBroker>(await apiService.post<{ data?: SavedObserverBroker }>(BASE, body));
const deleteSaved = async (id: number) => {
  await apiService.delete(`${BASE}/${id}`);
};

export function useCreateSavedObserverBroker() {
  return useSavedObserverBrokerAction(createSaved);
}

export function useDeleteSavedObserverBroker() {
  return useSavedObserverBrokerAction(deleteSaved);
}
