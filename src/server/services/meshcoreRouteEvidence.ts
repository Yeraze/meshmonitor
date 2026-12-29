/**
 * Link evidence for naming MeshCore route hops that several repeaters share
 * (#6991). Reads what the source already holds: repeater neighbour lists,
 * resolved trace hops, and the links learned from received paths. Those come
 * from 2- and 3-byte paths too, so they often name repeaters that collide at
 * 1 byte. Sends nothing.
 *
 * The graph is cached per source, because `{ROUTE_NAMES}` resolves on the
 * receive path and must not wait for the database.
 */
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { isMeshCoreRelayContact, type RoutePick } from '../../utils/meshcorePath.js';
import { resolveRouteChain, routeLinkKey, type RouteChainNode, type RouteLinks } from '../../utils/meshcoreRouteChain.js';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers.js';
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

async function readRouteLinks(sourceId: string, now: number): Promise<RouteLinks> {
  const since = now - WINDOW_MS;
  const [neighbours, traces, paths] = await Promise.all([
    databaseService.meshcore.getNeighbors([sourceId], since),
    databaseService.meshcoreHopSnr.getResolvedLinks(sourceId, since, TRACE_READ_LIMIT),
    databaseService.meshcorePathLinks.getPathLinks(sourceId, { sinceMs: since }),
  ]);
  return buildRouteLinks({
    measured: [
      ...neighbours.map((n) => ({ a: n.publicKey, b: n.neighborPublicKey, at: Number(n.timestamp) })),
      ...traces.flatMap((l) => (l.senderPublicKey && l.receiverPublicKey
        ? [{ a: l.senderPublicKey, b: l.receiverPublicKey, at: Number(l.timestamp) }]
        : [])),
    ],
    learned: paths.map((p) => ({ a: p.nodeA, b: p.nodeB, at: Number(p.lastSeenAt), observations: Number(p.observations) })),
  }, now);
}

interface CacheEntry {
  readAt: number;
  links: RouteLinks | null;
  loading: Promise<RouteLinks> | null;
}
const cache = new Map<string, CacheEntry>();

/** The source's link graph, at most five minutes old. */
export async function getRouteLinks(sourceId: string, now: number = Date.now()): Promise<RouteLinks> {
  const entry = cache.get(sourceId) ?? { readAt: 0, links: null, loading: null };
  if (entry.links && now - entry.readAt < CACHE_TTL_MS) return entry.links;
  if (!entry.loading) {
    entry.loading = readRouteLinks(sourceId, now)
      .then((links) => {
        entry.links = links;
        entry.readAt = now;
        return links;
      })
      .finally(() => { entry.loading = null; });
    cache.set(sourceId, entry);
  }
  return entry.loading;
}

/**
 * The cached graph without waiting, for the receive path. Null before the
 * first read. A stale graph is returned and refreshed behind it.
 */
export function peekRouteLinks(sourceId: string, now: number = Date.now()): RouteLinks | null {
  void getRouteLinks(sourceId, now).catch((err) => {
    logger.debug(`[MeshCore:${sourceId}] route link read failed (non-fatal):`, err);
  });
  return cache.get(sourceId)?.links ?? null;
}

/** Forget a deleted source. */
export function discardRouteLinks(sourceId: string): void {
  cache.delete(sourceId);
}

const chainNode = (c: MeshCoreContact): RouteChainNode => ({
  publicKey: c.publicKey,
  position: typeof c.latitude === 'number' && typeof c.longitude === 'number' && !(c.latitude === 0 && c.longitude === 0)
    ? { lat: c.latitude, lon: c.longitude }
    : null,
  lastHeardMs: c.lastSeen ?? null,
});

const endpoint = (contacts: MeshCoreContact[], key: string | null | undefined): RouteChainNode | null => {
  if (!key || !/^[0-9a-f]{64}$/i.test(key)) return null;
  const contact = contacts.find((c) => c.publicKey.toLowerCase() === key.toLowerCase());
  return contact ? chainNode(contact) : { publicKey: key };
};

/** One pick per hop from the source's contacts, or undefined when no hop is shared. */
export function pickRouteHops(args: {
  hops: string[];
  contacts: MeshCoreContact[];
  links: RouteLinks;
  receiverKey?: string | null;
  senderKey?: string | null;
  now?: number;
}): RoutePick[] | undefined {
  const { hops, contacts, links } = args;
  const relays = contacts.filter(isMeshCoreRelayContact);
  const shared = hops.some((h) => relays.filter((r) => r.publicKey.toLowerCase().startsWith(h)).length > 1);
  if (!shared) return undefined;
  return resolveRouteChain({
    hops,
    relays: relays.map(chainNode),
    links,
    receiver: endpoint(contacts, args.receiverKey),
    sender: endpoint(contacts, args.senderKey),
    now: args.now ?? Date.now(),
  });
}
