/**
 * MeshCore path segments learned passively from received relay paths
 * (`GET /api/sources/:id/meshcore/path-links`). Pure helpers shared by every
 * map that draws them under "Show Paths".
 */

/** One stored path segment, as the API returns it. */
export interface MeshCorePathLinkDto {
  nodeAPublicKey: string;
  nodeBPublicKey: string;
  observations: number;
  /** ms */
  firstSeenAt: number;
  /** ms */
  lastSeenAt: number;
}

/**
 * One segment per unordered pair. The same pair from several sources (the
 * Unified map) adds up its observations and keeps the newest time.
 */
export function mergeMeshCorePathLinks(links: readonly MeshCorePathLinkDto[]): MeshCorePathLinkDto[] {
  const byPair = new Map<string, MeshCorePathLinkDto>();
  for (const l of links) {
    if (typeof l?.nodeAPublicKey !== 'string' || typeof l?.nodeBPublicKey !== 'string') continue;
    const a = l.nodeAPublicKey.toLowerCase();
    const b = l.nodeBPublicKey.toLowerCase();
    if (a === b) continue;
    const [x, y] = a < b ? [a, b] : [b, a];
    const key = `${x}|${y}`;
    const cur = byPair.get(key);
    const obs = Number(l.observations) || 0;
    const first = Number(l.firstSeenAt) || 0;
    const last = Number(l.lastSeenAt) || 0;
    if (cur) {
      cur.observations += obs;
      cur.firstSeenAt = Math.min(cur.firstSeenAt, first);
      cur.lastSeenAt = Math.max(cur.lastSeenAt, last);
    } else {
      byPair.set(key, { nodeAPublicKey: x, nodeBPublicKey: y, observations: obs, firstSeenAt: first, lastSeenAt: last });
    }
  }
  return [...byPair.values()];
}

/** Line weight and opacity grow with the observation count (log scale). */
export function meshcorePathLinkStyle(observations: number): { weight: number; opacity: number; dashArray: string } {
  const n = Math.max(1, Number(observations) || 1);
  const scale = Math.min(1, Math.log10(n) / 2); // 1 → 0, 10 → 0.5, 100+ → 1
  return {
    weight: 1.5 + 2 * scale,
    opacity: 0.45 + 0.45 * scale,
    dashArray: '2 6',
  };
}

/** Short relative age ("45 s", "12 min", "3 h", "2 d"). */
export function formatPathLinkAge(lastSeenAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - lastSeenAt) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
