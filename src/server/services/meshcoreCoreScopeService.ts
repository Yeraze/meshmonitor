/**
 * CoreScope observer count for our own MeshCore sends (#7015).
 *
 * CoreScope (https://github.com/Kpa-clawbot/CoreScope) is a self-hosted MeshCore
 * analyzer fed by observers over MQTT. Given the packet hash of a message we sent,
 * `GET /api/packets/{hash}` lists the observers that heard it. This service asks
 * 10, 30 and 60 seconds after the hash is known, then stops, and hands each
 * better result to the caller, which stores it with the message.
 *
 * HTTP only: nothing here sends on the mesh, and no automation or notification
 * event comes out of it. Timers live in memory on purpose. A restart drops the
 * polls still due, it never repeats them, and saving the setting starts none.
 *
 * Parity: CoreScope keys packets by `ComputeContentHash` (cmd/server/decoder.go),
 * the same SHA-256 over payload type + payload as our `calculateMeshCorePacketHash`,
 * in lowercase. Path and route type are not part of it, so every relayed copy of a
 * packet has the hash of the packet we sent.
 */
import { createHash } from 'crypto';
import { createRequire } from 'module';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import type { MeshCoreObserverReport } from '../../utils/meshcoreObserverReport.js';
import { safeFetch } from '../utils/ssrfGuard.js';

const require = createRequire(import.meta.url);
const packageJson = require('../../../package.json') as { version?: string };

/**
 * Per-source base URL; empty or absent = off. In SECRET_SETTINGS_KEYS and not in
 * VALID_SETTINGS_KEYS: only the `/meshcore/corescope` route reads or writes it.
 */
export const CORESCOPE_URL_SETTING_KEY = 'meshcore_corescope_url';
export const CORESCOPE_URL_MAX_LENGTH = 300;

/** When to ask, counted from the moment a packet hash is known. */
export const CORESCOPE_POLL_DELAYS_MS = [10_000, 30_000, 60_000] as const;
const REQUEST_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const OBSERVER_REGIONS_TTL_MS = 10 * 60_000;
/** A DM retry is a new packet, so one message can have a few hashes. */
const MAX_HASHES_PER_MESSAGE = 4;
/** Messages followed at once; the oldest gives way. */
const MAX_TRACKED = 200;
const MAX_REGIONS = 40;

/** Private hosts are fine: a CoreScope instance often runs on the same LAN or machine. */
export const CORESCOPE_SSRF_OPTIONS = { strict: false, allowLoopback: true } as const;

/**
 * The base URL to store: http(s), no login in it, no query or `#/page`, no
 * trailing slash. '' clears the setting; null = not acceptable.
 */
export function normalizeCoreScopeUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (trimmed === '') return '';
  if (trimmed.length > CORESCOPE_URL_MAX_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.username || url.password) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/** Packet hash of a payload we are about to hand the radio, in our (uppercase) form. */
export function meshCorePayloadHash(payloadType: number, payloadHex: string): string {
  return createHash('sha256')
    .update(Uint8Array.from([payloadType & 0x0f]))
    .update(Buffer.from(payloadHex, 'hex'))
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
}

const regionCode = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const code = v.trim().toUpperCase();
  return /^[A-Z0-9-]{1,8}$/.test(code) ? code : null;
};

/**
 * Observers in a `/api/packets/{hash}` body: id → region code (null = not given).
 * One observer can report several copies (one per path), so this is by id.
 * `tx` rows are an observer's own transmissions, not hearings.
 */
export function readObservers(body: unknown): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const observations = (body as { observations?: unknown } | null)?.observations;
  if (!Array.isArray(observations)) return out;
  for (const o of observations as Array<Record<string, unknown> | null>) {
    if (!o || typeof o.observer_id !== 'string' || o.observer_id === '') continue;
    if (typeof o.direction === 'string' && o.direction.toLowerCase() === 'tx') continue;
    const code = regionCode(o.observer_iata);
    if (code || !out.has(o.observer_id)) out.set(o.observer_id, code);
  }
  return out;
}

export function buildObserverReport(observers: ReadonlyMap<string, string | null>): MeshCoreObserverReport {
  const perRegion = new Map<string, number>();
  for (const code of observers.values()) if (code) perRegion.set(code, (perRegion.get(code) ?? 0) + 1);
  const regions = [...perRegion]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, MAX_REGIONS);
  return { count: observers.size, regions };
}

export type CoreScopeFetch = (url: string) => Promise<unknown>;

/** GET JSON. Null for a 404 ("not seen yet"); throws on any other failure. */
const fetchJson: CoreScopeFetch = async (url) => {
  const res = await safeFetch(
    url,
    {
      headers: { Accept: 'application/json', 'User-Agent': `MeshMonitor/${packageJson.version ?? 'dev'}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
    { ...CORESCOPE_SSRF_OPTIONS, maxResponseBytes: MAX_RESPONSE_BYTES },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

interface Tracked {
  sourceId: string;
  hashes: Set<string>;
  observers: Map<string, string | null>;
  timers: Set<ReturnType<typeof setTimeout>>;
  reported: string;
  onReport: (report: MeshCoreObserverReport) => void | Promise<void>;
}

export interface TrackRequest {
  sourceId: string;
  messageId: string;
  /** Packet hash of this send (either case). */
  hash: string;
  /** Called with each new result. */
  onReport: Tracked['onReport'];
  /** A user resend puts the same packet on the air again: ask again. */
  restart?: boolean;
}

export class MeshCoreCoreScopeService {
  private readonly tracked = new Map<string, Tracked>();
  /** Observer id → region code, per instance. Only for instances whose packets carry no region. */
  private readonly observerRegions = new Map<string, { at: number; byId: Map<string, string | null> }>();

  constructor(private readonly fetchBody: CoreScopeFetch = fetchJson) {}

  async getUrl(sourceId: string): Promise<string> {
    return (await databaseService.settings.getSettingForSource(sourceId, CORESCOPE_URL_SETTING_KEY)) ?? '';
  }

  async setUrl(sourceId: string, url: string): Promise<void> {
    await databaseService.settings.setSourceSetting(sourceId, CORESCOPE_URL_SETTING_KEY, url);
  }

  /** Follow a send. A hash already followed for this message starts nothing new. Never throws. */
  async track(req: TrackRequest): Promise<void> {
    try {
      if (!(await this.getUrl(req.sourceId))) return;
      const key = `${req.sourceId}|${req.messageId}`;
      const hash = req.hash.toLowerCase();
      let entry = this.tracked.get(key);
      if (!entry) {
        entry = {
          sourceId: req.sourceId, hashes: new Set(), observers: new Map(), timers: new Set(), reported: '', onReport: req.onReport,
        };
        this.tracked.set(key, entry);
        if (this.tracked.size > MAX_TRACKED) this.drop(this.tracked.keys().next().value!);
      }
      const known = entry.hashes.has(hash);
      if (known && !req.restart) return;
      if (!known) {
        if (entry.hashes.size >= MAX_HASHES_PER_MESSAGE) return;
        entry.hashes.add(hash);
      }
      this.schedule(entry);
    } catch (err) {
      logger.debug(`[CoreScope:${req.sourceId}] track failed: ${(err as Error).message}`);
    }
  }

  private drop(key: string): void {
    const entry = this.tracked.get(key);
    if (!entry) return;
    for (const timer of entry.timers) clearTimeout(timer);
    entry.timers.clear();
    this.tracked.delete(key);
  }

  private schedule(entry: Tracked): void {
    for (const timer of entry.timers) clearTimeout(timer);
    entry.timers.clear();
    for (const delay of CORESCOPE_POLL_DELAYS_MS) {
      const timer = setTimeout(() => {
        entry.timers.delete(timer);
        void this.poll(entry);
      }, delay);
      timer.unref?.();
      entry.timers.add(timer);
    }
  }

  private async poll(entry: Tracked): Promise<void> {
    try {
      // Read at each poll, so clearing or changing the URL takes effect at once.
      const base = await this.getUrl(entry.sourceId);
      if (!base) return;
      for (const hash of entry.hashes) {
        try {
          for (const [id, code] of readObservers(await this.fetchBody(`${base}/api/packets/${hash}`))) {
            if (code || !entry.observers.has(id)) entry.observers.set(id, code);
          }
        } catch (err) {
          logger.debug(`[CoreScope:${entry.sourceId}] packet lookup failed: ${(err as Error).message}`);
        }
      }
      if (entry.observers.size === 0) return;
      await this.fillRegions(base, entry);
      const report = buildObserverReport(entry.observers);
      const json = JSON.stringify(report);
      if (json === entry.reported) return;
      entry.reported = json;
      await entry.onReport(report);
    } catch (err) {
      logger.debug(`[CoreScope:${entry.sourceId}] poll failed: ${(err as Error).message}`);
    }
  }

  /** Older instances leave the region off a packet's rows; `/api/observers` has it. */
  private async fillRegions(base: string, entry: Tracked): Promise<void> {
    const missing = [...entry.observers].filter(([, code]) => !code).map(([id]) => id);
    if (missing.length === 0) return;
    let cached = this.observerRegions.get(base);
    if (!cached || Date.now() - cached.at > OBSERVER_REGIONS_TTL_MS) {
      const byId = new Map<string, string | null>();
      try {
        const rows = (await this.fetchBody(`${base}/api/observers`) as { observers?: unknown } | null)?.observers;
        for (const o of Array.isArray(rows) ? rows as Array<Record<string, unknown> | null> : []) {
          if (typeof o?.id === 'string') byId.set(o.id, regionCode(o.iata));
        }
      } catch (err) {
        logger.debug(`[CoreScope:${entry.sourceId}] observer list failed: ${(err as Error).message}`);
      }
      // A failure is cached too: the count still shows, and a broken instance is not asked again each poll.
      cached = { at: Date.now(), byId };
      this.observerRegions.set(base, cached);
    }
    for (const id of missing) {
      const code = cached.byId.get(id);
      if (code) entry.observers.set(id, code);
    }
  }
}

export const meshcoreCoreScopeService = new MeshCoreCoreScopeService();
