import { describe, it, expect } from 'vitest';
import { buildRouteLinks, pickRouteHops } from './meshcoreRouteEvidence.js';
import { routeLinkKey } from '../../utils/meshcoreRouteChain.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const key = (prefix: string) => prefix.padEnd(64, '0');
const A = key('aa01');
const B = key('aa02');
const US = key('ff');

describe('buildRouteLinks (#6991)', () => {
  it('ranks a measured link over a learned one, and more sightings over fewer', () => {
    const links = buildRouteLinks({
      measured: [{ a: A, b: US, at: NOW }],
      learned: [{ a: A, b: US, at: NOW, observations: 1 }, { a: B, b: US, at: NOW, observations: 1 }, { a: A, b: B, at: NOW, observations: 20 }],
    }, NOW);
    expect(links.get(routeLinkKey(US, A))).toBe(1);
    expect(links.get(routeLinkKey(A, B))!).toBeGreaterThan(links.get(routeLinkKey(B, US))!);
  });

  it('halves a link every week', () => {
    const links = buildRouteLinks({ measured: [{ a: A, b: B, at: NOW - 7 * DAY }], learned: [] }, NOW);
    expect(links.get(routeLinkKey(A, B))).toBeCloseTo(0.5);
  });
});

describe('pickRouteHops', () => {
  const contacts = [
    { publicKey: A, advType: 2, lastSeen: NOW },
    { publicKey: B, advType: 3, lastSeen: NOW },
    { publicKey: key('aa03'), advType: 1, lastSeen: NOW },
  ];
  const links = new Map([[routeLinkKey(B, US), 0.9]]);

  it('picks among relays only, using the receiver', () => {
    const picks = pickRouteHops({ hops: ['aa'], contacts, links, receiverKey: US, now: NOW })!;
    expect(picks[0].publicKey).toBe(B);
    expect(picks[0].alternatives).toEqual([A]);
  });

  it('does no work when no hop is shared', () => {
    expect(pickRouteHops({ hops: ['aa01'], contacts, links, now: NOW })).toBeUndefined();
  });

  it('ignores a channel pseudo-key as the sender', () => {
    expect(pickRouteHops({ hops: ['aa'], contacts, links, receiverKey: US, senderKey: 'channel-0', now: NOW })![0].publicKey).toBe(B);
  });
});
