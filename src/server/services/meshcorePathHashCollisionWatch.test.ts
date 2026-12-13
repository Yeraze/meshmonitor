/**
 * MeshCore path-hash collision watch (#6803): the pure planner (baseline
 * silence, new hash, new member, member leaves, clear, re-arm) and the
 * evaluation adapter against an in-memory store.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  planPathHashCollisions,
  evaluatePathHashCollisions,
  runPathHashCollisionCheck,
  resetPathHashCollisionWatchForTests,
  type CurrentCollision,
  type PathHashCollisionDeps,
} from './meshcorePathHashCollisionWatch.js';
import type { MeshCorePathHashCollisionRow } from '../../db/repositories/meshcore.js';
import type { PathHashCollisionData } from './dataEventEmitter.js';
import type { SecurityNode } from './meshcoreSecurityFindings.js';

const A = 'ab' + '11'.repeat(31);
const B = 'ab' + '22'.repeat(31);
const C = 'ab' + '33'.repeat(31);
const D = 'cd' + '44'.repeat(31);
const cur = (hash: string, keys: string[], width: 1 | 2 | 3 = 1): CurrentCollision => ({
  width,
  hash,
  nodes: keys.map((k) => ({ publicKey: k, name: null })),
});
const row = (hash: string, keys: string[], width = 1): MeshCorePathHashCollisionRow => ({ width, hash, memberKeys: [...keys].sort() });

describe('planPathHashCollisions (#6803)', () => {
  it('baseline: records existing collisions and fires nothing', () => {
    const p = planPathHashCollisions([], [cur('ab', [A, B])], false);
    expect(p.events).toEqual([]);
    expect(p.upserts).toEqual([row('ab', [A, B])]);
  });

  it('a new colliding hash fires detected', () => {
    const p = planPathHashCollisions([], [cur('ab', [A, B])], true);
    expect(p.events.map((e) => [e.kind, e.hash, e.width])).toEqual([['detected', 'ab', 1]]);
    expect(p.upserts).toHaveLength(1);
  });

  it('an unchanged group writes and fires nothing', () => {
    const p = planPathHashCollisions([row('ab', [A, B])], [cur('ab', [B, A])], true);
    expect(p).toEqual({ upserts: [], deletes: [], events: [] });
  });

  it('a node joining a stored hash fires detected again and updates the row', () => {
    const p = planPathHashCollisions([row('ab', [A, B])], [cur('ab', [A, B, C])], true);
    expect(p.events).toHaveLength(1);
    expect(p.events[0].kind).toBe('detected');
    expect(p.events[0].nodes.map((n) => n.publicKey)).toEqual([A, B, C]);
    expect(p.upserts).toEqual([row('ab', [A, B, C])]);
  });

  it('a member leaving while two remain updates silently', () => {
    const p = planPathHashCollisions([row('ab', [A, B, C])], [cur('ab', [A, B])], true);
    expect(p.events).toEqual([]);
    expect(p.upserts).toEqual([row('ab', [A, B])]);
  });

  it('a hash that stops colliding fires cleared with the stored members and deletes the row', () => {
    const names: Record<string, string> = { [A]: 'Alpha' };
    const p = planPathHashCollisions([row('ab', [A, B])], [], true, (k) => names[k] ?? null);
    expect(p.deletes).toEqual([{ width: 1, hash: 'ab' }]);
    expect(p.events).toEqual([
      { kind: 'cleared', width: 1, hash: 'ab', nodes: [{ publicKey: A, name: 'Alpha' }, { publicKey: B, name: null }] },
    ]);
  });

  it('a cleared hash re-arms: colliding again fires detected', () => {
    const cleared = planPathHashCollisions([row('ab', [A, B])], [], true);
    expect(cleared.deletes).toHaveLength(1);
    const again = planPathHashCollisions([], [cur('ab', [A, B])], true);
    expect(again.events.map((e) => e.kind)).toEqual(['detected']);
  });

  it('keeps widths apart: the same hash text at another width is another group', () => {
    const p = planPathHashCollisions([row('ab', [A, B], 1)], [cur('ab', [A, B], 1), cur('ab11', [A, C], 2)], true);
    expect(p.events.map((e) => [e.kind, e.width])).toEqual([['detected', 2]]);
  });
});

/** In-memory store + event recorder for the adapter. */
function memDeps(nodes: SecurityNode[], settings: Record<string, string> = {}) {
  const state = { baselined: false, rows: [] as MeshCorePathHashCollisionRow[] };
  const emitted: Array<{ data: PathHashCollisionData; sourceId: string }> = [];
  let applies = 0;
  const deps: PathHashCollisionDeps = {
    loadNodes: async () => nodes,
    getSetting: async (_s, k) => settings[k] ?? null,
    getState: async () => ({ baselined: state.baselined, rows: state.rows.map((r) => ({ ...r })) }),
    apply: async (_s, ch) => {
      applies++;
      const key = (w: number, h: string) => `${w}:${h}`;
      const del = new Set(ch.deletes.map((d) => key(d.width, d.hash)));
      const map = new Map(state.rows.filter((r) => !del.has(key(r.width, r.hash))).map((r) => [key(r.width, r.hash), r]));
      for (const u of ch.upserts) map.set(key(u.width, u.hash), u);
      state.rows = [...map.values()];
      if (ch.markBaselined) state.baselined = true;
    },
    emit: (data, sourceId) => emitted.push({ data, sourceId }),
    now: () => NOW,
  };
  return { deps, state, emitted, applies: () => applies };
}

const NOW = 1_800_000_000_000;
const rep = (publicKey: string, name: string | null, lastHeard = NOW - 1000): SecurityNode => ({ publicKey, name, advType: 2, lastHeard });

describe('evaluatePathHashCollisions (#6803)', () => {
  afterEach(() => resetPathHashCollisionWatchForTests());

  it('first run baselines silently, then a new repeater on the hash fires at every width it collides', async () => {
    const nodes = [rep(A, 'Alpha'), rep(B, 'Bravo')];
    const m = memDeps(nodes, { meshcoreDefaultPathHashSize: '2' });
    expect(await evaluatePathHashCollisions('s1', m.deps)).toEqual([]);
    expect(m.state.baselined).toBe(true);
    expect(m.state.rows.map((r) => r.width)).toEqual([1]); // A and B share 'ab' only at 1 byte

    // C shares 'ab' at 1 byte with A and B: a new member joins → detected
    nodes.push(rep(C, null));
    const events = await evaluatePathHashCollisions('s1', m.deps);
    expect(events.map((e) => [e.kind, e.width])).toEqual([['detected', 1]]);
    expect(m.emitted[0].data.sourceWidth).toBe(2);
    expect(m.emitted[0].sourceId).toBe('s1');
    expect(m.emitted[0].data.nodes.map((n) => n.name)).toEqual(['Alpha', 'Bravo', null]);
  });

  it('a node aging out of the heard window clears the collision', async () => {
    const nodes = [rep(A, 'Alpha'), rep(B, 'Bravo')];
    const m = memDeps(nodes, { securityDeadNodeDays: '7' });
    await evaluatePathHashCollisions('s1', m.deps); // baseline
    nodes[1] = rep(B, 'Bravo', NOW - 8 * 86_400_000);
    const events = await evaluatePathHashCollisions('s1', m.deps);
    expect(events.map((e) => e.kind)).toEqual(['cleared']);
    expect(m.emitted[0].data.nodes.map((n) => n.name)).toEqual(['Alpha', 'Bravo']);
    expect(m.state.rows).toEqual([]);
  });

  it('companions never collide, and a quiet run writes nothing', async () => {
    const m = memDeps([rep(D, 'Delta'), { publicKey: A, advType: 1, lastHeard: NOW }, { publicKey: B, advType: 1, lastHeard: NOW }]);
    await evaluatePathHashCollisions('s1', m.deps);
    expect(m.applies()).toBe(1); // the baseline marker only
    await evaluatePathHashCollisions('s1', m.deps);
    expect(m.applies()).toBe(1);
    expect(m.emitted).toEqual([]);
  });

  it('does not baseline a source with no repeaters yet, so the first contact sync stays silent', async () => {
    const nodes: SecurityNode[] = [];
    const m = memDeps(nodes);
    await evaluatePathHashCollisions('s1', m.deps); // fresh / just-purged source
    expect(m.state.baselined).toBe(false);
    expect(m.applies()).toBe(0);
    nodes.push(rep(A, 'Alpha'), rep(B, 'Bravo')); // contacts arrive
    expect(await evaluatePathHashCollisions('s1', m.deps)).toEqual([]);
    expect(m.state.baselined).toBe(true);
    expect(m.emitted).toEqual([]);
  });

  it('never throws: a failing load yields no events', async () => {
    const m = memDeps([]);
    m.deps.loadNodes = async () => { throw new Error('db down'); };
    await expect(evaluatePathHashCollisions('s1', m.deps)).resolves.toEqual([]);
  });

  it('serializes runs for one source', async () => {
    const order: string[] = [];
    const m = memDeps([rep(A, 'Alpha'), rep(B, 'Bravo')]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slow = { ...m.deps, loadNodes: async () => { order.push('start1'); await gate; order.push('end1'); return [rep(A, 'Alpha'), rep(B, 'Bravo')]; } };
    const fast = { ...m.deps, loadNodes: async () => { order.push('start2'); return [rep(A, 'Alpha'), rep(B, 'Bravo')]; } };
    const p1 = runPathHashCollisionCheck('s1', slow);
    const p2 = runPathHashCollisionCheck('s1', fast);
    await Promise.resolve();
    release();
    await Promise.all([p1, p2]);
    expect(order).toEqual(['start1', 'end1', 'start2']);
  });
});
