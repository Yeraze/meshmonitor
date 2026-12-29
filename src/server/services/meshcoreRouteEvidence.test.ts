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
  const node = (publicKey: string, name: string, relay = true) => ({ publicKey, name, relay, position: null, lastHeardMs: NOW });
  const evidence = {
    nodes: [node(A, 'Alpha'), node(B, 'Bravo'), node(key('aa03'), 'Phone', false)],
    links: new Map([[routeLinkKey(B, US), 0.9]]),
  };

  it('picks among relays only, using the receiver', () => {
    const [hop] = pickRouteHops({ hops: ['aa'], evidence, receiverKey: US, now: NOW });
    expect(hop).toMatchObject({ publicKey: B, name: 'Bravo', alternatives: ['Alpha'] });
  });

  it('is sure of a hop only one relay matches', () => {
    expect(pickRouteHops({ hops: ['aa01'], evidence, now: NOW })).toEqual([{ publicKey: A, name: 'Alpha', confidence: 1, alternatives: [] }]);
  });

  it('ignores a channel pseudo-key as the sender', () => {
    expect(pickRouteHops({ hops: ['aa'], evidence, receiverKey: US, senderKey: 'channel-0', now: NOW })[0].publicKey).toBe(B);
  });
});
