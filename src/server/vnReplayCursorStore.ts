/**
 * Per-client-IP replay cursors, shared by the MeshCore (#6868) and Meshtastic
 * (#6160, #6912) Virtual Node servers. One settings row per source holds them
 * as JSON, written at most once a minute unless forced.
 */
import { logger } from '../utils/logger.js';

/** Throttle for the persisted cursor write. */
export const VN_REPLAY_SAVE_EVERY_MS = 60_000;
/** An IP not seen for this long is forgotten. */
export const VN_REPLAY_CURSOR_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Most IPs remembered per source (oldest-seen dropped first). */
export const VN_REPLAY_MAX_CURSORS = 100;

export interface VnReplayCursor {
  /** Server arrival time (ms): `receivedAt` live, `createdAt` in the DB. */
  at: number;
  /** Message id; breaks ties between rows stored in the same millisecond. */
  id: string;
}

interface StoredCursor extends VnReplayCursor {
  /** Last time this IP pulled anything (ms), for pruning. */
  seen: number;
}

export interface VnReplayCursorDeps {
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
}

/** Negative when `a` sorts before `b`. Same order as the repository query. */
export function compareVnReplayCursor(a: VnReplayCursor, b: VnReplayCursor): number {
  if (a.at !== b.at) return a.at - b.at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Per-source store of each client IP's replay cursor. */
export class VnReplayCursorStore {
  private cursors: Record<string, StoredCursor> | null = null;
  private loading: Promise<Record<string, StoredCursor>> | null = null;
  private dirty = false;
  private lastSavedAt = 0;

  constructor(
    /** Settings row that holds this source's cursors as JSON. */
    private readonly key: string,
    private readonly deps: VnReplayCursorDeps,
    private readonly now: () => number = Date.now,
  ) {}

  private load(): Promise<Record<string, StoredCursor>> {
    if (this.cursors) return Promise.resolve(this.cursors);
    this.loading ??= (async () => {
      let parsed: Record<string, StoredCursor> = {};
      try {
        const raw = await this.deps.getSetting(this.key);
        const value = raw ? JSON.parse(raw) : {};
        if (value && typeof value === 'object') {
          for (const [ip, c] of Object.entries(value as Record<string, Partial<StoredCursor>>)) {
            if (typeof c?.at === 'number' && typeof c.id === 'string') {
              parsed[ip] = { at: c.at, id: c.id, seen: typeof c.seen === 'number' ? c.seen : c.at };
            }
          }
        }
      } catch (error) {
        logger.warn(`Virtual node replay: could not load cursors (${this.key}):`, error);
        parsed = {};
      }
      this.cursors = parsed;
      return parsed;
    })();
    return this.loading;
  }

  /** This IP's cursor, or null the first time it is seen. */
  async get(ip: string): Promise<VnReplayCursor | null> {
    const c = (await this.load())[ip];
    return c ? { at: c.at, id: c.id } : null;
  }

  /** Move this IP's cursor forward (never back). Saved at most once a minute unless forced. */
  async advance(ip: string, cursor: VnReplayCursor, force = false): Promise<void> {
    const cursors = await this.load();
    const now = this.now();
    const prev = cursors[ip];
    if (!prev || compareVnReplayCursor(cursor, prev) > 0) {
      cursors[ip] = { at: cursor.at, id: cursor.id, seen: now };
      this.dirty = true;
    } else if (now - prev.seen > VN_REPLAY_SAVE_EVERY_MS) {
      prev.seen = now;
      this.dirty = true;
    }
    if (force || now - this.lastSavedAt >= VN_REPLAY_SAVE_EVERY_MS) await this.flush();
  }

  /** Write pending changes now (disconnect, shutdown). */
  async flush(): Promise<void> {
    if (!this.dirty || !this.cursors) return;
    const now = this.now();
    const kept = Object.entries(this.cursors)
      .filter(([, c]) => now - c.seen <= VN_REPLAY_CURSOR_TTL_MS)
      .sort(([, a], [, b]) => b.seen - a.seen)
      .slice(0, VN_REPLAY_MAX_CURSORS);
    this.cursors = Object.fromEntries(kept);
    this.dirty = false;
    this.lastSavedAt = now;
    try {
      await this.deps.setSetting(this.key, JSON.stringify(this.cursors));
    } catch (error) {
      this.dirty = true;
      logger.warn(`Virtual node replay: could not save cursors (${this.key}):`, error);
    }
  }
}
