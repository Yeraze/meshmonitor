/**
 * Which repeater does each hop of a received MeshCore route name, when several
 * repeaters share the hop's path hash? (#6991)
 *
 * `resolveRoute` walks forward and takes the nearest candidate at each hop, so
 * one wrong pick bends the next. This looks at the whole chain: a Viterbi
 * search finds the candidates that fit together best, anchored on the radio
 * that heard the packet (the last hop is almost always its direct neighbour)
 * and on the sender when the packet names it.
 *
 * Pure: the server passes in the link evidence (`meshcoreRouteEvidence.ts`).
 */
import { calculateDistance } from './distance.js';

export interface RouteChainNode {
  publicKey: string;
  position?: { lat: number; lon: number } | null;
  /** When the node was last heard (ms). */
  lastHeardMs?: number | null;
}

/** Link strength 0–1 for a pair of full keys, keyed by {@link routeLinkKey}. */
export type RouteLinks = ReadonlyMap<string, number>;

export interface RouteChainInput {
  /** Hop hashes in travel order, sender's side first (lowercase hex). */
  hops: readonly string[];
  /** Nodes that can relay: repeaters and room servers. */
  relays: readonly RouteChainNode[];
  links: RouteLinks;
  /** The radio that heard the packet; omit when the route does not end at it. */
  receiver?: RouteChainNode | null;
  /** The sender, when the packet names its full key. */
  sender?: RouteChainNode | null;
  now: number;
}

export interface RouteChainHop {
  /** The pick; null when no relay matches the hash. */
  publicKey: string | null;
  /** 0–1: how far the best chain is ahead of the best chain with another pick here. */
  confidence: number;
  /** The other matches, best first. */
  alternatives: string[];
}

/** Below this the pick is shown as a guess. */
export const ROUTE_HOP_CONFIDENT = 0.6;

/** What a proven link is worth against the distance and age penalties. */
const LINK_WEIGHT = 5;
/** Past this a hop is unusual for LoRa, and the penalty climbs faster. */
const USUAL_RANGE_KM = 50;
const MAX_DISTANCE_PENALTY = 5;
/** A pair with an unplaced end: worse than a near one, better than a far one. */
const UNKNOWN_DISTANCE_PENALTY = 0.75;
const MAX_AGE_PENALTY = 1;
const AGE_FULL_PENALTY_MS = 14 * 24 * 60 * 60_000;
/** A relay does not repeat its own packet, nor one it has already seen. */
const SAME_NODE_PENALTY = 10;

export function routeLinkKey(a: string, b: string): string {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? `${x}|${y}` : `${y}|${x}`;
}

function linkCost(a: RouteChainNode, b: RouteChainNode, links: RouteLinks): number {
  if (a.publicKey === b.publicKey) return SAME_NODE_PENALTY;
  const strength = links.get(routeLinkKey(a.publicKey, b.publicKey)) ?? 0;
  let distance = UNKNOWN_DISTANCE_PENALTY;
  if (a.position && b.position) {
    const km = calculateDistance(a.position.lat, a.position.lon, b.position.lat, b.position.lon);
    distance = Math.min(MAX_DISTANCE_PENALTY, km / USUAL_RANGE_KM + Math.max(0, km - USUAL_RANGE_KM) / 25);
  }
  // A link we have seen work outweighs how far apart the map says it is.
  return distance * (1 - strength) - LINK_WEIGHT * strength;
}

function ageCost(node: RouteChainNode, now: number): number {
  if (node.lastHeardMs == null) return MAX_AGE_PENALTY / 2;
  return MAX_AGE_PENALTY * Math.min(1, Math.max(0, now - node.lastHeardMs) / AGE_FULL_PENALTY_MS);
}

/** Resolve every hop of a route together. One result per hop, in the same order. */
export function resolveRouteChain(input: RouteChainInput): RouteChainHop[] {
  const { hops, links, now } = input;
  const lower = (n: RouteChainNode): RouteChainNode => ({ ...n, publicKey: n.publicKey.toLowerCase() });
  const relays = input.relays.map(lower);
  // An unknown hop is one empty state: it costs nothing and links to nothing.
  const stages: Array<Array<RouteChainNode | null>> = hops.map((hop) => {
    const matches = relays.filter((r) => r.publicKey.startsWith(hop));
    return matches.length > 0 ? matches : [null];
  });
  const receiver = input.receiver ? lower(input.receiver) : null;
  const sender = input.sender ? lower(input.sender) : null;
  const step = (a: RouteChainNode | null, b: RouteChainNode | null) => (a && b ? linkCost(a, b, links) : 0);

  const n = stages.length;
  // toReceiver[i][k]: cheapest way on from candidate k of hop i to the receiver.
  const toReceiver: number[][] = new Array<number[]>(n);
  for (let i = n - 1; i >= 0; i--) {
    toReceiver[i] = stages[i].map((node) =>
      i === n - 1
        ? step(node, receiver)
        : Math.min(...stages[i + 1].map((next, k) => step(node, next) + (next ? ageCost(next, now) : 0) + toReceiver[i + 1][k])));
  }
  // fromSender[i][k]: cheapest way from the sender up to and including candidate k.
  const fromSender: number[][] = [];
  for (let i = 0; i < n; i++) {
    fromSender[i] = stages[i].map((node) => {
      const own = node ? ageCost(node, now) : 0;
      if (i === 0) return own + step(sender, node);
      return own + Math.min(...stages[i - 1].map((prev, k) => fromSender[i - 1][k] + step(prev, node)));
    });
  }

  // Walk the best chain from the sender's end. Picking each hop on its own
  // could mix two chains that tie.
  const cheapest = (costs: number[]) => costs.indexOf(Math.min(...costs));
  const picks: number[] = [];
  for (let i = 0; i < n; i++) {
    picks[i] = cheapest(stages[i].map((node, k) => (i === 0
      ? fromSender[0][k]
      : step(stages[i - 1][picks[i - 1]], node) + (node ? ageCost(node, now) : 0)) + toReceiver[i][k]));
  }

  // What the best whole chain costs with each other candidate at this hop.
  return stages.map((stage, i) => {
    const pick = stage[picks[i]];
    if (!pick) return { publicKey: null, confidence: 0, alternatives: [] };
    const cost = (k: number) => fromSender[i][k] + toReceiver[i][k];
    const others = stage.map((_, k) => k).filter((k) => k !== picks[i]).sort((a, b) => cost(a) - cost(b));
    return {
      publicKey: pick.publicKey,
      confidence: others.length === 0 ? 1 : Math.max(0, 1 - Math.exp(cost(picks[i]) - cost(others[0]))),
      alternatives: others.map((k) => stage[k]!.publicKey),
    };
  });
}
