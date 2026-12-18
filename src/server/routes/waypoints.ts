/**
 * Waypoint routes
 *
 * Mounted at `/api/sources/:id/waypoints` via `sourceRoutes.ts`. Every
 * endpoint is gated by the `waypoints` permission scoped to the path's
 * `:id` (source id). Mutating endpoints additionally enforce the
 * `lockedTo` invariant via `waypointService.update` / `deleteLocal`.
 * A POST, PATCH or DELETE that will send over the mesh also takes
 * `meshtasticDeviceLimiter`, the per-client cap on device operations (#6365).
 * The limiter runs inside the handler, after the permission check and once
 * the handler knows the write will send, so a refused request or a write
 * that sends nothing (a virtual waypoint, a source that cannot broadcast)
 * leaves the budget alone. See {@link takeDeviceBudget}.
 */
import { Router, Request, Response, NextFunction } from 'express';
import databaseService from '../../services/database.js';
import { requirePermission } from '../auth/authMiddleware.js';
import { meshtasticDeviceLimiter } from '../middleware/rateLimiters.js';
import { logger } from '../../utils/logger.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { waypointService } from '../services/waypointService.js';
import {
  toWireWaypoint,
  WAYPOINT_GEOFENCE_MIN_RADIUS_M,
  WAYPOINT_GEOFENCE_MAX_RADIUS_M,
  type WaypointGeofence,
} from '../services/waypointGeofence.js';
import { fail } from '../utils/apiResponse.js';
import type { Waypoint } from '../../db/repositories/waypoints.js';
import { HOP_LIMIT_OVERRIDE_MAX, parseHopLimitOverride } from '../../utils/hopLimitOverride.js';

// `mergeParams` lets us read `:id` from the parent (sourceRoutes) router.
const router = Router({ mergeParams: true });


function getSourceId(req: Request): string | null {
  const id = req.params?.id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function parseBbox(query: any): { minLat: number; maxLat: number; minLon: number; maxLon: number } | undefined {
  const raw = query?.bbox;
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  const parts = raw.split(',').map((s) => Number(s));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined;
  const [minLat, minLon, maxLat, maxLon] = parts;
  return { minLat, maxLat, minLon, maxLon };
}

function badRequest(res: Response, message: string) {
  return res.status(400).json({ error: message, code: 'BAD_REQUEST' });
}

/**
 * Minimum allowed rebroadcast interval in seconds. The UI surfaces this in
 * minutes (10 min); we enforce server-side too so direct API callers cannot
 * blow past the airtime floor.
 */
export const MIN_REBROADCAST_INTERVAL_S = 600;

/**
 * Parse the rebroadcast_interval_s body field. Returns:
 *   - `undefined` when the caller omitted the field (no change on PATCH)
 *   - `null` when the caller explicitly cleared it
 *   - a positive integer >= MIN_REBROADCAST_INTERVAL_S when valid
 *   - a string error message when the value is invalid
 */
function parseRebroadcastIntervalS(raw: unknown): number | null | undefined | { error: string } {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.floor(n) !== n) {
    return { error: 'rebroadcast_interval_s must be an integer number of seconds' };
  }
  if (n < MIN_REBROADCAST_INTERVAL_S) {
    return {
      error: `rebroadcast_interval_s must be at least ${MIN_REBROADCAST_INTERVAL_S} seconds (10 minutes)`,
    };
  }
  return n;
}

/**
 * Highest device channel slot a Meshtastic radio exposes. The protobuf layer
 * already clamps out-of-range values to 0, but rejecting them here means a
 * typo surfaces as a 400 instead of silently landing on Primary.
 */
export const MAX_CHANNEL_INDEX = 7;

/**
 * Parse the `channel` body field (#4341). Returns:
 *   - `undefined` when the caller omitted it (no change on PATCH; slot 0 on POST)
 *   - a slot index 0..7 when valid
 *   - a string error message when the value is out of range / not an integer
 *
 * `null` is treated as "unset" and collapses to `undefined` so clearing the
 * field falls back to today's default rather than writing a NULL the reader
 * would have to interpret anyway.
 */
function parseChannel(raw: unknown): number | undefined | { error: string } {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > MAX_CHANNEL_INDEX) {
    return { error: `channel must be an integer between 0 and ${MAX_CHANNEL_INDEX}` };
  }
  return n;
}

/**
 * Read the hop-limit body field (#5482), accepting `hop_limit` or `hopLimit`.
 * Returns:
 *   - `undefined` when neither key is present (no change on PATCH; inherit on POST)
 *   - `null` for an explicit `null` / `''` / `'inherit'` — inherit the node's
 *     configured hop limit
 *   - an integer 0..7 when valid
 *   - `{ error }` for anything else
 *
 * The stored value is what was asked for; the cap at the node's own hop limit
 * happens at send time (`broadcastWaypoint`), so it follows config changes.
 */
function parseHopLimitBody(body: Record<string, unknown> | null | undefined): number | null | undefined | { error: string } {
  const raw = body?.hop_limit !== undefined ? body.hop_limit : body?.hopLimit;
  if (raw === undefined) return undefined;
  if (raw === null || raw === '' || raw === 'inherit') return null;
  const n = parseHopLimitOverride(raw);
  if (n === undefined) {
    return { error: `hop_limit must be an integer between 0 and ${HOP_LIMIT_OVERRIDE_MAX}, or null to use the node's hop limit` };
  }
  return n;
}

/**
 * Read the geofence body fields (#5922). Only keys present in the body are
 * returned, so a PATCH keeps the rest. Accepts:
 *   - `geofence_radius_m`: integer metres in the editor's range, or null/0 to clear
 *   - `bounding_box`: `{ west, south, east, north }` in degrees, or null to clear
 *   - `notify_on_enter` / `notify_on_exit` / `notify_favorites_only`: booleans
 */
export function parseGeofenceBody(
  body: Record<string, unknown> | null | undefined,
): Partial<WaypointGeofence> | { error: string } {
  const out: Partial<WaypointGeofence> = {};
  if (!body) return out;
  if (body.geofence_radius_m !== undefined) {
    const raw = body.geofence_radius_m;
    if (raw === null || raw === '' || raw === 0) {
      out.geofenceRadiusM = null;
    } else {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < WAYPOINT_GEOFENCE_MIN_RADIUS_M || n > WAYPOINT_GEOFENCE_MAX_RADIUS_M) {
        return {
          error: `geofence_radius_m must be an integer from ${WAYPOINT_GEOFENCE_MIN_RADIUS_M} to ${WAYPOINT_GEOFENCE_MAX_RADIUS_M} metres, or null for none`,
        };
      }
      out.geofenceRadiusM = n;
    }
  }
  if (body.bounding_box !== undefined) {
    const raw = body.bounding_box as Record<string, unknown> | null;
    if (raw === null) {
      out.boundingBox = null;
    } else {
      const west = Number(raw?.west);
      const south = Number(raw?.south);
      const east = Number(raw?.east);
      const north = Number(raw?.north);
      const valid =
        [west, south, east, north].every(Number.isFinite) &&
        south >= -90 && north <= 90 && west >= -180 && east <= 180 &&
        south < north && west < east;
      if (!valid) {
        return { error: 'bounding_box needs west < east and south < north, in degrees, or null for none' };
      }
      out.boundingBox = { west, south, east, north };
    }
  }
  for (const [key, field] of [
    ['notify_on_enter', 'notifyOnEnter'],
    ['notify_on_exit', 'notifyOnExit'],
    ['notify_favorites_only', 'notifyFavoritesOnly'],
  ] as const) {
    if (body[key] !== undefined) out[field] = Boolean(body[key]);
  }
  return out;
}

/** The one manager method {@link broadcastAndStamp} needs. */
type WaypointSender = {
  broadcastWaypoint(
    waypoint: ReturnType<typeof toWireWaypoint>,
    options: { channel: number; hopLimit: number | null },
  ): Promise<number>;
};

/**
 * Send a waypoint the user just created or edited, and stamp
 * `lastBroadcastAt` when it went out (#6365). Without the stamp the row sorts
 * first for the 60 s rebroadcast scheduler, which then sends it again about a
 * minute later. A refused send (packet id 0) or a throw leaves the stamp alone,
 * so the scheduler still picks the waypoint up. Errors are logged, not
 * surfaced: the waypoint is already saved. Returns the row to answer with.
 */
async function broadcastAndStamp(
  manager: WaypointSender,
  sourceId: string,
  persisted: Waypoint,
  kind: 'new' | 'updated',
): Promise<Waypoint> {
  let packetId: number;
  try {
    packetId = await manager.broadcastWaypoint(
      toWireWaypoint(persisted),
      // Stored value is already validated on write; NULL rows predate #4341.
      // hopLimit NULL = the node's configured limit (#5482).
      { channel: persisted.channel ?? 0, hopLimit: persisted.hopLimit },
    );
  } catch (err) {
    logger.warn(`Failed to broadcast ${kind} waypoint ${persisted.waypointId}:`, err);
    return persisted;
  }
  if (!packetId) return persisted;
  try {
    return (await waypointService.recordSent(sourceId, persisted.waypointId)) ?? persisted;
  } catch (err) {
    logger.warn(`Sent ${kind} waypoint ${persisted.waypointId} but could not record the send time:`, err);
    return persisted;
  }
}

/**
 * Run `meshtasticDeviceLimiter` for a write that will send (#6365). Resolves
 * true when the request may go on, false when the limiter has answered (429).
 * Call it only after the permission check and the "will this send?" decision,
 * and before anything is written, so a refused request changes nothing.
 */
function takeDeviceBudget(req: Request, res: Response): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const next: NextFunction = (err?: unknown) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(true);
    };
    Promise.resolve(meshtasticDeviceLimiter(req, res, next)).then(
      () => {
        if (settled) return;
        settled = true;
        // The limiter returned without calling next: it has answered 429.
        if (!res.headersSent) {
          res.status(429).json({ error: 'Too many device operations, please slow down', retryAfter: '1 minute' });
        }
        resolve(false);
      },
      (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      },
    );
  });
}

/** True when the source's manager can send a waypoint (or its removal). */
function canBroadcast(manager: unknown, method: 'broadcastWaypoint' | 'broadcastWaypointDelete'): boolean {
  return !!manager && typeof (manager as Record<string, unknown>)[method] === 'function';
}

/** The `lockedTo` refusal `waypointService` gives, checked early so it costs no budget. */
function lockedMessage(existing: Waypoint, waypointId: number, callerNodeNum: number): string | null {
  return existing.lockedTo && existing.lockedTo !== callerNodeNum
    ? `waypoint ${waypointId} is locked to ${existing.lockedTo}`
    : null;
}

// GET /api/sources/:id/waypoints?includeExpired=&bbox=minLat,minLon,maxLat,maxLon
router.get(
  '/',
  requirePermission('waypoints', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = getSourceId(req);
      if (!sourceId) return badRequest(res, 'sourceId is required');

      const source = await databaseService.sources.getSource(sourceId);
      if (!source) return res.status(404).json({ error: 'Source not found' });

      const includeExpired = req.query.includeExpired === 'true' || req.query.includeExpired === '1';
      const bbox = parseBbox(req.query);

      const waypoints = await waypointService.list(sourceId, { includeExpired, bbox });
      res.json({ success: true, data: waypoints });
    } catch (error) {
      logger.error('Error listing waypoints:', error);
      res.status(500).json({ error: 'Failed to list waypoints' });
    }
  },
);

// POST /api/sources/:id/waypoints
router.post(
  '/',
  requirePermission('waypoints', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = getSourceId(req);
      if (!sourceId) return badRequest(res, 'sourceId is required');

      const source = await databaseService.sources.getSource(sourceId);
      if (!source) return res.status(404).json({ error: 'Source not found' });

      const body = req.body ?? {};
      const lat = Number(body.lat ?? body.latitude);
      const lon = Number(body.lon ?? body.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return badRequest(res, 'lat and lon are required numeric fields');
      }
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        return badRequest(res, 'lat/lon out of range');
      }

      const name = typeof body.name === 'string' ? body.name : '';
      const description = typeof body.description === 'string' ? body.description : '';
      const icon = body.icon === undefined || body.icon === null
        ? null
        : typeof body.icon === 'number' || typeof body.icon === 'string'
          ? body.icon
          : null;
      const expireAt = body.expire === undefined || body.expire === null
        ? null
        : Number.isFinite(Number(body.expire))
          ? Number(body.expire)
          : null;
      const lockedTo = body.locked_to === undefined || body.locked_to === null
        ? null
        : Number(body.locked_to);
      const virtual = Boolean(body.virtual);
      const parsedChannel = parseChannel(body.channel);
      if (parsedChannel && typeof parsedChannel === 'object' && 'error' in parsedChannel) {
        return badRequest(res, parsedChannel.error);
      }
      // Omitted / cleared => slot 0, exactly where waypoints went before #4341.
      const channel = (parsedChannel as number | undefined) ?? 0;
      const parsedRebroadcast = parseRebroadcastIntervalS(body.rebroadcast_interval_s);
      if (parsedRebroadcast && typeof parsedRebroadcast === 'object' && 'error' in parsedRebroadcast) {
        return badRequest(res, parsedRebroadcast.error);
      }
      // POST treats `undefined` (omitted) and `null` (explicit) the same: no
      // rebroadcast scheduled. PATCH preserves the distinction.
      const rebroadcastIntervalS =
        parsedRebroadcast === undefined ? null : (parsedRebroadcast as number | null);
      const parsedHopLimit = parseHopLimitBody(body);
      if (parsedHopLimit && typeof parsedHopLimit === 'object') {
        return fail(res, 400, 'INVALID_HOP_LIMIT', parsedHopLimit.error);
      }
      const hopLimit = (parsedHopLimit as number | null | undefined) ?? null;
      const geofence = parseGeofenceBody(body);
      if ('error' in geofence) return fail(res, 400, 'INVALID_GEOFENCE', geofence.error);

      // Best-effort: use the source's local node as the owner. Fallback to 0
      // when the manager isn't reachable (still records, owner_node_num NULL).
      const manager = sourceManagerRegistry.getManager(sourceId);
      const ownerNodeNum = manager?.getLocalNodeInfo()?.nodeNum ?? 0;

      // A virtual-only entry, or a source that cannot broadcast, sends nothing.
      const willSend = !virtual && canBroadcast(manager, 'broadcastWaypoint');
      if (willSend && !(await takeDeviceBudget(req, res))) return;

      const persisted = await waypointService.createLocal(
        sourceId,
        ownerNodeNum,
        {
          latitude: lat,
          longitude: lon,
          name,
          description,
          icon,
          expireAt,
          lockedTo,
          channel,
          rebroadcastIntervalS,
          hopLimit,
          geofence,
        },
        { virtual },
      );

      // Broadcast unless this is a virtual-only entry.
      const sent = willSend
        ? await broadcastAndStamp(manager as unknown as WaypointSender, sourceId, persisted, 'new')
        : persisted;

      res.status(201).json({ success: true, data: sent });
    } catch (error) {
      logger.error('Error creating waypoint:', error);
      res.status(500).json({ error: 'Failed to create waypoint' });
    }
  },
);

// PATCH /api/sources/:id/waypoints/:waypointId
router.patch(
  '/:waypointId',
  requirePermission('waypoints', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = getSourceId(req);
      if (!sourceId) return badRequest(res, 'sourceId is required');

      const waypointId = Number(req.params.waypointId);
      if (!Number.isFinite(waypointId)) return badRequest(res, 'invalid waypointId');

      const source = await databaseService.sources.getSource(sourceId);
      if (!source) return res.status(404).json({ error: 'Source not found' });

      const manager = sourceManagerRegistry.getManager(sourceId);
      const callerNodeNum = manager?.getLocalNodeInfo()?.nodeNum ?? 0;

      const body = req.body ?? {};
      const fields: any = {};
      if (body.lat !== undefined || body.latitude !== undefined) {
        fields.latitude = Number(body.lat ?? body.latitude);
      }
      if (body.lon !== undefined || body.longitude !== undefined) {
        fields.longitude = Number(body.lon ?? body.longitude);
      }
      if (body.name !== undefined) fields.name = String(body.name);
      if (body.description !== undefined) fields.description = String(body.description);
      if (body.icon !== undefined) fields.icon = body.icon;
      if (body.expire !== undefined) {
        fields.expireAt = body.expire === null ? null : Number(body.expire);
      }
      if (body.locked_to !== undefined) {
        fields.lockedTo = body.locked_to === null ? null : Number(body.locked_to);
      }
      // #4795: the "Virtual — do not broadcast" flag was settable only at
      // create time; PATCH silently dropped it, so the checkbox never persisted
      // on edit. Mirror the POST handler's Boolean coercion.
      if (body.virtual !== undefined) {
        fields.isVirtual = Boolean(body.virtual);
      }
      if (body.channel !== undefined) {
        const parsed = parseChannel(body.channel);
        if (parsed && typeof parsed === 'object' && 'error' in parsed) {
          return badRequest(res, parsed.error);
        }
        // An explicit null/'' clears the choice back to the slot-0 default.
        fields.channel = (parsed as number | undefined) ?? 0;
      }
      if (body.rebroadcast_interval_s !== undefined) {
        const parsed = parseRebroadcastIntervalS(body.rebroadcast_interval_s);
        if (parsed && typeof parsed === 'object' && 'error' in parsed) {
          return badRequest(res, parsed.error);
        }
        fields.rebroadcastIntervalS = parsed as number | null;
      }
      const parsedHopLimit = parseHopLimitBody(body);
      if (parsedHopLimit && typeof parsedHopLimit === 'object') {
        return fail(res, 400, 'INVALID_HOP_LIMIT', parsedHopLimit.error);
      }
      if (parsedHopLimit !== undefined) {
        fields.hopLimit = parsedHopLimit;
      }
      const geofence = parseGeofenceBody(body);
      if ('error' in geofence) return fail(res, 400, 'INVALID_GEOFENCE', geofence.error);
      if (Object.keys(geofence).length > 0) fields.geofence = geofence;

      const existing = await databaseService.waypoints.getAsync(sourceId, waypointId);
      if (!existing) return res.status(404).json({ error: `waypoint ${waypointId} not found in source ${sourceId}` });
      const locked = lockedMessage(existing, waypointId, callerNodeNum);
      if (locked) return res.status(403).json({ error: locked, code: 'LOCKED' });
      // The edit sends unless the waypoint stays (or becomes) virtual.
      const staysVirtual = fields.isVirtual ?? existing.isVirtual;
      const willSend = !staysVirtual && canBroadcast(manager, 'broadcastWaypoint');
      if (willSend && !(await takeDeviceBudget(req, res))) return;

      let persisted;
      try {
        persisted = await waypointService.update(sourceId, waypointId, callerNodeNum, fields);
      } catch (err: any) {
        if (/locked to/i.test(err?.message ?? '')) {
          return res.status(403).json({ error: err.message, code: 'LOCKED' });
        }
        if (/not found/i.test(err?.message ?? '')) {
          return res.status(404).json({ error: err.message });
        }
        throw err;
      }

      // Only send what the budget was taken for.
      const sent =
        willSend && !persisted.isVirtual
          ? await broadcastAndStamp(manager as unknown as WaypointSender, sourceId, persisted, 'updated')
          : persisted;

      res.json({ success: true, data: sent });
    } catch (error) {
      logger.error('Error updating waypoint:', error);
      res.status(500).json({ error: 'Failed to update waypoint' });
    }
  },
);

// DELETE /api/sources/:id/waypoints/:waypointId
router.delete(
  '/:waypointId',
  requirePermission('waypoints', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = getSourceId(req);
      if (!sourceId) return badRequest(res, 'sourceId is required');

      const waypointId = Number(req.params.waypointId);
      if (!Number.isFinite(waypointId)) return badRequest(res, 'invalid waypointId');

      const source = await databaseService.sources.getSource(sourceId);
      if (!source) return res.status(404).json({ error: 'Source not found' });

      const manager = sourceManagerRegistry.getManager(sourceId);
      const callerNodeNum = manager?.getLocalNodeInfo()?.nodeNum ?? 0;

      const existing = await databaseService.waypoints.getAsync(sourceId, waypointId);
      if (!existing) return res.status(404).json({ error: 'Waypoint not found' });
      const locked = lockedMessage(existing, waypointId, callerNodeNum);
      if (locked) return res.status(403).json({ error: locked, code: 'LOCKED' });

      // Removing a virtual waypoint sends no tombstone, so it costs no budget.
      const willSend = !existing.isVirtual && canBroadcast(manager, 'broadcastWaypointDelete');
      if (willSend && !(await takeDeviceBudget(req, res))) return;

      let removed = false;
      try {
        removed = await waypointService.deleteLocal(sourceId, waypointId, callerNodeNum);
      } catch (err: any) {
        if (/locked to/i.test(err?.message ?? '')) {
          return res.status(403).json({ error: err.message, code: 'LOCKED' });
        }
        throw err;
      }

      if (removed && willSend) {
        try {
          // The tombstone has to go out on the same channel the waypoint lives
          // on, otherwise listeners on that channel never see the delete.
          await (manager as any).broadcastWaypointDelete(waypointId, {
            channel: existing.channel ?? 0,
            hopLimit: existing.hopLimit,
          });
        } catch (err) {
          logger.warn(`Failed to broadcast waypoint delete ${waypointId}:`, err);
        }
      }

      res.json({ success: removed });
    } catch (error) {
      logger.error('Error deleting waypoint:', error);
      res.status(500).json({ error: 'Failed to delete waypoint' });
    }
  },
);

export default router;
