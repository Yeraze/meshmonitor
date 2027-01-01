/**
 * CoreScope observer count of one of our own MeshCore sends (#7015): the stored
 * shape and its parser. Shared by the server (stores it) and the client (draws it).
 */
export interface MeshCoreObserverReport {
  /** Distinct observers that heard the message. */
  count: number;
  /** Observers per region code, most first. Observers with no region are only in `count`. */
  regions: Array<{ code: string; count: number }>;
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** Parse the `observerReport` column. Null for anything that is not a report. */
export function parseMeshCoreObserverReport(raw: string | null | undefined): MeshCoreObserverReport | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<MeshCoreObserverReport> | null;
    if (!v || !isCount(v.count)) return null;
    const regions = (Array.isArray(v.regions) ? v.regions : [])
      .filter((r) => r && typeof r.code === 'string' && isCount(r.count))
      .map((r) => ({ code: r.code, count: r.count }));
    return { count: v.count, regions };
  } catch {
    return null;
  }
}
