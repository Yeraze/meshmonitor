/**
 * MeshCore neighbour SNR history (#6948): shapes and helpers shared by the
 * server route, the Node Details charts and the dashboard chart.
 *
 * A link is one direction: the reporting repeater heard the neighbour.
 */

/** One chart point: the average of the samples in its time bucket. */
export interface NeighborSnrPoint {
  /** Poll time, ms. */
  timestamp: number;
  /** dB */
  snr: number;
  /** Seconds since the repeater had last heard the neighbour, at that poll. */
  lastHeardSecs: number | null;
}

/** One neighbour of a repeater, with stats over the whole range asked for. */
export interface NeighborSnrLink {
  neighborPublicKey: string;
  neighborName: string | null;
  count: number;
  avgSnr: number;
  minSnr: number;
  maxSnr: number;
  lastTimestamp: number;
  /** Oldest first. */
  points: NeighborSnrPoint[];
}

/** How long a sample is kept, the same as trace SNR (#5722). */
export const NEIGHBOR_SNR_RETENTION_HOURS = 24 * 90;
/** Most points per link in one reply; wider ranges average into this many buckets. */
export const NEIGHBOR_SNR_CHART_POINTS = 240;

/**
 * The telemetry type a neighbour link goes by where the app keys a chart by
 * (node, telemetry type): the star, dashboards, the detail view and CSV. No
 * telemetry row carries it; the telemetry window route reads the history table.
 */
const TYPE_PREFIX = 'mc_neighbor_snr_';

export const neighborSnrType = (neighborPublicKey: string): string =>
  `${TYPE_PREFIX}${neighborPublicKey.toLowerCase()}`;

/** The neighbour's key when `type` names a neighbour link, else null. */
export function parseNeighborSnrType(type: string): string | null {
  if (!type.startsWith(TYPE_PREFIX)) return null;
  const key = type.slice(TYPE_PREFIX.length);
  return /^[0-9a-f]{64}$/.test(key) ? key : null;
}

/** Shortest gap that breaks the line (the telemetry charts' rule). */
const MIN_GAP_MS = 3 * 60 * 60 * 1000;

/**
 * Chart rows with a null marker where polling stopped. The poll interval is
 * the user's, so the gap follows the usual spacing of the points.
 */
export function neighborSnrChartData(
  points: readonly NeighborSnrPoint[],
): Array<{ timestamp: number; snr: number | null; lastHeardSecs: number | null }> {
  const steps = points.slice(1).map((p, i) => p.timestamp - points[i].timestamp).sort((a, b) => a - b);
  const gapMs = Math.max(MIN_GAP_MS, (steps[Math.floor((steps.length - 1) / 2)] ?? 0) * 2.5);
  return points.flatMap((p, i) => {
    const next = points[i + 1];
    return next && next.timestamp - p.timestamp > gapMs
      ? [{ ...p }, { timestamp: p.timestamp + 1, snr: null, lastHeardSecs: null }]
      : [{ ...p }];
  });
}
