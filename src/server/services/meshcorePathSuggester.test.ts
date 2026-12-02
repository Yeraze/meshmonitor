/**
 * Path suggester (#6634): graph building, prefix resolution, scoring and the
 * cheapest-path search. Pure — no database.
 */
import { describe, it, expect } from 'vitest';
import { suggestPath, gatherSuggesterInput, type SuggesterInput, type SuggesterNode } from './meshcorePathSuggester.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const key = (prefix: string) => (prefix + '0'.repeat(64)).slice(0, 64);

const LOCAL = key('00');
const TARGET = key('ee');
const R1 = key('a1');
const R2 = key('b2');
const R3 = key('c3');
const R4 = key('d4');

function node(publicKey: string, o: Partial<SuggesterNode> = {}): SuggesterNode {
  return { publicKey, name: publicKey.slice(0, 4), advType: 2, latitude: null, longitude: null, outPath: null, pathLen: null, ...o };
}

function input(o: Partial<SuggesterInput> = {}): SuggesterInput {
  return {
    now: NOW,
    localKey: LOCAL,
    targetKey: TARGET,
    hashBytes: 1,
    nodes: [
      node(LOCAL, { advType: 1 }),
      node(TARGET, { advType: 1 }),
      node(R1), node(R2), node(R3), node(R4),
    ],
    heardRoutes: [],
    links: [],
    dmAttempts: [],
    ...o,
  };
}

/** A message the target sent that reached us through `hops` (sender → hops → us). */
const heard = (hops: string[], ageMs = HOUR) => ({ sender: TARGET, hops, heardAt: NOW - ageMs });

describe('suggestPath', () => {
  it('needs our own key and a known contact', () => {
    expect(suggestPath(input({ localKey: '' })).reason).toBe('no_local_node');
    expect(suggestPath(input({ targetKey: key('ff') })).reason).toBe('unknown_contact');
  });

  it('says no_route when nothing links us to the contact', () => {
    const r = suggestPath(input({ heardRoutes: [heard(['a1'])].map((h) => ({ ...h, sender: null })) }));
    expect(r.reason).toBe('no_route');
    expect(r.suggestion).toBeNull();
  });

  it('refuses to suggest a path to our own node', () => {
    expect(suggestPath(input({ targetKey: LOCAL })).reason).toBe('self');
  });

  it('matches a channel sender by its unique display name', () => {
    const chan = { sender: 'channel-0', senderName: 'ee00', hops: ['a1'], heardAt: NOW - HOUR };
    expect(suggestPath(input({ heardRoutes: [chan] })).suggestion?.outPath).toBe('a1');
    // Two nodes share the name: no match, no route.
    const nodes = [...input().nodes, node(key('ef'), { advType: 1, name: 'ee00' })];
    expect(suggestPath(input({ nodes, heardRoutes: [chan] })).reason).toBe('no_route');
  });

  it('builds a path from heard routes, reversed into our direction', () => {
    // Target → c3 → a1 → us, so our path out is a1 then c3.
    const r = suggestPath(input({ heardRoutes: [heard(['c3', 'a1']), heard(['c3', 'a1'])] }));
    expect(r.reason).toBe('ok');
    expect(r.suggestion?.outPath).toBe('a1,c3');
    expect(r.suggestion?.hops.map((h) => h.publicKey)).toEqual([R1, R3]);
    expect(r.suggestion?.edges).toHaveLength(3);
    expect(r.suggestion?.edges[0].evidence.heard).toBe(2);
  });

  it('prefers the shorter path when evidence is equal', () => {
    const r = suggestPath(input({ heardRoutes: [heard(['c3', 'b2', 'a1']), heard(['d4'])] }));
    expect(r.suggestion?.outPath).toBe('d4');
  });

  it('prefers a path our DMs were delivered on over a shorter one that timed out', () => {
    const r = suggestPath(input({
      heardRoutes: [heard(['d4']), heard(['c3', 'a1'])],
      dmAttempts: [
        { contactPublicKey: TARGET, pathHex: 'd4', outcome: 'timeout', sentAt: NOW - HOUR },
        { contactPublicKey: TARGET, pathHex: 'd4', outcome: 'timeout', sentAt: NOW - HOUR },
        { contactPublicKey: TARGET, pathHex: 'd4', outcome: 'timeout', sentAt: NOW - HOUR },
        { contactPublicKey: TARGET, pathHex: 'a1,c3', outcome: 'delivered', sentAt: NOW - HOUR },
      ],
    }));
    expect(r.suggestion?.outPath).toBe('a1,c3');
    const viaD4 = suggestPath(input({ heardRoutes: [heard(['d4']), heard(['c3', 'a1'])] }));
    expect(viaD4.suggestion?.outPath).toBe('d4');
    expect(r.stats.dmAttempts).toBe(4);
  });

  it('suggests a direct path when the contact is heard direct', () => {
    const r = suggestPath(input({ nodes: [...input().nodes.filter((n) => n.publicKey !== TARGET), node(TARGET, { advType: 1, pathLen: 0, outPath: '' })] }));
    expect(r.suggestion?.outPath).toBe('');
    expect(r.suggestion?.hops).toEqual([]);
    expect(r.sameAsCurrent).toBe(true);
  });

  it('ignores evidence older than the window', () => {
    const r = suggestPath(input({ heardRoutes: [heard(['a1'], 40 * 24 * HOUR)] }));
    expect(r.reason).toBe('no_route');
  });

  it('never routes through another companion', () => {
    const companion = key('a1');
    const nodes = input().nodes.map((n) => (n.publicKey === companion ? { ...n, advType: 1 } : n));
    const r = suggestPath(input({ nodes, links: [
      { a: LOCAL, b: companion, snr: 5, heardAt: NOW, kind: 'neighbor' },
      { a: companion, b: TARGET, snr: 5, heardAt: NOW, kind: 'neighbor' },
    ] }));
    expect(r.reason).toBe('no_route');
  });

  describe('hop prefix collisions', () => {
    const R1b = key('a1ff');
    const collide = () => [...input().nodes, node(R1b)];

    it('drops a link through an ambiguous hop it cannot resolve', () => {
      const r = suggestPath(input({ nodes: collide(), heardRoutes: [heard(['a1'])] }));
      expect(r.reason).toBe('no_route');
      expect(r.stats.droppedAmbiguous).toBeGreaterThan(0);
    });

    it('resolves it from a neighbour link to exactly one candidate', () => {
      const r = suggestPath(input({
        nodes: collide(),
        heardRoutes: [heard(['a1'])],
        links: [{ a: R1b, b: LOCAL, snr: 6, heardAt: NOW - HOUR, kind: 'neighbor' }],
      }));
      expect(r.suggestion?.hops.map((h) => h.publicKey)).toEqual([R1b]);
      // Another repeater shares the 1-byte token, so the UI should warn.
      expect(r.suggestion?.hops[0].ambiguous).toBe(true);
    });

    it('resolves it by distance when one candidate is clearly nearer', () => {
      const nodes = collide().map((n) => {
        if (n.publicKey === LOCAL) return { ...n, latitude: 26.0, longitude: -80.0 };
        if (n.publicKey === R1) return { ...n, latitude: 26.05, longitude: -80.0 };
        if (n.publicKey === R1b) return { ...n, latitude: 27.0, longitude: -80.0 };
        return n;
      });
      const r = suggestPath(input({ nodes, heardRoutes: [heard(['a1'])] }));
      expect(r.suggestion?.hops.map((h) => h.publicKey)).toEqual([R1]);
    });

    it('does not guess by distance when a candidate has no position', () => {
      const nodes = collide().map((n) => {
        if (n.publicKey === LOCAL) return { ...n, latitude: 26.0, longitude: -80.0 };
        if (n.publicKey === R1) return { ...n, latitude: 26.05, longitude: -80.0 };
        return n;
      });
      expect(suggestPath(input({ nodes, heardRoutes: [heard(['a1'])] })).reason).toBe('no_route');
    });
  });

  it('scores the current path and reports when it is already the best', () => {
    const nodes = input().nodes.map((n) => (n.publicKey === TARGET ? { ...n, outPath: 'a1', pathLen: 1 } : n));
    const r = suggestPath(input({ nodes, heardRoutes: [heard(['a1'])] }));
    expect(r.current.evaluation?.outPath).toBe('a1');
    expect(r.sameAsCurrent).toBe(true);
  });

  it('uses the requested hop width in the suggested path', () => {
    const r = suggestPath(input({ hashBytes: 2, heardRoutes: [heard(['a1'])] }));
    expect(r.suggestion?.outPath).toBe('a100');
    expect(r.suggestion?.hashBytes).toBe(2);
  });

  it('penalises weak links by SNR', () => {
    const r = suggestPath(input({ links: [
      { a: LOCAL, b: R1, snr: -12, heardAt: NOW, kind: 'trace' },
      { a: R1, b: TARGET, snr: -12, heardAt: NOW, kind: 'trace' },
      { a: LOCAL, b: R2, snr: 8, heardAt: NOW, kind: 'trace' },
      { a: R2, b: TARGET, snr: 8, heardAt: NOW, kind: 'trace' },
    ] }));
    expect(r.suggestion?.outPath).toBe('b2');
    expect(r.suggestion?.edges[0].evidence.avgSnr).toBe(8);
  });
});

describe('gatherSuggesterInput', () => {
  it('maps every evidence kind and keeps only settled attempts', async () => {
    const got = await gatherSuggesterInput({
      getNodesBySource: async () => [{ publicKey: R1, advType: 2 }],
      getHeardRouteSamples: async () => ({
        messages: [{ fromPublicKey: TARGET, fromName: 'Alice', routePath: 'c3,a1', heardAt: NOW }],
        packets: [{ senderPubKey: null, pathHops: 'b2,zz', heardAt: NOW }],
      }),
      getNeighbors: async () => [{ publicKey: R1, neighborPublicKey: R2, snr: 4, timestamp: NOW }],
      getResolvedLinks: async () => [
        { senderPublicKey: R2, receiverPublicKey: R3, snrQuarterDb: 20, timestamp: NOW },
        { senderPublicKey: null, receiverPublicKey: R3, snrQuarterDb: 20, timestamp: NOW },
      ],
      getSettledDmAttempts: async () => [
        { contactPublicKey: TARGET, pathHex: 'a1', outcome: 'delivered', sentAt: NOW },
        { contactPublicKey: TARGET, pathHex: 'a1', outcome: 'pending', sentAt: NOW },
      ],
    }, 'src', LOCAL, TARGET, 1, NOW);
    expect(got.nodes[0]).toMatchObject({ publicKey: R1, name: null, outPath: null, pathLen: null });
    expect(got.heardRoutes).toEqual([
      { sender: TARGET, senderName: 'Alice', hops: ['c3', 'a1'], heardAt: NOW },
      { sender: null, hops: ['b2'], heardAt: NOW },
    ]);
    expect(got.links).toEqual([
      { a: R1, b: R2, snr: 4, heardAt: NOW, kind: 'neighbor' },
      { a: R2, b: R3, snr: 5, heardAt: NOW, kind: 'trace' },
    ]);
    expect(got.dmAttempts).toHaveLength(1);
  });
});
