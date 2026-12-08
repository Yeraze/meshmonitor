/**
 * Pure part of MeshCore path links (see `meshcorePathLinks.ts`): which
 * endpoint pairs one received packet yields, and the exact-match hop
 * resolution rule. No I/O, so it is unit-testable and shared with the DM path
 * suggester.
 *
 * Resolution rule: a hop resolves only when its prefix matches exactly ONE
 * known node of the source that can relay (Repeater or Room Server). An
 * ambiguous or unknown hop drops every edge that touches it.
 */
import { decodeMeshCorePacket } from '../../utils/meshcorePacketDecode.js';
import { calculateMeshCorePacketHash } from './meshcoreObserverPacket.js';
import {
  MESHCORE_PAYLOAD_ADVERT,
  MESHCORE_ROUTE_FLOOD,
  MESHCORE_ROUTE_TRANSPORT_FLOOD,
  MESHCORE_ROUTE_DIRECT,
  MESHCORE_ROUTE_TRANSPORT_DIRECT,
} from '../../utils/coverage.js';

/** advType values that can relay a packet. */
export const MESHCORE_RELAY_ADV_TYPES: ReadonlySet<number> = new Set([2, 3]);
const PAYLOAD_TRACE = 0x09;
const MAX_HOPS = 64;
const KEY_RE = /^[0-9a-f]{64}$/;
const HOP_RE = /^(?:[0-9a-f]{2}){1,3}$/;
const SENTINEL_HASH = '0000000000000000';

/** One end of a link before resolution: a full key (`k:`) or a hop prefix (`h:`). */
export type PathEndpoint = string;

export interface PathObservation {
  /** Relay hop prefixes in travel order (hex). */
  hops: string[];
  /** Sender's full public key, when the packet names it. */
  senderKey?: string | null;
  /** Our own radio's public key, when our radio heard the packet. */
  receiverKey?: string | null;
}

const asKey = (k: string | null | undefined): string | null => {
  const v = typeof k === 'string' ? k.toLowerCase() : '';
  return KEY_RE.test(v) ? v : null;
};

/**
 * Endpoint pairs one packet yields, before resolution. Unique within the
 * packet, each pair in canonical (string) order, no self-loops. Returns []
 * when any hop token is malformed: a garbled path tells us nothing.
 */
export function pathEndpointPairs(obs: PathObservation): Array<[PathEndpoint, PathEndpoint]> {
  const hops = (obs.hops ?? []).map((h) => String(h).trim().toLowerCase());
  if (hops.length > MAX_HOPS || hops.some((h) => !HOP_RE.test(h))) return [];
  const sender = asKey(obs.senderKey);
  const receiver = asKey(obs.receiverKey);
  const chain: PathEndpoint[] = [
    ...(sender ? [`k:${sender}`] : []),
    ...hops.map((h) => `h:${h}`),
    ...(receiver ? [`k:${receiver}`] : []),
  ];
  const seen = new Set<string>();
  const out: Array<[PathEndpoint, PathEndpoint]> = [];
  for (let i = 0; i + 1 < chain.length; i++) {
    const a = chain[i];
    const b = chain[i + 1];
    if (a === b) continue;
    const pair: [string, string] = a < b ? [a, b] : [b, a];
    const key = `${pair[0]}|${pair[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pair);
  }
  return out;
}

/** Lower-case keys of the nodes that can relay. */
export function relayKeysOf(nodes: Array<{ publicKey: string; advType?: number | null }>): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.advType == null || !MESHCORE_RELAY_ADV_TYPES.has(Number(n.advType))) continue;
    const k = asKey(n.publicKey);
    if (k) out.push(k);
  }
  return out;
}

/** Every relay whose key starts with this hop prefix. */
export function hopCandidates(relays: readonly string[], token: string): string[] {
  const t = token.toLowerCase();
  return relays.filter((k) => k.startsWith(t));
}

/** The one relay a hop prefix names, or null when none or several match. */
export function resolveHopExact(relays: readonly string[], token: string): string | null {
  const c = hopCandidates(relays, token);
  return c.length === 1 ? c[0] : null;
}

/** Resolve an endpoint to a full key, or null. */
export function resolvePathEndpoint(ep: PathEndpoint, relays: readonly string[]): string | null {
  if (ep.startsWith('k:')) return asKey(ep.slice(2));
  if (ep.startsWith('h:')) return resolveHopExact(relays, ep.slice(2));
  return null;
}

/**
 * Resolved undirected links for one packet: `[a, b]` with `a < b`, unique,
 * no self-loops. `nodes` are the source's known nodes (with advType).
 */
export function extractPathLinks(
  obs: PathObservation & { nodes: Array<{ publicKey: string; advType?: number | null }> },
): Array<[string, string]> {
  const relays = relayKeysOf(obs.nodes);
  const seen = new Set<string>();
  const out: Array<[string, string]> = [];
  for (const [x, y] of pathEndpointPairs(obs)) {
    const a = resolvePathEndpoint(x, relays);
    const b = resolvePathEndpoint(y, relays);
    if (!a || !b || a === b) continue;
    const pair: [string, string] = a < b ? [a, b] : [b, a];
    const key = `${pair[0]}|${pair[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pair);
  }
  return out;
}

/** The minimal OTA event shape (`ota_packet` / observer ingest). */
export interface OtaPathEvent {
  payload_type?: unknown;
  route_type?: unknown;
  hop_count?: unknown;
  path_hops?: unknown;
  raw_hex?: unknown;
}

/**
 * What one received OTA packet says about paths, or null when it says
 * nothing (TRACE, a direct packet still on its way, no hops and no sender).
 */
export function pathObservationFromOta(
  event: OtaPathEvent,
  receiverKey: string | null,
): (PathObservation & { packetKey: string | null }) | null {
  if (!event || event.payload_type === PAYLOAD_TRACE) return null;
  const hops = Array.isArray(event.path_hops) ? (event.path_hops as unknown[]).map((h) => String(h)) : [];
  const route = event.route_type;
  const flood = route === MESHCORE_ROUTE_FLOOD || route === MESHCORE_ROUTE_TRANSPORT_FLOOD;
  const direct = route === MESHCORE_ROUTE_DIRECT || route === MESHCORE_ROUTE_TRANSPORT_DIRECT;
  if (!flood && !(direct && hops.length === 0)) return null;
  if (direct && typeof event.hop_count === 'number' && event.hop_count !== 0) return null;

  const rawHex = typeof event.raw_hex === 'string' && event.raw_hex.length > 0 ? event.raw_hex : null;
  let senderKey: string | null = null;
  if (event.payload_type === MESHCORE_PAYLOAD_ADVERT && rawHex) {
    senderKey = asKey(decodeMeshCorePacket(rawHex)?.payload.advert?.publicKey ?? null);
  }
  if (hops.length === 0 && !senderKey) return null;
  let packetKey: string | null = null;
  if (rawHex) {
    const h = calculateMeshCorePacketHash(rawHex);
    packetKey = h && h !== SENTINEL_HASH ? h : null;
  }
  return { hops, senderKey, receiverKey: asKey(receiverKey), packetKey };
}
