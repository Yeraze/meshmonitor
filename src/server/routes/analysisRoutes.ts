/**
 * Analysis Routes
 *
 * Cross-source endpoints for the /analysis workspace. Each handler:
 *  1. Resolves the requesting user's permitted source IDs (admin = all
 *     enabled; otherwise filtered via checkPermissionAsync(uid, 'nodes',
 *     'read', sourceId)).
 *  2. Intersects with the optional `sources` query param.
 *  3. Delegates to AnalysisRepository.
 *
 * The page itself is public; data filtering happens here, mirroring
 * unifiedRoutes.ts.
 */
import { Router, Request, Response } from 'express';
import databaseService from '../../services/database.js';
import { ALL_SOURCES } from '../../db/repositories/index.js';
import { optionalAuth, requirePermission } from '../auth/authMiddleware.js';
import { logger } from '../../utils/logger.js';
import { ok, fail } from '../utils/apiResponse.js';
import mqttPacketLogService from '../services/mqttPacketLogService.js';
import type {
  ViolationGatewaySort,
  ViolationListSort,
  MqttViolationGateway,
  DbMqttOkToMqttViolation,
} from '../../db/repositories/mqttOkToMqttViolations.js';
import type { DbMqttPacket } from '../../db/repositories/mqttPacketLog.js';
import {
  identifySolarNodes,
  buildNodeNameMap,
  summarizeSolarProduction,
  computeSolarForecast,
  type SolarTelemetryRow,
  type NodeNameLookup,
} from '../services/solarAnalysis.js';
import { parseGatewayNodeNum } from '../utils/okToMqtt.js';
import { resolvePermittedSourceIds, parseSourcesParam } from '../utils/permittedSources.js';
import {
  buildPositionFilter,
  buildMeshCorePositionFilter,
  loadMeshCoreNodesBySource,
} from '../utils/positionVisibility.js';
import { loadSourcePermissions } from '../utils/sourcePermissions.js';
import { nodeNumFromPubkey } from '../../utils/meshcoreNodeNum.js';
import {
  MESHCORE_SOLAR_TYPES,
  meshCoreSolarRows,
  meshCoreNameLookups,
  type MeshCoreTelemetryInput,
} from '../services/solarTelemetryAdapter.js';
import { resolveLocalNodeNums } from '../utils/localNodeNums.js';
import { getSolarSeriesForNodes, type SolarNodeRef } from '../utils/solarNodeCell.js';
import {
  classifySourceBrokerAddress,
  combineBrokerClasses,
  type BrokerAddressClass,
} from '../utils/privateBrokerAddress.js';
import { loadMqttConsentHiddenSet, tracerouteNamesHiddenNode, dropRowsNamingHiddenNodes } from '../utils/mqttConsentVisibility.js';
import { MESHCORE_MQTT_FED_SOURCE_TYPES } from '../../utils/meshcoreSourceTypes.js';

const router = Router();
router.use(optionalAuth());

function clampPageSize(raw: unknown): number {
  const n = parseInt(String(raw ?? '500'), 10);
  if (!Number.isFinite(n) || n <= 0) return 500;
  return Math.min(n, 2000);
}

function parseSinceMs(raw: unknown): number {
  const n = parseInt(String(raw ?? '0'), 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

// ── ok_to_mqtt violation detection (#4114) ──────────────────────────────────
//
// Two new helpers below (`parseUntilMs`, `parseLookbackDays`, `parseBoolParam`)
// are genuinely new — there is no `parseUntilMs`/`parseLookbackDays`/
// `parseBoolParam` under any similar name elsewhere in this file. `parseLookbackDays`
// deliberately accepts BOTH `lookbackDays` and `lookback_days` spellings so it does
// not become a third convention alongside the solar handlers' inline
// `lookback_days` parser (clamp 1..90) below, which is intentionally left
// untouched — see MQTT_OK_TO_MQTT_PHASE1_SPEC.md §3.17.

function parseUntilMs(raw: unknown): number {
  const n = parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function parseLookbackDays(raw: unknown): number {
  const n = parseInt(String(raw ?? '7'), 10);
  if (!Number.isFinite(n)) return 7;
  return Math.min(Math.max(n, 1), 365);
}

function parseBoolParam(raw: unknown): boolean {
  return raw === 'true' || raw === '1';
}

const VIOLATION_GATEWAY_SORTS = ['violationCount', 'lastSeen', 'distinctOriginators', 'gatewayId'] as const;
const VIOLATION_LIST_SORTS = ['timestamp', 'fromNode', 'gatewayId'] as const;

/**
 * Cap on the pre-merge fetch used ONLY by the `includeUnknown=true` path
 * (#4330). It bounds `getGatewaySummary`/`getViolations`'s "confirmed" fetch
 * and `getSuspectedViolations`'s "suspected" fetch before they are merged and
 * re-sorted in JS — a merge that cannot be pushed into SQL because the two
 * sides come from different tables (see the handler doc comments). It plays
 * NO role in the default `includeUnknown=false` path, which pages entirely
 * in SQL and is uncapped. Exposed to the frontend as `scanCap` so it never
 * hardcodes the number independently.
 */
const API_SCAN_CAP = 2000;

/** Row shape for the merged `/mqtt-violations/gateways` response. */
interface ViolationGatewayRow extends MqttViolationGateway {
  suspectedCount: number;
  sourceIds: string[];
  gatewayLongName: string | null;
  gatewayShortName: string | null;
  /** See {@link attachBrokerClass} — additive, computed from `sourceIds`. */
  brokerClass: BrokerAddressClass;
}

/** Row shape for the merged `/mqtt-violations/packets` response. */
interface ViolationPacketRow {
  id: number | undefined;
  kind: 'confirmed' | 'suspected';
  sourceId: string;
  packetId: number | null;
  fromNode: number | null;
  fromNodeId: string | null;
  fromLongName: string | null;
  fromShortName: string | null;
  gatewayId: string | null;
  gatewayNodeNum: number | null;
  gatewayLongName: string | null;
  gatewayShortName: string | null;
  channelId: string | null;
  portnum: number | null;
  portnumName: string | null;
  bitfield: number | null;
  topic: string | null;
  rxTime: number | null;
  timestamp: number;
  /** See {@link attachBrokerClass} — additive, computed from `sourceId`. */
  brokerClass: BrokerAddressClass;
}

function toViolationPacketRow(
  kind: 'confirmed' | 'suspected',
  row: DbMqttOkToMqttViolation | DbMqttPacket,
  brokerClass: BrokerAddressClass,
): ViolationPacketRow {
  return {
    id: row.id,
    kind,
    sourceId: row.sourceId,
    brokerClass,
    packetId: row.packetId ?? null,
    fromNode: row.fromNode ?? null,
    fromNodeId: row.fromNodeId ?? null,
    // Filled in by attachNodeNames() once the page is known — resolving names
    // per row here would issue one query per row.
    fromLongName: null,
    fromShortName: null,
    gatewayId: row.gatewayId ?? null,
    gatewayNodeNum: row.gatewayNodeNum ?? null,
    gatewayLongName: null,
    gatewayShortName: null,
    channelId: row.channelId ?? null,
    portnum: row.portnum ?? null,
    portnumName: row.portnumName ?? null,
    bitfield: row.bitfield ?? null,
    topic: row.topic ?? null,
    rxTime: row.rxTime ?? null,
    timestamp: row.timestamp,
  };
}

/**
 * nodeNum for a violation row, preferring the stored column and falling back
 * to parsing the `!hex` id.
 *
 * The fallback matters for coverage: `gatewayNodeNum` is null on older rows and
 * on the suspected (packet-log) side, and those are exactly the rows that would
 * otherwise stay bare ids in the report.
 */
function resolveNodeNum(nodeNum: number | null | undefined, id: string | null | undefined): number | null {
  if (typeof nodeNum === 'number') return nodeNum;
  return parseGatewayNodeNum(id);
}

/**
 * Attach display names to a PAGE of violation rows (#4114 follow-up: the report
 * showed bare ids for most nodes).
 *
 * Deliberately runs on the already-paged slice, not the full scan — one extra
 * query per request bounded by the page size, rather than by however many rows
 * the window matched. Scoped to `sourceIds` (the caller's permitted sources) so
 * a name cannot leak in from a source the user has no access to.
 *
 * Names are additive: every existing field keeps its meaning, and a nodeNum
 * with no NodeInfo on any permitted source simply stays null, leaving the
 * client's existing id rendering untouched.
 */
async function attachNodeNames<
  T extends {
    gatewayId?: string | null;
    gatewayNodeNum?: number | null;
    gatewayLongName: string | null;
    gatewayShortName: string | null;
    fromNode?: number | null;
    fromNodeId?: string | null;
    fromLongName?: string | null;
    fromShortName?: string | null;
  },
>(rows: T[], sourceIds: string[]): Promise<T[]> {
  if (rows.length === 0 || sourceIds.length === 0) return rows;

  const wanted = new Set<number>();
  for (const row of rows) {
    const gw = resolveNodeNum(row.gatewayNodeNum, row.gatewayId);
    if (gw != null) wanted.add(gw);
    const from = resolveNodeNum(row.fromNode, row.fromNodeId);
    if (from != null) wanted.add(from);
  }
  if (wanted.size === 0) return rows;

  let names: Map<number, { longName: string | null; shortName: string | null }>;
  try {
    names = await databaseService.nodes.getNodeNamesByNums(Array.from(wanted), sourceIds);
  } catch (error) {
    // Names are a display nicety; a lookup failure must not take down a report
    // that is otherwise fully populated.
    logger.warn('mqtt-violations: node name lookup failed, falling back to ids:', error);
    return rows;
  }

  return rows.map((row) => {
    const gw = resolveNodeNum(row.gatewayNodeNum, row.gatewayId);
    const gwNames = gw != null ? names.get(gw) : undefined;
    const from = resolveNodeNum(row.fromNode, row.fromNodeId);
    const fromNames = from != null ? names.get(from) : undefined;
    return {
      ...row,
      gatewayLongName: gwNames?.longName ?? null,
      gatewayShortName: gwNames?.shortName ?? null,
      ...(('fromLongName' in row)
        ? { fromLongName: fromNames?.longName ?? null, fromShortName: fromNames?.shortName ?? null }
        : {}),
    };
  });
}

/**
 * Build a `sourceId -> brokerClass` map for one request (#4982), classifying
 * each source's configured broker address (see `privateBrokerAddress.ts`).
 * One `getAllSources()` scan regardless of row count — deliberately not a
 * per-row lookup, mirroring `attachNodeNames`'s batching rationale.
 *
 * A source not on record (deleted between the violation being recorded and
 * this request) is simply absent from the returned map; callers fall back to
 * `'unknown'` via `?? 'unknown'` when reading it.
 */
async function buildBrokerClassMap(sourceIds: string[]): Promise<Map<string, BrokerAddressClass>> {
  const map = new Map<string, BrokerAddressClass>();
  if (sourceIds.length === 0) return map;

  const wanted = new Set(sourceIds);
  let sources: Awaited<ReturnType<typeof databaseService.sources.getAllSources>>;
  try {
    sources = await databaseService.sources.getAllSources();
  } catch (error) {
    // Broker classification is a display nicety; a lookup failure must not
    // take down a report that is otherwise fully populated. Every row simply
    // falls back to 'unknown' via the caller's `?? 'unknown'`.
    logger.warn('mqtt-violations: source lookup failed, broker class unknown for all rows:', error);
    return map;
  }

  for (const source of sources) {
    if (!wanted.has(source.id)) continue;
    map.set(source.id, classifySourceBrokerAddress(source.type, source.config));
  }
  return map;
}

/** Combine a gateway row's per-source classes into one — see `combineBrokerClasses`. */
function gatewayBrokerClass(
  map: Map<string, BrokerAddressClass>,
  sourceIds: string[],
): BrokerAddressClass {
  return combineBrokerClasses(sourceIds.map((id) => map.get(id) ?? 'unknown'));
}

/** Source types whose rows live in the `meshcore_*` tables. */
const MESHCORE_SOURCE_TYPES = new Set<string>(['meshcore', ...MESHCORE_MQTT_FED_SOURCE_TYPES]);

/** The subset of `sourceIds` that are MeshCore sources. */
async function meshCoreSourceIdsAmong(sourceIds: string[]): Promise<string[]> {
  if (sourceIds.length === 0) return [];
  const wanted = new Set(sourceIds);
  const all = await databaseService.sources.getAllSources();
  return all.filter((s) => wanted.has(s.id) && MESHCORE_SOURCE_TYPES.has(String(s.type))).map((s) => s.id);
}

/**
 * One visibility predicate for Map Analysis position rows: a MeshCore row
 * (carries `publicKey`) goes through `buildMeshCorePositionFilter`, any other
 * through `buildPositionFilter`. Both share one `loadSourcePermissions` read.
 */
async function buildCombinedPositionFilter(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches buildPositionFilter's req.user signature
  user: any,
  sourceIds: string[],
): Promise<(row: { sourceId: string; nodeNum: number; publicKey?: string }) => boolean> {
  const mcIds = await meshCoreSourceIdsAmong(sourceIds);
  const mcSet = new Set(mcIds);
  const mtIds = sourceIds.filter((id) => !mcSet.has(id));
  const grants = await loadSourcePermissions(user ?? null);
  const [mtFilter, mcFilter] = await Promise.all([
    buildPositionFilter(user, mtIds, undefined, grants),
    buildMeshCorePositionFilter(user, mcIds, undefined, grants),
  ]);
  return (row) =>
    row.publicKey
      ? mcFilter({ sourceId: row.sourceId, publicKey: row.publicKey })
      : mtFilter({ sourceId: row.sourceId, nodeNum: row.nodeNum });
}

router.get('/positions', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const permitted = await resolvePermittedSourceIds(req);
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested
      ? permitted.filter((id) => requested.includes(id))
      : permitted;

    const result = await databaseService.analysis.getPositions({
      sourceIds,
      sinceMs: parseSinceMs(req.query.since),
      pageSize: clampPageSize(req.query.pageSize),
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : null,
      meshcoreSourceIds: await meshCoreSourceIdsAmong(sourceIds),
    });

    // Enforce per-channel viewOnMap and positionOverrideIsPrivate gates,
    // matching the checks the main map and v1/position-history already apply.
    const posFilter = await buildCombinedPositionFilter(user, sourceIds);
    result.items = result.items.filter(posFilter);

    res.json(result);
  } catch (error) {
    logger.error('Error in GET /api/analysis/positions:', error);
    res.status(500).json({ error: 'Failed to fetch positions' });
  }
});

router.get('/traceroutes', async (req: Request, res: Response) => {
  try {
    const permitted = await resolvePermittedSourceIds(req, 'traceroute');
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested
      ? permitted.filter((id) => requested.includes(id))
      : permitted;
    const result = await databaseService.analysis.getTraceroutes({
      sourceIds,
      sinceMs: parseSinceMs(req.query.since),
      pageSize: clampPageSize(req.query.pageSize),
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : null,
    });
    // #5156: an anonymous caller loses routes naming a consent-hidden node.
    const hidden = await loadMqttConsentHiddenSet(req.user, sourceIds);
    if (hidden.active) {
      result.items = result.items.filter((tr) => !tracerouteNamesHiddenNode(hidden, tr.sourceId, tr));
    }
    res.json(result);
  } catch (error) {
    logger.error('Error in GET /api/analysis/traceroutes:', error);
    res.status(500).json({ error: 'Failed to fetch traceroutes' });
  }
});

router.get('/neighbors', async (req: Request, res: Response) => {
  try {
    const permitted = await resolvePermittedSourceIds(req);
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested
      ? permitted.filter((id) => requested.includes(id))
      : permitted;
    const result = await databaseService.analysis.getNeighbors({
      sourceIds,
      sinceMs: parseSinceMs(req.query.since),
    });
    // #5156: an anonymous caller loses edges touching a consent-hidden node.
    result.items = dropRowsNamingHiddenNodes(
      result.items,
      await loadMqttConsentHiddenSet(req.user, sourceIds),
      (row) => row.sourceId,
      (row) => [row.nodeNum, row.neighborNum],
    );
    res.json(result);
  } catch (error) {
    logger.error('Error in GET /api/analysis/neighbors:', error);
    res.status(500).json({ error: 'Failed to fetch neighbors' });
  }
});

// In-memory cache for coverage-grid responses. Coverage grids are expensive
// to compute (binning thousands of pivoted fixes) and rarely change at
// minute-scale, so we cache by (sourceIds, since, zoom) for 5 minutes.
const coverageCache = new Map<string, { at: number; data: unknown }>();
const COVERAGE_TTL_MS = 5 * 60_000;

router.get('/coverage-grid', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;
    const permitted = await resolvePermittedSourceIds(req);
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested
      ? permitted.filter((id) => requested.includes(id))
      : permitted;
    const sinceMs = parseSinceMs(req.query.since);
    const zoom = parseInt(String(req.query.zoom ?? '12'), 10) || 12;

    // Cache only for admin requests — non-admin results vary by user permissions.
    const key = `${sourceIds.slice().sort().join(',')}|${sinceMs}|${zoom}`;
    if (isAdmin) {
      const cached = coverageCache.get(key);
      if (cached && Date.now() - cached.at < COVERAGE_TTL_MS) {
        res.json(cached.data);
        return;
      }
    }

    // Enforce the same per-channel viewOnMap / positionOverrideIsPrivate gates
    // that /positions applies — pre-built as a synchronous predicate so it can
    // be applied inside getCoverageGrid's internal pagination loop.
    const posFilter = await buildCombinedPositionFilter(user, sourceIds);
    const result = await databaseService.analysis.getCoverageGrid({
      sourceIds,
      sinceMs,
      zoom,
      postFilter: posFilter,
      meshcoreSourceIds: await meshCoreSourceIdsAmong(sourceIds),
    });

    if (isAdmin) {
      coverageCache.set(key, { at: Date.now(), data: result });
    }
    res.json(result);
  } catch (error) {
    logger.error('Error in GET /api/analysis/coverage-grid:', error);
    res.status(500).json({ error: 'Failed to fetch coverage grid' });
  }
});

/**
 * The operator's manual solar classifications (#3195), narrowed to nodes the
 * requester can see on at least one permitted source.
 *
 * The overrides table is global and keyed by nodeNum, so without this filter a
 * user scoped to one source could learn node numbers from a source they are
 * not allowed to read — the analysis lists a node marked "solar" even when it
 * has no telemetry in the window.
 */
async function visibleSolarOverrides(
  allNodes: Array<{ nodeNum: unknown; sourceId?: unknown }>,
  sourceIds: string[],
): Promise<Map<number, boolean>> {
  const permitted = new Set(sourceIds);
  const visible = new Set<number>();
  for (const n of allNodes) {
    if (typeof n.sourceId === 'string' && permitted.has(n.sourceId)) visible.add(Number(n.nodeNum));
  }
  const all = await databaseService.solarNodeOverrides.getMapAsync();
  return new Map([...all].filter(([nodeNum]) => visible.has(nodeNum)));
}

/**
 * MeshCore telemetry rows, node names and visible-node list for the solar
 * handlers (#6260). Only permitted MeshCore sources are read, so no other
 * source's names or rows reach the caller.
 */
async function loadMeshCoreSolarInputs(sourceIds: string[], sinceMs: number) {
  const mcIds = await meshCoreSourceIdsAmong(sourceIds);
  if (mcIds.length === 0) {
    return { rows: [], nodes: [] as Array<{ sourceId: string; publicKey: string; name: string | null }> };
  }
  const [telemetry, nodesBySource] = await Promise.all([
    databaseService.telemetry.getTelemetryByTypesSince([...MESHCORE_SOLAR_TYPES], sinceMs, mcIds),
    loadMeshCoreNodesBySource(mcIds),
  ]);
  const rows = meshCoreSolarRows(telemetry as unknown as MeshCoreTelemetryInput[]);
  const nodes = [...nodesBySource].flatMap(([sourceId, list]) =>
    list.map((n) => ({ sourceId, publicKey: n.publicKey, name: n.name ?? null })),
  );
  return { rows, nodes };
}

/** Stored Open-Meteo sunlight reaches back this far (the service's retention). */
const SOLAR_SERIES_PAST_S = 30 * 86_400;
/** ... and this far ahead (today plus the forecast days). */
const SOLAR_SERIES_AHEAD_S = 3 * 86_400;

/**
 * Where each solar node can be read for its Open-Meteo cell (#6523): every
 * permitted, non-hidden Meshtastic row for that nodeNum, then its MeshCore
 * rows. `getSolarSeriesForNodes` applies the position gate per candidate.
 */
function solarNodeRefs(
  nodeNums: Iterable<number>,
  allNodes: Array<{ nodeNum: unknown; sourceId?: unknown }>,
  mcNodes: Array<{ sourceId: string; publicKey: string }>,
  sourceIds: string[],
  hidden: { hides: (sourceId: string | null, nodeNum: number) => boolean },
): Map<number, SolarNodeRef[]> {
  const wanted = new Set(nodeNums);
  const permitted = new Set(sourceIds);
  const refs = new Map<number, SolarNodeRef[]>();
  const add = (nodeNum: number, ref: SolarNodeRef) => {
    const list = refs.get(nodeNum) ?? [];
    list.push(ref);
    refs.set(nodeNum, list);
  };
  for (const n of allNodes) {
    const nodeNum = Number(n.nodeNum);
    if (!wanted.has(nodeNum) || typeof n.sourceId !== 'string' || !permitted.has(n.sourceId)) continue;
    if (hidden.hides(n.sourceId, nodeNum)) continue;
    add(nodeNum, { sourceId: n.sourceId, nodeId: `!${(nodeNum >>> 0).toString(16).padStart(8, '0')}` });
  }
  for (const n of mcNodes) {
    const nodeNum = nodeNumFromPubkey(n.publicKey);
    if (wanted.has(nodeNum) && permitted.has(n.sourceId)) add(nodeNum, { sourceId: n.sourceId, nodeId: n.publicKey });
  }
  return refs;
}

/**
 * GET /api/analysis/solar-nodes
 *
 * Identifies likely solar-powered nodes by analyzing battery and voltage
 * telemetry over a lookback window. Filters telemetry by the requesting
 * user's permitted source IDs (admin = all enabled sources).
 */
router.get('/solar-nodes', async (req: Request, res: Response) => {
  try {
    const lookbackDays = (() => {
      const n = parseInt(String(req.query.lookback_days ?? '7'), 10);
      if (!Number.isFinite(n)) return 7;
      return Math.min(Math.max(n, 1), 90);
    })();

    const permitted = await resolvePermittedSourceIds(req);
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested
      ? permitted.filter((id) => requested.includes(id))
      : permitted;

    const sinceMs = Date.now() - lookbackDays * 24 * 3600_000;

    // INA voltage channels — covers ch1Voltage, ch2Voltage, ch3Voltage variants
    // recorded by the firmware.
    const telemetryTypes = [
      'batteryLevel',
      'voltage',
      'ch1Voltage',
      'ch2Voltage',
      'ch3Voltage',
    ];

    // An empty permitted set means no rows: passing `undefined` would drop
    // the source filter and return every source's telemetry (#6648).
    const telemetryRows = sourceIds.length > 0
      ? await databaseService.telemetry.getTelemetryByTypesSince(telemetryTypes, sinceMs, sourceIds)
      : [];

    // #5156: an anonymous caller loses consent-hidden nodes' telemetry.
    const hidden = await loadMqttConsentHiddenSet(req.user, sourceIds);
    const rows: SolarTelemetryRow[] = telemetryRows
      .filter((r: any) => typeof r.value === 'number' && r.value !== null)
      .filter((r: any) => !hidden.hides(r.sourceId ?? null, r.nodeNum))
      .map((r: any) => ({
        nodeNum: Number(r.nodeNum),
        telemetryType: String(r.telemetryType),
        timestamp: Number(r.timestamp),
        value: Number(r.value),
      }));

    // intentional cross-source: node name map for display purposes spans all sources
    const allNodes = await databaseService.nodes.getAllNodes(ALL_SOURCES);
    const nodeLookup: NodeNameLookup[] = allNodes.map((n: any) => ({
      nodeNum: Number(n.nodeNum),
      longName: n.longName,
      shortName: n.shortName,
    }));

    const mc = await loadMeshCoreSolarInputs(sourceIds, sinceMs);
    rows.push(...mc.rows);
    nodeLookup.push(...meshCoreNameLookups(mc.nodes, nodeLookup));
    const overrides = await visibleSolarOverrides(
      [
        ...allNodes.filter((n) => !hidden.hides((n as { sourceId?: string | null }).sourceId, n.nodeNum)),
        ...mc.nodes.map((n) => ({ nodeNum: nodeNumFromPubkey(n.publicKey), sourceId: n.sourceId })),
      ],
      sourceIds,
    );
    const result = identifySolarNodes(rows, nodeLookup, lookbackDays, overrides);
    const nodeNames = buildNodeNameMap(nodeLookup);
    result.manual_overrides = [...overrides].map(([nodeNum, isSolar]) => ({
      node_num: nodeNum,
      node_name: nodeNames.get(nodeNum) ?? `!${(nodeNum >>> 0).toString(16).padStart(8, '0')}`,
      is_solar: isSolar,
    }));

    // Overlay (#6523): each node's hourly Open-Meteo sunlight (W/m²) at its
    // own grid cell, under its battery line. A node whose position the
    // caller cannot see gets none.
    try {
      const series = await getSolarSeriesForNodes(
        req.user,
        solarNodeRefs(result.solar_nodes.map((n) => n.node_num), allNodes, mc.nodes, sourceIds, hidden),
        Math.floor(sinceMs / 1000),
        Math.floor(Date.now() / 1000) + SOLAR_SERIES_AHEAD_S,
      );
      for (const node of result.solar_nodes) {
        const rows = series.get(node.node_num);
        if (rows) node.solar_production = summarizeSolarProduction(rows);
      }
    } catch (e) {
      logger.warn('Failed to load solar irradiance for analysis overlay:', e);
    }

    res.json(result);
  } catch (error) {
    logger.error('Error in GET /api/analysis/solar-nodes:', error);
    res.status(500).json({ error: 'Failed to analyze solar nodes' });
  }
});

/**
 * GET /api/analysis/solar-forecast
 *
 * For each detected solar node, compares the Open-Meteo sunlight forecast at
 * its own grid cell to that cell's stored past days (#6523) and simulates the
 * node's battery state across the forecast horizon. Returns nodes predicted to drop below the at-risk threshold so
 * operators can intervene before they go offline.
 */
router.get('/solar-forecast', async (req: Request, res: Response) => {
  try {
    const lookbackDays = (() => {
      const n = parseInt(String(req.query.lookback_days ?? '7'), 10);
      if (!Number.isFinite(n)) return 7;
      return Math.min(Math.max(n, 1), 90);
    })();

    const permitted = await resolvePermittedSourceIds(req);
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested
      ? permitted.filter((id) => requested.includes(id))
      : permitted;

    const sinceMs = Date.now() - lookbackDays * 24 * 3600_000;
    const telemetryTypes = [
      'batteryLevel',
      'voltage',
      'ch1Voltage',
      'ch2Voltage',
      'ch3Voltage',
    ];

    // An empty permitted set means no rows: passing `undefined` would drop
    // the source filter and return every source's telemetry (#6648).
    const telemetryRows = sourceIds.length > 0
      ? await databaseService.telemetry.getTelemetryByTypesSince(telemetryTypes, sinceMs, sourceIds)
      : [];

    // #5156: an anonymous caller loses consent-hidden nodes' telemetry.
    const hidden = await loadMqttConsentHiddenSet(req.user, sourceIds);
    const rows: SolarTelemetryRow[] = telemetryRows
      .filter((r: any) => typeof r.value === 'number' && r.value !== null)
      .filter((r: any) => !hidden.hides(r.sourceId ?? null, r.nodeNum))
      .map((r: any) => ({
        nodeNum: Number(r.nodeNum),
        telemetryType: String(r.telemetryType),
        timestamp: Number(r.timestamp),
        value: Number(r.value),
      }));

    // intentional cross-source: node name map for display purposes spans all sources
    const allNodes = await databaseService.nodes.getAllNodes(ALL_SOURCES);
    const nodeLookup: NodeNameLookup[] = allNodes.map((n: any) => ({
      nodeNum: Number(n.nodeNum),
      longName: n.longName,
      shortName: n.shortName,
    }));

    const mc = await loadMeshCoreSolarInputs(sourceIds, sinceMs);
    rows.push(...mc.rows);
    nodeLookup.push(...meshCoreNameLookups(mc.nodes, nodeLookup));
    const overrides = await visibleSolarOverrides(
      [
        ...allNodes.filter((n) => !hidden.hides((n as { sourceId?: string | null }).sourceId, n.nodeNum)),
        ...mc.nodes.map((n) => ({ nodeNum: nodeNumFromPubkey(n.publicKey), sourceId: n.sourceId })),
      ],
      sourceIds,
    );
    const analysis = identifySolarNodes(rows, nodeLookup, lookbackDays, overrides);

    // Each node's stored past days (history) plus today and the forecast days.
    const nowSec = Math.floor(Date.now() / 1000);
    const series = await getSolarSeriesForNodes(
      req.user,
      solarNodeRefs(analysis.solar_nodes.map((n) => n.node_num), allNodes, mc.nodes, sourceIds, hidden),
      nowSec - SOLAR_SERIES_PAST_S,
      nowSec + SOLAR_SERIES_AHEAD_S,
    );

    const forecast = computeSolarForecast(analysis, series);
    res.json(forecast);
  } catch (error) {
    logger.error('Error in GET /api/analysis/solar-forecast:', error);
    res.status(500).json({ error: 'Failed to compute solar forecast' });
  }
});

/**
 * PUT /api/analysis/solar-overrides/:nodeNum
 *
 * Set or clear the operator's manual solar classification for a node (#3195).
 * Body: `{ isSolar: true | false | null }` — `null` clears the override and
 * returns the node to auto-detection.
 *
 * Global: the flag describes the physical node's hardware, not one source, so
 * it takes the same global `settings:write` grant as other deployment-wide
 * configuration.
 */
router.put(
  '/solar-overrides/:nodeNum',
  requirePermission('settings', 'write'),
  async (req: Request, res: Response) => {
    const raw = req.params.nodeNum;
    const nodeNum = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(nodeNum) || nodeNum < 0 || nodeNum > 0xffffffff) {
      return fail(res, 400, 'INVALID_NODE_NUM', 'nodeNum must be an unsigned 32-bit integer');
    }
    const isSolar = req.body?.isSolar;
    if (isSolar !== true && isSolar !== false && isSolar !== null) {
      return fail(res, 400, 'INVALID_SOLAR_OVERRIDE', 'isSolar must be true, false, or null');
    }
    try {
      if (isSolar === null) {
        await databaseService.solarNodeOverrides.clearAsync(nodeNum);
        logger.info(`[AnalysisRoutes] Solar override cleared for node ${nodeNum}`);
        return ok(res, { nodeNum, isSolar: null });
      }
      const saved = await databaseService.solarNodeOverrides.setAsync(nodeNum, isSolar, req.user?.username ?? null);
      logger.info(`[AnalysisRoutes] Solar override for node ${nodeNum} set to ${isSolar ? 'solar' : 'not solar'}`);
      return ok(res, saved);
    } catch (error) {
      logger.error('Error in PUT /api/analysis/solar-overrides:', error);
      return fail(res, 500, 'SOLAR_OVERRIDE_FAILED', 'Failed to save solar override');
    }
  },
);

router.get('/hop-counts', async (req: Request, res: Response) => {
  try {
    const permitted = await resolvePermittedSourceIds(req);
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested
      ? permitted.filter((id) => requested.includes(id))
      : permitted;
    const localNodeNums = await resolveLocalNodeNums(sourceIds);
    const meshcoreSourceIds = await meshCoreSourceIdsAmong(sourceIds);
    const result = await databaseService.analysis.getHopCounts({ sourceIds, localNodeNums, meshcoreSourceIds });
    // #5156: an anonymous caller loses consent-hidden nodes (Meshtastic rows only).
    result.entries = dropRowsNamingHiddenNodes(
      result.entries,
      await loadMqttConsentHiddenSet(req.user, sourceIds),
      (row) => row.sourceId,
      (row) => (row.publicKey ? [] : [row.nodeNum]),
    );
    res.json(result);
  } catch (error) {
    logger.error('Error in GET /api/analysis/hop-counts:', error);
    res.status(500).json({ error: 'Failed to fetch hop counts' });
  }
});

/**
 * GET /api/analysis/mqtt-violations/gateways
 *
 * Per-gateway `ok_to_mqtt` violation summary (#4114). Confirmed violations
 * come from the durable `mqtt_ok_to_mqtt_violations` table (90-day
 * retention, independent of the packet monitor). "Suspected" rows
 * (`includeUnknown=true`) come from `mqtt_packet_log` instead — bounded by
 * that table's much shorter retention window and gated on
 * `mqtt_packet_log_enabled` — so the response reports `suspectedAvailable`
 * / `suspectedWindowMs` alongside them. See
 * docs/internal/dev-notes/MQTT_OK_TO_MQTT_PHASE1_SPEC.md §2(e)/§3.17.
 */
router.get('/mqtt-violations/gateways', async (req: Request, res: Response) => {
  try {
    const permitted = await resolvePermittedSourceIds(req, 'packetmonitor');
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested ? permitted.filter((id) => requested.includes(id)) : permitted;

    const until = parseUntilMs(req.query.until);
    const lookbackDays = parseLookbackDays(req.query.lookbackDays ?? req.query.lookback_days);
    const hasExplicitSince = typeof req.query.since === 'string' && req.query.since.trim() !== '';
    const since = hasExplicitSince
      ? parseSinceMs(req.query.since)
      : until - lookbackDays * 24 * 60 * 60 * 1000;

    if (since > until) {
      fail(res, 400, 'INVALID_RANGE', 'since must be <= until');
      return;
    }

    const sortRaw = typeof req.query.sort === 'string' ? req.query.sort : 'violationCount';
    if (!(VIOLATION_GATEWAY_SORTS as readonly string[]).includes(sortRaw)) {
      fail(res, 400, 'INVALID_SORT_FIELD', 'Unsupported sort field');
      return;
    }
    const sort = sortRaw as ViolationGatewaySort;

    const dirRaw = typeof req.query.dir === 'string' ? req.query.dir : 'desc';
    if (dirRaw !== 'asc' && dirRaw !== 'desc') {
      fail(res, 400, 'INVALID_SORT_DIRECTION', 'Sort direction must be asc or desc');
      return;
    }
    const dir = dirRaw;

    const includeUnknown = parseBoolParam(req.query.includeUnknown);
    const limit = clampPageSize(req.query.limit);
    const offsetRaw = parseInt(String(req.query.offset ?? '0'), 10);
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

    if (sourceIds.length === 0) {
      ok(res, {
        gateways: [],
        total: 0,
        limit,
        offset,
        since,
        until,
        includeUnknown,
        suspectedAvailable: false,
        suspectedWindowMs: 0,
        sources: [],
        capApplied: false,
        scanCap: API_SCAN_CAP,
      });
      return;
    }

    const rangeQuery = { sourceIds, since, until };

    if (!includeUnknown) {
      // ── Default path (#4330 fix) ──────────────────────────────────────
      // Only the confirmed table is involved, so there is nothing to merge:
      // push sort/dir/limit/offset straight into SQL. `total` is an exact
      // COUNT and every row at every offset is reachable — no cap, ever.
      const [gatewayRows, total, sourceIdPairs, brokerClassMap] = await Promise.all([
        databaseService.mqttOkToMqttViolations.getGatewaySummary({ ...rangeQuery, sort, dir, limit, offset }),
        databaseService.mqttOkToMqttViolations.getGatewaySummaryCount(rangeQuery),
        databaseService.mqttOkToMqttViolations.getGatewaySourceIds(rangeQuery),
        buildBrokerClassMap(sourceIds),
      ]);

      const sourceIdsByGateway = new Map<string, Set<string>>();
      for (const pair of sourceIdPairs) {
        const set = sourceIdsByGateway.get(pair.gatewayId) ?? new Set<string>();
        set.add(pair.sourceId);
        sourceIdsByGateway.set(pair.gatewayId, set);
      }

      // Trap (#4330): sourceIds is attached here from the separate
      // getGatewaySourceIds query — skipping this step silently drops it
      // (every row would come back with sourceIds: []).
      const gatewayPage: ViolationGatewayRow[] = gatewayRows
        .filter((g): g is MqttViolationGateway & { gatewayId: string } => g.gatewayId != null)
        .map((g) => {
          const gatewaySourceIds = Array.from(sourceIdsByGateway.get(g.gatewayId) ?? []);
          return {
            ...g,
            suspectedCount: 0,
            sourceIds: gatewaySourceIds,
            gatewayLongName: null,
            gatewayShortName: null,
            brokerClass: gatewayBrokerClass(brokerClassMap, gatewaySourceIds),
          };
        });
      // Named after paging: this slice is already the page being returned.
      const gateways = await attachNodeNames(gatewayPage, sourceIds);

      ok(res, {
        // #5156: an anonymous caller loses gateways that are consent-hidden nodes.
        gateways: dropRowsNamingHiddenNodes(
          gateways, await loadMqttConsentHiddenSet(req.user, sourceIds), () => null, (g) => [g.gatewayNodeNum],
        ),
        total,
        limit,
        offset,
        since,
        until,
        includeUnknown,
        suspectedAvailable: false,
        suspectedWindowMs: 0,
        sources: sourceIds,
        capApplied: false,
        scanCap: API_SCAN_CAP,
      });
      return;
    }

    // ── includeUnknown=true (#4330: opt-in, still merged+sorted in JS) ──
    // Confirmed rows (durable table) and suspected rows (mqtt_packet_log)
    // must be merged before ordering because they come from two different
    // tables — a SQL UNION was considered and declined for this PR. The
    // confirmed fetch below is capped at API_SCAN_CAP; capApplied reports
    // whether that cap actually dropped rows before the merge.
    const [confirmedRows, sourceIdPairs, brokerClassMap] = await Promise.all([
      databaseService.mqttOkToMqttViolations.getGatewaySummary({ ...rangeQuery, limit: API_SCAN_CAP, offset: 0 }),
      databaseService.mqttOkToMqttViolations.getGatewaySourceIds(rangeQuery),
      buildBrokerClassMap(sourceIds),
    ]);

    // Seeded from the confirmed side; the suspected side (below) unions its
    // own (gatewayId, sourceId) pairs in — a gateway can be known to have
    // touched a source via either signal, and a suspected-only gateway must
    // still report which source(s) it was seen on (#4114 code review).
    const sourceIdsByGateway = new Map<string, Set<string>>();
    for (const pair of sourceIdPairs) {
      const set = sourceIdsByGateway.get(pair.gatewayId) ?? new Set<string>();
      set.add(pair.sourceId);
      sourceIdsByGateway.set(pair.gatewayId, set);
    }

    let suspectedWindowMs = 0;
    const suspectedByGateway = new Map<
      string,
      { suspectedCount: number; gatewayNodeNum: number | null; distinctOriginators: number; firstSeen: number; lastSeen: number }
    >();

    const suspectedAvailable = await mqttPacketLogService.isEnabled();
    if (suspectedAvailable) {
      // No dependency between these three — run concurrently.
      const [maxAgeHours, suspectedRows, suspectedSourceIdPairs] = await Promise.all([
        mqttPacketLogService.getMaxAgeHours(),
        databaseService.mqttPacketLog.getSuspectedViolationGateways(rangeQuery),
        databaseService.mqttPacketLog.getSuspectedGatewaySourceIds(rangeQuery),
      ]);
      suspectedWindowMs = maxAgeHours * 60 * 60 * 1000;
      for (const row of suspectedRows) {
        if (!row.gatewayId) continue;
        suspectedByGateway.set(row.gatewayId, {
          suspectedCount: row.suspectedCount,
          gatewayNodeNum: row.gatewayNodeNum,
          distinctOriginators: row.distinctOriginators,
          firstSeen: row.firstSeen,
          lastSeen: row.lastSeen,
        });
      }
      for (const pair of suspectedSourceIdPairs) {
        const set = sourceIdsByGateway.get(pair.gatewayId) ?? new Set<string>();
        set.add(pair.sourceId);
        sourceIdsByGateway.set(pair.gatewayId, set);
      }
    }

    const mergedByGateway = new Map<string, ViolationGatewayRow>();
    for (const g of confirmedRows) {
      // Defensive only, not reachable via the write path (#4330 review):
      // a confirmed row exists in mqtt_ok_to_mqtt_violations only when
      // detectOkToMqttViolation() set isViolation, which requires
      // `relayed`, which requires gatewayNodeNum !== null — and
      // gatewayNodeNum is parseGatewayNodeNum(envelope.gatewayId), which is
      // non-null only when envelope.gatewayId was itself a valid, non-empty
      // `!`-prefixed id. buildViolationRow() stores that same
      // envelope.gatewayId verbatim (mqttPacketLogService.ts:348,399), so a
      // written violation row can never carry a null gatewayId. This guard
      // therefore cannot cause `total = merged.length` (below) to diverge
      // from `capApplied = confirmedRows.length >= API_SCAN_CAP` — every
      // row fetched here is counted by both.
      if (!g.gatewayId) continue;
      const suspected = suspectedByGateway.get(g.gatewayId);
      const gatewaySourceIds = Array.from(sourceIdsByGateway.get(g.gatewayId) ?? []);
      mergedByGateway.set(g.gatewayId, {
        ...g,
        suspectedCount: suspected?.suspectedCount ?? 0,
        // A gateway confirmed AND suspected in the same window must report
        // the true first/last-seen span across both signals, not just the
        // confirmed side's (#4114 code review).
        firstSeen: suspected ? Math.min(g.firstSeen, suspected.firstSeen) : g.firstSeen,
        lastSeen: suspected ? Math.max(g.lastSeen, suspected.lastSeen) : g.lastSeen,
        sourceIds: gatewaySourceIds,
        gatewayLongName: null,
        gatewayShortName: null,
        brokerClass: gatewayBrokerClass(brokerClassMap, gatewaySourceIds),
      });
    }
    // Gateways present only in the suspected set appear with violationCount: 0.
    for (const [gatewayId, suspected] of suspectedByGateway) {
      if (mergedByGateway.has(gatewayId)) continue;
      const gatewaySourceIds = Array.from(sourceIdsByGateway.get(gatewayId) ?? []);
      mergedByGateway.set(gatewayId, {
        gatewayId,
        gatewayNodeNum: suspected.gatewayNodeNum,
        violationCount: 0,
        distinctOriginators: suspected.distinctOriginators,
        firstSeen: suspected.firstSeen,
        lastSeen: suspected.lastSeen,
        suspectedCount: suspected.suspectedCount,
        sourceIds: gatewaySourceIds,
        gatewayLongName: null,
        gatewayShortName: null,
        brokerClass: gatewayBrokerClass(brokerClassMap, gatewaySourceIds),
      });
    }

    const merged = Array.from(mergedByGateway.values());
    const dirMultiplier = dir === 'asc' ? 1 : -1;
    merged.sort((a, b) => {
      if (sort === 'gatewayId') {
        return dirMultiplier * String(a.gatewayId ?? '').localeCompare(String(b.gatewayId ?? ''));
      }
      return dirMultiplier * ((a[sort] ?? 0) - (b[sort] ?? 0));
    });

    const total = merged.length;
    // Named after slicing, so the lookup covers only the returned page.
    const gateways = await attachNodeNames(merged.slice(offset, offset + limit), sourceIds);
    // capApplied: the pre-merge confirmed fetch hit the cap, meaning rows
    // were dropped before the merge/sort ran (#4330).
    const capApplied = confirmedRows.length >= API_SCAN_CAP;

    ok(res, {
      // #5156: an anonymous caller loses gateways that are consent-hidden nodes.
      gateways: dropRowsNamingHiddenNodes(
        gateways, await loadMqttConsentHiddenSet(req.user, sourceIds), () => null, (g) => [g.gatewayNodeNum],
      ),
      total,
      limit,
      offset,
      since,
      until,
      includeUnknown,
      suspectedAvailable,
      suspectedWindowMs,
      sources: sourceIds,
      capApplied,
      scanCap: API_SCAN_CAP,
    });
  } catch (error) {
    logger.error('Error in GET /api/analysis/mqtt-violations/gateways:', error);
    fail(res, 500, 'MQTT_VIOLATIONS_FETCH_FAILED', 'Failed to fetch ok_to_mqtt violations');
  }
});

/**
 * GET /api/analysis/mqtt-violations/packets
 *
 * Drill-down list of individual `ok_to_mqtt` violations (#4114), optionally
 * filtered to one `gateway`. Same confirmed/suspected split as
 * `/mqtt-violations/gateways` — see that handler's doc comment and
 * MQTT_OK_TO_MQTT_PHASE1_SPEC.md §2(e)/§3.17.
 */
router.get('/mqtt-violations/packets', async (req: Request, res: Response) => {
  try {
    const permitted = await resolvePermittedSourceIds(req, 'packetmonitor');
    const requested = parseSourcesParam(req.query.sources);
    const sourceIds = requested ? permitted.filter((id) => requested.includes(id)) : permitted;

    const until = parseUntilMs(req.query.until);
    const lookbackDays = parseLookbackDays(req.query.lookbackDays ?? req.query.lookback_days);
    const hasExplicitSince = typeof req.query.since === 'string' && req.query.since.trim() !== '';
    const since = hasExplicitSince
      ? parseSinceMs(req.query.since)
      : until - lookbackDays * 24 * 60 * 60 * 1000;

    if (since > until) {
      fail(res, 400, 'INVALID_RANGE', 'since must be <= until');
      return;
    }

    const sortRaw = typeof req.query.sort === 'string' ? req.query.sort : 'timestamp';
    if (!(VIOLATION_LIST_SORTS as readonly string[]).includes(sortRaw)) {
      fail(res, 400, 'INVALID_SORT_FIELD', 'Unsupported sort field');
      return;
    }
    const sort = sortRaw as ViolationListSort;

    const dirRaw = typeof req.query.dir === 'string' ? req.query.dir : 'desc';
    if (dirRaw !== 'asc' && dirRaw !== 'desc') {
      fail(res, 400, 'INVALID_SORT_DIRECTION', 'Sort direction must be asc or desc');
      return;
    }
    const dir = dirRaw;

    const includeUnknown = parseBoolParam(req.query.includeUnknown);
    const gateway = typeof req.query.gateway === 'string' && req.query.gateway.trim() !== ''
      ? req.query.gateway
      : undefined;
    const limit = clampPageSize(req.query.limit);
    const offsetRaw = parseInt(String(req.query.offset ?? '0'), 10);
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

    if (sourceIds.length === 0) {
      ok(res, {
        violations: [],
        total: 0,
        limit,
        offset,
        since,
        until,
        gateway: gateway ?? null,
        includeUnknown,
        suspectedAvailable: false,
        suspectedWindowMs: 0,
        sources: [],
        capApplied: false,
        scanCap: API_SCAN_CAP,
      });
      return;
    }

    const rangeQuery = { sourceIds, since, until, gatewayId: gateway };

    if (!includeUnknown) {
      // ── Default path (#4330 fix) ──────────────────────────────────────
      // Only the confirmed table is involved, so there is nothing to merge:
      // push sort/dir/limit/offset straight into SQL. `total` is an exact
      // COUNT and every row at every offset is reachable — no cap, ever.
      const [confirmedRows, total, brokerClassMap] = await Promise.all([
        databaseService.mqttOkToMqttViolations.getViolations({ ...rangeQuery, sort, dir, limit, offset }),
        databaseService.mqttOkToMqttViolations.getViolationCount(rangeQuery),
        buildBrokerClassMap(sourceIds),
      ]);

      const violations = await attachNodeNames(
        confirmedRows.map((r) => toViolationPacketRow('confirmed', r, brokerClassMap.get(r.sourceId) ?? 'unknown')),
        sourceIds,
      );

      ok(res, {
        // #5156: an anonymous caller loses violations naming a consent-hidden node.
        violations: dropRowsNamingHiddenNodes(
          violations, await loadMqttConsentHiddenSet(req.user, sourceIds), (v) => v.sourceId, (v) => [v.fromNode, v.gatewayNodeNum],
        ),
        total,
        limit,
        offset,
        since,
        until,
        gateway: gateway ?? null,
        includeUnknown,
        suspectedAvailable: false,
        suspectedWindowMs: 0,
        sources: sourceIds,
        capApplied: false,
        scanCap: API_SCAN_CAP,
      });
      return;
    }

    // ── includeUnknown=true (#4330: opt-in, still merged+sorted in JS) ──
    // Confirmed rows (durable table) and suspected rows (mqtt_packet_log)
    // must be merged before ordering because they come from two different
    // tables — a SQL UNION was considered and declined for this PR. Both
    // pre-merge fetches below are capped at API_SCAN_CAP; capApplied reports
    // whether either cap actually dropped rows before the merge.
    // The confirmed fetch and the suspectedAvailable check have no data
    // dependency on each other — run them concurrently (#4330 review).
    const [confirmedRows, suspectedAvailable, brokerClassMap] = await Promise.all([
      databaseService.mqttOkToMqttViolations.getViolations({
        ...rangeQuery,
        limit: API_SCAN_CAP,
        offset: 0,
      }),
      mqttPacketLogService.isEnabled(),
      buildBrokerClassMap(sourceIds),
    ]);

    let suspectedWindowMs = 0;
    let suspectedRows: DbMqttPacket[] = [];

    if (suspectedAvailable) {
      // No dependency between these two — run concurrently.
      const [maxAgeHours, rows] = await Promise.all([
        mqttPacketLogService.getMaxAgeHours(),
        databaseService.mqttPacketLog.getSuspectedViolations({ ...rangeQuery, limit: API_SCAN_CAP, offset: 0 }),
      ]);
      suspectedWindowMs = maxAgeHours * 60 * 60 * 1000;
      suspectedRows = rows;
    }

    const merged = [
      ...confirmedRows.map((r) => toViolationPacketRow('confirmed', r, brokerClassMap.get(r.sourceId) ?? 'unknown')),
      ...suspectedRows.map((r) => toViolationPacketRow('suspected', r, brokerClassMap.get(r.sourceId) ?? 'unknown')),
    ];
    const dirMultiplier = dir === 'asc' ? 1 : -1;
    merged.sort((a, b) => {
      if (sort === 'gatewayId') {
        return dirMultiplier * String(a.gatewayId ?? '').localeCompare(String(b.gatewayId ?? ''));
      }
      return dirMultiplier * ((a[sort] ?? 0) - (b[sort] ?? 0));
    });

    const total = merged.length;
    // Named after slicing, so the lookup covers only the returned page.
    const violations = await attachNodeNames(merged.slice(offset, offset + limit), sourceIds);
    // capApplied: either pre-merge fetch hit its cap, meaning rows were
    // dropped before the merge/sort ran (#4330).
    const capApplied = confirmedRows.length >= API_SCAN_CAP || suspectedRows.length >= API_SCAN_CAP;

    ok(res, {
      // #5156: an anonymous caller loses violations naming a consent-hidden node.
      violations: dropRowsNamingHiddenNodes(
        violations, await loadMqttConsentHiddenSet(req.user, sourceIds), (v) => v.sourceId, (v) => [v.fromNode, v.gatewayNodeNum],
      ),
      total,
      limit,
      offset,
      since,
      until,
      gateway: gateway ?? null,
      includeUnknown,
      suspectedAvailable,
      suspectedWindowMs,
      sources: sourceIds,
      capApplied,
      scanCap: API_SCAN_CAP,
    });
  } catch (error) {
    logger.error('Error in GET /api/analysis/mqtt-violations/packets:', error);
    fail(res, 500, 'MQTT_VIOLATIONS_FETCH_FAILED', 'Failed to fetch ok_to_mqtt violations');
  }
});

export default router;
