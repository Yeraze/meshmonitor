/**
 * Cross-protocol reply threading for the MT↔MC Bridge (#6667).
 *
 * The bridge template (`src/components/automations/templates/bridge.ts`) is two
 * plain `action.sendMessage` rules whose text starts with a protocol tag
 * ("MT@name: " / "MC@name: "). That tag is how the executor spots a bridge
 * relay, so saved Bridge automations get this without being edited.
 *
 * Two short-lived in-memory maps:
 *
 *  - **From MeshCore** (MC→MT relays): the Meshtastic packet id the bridge sent,
 *    mapped to the MeshCore sender's name. When a Meshtastic user replies to that
 *    packet, the MT→MC relay addresses the MeshCore side with `@[name] ` in place
 *    of the bare "↩️ reply: " prefix.
 *  - **From Meshtastic** (MT→MC relays): the Meshtastic sender's name, mapped to
 *    the packet id of their last relayed message. When MeshCore text mentions
 *    that name (`@[name]` or `@[MT@name]`), the MC→MT relay threads onto that
 *    packet (replyId) and drops the mention from the text.
 *
 * Entries expire after {@link BRIDGE_REPLY_TTL_MS}; each namespace keeps at most
 * {@link BRIDGE_REPLY_MAX_ENTRIES}, evicting the oldest. Lost on restart by design.
 * Nothing here sends a packet: it only changes a relay's replyId and text.
 */

export const BRIDGE_REPLY_TTL_MS = 2 * 60 * 60 * 1000;
export const BRIDGE_REPLY_MAX_ENTRIES = 200;

interface Entry<V> { value: V; at: number }

/** Insertion-ordered map with a TTL and a size cap; a re-set moves the key to newest. */
export class BoundedTtlMap<V> {
  private readonly m = new Map<string, Entry<V>>();
  constructor(private readonly ttlMs = BRIDGE_REPLY_TTL_MS, private readonly max = BRIDGE_REPLY_MAX_ENTRIES) {}

  get size(): number { return this.m.size; }

  set(key: string, value: V, now: number): void {
    this.m.delete(key);
    this.m.set(key, { value, at: now });
    this.prune(now);
    while (this.m.size > this.max) {
      const oldest = this.m.keys().next().value;
      if (oldest === undefined) break;
      this.m.delete(oldest);
    }
  }

  get(key: string, now: number): V | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (now - e.at >= this.ttlMs) {
      this.m.delete(key);
      return undefined;
    }
    return e.value;
  }

  /** Drop expired entries from the front (oldest first). */
  prune(now: number): void {
    for (const [k, e] of this.m) {
      if (now - e.at < this.ttlMs) break;
      this.m.delete(k);
    }
  }
}

/** One bounded map per namespace (a source, or a source + channel). */
class NamespacedStore<V> {
  private readonly spaces = new Map<string, BoundedTtlMap<V>>();
  set(ns: string, key: string, value: V, now: number): void {
    let space = this.spaces.get(ns);
    if (!space) { space = new BoundedTtlMap<V>(); this.spaces.set(ns, space); }
    space.set(key, value, now);
  }
  get(ns: string, key: string, now: number): V | undefined {
    const space = this.spaces.get(ns);
    if (!space) return undefined;
    const v = space.get(key, now);
    space.prune(now);
    if (space.size === 0) this.spaces.delete(ns);
    return v;
  }
  clear(): void { this.spaces.clear(); }
}

/** MC→MT: Meshtastic source → (packet id the bridge sent → MeshCore sender name). */
const fromMeshCore = new NamespacedStore<string>();
/** MT→MC: Meshtastic source + channel → (lower-cased MT sender name → their packet id). */
const fromMeshtastic = new NamespacedStore<number>();

const mtChannelNs = (mtSourceId: string | null, channel: number) => `${mtSourceId ?? ''}:${channel}`;
const nameKey = (name: string) => name.trim().toLowerCase();

/** Record a Meshtastic packet the bridge sent while relaying a MeshCore message. */
export function recordRelayedFromMeshCore(mtSourceId: string | null, mtPacketId: number, mcSenderName: string, now: number): void {
  const name = mcSenderName.trim();
  if (!name || !Number.isFinite(mtPacketId)) return;
  fromMeshCore.set(mtSourceId ?? '', String(mtPacketId), name, now);
}

/** The MeshCore sender of a packet the bridge relayed onto Meshtastic, if still known. */
export function lookupRelayedFromMeshCore(mtSourceId: string | null, mtPacketId: number, now: number): string | undefined {
  if (!Number.isFinite(mtPacketId)) return undefined;
  return fromMeshCore.get(mtSourceId ?? '', String(mtPacketId), now);
}

/** Record a Meshtastic sender's message that the bridge relayed onto MeshCore. */
export function recordRelayedFromMeshtastic(mtSourceId: string | null, mtChannel: number, mtSenderName: string, mtPacketId: number, now: number): void {
  const key = nameKey(mtSenderName);
  if (!key || !Number.isFinite(mtPacketId) || !Number.isFinite(mtChannel)) return;
  fromMeshtastic.set(mtChannelNs(mtSourceId, mtChannel), key, mtPacketId, now);
}

/** Last relayed packet id of a Meshtastic sender on this source + channel, if still known. */
export function lookupRelayedFromMeshtastic(mtSourceId: string | null, mtChannel: number, mtSenderName: string, now: number): number | undefined {
  return fromMeshtastic.get(mtChannelNs(mtSourceId, mtChannel), nameKey(mtSenderName), now);
}

/** Test hook: forget everything. */
export function clearBridgeReplyMaps(): void {
  fromMeshCore.clear();
  fromMeshtastic.clear();
}

/**
 * MeshCore mention token: `@[name]`, as the MeshCore apps write it, with the
 * optional `:` MeshMonitor's own reply composer adds and any spaces after it.
 */
const MENTION = /@\[([^\]\r\n]{1,64})\]:?[ \t]*/g;

/** The name a mention refers to: `MT@bob` and `bob` both mean the relayed sender "bob". */
export function mentionName(raw: string): string {
  return raw.trim().replace(/^MT@/i, '').trim();
}

/**
 * Find the first `@[name]` mention in `text` that `resolve` knows, and return
 * its value plus the text with that one token removed. Undefined when no
 * mention resolves, or when removing it would leave nothing to send.
 */
export function resolveBridgedMention<T>(
  text: string,
  resolve: (name: string) => T | undefined,
): { value: T; stripped: string } | undefined {
  for (const m of text.matchAll(MENTION)) {
    const name = mentionName(m[1]);
    if (!name) continue;
    const value = resolve(name);
    if (value === undefined) continue;
    const at = m.index ?? 0;
    const stripped = (text.slice(0, at) + text.slice(at + m[0].length)).trim();
    if (!stripped) return undefined;
    return { value, stripped };
  }
  return undefined;
}

/**
 * Which way a send relays, or null when it is not a bridge relay: a channel
 * `trigger.message` whose rendered text starts with the trigger's own
 * protocol tag ("MT@" from Meshtastic, "MC@" from MeshCore).
 */
export function bridgeRelayDirection(fields: Record<string, unknown>, renderedText: string): 'mt-to-mc' | 'mc-to-mt' | null {
  if (fields.isDM === true || fields.isChannel !== true) return null;
  if (fields.protocol === 'meshtastic' && renderedText.startsWith('MT@')) return 'mt-to-mc';
  if (fields.protocol === 'meshcore' && renderedText.startsWith('MC@')) return 'mc-to-mt';
  return null;
}
