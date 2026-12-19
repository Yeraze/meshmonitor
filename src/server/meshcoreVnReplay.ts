/**
 * MeshCore Virtual Node message replay (#6868).
 *
 * When a companion app reconnects, hand it the messages MeshMonitor stored
 * while it was away, through the normal MsgWaiting → SyncNextMessage queue.
 * Opt-in per source (`virtualNode.replayMessages`, default off). Only the TCP
 * link to the app carries it: no LoRa airtime.
 *
 * MeshCore recv frames carry no message id, so the app cannot drop duplicates
 * itself (Meshtastic replay relies on that, #6160). Replay therefore uses an
 * exact keyset cursor `(receivedAt, id)` per (source, client IP):
 *  - a message counts as delivered only when the app asks for the NEXT one
 *    (SyncNextMessage), so a connection that drops mid-replay re-sends at
 *    most the one message it was handed, and never skips any;
 *  - each IP has its own cursor, so a phone catching up never moves the mark
 *    of a tablet that is still offline;
 *  - an IP seen for the first time gets no replay: its cursor starts at "now"
 *    (the app's own history is unknown, and replaying it would duplicate).
 *
 * Cursors live in one settings row per source as JSON, written at most once a
 * minute and on disconnect, so restarts and settings saves never reset them.
 */
import { logger } from '../utils/logger.js';
import databaseService from '../services/database.js';
import { meshcoreMessageFilter } from './services/meshcoreMessageFilter.js';
import type { DbMeshCoreMessage } from '../db/repositories/meshcore.js';
import type { MeshCoreMessage } from './meshcoreManager.js';
import { encodeOutPathLen } from './meshcoreNativeBackend.js';

/** Cap per connection; when more are waiting, the newest are kept. */
export const VN_REPLAY_MAX_MESSAGES = 2000;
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

/** The database and filter calls replay needs (injectable for tests). */
export interface VnReplayDeps {
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  getMessagesForVnReplay(sourceId: string, afterAt: number, afterId: string, limit: number): Promise<DbMeshCoreMessage[]>;
  /** Stamps `filtered` on messages from currently ignored/blocked senders. */
  annotate(sourceId: string, messages: MeshCoreMessage[], selfKey: string | null): MeshCoreMessage[];
}

export const defaultVnReplayDeps: VnReplayDeps = {
  getSetting: (key) => databaseService.settings.getSetting(key),
  setSetting: (key, value) => databaseService.settings.setSetting(key, value),
  getMessagesForVnReplay: (sourceId, afterAt, afterId, limit) =>
    databaseService.meshcore.getMessagesForVnReplay(sourceId, afterAt, afterId, limit),
  annotate: (sourceId, messages, selfKey) => meshcoreMessageFilter.annotate(sourceId, messages, selfKey),
};

/** Negative when `a` sorts before `b`. Same order as the repository query. */
export function compareVnReplayCursor(a: VnReplayCursor, b: VnReplayCursor): number {
  if (a.at !== b.at) return a.at - b.at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The cursor a queued message would move to once delivered, or null when untracked. */
export function cursorOf(msg: MeshCoreMessage): VnReplayCursor | null {
  return typeof msg.receivedAt === 'number' && msg.id ? { at: msg.receivedAt, id: msg.id } : null;
}

/** Per-source store of each client IP's replay cursor. */
export class VnReplayCursorStore {
  private cursors: Record<string, StoredCursor> | null = null;
  private loading: Promise<Record<string, StoredCursor>> | null = null;
  private dirty = false;
  private lastSavedAt = 0;

  constructor(
    private readonly sourceId: string,
    private readonly deps: Pick<VnReplayDeps, 'getSetting' | 'setSetting'>,
    private readonly now: () => number = Date.now,
  ) {}

  private get key(): string {
    return `meshcoreVirtualNode.replayCursors.${this.sourceId}`;
  }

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
        logger.warn(`[MeshCore VN ${this.sourceId}] replay: could not load cursors:`, error);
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
      logger.warn(`[MeshCore VN ${this.sourceId}] replay: could not save cursors:`, error);
    }
  }
}

export interface ReplaySelectContext {
  sourceId: string;
  selfKey: string | null;
  selfName: string | null;
  /** Hop-hash width to frame a stored hop count with (the DB keeps no raw path byte). */
  pathHashSize: 1 | 2 | 3 | null;
  annotate: VnReplayDeps['annotate'];
}

/**
 * Turn stored rows into the messages a live client would have been given,
 * applying the live path's rules (`MeshCoreVirtualNodeServer.handleIncomingMessage`):
 *  - our own DMs are skipped (no honest frame for an outbound DM);
 *  - our own channel transmissions heard back over RF are skipped;
 *  - senders on the CURRENT ignore/block lists are skipped;
 *  - a reaction goes out as its raw wire text, like the live relay.
 */
export function selectReplayMessages(rows: DbMeshCoreMessage[], ctx: ReplaySelectContext): MeshCoreMessage[] {
  const selfKey = ctx.selfKey?.toLowerCase() ?? null;
  const candidates: MeshCoreMessage[] = [];
  for (const row of rows) {
    const from = row.fromPublicKey ?? '';
    const to = row.toPublicKey ?? '';
    const selfOriginated = !!selfKey && from.toLowerCase() === selfKey;
    const sentChannel = /^channel-\d+$/.test(to);
    const receivedChannel = /^channel-\d+$/.test(from);
    if (selfOriginated && !sentChannel) continue;
    if (receivedChannel && ctx.selfName && row.fromName === ctx.selfName) continue;
    candidates.push({
      id: row.id,
      fromPublicKey: from,
      fromName: row.fromName ?? undefined,
      toPublicKey: row.toPublicKey ?? undefined,
      text: row.reactionEmoji && row.reactionRawText ? row.reactionRawText : row.text,
      timestamp: row.timestamp,
      receivedAt: row.createdAt,
      sourceId: row.sourceId ?? undefined,
      messageType: row.messageType ?? undefined,
      hopCount: row.hopCount ?? null,
      // Received rows keep only the hop count; rebuild the packed byte so the
      // app shows hops instead of the 0xFF fallback. Our own sends stay unset
      // (encodeIncomingMessage gives them "0 hops").
      pathLen: !sentChannel && row.hopCount != null ? encodeOutPathLen(row.hopCount, ctx.pathHashSize ?? 1) : undefined,
    });
  }
  return ctx.annotate(ctx.sourceId, candidates, ctx.selfKey).filter((m) => !m.filtered);
}
