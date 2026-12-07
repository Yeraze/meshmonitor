/**
 * Per-source cache of blocked Reticulum destinations (#6743).
 *
 * The LXMF ingest path asks {@link ReticulumBlocklist.isBlocked} for every
 * inbound message, so the answer comes from an in-memory Set: one DB read per
 * source (on manager start, or lazily on the first message), then none.
 * Block and unblock go through this module so the DB row and the Set change
 * together. They run one at a time per source (MeshMonitor is one process),
 * so two concurrent blocks of the same hash cannot both report "added".
 */
import databaseService from '../../services/database.js';
import type { ReticulumBlockedDestinationRow } from '../../db/repositories/reticulum.js';

class ReticulumBlocklist {
  private sets = new Map<string, Set<string>>();
  private loads = new Map<string, Promise<Set<string>>>();
  /** Tail of each source's block/unblock queue. */
  private queues = new Map<string, Promise<unknown>>();

  /** Run `fn` after every earlier block/unblock for the same source. */
  private serialize<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(sourceId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.queues.set(sourceId, tail);
    void tail.then(() => {
      if (this.queues.get(sourceId) === tail) this.queues.delete(sourceId);
    });
    return next;
  }

  /** (Re)load a source's blocklist from the database. */
  async load(sourceId: string): Promise<Set<string>> {
    const pending = this.loads.get(sourceId);
    if (pending) return pending;
    const p = databaseService.reticulum
      .getBlockedDestinationHashes(sourceId)
      .then((set) => {
        this.sets.set(sourceId, set);
        return set;
      })
      .finally(() => {
        this.loads.delete(sourceId);
      });
    this.loads.set(sourceId, p);
    return p;
  }

  private async ensure(sourceId: string): Promise<Set<string>> {
    return this.sets.get(sourceId) ?? this.load(sourceId);
  }

  /** True when inbound messages from `hash` on `sourceId` must be dropped. */
  async isBlocked(sourceId: string, hash: string): Promise<boolean> {
    const set = this.sets.get(sourceId) ?? (await this.ensure(sourceId));
    return set.has(hash.toLowerCase());
  }

  /** Block a destination. Returns `true` when it was not blocked before. */
  async block(
    sourceId: string,
    hash: string,
    opts: { blockedBy?: number | null; note?: string | null } = {},
  ): Promise<boolean> {
    const lower = hash.toLowerCase();
    return this.serialize(sourceId, async () => {
      const set = await this.ensure(sourceId);
      if (set.has(lower)) return false;
      const added = await databaseService.reticulum.blockDestination(sourceId, lower, opts);
      set.add(lower);
      return added;
    });
  }

  /** Unblock a destination. Returns `true` when it was blocked. */
  async unblock(sourceId: string, hash: string): Promise<boolean> {
    const lower = hash.toLowerCase();
    return this.serialize(sourceId, async () => {
      const set = await this.ensure(sourceId);
      const removed = await databaseService.reticulum.unblockDestination(sourceId, lower);
      set.delete(lower);
      return removed;
    });
  }

  list(sourceId: string): Promise<ReticulumBlockedDestinationRow[]> {
    return databaseService.reticulum.listBlockedDestinations(sourceId);
  }

  /** Drop a source's cached Set (source deleted). */
  forget(sourceId: string): void {
    this.sets.delete(sourceId);
  }

  /** Test hook: clear every cached Set. */
  resetForTests(): void {
    this.sets.clear();
    this.loads.clear();
    this.queues.clear();
  }
}

export const reticulumBlocklist = new ReticulumBlocklist();
