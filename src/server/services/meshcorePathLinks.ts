/**
 * MeshCore path links: links between nodes learned PASSIVELY from the relay
 * paths of packets a source heard. Nothing here transmits.
 *
 * A flood packet carries the 1–3 byte hash prefixes of the repeaters that
 * relayed it, in order. From one received packet we take:
 *   - consecutive hops h_i ↔ h_{i+1};
 *   - the last hop h_n ↔ the receiver, when our own radio heard it;
 *   - the sender ↔ h_1, when the packet names its sender in full (adverts);
 *   - a zero-hop packet from a known sender: sender ↔ receiver.
 *
 * Resolution rule: a hop resolves only when its prefix matches exactly ONE
 * known node of this source that can relay (Repeater or Room Server). An
 * ambiguous or unknown hop drops every edge that touches it. We never guess.
 *
 * Only flood route types carry the path a packet travelled. A direct-routed
 * packet carries the hops still AHEAD of it, so only its zero-hop form counts.
 * TRACE packets carry SNR bytes in the path field and are skipped.
 *
 * Write path: the RX hook (`recordMeshCorePathLinks`) is synchronous and only
 * folds unresolved endpoint pairs into an in-memory map. A timer (60 s,
 * unref'd) and source disconnects flush it: hops are resolved against the
 * source's stored nodes then, and the result is upserted in one batch. Rows
 * last seen more than 30 days ago are pruned at most once an hour per source.
 *
 * Double counting: one physical packet is counted once per distinct edge. A
 * per-source cache of path-independent packet hashes (60 s) remembers the
 * edges already counted for that packet, so a flood heard twice by our radio,
 * or by eight MQTT observers, adds each edge once.
 */
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import type { MeshCorePathLinkDelta } from '../../db/repositories/meshcorePathLinks.js';
import {
  pathEndpointPairs,
  pathObservationFromOta,
  relayKeysOf,
  resolvePathEndpoint,
  type OtaPathEvent,
  type PathEndpoint,
  type PathObservation,
} from './meshcorePathLinkExtract.js';

export const PATH_LINK_FLUSH_INTERVAL_MS = 60_000;
export const PATH_LINK_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const PATH_LINK_PRUNE_INTERVAL_MS = 60 * 60_000;
const PACKET_DEDUP_TTL_MS = 60_000;
const MAX_DEDUP_PACKETS = 5_000;
const MAX_PENDING_PAIRS_PER_SOURCE = 10_000;

// ---------------------------------------------------------------------------
// Recorder
// ---------------------------------------------------------------------------

interface PendingPair {
  a: PathEndpoint;
  b: PathEndpoint;
  count: number;
  first: number;
  last: number;
}

type NodeReader = (sourceId: string) => Promise<Array<{ publicKey: string; advType?: number | null }>>;
type Upsert = (sourceId: string, deltas: MeshCorePathLinkDelta[]) => Promise<void>;
type Prune = (sourceId: string, cutoffMs: number) => Promise<void>;

export class MeshCorePathLinkRecorder {
  private pending = new Map<string, Map<string, PendingPair>>();
  private packetEdges = new Map<string, { expires: number; pairs: Set<string> }>();
  private lastPruneAt = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly readNodes: NodeReader = async (sid) => databaseService.meshcore.getNodesBySource(sid),
    private readonly upsert: Upsert = (sid, d) => databaseService.upsertMeshCorePathLinksAsync(sid, d),
    private readonly prune: Prune = (sid, cutoff) => databaseService.pruneMeshCorePathLinksAsync(sid, cutoff),
    private readonly intervalMs = PATH_LINK_FLUSH_INTERVAL_MS,
  ) {}

  /** Synchronous and cheap: fold one packet's endpoint pairs into memory. */
  record(sourceId: string, obs: PathObservation & { packetKey?: string | null }, now: number = Date.now()): void {
    if (!sourceId) return;
    let pairs = pathEndpointPairs(obs);
    if (pairs.length === 0) return;

    if (obs.packetKey) {
      this.sweepPackets(now);
      const k = `${sourceId}|${obs.packetKey}`;
      let entry = this.packetEdges.get(k);
      if (!entry) {
        entry = { expires: now + PACKET_DEDUP_TTL_MS, pairs: new Set() };
        this.packetEdges.set(k, entry);
      }
      const known = entry.pairs;
      pairs = pairs.filter(([a, b]) => {
        const pk = `${a}|${b}`;
        if (known.has(pk)) return false;
        known.add(pk);
        return true;
      });
      if (pairs.length === 0) return;
    }

    let map = this.pending.get(sourceId);
    if (!map) {
      map = new Map();
      this.pending.set(sourceId, map);
    }
    for (const [a, b] of pairs) {
      const pk = `${a}|${b}`;
      const cur = map.get(pk);
      if (cur) {
        cur.count += 1;
        if (now > cur.last) cur.last = now;
        if (now < cur.first) cur.first = now;
      } else if (map.size < MAX_PENDING_PAIRS_PER_SOURCE) {
        map.set(pk, { a, b, count: 1, first: now, last: now });
      }
    }
    this.ensureTimer();
  }

  /** Pending pair count for a source (tests). */
  pendingCount(sourceId: string): number {
    return this.pending.get(sourceId)?.size ?? 0;
  }

  /** Flush one source. Never throws. */
  flushSource(sourceId: string, now: number = Date.now()): Promise<void> {
    const run = async (): Promise<void> => {
      const batch = this.pending.get(sourceId);
      this.pending.delete(sourceId);
      try {
        if (batch && batch.size > 0) {
          const relays = relayKeysOf(await this.readNodes(sourceId));
          const resolved = new Map<string, MeshCorePathLinkDelta>();
          for (const p of batch.values()) {
            const a = resolvePathEndpoint(p.a, relays);
            const b = resolvePathEndpoint(p.b, relays);
            if (!a || !b || a === b) continue;
            const [nodeA, nodeB] = a < b ? [a, b] : [b, a];
            const k = `${nodeA}|${nodeB}`;
            const cur = resolved.get(k);
            if (cur) {
              cur.observations += p.count;
              cur.firstSeenAt = Math.min(cur.firstSeenAt, p.first);
              cur.lastSeenAt = Math.max(cur.lastSeenAt, p.last);
            } else {
              resolved.set(k, { nodeA, nodeB, firstSeenAt: p.first, lastSeenAt: p.last, observations: p.count });
            }
          }
          if (resolved.size > 0) await this.upsert(sourceId, [...resolved.values()]);
        }
        const lastPrune = this.lastPruneAt.get(sourceId) ?? 0;
        if (now - lastPrune >= PATH_LINK_PRUNE_INTERVAL_MS && (batch?.size ?? 0) > 0) {
          this.lastPruneAt.set(sourceId, now);
          await this.prune(sourceId, now - PATH_LINK_RETENTION_MS);
        }
      } catch (err) {
        logger.debug(`[MeshCore:${sourceId}] path link flush failed (non-fatal):`, err);
      }
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }

  /** Flush every source with pending pairs. */
  async flushAll(now: number = Date.now()): Promise<void> {
    await Promise.all([...this.pending.keys()].map((sid) => this.flushSource(sid, now)));
  }

  /** Drop pending state for a source without writing (source deleted). */
  discardSource(sourceId: string): void {
    this.pending.delete(sourceId);
    this.lastPruneAt.delete(sourceId);
    for (const k of this.packetEdges.keys()) if (k.startsWith(`${sourceId}|`)) this.packetEdges.delete(k);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private ensureTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.flushAll(); }, this.intervalMs);
    this.timer.unref?.();
  }

  private sweepPackets(now: number): void {
    if (this.packetEdges.size < MAX_DEDUP_PACKETS) {
      // Cheap path: drop only the oldest expired entries (insertion order).
      for (const [k, v] of this.packetEdges) {
        if (v.expires > now) break;
        this.packetEdges.delete(k);
      }
      return;
    }
    for (const [k, v] of this.packetEdges) if (v.expires <= now) this.packetEdges.delete(k);
    // Still full of live entries: drop the oldest.
    while (this.packetEdges.size >= MAX_DEDUP_PACKETS) {
      const first = this.packetEdges.keys().next().value;
      if (first === undefined) break;
      this.packetEdges.delete(first);
    }
  }
}

export const meshcorePathLinkRecorder = new MeshCorePathLinkRecorder();

/**
 * RX hook. Synchronous; never throws. `receiverKey` is our own radio's key
 * for packets it heard, null for MQTT observer packets (the observer is not
 * our radio, so no receiver edge).
 */
export function recordMeshCorePathLinks(sourceId: string, event: OtaPathEvent, receiverKey: string | null): void {
  try {
    const obs = pathObservationFromOta(event, receiverKey);
    if (obs) meshcorePathLinkRecorder.record(sourceId, obs);
  } catch (err) {
    logger.debug(`[MeshCore:${sourceId}] path link record failed (non-fatal):`, err);
  }
}
