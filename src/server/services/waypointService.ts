/**
 * Waypoint Service
 *
 * Handles waypoint domain logic: decoding inbound Meshtastic waypoint payloads,
 * persisting per-source rows, generating local ids for waypoints created in the
 * UI, and the periodic expire sweep. All persistence flows through
 * `databaseService.waypoints` so the raw-SQL ban (CLAUDE.md) is preserved.
 *
 * Wire protocol reference (meshtastic.Waypoint):
 *   - id (uint32)
 *   - latitude_i, longitude_i (sfixed32, divided by 1e7 for degrees)
 *   - expire (uint32 epoch seconds; 0 means "delete this waypoint")
 *   - locked_to (uint32 nodeNum; 0 = open to anyone)
 *   - name (≤30 chars), description (≤100 chars)
 *   - icon (fixed32 unicode codepoint)
 *   - geofence_radius (uint32 metres), bounding_box, notify_on_enter,
 *     notify_on_exit, notify_favorites_only (fields 9-13, #5922). Each
 *     receiving node evaluates these itself; MeshMonitor stores and resends them.
 */
import crypto from 'crypto';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { dataEventEmitter } from './dataEventEmitter.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { waypointNotificationService } from './waypointNotificationService.js';
import type { Waypoint } from '../../db/repositories/waypoints.js';
import {
  decodeWaypointGeofence,
  toWireWaypoint,
  type DecodedWaypointGeofenceFields,
  type WaypointGeofence,
} from './waypointGeofence.js';

export {
  decodeWaypointGeofence,
  toWireWaypoint,
  WAYPOINT_GEOFENCE_MIN_RADIUS_M,
  WAYPOINT_GEOFENCE_MAX_RADIUS_M,
  type WaypointGeofence,
  type WireWaypoint,
} from './waypointGeofence.js';
import { isMeshtasticManager } from '../sourceManagerTypes.js';
import { TxDisabledError } from '../errors/txDisabledError.js';
import { WAYPOINT_AUTOMATION_MIN_INTERVAL_SECONDS } from '../../types/automation.js';

/** Default emoji shown when a waypoint arrives without a valid icon codepoint. */
const FALLBACK_ICON = '\u{1F4CD}'; // 📍

/** Expire grace window: keep expired rows around for ~24h before sweeping. */
const DEFAULT_GRACE_SECONDS = 86400;

/** Inbound decoded protobuf shape we care about. Field names follow the
 * camelCase / snake_case duality emitted by protobufjs. */
export interface DecodedWaypointMessage extends DecodedWaypointGeofenceFields {
  id?: number | bigint;
  // both casings are observed depending on the protobufjs config
  latitudeI?: number;
  latitude_i?: number;
  longitudeI?: number;
  longitude_i?: number;
  expire?: number;
  lockedTo?: number;
  locked_to?: number;
  name?: string;
  description?: string;
  icon?: number;
}

/**
 * Pick a numeric field that may have arrived in either camelCase or snake_case form.
 */
function pickNumber(...candidates: (number | bigint | undefined | null)[]): number | undefined {
  for (const v of candidates) {
    if (v === undefined || v === null) continue;
    return Number(v);
  }
  return undefined;
}

/**
 * Convert a unicode codepoint to its emoji string. Returns `null` when the
 * codepoint is 0 / out of range — callers should fall back to `FALLBACK_ICON`.
 */
export function codepointToEmoji(cp: number | undefined | null): string | null {
  if (cp === undefined || cp === null) return null;
  const n = Number(cp);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Valid Unicode codepoints are 0..0x10FFFF
  if (n > 0x10ffff) return null;
  try {
    return String.fromCodePoint(n);
  } catch {
    return null;
  }
}

/**
 * Convert a leading emoji/character to its codepoint, useful when the UI sends
 * an emoji string instead of a numeric codepoint.
 */
export function emojiToCodepoint(s: string | undefined | null): number | null {
  if (!s) return null;
  const cp = s.codePointAt(0);
  return cp ?? null;
}

export interface CreateLocalInput {
  latitude: number;
  longitude: number;
  name?: string;
  description?: string;
  /** Either a unicode codepoint number or a single-emoji string. */
  icon?: number | string | null;
  /** Epoch seconds; null/undefined = no expiry. */
  expireAt?: number | null;
  /** nodeNum that's allowed to edit, or 0/null for open. */
  lockedTo?: number | null;
  /** Device channel slot to broadcast on. null/undefined = slot 0 (#4341). */
  channel?: number | null;
  rebroadcastIntervalS?: number | null;
  /** Hop limit 0-7; null/undefined = the node's configured limit (#5482). */
  hopLimit?: number | null;
  /** Geofence fields (#5922); omitted = none. */
  geofence?: Partial<WaypointGeofence>;
}

export interface UpdateInput {
  latitude?: number;
  longitude?: number;
  name?: string;
  description?: string;
  icon?: number | string | null;
  expireAt?: number | null;
  lockedTo?: number | null;
  channel?: number | null;
  rebroadcastIntervalS?: number | null;
  /** undefined = keep; null = inherit the node's configured limit (#5482). */
  hopLimit?: number | null;
  isVirtual?: boolean;
  /** Geofence fields (#5922); each omitted field keeps its stored value. */
  geofence?: Partial<WaypointGeofence>;
}

/**
 * Normalise a channel slot to something the radio will accept. Meshtastic
 * devices expose 8 channel slots (0-7); anything else — including `null` /
 * `undefined` — collapses to 0, which is the channel waypoints were broadcast
 * on before #4341. Keeping this in one place means the default is identical in
 * the route, the scheduler, and the manager.
 */
export function normalizeWaypointChannel(channel: number | null | undefined): number {
  if (channel === null || channel === undefined) return 0;
  const n = Number(channel);
  if (!Number.isInteger(n) || n < 0 || n > 7) return 0;
  return n;
}

/**
 * Usable bytes in the firmware's Waypoint strings. nanopb `max_size` counts the
 * NUL terminator, so `name max_size:30` holds 29 bytes and `description
 * max_size:100` holds 99 (protobufs/meshtastic/mesh.options).
 */
export const WAYPOINT_NAME_MAX_BYTES = 29;
export const WAYPOINT_DESCRIPTION_MAX_BYTES = 99;

/** Trim a string to at most `maxBytes` of UTF-8 without splitting a code point. */
export function truncateUtf8(s: string, maxBytes: number): string {
  const enc = new TextEncoder();
  if (enc.encode(s).length <= maxBytes) return s;
  let out = '';
  let used = 0;
  for (const ch of s) {
    const n = enc.encode(ch).length;
    if (used + n > maxBytes) break;
    out += ch;
    used += n;
  }
  return out;
}

/** What an automation step asks for (#5482). Values are already interpolated and range-checked. */
export interface AutomationWaypointInput {
  sourceId: string;
  /** `<automationId>:<waypointKey>` — stable across runs and restarts. */
  automationKey: string;
  latitude: number;
  longitude: number;
  name: string;
  description: string;
  /** A single emoji, or null for the default pin. */
  icon: string | null;
  /** Epoch seconds, or null for no expiry. */
  expireAt: number | null;
  channel: number;
  /** 0-7, or null to use the node's configured hop limit. */
  hopLimit: number | null;
  onlyWhenChanged: boolean;
}

/** Why an automation step updated its waypoint but did not send it. */
export type AutomationWaypointSkipReason = 'MIN_INTERVAL' | 'UNCHANGED' | 'NOT_CONNECTED';

export interface AutomationWaypointResult {
  waypointId: number;
  sent: boolean;
  packetId?: number;
  skipped?: true;
  reason?: AutomationWaypointSkipReason;
  /** Epoch seconds when the 30-minute floor next allows a send (MIN_INTERVAL only). */
  nextAllowedAt?: number;
}

/**
 * Digest of the fields that go on the air for an automation waypoint. Two runs
 * with the same digest would put the same packet on the mesh (#5482).
 */
export function automationWaypointFingerprint(w: {
  latitude: number; longitude: number; name: string; description: string;
  iconCodepoint: number | null; expireAt: number | null; channel: number; hopLimit: number | null;
}): string {
  const canonical = JSON.stringify([
    Math.round(w.latitude * 1e7),
    Math.round(w.longitude * 1e7),
    w.name,
    w.description,
    w.iconCodepoint ?? 0,
    w.expireAt ?? 0,
    w.channel,
    w.hopLimit ?? null,
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

class WaypointService {
  /**
   * Apply an inbound Meshtastic Waypoint packet. A non-zero `expire` in the
   * past is the Meshtastic Apple-client tombstone convention (delete);
   * `expire === 0` means "no expiration" and the waypoint is upserted.
   */
  async upsertFromMesh(
    sourceId: string,
    fromNum: number | bigint,
    decoded: DecodedWaypointMessage,
    /** Channel slot the packet arrived on, so an edit/rebroadcast stays on it. */
    channel?: number | null,
  ): Promise<Waypoint | null> {
    const waypointId = pickNumber(decoded.id);
    if (waypointId === undefined) {
      logger.warn('[waypointService] Inbound waypoint missing id, ignoring');
      return null;
    }

    const expire = pickNumber(decoded.expire) ?? 0;

    // Meshtastic delete tombstone: a non-zero past epoch (Apple sends expire=1).
    // expire === 0 means "no expiration" — Android/Apple both send 0 for waypoints
    // with no expiry set, so we must NOT treat 0 as a delete.
    const nowSec = Math.floor(Date.now() / 1000);
    if (expire > 0 && expire <= nowSec) {
      const removed = await databaseService.waypoints.deleteAsync(sourceId, waypointId);
      if (removed) {
        dataEventEmitter.emitWaypointDeleted({ sourceId, waypointId }, sourceId);
        logger.debug(`[waypointService] Deleted waypoint ${waypointId} via mesh tombstone (source ${sourceId})`);
      }
      return null;
    }

    const latI = pickNumber(decoded.latitudeI, decoded.latitude_i);
    const lonI = pickNumber(decoded.longitudeI, decoded.longitude_i);
    if (latI === undefined || lonI === undefined) {
      logger.warn(`[waypointService] Waypoint ${waypointId} missing coordinates, ignoring`);
      return null;
    }

    const lockedTo = pickNumber(decoded.lockedTo, decoded.locked_to) ?? 0;
    const rawIconCp = pickNumber(decoded.icon);
    // Treat 0/invalid codepoints as "no icon" — 0 is a falsy sentinel from the
    // wire format meaning the sender omitted it. We persist null + emit the
    // fallback emoji so the UI always has something to render.
    const iconCodepoint =
      rawIconCp !== undefined && rawIconCp > 0 && rawIconCp <= 0x10ffff ? rawIconCp : null;
    const iconEmoji = codepointToEmoji(iconCodepoint ?? undefined) ?? FALLBACK_ICON;
    const ownerNodeNum = Number(fromNum);

    const persisted = await databaseService.waypoints.upsertAsync({
      sourceId,
      waypointId,
      ownerNodeNum: Number.isFinite(ownerNodeNum) ? ownerNodeNum : null,
      latitude: latI / 1e7,
      longitude: lonI / 1e7,
      expireAt: expire,
      lockedTo: lockedTo === 0 ? null : lockedTo,
      name: (decoded.name ?? '').toString().slice(0, 30),
      description: (decoded.description ?? '').toString().slice(0, 100),
      iconCodepoint: iconCodepoint ?? null,
      iconEmoji,
      isVirtual: false,
      // Only record a channel when the caller actually knew one — passing
      // `undefined` leaves an existing row's stored channel untouched.
      channel:
        channel === undefined || channel === null ? undefined : normalizeWaypointChannel(channel),
      // The packet is the whole waypoint: a sender with no geofence clears ours.
      ...decodeWaypointGeofence(decoded),
    });

    dataEventEmitter.emitWaypointUpserted(persisted, sourceId);

    // Waypoint arrival alerts (#4750). Deliberately only here: this is the one
    // path a waypoint reaches us over the air. createLocal/update are the user's
    // own edits and the rebroadcast tick is our own transmission, so notifying
    // from any of them would be telling the user about themselves.
    //
    // Not awaited — a notification must never delay or fail packet ingest. The
    // service swallows its own errors; this catch is belt-and-braces for a
    // rejection before it gets that far.
    void waypointNotificationService
      .notifyIfInRange(persisted, sourceId)
      .catch((error) => logger.error('[waypointService] waypoint notification failed:', error));

    return persisted;
  }

  /** List all waypoints for a source. */
  async list(sourceId: string, options?: { includeExpired?: boolean; bbox?: { minLat: number; maxLat: number; minLon: number; maxLon: number } }) {
    return databaseService.waypoints.listAsync(sourceId, options);
  }

  /** Fetch a specific waypoint. */
  async get(sourceId: string, waypointId: number) {
    return databaseService.waypoints.getAsync(sourceId, waypointId);
  }

  /**
   * Generate a fresh waypoint id matching the Python convention used in the
   * official Meshtastic clients: `randint(0, 2**32) * 1e9 / 2**32` floor'd to
   * an integer. Retries on collision with the existing id set.
   */
  async generateLocalIdAsync(sourceId: string): Promise<number> {
    const existing = await databaseService.waypoints.getExistingIdsAsync(sourceId);
    for (let attempt = 0; attempt < 32; attempt++) {
      const r = crypto.randomInt(0, 2 ** 32);
      const id = Math.floor((r * 1e9) / 2 ** 32);
      if (id > 0 && !existing.has(id)) return id;
    }
    throw new Error('Could not allocate a unique waypoint id after 32 attempts');
  }

  /** Locally create a waypoint (UI-driven). The caller is responsible for
   * broadcasting the new waypoint over the mesh when `virtual` is false. */
  async createLocal(
    sourceId: string,
    ownerNodeNum: number,
    fields: CreateLocalInput,
    options: { virtual?: boolean } = {},
  ): Promise<Waypoint> {
    const waypointId = await this.generateLocalIdAsync(sourceId);

    const iconCodepoint =
      typeof fields.icon === 'number'
        ? fields.icon
        : typeof fields.icon === 'string'
          ? emojiToCodepoint(fields.icon)
          : null;
    const iconEmoji = codepointToEmoji(iconCodepoint) ?? FALLBACK_ICON;

    const persisted = await databaseService.waypoints.upsertAsync({
      sourceId,
      waypointId,
      ownerNodeNum,
      latitude: fields.latitude,
      longitude: fields.longitude,
      expireAt: fields.expireAt ?? null,
      lockedTo: fields.lockedTo ?? null,
      name: (fields.name ?? '').slice(0, 30),
      description: (fields.description ?? '').slice(0, 100),
      iconCodepoint: iconCodepoint ?? null,
      iconEmoji,
      isVirtual: Boolean(options.virtual),
      channel: normalizeWaypointChannel(fields.channel),
      rebroadcastIntervalS: fields.rebroadcastIntervalS ?? null,
      hopLimit: fields.hopLimit ?? null,
      geofenceRadiusM: fields.geofence?.geofenceRadiusM ?? null,
      boundingBox: fields.geofence?.boundingBox ?? null,
      notifyOnEnter: fields.geofence?.notifyOnEnter ?? false,
      notifyOnExit: fields.geofence?.notifyOnExit ?? false,
      notifyFavoritesOnly: fields.geofence?.notifyFavoritesOnly ?? false,
    });

    dataEventEmitter.emitWaypointUpserted(persisted, sourceId);
    return persisted;
  }

  /**
   * Update an existing waypoint. Enforces `lockedTo`: a non-zero value means
   * only the owning nodeNum may modify; a different caller is rejected.
   */
  async update(
    sourceId: string,
    waypointId: number,
    callerNodeNum: number,
    fields: UpdateInput,
  ): Promise<Waypoint> {
    const existing = await databaseService.waypoints.getAsync(sourceId, waypointId);
    if (!existing) throw new Error(`waypoint ${waypointId} not found in source ${sourceId}`);
    if (existing.lockedTo && existing.lockedTo !== callerNodeNum) {
      throw new Error(`waypoint ${waypointId} is locked to ${existing.lockedTo}`);
    }

    let iconCodepoint = existing.iconCodepoint;
    let iconEmoji = existing.iconEmoji;
    if (fields.icon !== undefined && fields.icon !== null) {
      iconCodepoint = typeof fields.icon === 'number' ? fields.icon : emojiToCodepoint(fields.icon);
      iconEmoji = codepointToEmoji(iconCodepoint) ?? FALLBACK_ICON;
    }

    const persisted = await databaseService.waypoints.upsertAsync({
      sourceId,
      waypointId,
      ownerNodeNum: existing.ownerNodeNum,
      latitude: fields.latitude ?? existing.latitude,
      longitude: fields.longitude ?? existing.longitude,
      expireAt: fields.expireAt === undefined ? existing.expireAt : fields.expireAt,
      lockedTo: fields.lockedTo === undefined ? existing.lockedTo : fields.lockedTo,
      name: (fields.name ?? existing.name).slice(0, 30),
      description: (fields.description ?? existing.description).slice(0, 100),
      iconCodepoint,
      iconEmoji,
      // Editable on PATCH (#4795): undefined => keep the existing flag, same as
      // every other optional field here. A false value (unchecked "virtual")
      // makes the waypoint eligible for the existing rebroadcast scheduler;
      // update() itself sends nothing over the mesh.
      isVirtual: fields.isVirtual === undefined ? existing.isVirtual : fields.isVirtual,
      channel:
        fields.channel === undefined
          ? existing.channel
          : normalizeWaypointChannel(fields.channel),
      rebroadcastIntervalS:
        fields.rebroadcastIntervalS === undefined
          ? existing.rebroadcastIntervalS
          : fields.rebroadcastIntervalS,
      hopLimit: fields.hopLimit === undefined ? existing.hopLimit : fields.hopLimit,
      // undefined keeps the stored value (the repository merges it).
      geofenceRadiusM: fields.geofence?.geofenceRadiusM,
      boundingBox: fields.geofence?.boundingBox,
      notifyOnEnter: fields.geofence?.notifyOnEnter,
      notifyOnExit: fields.geofence?.notifyOnExit,
      notifyFavoritesOnly: fields.geofence?.notifyFavoritesOnly,
    });

    dataEventEmitter.emitWaypointUpserted(persisted, sourceId);
    return persisted;
  }

  /**
   * Automation Engine `action.broadcastWaypoint` (#5482). Upserts the waypoint
   * this step owns (found by `automationKey`, so the id is stable across runs
   * and restarts), then sends it unless:
   *
   * - it went out less than 30 minutes ago — read from the persisted
   *   `lastBroadcastAt`, so neither a save of the automation nor a restart can
   *   re-arm the floor;
   * - `onlyWhenChanged` is set and the content matches what this step last sent;
   * - the source cannot transmit (throws {@link TxDisabledError}, which the
   *   executor records as a skip, the same as action.sendMessage).
   *
   * The row is updated even when the send is skipped, so the map and the
   * periodic rebroadcaster see the fresh content. Only a successful send stamps
   * `lastBroadcastAt`.
   */
  async upsertAndBroadcastForAutomation(
    input: AutomationWaypointInput,
    nowSec?: number,
  ): Promise<AutomationWaypointResult> {
    // Serialize runs per (source, automation waypoint). The 30-minute floor is
    // read-then-stamp, so two overlapping trigger events for the same waypoint
    // would otherwise both pass it and both transmit. Each run reads the clock
    // once it holds the lock, so a queued run sees the stamp the previous one
    // wrote.
    const lockKey = `${input.sourceId}\u0000${input.automationKey}`;
    const previous = this.automationLocks.get(lockKey) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => this.upsertAndBroadcastForAutomationLocked(input, nowSec ?? Math.floor(Date.now() / 1000)));
    const settled = run.then(() => undefined, () => undefined);
    this.automationLocks.set(lockKey, settled);
    void settled.then(() => {
      if (this.automationLocks.get(lockKey) === settled) this.automationLocks.delete(lockKey);
    });
    return run;
  }

  /** Per-waypoint run queue for {@link upsertAndBroadcastForAutomation}. */
  private automationLocks = new Map<string, Promise<void>>();

  private async upsertAndBroadcastForAutomationLocked(
    input: AutomationWaypointInput,
    nowSec: number,
  ): Promise<AutomationWaypointResult> {
    const manager = sourceManagerRegistry.getManager(input.sourceId);
    if (!manager || !isMeshtasticManager(manager)) {
      throw new Error(`source "${input.sourceId}" is not a Meshtastic source; waypoints are Meshtastic-only`);
    }

    const existing = await databaseService.waypoints.getByAutomationKeyAsync(input.sourceId, input.automationKey);
    const waypointId = existing?.waypointId ?? (await this.generateLocalIdAsync(input.sourceId));
    const iconCodepoint = emojiToCodepoint(input.icon);
    const iconEmoji = codepointToEmoji(iconCodepoint) ?? FALLBACK_ICON;
    const name = truncateUtf8(input.name, WAYPOINT_NAME_MAX_BYTES);
    const description = truncateUtf8(input.description, WAYPOINT_DESCRIPTION_MAX_BYTES);
    const ownerNodeNum = manager.getLocalNodeInfo()?.nodeNum ?? existing?.ownerNodeNum ?? null;

    const persisted = await databaseService.waypoints.upsertAsync({
      sourceId: input.sourceId,
      waypointId,
      ownerNodeNum,
      latitude: input.latitude,
      longitude: input.longitude,
      expireAt: input.expireAt,
      lockedTo: null,
      name,
      description,
      iconCodepoint,
      iconEmoji,
      isVirtual: false,
      channel: input.channel,
      hopLimit: input.hopLimit,
      automationKey: input.automationKey,
    });
    dataEventEmitter.emitWaypointUpserted(persisted, input.sourceId);

    const fingerprint = automationWaypointFingerprint({
      latitude: persisted.latitude,
      longitude: persisted.longitude,
      name: persisted.name,
      description: persisted.description,
      iconCodepoint: persisted.iconCodepoint,
      expireAt: persisted.expireAt,
      channel: input.channel,
      hopLimit: persisted.hopLimit,
    });

    const last = persisted.lastBroadcastAt;
    if (last != null && nowSec - last < WAYPOINT_AUTOMATION_MIN_INTERVAL_SECONDS) {
      return {
        waypointId,
        sent: false,
        skipped: true,
        reason: 'MIN_INTERVAL',
        nextAllowedAt: last + WAYPOINT_AUTOMATION_MIN_INTERVAL_SECONDS,
      };
    }
    if (input.onlyWhenChanged && persisted.broadcastFingerprint === fingerprint) {
      return { waypointId, sent: false, skipped: true, reason: 'UNCHANGED' };
    }
    if (!manager.canTransmit()) {
      throw new TxDisabledError();
    }

    const packetId = await manager.broadcastWaypoint(
      {
        id: waypointId,
        latitude: persisted.latitude,
        longitude: persisted.longitude,
        expire: persisted.expireAt ?? 0,
        lockedTo: 0,
        name: persisted.name,
        description: persisted.description,
        icon: persisted.iconCodepoint ?? 0,
      },
      { channel: input.channel, origin: 'automation', hopLimit: persisted.hopLimit },
    );
    if (!packetId) {
      // Not connected / encode failed: nothing went out, so the floor is not stamped.
      return { waypointId, sent: false, skipped: true, reason: 'NOT_CONNECTED' };
    }

    await databaseService.waypoints.markAutomationBroadcastAsync(input.sourceId, waypointId, nowSec, fingerprint);
    const refreshed = await databaseService.waypoints.getAsync(input.sourceId, waypointId);
    if (refreshed) dataEventEmitter.emitWaypointUpserted(refreshed, input.sourceId);
    return { waypointId, sent: true, packetId };
  }

  /**
   * Record that a create or edit just sent this waypoint (#6365). Stamps
   * `lastBroadcastAt` the same way {@link rebroadcastTick} does, so the
   * scheduler waits a full interval before sending it again instead of picking
   * the never-stamped row on its next tick. Call it only after a send that
   * went out (non-zero packet id). Returns the stamped row, or `null` when the
   * waypoint is gone.
   */
  async recordSent(sourceId: string, waypointId: number, nowSec = Math.floor(Date.now() / 1000)): Promise<Waypoint | null> {
    await databaseService.waypoints.markRebroadcastedAsync(sourceId, waypointId, nowSec);
    const refreshed = await databaseService.waypoints.getAsync(sourceId, waypointId);
    if (refreshed) dataEventEmitter.emitWaypointUpserted(refreshed, sourceId);
    return refreshed;
  }

  /** Delete a waypoint locally with the same lockedTo enforcement as update. */
  async deleteLocal(sourceId: string, waypointId: number, callerNodeNum: number): Promise<boolean> {
    const existing = await databaseService.waypoints.getAsync(sourceId, waypointId);
    if (!existing) return false;
    if (existing.lockedTo && existing.lockedTo !== callerNodeNum) {
      throw new Error(`waypoint ${waypointId} is locked to ${existing.lockedTo}`);
    }
    const removed = await databaseService.waypoints.deleteAsync(sourceId, waypointId);
    if (removed) {
      dataEventEmitter.emitWaypointDeleted({ sourceId, waypointId }, sourceId);
      // Forget the alert ledger rows too, so a waypoint id that comes back
      // later is treated as new rather than silenced by a row about a
      // waypoint that no longer exists (#4750).
      await waypointNotificationService.forgetWaypoint(sourceId, waypointId);
    }
    return removed;
  }

  /**
   * Rebroadcast scheduler tick. Picks at most ONE eligible waypoint across all
   * sources, re-broadcasts it through its source manager, and stamps
   * `lastBroadcastAt` on success. This enforces a hard global airtime floor:
   * the caller invokes this every 60 seconds, so at worst one waypoint per
   * minute goes out regardless of how many waypoints are configured.
   *
   * Returns the waypoint that was rebroadcast, or `null` when nothing was
   * eligible or the send failed.
   */
  async rebroadcastTick(): Promise<Waypoint | null> {
    const nowSec = Math.floor(Date.now() / 1000);
    let candidate: Waypoint | null;
    try {
      candidate = await databaseService.waypoints.findOldestEligibleForRebroadcastAsync(nowSec);
    } catch (error) {
      logger.error('[waypointService] rebroadcastTick: eligibility query failed:', error);
      return null;
    }

    if (!candidate) return null;

    const manager = sourceManagerRegistry.getManager(candidate.sourceId) as any;
    if (!manager || typeof manager.broadcastWaypoint !== 'function') {
      // Source manager isn't reachable (e.g. disconnected). Skip this tick;
      // we'll retry next minute. Do NOT stamp lastBroadcastAt — the waypoint
      // should remain eligible so it gets sent as soon as the manager is back.
      logger.debug(
        `[waypointService] rebroadcastTick: no manager for source ${candidate.sourceId}, skipping`,
      );
      return null;
    }

    // TX-disabled Meshtastic radios cannot send the waypoint OTA; skip quietly
    // and leave lastBroadcastAt untouched so it retries once TX re-enables (#4294).
    // `canTransmit()` also clears the send when UDP Broadcast is on, since a LAN
    // peer relays the packet onto the mesh for us (#4394).
    // MeshCore/other manager types don't expose canTransmit and are never gated.
    if (typeof manager.canTransmit === 'function' && !manager.canTransmit()) {
      logger.debug(
        `[waypointService] rebroadcastTick: TX disabled on source ${candidate.sourceId}, skipping`,
      );
      return null;
    }

    try {
      const packetId = await manager.broadcastWaypoint(
        toWireWaypoint(candidate),
        // Rebroadcast on the channel the waypoint was created with (#4341);
        // rows predating the column have `channel === null` and stay on 0.
        // Scheduler-driven rebroadcast — automation traffic (#5414).
        // Stored hop limit; NULL = the node's configured limit (#5482).
        {
          channel: normalizeWaypointChannel(candidate.channel),
          origin: 'automation',
          hopLimit: candidate.hopLimit,
        },
      );

      if (!packetId) {
        // Manager refused (e.g. not connected). Same rationale as above —
        // leave lastBroadcastAt alone so we retry next tick.
        logger.debug(
          `[waypointService] rebroadcastTick: broadcastWaypoint returned 0 for ${candidate.sourceId}/${candidate.waypointId}`,
        );
        return null;
      }

      await databaseService.waypoints.markRebroadcastedAsync(
        candidate.sourceId,
        candidate.waypointId,
        nowSec,
      );

      // Surface the updated row to listeners so the UI's lastBroadcastAt
      // refreshes without a polling round-trip.
      const refreshed = await databaseService.waypoints.getAsync(
        candidate.sourceId,
        candidate.waypointId,
      );
      if (refreshed) {
        dataEventEmitter.emitWaypointUpserted(refreshed, refreshed.sourceId);
      }

      logger.info(
        `[waypointService] Rebroadcast waypoint ${candidate.waypointId} on source ${candidate.sourceId} (packetId=${packetId})`,
      );
      return refreshed ?? candidate;
    } catch (error) {
      logger.error('[waypointService] rebroadcastTick: broadcast failed:', error);
      return null;
    }
  }

  /** Periodic sweep — removes waypoints whose `expire_at` is older than now-grace. */
  async expireSweep(graceSeconds = DEFAULT_GRACE_SECONDS): Promise<number> {
    try {
      const removed = await databaseService.waypoints.sweepExpiredAsync(graceSeconds);
      for (const w of removed) {
        dataEventEmitter.emitWaypointExpired(
          { sourceId: w.sourceId, waypointId: w.waypointId },
          w.sourceId,
        );
        // Same reasoning as deleteLocal: an expired waypoint's ledger rows
        // would otherwise outlive it and mute a later re-use of the id (#4750).
        await waypointNotificationService.forgetWaypoint(w.sourceId, w.waypointId);
      }
      if (removed.length > 0) {
        logger.info(`[waypointService] Expired sweep removed ${removed.length} waypoint(s)`);
      }
      return removed.length;
    } catch (error) {
      logger.error('[waypointService] expireSweep failed:', error);
      return 0;
    }
  }
}

export const waypointService = new WaypointService();
