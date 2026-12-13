/**
 * MeshCore path-hash collision watch (#6803).
 *
 * Feeds `trigger.pathHashCollision` (a hash starts colliding, or a new node
 * joins a colliding hash) and `trigger.pathHashCollisionCleared` (a hash stops
 * colliding). The collision math is the Security tab's (`findPathHashCollisions`
 * over the source's stored nodes, repeaters / room servers only, heard within
 * the dead-node window). Every run checks all three widths so each rule's width
 * option can match. The seen-state lives in `meshcore_path_hash_collisions`, so
 * a restart or a settings save never re-fires.
 *
 * Baseline: a source's first run records the collisions that already exist and
 * fires nothing. Runs come from (a) a debounced check after contacts are
 * persisted and (b) a periodic sweep, which also catches clears when a node
 * ages out of the heard-since window. Runs for one source never overlap.
 *
 * Pure DB reads and writes: nothing is sent over RF. Never throws to a caller.
 */
import {
  findPathHashCollisions,
  loadMeshcoreSecurityNodes,
  type PathHashWidth,
  type SecurityNode,
} from './meshcoreSecurityFindings.js';
import { dataEventEmitter, type PathHashCollisionData } from './dataEventEmitter.js';
import { resolveSecurityDeadNodeDays } from '../constants/settings.js';
import databaseService from '../../services/database.js';
import type {
  MeshCorePathHashCollisionRow,
  MeshCorePathHashCollisionState,
} from '../../db/repositories/meshcore.js';
import { logger } from '../../utils/logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WIDTHS: readonly PathHashWidth[] = [1, 2, 3];

/** Delay between a contact update and the check it schedules. */
export const COLLISION_DEBOUNCE_MS = 15_000;
/** Interval of the sweep over every MeshCore source. */
export const COLLISION_SWEEP_MS = 5 * 60_000;

/** A collision group found now. Keys are lower case. */
export interface CurrentCollision {
  width: PathHashWidth;
  hash: string;
  nodes: Array<{ publicKey: string; name: string | null }>;
}

export interface CollisionEvent {
  kind: 'detected' | 'cleared';
  width: PathHashWidth;
  hash: string;
  nodes: Array<{ publicKey: string; name: string | null }>;
}

export interface CollisionPlan {
  upserts: MeshCorePathHashCollisionRow[];
  deletes: Array<{ width: number; hash: string }>;
  events: CollisionEvent[];
}

const groupKey = (width: number, hash: string): string => `${width}:${hash}`;

/**
 * Compare the stored groups with the current ones. Pure.
 *
 *  - new hash: store it; fire `detected`.
 *  - stored hash with a key not stored before: store the new set; fire `detected`.
 *  - stored hash that lost members but still collides: store the new set silently.
 *  - stored hash that no longer collides: delete it; fire `cleared` with the
 *    stored members (`nameOf` supplies their names).
 *
 * When `baselined` is false nothing fires: the current state is just recorded.
 */
export function planPathHashCollisions(
  prev: readonly MeshCorePathHashCollisionRow[],
  current: readonly CurrentCollision[],
  baselined: boolean,
  nameOf: (publicKey: string) => string | null = () => null,
): CollisionPlan {
  const plan: CollisionPlan = { upserts: [], deletes: [], events: [] };
  const prevByKey = new Map(prev.map((r) => [groupKey(r.width, r.hash), r]));
  const seen = new Set<string>();

  for (const c of current) {
    const key = groupKey(c.width, c.hash);
    seen.add(key);
    const keys = c.nodes.map((n) => n.publicKey.toLowerCase()).sort();
    const stored = prevByKey.get(key);
    if (!stored) {
      plan.upserts.push({ width: c.width, hash: c.hash, memberKeys: keys });
      if (baselined) plan.events.push({ kind: 'detected', width: c.width, hash: c.hash, nodes: c.nodes });
      continue;
    }
    const storedSet = new Set(stored.memberKeys);
    const joined = keys.some((k) => !storedSet.has(k));
    const same = keys.length === stored.memberKeys.length && !joined;
    if (!same) plan.upserts.push({ width: c.width, hash: c.hash, memberKeys: keys });
    if (joined && baselined) plan.events.push({ kind: 'detected', width: c.width, hash: c.hash, nodes: c.nodes });
  }

  for (const r of prev) {
    if (seen.has(groupKey(r.width, r.hash))) continue;
    plan.deletes.push({ width: r.width, hash: r.hash });
    if (baselined && (r.width === 1 || r.width === 2 || r.width === 3)) {
      plan.events.push({
        kind: 'cleared',
        width: r.width,
        hash: r.hash,
        nodes: r.memberKeys.map((k) => ({ publicKey: k, name: nameOf(k) })),
      });
    }
  }
  return plan;
}

/** What one evaluation needs. Injected so tests run without the database. */
export interface PathHashCollisionDeps {
  loadNodes(sourceId: string): Promise<SecurityNode[]>;
  getSetting(sourceId: string, key: string): Promise<string | null>;
  getState(sourceId: string): Promise<MeshCorePathHashCollisionState>;
  apply(
    sourceId: string,
    changes: { upserts: MeshCorePathHashCollisionRow[]; deletes: Array<{ width: number; hash: string }>; markBaselined?: boolean },
  ): Promise<void>;
  emit(data: PathHashCollisionData, sourceId: string): void;
  now(): number;
}

const defaultDeps: PathHashCollisionDeps = {
  loadNodes: (sourceId) => loadMeshcoreSecurityNodes(sourceId) as Promise<SecurityNode[]>,
  getSetting: (sourceId, key) => databaseService.settings.getSettingForSource(sourceId, key),
  getState: (sourceId) => databaseService.meshcore.getPathHashCollisionState(sourceId),
  apply: (sourceId, changes) => databaseService.meshcore.applyPathHashCollisionChanges(sourceId, changes),
  emit: (data, sourceId) => dataEventEmitter.emitPathHashCollision(data, sourceId),
  now: () => Date.now(),
};

function toWidth(raw: string | null): PathHashWidth {
  const n = Number(raw);
  return n === 2 || n === 3 ? n : 1;
}

/** Evaluate one source now. Never throws. Returns the events it emitted. */
export async function evaluatePathHashCollisions(
  sourceId: string,
  deps: PathHashCollisionDeps = defaultDeps,
): Promise<CollisionEvent[]> {
  try {
    if (!sourceId) return [];
    const [nodes, widthRaw, deadDaysRaw, state] = await Promise.all([
      deps.loadNodes(sourceId),
      deps.getSetting(sourceId, 'meshcoreDefaultPathHashSize'),
      deps.getSetting(sourceId, 'securityDeadNodeDays'),
      deps.getState(sourceId),
    ]);
    // A fresh (or just-purged) source has no repeaters yet. Baselining that
    // empty state would make the first contact sync fire every existing
    // collision, so wait until a routing node is stored.
    if (!state.baselined && !nodes.some((n) => n.advType === 2 || n.advType === 3)) return [];
    const sourceWidth = toWidth(widthRaw);
    const heardSinceMs = deps.now() - resolveSecurityDeadNodeDays(deadDaysRaw, true) * DAY_MS;

    const current: CurrentCollision[] = [];
    for (const width of WIDTHS) {
      for (const g of findPathHashCollisions(nodes, width, { heardSinceMs })) {
        current.push({
          width,
          hash: g.hash,
          nodes: g.nodes.map((n) => ({ publicKey: n.publicKey.toLowerCase(), name: n.name ?? null })),
        });
      }
    }
    const names = new Map<string, string | null>();
    for (const n of nodes) {
      if (n.publicKey) names.set(n.publicKey.toLowerCase(), n.name ?? null);
    }

    const plan = planPathHashCollisions(state.rows, current, state.baselined, (k) => names.get(k) ?? null);
    if (plan.upserts.length > 0 || plan.deletes.length > 0 || !state.baselined) {
      await deps.apply(sourceId, { upserts: plan.upserts, deletes: plan.deletes, markBaselined: !state.baselined });
    }
    for (const e of plan.events) {
      deps.emit({ ...e, sourceWidth }, sourceId);
    }
    return plan.events;
  } catch (e) {
    logger.warn(`Path-hash collision watch failed (source ${sourceId}): ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

// ─── Scheduling ──────────────────────────────────────────────────────────────

/** Tail of the run chain per source, so runs for one source never overlap. */
const chains = new Map<string, Promise<unknown>>();
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Run an evaluation after any in-flight one for the same source. Never rejects. */
export function runPathHashCollisionCheck(sourceId: string, deps?: PathHashCollisionDeps): Promise<CollisionEvent[]> {
  const prev = chains.get(sourceId) ?? Promise.resolve();
  const next = prev.then(() => evaluatePathHashCollisions(sourceId, deps));
  chains.set(sourceId, next);
  void next.finally(() => {
    if (chains.get(sourceId) === next) chains.delete(sourceId);
  });
  return next;
}

/**
 * Ask for a check of one source after a contact update. Calls inside the
 * debounce window share one timer (the first call arms it), so a burst of
 * adverts costs one evaluation. Never throws.
 */
export function schedulePathHashCollisionCheck(sourceId: string, delayMs = COLLISION_DEBOUNCE_MS): void {
  try {
    if (!sourceId || debounceTimers.has(sourceId)) return;
    const t = setTimeout(() => {
      debounceTimers.delete(sourceId);
      void runPathHashCollisionCheck(sourceId);
    }, delayMs);
    if (typeof t.unref === 'function') t.unref();
    debounceTimers.set(sourceId, t);
  } catch (e) {
    logger.debug(`Path-hash collision schedule failed (source ${sourceId}): ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Drop a pending check for a source (it was deleted). */
export function discardPathHashCollisionSource(sourceId: string): void {
  const t = debounceTimers.get(sourceId);
  if (t) clearTimeout(t);
  debounceTimers.delete(sourceId);
}

/** Check every listed source in turn (the periodic sweep). Never rejects. */
export async function sweepPathHashCollisions(sourceIds: readonly string[]): Promise<void> {
  for (const id of sourceIds) {
    await runPathHashCollisionCheck(id);
  }
}

/** Test helper: cancel every pending debounce timer and forget run chains. */
export function resetPathHashCollisionWatchForTests(): void {
  for (const t of debounceTimers.values()) clearTimeout(t);
  debounceTimers.clear();
  chains.clear();
}
