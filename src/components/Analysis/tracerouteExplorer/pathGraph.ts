/**
 * A→B path graph (#6813) — pure model and layout.
 *
 * Every leg (forward or return) that visits both A and B is cut to the part
 * between them, whoever ran the traceroute. Equal cuts in the same direction
 * are one path; the shown paths merge into one graph with separate SNR
 * figures for each direction of a link. With no A, every leg that reaches B
 * counts from its own start: all routes into one node, as a flow diagram.
 */
import { isNodeKey, median, nodeLabel, nodeLongLabel, pathKey, type ExplorerNodeWire, type ExplorerRun } from './explorerModel';

/** Most-used paths drawn in the graph; the table lists every path. */
export const MAX_GRAPH_PATHS = 12;
/** The same limit for routes into one node, which come from many starts. */
export const MAX_FLOW_PATHS = 24;

/** Longest node label the graph draws in full. */
export const LABEL_CHARS = 14;
export const clipLabel = (s: string) => (s.length > LABEL_CHARS ? `${s.slice(0, LABEL_CHARS - 1)}…` : s);

/**
 * `nodes` with a new `shortName` for each node in `keys` whose label another
 * one shares: its long name, or the shared label plus the end of its ID when
 * the long name, cut to fit the graph, is taken too.
 */
export function withDistinctLabels(
  nodes: Map<string, ExplorerNodeWire>,
  keys: Iterable<string>,
): Map<string, ExplorerNodeWire> {
  const shorts = new Map<string, string>();
  for (const k of keys) if (nodes.has(k)) shorts.set(k, nodeLabel(nodes, k));
  const taken = (label: string, self: string, labelOf: (k: string) => string) =>
    [...shorts.keys()].some(k => k !== self && labelOf(k) === label);
  const shortOf = (k: string) => clipLabel(shorts.get(k)!);
  const longOf = (k: string) => clipLabel(nodeLongLabel(nodes, k));

  const out = new Map(nodes);
  for (const [k, short] of shorts) {
    if (!taken(shortOf(k), k, shortOf)) continue;
    const long = longOf(k);
    const useLong = !taken(long, k, longOf) && !taken(long, k, shortOf);
    const id = k.startsWith('mt:') ? Number(k.slice(3)).toString(16).padStart(8, '0').slice(-4) : k.slice(3, 7);
    out.set(k, { ...nodes.get(k)!, shortName: useLong ? nodeLongLabel(nodes, k) : `${short.slice(0, LABEL_CHARS - 5)} ${id}` });
  }
  return out;
}

export type PathDirection = 'ab' | 'ba';

export interface ObservedPath {
  key: string;
  direction: PathDirection;
  /** Node keys in travel order. */
  nodes: string[];
  /** SNR samples (dB) per hop, measured where the hop arrived. */
  samples: number[][];
  medianSnr: Array<number | null>;
  /** Traceroute legs that took this path. */
  count: number;
  lastSeen: number;
}

const legsOf = (run: ExplorerRun) =>
  [
    [run.forward, run.forwardSnr],
    [run.back, run.backSnr],
  ] as const;

/** Every real node on some leg. */
export function nodesOnLegs(runs: ExplorerRun[]): Set<string> {
  const out = new Set<string>();
  for (const run of runs) for (const [seq] of legsOf(run)) for (const n of seq ?? []) if (isNodeKey(n)) out.add(n);
  return out;
}

/** Nodes that share a leg with `a`, with how many legs they share. */
export function nodesSharingLeg(runs: ExplorerRun[], a: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const run of runs) {
    for (const [seq] of legsOf(run)) {
      if (!seq?.includes(a)) continue;
      for (const n of new Set(seq)) if (n !== a && isNodeKey(n)) out.set(n, (out.get(n) ?? 0) + 1);
    }
  }
  return out;
}

/** Distinct paths between `a` and `b`, or from any node into `b` when `a` is null; most used first. */
export function observedPaths(runs: ExplorerRun[], a: string | null, b: string): ObservedPath[] {
  const map = new Map<string, ObservedPath>();
  if (a === b) return [];
  for (const run of runs) {
    for (const [seq, snr] of legsOf(run)) {
      if (!seq) continue;
      const ia = a === null ? 0 : seq.indexOf(a);
      const ib = seq.indexOf(b);
      if (ia < 0 || ib < 0 || ia === ib) continue;
      const direction: PathDirection = ia < ib ? 'ab' : 'ba';
      const start = Math.min(ia, ib);
      const end = Math.max(ia, ib);
      const nodes = seq.slice(start, end + 1);
      const key = `${direction}:${pathKey(nodes)}`;
      let path = map.get(key);
      if (!path) {
        path = { key, direction, nodes, samples: nodes.slice(1).map(() => []), medianSnr: [], count: 0, lastSeen: 0 };
        map.set(key, path);
      }
      path.count++;
      path.lastSeen = Math.max(path.lastSeen, run.timestamp);
      for (let i = start; i < end; i++) {
        const v = snr[i];
        if (v != null) path.samples[i - start].push(v);
      }
    }
  }
  const paths = [...map.values()];
  for (const p of paths) p.medianSnr = p.samples.map(median);
  return paths.sort((x, y) => y.count - x.count || y.lastSeen - x.lastSeen);
}

export interface LinkSide {
  count: number;
  medianSnr: number | null;
}

export interface GraphNode {
  id: string;
  /** Node key, for the label. */
  nodeKey: string;
  x: number;
  y: number;
}

export interface GraphEdge {
  id: string;
  /** Drawn left end and right end (`from` is nearer A). */
  from: string;
  to: string;
  /** Travelling away from A / back towards A; null when never seen that way. */
  out: LinkSide | null;
  back: LinkSide | null;
  points: Array<{ x: number; y: number }>;
  /** Where the SNR label goes. */
  label: { x: number; y: number };
}

export interface PathGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

const COL = 190;
const ROW = 88;
const PAD_X = 70;
const PAD_Y = 44;

/**
 * Merge paths into one laid-out graph, A at the left and B at the right.
 *
 * A hidden relay or an unresolved hash is not an identity, so each one stays
 * private to its own path instead of merging with another.
 *
 * `alignEnd` places nodes by hops left to B instead of hops from A, for paths
 * that share only their end.
 */
export function buildPathGraph(paths: ObservedPath[], alignEnd = false): PathGraph {
  const nodeKeys = new Map<string, string>();
  const column = new Map<string, number>();
  const links = new Map<string, { from: string; to: string; ab: number[]; ba: number[]; abCount: number; baCount: number }>();

  // 1. Merge. Paths are walked A→B whichever way they were travelled.
  for (const p of paths) {
    const reversed = p.direction === 'ba';
    const seq = reversed ? [...p.nodes].reverse() : p.nodes;
    const samples = reversed ? [...p.samples].reverse() : p.samples;
    const ids = seq.map((n, i) => (isNodeKey(n) ? n : `${p.key}#${i}`));
    ids.forEach((id, i) => {
      nodeKeys.set(id, seq[i]);
      column.set(id, Math.max(column.get(id) ?? 0, alignEnd ? ids.length - 1 - i : i));
    });
    for (let i = 0; i < ids.length - 1; i++) {
      const [x, y] = [ids[i], ids[i + 1]];
      if (x === y) continue;
      const flipped = links.get(`${y}|${x}`);
      const id = flipped ? `${y}|${x}` : `${x}|${y}`;
      let link = flipped ?? links.get(id);
      if (!link) {
        link = { from: x, to: y, ab: [], ba: [], abCount: 0, baCount: 0 };
        links.set(id, link);
      }
      // `ab` is travel from link.from to link.to. x→y is that way unless the link
      // is stored y→x (flipped); a B→A path was travelled y→x (reversed). Both
      // together cancel out.
      if (reversed === !!flipped) {
        link.ab.push(...samples[i]);
        link.abCount += p.count;
      } else {
        link.ba.push(...samples[i]);
        link.baCount += p.count;
      }
    }
  }
  if (nodeKeys.size === 0) return { nodes: [], edges: [], width: 0, height: 0 };
  if (alignEnd) {
    const last = Math.max(...column.values());
    for (const [id, left] of column) column.set(id, last - left);
  }

  // 2. Slots per column. A link that spans columns gets an empty slot in each
  // one it crosses, so it goes around the nodes there instead of through them.
  const columns: string[][] = [];
  const put = (col: number, slot: string) => (columns[col] ??= []).push(slot);
  for (const id of nodeKeys.keys()) put(column.get(id)!, id);
  const edges = [...links.entries()].map(([id, l]) => {
    const swap = column.get(l.from)! > column.get(l.to)!;
    const from = swap ? l.to : l.from;
    const to = swap ? l.from : l.to;
    const side = (count: number, snr: number[]): LinkSide | null => (count ? { count, medianSnr: median(snr) } : null);
    const ab = side(l.abCount, l.ab);
    const ba = side(l.baCount, l.ba);
    const via: string[] = [];
    for (let c = column.get(from)! + 1; c < column.get(to)!; c++) {
      via.push(`${id}@${c}`);
      put(c, `${id}@${c}`);
    }
    return { id, from, to, out: swap ? ba : ab, back: swap ? ab : ba, via };
  });

  // 3. Pixels: every column is centred on the tallest one.
  const tallest = Math.max(...columns.map(c => c?.length ?? 0));
  const at = new Map<string, { x: number; y: number }>();
  columns.forEach((slots, c) => {
    slots.forEach((slot, r) => {
      at.set(slot, { x: PAD_X + c * COL, y: PAD_Y + (r + (tallest - slots.length) / 2) * ROW });
    });
  });

  // Labels must not pile up where links fan out. A link with empty slots is
  // labelled in one, which it has to itself; any other is labelled nearer its
  // end with fewer links.
  const degree = (id: string) => edges.filter(e => e.from === id || e.to === id).length;
  const labelAt = (e: (typeof edges)[number]) => {
    if (e.via.length > 0) return at.get(e.via[Math.floor(e.via.length / 2)])!;
    const [p, q] = [at.get(e.from)!, at.get(e.to)!];
    const f = degree(e.from) > degree(e.to) ? 0.65 : 0.35;
    return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f };
  };

  return {
    nodes: [...nodeKeys].map(([id, nodeKey]) => ({ id, nodeKey, ...at.get(id)! })),
    edges: edges.map(e => {
      const { via, ...edge } = e;
      return { ...edge, points: [e.from, ...via, e.to].map(s => at.get(s)!), label: labelAt(e) };
    }),
    width: PAD_X * 2 + (columns.length - 1) * COL,
    height: PAD_Y * 2 + (tallest - 1) * ROW,
  };
}
