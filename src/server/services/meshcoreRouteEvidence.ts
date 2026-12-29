/**
 * Link evidence for naming MeshCore route hops that several repeaters share
 * (#6991). Reads what the source already holds: repeater neighbour lists,
 * resolved trace hops, and the links learned from received paths. Those come
 * from 2- and 3-byte paths too, so they often name repeaters that collide at
 * 1 byte. Sends nothing.
 *
 * The evidence is cached per source, because `{ROUTE_NAMES}` resolves on the
 * receive path and must not wait for the database.
 */
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { hopNameOf, isMeshCoreRelayContact, type RoutePick } from '../../utils/meshcorePath.js';
import { resolveRouteChain, routeLinkKey, type RouteChainNode, type RouteLinks } from '../../utils/meshcoreRouteChain.js';
import { nodePosition } from './meshcoreHopCandidates.js';
import { PATH_LINK_RETENTION_MS } from './meshcorePathLinks.js';

const WINDOW_MS = PATH_LINK_RETENTION_MS;
const HALF_LIFE_MS = 7 * 24 * 60 * 60_000;
const CACHE_TTL_MS = 5 * 60_000;
const TRACE_READ_LIMIT = 5_000;
/** One sighting on a path gives this much; more sightings approach 1. */
const PATH_SIGHTINGS_HALF = 2;

export interface RouteEvidenceRows {
  /** Measured by a radio: neighbour lists and resolved trace hops. */
  measured: Array<{ a: string; b: string; at: number }>;
  /** Learned from received paths. */
  learned: Array<{ a: string; b: string; at: number; observations: number }>;
}

/** Fold the rows into one strength per pair: the strongest evidence wins. */
export function buildRouteLinks(rows: RouteEvidenceRows, now: number): Map<string, number> {
  const links = new Map<string, number>();
  const add = (a: string, b: string, strength: number, at: number) => {
    const key = routeLinkKey(a, b);
    const decayed = strength * 0.5 ** (Math.max(0, now - at) / HALF_LIFE_MS);
    if (decayed > (links.get(key) ?? 0)) links.set(key, decayed);
  };
  for (const r of rows.measured) add(r.a, r.b, 1, r.at);
  for (const r of rows.learned) add(r.a, r.b, r.observations / (r.observations + PATH_SIGHTINGS_HALF), r.at);
  return links;
}

export interface RouteNode extends RouteChainNode {
  name: string;
  relay: boolean;
}

/** Everything one source knows that bears on a route. */
export interface RouteEvidence {
  /** Every stored node, not only the radio's contacts: old repeaters still relay. */
  nodes: readonly RouteNode[];
  links: RouteLinks;
}

async function readRouteEvidence(sourceId: string, now: number): Promise<RouteEvidence> {
  const since = now - WINDOW_MS;
  const [nodes, neighbours, traces, paths] = await Promise.all([
    databaseService.meshcore.getNodesBySource(sourceId),
    databaseService.meshcore.getNeighbors([sourceId], since),
    databaseService.meshcoreHopSnr.getResolvedLinks(sourceId, since, TRACE_READ_LIMIT),
    databaseService.meshcorePathLinks.getPathLinks(sourceId, { sinceMs: since }),
  ]);
  const links = buildRouteLinks({
    measured: [
      ...neighbours.map((n) => ({ a: n.publicKey, b: n.neighborPublicKey, at: Number(n.timestamp) })),
      ...traces.flatMap((l) => (l.senderPublicKey && l.receiverPublicKey
        ? [{ a: l.senderPublicKey, b: l.receiverPublicKey, at: Number(l.timestamp) }]
        : [])),
    ],
    learned: paths.map((p) => ({ a: p.nodeA, b: p.nodeB, at: Number(p.lastSeenAt), observations: Number(p.observations) })),
  }, now);
  return {
    links,
    nodes: nodes.map((n) => {
      const at = nodePosition(n);
      return {
        publicKey: n.publicKey.toLowerCase(),
        name: hopNameOf({ publicKey: n.publicKey, name: n.name ?? undefined }),
        relay: isMeshCoreRelayContact({ advType: n.advType ?? undefined }),
        position: at ? { lat: at.latitude, lon: at.longitude } : null,
        lastHeardMs: n.lastHeard ?? null,
      };
    }),
  };
}

interface CacheEntry {
  readAt: number;
  evidence: RouteEvidence | null;
  loading: Promise<RouteEvidence> | null;
}
const cache = new Map<string, CacheEntry>();

/** The source's evidence, at most five minutes old. */
export async function getRouteEvidence(sourceId: string, now: number = Date.now()): Promise<RouteEvidence> {
  const entry = cache.get(sourceId) ?? { readAt: 0, evidence: null, loading: null };
  if (entry.evidence && now - entry.readAt < CACHE_TTL_MS) return entry.evidence;
  if (!entry.loading) {
    entry.loading = readRouteEvidence(sourceId, now)
      .then((evidence) => {
        entry.evidence = evidence;
        entry.readAt = now;
        return evidence;
      })
      .finally(() => { entry.loading = null; });
    cache.set(sourceId, entry);
  }
  return entry.loading;
}

/**
 * The cached evidence without waiting, for the receive path. Null before the
 * first read. Stale evidence is returned and refreshed behind it.
 */
export function peekRouteEvidence(sourceId: string, now: number = Date.now()): RouteEvidence | null {
  void getRouteEvidence(sourceId, now).catch((err) => {
    logger.debug(`[MeshCore:${sourceId}] route evidence read failed (non-fatal):`, err);
  });
  return cache.get(sourceId)?.evidence ?? null;
}

/** Forget a deleted source. */
export function discardRouteEvidence(sourceId: string): void {
  cache.delete(sourceId);
}

/** One pick per hop. A hop no stored relay matches has a null key. */
export function pickRouteHops(args: {
  hops: string[];
  evidence: RouteEvidence;
  receiverKey?: string | null;
  senderKey?: string | null;
  now?: number;
}): RoutePick[] {
  const { nodes, links } = args.evidence;
  const byKey = new Map(nodes.map((n) => [n.publicKey, n]));
  const endpoint = (key: string | null | undefined): RouteChainNode | null =>
    (key && /^[0-9a-f]{64}$/i.test(key) ? byKey.get(key.toLowerCase()) ?? { publicKey: key } : null);
  const nameOf = (key: string) => byKey.get(key)?.name ?? key;
  return resolveRouteChain({
    hops: args.hops,
    relays: nodes.filter((n) => n.relay),
    links,
    receiver: endpoint(args.receiverKey),
    sender: endpoint(args.senderKey),
    now: args.now ?? Date.now(),
  }).map((hop) => ({
    publicKey: hop.publicKey,
    name: hop.publicKey && nameOf(hop.publicKey),
    confidence: hop.confidence,
    alternatives: hop.alternatives.map(nameOf),
  }));
}
