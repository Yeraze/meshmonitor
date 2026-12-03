import express from 'express';
import packetLogService from '../services/packetLogService.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { RequestHandler } from 'express';
import { filterPacketsByPermissions, canSeePacketContent, getAllowedChannels } from './packetPermissions.js';
import { ok, fail } from '../utils/apiResponse.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { NODE_ACTIVITY_WINDOWS, NODE_ACTIVITY_DEFAULT_WINDOW } from '../../utils/nodeActivity.js';
import type { NodeTransportClass } from '../../utils/nodeTransport.js';
import { requirePermission } from '../auth/authMiddleware.js';
import { requireDeviceSourcePermission, getDeviceSourceTarget } from '../utils/deviceSourcePermission.js';
import { loadNodeViewAccess } from '../utils/nodeEnhancer.js';
import { isMeshCoreManager } from '../sourceManagerTypes.js';
import { isAnyMeshCoreSourceType } from '../../utils/nodeTypeCategory.js';
import { meshcoreNodeKey } from '../utils/protocolRows.js';
import { nodeNumFromPubkey } from '../../utils/meshcoreNodeNum.js';
import meshcorePacketLogService from '../services/meshcorePacketLogService.js';
import { runTrafficReplay, TrafficReplayUnavailableError } from '../services/trafficManagementReplayService.js';
import { loadMqttConsentHiddenSet, dropPacketsNamingHiddenNodes } from '../utils/mqttConsentVisibility.js';
import type { PacketVisibility, SourcePacketVisibility } from '../../db/repositories/packetLog.js';

/** Normalize a `since` timestamp to milliseconds (auto-detect seconds vs ms) */
function normalizeSinceToMs(value: string): number {
  const n = parseInt(value, 10);
  return n < 10_000_000_000 ? n * 1000 : n;
}

const router = express.Router();

/**
 * Permission middleware - require packetmonitor:read permission
 * Also attaches allowed channels and admin status to request for downstream filtering
 */
/**
 * #5156: add the anonymous MQTT-consent exclusion to an aggregate's packet
 * visibility, so per-node rows and counts leave out consent-hidden nodes (and
 * match nothing on a source whose hidden set failed closed).
 */
async function withConsentExclusion(
  visibility: PacketVisibility,
  user: Parameters<typeof loadMqttConsentHiddenSet>[0],
  sourceId: string | undefined,
): Promise<PacketVisibility> {
  const hidden = await loadMqttConsentHiddenSet(user, sourceId ? [sourceId] : undefined);
  if (!hidden.active) return visibility;
  if (hidden.blocksAll(sourceId)) return { ...visibility, excludeAll: true };
  return { ...visibility, excludeNodes: hidden.nodeNumsFor(sourceId) };
}

/** One source's packet-content grants for a non-admin caller. */
interface PacketSourceAccess {
  allowedChannels: Set<number>;
  canReadMessages: boolean;
}

/**
 * #6648: a non-admin request with no `sourceId` spans only the sources where
 * the caller holds packetmonitor:read, each with its OWN channel/DM grants.
 * (The legacy merged permission set would let a channel grant on source A
 * reveal channel content on source B.)
 */
async function loadPerSourcePacketAccess(userId: number): Promise<Map<string, PacketSourceAccess>> {
  const sources = await databaseService.sources.getAllSources();
  const entries = await Promise.all(sources.map(async (s) => {
    if (!(await databaseService.checkPermissionAsync(userId, 'packetmonitor', 'read', s.id))) return null;
    const perms = await databaseService.getUserPermissionSetAsync(userId, s.id);
    const access: PacketSourceAccess = {
      allowedChannels: getAllowedChannels(perms),
      canReadMessages: perms.messages?.read === true,
    };
    return [s.id, access] as const;
  }));
  return new Map(entries.filter((e): e is NonNullable<typeof e> => e !== null));
}

/** Keep the packets whose own source grants the caller their content. */
function filterPacketsPerSource<T extends Parameters<typeof canSeePacketContent>[0] & { sourceId?: string | null }>(
  packets: T[],
  access: Map<string, PacketSourceAccess>,
): T[] {
  return packets.filter((p) => {
    const a = p.sourceId ? access.get(p.sourceId) : undefined;
    return a !== undefined && canSeePacketContent(p, a.allowedChannels, false, a.canReadMessages);
  });
}

type PacketPermReq = express.Request & {
  perSourceAccess?: Map<string, PacketSourceAccess>;
  scopedSourceId?: string;
  isAdmin?: boolean;
  allowedChannels?: Set<number>;
  canReadMessages?: boolean;
};

const requirePacketPermissions: RequestHandler = async (req, res, next) => {
  try {
    const user = (req as any).user;
    const userId = user?.id ?? null;
    const sourceIdQ = typeof req.query.sourceId === 'string' ? req.query.sourceId : undefined;
    (req as any).scopedSourceId = sourceIdQ;

    // Get user permissions scoped to the requested source (null sourceId falls
    // back to the legacy merged map — callers without a source get the same
    // behavior as before).
    const permissions = userId !== null
      ? await databaseService.getUserPermissionSetAsync(userId, sourceIdQ)
      : {};

    // Check if user is admin (admins have all permissions)
    const isAdmin = user?.isAdmin ?? false;

    if (isAdmin) {
      (req as any).isAdmin = true;
      (req as any).allowedChannels = new Set<number>([0, 1, 2, 3, 4, 5, 6, 7]);
      (req as any).canReadMessages = true;
      return next();
    }

    // Check packetmonitor:read permission (scoped to source if provided)
    const hasPacketMonitorRead = userId !== null
      ? await databaseService.checkPermissionAsync(userId, 'packetmonitor', 'read', sourceIdQ)
      : false;

    if (!hasPacketMonitorRead) {
      logger.warn(`❌ Permission denied for packet access - packetmonitor:read=${hasPacketMonitorRead}`);
      return res.status(403).json({
        error: 'Forbidden',
        message: 'You need packetmonitor:read permission to access packet logs'
      });
    }

    // Attach allowed channels and message permissions for downstream filtering
    (req as any).isAdmin = false;
    (req as any).allowedChannels = getAllowedChannels(permissions);
    (req as any).canReadMessages = permissions.messages?.read === true;

    if (sourceIdQ === undefined && userId !== null) {
      (req as PacketPermReq).perSourceAccess = await loadPerSourcePacketAccess(userId);
    }

    // Also check channel database permissions for virtual channels
    if (userId !== null) {
      const channelDbPerms = await databaseService.channelDatabase.getPermissionsForUserAsync(userId);
      const allowedDbChannels = channelDbPerms
        .filter((p: { canRead: boolean }) => p.canRead)
        .map((p: { channelDatabaseId: number }) => p.channelDatabaseId);
      (req as any).allowedChannelDbIds = new Set<number>(allowedDbChannels);
    } else {
      (req as any).allowedChannelDbIds = new Set<number>();
    }

    next();
  } catch (error) {
    logger.error('Error checking packet permissions:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * GET /api/packets
 * Get packet logs with optional filtering
 */
router.get('/', requirePacketPermissions, async (req, res) => {
  try {
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;
    let limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 100;

    // Enforce maximum limit to prevent unbounded queries
    // Use the configured max count from settings (defaults to 1000)
    const MAX_LIMIT = await packetLogService.getMaxCount();
    if (limit > MAX_LIMIT) {
      limit = MAX_LIMIT;
    }
    if (limit < 1) {
      return res.status(400).json({ error: 'Limit must be at least 1' });
    }
    if (offset < 0) {
      return res.status(400).json({ error: 'Offset must be non-negative' });
    }
    const portnum = req.query.portnum ? parseInt(req.query.portnum as string, 10) : undefined;
    const from_node = req.query.from_node ? parseInt(req.query.from_node as string, 10) : undefined;
    const to_node = req.query.to_node ? parseInt(req.query.to_node as string, 10) : undefined;
    const channel = req.query.channel ? parseInt(req.query.channel as string, 10) : undefined;
    const encrypted = req.query.encrypted === 'true' ? true : req.query.encrypted === 'false' ? false : undefined;
    const since = req.query.since ? normalizeSinceToMs(req.query.since as string) : undefined;
    const relay_node = req.query.relay_node === 'unknown' ? 'unknown' as const : req.query.relay_node ? parseInt(req.query.relay_node as string, 10) : undefined;
    const transport_mechanism = req.query.transport_mechanism !== undefined ? parseInt(req.query.transport_mechanism as string, 10) : undefined;
    // Free-text search across decoded content (#4958). Trim and cap length to
    // keep the LIKE bounded; an empty string is treated as no filter.
    const search = typeof req.query.search === 'string'
      ? (req.query.search.trim().slice(0, 200) || undefined)
      : undefined;

    const isAdmin = (req as any).isAdmin;
    const allowedChannels = (req as any).allowedChannels as Set<number>;
    const canReadMessages = (req as any).canReadMessages as boolean;
    const sourceId = (req as any).scopedSourceId as string | undefined;
    const perSource = (req as PacketPermReq).perSourceAccess;
    const sourceIds = perSource ? [...perSource.keys()] : undefined;

    const rawPackets = await packetLogService.getPacketsAsync({
      offset,
      limit,
      portnum,
      from_node,
      to_node,
      channel,
      encrypted,
      since,
      relay_node,
      transport_mechanism,
      sourceId,
      sourceIds,
      search
    });

    // Filter packets by channel and message permissions
    // #5156: an anonymous caller loses packets from/to consent-hidden nodes.
    const packets = dropPacketsNamingHiddenNodes(
      perSource
        ? filterPacketsPerSource(rawPackets, perSource)
        : filterPacketsByPermissions(rawPackets, allowedChannels, isAdmin, canReadMessages),
      await loadMqttConsentHiddenSet(req.user, sourceId ? [sourceId] : sourceIds),
      sourceId,
    );

    const total = await packetLogService.getPacketCountAsync({
      portnum,
      from_node,
      to_node,
      channel,
      encrypted,
      since,
      relay_node,
      transport_mechanism,
      sourceId,
      sourceIds,
      search
    });

    res.json({
      packets,
      total,
      offset,
      limit,
      maxCount: await packetLogService.getMaxCount(),
      maxAgeHours: await packetLogService.getMaxAgeHours()
    });
  } catch (error) {
    logger.error('❌ Error fetching packet logs:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/packets/stats
 * Get packet statistics
 */
router.get('/stats', requirePacketPermissions, async (req, res) => {
  try {
    const sourceId = (req as any).scopedSourceId as string | undefined;
    // #6648: without a sourceId a non-admin counts only permitted sources.
    const perSource = (req as PacketPermReq).perSourceAccess;
    const sourceIds = perSource ? [...perSource.keys()] : undefined;
    const total = await packetLogService.getPacketCountAsync({ sourceId, sourceIds });
    const encrypted = await packetLogService.getPacketCountAsync({ encrypted: true, sourceId, sourceIds });
    const decoded = await packetLogService.getPacketCountAsync({ encrypted: false, sourceId, sourceIds });

    res.json({
      total,
      encrypted,
      decoded,
      maxCount: await packetLogService.getMaxCount(),
      maxAgeHours: await packetLogService.getMaxAgeHours(),
      enabled: await packetLogService.isEnabled()
    });
  } catch (error) {
    logger.error('❌ Error fetching packet stats:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/packets/stats/distribution
 * Get packet distribution by device and by type
 * Query params:
 *   - since: Unix timestamp (seconds or milliseconds, auto-detected) to filter packets from
 *   - transport: 'all' | 'rf' | 'udp' | 'mqtt' (#5101) — filters all three
 *     aggregates to one transport class. 'all' (or omitted) applies no filter.
 *     NOTE: the success body stays bare (no ok() envelope) — InfoTab and
 *     MessagesTab read `byDevice`/`byType`/`total` at the top level.
 */
router.get('/stats/distribution', requirePacketPermissions, async (req, res) => {
  try {
    const rawTransport = typeof req.query.transport === 'string' ? req.query.transport : undefined;
    let transportClass: NodeTransportClass | undefined;
    if (rawTransport !== undefined && rawTransport !== '' && rawTransport !== 'all') {
      if (rawTransport !== 'rf' && rawTransport !== 'udp' && rawTransport !== 'mqtt') {
        return fail(res, 400, 'INVALID_TRANSPORT', 'transport must be one of all, rf, udp, mqtt');
      }
      transportClass = rawTransport as NodeTransportClass;
    }

    const enabled = await packetLogService.isEnabled();

    // If not enabled, return empty data
    if (!enabled) {
      return res.json({
        byDevice: [],
        byType: [],
        total: 0,
        enabled: false
      });
    }

    const since = req.query.since ? normalizeSinceToMs(req.query.since as string) : undefined;
    const from_node = req.query.from_node ? parseInt(req.query.from_node as string, 10) : undefined;
    const portnum = req.query.portnum ? parseInt(req.query.portnum as string, 10) : undefined;
    const sourceId = (req as any).scopedSourceId as string | undefined;

    // Non-admins only count packets they could see in the packet list: the
    // same channel/DM rule as filterPacketsByPermissions, applied in SQL.
    const permReq = req as PacketPermReq;
    const perSource = permReq.perSourceAccess;
    let visibility: PacketVisibility | undefined;
    let sourceVisibility: SourcePacketVisibility[] | undefined;
    if (permReq.isAdmin) {
      // Admins count every source.
    } else if (perSource) {
      // #6648: no sourceId — count only sources the caller can read, each
      // under its own channel/DM grants and consent exclusion.
      sourceVisibility = await Promise.all([...perSource.entries()].map(async ([sid, a]) => ({
        sourceId: sid,
        ...(await withConsentExclusion({
          allowedChannels: [...a.allowedChannels],
          canReadMessages: a.canReadMessages,
        }, req.user, sid)),
      })));
    } else {
      visibility = await withConsentExclusion({
        allowedChannels: [...(permReq.allowedChannels ?? [])],
        canReadMessages: permReq.canReadMessages === true,
      }, req.user, sourceId);
    }

    // Fetch distribution data - limit to top 10 devices
    const [byDevice, byType, total] = await Promise.all([
      packetLogService.getPacketCountsByNodeAsync({ since, limit: 10, portnum, sourceId, transportClass, visibility, sourceVisibility }),
      packetLogService.getPacketCountsByPortnumAsync({ since, from_node, sourceId, transportClass, visibility, sourceVisibility }),
      packetLogService.getPacketCountAsync({ since, from_node, portnum, sourceId, transportClass, visibility, sourceVisibility })
    ]);

    res.json({
      byDevice,
      byType,
      total,
      enabled: true
    });
  } catch (error) {
    logger.error('❌ Error fetching packet distribution:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});


/**
 * Live Mesh Activity for a MeshCore source (#6263 S7). Sender attribution is
 * the full key when the packet carries one; a bare one-byte `srcHash` is
 * resolved only when exactly one node on the source has that prefix.
 * Everything else counts in `unresolvedPackets`. The local node is excluded.
 */
async function respondMeshCoreNodeActivity(
  req: express.Request,
  res: express.Response,
  sourceId: string,
  windowStart: number,
) {
  if (!(await meshcorePacketLogService.isEnabled())) {
    return ok(res, { enabled: false, windowStart, coverageStart: null, truncated: false, nodes: [], unresolvedPackets: 0 });
  }
  const manager = sourceManagerRegistry.getManager(sourceId);
  const localKey = manager && isMeshCoreManager(manager)
    ? (manager.getLocalNode()?.publicKey ?? '').toLowerCase()
    : '';

  const repo = databaseService.meshcore;
  const [activity, coverageStart, dbNodes, access] = await Promise.all([
    repo.getNodeActivity({ sourceId, since: windowStart }),
    repo.getOldestTimestamp(sourceId),
    repo.getNodesBySource(sourceId),
    loadNodeViewAccess((req as typeof req & { user?: Parameters<typeof loadNodeViewAccess>[0] }).user ?? null),
  ]);
  // Names are node data: without nodes:read the rows carry keys only.
  const canSeeNames = access.isAdmin || access.permissions.can('nodes', 'read', sourceId);
  const known = dbNodes.map((n) => ({ key: n.publicKey.toLowerCase(), name: n.name ?? null }));
  const nameOf = new Map(known.map((n) => [n.key, n.name]));

  const byKey = new Map<string, { count: number; lastHeard: number }>();
  let unresolved = activity.unattributed;
  for (const sender of activity.senders) {
    let key = sender.senderPubKey ? sender.senderPubKey.toLowerCase() : null;
    if (!key && sender.srcHash) {
      const prefix = sender.srcHash.toLowerCase();
      const matches = known.filter((n) => n.key.startsWith(prefix));
      key = matches.length === 1 ? matches[0].key : null;
    }
    if (!key) {
      unresolved += sender.count;
      continue;
    }
    if (key === localKey) continue;
    const cur = byKey.get(key);
    if (cur) {
      cur.count += sender.count;
      cur.lastHeard = Math.max(cur.lastHeard, sender.lastHeard);
    } else {
      byKey.set(key, { count: sender.count, lastHeard: sender.lastHeard });
    }
  }

  const nodes = [...byKey.entries()]
    .map(([key, v]) => {
      const name = canSeeNames ? (nameOf.get(key) ?? null) : null;
      return {
        nodeNum: nodeNumFromPubkey(key),
        nodeId: null,
        nodeKey: meshcoreNodeKey(key),
        publicKey: key,
        shortName: name ? name.slice(0, 4) : null,
        longName: name,
        packets: v.count,
        extraReceptions: 0,
        lastSnr: null,
        avgSnr: null,
        lastHops: null,
        minHops: null,
        lastHeard: v.lastHeard,
      };
    })
    .sort((a, b) => b.lastHeard - a.lastHeard);

  return ok(res, {
    enabled: true,
    windowStart,
    coverageStart,
    truncated: coverageStart !== null && coverageStart > windowStart,
    nodes,
    unresolvedPackets: unresolved,
  });
}

/**
 * GET /api/packets/stats/node-activity

/**
 * GET /api/packets/stats/node-activity (#5557)
 * Per-remote-node activity heard by one source in a rolling window — the
 * Live Mesh Activity dashboard widget. Read-only; no packets are sent.
 * Query params:
 *   - sourceId (required)
 *   - windowMinutes: one of 1, 5, 10, 30, 60 (default 10). The server picks
 *     `since`, so a skewed browser clock cannot shift the window.
 *   - transport: 'rf' (default) | 'all' | 'udp' | 'mqtt'. The widget sends
 *     only 'rf' or 'all'; 'udp' and 'mqtt' match /stats/distribution.
 * Response: ok() envelope —
 *   { enabled, windowStart, coverageStart, truncated, nodes[] }
 *   `coverageStart` is the oldest retained packet_log row (global: the cap and
 *   age cleanup are global). `truncated` is true when that row is newer than
 *   `windowStart`, i.e. the log does not reach back over the whole window.
 */
router.get('/stats/node-activity', requirePacketPermissions, async (req, res) => {
  try {
    const sourceId = (req as typeof req & { scopedSourceId?: string }).scopedSourceId;
    if (!sourceId) {
      return fail(res, 400, 'SOURCE_ID_REQUIRED', 'sourceId is required');
    }

    const rawWindow = typeof req.query.windowMinutes === 'string' ? req.query.windowMinutes : undefined;
    let windowMinutes = NODE_ACTIVITY_DEFAULT_WINDOW;
    if (rawWindow !== undefined && rawWindow !== '') {
      const n = Number(rawWindow);
      if (!(NODE_ACTIVITY_WINDOWS as readonly number[]).includes(n)) {
        return fail(res, 400, 'INVALID_WINDOW', `windowMinutes must be one of ${NODE_ACTIVITY_WINDOWS.join(', ')}`);
      }
      windowMinutes = n;
    }

    const rawTransport = typeof req.query.transport === 'string' && req.query.transport !== '' ? req.query.transport : 'rf';
    if (rawTransport !== 'all' && rawTransport !== 'rf' && rawTransport !== 'udp' && rawTransport !== 'mqtt') {
      return fail(res, 400, 'INVALID_TRANSPORT', 'transport must be one of all, rf, udp, mqtt');
    }
    const transportClass = rawTransport === 'all' ? undefined : (rawTransport as NodeTransportClass);

    const windowStart = Date.now() - windowMinutes * 60_000;

    // A MeshCore source reads its own packet log; the transport filter has no
    // meaning there (every row is an RF reception), so rf and all agree.
    const source = await databaseService.sources.getSource(sourceId);
    if (source && isAnyMeshCoreSourceType(source.type)) {
      return await respondMeshCoreNodeActivity(req, res, sourceId, windowStart);
    }

    if (!(await packetLogService.isEnabled())) {
      return ok(res, { enabled: false, windowStart, coverageStart: null, truncated: false, nodes: [] });
    }

    const permReq = req as typeof req & { isAdmin?: boolean; allowedChannels?: Set<number>; canReadMessages?: boolean };
    const visibility = permReq.isAdmin
      ? undefined
      : await withConsentExclusion({
          allowedChannels: [...(permReq.allowedChannels ?? [])],
          canReadMessages: permReq.canReadMessages === true,
        }, req.user, sourceId);

    // getLocalNodeInfo() is on ISourceManager, so this is safe for any source
    // type. packet_log only holds Meshtastic rows, so a MeshCore or missing
    // manager just means nothing extra is excluded.
    const localNodeNum = sourceManagerRegistry.getManager(sourceId)?.getLocalNodeInfo()?.nodeNum ?? null;

    const [nodes, coverageStart] = await Promise.all([
      databaseService.getNodeActivityAsync({ sourceId, since: windowStart, localNodeNum, transportClass, visibility }),
      databaseService.getOldestPacketTimestampAsync(),
    ]);

    return ok(res, {
      enabled: true,
      windowStart,
      coverageStart,
      truncated: coverageStart !== null && coverageStart > windowStart,
      nodes,
    });
  } catch (error) {
    logger.error('❌ Error fetching node activity:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Internal server error');
  }
});

/**
 * GET /api/packets/traffic-management/replay (#5670)
 *
 * What-if for the local node's Traffic Management module: of the packets in
 * this source's log, which would position dedup and rate limit have dropped
 * with the proposed (tighter) settings? Read-only: it reads the local
 * database and the manager's cached config. Nothing is sent to the node and
 * nothing is saved.
 *
 * Query: `sourceId` (required), `positionMinIntervalSecs`,
 * `rateLimitWindowSecs`, `rateLimitMaxPackets` (whole numbers >= 0).
 *
 * Permissions, all on the NAMED source:
 *   - `packetmonitor:read` — it reads that source's packet log;
 *   - `configuration:read` — it reads that source's Traffic Management config,
 *     the same grant `GET /api/config/current` asks for. That gate also
 *     refuses a source with no Meshtastic device (MQTT, MeshCore, a TCP source
 *     that is not connected) after the permission check.
 * Senders are named only when the caller may already see that node on this
 * source (`loadNodeViewAccess`); a port is named only for packets whose
 * content the caller could see in the Packet Monitor. The rest are counted
 * under "other".
 *
 * Response: ok() envelope around `TrafficReplayResponse`. A rule the replay
 * cannot estimate comes back as `status: 'cannot_estimate'` with a reason,
 * never as a zero.
 */
const requireReplaySourceId: RequestHandler = (req, res, next) => {
  if (typeof req.query.sourceId !== 'string' || req.query.sourceId === '') {
    fail(res, 400, 'SOURCE_ID_REQUIRED', 'sourceId is required');
    return;
  }
  next();
};

/**
 * A whole number >= 0 that fits the firmware's uint32, or null. Two steps on
 * purpose: the pattern rejects signs, decimals and exponents, and the range
 * check rejects the 10-digit values above 4294967295.
 */
function parseReplaySetting(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) return null;
  const n = Number(value);
  return n <= 0xffffffff ? n : null;
}

router.get(
  '/traffic-management/replay',
  requireReplaySourceId,
  requirePermission('packetmonitor', 'read', { sourceIdFrom: 'query', requireSourceId: true }),
  requireDeviceSourcePermission('configuration', 'read', 'query', 'Traffic Management estimates'),
  async (req, res) => {
    try {
      const { sourceId, manager } = getDeviceSourceTarget(req);

      const positionMinIntervalSecs = parseReplaySetting(req.query.positionMinIntervalSecs);
      const rateLimitWindowSecs = parseReplaySetting(req.query.rateLimitWindowSecs);
      const rateLimitMaxPackets = parseReplaySetting(req.query.rateLimitMaxPackets);
      if (positionMinIntervalSecs === null || rateLimitWindowSecs === null || rateLimitMaxPackets === null) {
        return fail(
          res,
          400,
          'INVALID_SETTINGS',
          'positionMinIntervalSecs, rateLimitWindowSecs and rateLimitMaxPackets must be whole numbers from 0 to 4294967295',
        );
      }

      const user = req.user ?? null;
      const nodeAccess = await loadNodeViewAccess(user);
      const isAdmin = user?.isAdmin === true;
      const permissions = user && !isAdmin ? await databaseService.getUserPermissionSetAsync(user.id, sourceId) : {};

      const result = await runTrafficReplay({
        sourceId,
        manager,
        proposed: { positionMinIntervalSecs, rateLimitWindowSecs, rateLimitMaxPackets },
        nodeAccess,
        packetAccess: {
          isAdmin,
          allowedChannels: getAllowedChannels(permissions),
          canReadMessages: permissions.messages?.read === true,
        },
      });
      return ok(res, result);
    } catch (error) {
      if (error instanceof TrafficReplayUnavailableError) {
        return fail(res, 409, error.code, error.message);
      }
      logger.error('❌ Error running Traffic Management replay:', error);
      return fail(res, 500, 'INTERNAL_ERROR', 'Internal server error');
    }
  },
);

/**
 * GET /api/packets/relay-nodes
 * Get distinct relay nodes that appear in packet logs (for filter dropdowns)
 */
router.get('/relay-nodes', requirePacketPermissions, async (req, res) => {
  try {
    const sourceId = (req as any).scopedSourceId as string | undefined;
    const perSource = (req as PacketPermReq).perSourceAccess;
    // #6648: without a sourceId a non-admin sees only permitted sources' relays.
    const scopes: Array<string | undefined> = perSource ? [...perSource.keys()] : [sourceId];
    type RelayRow = Awaited<ReturnType<typeof packetLogService.getDistinctRelayNodesAsync>>[number];
    const merged = new Map<number, RelayRow>();
    for (const scope of scopes) {
      // #5156: an anonymous caller's candidate names leave out consent-hidden nodes.
      const hidden = await loadMqttConsentHiddenSet(req.user, scope ? [scope] : undefined);
      const rows = await packetLogService.getDistinctRelayNodesAsync(
        scope,
        hidden.blocksAll(scope) ? 'all' : hidden.nodeNumsFor(scope),
      );
      for (const row of rows) {
        const cur = merged.get(row.relay_node);
        if (!cur) {
          merged.set(row.relay_node, { ...row, matching_nodes: [...row.matching_nodes] });
          continue;
        }
        for (const n of row.matching_nodes) {
          if (!cur.matching_nodes.some((m) => m.longName === n.longName && m.shortName === n.shortName)) {
            cur.matching_nodes.push(n);
          }
        }
      }
    }
    res.json({ relayNodes: [...merged.values()] });
  } catch (error) {
    logger.error('❌ Error fetching relay nodes:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/packets/export
 * Export packet logs as JSONL with optional filtering
 * IMPORTANT: Must be registered before /:id route to avoid route matching conflicts
 */
router.get('/export', requirePacketPermissions, async (req, res) => {
  try {
    const portnum = req.query.portnum ? parseInt(req.query.portnum as string, 10) : undefined;
    const from_node = req.query.from_node ? parseInt(req.query.from_node as string, 10) : undefined;
    const to_node = req.query.to_node ? parseInt(req.query.to_node as string, 10) : undefined;
    const channel = req.query.channel ? parseInt(req.query.channel as string, 10) : undefined;
    const encrypted = req.query.encrypted === 'true' ? true : req.query.encrypted === 'false' ? false : undefined;
    const since = req.query.since ? normalizeSinceToMs(req.query.since as string) : undefined;
    const relay_node = req.query.relay_node === 'unknown' ? 'unknown' as const : req.query.relay_node ? parseInt(req.query.relay_node as string, 10) : undefined;
    const transport_mechanism = req.query.transport_mechanism !== undefined ? parseInt(req.query.transport_mechanism as string, 10) : undefined;

    const isAdmin = (req as any).isAdmin;
    const allowedChannels = (req as any).allowedChannels as Set<number>;
    const canReadMessages = (req as any).canReadMessages as boolean;
    const sourceId = (req as any).scopedSourceId as string | undefined;
    const perSource = (req as PacketPermReq).perSourceAccess;
    const sourceIds = perSource ? [...perSource.keys()] : undefined;

    // Fetch all matching packets (up to configured max)
    const maxCount = await packetLogService.getMaxCount();
    const rawPackets = await packetLogService.getPacketsAsync({
      offset: 0,
      limit: maxCount,
      portnum,
      from_node,
      to_node,
      channel,
      encrypted,
      since,
      relay_node,
      transport_mechanism,
      sourceId,
      sourceIds
    });

    // Filter packets by channel and message permissions
    // #5156: an anonymous caller loses packets from/to consent-hidden nodes.
    const packets = dropPacketsNamingHiddenNodes(
      perSource
        ? filterPacketsPerSource(rawPackets, perSource)
        : filterPacketsByPermissions(rawPackets, allowedChannels, isAdmin, canReadMessages),
      await loadMqttConsentHiddenSet(req.user, sourceId ? [sourceId] : sourceIds),
      sourceId,
    );

    // Generate filename with timestamp
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
    const hasActiveFilters = portnum !== undefined ||
                            from_node !== undefined ||
                            to_node !== undefined ||
                            channel !== undefined ||
                            encrypted !== undefined ||
                            since !== undefined ||
                            relay_node !== undefined ||
                            transport_mechanism !== undefined;
    const filterInfo = hasActiveFilters ? '-filtered' : '';
    const filename = `packet-monitor${filterInfo}-${timestamp}.jsonl`;

    // Set headers for file download
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    // Stream packets as JSONL
    for (const packet of packets) {
      res.write(JSON.stringify(packet) + '\n');
    }

    res.end();
    logger.debug(`📥 Exported ${packets.length} packets to ${filename}`);
  } catch (error) {
    logger.error('❌ Error exporting packets:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/packets/:id
 * Get single packet by ID
 * IMPORTANT: Must be registered after more specific routes like /stats and /export
 */
router.get('/:id', requirePacketPermissions, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid packet ID' });
    }

    const packet = await packetLogService.getPacketByIdAsync(id);
    const permReq = req as PacketPermReq;
    const sourceId = permReq.scopedSourceId;
    const isAdmin = permReq.isAdmin === true;
    const perSource = permReq.perSourceAccess;
    const packetSourceId = (packet as { sourceId?: string | null } | null)?.sourceId ?? undefined;
    // #6648: the packet must belong to the named source, or (with no sourceId)
    // to a source the caller can read. Either miss reads as "not found".
    if (
      !packet
      || (sourceId !== undefined && packetSourceId !== sourceId)
      || (!isAdmin && perSource !== undefined && (packetSourceId === undefined || !perSource.has(packetSourceId)))
    ) {
      return res.status(404).json({ error: 'Packet not found' });
    }

    // Check channel and message permissions against the grants on the
    // packet's own source.
    const access = perSource && packetSourceId ? perSource.get(packetSourceId) : undefined;
    const allowedChannels = access?.allowedChannels ?? permReq.allowedChannels ?? new Set<number>();
    const canReadMessages = access?.canReadMessages ?? permReq.canReadMessages === true;
    // #5156: a packet from/to a consent-hidden node reads as not permitted.
    const filtered = dropPacketsNamingHiddenNodes(
      filterPacketsByPermissions([packet], allowedChannels, isAdmin, canReadMessages),
      await loadMqttConsentHiddenSet(req.user, packetSourceId ? [packetSourceId] : undefined),
      packetSourceId,
    );
    if (filtered.length === 0) {
      return res.status(403).json({ error: 'You do not have permission to view this packet' });
    }

    res.json(packet);
  } catch (error) {
    logger.error('❌ Error fetching packet:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /api/packets
 * Clear all packet logs (admin only)
 */
router.delete('/', requirePacketPermissions, async (req, res) => {
  try {
    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;

    if (!isAdmin) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'Only administrators can clear packet logs'
      });
    }

    const deletedCount = await packetLogService.clearPacketsAsync();
    logger.info(`🧹 Admin ${user.username} cleared ${deletedCount} packet logs`);

    // Log to audit log
    void databaseService.auditLogAsync(
      user.id,
      'packets_cleared',
      'packetmonitor',
      `Cleared ${deletedCount} packet log entries`,
      req.ip || null
    );

    res.json({
      message: 'Packet logs cleared successfully',
      deletedCount
    });
  } catch (error) {
    logger.error('❌ Error clearing packet logs:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
