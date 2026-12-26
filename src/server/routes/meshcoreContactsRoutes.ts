/**
 * MeshCore API Routes — contacts group
 *
 * Nodes/contacts listing, position history, discovery (node + region),
 * path management (reset/discover/trace/out-path), share/remove/export/
 * import, neighbours (remote query + stored), per-node telemetry-config/
 * poll, and favorite toggle. Extracted verbatim from the former
 * monolithic `meshcoreRoutes.ts` (epic #3962 Task 4.3).
 */

import { Router, Request, Response } from 'express';
import { MeshCoreDiscoverFilter, MeshCoreDeviceType, type MeshCoreDiscoverMode, type MeshCoreManager, type ImportContactTokenResult } from '../meshcoreManager.js';
import { gatherSuggesterInput, suggestPath } from '../services/meshcorePathSuggester.js';
import { parseMeshCoreContactToken } from '../../utils/meshcoreContactToken.js';
import {
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_BETWEEN_REQUESTS_MS,
  getMeshCoreRemoteTelemetryScheduler,
} from '../services/meshcoreRemoteTelemetryScheduler.js';
// The neighbours routes gate against the neighbours scheduler's own limits so
// they stay correct if the two schedulers' constants ever diverge (#4618).
import {
  MAX_INTERVAL_MINUTES as NEIGHBOURS_MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_BETWEEN_REQUESTS_MS as NEIGHBOURS_MIN_INTERVAL_BETWEEN_REQUESTS_MS,
} from '../services/meshcoreNeighboursScheduler.js';
// Likewise the time-sync routes gate against the time-sync scheduler's own
// constants, so the route floor and the scheduler floor can never drift (#4916).
import {
  DEFAULT_INTERVAL_MINUTES as TIME_SYNC_DEFAULT_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES as TIME_SYNC_MIN_INTERVAL_MINUTES,
  MAX_INTERVAL_MINUTES as TIME_SYNC_MAX_INTERVAL_MINUTES,
} from '../services/meshcoreTimeSyncScheduler.js';
import databaseService from '../../services/database.js';
import { NEIGHBOR_SNR_CHART_POINTS, NEIGHBOR_SNR_RETENTION_HOURS, type NeighborSnrLink } from '../../utils/meshcoreNeighborSnr.js';
import { logger } from '../../utils/logger.js';
import { requireAuth, optionalAuth, requirePermission, hasPermission } from '../auth/authMiddleware.js';
import { meshcoreDeviceLimiter } from '../middleware/rateLimiters.js';
import meshcorePositionHistoryService from '../services/meshcorePositionHistoryService.js';
import { isBogusPosition } from '../../utils/nullIsland.js';
import { managerFor, requestUserId, awaitManualMeshTxSlot, respondManualSlotFailure, manualTxOwnerKey, isValidPublicKey, auditMeshcoreEvent, parseHexPathChain, requireMeshcoreTx, failIfTxDisabled, maskContactPositionsForViewOnMap } from './meshcoreRouteShared.js';
import { ok, fail } from '../utils/apiResponse.js';
import {
  DEFAULT_VOLTAGE_DELTA, DEFAULT_TEMPERATURE_DELTA, MIN_VOLTAGE_DELTA, MAX_VOLTAGE_DELTA,
  MIN_TEMPERATURE_DELTA, MAX_TEMPERATURE_DELTA, MAX_SUBSCRIPTIONS_PER_SOURCE, SUBSCRIBABLE_ADV_TYPES,
} from '../../utils/meshcoreTelemetrySubscription.js';
import { getMeshCoreTelemetrySubscriptionService, isSubscriptionActive } from '../services/meshcoreTelemetrySubscriptionService.js';
import type { ManualSlotOutcome } from './meshcoreRouteShared.js';
import { isValidLoginRequestId } from '../services/meshcoreLoginProgress.js';
import { newNodeAlertGate } from '../services/newNodeAlertGate.js';
import {
  getMeshCoreNeighboursFetchRegistry,
  isValidNeighboursRequestId,
} from '../services/meshcoreNeighboursFetchProgress.js';
import { MANUAL_NEIGHBOURS_MAX_PAGES } from '../services/meshcoreNeighboursPaging.js';
import { buildLocalContactRow, withoutLocalFlag, type MeshCoreContactResponse } from './meshcoreLocalContactRow.js';
import { applySignFlipToMeshCoreRows } from '../services/signFlipCorrection.js';
import { extendRequestTimeout } from '../middleware/requestTimeout.js';
import { recordMeshcoreCliHistory, cliRequester, cliErrorOutcome } from '../services/meshcoreCliHistoryService.js';
import { applyMeshCorePositionOverridesForViewer } from '../utils/meshcorePositionOverride.js';
import { attachMeshCoreUptime } from '../utils/meshcoreNodeUptime.js';
import { MESHCORE_TRACE_SOCKET_TIMEOUT_MS } from '../constants/meshcoreFirmwareTimeout.js';
import {
  runTelemetryQueryCascade,
  meshcoreContactHasKnownPath,
  type TelemetryQueryCascadeResult,
} from '../services/meshcoreTelemetryQueryCascade.js';

// A manual poll may first wait up to 180 s for its mesh-TX slot (#6493), so
// the poll/time-sync socket timeouts are that wait + the round trip + 10 s.
// Radio round trips on these routes legitimately run past the 30s default
// socket timeout; extend it per-route so the caller gets the real result
// instead of a dropped-socket 504.
/** Zero-hop ping: one trace, bounded like trace-path (#5588). */
const PING_TIMEOUT_MS = MESHCORE_TRACE_SOCKET_TIMEOUT_MS;
/** Remote neighbours query round trip over RF. */
const NEIGHBOURS_TIMEOUT_MS = 120_000;
/** Remote neighbours poll, scheduler-gated multi-hop round trip. */
const NEIGHBOURS_POLL_TIMEOUT_MS = 310_000;
/** Remote time-sync round trip over RF. */
const TIME_SYNC_TIMEOUT_MS = 310_000;
/** Neighbours request via SendBinaryReq, multi-hop round trip. */
const NEIGHBORS_REQUEST_TIMEOUT_MS = 120_000;
/** Remote telemetry poll round trip over RF. */
const TELEMETRY_POLL_TIMEOUT_MS = 280_000;
/**
 * Telemetry query cascade (#6599): up to 180 s queue wait, then up to 4 tries
 * of at most 45 s each (the `request_telemetry` bridge ceiling), plus 30 s.
 */
const TELEMETRY_QUERY_TIMEOUT_MS = 180_000 + 4 * 45_000 + 30_000;
/** Node discovery (nearby/repeaters/sensors): multi-second scan window. */
const DISCOVER_TIMEOUT_MS = 180_000;
/** Region discovery: multi-second scan window, larger candidate set. */
const REGIONS_DISCOVER_TIMEOUT_MS = 180_000;

/**
 * Bulk "Push to radio" (#5502). Worst case fills ~350 free slots in 7 batches
 * of 50; each batch reads the table twice (~350 x 150 B, ~4.6 s each over
 * 115200-baud serial) and writes 50 contacts (~250 ms each): ~22 s a batch,
 * ~150 s in all. 5 min leaves 2x margin; past it the 504 safety net answers
 * and the push finishes in the background.
 */
const PUSH_TO_DEVICE_TIMEOUT_MS = 300_000;

/**
 * Bulk remove (#5777): one serial write per contact,
 * a few hundred ms each; ~350 contacts is well under 2 min. 5 min leaves margin;
 * past it the 504 safety net answers and the run finishes in the background
 * (a dropped socket would make the browser resend the POST).
 */
const BULK_REMOVE_TIMEOUT_MS = 300_000;


const router = Router({ mergeParams: true });

/**
 * GET /api/meshcore/nodes
 * Get all known nodes (local + contacts)
 */
router.get('/nodes', optionalAuth(), requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    // #5842: an enabled location override wins over the advert position.
    const masked = await applySignFlipToMeshCoreRows(await maskContactPositionsForViewOnMap(
      await applyMeshCorePositionOverridesForViewer(await managerFor(req, res).getAllNodes(), req.user, req.params.id),
      req.user ?? null,
      req.params.id,
    ), req.params.id); // #5363 display-only sign-flip correction
    // #6675: latest stored uptime, which the node row itself does not carry.
    const nodes = await attachMeshCoreUptime(masked, req.params.id);
    res.json({
      success: true,
      data: nodes,
      count: nodes.length,
    });
  } catch (error) {
    logger.error('[API] Error getting nodes:', error);
    res.status(500).json({ success: false, error: 'Failed to get nodes' });
  }
});

/**
 * GET /api/sources/:id/meshcore/nodes/:publicKey/position-history
 *
 * Movement-trail points for one MeshCore node, oldest-first (#3852). Each
 * point is a distinct GPS fix recorded from contact adverts or the
 * Cayenne-LPP telemetry poll. `?since=<ms>` bounds the window (the map sends
 * the user-selected trail length); omit for the full retained window.
 */
router.get(
  '/nodes/:publicKey/position-history',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = req.params.id;
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key' });
      }
      const sinceRaw = req.query.since;
      const since = typeof sinceRaw === 'string' ? parseInt(sinceRaw, 10) : NaN;
      // Only a finite, non-negative cutoff is a real window; a negative value
      // would be a no-op cutoff that silently returns the entire history.
      const sinceArg = Number.isFinite(since) && since >= 0 ? since : undefined;
      // A trail is position data: `nodes:read` opens the route, `nodes:viewOnMap`
      // pays for the points, as on GET /nodes and GET /contacts (#5667 audit).
      if (!req.user || !(await hasPermission(req.user, 'nodes', 'viewOnMap', sourceId))) {
        return res.json({ success: true, count: 0, data: [] });
      }
      const points = await meshcorePositionHistoryService.getPositionHistory(
        sourceId,
        publicKey,
        sinceArg,
      );
      res.json({
        success: true,
        count: points.length,
        data: points.map((p) => ({
          timestamp: p.timestamp,
          latitude: p.latitude,
          longitude: p.longitude,
          altitude: p.altitude ?? null,
        })),
      });
    } catch (error) {
      logger.error('[API] Error getting MeshCore position history:', error);
      res.status(500).json({ success: false, error: 'Failed to get position history' });
    }
  },
);

/**
 * GET /api/meshcore/contacts
 * Get contacts list
 */
router.get('/contacts', optionalAuth(), requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const manager = managerFor(req, res);
    const contacts = await manager.getContactsForView();
    const localNode = manager.getLocalNode();

    // Include local node in contacts list if it has coordinates
    const allContacts: MeshCoreContactResponse[] = withoutLocalFlag(contacts);
    if (localNode && localNode.latitude && localNode.longitude) {
      allContacts.unshift(buildLocalContactRow(localNode));
    }

    const masked = await applySignFlipToMeshCoreRows(await maskContactPositionsForViewOnMap(
      await applyMeshCorePositionOverridesForViewer(allContacts, req.user, req.params.id), // #5842
      req.user ?? null,
      req.params.id,
    ), req.params.id); // #5363

    res.json({
      success: true,
      data: masked,
      count: masked.length,
    });
  } catch (error) {
    logger.error('[API] Error getting contacts:', error);
    res.status(500).json({ success: false, error: 'Failed to get contacts' });
  }
});

/**
 * POST /api/meshcore/contacts/refresh
 * Refresh contacts from device
 * Requires authentication - triggers device communication
 *
 * Must return the SAME shape as GET /contacts — including the synthetic
 * local-node row (#4449). Before this fix, this route returned the raw
 * device contact map with no local row, while the frontend treats the
 * response as a wholesale replacement (`useMeshCore.refreshContacts`), so
 * clicking "Refresh Contacts" dropped the operator's own node from the
 * contacts list, the node list, and the local-node ref map — and with it,
 * the local node's exemption from age filtering — until the next snapshot
 * fetch silently restored it.
 */
router.post('/contacts/refresh', meshcoreDeviceLimiter, requireAuth(), requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const manager = managerFor(req, res);
    const contacts = await manager.refreshContacts();
    const localNode = manager.getLocalNode();

    const allContacts: MeshCoreContactResponse[] = withoutLocalFlag(Array.from(contacts.values()));
    if (localNode && localNode.latitude && localNode.longitude) {
      allContacts.unshift(buildLocalContactRow(localNode));
    }

    // nodes:write (required above) does not imply nodes:viewOnMap — mask the
    // same as GET /contacts so refreshing doesn't become a side-channel
    // around the read-path's position gate (#4559 review follow-up).
    const masked = await applySignFlipToMeshCoreRows(
      await maskContactPositionsForViewOnMap(
        await applyMeshCorePositionOverridesForViewer(allContacts, req.user, req.params.id), // #5842
        req.user ?? null,
        req.params.id,
      ),
      req.params.id,
    ); // #5363

    res.json({
      success: true,
      data: masked,
      count: masked.length,
    });
  } catch (error) {
    logger.error('[API] Error refreshing contacts:', error);
    res.status(500).json({ success: false, error: 'Failed to refresh contacts' });
  }
});

/**
 * GET /api/sources/:id/meshcore/contacts/device-sync
 *
 * How MeshMonitor's node list lines up with the companion's own contact
 * table (#5502): the auto-add state and the favourites the radio lacks.
 * In-memory + DB only; no device IO.
 */
router.get(
  '/contacts/device-sync',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      return ok(res, await managerFor(req, res).getDeviceContactSyncStatus());
    } catch (error) {
      logger.error('[API] Error reading contact sync status:', error);
      return fail(res, 500, 'CONTACT_SYNC_STATUS_FAILED', 'Failed to read the contact sync status');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/push-to-device
 *
 * Bulk "Push to radio" (#5502): add MeshMonitor-tracked nodes the radio's
 * contact table lacks — favourites first, then the most recently heard — into
 * its FREE slots only. Never evicts. Body: optional `{ limit?: number }`.
 *
 * Mesh impact: serial writes to the companion only, no RF — so, like
 * add-to-device, no requireMeshcoreTx() gate.
 */
router.post(
  '/contacts/push-to-device',
  extendRequestTimeout(PUSH_TO_DEVICE_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const rawLimit = (req.body as { limit?: unknown } | undefined)?.limit;
      let limit: number | undefined;
      if (rawLimit !== undefined && rawLimit !== null) {
        if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 10_000) {
          return fail(res, 400, 'INVALID_LIMIT', 'limit must be a positive integer');
        }
        limit = rawLimit;
      }
      const result = await managerFor(req, res).pushContactsToDevice({ limit });
      auditMeshcoreEvent(req, 'meshcore_contacts_push_to_device', 'configuration', {
        sourceId: req.params.id,
        limit: limit ?? null,
        status: result.status,
        ...(result.status === 'done'
          ? { added: result.added.length, notAddedNoRoom: result.notAddedNoRoom, evicted: result.evicted }
          : {}),
      });
      switch (result.status) {
        case 'done':
          return ok(res, result);
        case 'busy':
          return fail(res, 409, 'PUSH_IN_PROGRESS', 'A push to the radio is already running');
        case 'unavailable':
          return fail(res, 409, 'COMPANION_NOT_CONNECTED', 'Pushing contacts needs a connected Companion radio');
        default:
          return fail(res, 502, 'PUSH_TO_DEVICE_FAILED', result.error);
      }
    } catch (error) {
      logger.error('[API] Error pushing contacts to device:', error);
      return fail(res, 500, 'PUSH_TO_DEVICE_FAILED', 'Failed to push contacts to the radio');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/remove-non-favorites
 *
 * Remove every non-favourite contact from the RADIO's contact table (#5777),
 * one at a time. A favourite on the radio (flags & 0x01) or in MeshMonitor is
 * kept. MeshMonitor's own node rows and history are NOT touched.
 * Declared before `/contacts/:publicKey/...` so it never reads as a key.
 *
 * Mesh impact: serial writes to the companion only, no RF.
 */
router.post(
  '/contacts/remove-non-favorites',
  extendRequestTimeout(BULK_REMOVE_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const result = await managerFor(req, res).removeNonFavoriteContacts();
      auditMeshcoreEvent(req, 'meshcore_contacts_remove_non_favorites', 'configuration', {
        sourceId: req.params.id,
        status: result.status,
        ...(result.status === 'done'
          ? { removed: result.removed, kept: result.kept, failed: result.failed, total: result.total }
          : {}),
      });
      switch (result.status) {
        case 'done': {
          const { status: _status, ...counts } = result;
          return ok(res, counts);
        }
        case 'busy':
          return fail(res, 409, 'BULK_REMOVE_RUNNING', 'A bulk remove is already running');
        case 'unavailable':
          return fail(res, 409, 'SOURCE_NOT_CONNECTED', 'Removing contacts needs a connected Companion radio');
        default:
          return fail(res, 502, 'BULK_REMOVE_FAILED', result.error);
      }
    } catch (error) {
      logger.error('[API] Error removing non-favourite contacts:', error);
      return fail(res, 500, 'BULK_REMOVE_FAILED', 'Failed to remove contacts from the radio');
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/nodes/purge-non-favourites/preview
 *
 * Count how many MeshCore nodes the purge would delete for this source
 * (#6041) — every node that is NOT a device-starred favourite. Feeds the
 * confirm dialog's "will delete N" line before the user commits. DB read
 * only; nothing on the radio is touched.
 *
 * Declared before `/nodes/:publicKey/...` so "purge-non-favourites" never
 * reads as a public key.
 */
router.get(
  '/nodes/purge-non-favourites/preview',
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = req.params.id;
      const count = await databaseService.meshcore.countNonFavoriteNodes(sourceId);
      return ok(res, { count });
    } catch (error) {
      logger.error('[API] Error counting non-favourite MeshCore nodes:', error);
      return fail(res, 500, 'PURGE_PREVIEW_FAILED', 'Failed to count non-favourite nodes');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/nodes/purge-non-favourites
 *
 * Delete every non-favourite MeshCore node row for this source from
 * MeshMonitor's database (#6041), keeping only the device-starred favourites
 * (isFavorite = true). Scoped by sourceId, so another source's nodes are
 * untouched, and each removed node's rename history goes with it — the same
 * cascade `deleteNode` runs for a single node. Returns `{ deleted }`.
 *
 * A purge that deleted rows also re-arms the new-node alert learning window
 * (#6306). Mesh impact: a DB purge only, no RF and no serial write — so no
 * requireMeshcoreTx() gate. The radio's own contact table is left alone
 * (that is the separate /contacts/remove-non-favorites action).
 */
router.post(
  '/nodes/purge-non-favourites',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = req.params.id;
      const deleted = await databaseService.meshcore.deleteNonFavoriteNodes(sourceId);
      // #6306: every node heard again after a purge is "new", so restart the
      // new-node learning window. It can only suppress alerts. The window is
      // persisted, so a restart does not undo it. A single-node delete does not
      // re-arm. A Companion has no gate, so the stored value is unused there.
      if (deleted > 0) await newNodeAlertGate.rearm(sourceId);
      auditMeshcoreEvent(req, 'meshcore_nodes_purge_non_favourites', 'configuration', {
        sourceId,
        deleted,
      });
      return ok(res, { deleted });
    } catch (error) {
      logger.error('[API] Error purging non-favourite MeshCore nodes:', error);
      return fail(res, 500, 'PURGE_NON_FAVOURITES_FAILED', 'Failed to purge non-favourite nodes');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/:publicKey/reset-path
 *
 * Clear the cached forwarding route ("out_path") for a contact on the
 * device, so the next send re-discovers the route via flooding. Wraps
 * the firmware's CMD_RESET_PATH (companion protocol opcode 13).
 *
 * On success, MeshMonitor mirrors the device state by clearing the row's
 * out_path / path_len columns so the UI reflects the change immediately.
 */
router.post(
  '/contacts/:publicKey/reset-path',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid public key — must be 64-char hex',
        });
      }
      const ok = await managerFor(req, res).resetContactPath(publicKey);
      if (!ok) {
        return res.status(409).json({
          success: false,
          error: 'Reset path failed — contact may be unknown, source disconnected, or not a Companion device',
        });
      }
      res.json({ success: true });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error resetting contact path:', error);
      res.status(500).json({ success: false, error: 'Failed to reset path' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/:publicKey/discover-path
 *
 * Flood a lightweight telemetry request to the contact to trigger path
 * discovery. The device temporarily forces flood routing, and when the
 * contact responds, the normal PATH return mechanism establishes the
 * forwarding route. The actual path update arrives asynchronously via
 * the PathUpdated push — this endpoint only confirms the flood was sent.
 *
 * #5508: returns `{ success: true, data: { suggestedTimeoutMs, discoveryTimeoutMs } }`
 * so the UI can count down while it waits for the reply. The countdown is
 * UI-only; nothing is retransmitted.
 */
router.post(
  '/contacts/:publicKey/discover-path',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key — must be 64-char hex');
      }
      const result = await managerFor(req, res).discoverContactPath(publicKey);
      if (!result) {
        return fail(
          res,
          409,
          'DISCOVER_PATH_FAILED',
          'Path discovery failed — contact may be unknown, source disconnected, or not a Companion device',
        );
      }
      return ok(res, {
        suggestedTimeoutMs: result.suggestedTimeoutMs,
        discoveryTimeoutMs: result.discoveryTimeoutMs,
      });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error discovering contact path:', error);
      return fail(res, 500, 'DISCOVER_PATH_FAILED', 'Failed to discover path');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/discover
 *
 * Active node discovery — broadcasts a zero-hop NODE_DISCOVER_REQ so nodes in
 * direct radio range announce themselves, and auto-adds each responder as a
 * contact. Body: { mode: 'nearby' | 'repeaters' | 'sensors' }.
 *   - 'nearby'    → all node types (repeaters/rooms/sensors answer; companion
 *                   devices don't reply to discovery in current firmware)
 *   - 'repeaters' → repeaters + room servers only
 *   - 'sensors'   → sensors only
 * Responses are collected over a few-second window; returns the count of
 * unique responders and how many were newly discovered.
 */
router.post(
  '/discover',
  extendRequestTimeout(DISCOVER_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const mode = req.body?.mode as MeshCoreDiscoverMode | undefined;
      if (mode !== 'nearby' && mode !== 'repeaters' && mode !== 'sensors') {
        return res.status(400).json({
          success: false,
          error: "Invalid mode — must be 'nearby', 'repeaters', or 'sensors'",
        });
      }
      const filter =
        mode === 'repeaters' ? MeshCoreDiscoverFilter.REPEATERS
        : mode === 'sensors' ? MeshCoreDiscoverFilter.SENSORS
        : MeshCoreDiscoverFilter.NEARBY;
      // fetchNames=true: actively pull each discovered repeater/room-server's
      // name via ANON_REQ OWNER so the result is named within seconds (#3820).
      const { returned, newCount, nodes } = await managerFor(req, res).discoverNodes(filter, 8000, true);
      // `nodes` is the per-responder detail (#4516). The counts stay for
      // backwards compatibility with any client reading the old shape.
      res.json({ success: true, returned, new: newCount, nodes });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error discovering nodes:', error);
      res.status(500).json({ success: false, error: 'Failed to discover nodes' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/regions/discover
 *
 * Region/scope discovery (#3667 phase 3) — queries each known repeater /
 * room-server contact for the list of regions it serves, and returns the
 * de-duplicated set plus a per-repeater breakdown. Coverage depends on which
 * repeaters are in the contact list; run POST /discover (mode 'repeaters')
 * first for the fullest picture.
 *
 * Requires 'nodes' 'write' — like POST /discover, this transmits radio frames
 * (a regions request to each repeater), not just a DB read.
 */
router.post(
  '/regions/discover',
  extendRequestTimeout(REGIONS_DISCOVER_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const result = await managerFor(req, res).discoverRegions();
      res.json({ success: true, ...result });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error discovering regions:', error);
      res.status(500).json({ success: false, error: 'Failed to discover regions' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/:publicKey/trace-path
 *
 * Send a diagnostic trace along the contact's cached forwarding path,
 * collecting per-hop SNR. Requires a known out_path (pathLen > 0).
 *
 * The wait follows the firmware's own estimate, 8-60 s (#5588,
 * constants/meshcoreFirmwareTimeout.ts). One trace goes out per request and a
 * timeout is never retried.
 *
 * 200 → { success, hops: [{ index, snr }], lastSnr, path }
 * 409 → MESHCORE_TRACE_FAILED (no path / disconnected / not a Companion / device error)
 * 504 → MESHCORE_TRACE_TIMEOUT, with { reason: 'timeout', waitMs, suggestedTimeoutMs }
 *
 * Requires traceroute:write on the source (#5898; was nodes:write).
 */
// The trace can wait up to 60 s for the radio, past the server's 30 s socket
// timeout (server.ts). Closing the socket with no reply makes the browser
// resend the POST, and each resend starts another trace on RF (#5494). Give
// this request a socket timeout above the longest trace wait and the bridge
// timeout over it, so the handler always answers first.
router.post(
  '/contacts/:publicKey/trace-path',
  extendRequestTimeout(MESHCORE_TRACE_SOCKET_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  // #5898: a trace is a traceroute send, so it takes traceroute:write like
  // POST /api/traceroute. Migration 213 copied nodes:write holders across.
  requirePermission('traceroute', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key — must be 64-char hex');
      }
      // #5485: opt-in return leg; anything but literal true keeps one-way.
      const autoReturn = req.body?.autoReturn === true;
      const result = await managerFor(req, res).traceContactPathDetailed(publicKey, { autoReturn, origin: 'manual' });
      if (!result.ok) {
        if (result.reason === 'timeout') {
          const seconds = Math.round(result.waitMs / 1000);
          return fail(
            res,
            504,
            'MESHCORE_TRACE_TIMEOUT',
            `No reply to the trace within ${seconds} s.`,
            { reason: 'timeout', waitMs: result.waitMs, suggestedTimeoutMs: result.suggestedTimeoutMs },
          );
        }
        return fail(
          res,
          409,
          'MESHCORE_TRACE_FAILED',
          'Trace path failed — contact may have no known path, source disconnected, or not a Companion device',
          { reason: 'failed' },
        );
      }
      res.json({ success: true, hops: result.hops, lastSnr: result.lastSnr, path: result.path });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error tracing contact path:', error);
      return fail(res, 500, 'MESHCORE_TRACE_FAILED', 'Failed to trace path');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/:publicKey/ping
 *
 * Zero-hop ping (issue #4393) — the "Ping [zero hops]" action from the MeshCore
 * phone app. Sends a TRACE along a synthetic one-hop path (the target's own
 * public-key hash byte), bypassing any cached multi-hop out_path. A reply means
 * the node answered us with no intermediate repeater, i.e. it is in direct RF
 * range; a timeout means it is not (or does not repeat traces — see the manager
 * docstring; plain Companion firmware never forwards a trace).
 *
 * Requires nodes:write like the other transmitting actions.
 *
 * 200 → { success: true, data: { hopHash, rttMs, snrToTarget, snrFromTarget } }
 * 409 → guard failure (not a Companion / disconnected / unknown contact)
 * 504 → no reply (not in direct range)
 */
router.post(
  '/contacts/:publicKey/ping',
  extendRequestTimeout(PING_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key — must be 64-char hex');
      }
      const result = await managerFor(req, res).pingContactZeroHop(publicKey);
      if (!result.ok) {
        const status = result.reason === 'no-reply' ? 504 : 409;
        const code =
          result.reason === 'no-reply' ? 'MESHCORE_PING_NO_REPLY'
          : result.reason === 'not-companion' ? 'MESHCORE_PING_NOT_COMPANION'
          : result.reason === 'disconnected' ? 'MESHCORE_PING_DISCONNECTED'
          : 'MESHCORE_PING_UNKNOWN_CONTACT';
        return fail(res, status, code, result.error, { reason: result.reason });
      }
      return ok(res, {
        hopHash: result.hopHash,
        rttMs: result.rttMs,
        snrToTarget: result.snrToTarget,
        snrFromTarget: result.snrFromTarget,
      });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error pinging contact (zero hop):', error);
      return fail(res, 500, 'MESHCORE_PING_FAILED', 'Failed to ping contact');
    }
  },
);

/**
 * PUT /api/sources/:id/meshcore/contacts/:publicKey/out-path
 *
 * Manually set the cached forwarding route ("out_path") for a contact.
 * Wraps the firmware's CMD_ADD_UPDATE_CONTACT (companion protocol
 * opcode 9), with the non-path fields preserved verbatim by
 * meshcore.js's setContactPath helper.
 *
 * Requires nodes:write. Note: a stale manual path silently drops direct
 * sends to this contact until the next flood — the UI surfaces this and
 * offers "Reset Path" to re-discover.
 *
 * Body: { outPath: "a3,7f,02" }  — comma-separated hex chain, 0..64
 *                                   bytes (empty string = 0 hops).
 */
router.put(
  '/contacts/:publicKey/out-path',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid public key — must be 64-char hex',
        });
      }
      const rawPath = (req.body ?? {}).outPath;
      if (typeof rawPath !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'Body must include `outPath` as a comma-separated hex string',
        });
      }
      // Per-hop hash width (1/2/3 bytes). Defaults to 1 for backward
      // compatibility with callers that don't send it. MeshCore packs the
      // width into the top 2 bits of out_path_len; 4-byte (and up) is
      // rejected by firmware, so only 1/2/3 are accepted here. See #3670.
      const rawHashBytes = (req.body ?? {}).hashBytes;
      let hashBytes: 1 | 2 | 3 = 1;
      if (rawHashBytes !== undefined) {
        if (rawHashBytes !== 1 && rawHashBytes !== 2 && rawHashBytes !== 3) {
          return res.status(400).json({
            success: false,
            error: 'hashBytes must be 1, 2, or 3',
          });
        }
        hashBytes = rawHashBytes;
      }
      const parsed = parseHexPathChain(rawPath, hashBytes);
      if (!parsed) {
        return res.status(400).json({
          success: false,
          error: `Invalid outPath — expected a comma-separated hex chain of ${hashBytes}-byte hops (${hashBytes * 2} hex chars each), e.g. "${'a3f27f01'.slice(0, hashBytes * 2)}"`,
        });
      }
      if (parsed.length > 64) {
        return res.status(400).json({
          success: false,
          error: `outPath too long: ${parsed.length} bytes (max 64)`,
        });
      }
      const hopCount = parsed.length / hashBytes;
      if (hopCount > 63) {
        return res.status(400).json({
          success: false,
          error: `outPath too long: ${hopCount} hops (max 63)`,
        });
      }
      const result = await managerFor(req, res).setContactOutPath(publicKey, parsed, hashBytes);
      if (!result.applied) {
        return res.status(409).json({
          success: false,
          error: 'Set out_path failed — the device rejected the request. Verify the device is connected and try again.',
        });
      }
      // #4625: a lost Ok ack is NOT a failure. meshcore.js resolves
      // CMD_ADD_UPDATE_CONTACT on that ack, which is routinely lost in unrelated
      // radio chatter while the device applies the write anyway (#3743). This
      // used to 409, so the user was told "the device did not respond in time"
      // for a path that was in fact installed — and retrying looked broken too.
      // Report success, but say the acknowledgement was not seen.
      res.json({
        success: true,
        ackConfirmed: result.ackConfirmed,
        ...(result.ackConfirmed ? {} : {
          warning: 'Path applied, but the device did not confirm it in time. This is common on a busy device. Refresh the contact to verify.',
        }),
      });
    } catch (error) {
      logger.error('[API] Error setting contact out_path:', error);
      res.status(500).json({ success: false, error: 'Failed to set out_path' });
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/contacts/:publicKey/suggested-path (#6634)
 *
 * Suggest a DM path to this contact from the source's stored evidence: heard
 * routes, neighbour lists, traces, learned contact paths and our own DM
 * outcomes. Read-only: it sends nothing, and the UI applies a suggestion
 * through PUT .../out-path. Companion sources only, because only a Companion
 * can set an out path. Gated like that apply route (nodes:write).
 */
router.get(
  '/contacts/:publicKey/suggested-path',
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id?: string }).id!;
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key — must be 64-char hex');
      }
      const manager = managerFor(req, res);
      if (manager.getDeviceType() !== MeshCoreDeviceType.COMPANION) {
        return fail(res, 409, 'NOT_COMPANION', 'Path suggestions need a Companion device');
      }
      const localKey = manager.getLocalNode()?.publicKey ?? '';
      const hashBytes = await manager.getDefaultPathHashSize();
      const input = await gatherSuggesterInput(
        {
          getNodesBySource: (id) => databaseService.meshcore.getNodesBySource(id),
          getHeardRouteSamples: (id, since, limit) => databaseService.meshcore.getHeardRouteSamples(id, since, limit),
          getNeighbors: (ids, since) => databaseService.meshcore.getNeighbors(ids, since),
          getResolvedLinks: (id, since, limit) => databaseService.meshcoreHopSnr.getResolvedLinks(id, since, limit),
          getSettledDmAttempts: (id, since, limit) => databaseService.meshcoreDmPathAttempts.getSettledSince(id, since, limit),
        },
        sourceId,
        localKey,
        publicKey.toLowerCase(),
        hashBytes,
      );
      return ok(res, suggestPath(input));
    } catch (error) {
      logger.error('[API] Error suggesting MeshCore path:', error);
      return fail(res, 500, 'SUGGEST_PATH_FAILED', 'Failed to suggest a path');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/:publicKey/share
 *
 * Broadcast the contact's saved advert as a zero-hop frame so nearby nodes
 * can pick it up and add it themselves. Wraps the firmware's
 * CMD_SHARE_CONTACT (companion protocol opcode 16). The device only
 * retransmits the stored advert; no local state mutates.
 */
router.post(
  '/contacts/:publicKey/share',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid public key — must be 64-char hex',
        });
      }
      const result = await managerFor(req, res).shareContact(publicKey);
      if (!result.ok) {
        const error =
          result.error ??
          'Share contact failed — contact may be unknown, source disconnected, or not a Companion device';
        // A non-responding device is a gateway-timeout condition; everything
        // else (rejected, disconnected, not a Companion) is a 409 conflict.
        const status = /did not respond|timeout/i.test(error) ? 504 : 409;
        return res.status(status).json({ success: false, error });
      }
      res.json({ success: true, broadcast: true });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error sharing contact:', error);
      res.status(500).json({ success: false, error: 'Failed to share contact' });
    }
  },
);

/**
 * DELETE /api/sources/:id/meshcore/contacts/:publicKey
 *
 * Remove a contact from the device's contact list. Deletes the in-memory
 * entry, the meshcore_nodes DB row, and fires a contact-updated push so
 * the UI removes the row without a full refresh.
 */
router.delete(
  '/contacts/:publicKey',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      // No `isValidPublicKey` format guard here (unlike the path/DM/share routes
      // that transmit the key to the device): removal is a cleanup operation and
      // must work for malformed or "ghost" rows too (issue #3443). The key is
      // only used to look up the DB row, so an odd/truncated key is fine.
      if (!publicKey) {
        return res.status(400).json({ success: false, error: 'Missing public key' });
      }
      const manager = managerFor(req, res);
      // Try the device-side removal first (deletes from the device + DB on a
      // connected Companion). If that can't apply — the key isn't a real device
      // contact (malformed/ghost), the source is disconnected, or it's not a
      // Companion — fall back to forgetting the row locally so the stale entry
      // can still be cleaned up from MeshMonitor.
      let ok = await manager.removeContact(publicKey);
      if (!ok) {
        ok = await manager.forgetLocalContact(publicKey);
      }
      if (!ok && !isValidPublicKey(publicKey)) {
        // A key that is not 64-hex cannot be a device contact. If no row or
        // in-memory entry matched it either, it is a leftover (a corrupted
        // room-post author prefix, #5774) that already has no stored row: the
        // wanted end state holds, so answer success and let the UI refresh
        // instead of a 409 the user cannot act on.
        return res.json({ success: true, removed: false });
      }
      if (!ok) {
        return res.status(409).json({
          success: false,
          error: 'Remove contact failed — could not delete the contact row',
        });
      }
      res.json({ success: true });
    } catch (error) {
      logger.error('[API] Error removing contact:', error);
      res.status(500).json({ success: false, error: 'Failed to remove contact' });
    }
  },
);

/**
 * Map an add-to-radio outcome onto the response envelope (#5349). Shared by
 * add-to-device and the contact-share token import (#6370), so both answer
 * the full-table confirm / favourites / table-full cases the same way.
 */
function sendAddContactResult(res: Response, result: ImportContactTokenResult): Response {
  switch (result.status) {
    case 'added':
      return ok(res, result);
    case 'already_on_device':
      return ok(res, result);
    case 'confirm_full':
      return fail(
        res,
        409,
        'CONTACT_TABLE_FULL_CONFIRM',
        result.maxContacts === null
          ? "Couldn't read how many contacts the radio can hold. If its list is full, adding may replace the oldest non-favourite contact (or the radio will refuse)."
          : `The radio's contact list is full (${result.count}/${result.maxContacts}). Adding may replace the oldest non-favourite contact (or the radio will refuse).`,
        { count: result.count, maxContacts: result.maxContacts },
      );
    case 'favorites_unprotected':
      return fail(
        res,
        409,
        'FAVORITES_NOT_PROTECTED',
        'Not added: some favourites are not yet protected on the radio, so a full contact list could evict them. Try again once the radio has synced.',
        { unprotected: result.unprotected },
      );
    case 'table_full':
      return fail(
        res,
        409,
        'CONTACT_TABLE_FULL',
        "The radio refused: its contact list is full and it is not set to replace old contacts (or every contact is a favourite). In Settings, Radio contact list, turn on replacing the oldest non-favourite contact, or remove non-favourite contacts.",
        { count: result.count, maxContacts: result.maxContacts },
      );
    case 'unknown_type':
      return fail(res, 422, 'UNKNOWN_NODE_TYPE', 'The node type is unknown, so it cannot be added yet. Wait for it to advertise.');
    case 'not_found':
      return fail(res, 404, 'CONTACT_NOT_FOUND', 'Unknown node');
    case 'self':
      return fail(res, 400, 'CANNOT_IMPORT_SELF', "This is the radio's own contact");
    case 'unavailable':
      return fail(res, 409, 'COMPANION_NOT_CONNECTED', 'Adding contacts needs a connected Companion radio');
    default:
      return fail(res, 502, 'ADD_CONTACT_FAILED', result.error);
  }
}

/**
 * POST /api/sources/:id/meshcore/contacts/:publicKey/add-to-device
 *
 * Add a node MeshMonitor knows about to the companion radio's own contact
 * table, so the radio can log in to / query / message it (#5349). Local
 * serial write (CMD_ADD_UPDATE_CONTACT) — nothing is transmitted, so no
 * receive-only gate. Same `nodes:write` scoping as the other contact-table
 * edits (remove / import).
 *
 * Body: { confirmFull?: boolean }
 *
 * When the radio's table is full (or its capacity can't be read) the first
 * call answers 409 CONTACT_TABLE_FULL_CONFIRM with { count, maxContacts };
 * the UI confirms and repeats with confirmFull:true. Favourites are never
 * put at risk: see MeshCoreManager.addContactToDevice.
 */
router.post(
  '/contacts/:publicKey/add-to-device',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const publicKey = String(req.params.publicKey ?? '').toLowerCase();
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
      }
      const confirmFull = (req.body as { confirmFull?: unknown } | undefined)?.confirmFull === true;
      const result = await managerFor(req, res).addContactToDevice(publicKey, { confirmFull });
      auditMeshcoreEvent(req, 'meshcore_contact_add_to_device', 'configuration', {
        sourceId: req.params.id,
        publicKey,
        confirmFull,
        status: result.status,
        ...(result.status === 'added' ? { evicted: result.evicted } : {}),
      });
      return sendAddContactResult(res, result);
    } catch (error) {
      logger.error('[API] Error adding contact to device:', error);
      return fail(res, 500, 'ADD_CONTACT_FAILED', 'Failed to add contact to the radio');
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/contacts/:publicKey/export
 *
 * Export a contact as a signed advert blob suitable for sharing via
 * QR code, NFC, or meshcore:// URL. Returns the raw bytes as a JSON
 * number array. Omit :publicKey (use 'self') to export the local node.
 */
router.get(
  '/contacts/:publicKey/export',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      const isSelf = publicKey === 'self';
      if (!isSelf && !isValidPublicKey(publicKey)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid public key — must be 64-char hex or "self"',
        });
      }
      const bytes = await managerFor(req, res).exportContact(isSelf ? null : publicKey);
      if (!bytes) {
        return res.status(409).json({
          success: false,
          error: 'Export contact failed — contact may be unknown, source disconnected, or not a Companion device',
        });
      }
      res.json({ success: true, data: { advertBytes: bytes } });
    } catch (error) {
      logger.error('[API] Error exporting contact:', error);
      res.status(500).json({ success: false, error: 'Failed to export contact' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/import-token
 *
 * Import a contact from a MeshCore One contact-share token (#6370),
 * `<PUBKEYHEX:type:name>`, into the companion radio's contact table and this
 * source's node list. The token has no advert or signature, so the contact
 * gets a flood out-path; one the radio already holds is left as it is.
 * Same `nodes:write` scoping, limiter and full-table confirm as add-to-device.
 *
 * Body: { token: string, confirmFull?: boolean }
 *
 * Mesh impact: serial/TCP write to the companion only, no RF — so, like
 * add-to-device, no requireMeshcoreTx() gate.
 */
router.post(
  '/contacts/import-token',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { token?: unknown; confirmFull?: unknown };
      const token = typeof body.token === 'string' ? parseMeshCoreContactToken(body.token) : null;
      if (!token) {
        return fail(
          res,
          400,
          'INVALID_CONTACT_TOKEN',
          'Expected a contact token <PUBLICKEY:type:name> with a 64-character hex key, type 1 (Companion), 2 (Repeater) or 3 (Room), and a name',
        );
      }
      const confirmFull = body.confirmFull === true;
      const result = await managerFor(req, res).importContactFromToken(token, { confirmFull });
      auditMeshcoreEvent(req, 'meshcore_contact_import_token', 'configuration', {
        sourceId: req.params.id,
        publicKey: token.publicKey,
        advType: token.type,
        confirmFull,
        status: result.status,
        ...(result.status === 'added' ? { evicted: result.evicted } : {}),
      });
      return sendAddContactResult(res, result);
    } catch (error) {
      logger.error('[API] Error importing contact token:', error);
      return fail(res, 500, 'ADD_CONTACT_FAILED', 'Failed to import the contact');
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/contacts/import
 *
 * Import a contact from a signed advert blob. Refreshes contacts on
 * success. Body: { advertBytes: number[] }
 */
router.post(
  '/contacts/import',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const advertBytes = (req.body ?? {}).advertBytes;
      if (!Array.isArray(advertBytes) || advertBytes.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Body must include advertBytes as a non-empty number array',
        });
      }
      if (advertBytes.some((b: unknown) => typeof b !== 'number' || b < 0 || b > 255)) {
        return res.status(400).json({
          success: false,
          error: 'advertBytes must contain only integers 0-255',
        });
      }
      const ok = await managerFor(req, res).importContact(advertBytes);
      if (!ok) {
        return res.status(409).json({
          success: false,
          error: 'Import contact failed — may be invalid advert data, source disconnected, or not a Companion device',
        });
      }
      res.json({ success: true });
    } catch (error) {
      logger.error('[API] Error importing contact:', error);
      res.status(500).json({ success: false, error: 'Failed to import contact' });
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/contacts/:publicKey/neighbours
 *
 * Query ONE page of the neighbour list from a remote repeater node. Returns
 * an array of { publicKeyPrefix, heardSecondsAgo, snr } entries. Requires
 * the target to be a repeater running firmware v1.9.0+. A reply holds at
 * most 10 entries whatever `count` says (#5413); the UI reads whole tables
 * through the paged `/nodes/:publicKey/neighbours/fetch` job instead.
 *
 * Query params: count (default 10), offset (default 0),
 *   orderBy (0=newest, 1=oldest, 2=strongest, 3=weakest)
 */
router.get(
  '/contacts/:publicKey/neighbours',
  extendRequestTimeout(NEIGHBOURS_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const publicKey = req.params.publicKey;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid public key — must be 64-char hex',
        });
      }
      const count = Math.min(Math.max(parseInt(req.query.count as string || '10', 10) || 10, 1), 50);
      const offset = Math.max(parseInt(req.query.offset as string || '0', 10) || 0, 0);
      const orderBy = Math.min(Math.max(parseInt(req.query.orderBy as string || '0', 10) || 0, 0), 3);
      const manager = managerFor(req, res);
      const result = await manager.getNeighbours(publicKey, { count, offset, orderBy });
      if (!result) {
        return res.status(409).json({
          success: false,
          error: 'Get neighbours failed — source disconnected, not a Companion, or firmware too old',
        });
      }
      const resolved = manager.resolveNeighbours(result.neighbours);

      // Persist so the data survives page refreshes. One reply holds at most
      // 10 entries (#5413), so this is usually one page of a larger table:
      // it replaces the stored set only when it covers the whole table, and
      // otherwise merges so it cannot shrink a fuller set.
      if (result.neighbours.length > 0) {
        const complete = offset === 0 && result.neighbours.length >= result.total;
        manager.storeNeighbours(publicKey, result.neighbours, result.total, complete)
          .catch((err: Error) => logger.warn('[API] Failed to persist neighbours:', err.message));
      }

      res.json({ success: true, data: { ...result, neighbours: resolved } });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error getting neighbours:', error);
      res.status(500).json({ success: false, error: 'Failed to get neighbours' });
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/nodes/:publicKey/telemetry-config
 *
 * Read the per-node remote-telemetry-retrieval config for a specific
 * mesh node. Returns the persisted (telemetryEnabled,
 * telemetryIntervalMinutes, lastTelemetryRequestAt) triple, or
 * defaults (`enabled: false, intervalMinutes: 60, lastRequestAt: null`)
 * if the node has never been written.
 */
router.get(
  '/nodes/:publicKey/telemetry-config',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }
      const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);
      res.json({
        success: true,
        data: {
          publicKey,
          sourceId,
          enabled: Boolean(node?.telemetryEnabled),
          intervalMinutes: node?.telemetryIntervalMinutes ?? 60,
          lastRequestAt: node?.lastTelemetryRequestAt ?? null,
          // Retry-burst / cooldown state (#6033).
          lastSuccessAt: node?.lastTelemetrySuccessAt ?? null,
          missCount: node?.telemetryMissCount ?? 0,
          cooldownUntil: node?.telemetryCooldownUntil ?? null,
        },
      });
    } catch (error) {
      logger.error('[API] Error getting per-node telemetry-config:', error);
      res.status(500).json({ success: false, error: 'Failed to read telemetry-config' });
    }
  },
);

export type MeshCoreTelemetryPollOutcome =
  | { kind: 'not_connected' }
  | { kind: 'scheduler_unavailable' }
  | { kind: 'rate_limited'; retryAfterSecs: number }
  | { kind: 'polled'; written: number; sources: string[]; waitedSecs: number }
  | { kind: 'slot'; outcome: ManualSlotOutcome };

/**
 * One manual remote-telemetry poll for a MeshCore node, outside the scheduler
 * cadence (#3674). Shared by the UI poll route and the v1
 * `actions/request-telemetry` handler (#6263), so both hit the same per-source
 * 60 s mesh-TX gate (the scheduler's own primitive).
 *
 * With `queue`, the poll takes the next slot through the manual queue (#6493):
 * `wait` queues, otherwise it claims at once or answers `rate_limited`. A
 * non-granted slot comes back as `{ kind: 'slot', outcome }` for the caller to
 * answer, and NOTHING is marked or sent. The grant stamps the floor, and the
 * per-node request clock is marked only after it. Without `queue` the legacy
 * floor check and stamp apply. Throws what the manager throws (TxDisabledError).
 */
export async function pollMeshCoreNodeTelemetry(opts: {
  manager: MeshCoreManager;
  sourceId: string;
  publicKey: string;
  type: 'status' | 'lpp';
  queue?: { req: Request; res: Response; wait: boolean };
}): Promise<MeshCoreTelemetryPollOutcome> {
  const { manager, sourceId, publicKey, type, queue } = opts;
  if (!manager.isConnected()) return { kind: 'not_connected' };

  const scheduler = getMeshCoreRemoteTelemetryScheduler();
  if (!scheduler) return { kind: 'scheduler_unavailable' };

  let now = Date.now();
  let waitedSecs = 0;
  if (queue) {
    const slot = await awaitManualMeshTxSlot(queue.req, queue.res, manager, {
      action: 'telemetry', publicKey, wait: queue.wait,
    });
    if (slot.kind !== 'granted') {
      if (slot.kind === 'rate_limited') return { kind: 'rate_limited', retryAfterSecs: slot.retryAfterSecs };
      return { kind: 'slot', outcome: slot };
    }
    now = slot.grantedAt;
    waitedSecs = slot.waitedSecs;
  } else {
    // Per-source 60s mesh-TX gate: a manual poll can't flood the air or collide
    // with a scheduled request already in flight on this source.
    const lastTx = manager.getLastMeshTxAt();
    const sinceLastTx = now - lastTx;
    if (lastTx > 0 && sinceLastTx < MIN_INTERVAL_BETWEEN_REQUESTS_MS) {
      return { kind: 'rate_limited', retryAfterSecs: Math.ceil((MIN_INTERVAL_BETWEEN_REQUESTS_MS - sinceLastTx) / 1000) };
    }
  }

  // Load the persisted node (if any) so the scheduler can classify advType for
  // guest-login decisions. An unknown node is treated as a companion.
  const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);

  // Stamp before issuing so the gate applies regardless of result and the
  // scheduler's fair-rotation clock advances too. The queue grant already
  // stamped the floor; the legacy path stamps here.
  if (!queue) manager.recordMeshTx(now);
  await databaseService.meshcore.markTelemetryRequested(sourceId, publicKey, now);

  const result = await scheduler.requestTelemetryForNode(
    manager,
    { publicKey, advType: node?.advType ?? null, name: node?.name ?? null },
    { includeStatus: type === 'status', includeLpp: type === 'lpp' },
  );
  return { kind: 'polled', written: result.written, sources: result.sources, waitedSecs };
}

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/telemetry/poll
 *
 * Manually trigger an immediate remote-telemetry poll for one node,
 * outside the scheduler's cadence (issue #3674). Body:
 *   { type: 'status' | 'lpp' }
 * selecting which telemetry path to request — the UI exposes one button
 * per type. Reuses the scheduler's shared request → convert → insert
 * logic and honours the same per-source 60s mesh-TX gate so the buttons
 * can't be spammed onto the air.
 *
 * Gated by `nodes:read` (a manual poll is a user-initiated read that
 * happens to transmit), and additionally rate-limited at the HTTP layer
 * by `meshcoreDeviceLimiter`.
 */
router.post(
  '/nodes/:publicKey/telemetry/poll',
  extendRequestTimeout(TELEMETRY_POLL_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }

      const type = (req.body?.type ?? '') as string;
      if (type !== 'status' && type !== 'lpp') {
        return res.status(400).json({ success: false, error: "type must be 'status' or 'lpp'" });
      }

      const outcome = await pollMeshCoreNodeTelemetry({
        manager: managerFor(req, res), sourceId, publicKey, type,
        queue: { req, res, wait: req.body?.wait !== false },
      });
      if (outcome.kind === 'slot') {
        respondManualSlotFailure(res, outcome.outcome);
        return;
      }
      if (outcome.kind === 'not_connected') {
        return res.status(409).json({ success: false, error: 'MeshCore source is not connected' });
      }
      if (outcome.kind === 'scheduler_unavailable') {
        return res.status(503).json({ success: false, error: 'Telemetry scheduler unavailable' });
      }
      if (outcome.kind === 'rate_limited') {
        res.set('Retry-After', String(outcome.retryAfterSecs));
        return fail(res, 429, 'RATE_LIMITED', `Too soon since last mesh transmission; retry in ${outcome.retryAfterSecs}s`, {
          retryAfterSecs: outcome.retryAfterSecs,
          retryAfterSeconds: outcome.retryAfterSecs,
        });
      }

      res.json({
        success: true,
        data: { type, written: outcome.written, sources: outcome.sources, waitedSecs: outcome.waitedSecs },
      });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error polling node telemetry:', error);
      res.status(500).json({ success: false, error: 'Telemetry poll failed' });
    }
  },
);

export type MeshCoreTelemetryQueryOutcome =
  | { kind: 'not_connected' }
  | { kind: 'scheduler_unavailable' }
  | { kind: 'slot'; outcome: ManualSlotOutcome }
  | ({ kind: 'queried'; type: 'status' | 'lpp'; waitedSecs: number } & TelemetryQueryCascadeResult);

/**
 * Ask one MeshCore node for telemetry with the #6599 retry cascade: up to 3
 * direct tries on the known path, then a path reset and 1 flood
 * (`runTelemetryQueryCascade`). The WHOLE cascade runs under ONE manual
 * mesh-TX slot (#6493). The grant stamps the floor before try 1; every later
 * try re-stamps it, so the 60 s gap to the next manual or scheduled send runs
 * from the cascade's last packet. Stops before the next try when the client
 * went away or the source disconnected.
 *
 * One request per try: `status` for a repeater / room server (answers with no
 * login), `lpp` for everything else. Reuses the scheduler's
 * `requestTelemetryForNode`, so rows land exactly as a manual poll's do.
 */
export async function queryMeshCoreNodeTelemetry(opts: {
  manager: MeshCoreManager;
  sourceId: string;
  publicKey: string;
  req: Request;
  res: Response;
}): Promise<MeshCoreTelemetryQueryOutcome> {
  const { manager, sourceId, publicKey, req, res } = opts;
  if (!manager.isConnected()) return { kind: 'not_connected' };
  const scheduler = getMeshCoreRemoteTelemetryScheduler();
  if (!scheduler) return { kind: 'scheduler_unavailable' };

  let clientGone = false;
  res.on('close', () => {
    if (!res.writableFinished) clientGone = true;
  });

  const slot = await awaitManualMeshTxSlot(req, res, manager, { action: 'telemetry', publicKey, wait: true });
  if (slot.kind !== 'granted') return { kind: 'slot', outcome: slot };

  const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);
  const advType = node?.advType ?? manager.getContact(publicKey)?.advType ?? null;
  const type: 'status' | 'lpp' = advType === 2 || advType === 3 ? 'status' : 'lpp';
  await databaseService.meshcore.markTelemetryRequested(sourceId, publicKey, slot.grantedAt);

  const result = await runTelemetryQueryCascade({
    hasKnownPath: () => meshcoreContactHasKnownPath(manager.getContact(publicKey)),
    attempt: () =>
      scheduler.requestTelemetryForNode(
        manager,
        { publicKey, advType, name: node?.name ?? null },
        { includeStatus: type === 'status', includeLpp: type === 'lpp' },
      ),
    resetPath: () => manager.resetContactPath(publicKey),
    beforeRetry: () => manager.recordMeshTx(Date.now()),
    shouldContinue: () => !clientGone && manager.isConnected(),
  });
  logger.debug(
    `[API] MeshCore telemetry query ${publicKey.substring(0, 12)}… on ${sourceId}: ` +
    `${result.attempts.map((a) => `${a.route}:${a.written}`).join(', ') || 'no tries'}` +
    `${result.pathReset ? ' (path reset)' : ''}`,
  );
  return { kind: 'queried', type, waitedSecs: slot.waitedSecs, ...result };
}

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/telemetry/query
 *
 * The Dashboard Add Widget "query this node" action (#6599): the retry
 * cascade above, answered once the node replied or every try ran out.
 * Body: `{ requestId? }` (queue position via GET /tx-queue/:requestId).
 * Same gates as the manual poll: `nodes:read` on this source, the MeshCore
 * TX guard, and `meshcoreDeviceLimiter`.
 *
 * Airtime: at most 4 request packets (3 direct + 1 flood) plus their replies;
 * a contact with no known path sends 1 flood only.
 */
router.post(
  '/nodes/:publicKey/telemetry/query',
  extendRequestTimeout(TELEMETRY_QUERY_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  // nodes:read on purpose, matching /telemetry/poll: a user-initiated read
  // that happens to transmit. Airtime is bounded by the manual-TX queue slot,
  // the limiter above and requireMeshcoreTx, not by the permission.
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_INPUT', 'Invalid public key format (expected 64-character hex string)');
      }
      const outcome = await queryMeshCoreNodeTelemetry({ manager: managerFor(req, res), sourceId, publicKey, req, res });
      if (outcome.kind === 'slot') {
        respondManualSlotFailure(res, outcome.outcome);
        return;
      }
      if (outcome.kind === 'not_connected') {
        return fail(res, 409, 'SOURCE_NOT_CONNECTED', 'MeshCore source is not connected');
      }
      if (outcome.kind === 'scheduler_unavailable') {
        return fail(res, 503, 'SCHEDULER_UNAVAILABLE', 'Telemetry scheduler unavailable');
      }
      if (res.headersSent || res.writableEnded) return;
      ok(res, {
        type: outcome.type,
        written: outcome.written,
        sources: outcome.sources,
        attempts: outcome.attempts,
        pathReset: outcome.pathReset,
        waitedSecs: outcome.waitedSecs,
      });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error querying node telemetry:', error);
      fail(res, 500, 'INTERNAL_ERROR', 'Telemetry query failed');
    }
  },
);

/** Response body for the telemetry-subscription routes (#6695). */
async function telemetrySubscriptionView(sourceId: string, publicKey: string) {
  const repo = databaseService.meshcoreTelemetrySubscriptions;
  const [row, enabledRows] = await Promise.all([repo.get(sourceId, publicKey), repo.listEnabled(sourceId)]);
  return {
    publicKey,
    sourceId,
    enabled: row?.enabled ?? false,
    voltageDelta: row?.voltageDelta ?? DEFAULT_VOLTAGE_DELTA,
    temperatureDelta: row?.temperatureDelta ?? DEFAULT_TEMPERATURE_DELTA,
    active: row ? isSubscriptionActive(row, Date.now()) : false,
    expiresAt: row?.expiresAt ?? null,
    scope: row?.scope ?? null,
    lastSuccessAt: row?.lastSuccessAt ?? null,
    lastPushAt: row?.lastPushAt ?? null,
    missCount: row?.missCount ?? 0,
    cooldownUntil: row?.cooldownUntil ?? null,
    lastError: row?.lastError ?? null,
    enabledCount: enabledRows.length,
    maxPerSource: MAX_SUBSCRIPTIONS_PER_SOURCE,
  };
}

/**
 * GET /api/sources/:id/meshcore/nodes/:publicKey/telemetry-subscription
 *
 * MeshCore v1.19 telemetry-push subscription settings and state (#6695).
 */
router.get(
  '/nodes/:publicKey/telemetry-subscription',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
      }
      ok(res, await telemetrySubscriptionView(sourceId, publicKey.toLowerCase()));
    } catch (error) {
      logger.error('[API] Error reading telemetry-subscription:', error);
      fail(res, 500, 'INTERNAL_ERROR', 'Failed to read telemetry subscription');
    }
  },
);

/**
 * PATCH /api/sources/:id/meshcore/nodes/:publicKey/telemetry-subscription
 *
 * Body: { enabled?: boolean, voltageDelta?: number, temperatureDelta?: number }.
 * Saving only changes the row; the subscription service sends the subscribe
 * on its next tick, through the 60 s mesh-TX floor. Turning it off sends one
 * best-effort unsubscribe.
 */
router.patch(
  '/nodes/:publicKey/telemetry-subscription',
  requireAuth(),
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey: rawKey } = req.params;
      if (!isValidPublicKey(rawKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
      }
      const publicKey = rawKey.toLowerCase();
      const { enabled, voltageDelta, temperatureDelta } = req.body ?? {};
      if (enabled !== undefined && typeof enabled !== 'boolean') {
        return fail(res, 400, 'INVALID_INPUT', 'enabled must be a boolean');
      }
      const checkDelta = (v: unknown, min: number, max: number, name: string): number | undefined | string => {
        if (v === undefined) return undefined;
        const n = Number(v);
        if (typeof v !== 'number' || !Number.isFinite(n) || n < min || n > max) {
          return `${name} must be a number between ${min} and ${max}`;
        }
        return n;
      };
      const vd = checkDelta(voltageDelta, MIN_VOLTAGE_DELTA, MAX_VOLTAGE_DELTA, 'voltageDelta');
      const td = checkDelta(temperatureDelta, MIN_TEMPERATURE_DELTA, MAX_TEMPERATURE_DELTA, 'temperatureDelta');
      if (typeof vd === 'string') return fail(res, 400, 'INVALID_INPUT', vd);
      if (typeof td === 'string') return fail(res, 400, 'INVALID_INPUT', td);
      if (enabled === undefined && vd === undefined && td === undefined) {
        return fail(res, 400, 'INVALID_INPUT', 'No fields to update');
      }

      const repo = databaseService.meshcoreTelemetrySubscriptions;
      const manager = managerFor(req, res);
      const existing = await repo.get(sourceId, publicKey);
      const now = Date.now();

      if (enabled === true && !existing?.enabled) {
        const advType = manager.getContact(publicKey)?.advType;
        if (typeof advType === 'number' && !SUBSCRIBABLE_ADV_TYPES.includes(advType)) {
          return fail(res, 400, 'NOT_SUBSCRIBABLE', 'Only repeaters and sensors support telemetry subscriptions');
        }
        const count = (await repo.listEnabled(sourceId)).length;
        if (count >= MAX_SUBSCRIPTIONS_PER_SOURCE) {
          return fail(res, 409, 'SUBSCRIPTION_LIMIT', `At most ${MAX_SUBSCRIPTIONS_PER_SOURCE} telemetry subscriptions per source`);
        }
      }

      const defaults = { voltageDelta: DEFAULT_VOLTAGE_DELTA, temperatureDelta: DEFAULT_TEMPERATURE_DELTA };
      const deltasChanged =
        (vd !== undefined && vd !== (existing?.voltageDelta ?? defaults.voltageDelta))
        || (td !== undefined && td !== (existing?.temperatureDelta ?? defaults.temperatureDelta));
      await repo.put(sourceId, publicKey, {
        ...(vd !== undefined ? { voltageDelta: vd } : {}),
        ...(td !== undefined ? { temperatureDelta: td } : {}),
        // A live subscription re-subscribes once with the new deltas.
        ...(deltasChanged ? { deltasChangedAt: now } : {}),
        // A fresh enable starts with a clean retry state.
        ...(enabled === true && !existing?.enabled
          ? { enabled: true, missCount: 0, cooldownUntil: null, lastError: null }
          : {}),
      }, defaults, now);

      if (enabled === false && existing?.enabled) {
        const service = getMeshCoreTelemetrySubscriptionService();
        if (service) {
          await service.disable(manager, sourceId, publicKey);
        } else {
          await repo.update(sourceId, publicKey, { enabled: false, pushTag: null, expiresAt: null, scope: null });
        }
      }

      ok(res, await telemetrySubscriptionView(sourceId, publicKey));
    } catch (error) {
      logger.error('[API] Error updating telemetry-subscription:', error);
      fail(res, 500, 'INTERNAL_ERROR', 'Failed to update telemetry subscription');
    }
  },
);

/**
 * PATCH /api/sources/:id/meshcore/nodes/:publicKey/telemetry-config
 *
 * Update the per-node remote-telemetry-retrieval config. Body:
 *   { enabled?: boolean, intervalMinutes?: number }
 *
 * Gated by `configuration:write` per the PR #3019 pattern for any
 * MeshCore control that mutates source-bound state.
 */
router.patch(
  '/nodes/:publicKey/telemetry-config',
  requireAuth(),
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }

      const { enabled, intervalMinutes } = req.body ?? {};

      const patch: { enabled?: boolean; intervalMinutes?: number } = {};
      if (enabled !== undefined) {
        if (typeof enabled !== 'boolean') {
          return res.status(400).json({ success: false, error: 'enabled must be a boolean' });
        }
        patch.enabled = enabled;
      }
      if (intervalMinutes !== undefined) {
        const n = Number(intervalMinutes);
        if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL_MINUTES) {
          return res.status(400).json({
            success: false,
            error: `intervalMinutes must be an integer between 1 and ${MAX_INTERVAL_MINUTES}`,
          });
        }
        patch.intervalMinutes = n;
      }
      if (patch.enabled === undefined && patch.intervalMinutes === undefined) {
        return res.status(400).json({ success: false, error: 'No fields to update' });
      }

      // Backfill advType/advName from the in-memory contact before
      // seeding the stub row, so the remote-telemetry scheduler can
      // classify the target correctly on the very next tick. Without
      // this, setNodeTelemetryConfig writes a publicKey-only row and
      // the scheduler treats every target as a Companion regardless
      // of whether it's actually a Repeater — see issue #3092.
      const manager = managerFor(req, res);
      const contact = manager.getContact(publicKey);
      if (contact) {
        try {
          await databaseService.meshcore.upsertNode(
            {
              publicKey,
              name: contact.advName ?? contact.name ?? null,
              advType: contact.advType ?? null,
              latitude: contact.latitude ?? null,
              longitude: contact.longitude ?? null,
              // Tag as the static/advert-cached position (#3908) so it never
              // clobbers an established telemetry GNSS fix — mirrors persistContact,
              // including the Null Island (0,0) guard so an uninitialized GPS
              // default is never tagged as a real 'contact' position.
              positionSource: (typeof contact.latitude === 'number'
                && typeof contact.longitude === 'number'
                && !isBogusPosition(contact.latitude, contact.longitude))
                ? 'contact'
                : undefined,
              // #5578: carry the latest-advert flag; undefined = leave stored.
              lastAdvertHadPosition: contact.lastAdvertHadPosition,
              lastHeard: contact.lastSeen ?? null,
            },
            sourceId,
          );
        } catch (err) {
          logger.warn(
            `[API] telemetry-config: contact backfill for ${publicKey.substring(0, 16)}… failed: ${(err as Error).message}`,
          );
        }
      }
      await databaseService.meshcore.setNodeTelemetryConfig(sourceId, publicKey, patch);
      const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);
      res.json({
        success: true,
        data: {
          publicKey,
          sourceId,
          enabled: Boolean(node?.telemetryEnabled),
          intervalMinutes: node?.telemetryIntervalMinutes ?? 60,
          lastRequestAt: node?.lastTelemetryRequestAt ?? null,
          // Retry-burst / cooldown state (#6033).
          lastSuccessAt: node?.lastTelemetrySuccessAt ?? null,
          missCount: node?.telemetryMissCount ?? 0,
          cooldownUntil: node?.telemetryCooldownUntil ?? null,
        },
      });
    } catch (error) {
      logger.error('[API] Error setting per-node telemetry-config:', error);
      res.status(500).json({ success: false, error: 'Failed to update telemetry-config' });
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/nodes/:publicKey/neighbours-config
 *
 * Read the per-node neighbours-retrieval config (issue #4618). Returns the
 * persisted (neighborsEnabled, neighborsIntervalMinutes,
 * lastNeighborsRequestAt) triple, or defaults (`enabled: false,
 * intervalMinutes: 60, lastRequestAt: null`) if the node has never been
 * written. Mirror of the telemetry-config GET.
 */
router.get(
  '/nodes/:publicKey/neighbours-config',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }
      const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);
      res.json({
        success: true,
        data: {
          publicKey,
          sourceId,
          enabled: Boolean(node?.neighborsEnabled),
          intervalMinutes: node?.neighborsIntervalMinutes ?? 60,
          lastRequestAt: node?.lastNeighborsRequestAt ?? null,
        },
      });
    } catch (error) {
      logger.error('[API] Error getting per-node neighbours-config:', error);
      res.status(500).json({ success: false, error: 'Failed to read neighbours-config' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/neighbours/poll
 *
 * Request ONE page of this node's neighbour table immediately, outside the
 * scheduler's cadence (#4618), exactly as the scheduler does it (strongest
 * first, merged into the stored set). Kept for API clients; the UI's "Poll
 * Neighbours" button now runs the paged `/neighbours/fetch` job (#5413).
 * Honours the same per-source 60s mesh-TX gate as the scheduler and the
 * telemetry poll, so the button can't be spammed onto the air. Gated by
 * `nodes:read` (a manual poll is a user-initiated read that happens to
 * transmit) and rate-limited by `meshcoreDeviceLimiter`.
 */
router.post(
  '/nodes/:publicKey/neighbours/poll',
  extendRequestTimeout(NEIGHBOURS_POLL_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }

      const manager = managerFor(req, res);
      if (!manager.isConnected()) {
        return res.status(409).json({ success: false, error: 'MeshCore source is not connected' });
      }

      // Take the next mesh-TX slot (#6493): queues behind other manual
      // requests, or with `wait:false` claims at once / answers 429. The grant
      // stamps the floor, and the node is marked only after it.
      const slot = await awaitManualMeshTxSlot(req, res, manager, {
        action: 'neighbours', publicKey, wait: req.body?.wait !== false,
      });
      if (slot.kind !== 'granted') {
        respondManualSlotFailure(res, slot);
        return;
      }
      await databaseService.meshcore.markNeighborsRequested(sourceId, publicKey, slot.grantedAt);

      const result = await manager.pollNeighborsAndStore(publicKey);
      if (!result) {
        return res.json({
          success: true,
          data: { total: 0, written: 0, notSupported: true, waitedSecs: slot.waitedSecs },
        });
      }

      res.json({
        success: true,
        data: { total: result.total, written: result.written, waitedSecs: slot.waitedSecs },
      });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error polling node neighbours:', error);
      res.status(500).json({ success: false, error: 'Neighbours poll failed' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/neighbours/fetch
 * Body: { requestId: string }
 *
 * Start a paged read of this repeater's whole neighbour table (#5413): up to
 * five pages of 10, each waiting the shared per-source 60 s mesh-TX floor, so
 * it can run for about five minutes. Answers at once; the fetch runs in the
 * background and the client polls GET `.../neighbours/fetch/:requestId` for
 * progress, the neighbours gathered so far, and the outcome, and can stop it
 * with POST `.../neighbours/fetch/:requestId/cancel`.
 *
 * One fetch per source at a time. When the caller already runs one on this
 * source, the answer is 409 NEIGHBOURS_FETCH_IN_PROGRESS carrying that
 * fetch's `requestId` (and `publicKey`) so the UI can re-attach to it; for
 * another user's fetch it carries no id. Same permission and rate limit as
 * the single-shot poll.
 */
router.post(
  '/nodes/:publicKey/neighbours/fetch',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
      }
      const requestId = (req.body as { requestId?: unknown } | undefined)?.requestId;
      if (!isValidNeighboursRequestId(requestId)) {
        return fail(res, 400, 'INVALID_REQUEST_ID', 'requestId must be 8-64 characters of A-Z, a-z, 0-9, _ or -');
      }
      const userId = requestUserId(req);
      if (userId === null) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required');

      const manager = managerFor(req, res);
      if (!manager.isConnected()) {
        return fail(res, 409, 'SOURCE_NOT_CONNECTED', 'MeshCore source is not connected');
      }

      const registry = getMeshCoreNeighboursFetchRegistry();
      const started = registry.start(requestId, userId, sourceId, publicKey, MANUAL_NEIGHBOURS_MAX_PAGES);
      if (!started.ok) {
        if (started.reason === 'id-in-use') {
          return fail(res, 409, 'NEIGHBOURS_REQUEST_ID_IN_USE', 'A neighbours fetch with this requestId is already tracked');
        }
        if (started.reason === 'busy') {
          return fail(res, 409, 'NEIGHBOURS_FETCH_IN_PROGRESS', 'A neighbours fetch is already running on this source', {
            activeRequestId: started.active?.mine ? started.active.requestId : null,
            activePublicKey: started.active?.publicKey ?? null,
          });
        }
        return fail(res, 409, 'TOO_MANY_NEIGHBOURS_FETCHES', 'Too many neighbours fetches tracked; try again shortly');
      }
      const { handle } = started;

      // Page 1 takes the next mesh-TX slot with priority (#6493) and, once
      // granted, advances the scheduler's clock for this node so autopoll does
      // not re-ask a node we are reading in full right now. A superseded or
      // cancelled page 1 leaves that clock alone.
      void manager
        .fetchAndStoreNeighbours(publicKey, {
          mode: 'manual',
          signal: handle.signal,
          onProgress: handle.onProgress,
          minIntervalMs: NEIGHBOURS_MIN_INTERVAL_BETWEEN_REQUESTS_MS,
          manualSlot: {
            ownerKey: manualTxOwnerKey(req),
            requestId,
            onGranted: async (grantedAt) => {
              try {
                await databaseService.meshcore.markNeighborsRequested(sourceId, publicKey, grantedAt);
              } catch (err) {
                logger.warn('[API] Could not mark neighbours requested:', err);
              }
            },
          },
        })
        .then((summary) => handle.finish(summary))
        .catch((err: unknown) => {
          logger.error('[API] Neighbours fetch crashed:', err);
          handle.finish({
            outcome: 'failed',
            total: null,
            neighbours: [],
            pagesFetched: 0,
            written: 0,
            stored: 'none',
            error: err instanceof Error ? err.message : String(err),
          });
        });

      return ok(res, { requestId, maxPages: MANUAL_NEIGHBOURS_MAX_PAGES });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error starting neighbours fetch:', error);
      return fail(res, 500, 'NEIGHBOURS_FETCH_FAILED', 'Failed to start neighbours fetch');
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/tx-queue/:requestId
 *
 * Queue position of a manual MeshCore action that is waiting for the next
 * mesh-TX slot (#6493): `{ position, depth, startsInSecs, action, publicKey }`.
 * Owner and source scoped (the owner is the user, session or API token alike);
 * anyone else, an unknown id, or a request that is no longer queued gets 404.
 * requireAuth() only: it never touches the radio and reveals only the
 * caller's own entry plus the queue depth.
 */
router.get('/tx-queue/:requestId', requireAuth(), (req: Request, res: Response) => {
  const { requestId } = req.params as { requestId: string };
  if (requestUserId(req) === null || !isValidLoginRequestId(requestId)) {
    return fail(res, 404, 'MESH_TX_REQUEST_NOT_FOUND', 'No such queued request');
  }
  const status = managerFor(req, res).getManualMeshTxStatus(manualTxOwnerKey(req), requestId);
  if (!status) return fail(res, 404, 'MESH_TX_REQUEST_NOT_FOUND', 'No such queued request');
  return ok(res, status);
});

/**
 * GET /api/sources/:id/meshcore/nodes/:publicKey/neighbours/fetch/:requestId
 *
 * Progress of a paged neighbour fetch (#5413): phase, page n of m, table
 * size, neighbours gathered so far, time left before the next page, and once
 * done the outcome and what was stored. Only the user who started it, on the
 * same source and node, can read it; anyone else gets 404 so ids cannot be
 * probed. requireAuth() only, like the #5400 login progress: the start route
 * checked `nodes:read`, and the registry matches user and source. Never
 * touches the radio.
 */
router.get('/nodes/:publicKey/neighbours/fetch/:requestId', requireAuth(), (req: Request, res: Response) => {
  const { requestId, publicKey } = req.params as { requestId: string; publicKey: string; id: string };
  const userId = requestUserId(req);
  if (!isValidNeighboursRequestId(requestId) || userId === null) {
    return fail(res, 404, 'NEIGHBOURS_FETCH_NOT_FOUND', 'No such neighbours fetch');
  }
  const snapshot = getMeshCoreNeighboursFetchRegistry().get(requestId, userId, (req.params as { id: string }).id);
  if (!snapshot || snapshot.publicKey.toLowerCase() !== String(publicKey).toLowerCase()) {
    return fail(res, 404, 'NEIGHBOURS_FETCH_NOT_FOUND', 'No such neighbours fetch');
  }
  return ok(res, snapshot);
});

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/neighbours/fetch/:requestId/cancel
 *
 * Stop a paged neighbour fetch (#5413) after the page in flight: no further
 * pages are sent. What was gathered stays visible and is merged into the
 * stored set (never replacing it). Owner and source scoped like the progress
 * endpoint.
 */
router.post('/nodes/:publicKey/neighbours/fetch/:requestId/cancel', requireAuth(), (req: Request, res: Response) => {
  const { requestId } = req.params as { requestId: string };
  const userId = requestUserId(req);
  if (!isValidNeighboursRequestId(requestId) || userId === null) {
    return fail(res, 404, 'NEIGHBOURS_FETCH_NOT_FOUND', 'No such neighbours fetch');
  }
  if (!getMeshCoreNeighboursFetchRegistry().cancel(requestId, userId, (req.params as { id: string }).id)) {
    return fail(res, 404, 'NEIGHBOURS_FETCH_NOT_FOUND', 'No such neighbours fetch');
  }
  return ok(res);
});

/**
 * PATCH /api/sources/:id/meshcore/nodes/:publicKey/neighbours-config
 *
 * Update the per-node neighbours-retrieval config. Body:
 *   { enabled?: boolean, intervalMinutes?: number }
 *
 * Gated by `configuration:write`, mirroring the telemetry-config PATCH.
 */
router.patch(
  '/nodes/:publicKey/neighbours-config',
  requireAuth(),
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }

      const { enabled, intervalMinutes } = req.body ?? {};

      const patch: { enabled?: boolean; intervalMinutes?: number } = {};
      if (enabled !== undefined) {
        if (typeof enabled !== 'boolean') {
          return res.status(400).json({ success: false, error: 'enabled must be a boolean' });
        }
        patch.enabled = enabled;
      }
      if (intervalMinutes !== undefined) {
        const n = Number(intervalMinutes);
        if (!Number.isInteger(n) || n < 1 || n > NEIGHBOURS_MAX_INTERVAL_MINUTES) {
          return res.status(400).json({
            success: false,
            error: `intervalMinutes must be an integer between 1 and ${NEIGHBOURS_MAX_INTERVAL_MINUTES}`,
          });
        }
        patch.intervalMinutes = n;
      }
      if (patch.enabled === undefined && patch.intervalMinutes === undefined) {
        return res.status(400).json({ success: false, error: 'No fields to update' });
      }

      // Backfill advType/advName/position from the in-memory contact before
      // seeding the stub row, mirroring the telemetry-config PATCH so the
      // node is classified correctly and Node Details has a name to show.
      const manager = managerFor(req, res);
      const contact = manager.getContact(publicKey);
      if (contact) {
        try {
          await databaseService.meshcore.upsertNode(
            {
              publicKey,
              name: contact.advName ?? contact.name ?? null,
              advType: contact.advType ?? null,
              latitude: contact.latitude ?? null,
              longitude: contact.longitude ?? null,
              positionSource: (typeof contact.latitude === 'number'
                && typeof contact.longitude === 'number'
                && !isBogusPosition(contact.latitude, contact.longitude))
                ? 'contact'
                : undefined,
              // #5578: carry the latest-advert flag; undefined = leave stored.
              lastAdvertHadPosition: contact.lastAdvertHadPosition,
              lastHeard: contact.lastSeen ?? null,
            },
            sourceId,
          );
        } catch (err) {
          logger.warn(
            `[API] neighbours-config: contact backfill for ${publicKey.substring(0, 16)}… failed: ${(err as Error).message}`,
          );
        }
      }
      await databaseService.meshcore.setNodeNeighborsConfig(sourceId, publicKey, patch);
      const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);
      res.json({
        success: true,
        data: {
          publicKey,
          sourceId,
          enabled: Boolean(node?.neighborsEnabled),
          intervalMinutes: node?.neighborsIntervalMinutes ?? 60,
          lastRequestAt: node?.lastNeighborsRequestAt ?? null,
        },
      });
    } catch (error) {
      logger.error('[API] Error setting per-node neighbours-config:', error);
      res.status(500).json({ success: false, error: 'Failed to update neighbours-config' });
    }
  },
);

/**
 * GET /api/sources/:id/meshcore/nodes/:publicKey/time-sync-config
 *
 * Read the per-node time-sync config (issue #4916). Returns the persisted
 * (timeSyncEnabled, timeSyncIntervalMinutes, lastTimeSyncAt) triple, or
 * defaults if the node has never been written. Mirror of the
 * neighbours-config GET.
 *
 * `hasSavedCredential` is included because time sync is the one per-node
 * scheduler that CANNOT work without an admin login — `time` is a mutating
 * verb, so a guest session is not enough. `hasAclLogin` is the other way in:
 * a password-free login confirmed as admin (#6939). Surfacing it here lets the
 * UI warn at configuration time instead of leaving the user to discover the
 * failure in the logs 12 hours later.
 *
 * CAVEAT on what that flag actually means: it reports that a credential BLOB
 * EXISTS, not that the blob still decrypts. `adminCredential` is AES-256-GCM
 * ciphertext keyed on SESSION_SECRET, and only `ensureSavedLogin` — via the
 * credential store's `load()` — can tell a usable credential from a rotated
 * or corrupted one. So rotating SESSION_SECRET leaves this reporting `true`
 * while every scheduled sync fails `no-credential`. Deliberately not
 * decrypting here: this is a read-only display endpoint on a hot path, and a
 * false positive in a warning is cheaper than doing crypto per request. The
 * scheduler logs the real answer at warn level when it happens.
 */
router.get(
  '/nodes/:publicKey/time-sync-config',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }
      const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);
      res.json({
        success: true,
        data: {
          publicKey,
          sourceId,
          enabled: Boolean(node?.timeSyncEnabled),
          intervalMinutes: node?.timeSyncIntervalMinutes ?? TIME_SYNC_DEFAULT_INTERVAL_MINUTES,
          lastSyncAt: node?.lastTimeSyncAt ?? null,
          minIntervalMinutes: TIME_SYNC_MIN_INTERVAL_MINUTES,
          hasSavedCredential: Boolean(node?.adminCredential),
          hasAclLogin: Boolean(node?.aclLoginSelfKey),
        },
      });
    } catch (error) {
      logger.error('[API] Error getting per-node time-sync-config:', error);
      res.status(500).json({ success: false, error: 'Failed to read time-sync-config' });
    }
  },
);

/**
 * PATCH /api/sources/:id/meshcore/nodes/:publicKey/time-sync-config
 *
 * Update the per-node time-sync config. Body:
 *   { enabled?: boolean, intervalMinutes?: number }
 *
 * `intervalMinutes` is rejected below TIME_SYNC_MIN_INTERVAL_MINUTES (60)
 * rather than silently clamped, so an API caller learns the floor exists.
 * One sync is two to five packets on the air, so a mistyped small value would be
 * genuinely harmful to the mesh.
 *
 * Gated by `configuration:write`, mirroring the neighbours-config PATCH.
 */
router.patch(
  '/nodes/:publicKey/time-sync-config',
  requireAuth(),
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }

      const { enabled, intervalMinutes } = req.body ?? {};

      const patch: { enabled?: boolean; intervalMinutes?: number } = {};
      if (enabled !== undefined) {
        if (typeof enabled !== 'boolean') {
          return res.status(400).json({ success: false, error: 'enabled must be a boolean' });
        }
        patch.enabled = enabled;
      }
      if (intervalMinutes !== undefined) {
        const n = Number(intervalMinutes);
        if (
          !Number.isInteger(n)
          || n < TIME_SYNC_MIN_INTERVAL_MINUTES
          || n > TIME_SYNC_MAX_INTERVAL_MINUTES
        ) {
          return res.status(400).json({
            success: false,
            error: `intervalMinutes must be an integer between ${TIME_SYNC_MIN_INTERVAL_MINUTES} and ${TIME_SYNC_MAX_INTERVAL_MINUTES}`,
          });
        }
        patch.intervalMinutes = n;
      }
      if (patch.enabled === undefined && patch.intervalMinutes === undefined) {
        return res.status(400).json({ success: false, error: 'No fields to update' });
      }

      // Backfill advType/advName/position from the in-memory contact before
      // seeding the stub row, mirroring the neighbours-config PATCH.
      const manager = managerFor(req, res);
      const contact = manager.getContact(publicKey);
      if (contact) {
        try {
          await databaseService.meshcore.upsertNode(
            {
              publicKey,
              name: contact.advName ?? contact.name ?? null,
              advType: contact.advType ?? null,
              latitude: contact.latitude ?? null,
              longitude: contact.longitude ?? null,
              positionSource: (typeof contact.latitude === 'number'
                && typeof contact.longitude === 'number'
                && !isBogusPosition(contact.latitude, contact.longitude))
                ? 'contact'
                : undefined,
              // #5578: carry the latest-advert flag; undefined = leave stored.
              lastAdvertHadPosition: contact.lastAdvertHadPosition,
              lastHeard: contact.lastSeen ?? null,
            },
            sourceId,
          );
        } catch (err) {
          logger.warn(
            `[API] time-sync-config: contact backfill for ${publicKey.substring(0, 16)}… failed: ${(err as Error).message}`,
          );
        }
      }
      await databaseService.meshcore.setNodeTimeSyncConfig(sourceId, publicKey, patch);
      const node = await databaseService.meshcore.getNodeByPublicKeyAndSource(publicKey, sourceId);
      res.json({
        success: true,
        data: {
          publicKey,
          sourceId,
          enabled: Boolean(node?.timeSyncEnabled),
          intervalMinutes: node?.timeSyncIntervalMinutes ?? TIME_SYNC_DEFAULT_INTERVAL_MINUTES,
          lastSyncAt: node?.lastTimeSyncAt ?? null,
          minIntervalMinutes: TIME_SYNC_MIN_INTERVAL_MINUTES,
          hasSavedCredential: Boolean(node?.adminCredential),
          hasAclLogin: Boolean(node?.aclLoginSelfKey),
        },
      });
    } catch (error) {
      logger.error('[API] Error setting per-node time-sync-config:', error);
      res.status(500).json({ success: false, error: 'Failed to update time-sync-config' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/time-sync
 *
 * Push the server clock to this repeater immediately, outside the scheduler's
 * cadence (#4916). Honours the same per-source 60s mesh-TX gate as the
 * scheduler and the other manual polls, so the button can't be spammed onto
 * the air.
 *
 * Gated by `configuration:write` rather than `nodes:read` — unlike the
 * telemetry and neighbours polls, this MUTATES the remote device (it sets its
 * RTC), so it is a configuration action that happens to transmit rather than
 * a read that happens to transmit.
 */
router.post(
  '/nodes/:publicKey/time-sync',
  extendRequestTimeout(TIME_SYNC_TIMEOUT_MS),
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  requireMeshcoreTx(),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }

      const manager = managerFor(req, res);
      if (!manager.isConnected()) {
        return res.status(409).json({ success: false, error: 'MeshCore source is not connected' });
      }

      // Take the next mesh-TX slot (#6493). A superseded, timed-out or
      // aborted request sends nothing and writes no CLI-history row.
      const slot = await awaitManualMeshTxSlot(req, res, manager, {
        action: 'time-sync', publicKey, wait: req.body?.wait !== false,
      });
      if (slot.kind !== 'granted') {
        respondManualSlotFailure(res, slot);
        return;
      }
      const now = slot.grantedAt;
      await databaseService.meshcore.markTimeSyncRequested(sourceId, publicKey, now);

      const result = await manager.syncNodeTime(publicKey);
      // #5892: a person pressed the button, so it goes in the CLI history.
      // The scheduler calls syncNodeTime directly and is never recorded.
      const contact = manager.getContact(publicKey);
      void recordMeshcoreCliHistory({
        sourceId,
        targetKind: 'remote',
        targetPublicKey: publicKey,
        targetName: contact?.advName ?? contact?.name ?? null,
        origin: 'user',
        ...cliRequester(req),
        command: 'clock sync',
        ...(result.status === 'ok'
          ? { outcome: 'ok' as const, reply: result.reply, elapsedMs: result.elapsedMs }
          : result.status === 'rejected'
            ? { outcome: 'failed' as const, reply: result.reply, error: 'CLOCK_PUSH_REJECTED' }
            : result.status === 'no-credential'
              ? { outcome: 'failed' as const, error: 'NO_SAVED_CREDENTIAL' }
              : { outcome: cliErrorOutcome(result.error), error: result.error }),
      });
      if (result.status === 'no-credential') {
        return res.status(409).json({
          success: false,
          error: 'Could not log in to this node as admin. Log in from its remote console and save the password, or log in without a password, then retry.',
          code: 'NO_SAVED_CREDENTIAL',
        });
      }
      if (result.status === 'rejected') {
        // Not a server error — the firmware answered, and said no. Almost
        // always its "clock cannot go backwards" guard.
        return res.status(409).json({
          success: false,
          error: `Repeater refused the clock push (it may be running ahead of server time): ${result.reply}`,
          code: 'CLOCK_PUSH_REJECTED',
          reply: result.reply,
        });
      }
      if (result.status === 'failed') {
        return res.status(504).json({
          success: false,
          error: `No reply from repeater: ${result.error}`,
          code: 'CLOCK_PUSH_NO_REPLY',
        });
      }

      res.json({
        success: true,
        data: { reply: result.reply, elapsedMs: result.elapsedMs, syncedAt: now, waitedSecs: slot.waitedSecs },
      });
    } catch (error) {
      if (failIfTxDisabled(res, error)) return;
      logger.error('[API] Error pushing node time sync:', error);
      res.status(500).json({ success: false, error: 'Time sync failed' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/favorite
 *
 * Toggle the server-side favorite flag for a MeshCore node (any role:
 * Companion, Repeater, Room Server, …). Body: { isFavorite: boolean }.
 *
 * Persists the local `meshcore_nodes.isFavorite` column (which pins the node
 * to the top of the list) AND, for a connected Companion source, pushes the
 * firmware favourite bit (ContactInfo.flags bit 0) to the device so the
 * contact is protected from contact-table eviction (#4838). The device push is
 * best-effort inside `setNodeFavorite`; the local star always sticks (issue
 * #3588).
 *
 * Gated by `nodes:write` to match the Meshtastic favorite endpoint and the
 * other MeshCore node-mutation routes.
 */
router.post(
  '/nodes/:publicKey/favorite',
  requireAuth(),
  requirePermission('nodes', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = (req.params as { id: string }).id;
      const { publicKey } = req.params;
      if (!isValidPublicKey(publicKey)) {
        return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
      }

      const { isFavorite } = req.body ?? {};
      if (typeof isFavorite !== 'boolean') {
        return res.status(400).json({ success: false, error: 'isFavorite must be a boolean' });
      }

      // Backfill identity from the in-memory contact before seeding the stub
      // row, so a node favorited while it only exists in-memory still carries
      // a name/type for the node list (mirrors the telemetry-config route).
      const manager = managerFor(req, res);
      const contact = manager.getContact(publicKey);
      if (contact) {
        try {
          await databaseService.meshcore.upsertNode(
            {
              publicKey,
              name: contact.advName ?? contact.name ?? null,
              advType: contact.advType ?? null,
              latitude: contact.latitude ?? null,
              longitude: contact.longitude ?? null,
              // Tag as the static/advert-cached position (#3908) so it never
              // clobbers an established telemetry GNSS fix — mirrors persistContact,
              // including the Null Island (0,0) guard so an uninitialized GPS
              // default is never tagged as a real 'contact' position.
              positionSource: (typeof contact.latitude === 'number'
                && typeof contact.longitude === 'number'
                && !isBogusPosition(contact.latitude, contact.longitude))
                ? 'contact'
                : undefined,
              // #5578: carry the latest-advert flag; undefined = leave stored.
              lastAdvertHadPosition: contact.lastAdvertHadPosition,
              lastHeard: contact.lastSeen ?? null,
            },
            sourceId,
          );
        } catch (err) {
          logger.warn(
            `[API] favorite: contact backfill for ${publicKey.substring(0, 16)}… failed: ${(err as Error).message}`,
          );
        }
      }

      await manager.setNodeFavorite(publicKey, isFavorite);

      res.json({
        success: true,
        data: { publicKey, sourceId, isFavorite },
      });
    } catch (error) {
      logger.error('[API] Error setting MeshCore node favorite:', error);
      res.status(500).json({ success: false, error: 'Failed to set favorite' });
    }
  },
);

/**
 * POST /api/sources/:id/meshcore/nodes/:publicKey/remote-cli
 *
 * Allow or stop a contact running CLI commands on this Companion (contact
 * flag 0x10, fw 1.18.0+, #5867). Body: { allowed: boolean }. Allowing hands
 * that peer every CLI verb on this radio, including the admin-only ones
 * (`factory reset`, `poweroff`, `get prv.key`), and MeshMonitor cannot filter
 * them, so allowing needs a site admin (#6649). Revoking stays
 * `configuration:write`, like the local console. A local serial write: no RF,
 * and receive-only mode does not block it.
 */
router.post(
  '/nodes/:publicKey/remote-cli',
  meshcoreDeviceLimiter,
  requireAuth(),
  requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    const { publicKey } = req.params;
    if (!isValidPublicKey(publicKey)) {
      return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
    }
    const { allowed } = req.body ?? {};
    if (typeof allowed !== 'boolean') {
      return fail(res, 400, 'INVALID_INPUT', 'allowed must be a boolean');
    }
    if (allowed && !req.user?.isAdmin) {
      return fail(res, 403, 'FORBIDDEN_ADMIN', 'Admin access required to allow a contact to run CLI commands on this radio');
    }
    try {
      const manager = managerFor(req, res);
      const { flags } = await manager.setContactRemoteCli(publicKey, allowed);
      auditMeshcoreEvent(req, 'meshcore_contact_remote_cli', 'configuration', {
        sourceId: req.params.id,
        publicKey,
        allowed,
      });
      ok(res, { publicKey, allowed, flags });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`[API] remote-cli permission for ${publicKey.substring(0, 16)}… failed: ${msg}`);
      if (/not connected/i.test(msg)) return fail(res, 409, 'SOURCE_NOT_CONNECTED', msg);
      if (/needs|not in device contact list|not found/i.test(msg)) {
        return fail(res, 409, 'REMOTE_CLI_UNAVAILABLE', msg);
      }
      fail(res, 502, 'REMOTE_CLI_FAILED', msg);
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/sources/:id/meshcore/neighbors/request
// Request neighbor data from a MeshCore repeater (remote or local).
//
// This transmits, so it stays behind requireAuth(): the anonymous account is
// refused even with `nodes:read` (#5668). Only the stored read below is open
// to it. Do not swap this for optionalAuth().
// ---------------------------------------------------------------------------

router.post('/neighbors/request', extendRequestTimeout(NEIGHBORS_REQUEST_TIMEOUT_MS), meshcoreDeviceLimiter, requireAuth(), requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  const sourceId = (req.params as { id?: string }).id!;
  const { publicKey } = req.body as { publicKey?: string };

  try {
    const manager = managerFor(req, res);

    if (publicKey) {
      const normalizedKey = publicKey.toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(normalizedKey)) {
        return res.status(400).json({ success: false, error: 'publicKey must be a 64-char hex string' });
      }
      const contact = manager.resolveContactByPrefix(normalizedKey);
      if (!contact) {
        return res.status(404).json({ success: false, error: 'Contact not found' });
      }
      if (contact.advType !== 2) {
        return res.status(400).json({ success: false, error: 'Neighbors request is only supported for Repeaters (advType=2)' });
      }
    }

    const result = await manager.requestNeighbors(publicKey);
    if (result === null) {
      return res.json({ success: true, data: { neighbors: [], count: 0, notSupported: true } });
    }

    auditMeshcoreEvent(req, 'meshcore_neighbors_request', 'configuration', {
      sourceId,
      publicKey: publicKey ?? '(local)',
      neighborCount: result.neighbors.length,
    });

    res.json({ success: true, data: { neighbors: result.neighbors, count: result.neighbors.length } });
  } catch (err: any) {
    if (failIfTxDisabled(res, err)) return;
    const msg = err?.message ?? String(err);
    if (msg.includes('timed out')) {
      return res.status(504).json({ success: false, error: msg, code: 'CLI_TIMEOUT' });
    }
    logger.error('[API] MeshCore neighbors request failed:', err);
    res.status(500).json({ success: false, error: 'Neighbors request failed' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/sources/:id/meshcore/neighbors
// Query stored MeshCore neighbor data (for map rendering).
//
// A read of stored rows: `nodes:read` on the source, for anyone holding it,
// the anonymous account included (#5668). It sends nothing.
// ---------------------------------------------------------------------------

router.get('/neighbors', optionalAuth(), requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  const sourceId = (req.params as { id?: string }).id!;
  const sinceMs = Number(req.query.since) || 0;
  const nodeFilter = typeof req.query.node === 'string' ? req.query.node : undefined;

  try {
    let items = await databaseService.meshcore.getNeighbors([sourceId], sinceMs);
    if (nodeFilter) {
      items = items.filter((i) => i.publicKey === nodeFilter);
    }
    res.json({ success: true, data: { items } });
  } catch (error) {
    logger.error('[API] Error fetching MeshCore neighbors:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch neighbors' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/sources/:id/meshcore/neighbor-snr?publicKey=<64 hex>&hours=<n>
// SNR history of one repeater's neighbours, one entry per link (#6948). The
// same `nodes:read` gate as the latest set above. Sends nothing.
// ---------------------------------------------------------------------------

router.get('/neighbor-snr', optionalAuth(), requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  const sourceId = (req.params as { id?: string }).id!;
  const publicKey = req.query.publicKey;
  if (typeof publicKey !== 'string' || !/^[0-9a-f]{64}$/i.test(publicKey)) {
    return fail(res, 400, 'INVALID_PUBLIC_KEY', 'publicKey must be 64 hex characters');
  }
  const hours = req.query.hours === undefined ? 24 * 7 : Number(req.query.hours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > NEIGHBOR_SNR_RETENTION_HOURS) {
    return fail(res, 400, 'INVALID_HOURS', `hours must be between 1 and ${NEIGHBOR_SNR_RETENTION_HOURS}`);
  }
  try {
    const spanMs = hours * 3_600_000;
    const [links, nodes] = await Promise.all([
      databaseService.meshcoreNeighborSnr.getLinks(sourceId, publicKey, Date.now() - spanMs, spanMs / NEIGHBOR_SNR_CHART_POINTS),
      databaseService.meshcore.getNodesBySource(sourceId),
    ]);
    const names = new Map(nodes.map((n) => [n.publicKey.toLowerCase(), n.name ?? null]));
    return ok(res, {
      hours,
      links: links.map((l): NeighborSnrLink => ({ ...l, neighborName: names.get(l.neighborPublicKey) ?? null })),
    });
  } catch (error) {
    logger.error('[API] Error reading MeshCore neighbor SNR history:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Failed to read neighbor SNR history');
  }
});

export default router;
