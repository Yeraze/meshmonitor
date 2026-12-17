/**
 * Lookup-only MQTT bridges with several upstream brokers (#6800 Phase 2B).
 *
 * A lookup-only bridge may listen to up to {@link MAX_ADDITIONAL_UPSTREAMS}
 * brokers beside its primary `upstream`. Every broker feeds the same source,
 * so the same packet often arrives more than once: {@link LookupOnlyDedupe}
 * drops the later copies for {@link LOOKUP_ONLY_DEDUPE_WINDOW_MS}. Each
 * broker's NodeInfo key is still recorded under its broker id
 * ({@link lookupOnlyBrokerId}) so key agreement sees a disagreement between
 * two brokers of one source.
 *
 * Mesh impact: none. Lookup-only bridges never publish.
 */
import { normalizeBrokerUrl } from '../utils/mqttBrokerEndpoint.js';
import { redactBrokerUrl } from './utils/brokerUrl.js';
import { MAX_ADDITIONAL_UPSTREAMS } from '../utils/lookupOnlySource.js';

export { MAX_ADDITIONAL_UPSTREAMS };

/** How long a `(from, packetId)` pair counts as already ingested. */
export const LOOKUP_ONLY_DEDUPE_WINDOW_MS = 600_000;

/** Upper bound on remembered pairs per source; the oldest go first. */
export const LOOKUP_ONLY_DEDUPE_MAX_ENTRIES = 50_000;

const DEFAULT_PORTS: Record<string, string> = {
  mqtt: '1883',
  tcp: '1883',
  mqtts: '8883',
  tls: '8883',
  ws: '80',
  wss: '443',
};

/**
 * A stable id for a broker: scheme, host and port, lower case, with no
 * credentials, path or query (`mqtts://mqtt.example.org:8883`). A bare host
 * is read the way the bridge reads it (`normalizeBrokerUrl`).
 */
export function lookupOnlyBrokerId(url: string): string {
  const normalized = normalizeBrokerUrl(url ?? '');
  try {
    const u = new URL(normalized);
    const scheme = u.protocol.replace(/:$/, '').toLowerCase();
    const port = u.port || DEFAULT_PORTS[scheme] || '';
    return `${scheme}://${u.hostname.toLowerCase()}${port ? `:${port}` : ''}`;
  } catch {
    // Unparseable: keep it usable as an id, but never with credentials.
    const redacted = redactBrokerUrl(normalized);
    const cut = redacted.search(/[?#]/);
    return (cut === -1 ? redacted : redacted.slice(0, cut)).toLowerCase();
  }
}

/**
 * Remembers which `(from, packetId)` pairs a lookup-only source already
 * ingested. In memory only: a restart clears it, which at worst ingests one
 * extra copy of a NodeInfo.
 *
 * Entries are kept in insertion order, which is time order, so expired ones
 * are dropped from the front on each check and the map stays bounded.
 */
export class LookupOnlyDedupe {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly windowMs: number = LOOKUP_ONLY_DEDUPE_WINDOW_MS,
    private readonly maxEntries: number = LOOKUP_ONLY_DEDUPE_MAX_ENTRIES,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * True when this packet was already seen inside the window (a duplicate).
   * Otherwise records it and returns false. A packet with no id (absent or 0)
   * is never a duplicate.
   */
  checkAndRecord(fromNum: number | null | undefined, packetId: number | null | undefined): boolean {
    if (fromNum === null || fromNum === undefined) return false;
    if (packetId === null || packetId === undefined || packetId === 0) return false;
    const now = this.now();
    this.pruneExpired(now);
    const key = `${fromNum >>> 0}:${packetId >>> 0}`;
    const at = this.seen.get(key);
    if (at !== undefined && now - at < this.windowMs) return true;
    if (at !== undefined) this.seen.delete(key);
    this.seen.set(key, now);
    while (this.seen.size > this.maxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
    return false;
  }

  get size(): number {
    return this.seen.size;
  }

  clear(): void {
    this.seen.clear();
  }

  private pruneExpired(now: number): void {
    for (const [key, at] of this.seen) {
      if (now - at < this.windowMs) break;
      this.seen.delete(key);
    }
  }
}
