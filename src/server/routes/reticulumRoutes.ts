/**
 * Reticulum API Routes (#3960 Phase 1a WP6)
 *
 * RESTful endpoints for Reticulum destinations/interfaces, mounted at
 * `/api/sources/:id/reticulum` (nested `Router({ mergeParams: true })`,
 * mirroring `meshcoreRoutes.ts`'s pattern). See
 * `docs/internal/dev-notes/RETICULUM_PHASE1A_BUILD_SPEC.md` §3.7.
 *
 * **Guard semantics differ from MeshCore.** A Reticulum source's manager is
 * REMOVED from the registry on disconnect (build spec §3.6/§7 risk 2) — that
 * is intentional, unlike MeshCore's keep-registered behavior. So the guard
 * below MUST NOT 404 when no manager is registered: it resolves the manager
 * into `res.locals.reticulumManager` (or leaves it `undefined`) and lets
 * every handler fall back to serving from the DB. Only `GET /status`
 * actually reads `res.locals.reticulumManager`; every other handler ignores
 * it entirely and reads straight from `databaseService.reticulum` /
 * `databaseService.telemetry`, so persisted rows keep serving indefinitely
 * after a disconnect.
 *
 * Authentication: `GET /status` uses `optionalAuth()` only (mirrors
 * MeshCore's status endpoint — low-sensitivity connection state, and the
 * generic `/api/sources/:id/status` route follows the same pattern). Every
 * other endpoint uses `requirePermission('nodes', 'read'|'write',
 * { sourceIdFrom: 'params.id' })`.
 *
 * **Resource choice (post-review correction).** The build spec (§3.7)
 * originally called for the `'sources'` resource, but that is a GLOBAL
 * resource (absent from `SOURCEY_RESOURCES`, `src/types/permission.ts`) —
 * `checkPermissionAsync` ignores the resolved `sourceId` for a global
 * resource's authorization decision, so a grant on one source would have
 * authorized every source (a real per-source access-control gap, since
 * CLAUDE.md's multi-source rules require permissions to be per-source).
 * `'nodes'` IS a sourcey resource, matching the precedent set by the other
 * new per-source route families: `atakRoutes.ts` uses `'nodes'` for its
 * per-source contact/node-list reads, and Reticulum destinations are the
 * direct analog (a per-source list of discovered network entities) — so
 * `'nodes'` is reused here rather than introducing a dedicated resource.
 * `sourceIdFrom: 'params.id'` now genuinely scopes access: a `nodes:read`
 * grant on source A does NOT authorize source B.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { optionalAuth, requireAuth, requirePermission } from '../auth/authMiddleware.js';
import { requireAnonymousSendAllowed } from '../utils/anonymousSendGate.js';
import { messageLimiter } from '../middleware/rateLimiters.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { isReticulumManager } from '../sourceManagerTypes.js';
import type { ReticulumManager, SendReticulumMessageParams } from '../reticulumManager.js';
import { loadReticulumLastAnnounceAt, RETICULUM_ANNOUNCE_COOLDOWN_MS } from '../reticulumManager.js';
import {
  announceIntervalHoursFromConfig,
  normalizeReticulumDisplayName,
  reticulumConfigFromSource,
  RETICULUM_DISPLAY_NAME_MAX_CHARS,
} from '../reticulumConfig.js';
import { RETICULUM_ANNOUNCE_HOURS } from '../utils/schedulerInterval.js';
import { ReticulumBridgeError } from '../reticulumBridgeClient.js';
import {
  reticulumInterfaceNodeId,
  RETICULUM_IFACE_RX_RATE,
  RETICULUM_IFACE_TX_RATE,
} from '../services/reticulumTelemetry.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { ok, fail } from '../utils/apiResponse.js';
import type { ListDestinationsOptions } from '../../db/repositories/reticulum.js';
import { sanitizeReticulumName } from '../../utils/reticulumName.js';
import { reticulumBlocklist } from '../services/reticulumBlocklist.js';
import { FAILURE_CODE, type LxmfMethod } from '../reticulumProtocol.js';

/**
 * Rows stored before #6732 can hold a name decoded from binary announce data;
 * clean it on read so the table and map fall back to the hash instead.
 */
function withCleanName<T extends { displayName: string | null }>(row: T): T {
  const displayName = sanitizeReticulumName(row.displayName);
  return displayName === row.displayName ? row : { ...row, displayName };
}

/** Default lookback window for `GET /interfaces/:name/history` when `since` is omitted. */
const DEFAULT_HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Valid `POST /messages` `method` values — mirrors `LxmfMethod` (reticulumProtocol.ts). */
const VALID_LXMF_METHODS: ReadonlySet<string> = new Set<LxmfMethod>([
  'opportunistic',
  'direct',
  'propagated',
  'paper',
]);

/**
 * True when a `send_lxmf` failure means the bridge has no identity/path for
 * the destination (#6710). `send_lxmf` in the bridge's rns_manager.py sends
 * one path request, waits up to `LXMF_PATH_WAIT_TIMEOUT_S`, then raises
 * `ValueError("no known path/identity for destination …")`, which reaches us
 * as an `LXMF_COMMAND_FAILED` error frame carrying that text.
 */
function isUnknownDestinationError(err: unknown): boolean {
  return err instanceof ReticulumBridgeError
    && err.code === FAILURE_CODE.LXMF_COMMAND_FAILED
    && /no known path\/identity/i.test(err.message);
}

const router = Router({ mergeParams: true });

/**
 * Router-level guard: resolves the Reticulum manager for `:id` into
 * `res.locals.reticulumManager`, narrowed by `isReticulumManager`. Unlike
 * `meshcoreRouteGuard`, this NEVER 404s on a missing manager — it sets
 * `res.locals.reticulumManager = undefined` and calls `next()` so read
 * handlers can serve from the DB. Only a missing `:id` route param (which
 * should not happen given the mount point, but is defensive) is rejected.
 */
function reticulumRouteGuard(req: Request, res: Response, next: NextFunction) {
  const sourceId = (req.params as { id?: string }).id;
  if (!sourceId) {
    return fail(res, 404, 'MISSING_SOURCE_ID', 'Reticulum routes must be mounted under /api/sources/:id/reticulum');
  }
  const mgr = sourceManagerRegistry.getManager(sourceId);
  res.locals.reticulumManager = mgr && isReticulumManager(mgr) ? mgr : undefined;
  next();
}

router.use(reticulumRouteGuard);

/**
 * GET /status
 * Connectivity + inventory snapshot. `connected:false` (and no `mode`) when
 * no manager is registered for this source — a disconnected Reticulum
 * source still answers this route, it just reports itself as disconnected.
 * `rnsVersion`/`bridgeVersion` (#3960 Phase 1b WP-B) come from the manager's
 * cached `welcome`/`status` handshake fields: omitted when no manager is
 * registered, `null` when a manager is registered but hasn't completed its
 * handshake yet.
 */
router.get('/status', optionalAuth(), async (req: Request, res: Response) => {
  const sourceId = (req.params as { id: string }).id;
  try {
    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    const connected = manager ? manager.isConnected() : false;

    // 'own' added in Phase 3 WP1 (#3960, reticulumProtocol.ts's ReticulumMode).
    // Own-mode radio/device-info state is NOT surfaced here — that's the
    // dedicated GET /radio-config and GET /device-info routes below (WP4);
    // this endpoint only reports which mode the source is configured for.
    let mode: 'attach' | 'tcp_peer' | 'own' | undefined;
    try {
      const source = await databaseService.sources.getSource(sourceId);
      if (source) {
        const cfg = reticulumConfigFromSource(source);
        if (cfg) mode = cfg.mode;
      }
    } catch (err) {
      // Non-fatal — status still reports connected/counts without a mode.
      logger.debug(`[Reticulum:${sourceId}] status: failed to resolve source config: ${
        err instanceof Error ? err.message : String(err)
      }`);
    }

    const [destinationCount, interfaceCount] = await Promise.all([
      databaseService.reticulum.countDestinations(sourceId),
      databaseService.reticulum.countInterfaces(sourceId),
    ]);

    // WP-B: bridge/RNS versions cached by the manager from the welcome/status
    // handshake. undefined (dropped from the JSON body) when no manager is
    // registered; null when a manager is registered but hasn't connected yet.
    const rnsVersion = manager ? manager.getRnsVersion() : undefined;
    const bridgeVersion = manager ? manager.getBridgeVersion() : undefined;

    return ok(res, {
      connected,
      mode,
      interfaceCount,
      destinationCount,
      rnsVersion,
      bridgeVersion,
    });
  } catch (err) {
    logger.error(`[Reticulum:${sourceId}] Error building status: ${err instanceof Error ? err.message : String(err)}`);
    return fail(res, 500, 'RETICULUM_STATUS_FAILED', 'Failed to get Reticulum status');
  }
});

/**
 * GET /destinations
 * List destinations for this source. Optional query filters: `favorite`
 * ("true" to restrict to favorites), `appName`, `limit`. Every row already
 * carries the migration-144 position columns (`latitude`/`longitude`/
 * `altitude`/`speed`/`bearing`/`accuracy`/`positionUpdatedAt`, #3960 Phase 3
 * WP3/WP4) — `listDestinations` selects the full row, so no separate
 * position-only route is needed for the map to consume them.
 *
 * `positioned=true` narrows the result to destinations that currently carry
 * a position sample (non-null lat/lon), newest-position-first — a lighter
 * read for a map view than filtering the full unpositioned list client-side
 * (`ReticulumRepository.getDestinationsWithPosition`, build spec §4).
 */
router.get(
  '/destinations',
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    try {
      if (req.query.positioned === 'true') {
        const rows = await databaseService.reticulum.getDestinationsWithPosition(sourceId);
        return ok(res, rows.map(withCleanName));
      }

      const opts: ListDestinationsOptions = {};
      if (req.query.favorite === 'true') opts.favoriteOnly = true;
      if (typeof req.query.appName === 'string' && req.query.appName.length > 0) {
        opts.appName = req.query.appName;
      }
      if (typeof req.query.limit === 'string') {
        const n = parseInt(req.query.limit, 10);
        if (Number.isFinite(n) && n > 0) opts.limit = n;
      }
      const rows = await databaseService.reticulum.listDestinations(sourceId, opts);
      return ok(res, rows.map(withCleanName));
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error listing destinations: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_DESTINATIONS_LIST_FAILED', 'Failed to list Reticulum destinations');
    }
  },
);

/**
 * GET /destinations/:hash
 */
router.get(
  '/destinations/:hash',
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const hash = req.params.hash;
    try {
      const row = await databaseService.reticulum.getDestination(sourceId, hash);
      if (!row) {
        return fail(res, 404, 'DESTINATION_NOT_FOUND', `No Reticulum destination ${hash} for source ${sourceId}`);
      }
      return ok(res, withCleanName(row));
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error getting destination ${hash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_DESTINATION_GET_FAILED', 'Failed to get Reticulum destination');
    }
  },
);

/**
 * POST /destinations/:hash/favorite
 * Body: `{ favorite: boolean }`.
 */
router.post(
  '/destinations/:hash/favorite',
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const hash = req.params.hash;
    const { favorite } = (req.body ?? {}) as { favorite?: unknown };
    if (typeof favorite !== 'boolean') {
      return fail(res, 400, 'INVALID_FAVORITE', 'body.favorite must be a boolean');
    }
    try {
      const existing = await databaseService.reticulum.getDestination(sourceId, hash);
      if (!existing) {
        return fail(res, 404, 'DESTINATION_NOT_FOUND', `No Reticulum destination ${hash} for source ${sourceId}`);
      }
      await databaseService.reticulum.setDestinationFavorite(sourceId, hash, favorite);
      return ok(res, { destinationHash: hash, isFavorite: favorite });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error setting favorite for ${hash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_DESTINATION_FAVORITE_FAILED', 'Failed to set Reticulum destination favorite');
    }
  },
);

/**
 * GET /interfaces
 */
router.get(
  '/interfaces',
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    try {
      const rows = await databaseService.reticulum.listInterfaces(sourceId);
      return ok(res, rows);
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error listing interfaces: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_INTERFACES_LIST_FAILED', 'Failed to list Reticulum interfaces');
    }
  },
);

/**
 * GET /interfaces/:name/history
 * Throughput series (tx/rx rate samples) for one interface, read from the
 * shared `telemetry` table via the synthetic `rns:iface:<name>` nodeId
 * (see `reticulumTelemetry.ts`). Optional query params: `since` (epoch ms,
 * defaults to a 24h lookback), `limit`.
 */
router.get(
  '/interfaces/:name/history',
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const name = req.params.name;
    try {
      const iface = await databaseService.reticulum.getInterface(sourceId, name);
      if (!iface) {
        return fail(res, 404, 'INTERFACE_NOT_FOUND', `No Reticulum interface ${name} for source ${sourceId}`);
      }

      const sinceParam = typeof req.query.since === 'string' ? parseInt(req.query.since, 10) : NaN;
      const since = Number.isFinite(sinceParam) ? sinceParam : Date.now() - DEFAULT_HISTORY_WINDOW_MS;

      const limitParam = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : undefined;

      const nodeId = reticulumInterfaceNodeId(name);
      const samples = await databaseService.telemetry.getSignalTrendSamples(
        nodeId,
        [RETICULUM_IFACE_TX_RATE, RETICULUM_IFACE_RX_RATE],
        since,
        sourceId,
        limit,
      );

      return ok(res, { interfaceName: name, since, samples });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error getting interface history for ${name}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_INTERFACE_HISTORY_FAILED', 'Failed to get Reticulum interface history');
    }
  },
);

// ==========================================================================
// Path table + fleet monitoring: probe / remote status (#3960 Phase 4 WP3,
// build spec §3.4/§3.6)
//
// Resource: 'nodes' (sourcey — same as destinations/interfaces above; the
// path table and remote-fleet targets are the same category of per-source
// network-topology data as those). GET /paths reads straight from the DB
// (poll-populated by ReticulumManager's path_table handler) and tolerates
// an absent manager, same as the destinations/interfaces read routes above.
// POST /paths/probe and GET /remote-status/:hash need a live bridge
// connection — 409 SOURCE_NOT_CONNECTED otherwise, same convention as the
// LXMF write routes below. NEITHER is own-mode gated (build spec §2.B/
// §2.C: valid in own/attach/tcp_peer alike, unlike the radio-config family
// above) — a clean `ok: false` bridge result (no path / no proof / no link
// within timeoutS) is a normal 200, not an error; only a transport/typed
// bridge failure maps to a non-2xx response.
// ==========================================================================

/** Reticulum destination hashes are arbitrary-length lowercase hex on the wire (`bytes.fromhex` on the bridge side, build spec §2.B) — validate hex-ness only, not a fixed length. */
const HEX_HASH_RE = /^[0-9a-fA-F]+$/;

/** Upper bound for a caller-supplied `timeoutS` (build spec §3.6 "bounded timeout") — well above the bridge's own defaults (probe 12s, remote status 15s, rns_manager.py). */
const MAX_TIMEOUT_S = 120;

function validateDestinationHashParam(raw: unknown): { hash: string } | { error: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { error: 'destinationHash must be a non-empty string' };
  }
  const trimmed = raw.trim();
  if (trimmed.length % 2 !== 0 || !HEX_HASH_RE.test(trimmed)) {
    return { error: 'destinationHash must be a hex-encoded string with an even number of digits' };
  }
  return { hash: trimmed.toLowerCase() };
}

function validateTimeoutSParam(raw: unknown): { timeoutS?: number } | { error: string } {
  if (raw === undefined) return { timeoutS: undefined };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > MAX_TIMEOUT_S) {
    return { error: `timeoutS must be a number between 0 (exclusive) and ${MAX_TIMEOUT_S}` };
  }
  return { timeoutS: raw };
}

/**
 * Map a caught error from a probe/remote-status bridge call to a response.
 * A typed `ReticulumBridgeError` with a wire `FailureCode` surfaces that
 * code verbatim: 403 for `REMOTE_MANAGEMENT_DENIED` (build spec §2.C — the
 * target established a link, proving it's alive and reachable, but denied
 * our /status and /path requests), 502 for anything else
 * (`PROBE_FAILED`/`REMOTE_STATUS_FAILED` — a generic upstream bridge/RNS
 * failure). Anything else is a generic 500.
 */
function respondFleetError(
  res: Response,
  err: unknown,
  sourceId: string,
  logLabel: string,
  fallbackCode: string,
  fallbackMessage: string,
): void {
  if (err instanceof ReticulumBridgeError && err.code) {
    const status = err.code === FAILURE_CODE.REMOTE_MANAGEMENT_DENIED ? 403 : 502;
    fail(res, status, err.code, err.message ?? `Reticulum ${logLabel} request failed (${err.code})`);
    return;
  }
  logger.error(`[Reticulum:${sourceId}] Error in ${logLabel}: ${err instanceof Error ? err.message : String(err)}`);
  fail(res, 500, fallbackCode, fallbackMessage);
}

/**
 * GET /paths
 * Path-table snapshot for this source, ordered by hops then destinationHash
 * (nearest-first, `ReticulumRepository.listPaths`). Serves from the DB
 * (poll-populated by the bridge's `path_table` event via
 * `ReticulumManager.handlePathTable`) — does NOT round-trip the bridge, so
 * this keeps answering with the last-known snapshot even when disconnected.
 */
router.get(
  '/paths',
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    try {
      const paths = await databaseService.reticulum.listPaths(sourceId);
      return ok(res, paths);
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error listing paths: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_PATHS_LIST_FAILED', 'Failed to list Reticulum paths');
    }
  },
);

/**
 * POST /paths/probe
 * Body: `{ destinationHash: string, timeoutS?: number }`. rnprobe-style
 * on-demand reachability check (`probe`) — NOT own-mode gated. 409
 * SOURCE_NOT_CONNECTED when this source has no registered manager (no live
 * bridge to ask).
 */
router.post(
  '/paths/probe',
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const body = (req.body ?? {}) as { destinationHash?: unknown; timeoutS?: unknown };

    const hashResult = validateDestinationHashParam(body.destinationHash);
    if ('error' in hashResult) {
      return fail(res, 400, 'INVALID_DESTINATION_HASH', hashResult.error);
    }
    const timeoutResult = validateTimeoutSParam(body.timeoutS);
    if ('error' in timeoutResult) {
      return fail(res, 400, 'INVALID_TIMEOUT', timeoutResult.error);
    }

    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'SOURCE_NOT_CONNECTED', `Reticulum source ${sourceId} has no active connection`);
    }

    try {
      const result = await manager.probe(hashResult.hash, timeoutResult.timeoutS);
      return ok(res, result);
    } catch (err) {
      return respondFleetError(res, err, sourceId, 'probe', 'RETICULUM_PROBE_FAILED', 'Failed to probe Reticulum destination');
    }
  },
);

/**
 * GET /remote-status/:hash
 * Remote Transport Node /status + /path query (`get_remote_status`) — the
 * fleet-monitoring surface (build spec §3.6/§0 R2: on-demand only, no
 * persistence). NOT own-mode gated. 409 SOURCE_NOT_CONNECTED when this
 * source has no registered manager. Optional `?timeoutS=` query param.
 */
router.get(
  '/remote-status/:hash',
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const hashResult = validateDestinationHashParam((req.params as { hash?: string }).hash);
    if ('error' in hashResult) {
      return fail(res, 400, 'INVALID_DESTINATION_HASH', hashResult.error);
    }
    const rawTimeout = req.query.timeoutS;
    const timeoutResult = validateTimeoutSParam(
      typeof rawTimeout === 'string' && rawTimeout.length > 0 ? Number(rawTimeout) : undefined,
    );
    if ('error' in timeoutResult) {
      return fail(res, 400, 'INVALID_TIMEOUT', timeoutResult.error);
    }

    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'SOURCE_NOT_CONNECTED', `Reticulum source ${sourceId} has no active connection`);
    }

    try {
      const result = await manager.getRemoteStatus(hashResult.hash, timeoutResult.timeoutS);
      return ok(res, result);
    } catch (err) {
      return respondFleetError(
        res,
        err,
        sourceId,
        'get remote status',
        'RETICULUM_REMOTE_STATUS_FAILED',
        'Failed to query Reticulum remote status',
      );
    }
  },
);

// ==========================================================================
// Own-mode RNode radio config / device info (#3960 Phase 3 WP1/WP4)
//
// Resource: 'configuration' (sourcey — same resource MeshCore's own
// hardware-config routes use). Both routes need a LIVE bridge connection
// (there is nothing to read/patch from the DB — R2's deviceInfoJson column
// is a loose, read-only convention, not populated by these routes): a
// missing manager is reported the same way as attach/tcp_peer mode,
// OWN_MODE_REQUIRED, since neither case has a radio to talk to.
// ==========================================================================

/** RNode's admissible LoRa bandwidth values (matches RNS's own RNodeInterface validation). */
const VALID_RADIO_BANDWIDTHS: ReadonlySet<number> = new Set([
  7800, 10400, 15600, 20800, 31250, 41700, 62500, 125000, 250000, 500000,
]);

/** Fields accepted by `PUT /radio-config` (subset of `RadioConfigMessage`, all optional — partial patch). */
interface RadioConfigPatch {
  frequency?: number;
  bandwidth?: number;
  spreadingFactor?: number;
  codingRate?: number;
  txPower?: number;
  stAlock?: number;
  ltAlock?: number;
  radioState?: boolean;
}

/**
 * Validate `PUT /radio-config`'s body into a typed partial patch, or return
 * an error message. Ranges mirror RNS's own `RNodeInterface` validation
 * (frequency 137-1020MHz, the fixed LoRa bandwidth list, SF 5-12, CR 5-8,
 * airtime locks 0-100%) — rejecting an out-of-range value here, before ever
 * reaching the bridge, avoids round-tripping a value the RNode firmware
 * would silently clamp or reject.
 */
function validateRadioConfigPatch(body: Record<string, unknown>): { patch: RadioConfigPatch } | { error: string } {
  const patch: RadioConfigPatch = {};

  if (body.frequency !== undefined) {
    const v = body.frequency;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 137_000_000 || v > 1_020_000_000) {
      return { error: 'frequency must be a number between 137000000 and 1020000000 (Hz)' };
    }
    patch.frequency = v;
  }
  if (body.bandwidth !== undefined) {
    const v = body.bandwidth;
    if (typeof v !== 'number' || !VALID_RADIO_BANDWIDTHS.has(v)) {
      return { error: `bandwidth must be one of: ${Array.from(VALID_RADIO_BANDWIDTHS).join(', ')} (Hz)` };
    }
    patch.bandwidth = v;
  }
  if (body.spreadingFactor !== undefined) {
    const v = body.spreadingFactor;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 5 || v > 12) {
      return { error: 'spreadingFactor must be an integer between 5 and 12' };
    }
    patch.spreadingFactor = v;
  }
  if (body.codingRate !== undefined) {
    const v = body.codingRate;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 5 || v > 8) {
      return { error: 'codingRate must be an integer between 5 and 8' };
    }
    patch.codingRate = v;
  }
  if (body.txPower !== undefined) {
    const v = body.txPower;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 22) {
      return { error: 'txPower must be an integer between 0 and 22 (dBm)' };
    }
    patch.txPower = v;
  }
  if (body.stAlock !== undefined) {
    const v = body.stAlock;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
      return { error: 'stAlock must be a number between 0 and 100 (percent)' };
    }
    patch.stAlock = v;
  }
  if (body.ltAlock !== undefined) {
    const v = body.ltAlock;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
      return { error: 'ltAlock must be a number between 0 and 100 (percent)' };
    }
    patch.ltAlock = v;
  }
  if (body.radioState !== undefined) {
    if (typeof body.radioState !== 'boolean') {
      return { error: 'radioState must be a boolean' };
    }
    patch.radioState = body.radioState;
  }

  if (Object.keys(patch).length === 0) {
    return { error: 'body must include at least one radio-config field to set' };
  }
  return { patch };
}

/**
 * Map a caught error from a radio-config/device-info bridge call to a
 * response: a typed `ReticulumBridgeError` with a wire `FailureCode`
 * surfaces that code verbatim (409 for `OWN_MODE_REQUIRED`, 502 — upstream
 * bridge/radio failure — for anything else, e.g. `RNODE_COMMAND_FAILED`/
 * `RNODE_DEVICE_UNAVAILABLE`); anything else is a generic 500.
 */
function respondRadioError(res: Response, err: unknown, sourceId: string, logLabel: string, fallbackCode: string, fallbackMessage: string): void {
  if (err instanceof ReticulumBridgeError && err.code) {
    const status = err.code === FAILURE_CODE.OWN_MODE_REQUIRED ? 409 : 502;
    fail(res, status, err.code, err.message ?? `Reticulum ${logLabel} request failed (${err.code})`);
    return;
  }
  logger.error(`[Reticulum:${sourceId}] Error in ${logLabel}: ${err instanceof Error ? err.message : String(err)}`);
  fail(res, 500, fallbackCode, fallbackMessage);
}

/**
 * GET /radio-config
 * Live round-trip to the own-mode RNode's current radio config
 * (`get_radio_config`). 409 OWN_MODE_REQUIRED both when no manager is
 * registered for this source (disconnected — there's no live radio to ask)
 * and when a manager IS registered but isn't running in own mode (the
 * bridge itself rejects the command with the same typed code).
 */
router.get(
  '/radio-config',
  requirePermission('configuration', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'OWN_MODE_REQUIRED', `Reticulum source ${sourceId} is not connected in own mode`);
    }
    try {
      const config = await manager.getRadioConfig();
      return ok(res, config);
    } catch (err) {
      return respondRadioError(res, err, sourceId, 'get radio config', 'RETICULUM_RADIO_CONFIG_GET_FAILED', 'Failed to get Reticulum radio config');
    }
  },
);

/**
 * PUT /radio-config
 * Body: a partial `{ frequency?, bandwidth?, spreadingFactor?, codingRate?,
 * txPower?, stAlock?, ltAlock?, radioState? }` patch — omitted fields are
 * left unchanged on the RNode. Validated (range-checked) BEFORE the bridge
 * round-trip; 409 OWN_MODE_REQUIRED under the same conditions as the GET
 * route above.
 */
router.put(
  '/radio-config',
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const validated = validateRadioConfigPatch((req.body ?? {}) as Record<string, unknown>);
    if ('error' in validated) {
      return fail(res, 400, 'INVALID_RADIO_CONFIG', validated.error);
    }

    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'OWN_MODE_REQUIRED', `Reticulum source ${sourceId} is not connected in own mode`);
    }
    try {
      const config = await manager.setRadioConfig(validated.patch);
      return ok(res, config);
    } catch (err) {
      return respondRadioError(res, err, sourceId, 'set radio config', 'RETICULUM_RADIO_CONFIG_SET_FAILED', 'Failed to set Reticulum radio config');
    }
  },
);

/**
 * GET /device-info
 * Live round-trip to the own-mode RNode's device/firmware info
 * (`get_device_info`) — firmware version, MCU/platform, chip temp, CSMA/PHY
 * params. Same OWN_MODE_REQUIRED semantics as `GET /radio-config`.
 */
router.get(
  '/device-info',
  requirePermission('configuration', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'OWN_MODE_REQUIRED', `Reticulum source ${sourceId} is not connected in own mode`);
    }
    try {
      const info = await manager.getDeviceInfo();
      return ok(res, info);
    } catch (err) {
      return respondRadioError(res, err, sourceId, 'get device info', 'RETICULUM_DEVICE_INFO_FAILED', 'Failed to get Reticulum device info');
    }
  },
);

// ==========================================================================
// LXMF messages/propagation/identity (#3960 Phase 2 WP4)
//
// Resource: 'messages' (sourcey — see build spec §0 R2, unlike the
// destinations/interfaces routes above which reuse 'nodes'). Read routes
// (GET /messages*, GET /threads/:threadHash) serve straight from the DB and
// tolerate an absent manager, same as the Phase 1a read routes. Write routes
// (POST/PUT) need a live bridge connection and 409 SOURCE_NOT_CONNECTED when
// `res.locals.reticulumManager` is undefined.
// ==========================================================================

/**
 * GET /messages
 * Conversations list (latest message per peer), newest-first. Uses this
 * source's own LXMF destination hash — when a manager is registered and has
 * cached one (`getOwnAddresses()`) — to disambiguate which side of each row
 * is "the peer"; falls back to state-based inference (see
 * `ReticulumRepository.listConversations`'s doc) when no manager/hash is
 * available, e.g. a disconnected source still serving persisted rows.
 */
router.get(
  '/messages',
  requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    try {
      const manager = res.locals.reticulumManager as ReticulumManager | undefined;
      const selfHash = manager?.getOwnAddresses()[0];
      const rows = await databaseService.reticulum.listConversations(sourceId, selfHash);
      return ok(res, rows);
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error listing conversations: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_MESSAGES_LIST_FAILED', 'Failed to list Reticulum conversations');
    }
  },
);

/**
 * GET /messages/:peerHash
 * One conversation's messages, newest-first. Optional query params: `before`
 * (ms-epoch cursor, strictly-older pagination), `limit` (default 50, set by
 * the repository).
 */
router.get(
  '/messages/:peerHash',
  requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const peerHash = req.params.peerHash;
    try {
      const opts: { before?: number; limit?: number } = {};
      if (typeof req.query.before === 'string') {
        const n = parseInt(req.query.before, 10);
        if (Number.isFinite(n)) opts.before = n;
      }
      if (typeof req.query.limit === 'string') {
        const n = parseInt(req.query.limit, 10);
        if (Number.isFinite(n) && n > 0) opts.limit = n;
      }
      const rows = await databaseService.reticulum.listMessages(sourceId, peerHash, opts);
      return ok(res, rows);
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error listing messages for ${peerHash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_MESSAGES_GET_FAILED', 'Failed to get Reticulum conversation');
    }
  },
);

/** Write an audit row for a conversation action. Never fails the request. */
function auditReticulumEvent(req: Request, action: string, details: Record<string, unknown>): void {
  // API-token callers have no session; fall back to the authenticated user.
  const userId = req.session?.userId ?? (req as Request & { user?: { id?: number } }).user?.id ?? null;
  const ip = req.ip || req.socket?.remoteAddress || null;
  databaseService
    .auditLogAsync(userId, action, 'messages', JSON.stringify(details), ip)
    .catch((err) => logger.error('[API] audit write failed:', err));
}

/**
 * DELETE /messages/:peerHash
 * Permanently delete one conversation's message history (#6741). Database
 * only: works without a live bridge and sends nothing over RNS/LXMF. Uses the
 * manager's own address, when known, to pick exactly the rows
 * `GET /messages` groups under this peer.
 */
router.delete(
  '/messages/:peerHash',
  requireAuth(),
  requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const hashResult = validateDestinationHashParam(req.params.peerHash);
    if ('error' in hashResult) {
      return fail(res, 400, 'INVALID_PEER_HASH', hashResult.error);
    }
    const peerHash = hashResult.hash;
    try {
      const manager = res.locals.reticulumManager as ReticulumManager | undefined;
      const selfHash = manager?.getOwnAddresses()[0];
      const deletedCount = await databaseService.reticulum.deleteConversation(sourceId, peerHash, selfHash);
      auditReticulumEvent(req, 'reticulum_conversation_deleted', { sourceId, peerHash, deletedCount });
      return ok(res, { peerHash, deletedCount });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error deleting conversation ${peerHash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_CONVERSATION_DELETE_FAILED', 'Failed to delete Reticulum conversation');
    }
  },
);

/**
 * POST /conversations/:peerHash/hide
 * Remove a conversation from this source's list without deleting its
 * messages (#6741). Applies to every user of the source. A new inbound or
 * outbound message brings it back. Database only.
 */
router.post(
  '/conversations/:peerHash/hide',
  requireAuth(),
  requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const hashResult = validateDestinationHashParam(req.params.peerHash);
    if ('error' in hashResult) {
      return fail(res, 400, 'INVALID_PEER_HASH', hashResult.error);
    }
    const peerHash = hashResult.hash;
    try {
      await databaseService.reticulum.hideConversation(sourceId, peerHash);
      auditReticulumEvent(req, 'reticulum_conversation_hidden', { sourceId, peerHash });
      return ok(res, { peerHash, hidden: true });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error hiding conversation ${peerHash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_CONVERSATION_HIDE_FAILED', 'Failed to hide Reticulum conversation');
    }
  },
);

// ==========================================================================
// Blocked destinations (#6743)
//
// A per-source list shared by every user. Inbound LXMF messages from a
// blocked hash are dropped at ingest (see `reticulumBlocklist`). Database
// only: works without a live bridge and sends nothing over RNS/LXMF.
// ==========================================================================

/** Longest note kept with a block. */
const MAX_BLOCK_NOTE_LENGTH = 200;

/**
 * GET /blocked
 * Blocked destinations for this source, newest first.
 */
router.get(
  '/blocked',
  requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    try {
      const rows = await reticulumBlocklist.list(sourceId);
      // Who blocked is kept for the audit trail, not shown to viewers.
      return ok(res, rows.map(({ destinationHash, blockedAt, note }) => ({ destinationHash, blockedAt, note })));
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error listing blocked destinations: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_BLOCKED_LIST_FAILED', 'Failed to list blocked Reticulum destinations');
    }
  },
);

/**
 * POST /blocked/:hash
 * Block a destination. Idempotent: blocking it again keeps the first row and
 * answers 200 with `alreadyBlocked: true`. Optional body `{ note }`.
 */
router.post(
  '/blocked/:hash',
  requireAuth(),
  requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const hashResult = validateDestinationHashParam(req.params.hash);
    if ('error' in hashResult) {
      return fail(res, 400, 'INVALID_DESTINATION_HASH', hashResult.error);
    }
    const destinationHash = hashResult.hash;
    const rawNote = (req.body as { note?: unknown } | undefined)?.note;
    if (rawNote !== undefined && rawNote !== null && typeof rawNote !== 'string') {
      return fail(res, 400, 'INVALID_NOTE', 'note must be a string');
    }
    const note = typeof rawNote === 'string' && rawNote.trim().length > 0
      ? rawNote.trim().slice(0, MAX_BLOCK_NOTE_LENGTH)
      : null;
    const blockedBy = req.session?.userId ?? (req as Request & { user?: { id?: number } }).user?.id ?? null;
    try {
      const added = await reticulumBlocklist.block(sourceId, destinationHash, { blockedBy, note });
      if (added) {
        auditReticulumEvent(req, 'reticulum_destination_blocked', { sourceId, destinationHash });
      }
      return ok(res, { destinationHash, blocked: true, alreadyBlocked: !added });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error blocking destination ${destinationHash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_BLOCK_FAILED', 'Failed to block Reticulum destination');
    }
  },
);

/**
 * DELETE /blocked/:hash
 * Unblock a destination. Unblocking a hash that is not blocked answers 200
 * with `wasBlocked: false`.
 */
router.delete(
  '/blocked/:hash',
  requireAuth(),
  requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const hashResult = validateDestinationHashParam(req.params.hash);
    if ('error' in hashResult) {
      return fail(res, 400, 'INVALID_DESTINATION_HASH', hashResult.error);
    }
    const destinationHash = hashResult.hash;
    try {
      const removed = await reticulumBlocklist.unblock(sourceId, destinationHash);
      if (removed) {
        auditReticulumEvent(req, 'reticulum_destination_unblocked', { sourceId, destinationHash });
      }
      return ok(res, { destinationHash, blocked: false, wasBlocked: removed });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error unblocking destination ${destinationHash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_UNBLOCK_FAILED', 'Failed to unblock Reticulum destination');
    }
  },
);

/**
 * GET /threads/:threadHash
 * A message thread (LXMF `fields.thread` marker), chronological.
 */
router.get(
  '/threads/:threadHash',
  requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const threadHash = req.params.threadHash;
    try {
      const rows = await databaseService.reticulum.listThread(sourceId, threadHash);
      return ok(res, rows);
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error listing thread ${threadHash}: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_THREAD_GET_FAILED', 'Failed to get Reticulum thread');
    }
  },
);

/**
 * POST /messages
 * Send an LXMF message. Body: `{ to, content, title?, fields?, method?, replyToHash? }`.
 * Requires a live manager — 409 SOURCE_NOT_CONNECTED when this source has no
 * registered Reticulum manager (disconnected). Returns the created/optimistic
 * row from `ReticulumManager.sendMessage` (reconciled to its real LXM hash by
 * the time this resolves).
 */
router.post(
  '/messages',
  // Shared send bucket with the Meshtastic/MeshCore send routes: each send
  // to an unknown hash also costs an RNS path request (#6710).
  messageLimiter,
  requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }),
  requireAnonymousSendAllowed(),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const body = (req.body ?? {}) as {
      to?: unknown;
      content?: unknown;
      title?: unknown;
      fields?: unknown;
      method?: unknown;
      replyToHash?: unknown;
    };

    if (typeof body.to !== 'string' || body.to.length === 0) {
      return fail(res, 400, 'INVALID_TO', 'body.to must be a non-empty string');
    }
    if (typeof body.content !== 'string' || body.content.trim().length === 0) {
      return fail(res, 400, 'INVALID_CONTENT', 'body.content must be a non-empty string');
    }
    if (body.title !== undefined && typeof body.title !== 'string') {
      return fail(res, 400, 'INVALID_TITLE', 'body.title must be a string');
    }
    if (
      body.fields !== undefined &&
      (typeof body.fields !== 'object' || body.fields === null || Array.isArray(body.fields))
    ) {
      return fail(res, 400, 'INVALID_FIELDS', 'body.fields must be an object');
    }
    if (body.method !== undefined && (typeof body.method !== 'string' || !VALID_LXMF_METHODS.has(body.method))) {
      return fail(res, 400, 'INVALID_METHOD', `body.method must be one of: ${Array.from(VALID_LXMF_METHODS).join(', ')}`);
    }
    if (body.replyToHash !== undefined && typeof body.replyToHash !== 'string') {
      return fail(res, 400, 'INVALID_REPLY_TO_HASH', 'body.replyToHash must be a string');
    }

    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'SOURCE_NOT_CONNECTED', `Reticulum source ${sourceId} has no active connection`);
    }

    try {
      const params: SendReticulumMessageParams = {
        to: body.to,
        content: body.content,
        title: body.title as string | undefined,
        fields: body.fields as Record<string, unknown> | undefined,
        method: body.method as LxmfMethod | undefined,
        replyToHash: body.replyToHash as string | undefined,
      };
      const row = await manager.sendMessage(params);
      return ok(res, row);
    } catch (err) {
      if (isUnknownDestinationError(err)) {
        // #6710: the bridge has no identity for this hash. It has already
        // sent one RNS path request and waited a few seconds, so the client
        // shows "destination unknown / waiting for path" rather than a
        // generic failure.
        logger.info(`[Reticulum:${sourceId}] Send to unknown destination ${body.to}: no path/identity yet`);
        return fail(
          res,
          409,
          'RETICULUM_DESTINATION_UNKNOWN',
          'Destination unknown: no path or identity yet. A path request was sent; try again once the destination announces.',
        );
      }
      logger.error(`[Reticulum:${sourceId}] Error sending message: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_SEND_FAILED', 'Failed to send Reticulum message');
    }
  },
);

/**
 * POST /propagation/sync
 * Trigger a best-effort propagation-node message pickup (`sync_propagation`).
 */
router.post(
  '/propagation/sync',
  requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }),
  requireAnonymousSendAllowed(),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'SOURCE_NOT_CONNECTED', `Reticulum source ${sourceId} has no active connection`);
    }
    try {
      await manager.syncPropagation();
      return ok(res);
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error syncing propagation: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_PROPAGATION_SYNC_FAILED', 'Failed to sync Reticulum propagation node');
    }
  },
);

/**
 * PUT /propagation/node
 * Body: `{ destHash: string|null }`. `null` is accepted at the type level
 * (matching the build spec's route contract) but currently rejected with a
 * 400 — the bridge (`RNSManager.set_propagation_node`) has no wire-level
 * "clear" operation, it raises on a falsy destination hash. Only a non-empty
 * string destination hash can be applied today.
 */
router.put(
  '/propagation/node',
  requirePermission('messages', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const { destHash } = (req.body ?? {}) as { destHash?: unknown };

    if (destHash !== null && typeof destHash !== 'string') {
      return fail(res, 400, 'INVALID_DEST_HASH', 'body.destHash must be a string or null');
    }
    if (destHash === null || destHash.length === 0) {
      return fail(
        res,
        400,
        'PROPAGATION_NODE_CLEAR_UNSUPPORTED',
        'Clearing the propagation node is not supported — body.destHash must be a non-empty destination hash',
      );
    }

    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return fail(res, 409, 'SOURCE_NOT_CONNECTED', `Reticulum source ${sourceId} has no active connection`);
    }

    try {
      await manager.setPropagationNode(destHash);
      return ok(res, { destinationHash: destHash });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error setting propagation node: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_PROPAGATION_NODE_FAILED', 'Failed to set Reticulum propagation node');
    }
  },
);

/**
 * GET /identity
 * PUBLIC info only (build spec §0 R2/R5): `{ destinationHash, displayName }`.
 * NEVER a private key — there is deliberately no Node route for that (backup
 * = the bridge's `LXMF_STORAGE_DIR` volume, per R5). Degrades gracefully
 * (both fields `null`) rather than erroring when no manager is registered —
 * mirrors `GET /status`'s disconnected-source behavior.
 */
router.get(
  '/identity',
  requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager) {
      return ok(res, { destinationHash: null, displayName: null });
    }
    try {
      const identity = await manager.getIdentity();
      return ok(res, identity);
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error getting identity: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_IDENTITY_FAILED', 'Failed to get Reticulum identity');
    }
  },
);

// ==========================================================================
// LXMF identity settings: display name, Announce now, periodic announce (#6011)
//
// Resource: 'configuration' (sourcey), the same one that gates the rest of
// the Reticulum Configuration page (GET/PUT /radio-config, GET /device-info).
// The display name and interval are stored in the source's `sources.config`
// row (`displayName`, `announceIntervalHours`), so they survive restarts and
// can be saved while the source is disconnected; the manager re-applies the
// name on every connect, before the on-connect announce.
// ==========================================================================

/** Load `:id` and confirm it is a Reticulum source; sends the error response itself and returns null otherwise. */
async function loadReticulumSource(res: Response, sourceId: string) {
  const source = await databaseService.sources.getSource(sourceId);
  if (!source) {
    fail(res, 404, 'SOURCE_NOT_FOUND', `Source ${sourceId} not found`);
    return null;
  }
  if (source.type !== 'reticulum') {
    fail(res, 400, 'NOT_A_RETICULUM_SOURCE', `Source ${sourceId} is not a Reticulum source`);
    return null;
  }
  return source;
}

/** Write one Configuration-page key into the source config (`undefined` removes it). */
async function saveReticulumConfigKey(
  sourceId: string,
  stored: Record<string, unknown> | null | undefined,
  key: 'displayName' | 'announceIntervalHours',
  value: string | number | undefined,
): Promise<void> {
  const next: Record<string, unknown> = { ...(stored ?? {}) };
  if (value === undefined) delete next[key];
  else next[key] = value;
  await databaseService.sources.updateSource(sourceId, { config: next });
}

/**
 * GET /announce-settings
 * Everything the Configuration page's identity section shows: the saved name
 * and interval, this source's LXMF destination hash (cached by the manager,
 * no bridge round-trip; `null` while disconnected), the last announce time
 * and the seconds left on the manual cooldown.
 */
router.get(
  '/announce-settings',
  requirePermission('configuration', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    try {
      const source = await loadReticulumSource(res, sourceId);
      if (!source) return;
      const cfg = (source.config ?? {}) as Record<string, unknown>;
      const name = normalizeReticulumDisplayName(cfg.displayName);
      const manager = res.locals.reticulumManager as ReticulumManager | undefined;
      const connected = manager ? manager.isConnected() : false;
      let lastAnnounceAt: number | null;
      let cooldownRemainingSeconds = 0;
      let nextPeriodicAnnounceAt: number | null = null;
      if (manager) {
        const state = await manager.getAnnounceState();
        lastAnnounceAt = state.lastAnnounceAt;
        cooldownRemainingSeconds = state.cooldownRemainingSeconds;
        nextPeriodicAnnounceAt = state.nextPeriodicAnnounceAt;
      } else {
        lastAnnounceAt = await loadReticulumLastAnnounceAt(sourceId);
        if (lastAnnounceAt !== null) {
          cooldownRemainingSeconds = Math.max(0, Math.ceil((lastAnnounceAt + RETICULUM_ANNOUNCE_COOLDOWN_MS - Date.now()) / 1000));
        }
      }
      return ok(res, {
        connected,
        destinationHash: manager?.getOwnAddresses()[0] ?? null,
        displayName: name.ok ? name.name : null,
        maxDisplayNameLength: RETICULUM_DISPLAY_NAME_MAX_CHARS,
        announceIntervalHours: announceIntervalHoursFromConfig(cfg.announceIntervalHours),
        announceIntervalRange: RETICULUM_ANNOUNCE_HOURS,
        cooldownSeconds: RETICULUM_ANNOUNCE_COOLDOWN_MS / 1000,
        lastAnnounceAt,
        cooldownRemainingSeconds,
        nextPeriodicAnnounceAt,
      });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error reading announce settings: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_ANNOUNCE_SETTINGS_FAILED', 'Failed to read Reticulum announce settings');
    }
  },
);

/**
 * PUT /display-name
 * Body: `{ name: string | null }`. Trimmed; empty or `null` = anonymous; at
 * most RETICULUM_DISPLAY_NAME_MAX_CHARS characters. Saved to the source config
 * whether or not the source is connected; applied to the bridge at once when
 * it is. Does NOT announce: the new name goes out with the next announce
 * (Announce now, the periodic timer, or the next connect).
 */
router.put(
  '/display-name',
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const parsed = normalizeReticulumDisplayName((req.body ?? {}).name);
    if (!parsed.ok) {
      return fail(res, 400, 'INVALID_NAME', parsed.error);
    }
    try {
      const source = await loadReticulumSource(res, sourceId);
      if (!source) return;
      await saveReticulumConfigKey(
        sourceId,
        source.config as Record<string, unknown> | null | undefined,
        'displayName',
        parsed.name ?? undefined,
      );
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error saving display name: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_DISPLAY_NAME_FAILED', 'Failed to save Reticulum display name');
    }

    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    let applied = false;
    if (manager) {
      try {
        applied = await manager.setDisplayName(parsed.name);
      } catch (err) {
        logger.warn(`[Reticulum:${sourceId}] Display name saved but not applied: ${err instanceof Error ? err.message : String(err)}`);
        return fail(
          res,
          502,
          'RETICULUM_DISPLAY_NAME_NOT_APPLIED',
          'Display name saved, but the bridge did not accept it. It will be applied on the next connect.',
          { saved: true },
        );
      }
    }
    return ok(res, { displayName: parsed.name, applied });
  },
);

/**
 * PUT /announce-interval
 * Body: `{ hours: number }`. 0 = periodic announce off (the default); otherwise
 * a whole number of hours in RETICULUM_ANNOUNCE_HOURS (1–24). Saved to the
 * source config; a connected manager re-arms its timer from the persisted
 * last-announce time. Saving never announces and never clears the cooldown.
 */
router.put(
  '/announce-interval',
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const { hours } = (req.body ?? {}) as { hours?: unknown };
    const { min, max } = RETICULUM_ANNOUNCE_HOURS;
    if (
      typeof hours !== 'number' ||
      !Number.isInteger(hours) ||
      (hours !== 0 && (hours < min || hours > max))
    ) {
      return fail(res, 400, 'INVALID_ANNOUNCE_INTERVAL', `hours must be 0 (off) or a whole number from ${min} to ${max}`);
    }
    try {
      const source = await loadReticulumSource(res, sourceId);
      if (!source) return;
      await saveReticulumConfigKey(
        sourceId,
        source.config as Record<string, unknown> | null | undefined,
        'announceIntervalHours',
        hours === 0 ? undefined : hours,
      );
      const manager = res.locals.reticulumManager as ReticulumManager | undefined;
      if (manager) await manager.setAnnounceInterval(hours);
      return ok(res, { announceIntervalHours: hours });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error saving announce interval: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_ANNOUNCE_INTERVAL_FAILED', 'Failed to save Reticulum announce interval');
    }
  },
);

/**
 * POST /announce
 * "Announce now": one LXMF announce of this source's identity. At most one
 * per RETICULUM_ANNOUNCE_COOLDOWN_MS per source, counted from the last
 * announce of any kind (on-connect, manual, periodic) and enforced here, on
 * the server: inside the cooldown it answers 429 with `retryAfterSeconds`
 * (and a Retry-After header). 409 SOURCE_NOT_CONNECTED while disconnected.
 */
router.post(
  '/announce',
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const sourceId = (req.params as { id: string }).id;
    const manager = res.locals.reticulumManager as ReticulumManager | undefined;
    if (!manager || !manager.isConnected()) {
      return fail(res, 409, 'SOURCE_NOT_CONNECTED', `Reticulum source ${sourceId} has no active connection`);
    }
    try {
      const result = await manager.announceNow();
      if (!result.announced) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        return fail(
          res,
          429,
          'ANNOUNCE_COOLDOWN',
          `This source announced less than ${RETICULUM_ANNOUNCE_COOLDOWN_MS / 1000} seconds ago. Try again in ${result.retryAfterSeconds} s.`,
          { retryAfterSeconds: result.retryAfterSeconds },
        );
      }
      return ok(res, { announcedAt: result.announcedAt });
    } catch (err) {
      logger.error(`[Reticulum:${sourceId}] Error announcing: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'RETICULUM_ANNOUNCE_FAILED', 'Failed to send Reticulum announce');
    }
  },
);

export default router;
