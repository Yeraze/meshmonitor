/**
 * Merge per-source `nodes` rows into one representative row per `nodeNum`
 * for the unified Nodes view (issue #3135).
 *
 * Background: since migration 029 the `nodes` table has a composite PK
 * `(nodeNum, sourceId)`, so a node heard on multiple sources lives as one
 * row per source. The unified consumers (`/api/poll` and `/api/nodes` with
 * no `sourceId`) query the table unscoped, which returns every row. Without
 * a merge step the UI shows the node once per source — and any source that
 * only saw a transit packet has `longName/shortName = null`, so the user
 * sees "Node <nodeNum>" duplicates next to the labeled row.
 *
 * The merge picks the newest row by `lastHeard` (then `updatedAt` as a
 * tiebreaker) and back-fills any empty fields from older rows. The two
 * user-intent booleans (`isFavorite`, `isIgnored`, `favoriteLocked`, and
 * `hideFromMap`) are OR'd across sources so a flag set in any source is
 * honored in the unified view.
 */
import type { DbNode } from '../../db/types.js';
import { pickPositionRecord } from '../../utils/positionSelection.js';
import { isBogusPosition } from '../../utils/nullIsland.js';

const isEmpty = (v: unknown): boolean =>
  v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

export function mergeNodesAcrossSources(rows: DbNode[]): DbNode[] {
  if (rows.length <= 1) return rows;

  const groups = new Map<number, DbNode[]>();
  for (const row of rows) {
    const list = groups.get(row.nodeNum);
    if (list) list.push(row);
    else groups.set(row.nodeNum, [row]);
  }

  const merged: DbNode[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      merged.push(group[0]);
      continue;
    }

    group.sort((a, b) => {
      const lh = (b.lastHeard ?? 0) - (a.lastHeard ?? 0);
      if (lh !== 0) return lh;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });

    const winner: Record<string, any> = { ...group[0] };

    for (let i = 1; i < group.length; i++) {
      const older = group[i] as unknown as Record<string, any>;
      for (const key of Object.keys(older)) {
        if (isEmpty(winner[key]) && !isEmpty(older[key])) {
          winner[key] = older[key];
        }
      }
    }

    /*
     * Position is chosen on its own terms rather than inherited from the
     * newest-`lastHeard` winner (#5292). `lastHeard` moves on ANY traffic, so
     * a source holding an older, coarser fix became "newest" as soon as it
     * heard unrelated chatter, and the unified row flipped to the coarser grid
     * cell with no new position packet behind it. Coordinates, altitude,
     * precision and position timestamp all come from the SAME row, so the
     * merged row never describes a fix that is half one source's and half
     * another's.
     */
    const positioned = group.filter(
      (n) => n.latitude != null && n.longitude != null && !isBogusPosition(n.latitude, n.longitude),
    );
    const bestPosition = pickPositionRecord(positioned);
    if (bestPosition) {
      winner.latitude = bestPosition.latitude;
      winner.longitude = bestPosition.longitude;
      winner.altitude = bestPosition.altitude;
      winner.positionPrecisionBits = bestPosition.positionPrecisionBits;
      winner.positionTimestamp = bestPosition.positionTimestamp;
      // #5364/#5365: the aircraft flag describes THIS position, so it comes
      // from the same row — unconditionally, including null. Otherwise the
      // empty-field backfill loop above could splice in another source's
      // flag for a source that hasn't been classified yet.
      winner.likelyAircraft = bestPosition.likelyAircraft ?? null;
      winner.aircraftBasis = bestPosition.aircraftBasis ?? null;
      winner.groundElevation = bestPosition.groundElevation ?? null;
      winner.heightAboveGround = bestPosition.heightAboveGround ?? null;
      // Phase 2: the aged-out and fixed marks travel with the same row too.
      winner.aircraftAgedOutAt = bestPosition.aircraftAgedOutAt ?? null;
      winner.aircraftFixedAt = bestPosition.aircraftFixedAt ?? null;
      winner.aircraftFixedLatitude = bestPosition.aircraftFixedLatitude ?? null;
      winner.aircraftFixedLongitude = bestPosition.aircraftFixedLongitude ?? null;
      winner.aircraftManualMark = bestPosition.aircraftManualMark ?? null;
      winner.aircraftManualMarkAt = bestPosition.aircraftManualMarkAt ?? null;
      winner.aircraftManualMarkBy = bestPosition.aircraftManualMarkBy ?? null;
    }

    winner.isFavorite = group.some((n) => n.isFavorite === true);
    winner.isIgnored = group.some((n) => n.isIgnored === true);
    winner.favoriteLocked = group.some((n) => n.favoriteLocked === true);
    // #4137: hidden-anywhere -> hidden in the unified view (matches
    // isFavorite/isIgnored semantics above), instead of winner-takes-all by
    // lastHeard. This alone doesn't fully fix stale hides from a since-removed
    // source's orphaned rows — see the all-sources toggle (setNodeHideFromMapAllSourcesAsync)
    // and the source-delete cleanup (purgeAllNodesAsync + migration 122) for that.
    winner.hideFromMap = group.some((n) => n.hideFromMap === true);

    const maxLastHeard = group.reduce(
      (max, n) => Math.max(max, n.lastHeard ?? 0),
      0,
    );
    if (maxLastHeard > 0) winner.lastHeard = maxLastHeard;

    // #6950: a signature any source verified counts for the node.
    if (group.some((n) => n.hasXeddsaSigned)) {
      winner.hasXeddsaSigned = true;
      winner.lastSignedAt = Math.max(0, ...group.map((n) => Number(n.lastSignedAt ?? 0))) || null;
    }

    // #5390: the unified view's First Heard is the earliest any source heard it.
    const firstHeards = group
      .map((n) => Number(n.firstHeard))
      .filter((v) => Number.isFinite(v) && v > 0);
    if (firstHeards.length > 0) winner.firstHeard = Math.min(...firstHeards);

    const maxUpdatedAt = group.reduce(
      (max, n) => Math.max(max, n.updatedAt ?? 0),
      0,
    );
    if (maxUpdatedAt > 0) winner.updatedAt = maxUpdatedAt;

    merged.push(winner as DbNode);
  }

  merged.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return merged;
}
