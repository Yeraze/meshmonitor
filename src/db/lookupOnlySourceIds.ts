/**
 * In-process set of lookup-only source ids (#6800).
 *
 * `SourcesRepository` refreshes it on every full source read and after every
 * source write, so it tracks the `sources` table without a query of its own.
 * Read paths that only hold a source id (the cross-source `ALL_SOURCES` node
 * reads, the aircraft schedulers) use it to leave lookup-only rows out.
 *
 * Pure config check lives in `src/utils/lookupOnlySource.ts`.
 */
import { isLookupOnlySource } from '../utils/lookupOnlySource.js';

let ids: readonly string[] = [];
let idSet: ReadonlySet<string> = new Set();

/** Replace the set from a full list of source rows. */
export function syncLookupOnlySourceIds(sources: ReadonlyArray<{ id: string; type?: unknown; config?: unknown }>): void {
  const next = sources.filter((s) => isLookupOnlySource(s)).map((s) => s.id).sort();
  if (next.length === ids.length && next.every((id, i) => id === ids[i])) return;
  ids = next;
  idSet = new Set(next);
}

/** Every lookup-only source id, sorted. Empty when there are none. */
export function getLookupOnlySourceIds(): readonly string[] {
  return ids;
}

export function isLookupOnlySourceId(sourceId: string | null | undefined): boolean {
  return !!sourceId && idSet.has(sourceId);
}

/** Test hook: forget every id. */
export function resetLookupOnlySourceIdsForTest(): void {
  ids = [];
  idSet = new Set();
}
