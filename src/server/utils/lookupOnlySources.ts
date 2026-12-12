/**
 * Server-side helpers for lookup-only MQTT bridge sources (#6800).
 *
 * The pure predicate is `isLookupOnlySource` in `src/utils/lookupOnlySource.ts`
 * (shared with the frontend); the in-process id set is
 * `src/db/lookupOnlySourceIds.ts`. This module is the one place view code
 * reaches for to drop lookup-only sources from a list it is about to show.
 */
import { isLookupOnlySource } from '../../utils/lookupOnlySource.js';

export { isLookupOnlySource } from '../../utils/lookupOnlySource.js';
export { isLookupOnlySourceId, getLookupOnlySourceIds } from '../../db/lookupOnlySourceIds.js';

/** `sources` without the lookup-only ones. */
export function excludeLookupOnlySources<T extends { type?: unknown; config?: unknown }>(sources: readonly T[]): T[] {
  return sources.filter((s) => !isLookupOnlySource(s));
}
