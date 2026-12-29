/**
 * Whole-route hop resolution (#6991), with an accuracy harness: routes whose
 * true repeaters are known, cut to 1-byte hashes, resolved by the old forward
 * walk and by the whole-route search.
 */
import { describe, it, expect } from 'vitest';
import { resolveRouteChain, routeLinkKey, type RouteChainNode } from './meshcoreRouteChain.js';
import { resolveRoute, type RoutePick } from './meshcorePath.js';
import { calculateDistance } from './distance.js';

const NOW = 1_800_000_000_000;
const key = (prefix: string) => prefix.padEnd(64, '0');
const node = (prefix: string, lat?: number, lon?: number, lastHeardMs = NOW): RouteChainNode => ({
  publicKey: key(prefix),
  position: lat === undefined || lon === undefined ? null : { lat, lon },
  lastHeardMs,
});
const links = (...pairs: Array<[string, string]>) => new Map(pairs.map(([a, b]) => [routeLinkKey(key(a), key(b)), 0.9]));
const picked = (hops: RoutePick[]) => hops.map((h) => h.publicKey);

describe('resolveRouteChain', () => {
  it('lets a link near the receiver correct a hop far from it', () => {
    // aa1–bb1 and aa2–bb2 are the only links; the receiver hears bb2.
    const result = resolveRouteChain({
      hops: ['aa', 'bb'],
      relays: [node('aa01'), node('aa02'), node('bb01'), node('bb02')],
      links: links(['aa01', 'bb01'], ['aa02', 'bb02'], ['bb02', 'ff']),
      receiver: node('ff'),
      now: NOW,
    });
    expect(picked(result)).toEqual([key('aa02'), key('bb02')]);
    expect(result[0].confidence).toBeGreaterThan(0.9);
    expect(result[0].alternatives).toEqual([key('aa01')]);
  });

  it('anchors the first hop on a known sender', () => {
    const result = resolveRouteChain({
      hops: ['aa'],
      relays: [node('aa01'), node('aa02')],
      links: links(['ee', 'aa02']),
      sender: node('ee'),
      now: NOW,
    });
    expect(picked(result)).toEqual([key('aa02')]);
  });

  it('prefers a seen link to a nearer repeater', () => {
    const result = resolveRouteChain({
      hops: ['aa'],
      relays: [node('aa01', 40.01, -75), node('aa02', 40.6, -75)],
      links: links(['aa02', 'ff']),
      receiver: node('ff', 40, -75),
      now: NOW,
    });
    expect(picked(result)).toEqual([key('aa02')]);
  });

  it('prefers a recently heard repeater when nothing else tells them apart', () => {
    const result = resolveRouteChain({
      hops: ['aa'],
      relays: [node('aa01', undefined, undefined, NOW - 60 * 86_400_000), node('aa02')],
      links: new Map(),
      now: NOW,
    });
    expect(picked(result)).toEqual([key('aa02')]);
  });

  it('says so when it cannot tell, and keeps tied picks in one chain', () => {
    const result = resolveRouteChain({
      hops: ['aa', 'bb'],
      relays: [node('aa01'), node('aa02'), node('bb02'), node('bb01')],
      links: links(['aa01', 'bb01'], ['aa02', 'bb02']),
      now: NOW,
    });
    expect(result[0].confidence).toBe(0);
    expect(picked(result)).toEqual([key('aa01'), key('bb01')]);
  });

  it('passes over an unknown hop', () => {
    const result = resolveRouteChain({
      hops: ['aa', 'cc', 'bb'],
      relays: [node('aa01'), node('bb01')],
      links: new Map(),
      now: NOW,
    });
    expect(picked(result)).toEqual([key('aa01'), null, key('bb01')]);
    expect(result[1].confidence).toBe(0);
  });

  it('returns nothing for an empty route', () => {
    expect(resolveRouteChain({ hops: [], relays: [], links: new Map(), now: NOW })).toEqual([]);
  });
});

/** Repeatable pseudo-random numbers (mulberry32). */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A mesh where 60 repeaters share 20 one-byte hashes, half of them have no
 * position, and only `learnedShare` of the real links have been seen.
 */
function accuracy(seed: number, learnedShare: number): { before: number; after: number } {
  const rand = random(seed);
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
  const repeaters = Array.from({ length: 60 }, (_, i) => ({
    publicKey: (0xa0 + (i % 20)).toString(16) + hex(62),
    name: `R${i}`,
    advType: 2,
    lat: 40 + rand() * 2,
    lon: -76 + rand() * 2,
    placed: rand() < 0.5,
  }));
  const receiver = { publicKey: hex(64), lat: 41, lon: -75 };
  const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => calculateDistance(a.lat, a.lon, b.lat, b.lon);
  const all = [...repeaters, receiver];
  const real = new Map(all.map((a) => [a.publicKey, all.filter((b) => b !== a && km(a, b) < 45)]));
  const learned = new Map<string, number>();
  for (const [a, peers] of real) {
    for (const b of peers) if (a < b.publicKey && rand() < learnedShare) learned.set(routeLinkKey(a, b.publicKey), 0.3 + rand() * 0.6);
  }
  const contacts = repeaters.map((r) => ({
    publicKey: r.publicKey, name: r.name, advType: 2,
    ...(r.placed ? { latitude: r.lat, longitude: r.lon } : {}),
  }));
  const relays = repeaters.map((r) => ({ publicKey: r.publicKey, position: r.placed ? { lat: r.lat, lon: r.lon } : null, lastHeardMs: NOW }));

  let hopCount = 0;
  let before = 0;
  let after = 0;
  for (let trial = 0; trial < 300; trial++) {
    // Walk out from the receiver over real links, then read it in travel order.
    const route: typeof repeaters = [];
    let at: string = receiver.publicKey;
    for (let step = 0; step < 4; step++) {
      const next = (real.get(at) ?? []).filter((p) => p !== receiver && !route.includes(p as (typeof repeaters)[number]));
      if (next.length === 0) break;
      const hop = next[Math.floor(rand() * next.length)] as (typeof repeaters)[number];
      route.unshift(hop);
      at = hop.publicKey;
    }
    const hops = route.map((r) => r.publicKey.slice(0, 2));
    const old = resolveRoute(hops, contacts);
    const chain = resolveRouteChain({
      hops, relays, links: learned, now: NOW,
      receiver: { publicKey: receiver.publicKey, position: { lat: receiver.lat, lon: receiver.lon } },
    });
    expect(chain.every((h) => h.confidence >= 0 && h.confidence <= 1)).toBe(true);
    route.forEach((r, i) => {
      hopCount++;
      if (old[i].name === r.name) before++;
      if (chain[i].publicKey === r.publicKey) after++;
    });
  }
  return { before: before / hopCount, after: after / hopCount };
}

describe('accuracy on 1-byte routes with known repeaters', () => {
  it.each([[0, 0.05], [0.3, 0.15], [0.7, 0.3]])('with %s of the links learned, beats the forward walk by %s', (share, margin) => {
    const runs = [1, 2, 3, 4, 5].map((seed) => accuracy(seed, share));
    const mean = (pick: (r: { before: number; after: number }) => number) => runs.reduce((sum, r) => sum + pick(r), 0) / runs.length;
    const before = mean((r) => r.before);
    const after = mean((r) => r.after);
    expect(after).toBeGreaterThan(before + margin);
  });
});
