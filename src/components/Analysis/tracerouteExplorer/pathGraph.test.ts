import { describe, it, expect } from 'vitest';
import { buildRuns, HIDDEN_RELAY_KEY, type ExplorerRunWire } from './explorerModel';
import { buildPathGraph, nodesSharingLeg, observedPaths } from './pathGraph';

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
