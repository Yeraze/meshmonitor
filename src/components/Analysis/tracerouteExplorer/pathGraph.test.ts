import { describe, it, expect } from 'vitest';
import { buildRuns, HIDDEN_RELAY_KEY, nodeLabel, type ExplorerNodeWire, type ExplorerRunWire } from './explorerModel';
import { buildPathGraph, clipLabel, nodesSharingLeg, observedPaths, withDistinctLabels } from './pathGraph';

const S = 0x51, A = 0xa1, B = 0xb2, R1 = 0x11, R2 = 0x22, D = 0xd4;
const k = (n: number) => `mt:${n}`;

let nextId = 1;
/** A run from `from` to `to`; SNR in dB, one per hop incl. the destination. */
function wire(from: number, route: number[], to: number, snr: number[], back?: { route: number[]; snr: number[] }): ExplorerRunWire {
  const id = nextId++;
  const raw = (v: number[]) => JSON.stringify(v.map(n => n * 4));
  return {
    id, packetId: id, sourceId: 's', timestamp: 1000 + id, fromNodeNum: from, toNodeNum: to,
    route: JSON.stringify(route), snrTowards: raw(snr),
    routeBack: JSON.stringify(back?.route ?? []), snrBack: back ? raw(back.snr) : null,
    channel: 0, transportMechanism: 1,
  };
}

describe('observedPaths', () => {
  it('cuts a longer run to the A–B part and splits directions', () => {
    // S→A→R1→B→D out, D→B→A→S back.
    const runs = buildRuns([wire(S, [A, R1, B], D, [9, 5, -3, 9], { route: [B, A], snr: [8, 2, 8] })]);
    expect(observedPaths(runs, k(A), k(B))).toMatchObject([
      { direction: 'ab', nodes: [k(A), k(R1), k(B)], medianSnr: [5, -3], count: 1 },
      { direction: 'ba', nodes: [k(B), k(A)], medianSnr: [2], count: 1 },
    ]);
  });

  it('counts repeats, takes the median and keeps the newest time', () => {
    const runs = buildRuns([wire(A, [], B, [2]), wire(A, [], B, [6]), wire(A, [R1], B, [1, 1])]);
    const [direct, relayed] = observedPaths(runs, k(A), k(B));
    expect(direct).toMatchObject({ nodes: [k(A), k(B)], count: 2, medianSnr: [4] });
    expect(direct.lastSeen).toBe(runs[1].timestamp);
    expect(relayed.count).toBe(1);
  });

  it('leaves unknown-SNR hops out of the median', () => {
    const runs = buildRuns([wire(A, [], B, [-32]), wire(A, [], B, [6])]);
    expect(observedPaths(runs, k(A), k(B))[0]).toMatchObject({ count: 2, medianSnr: [6] });
  });

  it('skips runs that miss either node', () => {
    expect(observedPaths(buildRuns([wire(A, [R1], D, [1, 1])]), k(A), k(B))).toEqual([]);
  });
});

it('nodesSharingLeg counts legs shared with A and omits hidden relays', () => {
  const runs = buildRuns([wire(A, [0xffffffff, R1], B, [1, 1, 1]), wire(A, [], B, [1]), wire(R2, [], D, [1])]);
  expect([...nodesSharingLeg(runs, k(A))].sort()).toEqual([[k(R1), 1], [k(B), 2]].sort());
});

describe('routes into one node (#6813)', () => {
  it('takes every leg that reaches B from its own start, and none that starts there', () => {
    const runs = buildRuns([wire(A, [R1], B, [1, 1]), wire(S, [R1, B], D, [1, 1, 1]), wire(B, [], R2, [1])]);
    expect(observedPaths(runs, null, k(B)).map(p => p.nodes).sort()).toEqual([
      [k(S), k(R1), k(B)],
      [k(A), k(R1), k(B)],
    ].sort());
  });

  it('adds up the shared last link and lines nodes up by hops left to B', () => {
    const runs = buildRuns([wire(A, [R1], B, [1, 4]), wire(S, [R2, R1], B, [1, 1, 6])]);
    const g = buildPathGraph(observedPaths(runs, null, k(B)), true);
    const x = (n: number) => g.nodes.find(v => v.id === k(n))!.x;
    expect(g.edges.find(e => e.from === k(R1) && e.to === k(B))).toMatchObject({ out: { count: 2, medianSnr: 5 }, back: null });
    expect(x(A)).toBe(x(R2));
    expect(x(S)).toBeLessThan(x(A));
    expect(x(B)).toBe(Math.max(...g.nodes.map(n => n.x)));
  });
});

describe('buildPathGraph', () => {
  const graphOf = (...w: ExplorerRunWire[]) => buildPathGraph(observedPaths(buildRuns(w), k(A), k(B)));

  it('keeps the two directions of one link apart', () => {
    const g = graphOf(wire(A, [], B, [5], { route: [], snr: [-8] }));
    expect(g.edges).toHaveLength(1);
    expect(g.edges[0]).toMatchObject({
      from: k(A), to: k(B), out: { count: 1, medianSnr: 5 }, back: { count: 1, medianSnr: -8 },
    });
  });

  it('gives the same graph whichever node ran the traceroute', () => {
    const g = graphOf(wire(B, [], A, [-8], { route: [], snr: [5] }));
    expect(g.edges[0]).toMatchObject({ from: k(A), to: k(B), out: { medianSnr: 5 }, back: { medianSnr: -8 } });
  });

  it('labels directions correctly when paths use a relay link both ways round', () => {
    // A→R1→R2→B and A→R2→R1→B: the R1–R2 link is crossed once each way.
    const g = graphOf(wire(A, [R1, R2], B, [1, 5, 1]), wire(A, [R2, R1], B, [1, 7, 1]));
    const mid = g.edges.filter(e => [e.from, e.to].sort().join() === [k(R1), k(R2)].sort().join());
    expect(mid).toHaveLength(1);
    const r1ToR2 = mid[0].from === k(R1) ? mid[0].out : mid[0].back;
    const r2ToR1 = mid[0].from === k(R1) ? mid[0].back : mid[0].out;
    expect(r1ToR2).toEqual({ count: 1, medianSnr: 5 });
    expect(r2ToR1).toEqual({ count: 1, medianSnr: 7 });
  });

  it('never merges two hidden relays', () => {
    const X = 0xffffffff;
    const g = graphOf(wire(A, [X], B, [1, 1]), wire(A, [X, R1], B, [1, 1, 1]));
    expect(g.nodes.filter(n => n.nodeKey === HIDDEN_RELAY_KEY)).toHaveLength(2);
  });

  it('puts A left, B right, and routes a direct link around the relay column', () => {
    const g = graphOf(wire(A, [R1], B, [1, 1]), wire(A, [], B, [1]));
    const x = (n: number) => g.nodes.find(v => v.id === k(n))!.x;
    expect(x(A)).toBeLessThan(x(R1));
    expect(x(R1)).toBeLessThan(x(B));
    const direct = g.edges.find(e => e.from === k(A) && e.to === k(B))!;
    const relay = g.nodes.find(v => v.id === k(R1))!;
    expect(direct.points).toHaveLength(3);
    expect(direct.points[1]).not.toEqual({ x: relay.x, y: relay.y });
  });

  it('is empty with no paths', () => {
    expect(buildPathGraph([])).toEqual({ nodes: [], edges: [], width: 0, height: 0 });
  });
});

describe('withDistinctLabels', () => {
  const labels = (rows: Array<[number, string | null, string | null]>, keys = rows.map(([n]) => k(n))) => {
    const nodes = new Map(rows.map(([nodeNum, shortName, longName]) => [k(nodeNum), { nodeNum, shortName, longName } as ExplorerNodeWire]));
    const out = withDistinctLabels(nodes, keys);
    return keys.map(key => clipLabel(nodeLabel(out, key)));
  };

  it('uses the long name only for nodes that share a short name', () => {
    expect(labels([[A, 'TRON', 'BOCA G2'], [B, 'TRON', 'CUTLER G2'], [R1, 'Yrze', 'StationG2']]))
      .toEqual(['BOCA G2', 'CUTLER G2', 'Yrze']);
  });

  it('adds the end of the ID when the long names match too, whole or once clipped', () => {
    expect(labels([[0x1234abcd, 'TRON', 'Relay'], [0x5678ef01, 'TRON', 'Relay']])).toEqual(['TRON abcd', 'TRON ef01']);
    expect(labels([[0x1234abcd, 'TRON', 'Downtown Tower North'], [0x5678ef01, 'TRON', 'Downtown Tower South']]))
      .toEqual(['TRON abcd', 'TRON ef01']);
  });

  it('does not take a long name that is another node\'s short name', () => {
    expect(labels([[0xaaaa, 'TRON', 'Yrze'], [B, 'TRON', 'CUTLER G2'], [R1, 'Yrze', 'StationG2']]))
      .toEqual(['TRON aaaa', 'CUTLER G2', 'Yrze']);
  });

  it('uses the start of the key for MeshCore nodes', () => {
    const node = { shortName: null, longName: 'Repeater' } as ExplorerNodeWire;
    const nodes = new Map([['mc:abcd1234', node], ['mc:ef012345', node]]);
    const out = withDistinctLabels(nodes, nodes.keys());
    expect([...nodes.keys()].map(key => nodeLabel(out, key))).toEqual(['Repeater abcd', 'Repeater ef01']);
  });

  it('ignores nodes that are not in the shown paths', () => {
    expect(labels([[A, 'TRON', 'BOCA G2'], [B, 'TRON', 'CUTLER G2']], [k(A)])).toEqual(['TRON']);
  });
});
