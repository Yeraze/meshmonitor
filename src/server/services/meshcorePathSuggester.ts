/**
 * MeshCore DM path suggester (#6634).
 *
 * Builds a repeater link graph from evidence the source already holds, scores
 * each link, and runs a cheapest-path search from our own node to a contact.
 * The result is a SUGGESTION only: the UI offers it with one-click apply
 * through the existing out-path route. Nothing here transmits.
 *
 * Evidence, per link (undirected; MeshCore links are not always symmetric, so
 * a link heard only one way is still weaker than one a delivered DM used):
 *  - heard routes: relay chains on messages and packet-log rows our radio
 *    received (sender → h1 → … → hn → us). A channel message names its
 *    sender only by display name, matched to a contact when the name is unique;
 *  - neighbour lists polled from repeaters (full keys, SNR);
 *  - trace hops whose both ends resolved (full keys, SNR);
 *  - learned paths: a contact's cached out path, which the firmware learned
 *    from an acknowledged flood (us → h1 → … → contact);
 *  - our own DM attempts: a delivered attempt counts for every link on its
 *    path, a timed-out one counts against them.
 *
 * Hop hashes are 1–3 byte key prefixes, so two repeaters can share one. A
 * prefix that matches one repeater resolves directly. One that matches several
 * is resolved from a neighbouring hop (a neighbour/trace link to exactly one
 * candidate, then distance from a positioned neighbour). If it is still
 * ambiguous, the links that touch it are dropped, so we never suggest a link
 * that may not exist.
 *
 * `suggestPath` is pure (no I/O) so the scoring is unit-testable;
 * `gatherSuggesterInput` reads the source's data.
 */
import { parsePathHops } from '../../utils/meshcorePath.js';

/** Evidence older than this is ignored. */
export const SUGGESTER_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** Evidence loses half its weight every this many ms. */
const HALF_LIFE_MS = 7 * 24 * 60 * 60_000;
/** Longest path the search returns. */
const MAX_HOPS = 16;
/** A link needs at least this much (decayed) positive evidence to be used. */
const MIN_EVIDENCE = 0.25;
/** Ambiguous prefixes are resolved by position only when the nearest candidate is this much closer. */
const POSITION_RATIO = 2;
/** …and within this distance (km) of the neighbouring hop. */
const POSITION_MAX_KM = 150;

const ADV_REPEATER = 2;
const ADV_ROOM = 3;

export interface SuggesterNode {
  publicKey: string;
  name: string | null;
  advType: number | null;
  latitude: number | null;
  longitude: number | null;
  /** Cached out path ("a3,7f"); null when unknown. */
  outPath: string | null;
  /** Hop count of `outPath`; null = unknown (flood), 0 = direct. */
  pathLen: number | null;
}

export interface SuggesterInput {
  now: number;
  localKey: string;
  targetKey: string;
  /** Bytes per hop token in the suggested path (the source's path hash size). */
  hashBytes: 1 | 2 | 3;
  nodes: SuggesterNode[];
  /**
   * Relay chains toward us: sender → hops… → us. `sender` is a full key when
   * the packet named one; a channel message names only a display name
   * (`senderName`), matched to a contact when exactly one has that name.
   */
  heardRoutes: Array<{ sender: string | null; senderName?: string | null; hops: string[]; heardAt: number }>;
  /** Full-key links with SNR (dB): neighbour lists and resolved trace hops. */
  links: Array<{ a: string; b: string; snr: number | null; heardAt: number; kind: 'neighbor' | 'trace' }>;
  dmAttempts: Array<{ contactPublicKey: string; pathHex: string | null; outcome: 'delivered' | 'timeout'; sentAt: number }>;
}

export interface EdgeEvidence {
  heard: number;
  neighbor: number;
  trace: number;
  learned: number;
  delivered: number;
  failed: number;
  avgSnr: number | null;
  lastSeen: number;
}

export interface SuggestedEdge {
  from: string;
  to: string;
  reliability: number;
  cost: number;
  evidence: EdgeEvidence;
}

export interface SuggestedHop {
  publicKey: string;
  name: string | null;
  /** Hop token at the requested width. */
  token: string;
  /** Another known repeater shares this token, so it may relay too. */
  ambiguous: boolean;
}

export interface PathEvaluation {
  hops: SuggestedHop[];
  /** Comma-separated tokens; '' = direct. */
  outPath: string;
  hashBytes: number;
  cost: number;
  /** Product of the link reliabilities: a rough chance the whole path works. */
  reliability: number;
  edges: SuggestedEdge[];
}

export type SuggestionReason = 'no_local_node' | 'unknown_contact' | 'self' | 'no_route' | 'ok';

export interface PathSuggestion {
  reason: SuggestionReason;
  suggestion: PathEvaluation | null;
  /** The contact's current cached path, scored on the same graph when every hop resolves. */
  current: {
    outPath: string | null;
    pathLen: number | null;
    evaluation: PathEvaluation | null;
  };
  /** The suggestion is the path the contact already has. */
  sameAsCurrent: boolean;
  /** Links in the graph, and ambiguous hops dropped, for the UI's "based on" line. */
  stats: { links: number; droppedAmbiguous: number; dmAttempts: number };
}

interface EdgeAcc {
  good: number;
  bad: number;
  snrSum: number;
  snrCount: number;
  ev: EdgeEvidence;
}

const lc = (k: string) => k.toLowerCase();
const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function decay(now: number, at: number): number {
  const age = Math.max(0, now - at);
  return Math.pow(0.5, age / HALF_LIFE_MS);
}

function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Edge reliability: Laplace-smoothed share of positive evidence. */
function reliabilityOf(acc: EdgeAcc): number {
  return (acc.good + 1) / (acc.good + acc.bad + 2);
}

function costOf(acc: EdgeAcc): number {
  const rel = reliabilityOf(acc);
  let cost = 1 + 4 * (1 - rel);
  const snr = acc.snrCount > 0 ? acc.snrSum / acc.snrCount : null;
  if (snr != null) {
    if (snr < -5) cost += 1;
    else if (snr < 0) cost += 0.5;
  }
  return cost;
}

/**
 * Suggest a DM path from `localKey` to `targetKey`. Pure.
 */
export function suggestPath(input: SuggesterInput): PathSuggestion {
  const { now } = input;
  const localKey = lc(input.localKey || '');
  const targetKey = lc(input.targetKey || '');
  const nodeByKey = new Map<string, SuggesterNode>();
  for (const n of input.nodes) nodeByKey.set(lc(n.publicKey), n);
  const target = nodeByKey.get(targetKey);

  const relays = input.nodes
    .filter((n) => n.advType === ADV_REPEATER || n.advType === ADV_ROOM)
    .map((n) => lc(n.publicKey))
    .filter((k) => k !== localKey);
  const isRelay = new Set(relays);

  const empty = (reason: SuggestionReason): PathSuggestion => ({
    reason,
    suggestion: null,
    current: { outPath: target?.outPath ?? null, pathLen: target?.pathLen ?? null, evaluation: null },
    sameAsCurrent: false,
    stats: { links: 0, droppedAmbiguous: 0, dmAttempts: input.dmAttempts.length },
  });
  if (!localKey) return empty('no_local_node');
  if (!targetKey || !target) return empty('unknown_contact');
  if (targetKey === localKey) return empty('self');

  // Display name → key, for names exactly one known node uses.
  const keyByName = new Map<string, string | null>();
  for (const n of input.nodes) {
    if (!n.name) continue;
    const k = lc(n.publicKey);
    keyByName.set(n.name, keyByName.has(n.name) && keyByName.get(n.name) !== k ? null : k);
  }

  // Full-key adjacency from neighbour/trace links, used to break prefix ties.
  const strongAdj = new Map<string, Set<string>>();
  const addAdj = (a: string, b: string) => {
    if (!strongAdj.has(a)) strongAdj.set(a, new Set());
    strongAdj.get(a)!.add(b);
  };
  for (const l of input.links) {
    if (now - l.heardAt > SUGGESTER_WINDOW_MS) continue;
    addAdj(lc(l.a), lc(l.b));
    addAdj(lc(l.b), lc(l.a));
  }

  const candidatesFor = (token: string): string[] => {
    const t = lc(token);
    return relays.filter((k) => k.startsWith(t));
  };

  const posOf = (k: string | null): [number, number] | null => {
    if (!k) return null;
    const n = nodeByKey.get(k);
    if (!n || n.latitude == null || n.longitude == null) return null;
    if (n.latitude === 0 && n.longitude === 0) return null;
    return [n.latitude, n.longitude];
  };

  const pickByContext = (cands: string[], neighbours: Array<string | null>): string | null => {
    const known = neighbours.filter((k): k is string => !!k);
    // 1. A neighbour/trace link to exactly one candidate.
    const linked = cands.filter((c) => known.some((k) => strongAdj.get(k)?.has(c)));
    if (linked.length === 1) return linked[0];
    // 2. Distance from a positioned neighbouring hop.
    for (const k of known) {
      const p = posOf(k);
      if (!p) continue;
      const ranked = cands
        .map((c) => ({ c, pos: posOf(c) }))
        .filter((x): x is { c: string; pos: [number, number] } => x.pos != null)
        .map((x) => ({ c: x.c, d: haversineKm(p[0], p[1], x.pos[0], x.pos[1]) }))
        .sort((a, b) => a.d - b.d);
      if (ranked.length === 0) continue;
      if (ranked[0].d > POSITION_MAX_KM) continue;
      // Every candidate must be positioned, or an unpositioned one could be nearer.
      if (ranked.length < cands.length) continue;
      if (ranked.length === 1 || ranked[0].d * POSITION_RATIO <= ranked[1].d) return ranked[0].c;
    }
    return null;
  };

  let droppedAmbiguous = 0;
  /** Resolve a chain of hop tokens between two known endpoints. Null entries are unresolved. */
  const resolveChain = (tokens: string[], before: string | null, after: string | null): Array<string | null> => {
    const out: Array<string | null> = tokens.map((t) => {
      const c = candidatesFor(t);
      return c.length === 1 ? c[0] : null;
    });
    const cands = tokens.map((t) => candidatesFor(t));
    // Two passes so a hop resolved in pass 1 can help its neighbour in pass 2.
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < tokens.length; i++) {
        if (out[i] || cands[i].length < 2) continue;
        const prev = i === 0 ? before : out[i - 1];
        const next = i === tokens.length - 1 ? after : out[i + 1];
        out[i] = pickByContext(cands[i], [prev, next]);
      }
    }
    for (let i = 0; i < tokens.length; i++) if (!out[i] && cands[i].length > 1) droppedAmbiguous++;
    return out;
  };

  const edges = new Map<string, EdgeAcc>();
  const touch = (a: string, b: string): EdgeAcc | null => {
    if (!a || !b || a === b) return null;
    const k = edgeKey(a, b);
    let acc = edges.get(k);
    if (!acc) {
      acc = {
        good: 0, bad: 0, snrSum: 0, snrCount: 0,
        ev: { heard: 0, neighbor: 0, trace: 0, learned: 0, delivered: 0, failed: 0, avgSnr: null, lastSeen: 0 },
      };
      edges.set(k, acc);
    }
    return acc;
  };
  /** Walk a full chain, calling `fn` on each consecutive resolved pair. A gap breaks the chain. */
  const eachLink = (chain: Array<string | null>, fn: (acc: EdgeAcc, edgeCount: number) => void) => {
    const pairs: Array<[string, string]> = [];
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = chain[i];
      const b = chain[i + 1];
      if (a && b) pairs.push([a, b]);
    }
    for (const [a, b] of pairs) {
      const acc = touch(a, b);
      if (acc) fn(acc, pairs.length);
    }
  };

  // Heard routes: sender → hops → us.
  for (const r of input.heardRoutes) {
    if (now - r.heardAt > SUGGESTER_WINDOW_MS || r.hops.length === 0) continue;
    let sender = r.sender && nodeByKey.has(lc(r.sender)) ? lc(r.sender) : null;
    if (!sender && r.senderName) sender = keyByName.get(r.senderName) ?? null;
    if (sender === localKey) sender = null;
    const hops = resolveChain(r.hops, sender, localKey);
    const w = decay(now, r.heardAt);
    eachLink([sender, ...hops, localKey], (acc) => {
      acc.good += w;
      acc.ev.heard++;
      acc.ev.lastSeen = Math.max(acc.ev.lastSeen, r.heardAt);
    });
  }

  // Neighbour and trace links (full keys, SNR).
  for (const l of input.links) {
    if (now - l.heardAt > SUGGESTER_WINDOW_MS) continue;
    const acc = touch(lc(l.a), lc(l.b));
    if (!acc) continue;
    acc.good += 2 * decay(now, l.heardAt);
    if (l.kind === 'neighbor') acc.ev.neighbor++;
    else acc.ev.trace++;
    if (l.snr != null && Number.isFinite(l.snr)) {
      acc.snrSum += l.snr;
      acc.snrCount++;
    }
    acc.ev.lastSeen = Math.max(acc.ev.lastSeen, l.heardAt);
  }

  // Learned paths: every contact's cached out path (us → hops → contact).
  // Undated, so counted at full weight once.
  for (const n of input.nodes) {
    const key = lc(n.publicKey);
    if (key === localKey || n.pathLen == null || n.pathLen < 0) continue;
    const tokens = n.pathLen === 0 ? [] : parsePathHops(n.outPath ?? '');
    if (n.pathLen > 0 && tokens.length === 0) continue;
    const hops = resolveChain(tokens, localKey, key);
    eachLink([localKey, ...hops, key], (acc) => {
      acc.good += 2;
      acc.ev.learned++;
    });
  }

  // Our own DM attempts: the strongest evidence, both ways.
  let dmCount = 0;
  for (const a of input.dmAttempts) {
    if (now - a.sentAt > SUGGESTER_WINDOW_MS || a.pathHex == null) continue;
    dmCount++;
    const contact = lc(a.contactPublicKey);
    const tokens = a.pathHex === '' ? [] : parsePathHops(a.pathHex);
    const hops = resolveChain(tokens, localKey, contact);
    const w = decay(now, a.sentAt);
    eachLink([localKey, ...hops, contact], (acc, edgeCount) => {
      if (a.outcome === 'delivered') {
        acc.good += 3 * w;
        acc.ev.delivered++;
      } else {
        // One failed attempt means at least one link failed; share the blame.
        acc.bad += (2 * w) / Math.max(1, edgeCount);
        acc.ev.failed++;
      }
      acc.ev.lastSeen = Math.max(acc.ev.lastSeen, a.sentAt);
    });
  }

  for (const acc of edges.values()) {
    acc.ev.avgSnr = acc.snrCount > 0 ? Math.round((acc.snrSum / acc.snrCount) * 4) / 4 : null;
  }

  // Graph: only links with enough evidence; intermediate nodes must be relays.
  const adj = new Map<string, Array<{ to: string; cost: number }>>();
  for (const [k, acc] of edges) {
    if (acc.good < MIN_EVIDENCE) continue;
    const [a, b] = k.split('|');
    const cost = costOf(acc);
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push({ to: b, cost });
    adj.get(b)!.push({ to: a, cost });
  }
  const usableLinks = [...edges.values()].filter((e) => e.good >= MIN_EVIDENCE).length;

  const tokenFor = (key: string) => key.slice(0, input.hashBytes * 2);
  const evaluate = (chain: string[]): PathEvaluation | null => {
    const out: SuggestedEdge[] = [];
    let cost = 0;
    let rel = 1;
    for (let i = 0; i + 1 < chain.length; i++) {
      const acc = edges.get(edgeKey(chain[i], chain[i + 1]));
      if (!acc || acc.good < MIN_EVIDENCE) return null;
      const r = reliabilityOf(acc);
      const c = costOf(acc);
      cost += c;
      rel *= r;
      out.push({ from: chain[i], to: chain[i + 1], reliability: Math.round(r * 1000) / 1000, cost: Math.round(c * 100) / 100, evidence: acc.ev });
    }
    const hops = chain.slice(1, -1).map((k) => {
      const token = tokenFor(k);
      return {
        publicKey: k,
        name: nodeByKey.get(k)?.name ?? null,
        token,
        ambiguous: relays.some((o) => o !== k && o.startsWith(token)),
      };
    });
    return {
      hops,
      outPath: hops.map((h) => h.token).join(','),
      hashBytes: input.hashBytes,
      cost: Math.round(cost * 100) / 100,
      reliability: Math.round(rel * 1000) / 1000,
      edges: out,
    };
  };

  // Dijkstra over (node, hops) — hop count is bounded, so track it per node.
  const dist = new Map<string, number>([[localKey, 0]]);
  const prev = new Map<string, string>();
  const hopsTo = new Map<string, number>([[localKey, 0]]);
  const done = new Set<string>();
  for (;;) {
    let u: string | null = null;
    let best = Infinity;
    for (const [k, d] of dist) {
      if (!done.has(k) && d < best) {
        best = d;
        u = k;
      }
    }
    if (u == null || u === targetKey) break;
    done.add(u);
    // Only relays forward: the search may pass through a repeater, never through
    // another companion (or through the target on the way somewhere else).
    if (u !== localKey && !isRelay.has(u)) continue;
    const h = hopsTo.get(u)!;
    for (const { to, cost } of adj.get(u) ?? []) {
      if (done.has(to)) continue;
      const nextHops = to === targetKey ? h : h + 1;
      if (to !== targetKey && nextHops > MAX_HOPS) continue;
      const nd = best + cost;
      if (nd < (dist.get(to) ?? Infinity)) {
        dist.set(to, nd);
        prev.set(to, u);
        hopsTo.set(to, nextHops);
      }
    }
  }

  let suggestion: PathEvaluation | null = null;
  if (dist.has(targetKey)) {
    const chain = [targetKey];
    let cur = targetKey;
    while (cur !== localKey) {
      cur = prev.get(cur)!;
      chain.unshift(cur);
    }
    suggestion = evaluate(chain);
  }

  // Score the contact's current path on the same graph.
  let currentEval: PathEvaluation | null = null;
  if (target.pathLen != null && target.pathLen >= 0) {
    const tokens = target.pathLen === 0 ? [] : parsePathHops(target.outPath ?? '');
    const hops = resolveChain(tokens, localKey, targetKey);
    if (hops.every((h) => h)) currentEval = evaluate([localKey, ...(hops as string[]), targetKey]);
  }

  const sameAsCurrent = !!suggestion && !!currentEval &&
    suggestion.hops.length === currentEval.hops.length &&
    suggestion.hops.every((h, i) => h.publicKey === currentEval!.hops[i].publicKey);

  return {
    reason: suggestion ? 'ok' : 'no_route',
    suggestion,
    current: { outPath: target.outPath ?? null, pathLen: target.pathLen ?? null, evaluation: currentEval },
    sameAsCurrent,
    stats: { links: usableLinks, droppedAmbiguous, dmAttempts: dmCount },
  };
}

// ---------------------------------------------------------------------------
// Data gathering (I/O). Kept beside the pure search so the route stays thin.
// ---------------------------------------------------------------------------

/** Rows read per evidence kind; newest first, so a busy source keeps its recent picture. */
const READ_LIMIT = 5000;

export interface SuggesterReads {
  getNodesBySource(sourceId: string): Promise<Array<{
    publicKey: string; name?: string | null; advType?: number | null;
    latitude?: number | null; longitude?: number | null; outPath?: string | null; pathLen?: number | null;
  }>>;
  getHeardRouteSamples(sourceId: string, sinceMs: number, limit: number): Promise<{
    messages: Array<{ fromPublicKey: string; fromName?: string | null; routePath: string; heardAt: number }>;
    packets: Array<{ senderPubKey: string | null; pathHops: string; heardAt: number }>;
  }>;
  getNeighbors(sourceIds: string[], sinceMs: number): Promise<Array<{ publicKey: string; neighborPublicKey: string; snr: number | null; timestamp: number }>>;
  getResolvedLinks(sourceId: string, sinceMs: number, limit: number): Promise<Array<{
    senderPublicKey: string | null; receiverPublicKey: string | null; snrQuarterDb: number; timestamp: number;
  }>>;
  getSettledDmAttempts(sourceId: string, sinceMs: number, limit: number): Promise<Array<{
    contactPublicKey: string; pathHex: string | null; outcome: string; sentAt: number;
  }>>;
}

/** Read everything the suggester needs for one source and contact. */
export async function gatherSuggesterInput(
  reads: SuggesterReads,
  sourceId: string,
  localKey: string,
  targetKey: string,
  hashBytes: 1 | 2 | 3,
  now: number = Date.now(),
): Promise<SuggesterInput> {
  const since = now - SUGGESTER_WINDOW_MS;
  const [nodes, heard, neighbours, traceLinks, attempts] = await Promise.all([
    reads.getNodesBySource(sourceId),
    reads.getHeardRouteSamples(sourceId, since, READ_LIMIT),
    reads.getNeighbors([sourceId], since),
    reads.getResolvedLinks(sourceId, since, READ_LIMIT),
    reads.getSettledDmAttempts(sourceId, since, READ_LIMIT),
  ]);
  const splitHops = (s: string) => s.split(',').map((h) => h.trim()).filter((h) => /^[0-9a-f]+$/i.test(h));
  return {
    now,
    localKey,
    targetKey,
    hashBytes,
    nodes: nodes.map((n) => ({
      publicKey: n.publicKey,
      name: n.name ?? null,
      advType: n.advType ?? null,
      latitude: n.latitude ?? null,
      longitude: n.longitude ?? null,
      outPath: n.outPath ?? null,
      pathLen: n.pathLen ?? null,
    })),
    heardRoutes: [
      // A channel message's "sender" is a channel pseudo-key, not a node, so
      // its display name goes along for the suggester to match.
      ...heard.messages.map((m) => ({ sender: m.fromPublicKey, senderName: m.fromName ?? null, hops: splitHops(m.routePath), heardAt: m.heardAt })),
      ...heard.packets.map((p) => ({ sender: p.senderPubKey, hops: splitHops(p.pathHops), heardAt: p.heardAt })),
    ],
    links: [
      ...neighbours.map((n) => ({ a: n.publicKey, b: n.neighborPublicKey, snr: n.snr, heardAt: Number(n.timestamp), kind: 'neighbor' as const })),
      ...traceLinks
        .filter((l) => l.senderPublicKey && l.receiverPublicKey)
        .map((l) => ({ a: l.senderPublicKey!, b: l.receiverPublicKey!, snr: l.snrQuarterDb / 4, heardAt: l.timestamp, kind: 'trace' as const })),
    ],
    dmAttempts: attempts
      .filter((a) => a.outcome === 'delivered' || a.outcome === 'timeout')
      .map((a) => ({
        contactPublicKey: a.contactPublicKey,
        pathHex: a.pathHex,
        outcome: a.outcome as 'delivered' | 'timeout',
        sentAt: a.sentAt,
      })),
  };
}
