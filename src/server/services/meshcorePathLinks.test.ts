/**
 * MeshCore path links: the pure extraction / exact-match resolution rules and
 * the in-memory recorder (aggregation, per-packet dedup, flush, prune).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  extractPathLinks,
  pathEndpointPairs,
  pathObservationFromOta,
  resolveHopExact,
  relayKeysOf,
} from './meshcorePathLinkExtract.js';
import { MeshCorePathLinkRecorder, PATH_LINK_RETENTION_MS } from './meshcorePathLinks.js';

vi.mock('../../services/database.js', () => ({ default: {} }));

const key = (prefix: string, fill = '0'): string => (prefix + fill.repeat(64)).slice(0, 64);
const R1 = key('a1', '1'); // repeater, prefix a1
const R2 = key('b2', '2'); // repeater, prefix b2
const R3a = key('c3aa', '3'); // two repeaters share prefix c3
const R3b = key('c3bb', '4');
const ROOM = key('d4', '5'); // room server
const COMP = key('e5', '6'); // companion: never a relay
const SELF = key('f0', '7');
const SENDER = key('99', '8');

const NODES = [
  { publicKey: R1, advType: 2 },
  { publicKey: R2, advType: 2 },
  { publicKey: R3a, advType: 2 },
  { publicKey: R3b, advType: 2 },
  { publicKey: ROOM, advType: 3 },
  { publicKey: COMP, advType: 1 },
];

const sorted = (pairs: Array<[string, string]>) => pairs.map(([a, b]) => `${a}|${b}`).sort();
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

describe('extractPathLinks', () => {
  it('links consecutive hops, last hop to the receiver, and the sender to the first hop', () => {
    const out = extractPathLinks({ hops: ['a1', 'b2', 'd4'], senderKey: SENDER, receiverKey: SELF, nodes: NODES });
    expect(sorted(out)).toEqual([pair(SENDER, R1), pair(R1, R2), pair(R2, ROOM), pair(ROOM, SELF)].sort());
    for (const [a, b] of out) expect(a < b).toBe(true);
  });

  it('drops every edge touching an ambiguous hop and does not bridge across it', () => {
    const out = extractPathLinks({ hops: ['a1', 'c3', 'b2'], receiverKey: SELF, nodes: NODES });
    expect(sorted(out)).toEqual([pair(R2, SELF)]);
  });

  it('drops an unknown hop and a hop matching only a companion', () => {
    expect(extractPathLinks({ hops: ['a1', '77', 'b2'], nodes: NODES })).toEqual([]);
    expect(extractPathLinks({ hops: ['e5'], receiverKey: SELF, nodes: NODES })).toEqual([]);
  });

  it('resolves a longer prefix that is unique', () => {
    expect(resolveHopExact(relayKeysOf(NODES), 'c3aa')).toBe(R3a);
    expect(resolveHopExact(relayKeysOf(NODES), 'c3')).toBeNull();
  });

  it('zero hops from a known sender links sender and receiver', () => {
    expect(sorted(extractPathLinks({ hops: [], senderKey: SENDER, receiverKey: SELF, nodes: NODES }))).toEqual([pair(SENDER, SELF)]);
    expect(extractPathLinks({ hops: [], receiverKey: SELF, nodes: NODES })).toEqual([]);
  });

  it('skips self-loops and duplicates within one packet', () => {
    expect(sorted(extractPathLinks({ hops: ['a1', 'a1', 'b2', 'a1', 'b2'], nodes: NODES }))).toEqual([pair(R1, R2)]);
  });

  it('rejects a path with a malformed hop', () => {
    expect(pathEndpointPairs({ hops: ['a1', 'zz'] })).toEqual([]);
    expect(pathEndpointPairs({ hops: ['a1', 'abc'] })).toEqual([]);
  });
});

describe('pathObservationFromOta', () => {
  it('takes flood paths and ignores TRACE and direct packets still en route', () => {
    expect(pathObservationFromOta({ payload_type: 2, route_type: 1, path_hops: ['a1'] }, SELF)).toMatchObject({ hops: ['a1'], receiverKey: SELF });
    expect(pathObservationFromOta({ payload_type: 2, route_type: 0, path_hops: ['a1'] }, SELF)).not.toBeNull();
    expect(pathObservationFromOta({ payload_type: 9, route_type: 1, path_hops: ['a1'] }, SELF)).toBeNull();
    expect(pathObservationFromOta({ payload_type: 2, route_type: 2, hop_count: 2, path_hops: ['a1', 'b2'] }, SELF)).toBeNull();
    // Direct, zero hops, no sender known: nothing to learn.
    expect(pathObservationFromOta({ payload_type: 2, route_type: 2, hop_count: 0, path_hops: [] }, SELF)).toBeNull();
  });

  it('no receiver edge when no receiver is given (MQTT observer)', () => {
    const obs = pathObservationFromOta({ payload_type: 2, route_type: 1, path_hops: ['a1', 'b2'] }, null)!;
    expect(sorted(extractPathLinks({ ...obs, nodes: NODES }))).toEqual([pair(R1, R2)]);
  });
});

describe('MeshCorePathLinkRecorder', () => {
  const make = () => {
    const upserts: Array<{ sourceId: string; deltas: unknown[] }> = [];
    const prunes: Array<{ sourceId: string; cutoff: number }> = [];
    const rec = new MeshCorePathLinkRecorder(
      async () => NODES,
      async (sourceId, deltas) => { upserts.push({ sourceId, deltas }); },
      async (sourceId, cutoff) => { prunes.push({ sourceId, cutoff }); },
      3_600_000,
    );
    return { rec, upserts, prunes };
  };

  it('aggregates per source, resolves at flush, and prunes at most once an hour', async () => {
    const { rec, upserts, prunes } = make();
    const T = 1_800_000_000_000;
    rec.record('s1', { hops: ['a1', 'b2'], receiverKey: SELF }, T);
    rec.record('s1', { hops: ['a1', 'b2'], receiverKey: SELF }, T + 10);
    rec.record('s1', { hops: ['c3', 'b2'] }, T + 20); // ambiguous: dropped at flush
    rec.record('s2', { hops: ['a1', 'b2'] }, T + 30);
    await rec.flushSource('s1', T + 100);
    expect(upserts).toHaveLength(1);
    expect(upserts[0].sourceId).toBe('s1');
    const deltas = upserts[0].deltas as Array<{ nodeA: string; nodeB: string; observations: number; firstSeenAt: number; lastSeenAt: number }>;
    const byPair = new Map(deltas.map((d) => [`${d.nodeA}|${d.nodeB}`, d]));
    expect(byPair.get(pair(R1, R2))).toMatchObject({ observations: 2, firstSeenAt: T, lastSeenAt: T + 10 });
    expect(byPair.get(pair(R2, SELF))).toMatchObject({ observations: 2 });
    expect(byPair.size).toBe(2);
    expect(prunes).toEqual([{ sourceId: 's1', cutoff: T + 100 - PATH_LINK_RETENTION_MS }]);
    expect(rec.pendingCount('s2')).toBe(1);

    rec.record('s1', { hops: ['a1', 'b2'] }, T + 200);
    await rec.flushSource('s1', T + 300);
    expect(prunes).toHaveLength(1); // within the hour
    rec.stop();
  });

  it('counts each edge once per physical packet (packet-hash dedup)', async () => {
    const { rec, upserts } = make();
    const T = 1_800_000_000_000;
    // The same packet heard by two observers with paths sharing a1→b2.
    rec.record('s1', { hops: ['a1', 'b2'], packetKey: 'P1' }, T);
    rec.record('s1', { hops: ['a1', 'b2', 'd4'], packetKey: 'P1' }, T + 1);
    rec.record('s1', { hops: ['a1', 'b2'], packetKey: 'P2' }, T + 2);
    await rec.flushSource('s1', T + 10);
    const deltas = upserts[0].deltas as Array<{ nodeA: string; nodeB: string; observations: number }>;
    const byPair = new Map(deltas.map((d) => [`${d.nodeA}|${d.nodeB}`, d.observations]));
    expect(byPair.get(pair(R1, R2))).toBe(2);
    expect(byPair.get(pair(R2, ROOM))).toBe(1);
    rec.stop();
  });

  it('discardSource drops pending pairs without writing', async () => {
    const { rec, upserts } = make();
    rec.record('s1', { hops: ['a1', 'b2'] });
    rec.discardSource('s1');
    await rec.flushAll();
    expect(upserts).toEqual([]);
    rec.stop();
  });

  it('a failing write never throws', async () => {
    const rec = new MeshCorePathLinkRecorder(async () => NODES, async () => { throw new Error('db down'); }, async () => {}, 3_600_000);
    rec.record('s1', { hops: ['a1', 'b2'] });
    await expect(rec.flushSource('s1')).resolves.toBeUndefined();
    rec.stop();
  });
});
