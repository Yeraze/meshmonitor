/**
 * Hooks for fetching dashboard data using TanStack Query
 *
 * Provides source lists, per-source statuses, and per-source node/traceroute/neighbor data
 * with automatic polling every 15 seconds.
 */

import { isLookupOnlySource } from '../utils/lookupOnlySource';
import { useContext, useMemo, useRef } from 'react';
import { useQuery, useQueries } from '@tanstack/react-query';
import { appBasename } from '../init';
import { useAuth } from '../contexts/AuthContext';
import { isBogusPosition, shouldDiscardPosition } from '../utils/nullIsland';
import { getDiscardInvalidPositions } from '../utils/positionDisplayConfig';
import { pickPositionRecord } from '../utils/positionSelection';
import { getNodeTransportClasses, type NodeTransportClass } from '../utils/nodeTransport';
import { unifiedNodeKey } from '../utils/nodeIdentity';
import { isBlankMacAddr, isPlaceholderLongName, isPlaceholderShortName } from '../utils/nodeFieldBlanks';
import type { SourceRadioSummary } from '../types/elevation';
import { isAnyMeshCoreSourceType } from '../utils/nodeTypeCategory';
import { DashboardDataOptionsContext } from './dashboardDataScope';

/**
 * A data source configured in MeshMonitor
 */
export interface DashboardSource {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  config?: Record<string, unknown>;
  createdAt?: number;
  updatedAt?: number;
  /**
   * Public, non-secret per-source radio summary (#4111 P3 WP-1) — center
   * frequency / region, used by the Link Profile tool's per-source
   * auto-frequency detection. `null` for sources with no local radio (MQTT)
   * or when the manager isn't reachable; absent on older cached responses.
   */
  radio?: SourceRadioSummary | null;
  /**
   * #6800: a lookup-only MQTT reference source. Set by GET /api/sources for
   * every viewer (the flag in `config` may be withheld). Read it through
   * `isLookupOnlySource`.
   */
  lookupOnly?: boolean;
  /**
   * True when the server withheld this source's connection endpoint (node
   * host, serial path, broker host) from `config` for the current viewer.
   * Those fields need a signed-in user with `sources:read`.
   */
  endpointHidden?: boolean;
  /**
   * Present for a signed-in non-admin who may edit sources: the dotted paths
   * of the credentials the server left out of `config` (`upstream.password`,
   * `brokerUrl` for a URL that lost its credentials). The server keeps the
   * stored value for each when a save leaves it untouched.
   */
  maskedConfigFields?: string[];
}

/**
 * Connection/status information for a source
 */
export interface SourceStatus {
  sourceId: string;
  sourceName?: string;
  sourceType?: string;
  connected: boolean;
  /**
   * The source's own (local) node number, surfaced by the manager's
   * `getStatus()`. Used to center the polar grid overlay on the local node
   * across the multi-source Map Analysis / Unified maps (#3971). Absent for
   * MeshCore sources (no meshtastic nodeNum) and while disconnected.
   */
  nodeNum?: number;
  /**
   * True when a MeshCore MQTT ingest source, or an MQTT bridge's subscriber,
   * gave up reconnecting because the broker kept rejecting its login (#5596).
   * The reason text arrives as `permissionMessage`. A config save or a manual
   * connect clears it.
   */
  authStopped?: boolean;
  /** MQTT bridge only: its mode (`bidirectional`, `publish_only`, `subscribe_only`). */
  mode?: string;
  /** Embedded MeshCore MQTT broker (#6197): observers connected right now. */
  clientCount?: number;
  /**
   * MQTT bridge only: how many per-gateway publishers gave up the same way.
   * The bridge itself can still be connected.
   */
  authStoppedGatewayCount?: number;
  /** Their `!<8-hex>` ids. Present only when the viewer may read the source's nodes. */
  authStoppedGateways?: string[];
  /**
   * MQTT bridge only (#5893): the subscriber gave up reconnecting after
   * repeated evictions (another client holds its Client ID or login). The
   * reason text arrives as `permissionMessage`. A save or a manual connect
   * clears it.
   */
  evictionStopped?: boolean;
  /** MQTT bridge only (#5893): per-gateway publishers that stopped the same way. */
  evictionStoppedGatewayCount?: number;
  /** Total nodes heard by this source — populated by GET /api/sources/:id/status. */
  nodeCount?: number;
  /**
   * Nodes heard by this source within the last ~2h. Powers the sidebar's
   * mesh-activity badge alongside the link-state badge (issue #2883).
   */
  activeNodeCount?: number;
  /**
   * Message Forwarding summary for the sidebar FWD pill (#5537). Present only
   * when the caller holds per-source `automation` read and the source has at
   * least one rule.
   */
  forwarding?: SourceForwardingStatus;
  /**
   * Meshtastic node sources only: the device has MQTT "Proxy to Client" on and
   * no usable MQTT link, so MeshMonitor carries none of its MQTT traffic
   * (#5013). Present (always `true`) only when that holds and the caller has
   * per-source `configuration` read.
   */
  mqttProxyUnlinked?: boolean;
  [key: string]: unknown;
}

/** `forwarding` on GET /api/sources/:id/status (#5537). */
export interface SourceForwardingStatus {
  /** Source-level master switch. */
  enabled: boolean;
  ruleCount: number;
  /** Rules whose own checkbox is on. */
  activeRuleCount: number;
  /** Caller may flip the master switch (per-source `automation` write). */
  canWrite: boolean;
}

/**
 * One source's bundled dashboard datasets, as returned by the aggregate
 * endpoints GET /api/sources/:id/dashboard and GET /api/unified/dashboard.
 * Bundling these four reads into one request (instead of one GET each, per
 * source, per 15s poll) is what keeps source-heavy dashboards from exhausting
 * the API rate limiter / hammering low-powered servers (#3735).
 */
export interface SourceDashboardBundle {
  sourceId: string;
  nodes: unknown[];
  traceroutes: unknown[];
  neighborInfo: unknown[];
  channels: unknown[];
  /** Node rows before the server's age cut; present only with `ageWindow`. */
  nodeCount?: number;
  /**
   * Per-`(node, gateway)` membership for "colour nodes by gateway" (#6175).
   * Present only for MQTT sources whose packet log is enabled and that the
   * viewer can read; absent/empty otherwise.
   */
  gatewayMembership?: MqttGatewayMembershipRow[];
}

/**
 * One `(node, gateway)` membership row from the server bundle (#6175). Mirrors
 * `MqttNodeGatewayRow` on the backend, carried per source so the unified merge
 * can attach a deduped per-node `gateways` list.
 */
export interface MqttGatewayMembershipRow {
  sourceId: string;
  fromNode: number;
  fromNodeId: string | null;
  gatewayId: string;
  gatewayNodeNum: number | null;
  receptionCount: number;
  lastHeard: number;
}

/**
 * Options for the dashboard data hooks.
 *
 * `ageWindow`: ask the server to leave out nodes the Dashboard map hides by
 * age (`?ageWindow=settings`). The server uses the widest node-age setting
 * across every source, keeps favourites, aged-out aircraft and local nodes,
 * and keeps every row of a node that any source heard inside the window.
 * DashboardPage sets it, and the Workspace Overview map for every Map Analysis
 * call under it (`DashboardDataOptionsContext`); Classic Map Analysis draws
 * nodes of any age.
 */
export interface DashboardDataOptions {
  ageWindow?: boolean;
}

/** Default poll interval for dashboard data (15 seconds) */
export const DASHBOARD_POLL_INTERVAL = 15_000;

/**
 * Sentinel ID for the synthetic "Unified" source that aggregates nodes/links
 * across every configured source. Not a real DB row — recognized by the
 * sidebar and DashboardPage to switch into aggregated rendering.
 */
export const UNIFIED_SOURCE_ID = '__unified__';

/**
 * Fetch helper that throws on non-ok so TanStack Query marks it as an error
 * and retries on the next poll interval (important for post-login refetch).
 */
async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

/**
 * Auth state for the auth-keyed dashboard queries. Their keys include
 * `isAuthenticated` so a login/logout refetches with the new session, but
 * until `/api/auth/status` answers that flag reads `false` for everyone. A
 * query that ran then would fetch once as anonymous and again once auth
 * resolves, so they wait for `authResolved` (two fetches of the full unified
 * dashboard on every signed-in load otherwise).
 */
function useDashboardAuthGate(): { isAuthenticated: boolean; authResolved: boolean } {
  const { authStatus, loading } = useAuth();
  return {
    isAuthenticated: authStatus?.authenticated ?? false,
    // `loading` is true only until the first auth status lands.
    authResolved: loading !== true,
  };
}

const EMPTY: unknown[] = [];

/**
 * The sources list's key and request, for a reader that must not add a poll
 * of its own to a list another observer already polls (#6365).
 */
export const dashboardSourcesQuery = {
  queryKey: ['dashboard', 'sources'],
  queryFn: async (): Promise<DashboardSource[]> => {
    const res = await fetch(`${appBasename}/api/sources`, { credentials: 'include' });
    if (!res.ok) {
      throw new Error(`Failed to fetch sources: ${res.status}`);
    }
    return res.json();
  },
};

/** Drops lookup-only MQTT sources (#6800); a stable reference for `select`. */
function selectViewableSources(sources: DashboardSource[]): DashboardSource[] {
  return sources.some((s) => isLookupOnlySource(s)) ? sources.filter((s) => !isLookupOnlySource(s)) : sources;
}

/**
 * Hook to fetch the list of configured sources.
 *
 * Lookup-only MQTT sources (#6800) are left out by default: they are
 * NodeInfo enrichment donors and must not reach a map, node list, picker or
 * any other view. Source management (the dashboard sidebar and its add/edit
 * form, the Workspace Devices page) passes `includeLookupOnly: true`.
 *
 * @returns TanStack Query result with DashboardSource[]
 */
export function useDashboardSources(options?: { includeLookupOnly?: boolean }) {
  return useQuery<DashboardSource[]>({
    ...dashboardSourcesQuery,
    refetchInterval: DASHBOARD_POLL_INTERVAL,
    ...(options?.includeLookupOnly ? {} : { select: selectViewableSources }),
  });
}

/**
 * Hook to fetch status for multiple sources in parallel
 *
 * @param sourceIds - Array of source IDs to fetch status for
 * @returns Map from source ID to SourceStatus (or null on error)
 */
export function useSourceStatuses(sourceIds: string[]): Map<string, SourceStatus | null> {
  const { isAuthenticated, authResolved } = useDashboardAuthGate();
  const results = useQueries({
    queries: sourceIds.map((id) => ({
      queryKey: ['dashboard', 'status', id, isAuthenticated],
      queryFn: () => fetchJson<SourceStatus>(`${appBasename}/api/sources/${id}/status`),
      enabled: authResolved,
      refetchInterval: DASHBOARD_POLL_INTERVAL,
      retry: false,
    })),
  });

  const map = new Map<string, SourceStatus | null>();
  sourceIds.forEach((id, index) => {
    map.set(id, results[index]?.data ?? null);
  });
  return map;
}

/**
 * One source's status as the polls above last read it, for a page that sits
 * beside them (the Workspace Dashboard, Task 8.1): the same query, with no
 * fetch and no timer of its own, so it adds no request.
 */
export function useCachedSourceStatus(sourceId: string): SourceStatus | null {
  const { isAuthenticated } = useDashboardAuthGate();
  const { data } = useQuery({
    queryKey: ['dashboard', 'status', sourceId, isAuthenticated],
    queryFn: () => fetchJson<SourceStatus>(`${appBasename}/api/sources/${sourceId}/status`),
    enabled: false,
  });
  return data ?? null;
}

/**
 * The ids whose status query failed and never answered, read passively from the
 * polls above (`enabled: false`: no fetch, no timer). A later error keeps old
 * data, so only a source that has never answered counts.
 */
export function useFailedSourceStatuses(sourceIds: string[]): Set<string> {
  const { isAuthenticated } = useDashboardAuthGate();
  const results = useQueries({
    queries: sourceIds.map((id) => ({
      queryKey: ['dashboard', 'status', id, isAuthenticated],
      queryFn: () => fetchJson<SourceStatus>(`${appBasename}/api/sources/${id}/status`),
      enabled: false,
    })),
  });
  return new Set(sourceIds.filter((_, i) => results[i]?.isError && results[i]?.data === undefined));
}

/**
 * Aggregate status returned by GET /api/unified/status — a deduped count of
 * nodes across every readable source plus a flag indicating whether at least
 * one source is currently connected.
 */
export interface UnifiedStatus {
  /** Distinct nodeNum count across every source the user can read. */
  nodeCount: number;
  /**
   * Distinct count of nodes heard within the last ~2h across every readable
   * source. Mirrors the per-source `activeNodeCount` (issue #2883).
   */
  activeNodeCount?: number;
  /** True when any readable source is currently connected. */
  connected: boolean;
}

/**
 * Hook for the deduped Unified node count.
 *
 * The dashboard sidebar uses this so the Unified card displays a stable,
 * accurate count regardless of which individual source is selected. It
 * polls on the same cadence as the per-source status calls.
 */
export function useUnifiedStatus(): UnifiedStatus | null {
  const { isAuthenticated, authResolved } = useDashboardAuthGate();
  const result = useQuery<UnifiedStatus>({
    queryKey: ['dashboard', 'unified-status', isAuthenticated],
    queryFn: () => fetchJson<UnifiedStatus>(`${appBasename}/api/unified/status`),
    enabled: authResolved,
    refetchInterval: DASHBOARD_POLL_INTERVAL,
    retry: false,
  });
  return result.data ?? null;
}

/**
 * Return type for useDashboardSourceData
 */
export interface DashboardSourceData {
  nodes: unknown[];
  traceroutes: unknown[];
  neighborInfo: unknown[];
  channels: unknown[];
  status: SourceStatus | null;
  /** The source's node rows before the age cut (single source + `ageWindow` only). */
  nodeCount?: number;
  isLoading: boolean;
  isError: boolean;
}

/**
 * Hook to fetch all data for a selected source
 *
 * Fetches nodes, traceroutes, neighbor-info, status, and channels in parallel.
 * When sourceId is null all queries are disabled and empty defaults are returned.
 *
 * @param sourceId - The selected source ID, or null for no selection
 * @returns Combined data object with loading/error state
 */
export function useDashboardSourceData(
  sourceId: string | null,
  options?: DashboardDataOptions,
): DashboardSourceData {
  const ageWindow = options?.ageWindow === true;
  const { isAuthenticated, authResolved } = useDashboardAuthGate();
  const enabled = sourceId !== null;

  // One bundled request for nodes+traceroutes+neighborInfo+channels instead of
  // four separate GETs per poll (#3735). Status stays its own lightweight query
  // (cheap COUNT(*)s) and is also polled per-source by the sidebar.
  const dashboardQuery = useQuery({
    queryKey: ['dashboard', 'source-dashboard', sourceId, isAuthenticated, ageWindow],
    queryFn: () =>
      fetchJson<SourceDashboardBundle>(
        `${appBasename}/api/sources/${sourceId}/dashboard${ageWindow ? '?ageWindow=settings' : ''}`,
      ),
    enabled: enabled && authResolved,
    retry: false,
    refetchInterval: DASHBOARD_POLL_INTERVAL,
  });

  const statusQuery = useQuery({
    queryKey: ['dashboard', 'status', sourceId, isAuthenticated],
    queryFn: () => fetchJson<SourceStatus>(`${appBasename}/api/sources/${sourceId}/status`),
    enabled: enabled && authResolved,
    retry: false,
    refetchInterval: DASHBOARD_POLL_INTERVAL,
  });

  if (!enabled) {
    return {
      nodes: [],
      traceroutes: [],
      neighborInfo: [],
      channels: [],
      status: null,
      isLoading: false,
      isError: false,
    };
  }

  const isLoading = dashboardQuery.isLoading || statusQuery.isLoading;
  const isError = dashboardQuery.isError || statusQuery.isError;

  return {
    nodes: dashboardQuery.data?.nodes ?? EMPTY,
    traceroutes: dashboardQuery.data?.traceroutes ?? EMPTY,
    neighborInfo: dashboardQuery.data?.neighborInfo ?? EMPTY,
    channels: dashboardQuery.data?.channels ?? EMPTY,
    status: statusQuery.data ?? null,
    nodeCount: dashboardQuery.data?.nodeCount,
    isLoading,
    isError,
  };
}

/**
 * Merge a set of records describing the same node (heard by multiple sources)
 * into a single composite. Whole-record "newest wins" loses information when
 * the most-recently-heard packet lacks fields that older packets had — a
 * source that just heard a routing packet (no position/user info) would
 * eclipse another source's older but data-rich record. Instead:
 *
 * - Every scalar field is taken from the newest record that has a non-null
 *   value for that field — so position survives even when the freshest
 *   record didn't carry one.
 * - `lastHeard` = max across sources.
 * - `isFavorite` = OR across sources (favorited anywhere ⇒ favorited).
 * - `isIgnored` = AND across sources (ignored only if every source has it
 *   ignored). This matches Unified's "union of visible nodes" semantics:
 *   if you can see this node on any individual source, you see it here.
 * - `position` is special-cased to require BOTH lat and lng to be non-null
 *   on the same source record — otherwise we'd splice a stale lat onto a
 *   fresh lng and end up at (0, 0) or worse.
 */
/**
 * True for a value that is present but carries no information, so the
 * whole-record merge below should look at the next source instead of letting
 * it win just for being newest (#5231).
 *
 * The case that put this here: MeshMonitor inserts a stub row named
 * `Node !9e80e848` / `e848` the first time a node shows up as a traceroute hop
 * or a neighbour entry. Those are non-empty strings, so a source that has only
 * ever seen the node that way — often a busy MQTT source with the freshest
 * `lastHeard` — eclipsed the real `SKYC` another source had learned, and the
 * unified map rendered the hex stub.
 */
function isUninformativeNodeValue(
  key: string,
  value: unknown,
  record: { nodeId?: string | null },
): boolean {
  if (key === 'longName') return isPlaceholderLongName(value);
  if (key === 'shortName') return isPlaceholderShortName(value, record?.nodeId);
  if (key === 'macaddr') return isBlankMacAddr(value);
  return false;
}

function mergeNodeRecords(records: any[]): any {
  const sortedNewestFirst = [...records].sort(
    (a, b) => (b.lastHeard ?? -1) - (a.lastHeard ?? -1),
  );

  const merged: any = {};
  for (const r of sortedNewestFirst) {
    for (const [k, v] of Object.entries(r)) {
      // Position fields are selected together below so a stale/garbage reading
      // from one source can't splice onto another's — and so a Null-Island
      // reading never wins just for being newest.
      if (
        k === 'position' ||
        k === 'latitude' ||
        k === 'longitude' ||
        k === 'positionPrecisionBits' ||
        // Excluded for the same reason as the rest (#5292): carried only from
        // the record whose fix was chosen. Left in the generic loop it could
        // be back-filled from a record whose own position was rejected, so the
        // row would claim a fix time it has no fix for.
        k === 'positionTimestamp' ||
        k === 'isFavorite' ||
        k === 'isIgnored' ||
        k === 'lastHeard' ||
        // Aircraft classification + the altitude it was computed from
        // (#5364/#5365 Phase 1 WP4): carried only from the SAME record as the
        // chosen position (below), like `positionTimestamp` — a flag spliced
        // in from another source's row would describe a fix that isn't the
        // one being rendered.
        k === 'altitude' ||
        k === 'likelyAircraft' ||
        k === 'aircraftBasis' ||
        k === 'groundElevation' ||
        k === 'heightAboveGround' ||
        // Phase 2 (#5364/#5365): the age-out and fixed marks belong to the
        // same classification, so they come from the same record too.
        k === 'aircraftAgedOutAt' ||
        k === 'aircraftFixedAt' ||
        k === 'aircraftManualMark' ||
        k === 'aircraftManualMarkAt' ||
        k === 'aircraftManualMarkBy' ||
        // #5363: the sign-flip flag and reported pair describe one record's
        // fix, so they travel with the chosen position too.
        k === 'positionSignFlipCorrected' ||
        k === 'reportedLatitude' ||
        k === 'reportedLongitude'
      ) {
        continue;
      }
      if (isUninformativeNodeValue(k, v, r)) continue;
      if ((merged[k] === undefined || merged[k] === null) && v !== undefined && v !== null) {
        merged[k] = v;
      }
    }
  }

  // Mobility (#5354): OR across sources, not newest-wins — one source's
  // heuristic can say stationary while another saw the node move, and a
  // tracked asset is mobile on every source. `asset` itself is global per
  // nodeNum, so the generic loop above already carried it from any record.
  if (merged.asset != null || records.some((r) => r?.isMobile !== undefined)) {
    merged.isMobile = records.some((r) => r?.isMobile === true || r?.mobile === 1) || merged.asset != null;
  }

  // #5231: when EVERY source held only a placeholder, the loop above skipped
  // them all and the node would render nameless. Fall back to the newest
  // placeholder so the marker keeps its hex stub, which is what it showed
  // before. Deliberately names only — a blank MAC should read as absent.
  for (const k of ['longName', 'shortName'] as const) {
    if (merged[k] != null) continue;
    const fallback = sortedNewestFirst.find((r) => r[k] != null && r[k] !== '');
    if (fallback) merged[k] = fallback[k];
  }

  // Position: take the best record with a REAL fix — both lat and lng present
  // on the same record and NOT at Null Island (#3763; e.g. Jupiter Dad !02ecd5e0
  // reporting the 2^15 garbage default 0.0032768 from an MQTT source while other
  // sources have the true position). Flat (API) and nested position shapes are
  // both supported; lat/lng/nested-position/precision are carried from the SAME
  // record so the marker and its accuracy cell stay consistent.
  //
  // "Best" is NOT "newest by lastHeard" (#5292): lastHeard moves on any
  // traffic, so chatter on a source holding a coarse fix used to promote that
  // fix and flip the unified marker to a coarser grid cell with no new
  // position packet. `pickPositionRecord` orders by when the POSITION was
  // observed and prefers finer precision among observations of the same event.
  const withPosition =
    pickPositionRecord(
      sortedNewestFirst.filter((r) => {
        const lat = r?.latitude ?? r?.position?.latitude;
        const lng = r?.longitude ?? r?.position?.longitude;
        return lat != null && lng != null && !isBogusPosition(lat, lng);
      }),
    ) ??
    // #4157: with the "Discard invalid positions" toggle OFF, a real fix above
    // still wins, but fall back to a Null-Island (0,0) fix when that's ALL any
    // source reported — so a node that only ever reports (0,0) is visible on the
    // map instead of positionless. Out-of-range / NaN junk is still rejected.
    (getDiscardInvalidPositions()
      ? undefined
      : pickPositionRecord(
          sortedNewestFirst.filter((r) => {
            const lat = r?.latitude ?? r?.position?.latitude;
            const lng = r?.longitude ?? r?.position?.longitude;
            return lat != null && lng != null && !shouldDiscardPosition(lat, lng, undefined, false);
          }),
        ));
  if (withPosition) {
    if (withPosition.latitude != null) merged.latitude = withPosition.latitude;
    if (withPosition.longitude != null) merged.longitude = withPosition.longitude;
    if (withPosition.position != null) merged.position = withPosition.position;
    if (withPosition.positionPrecisionBits != null) {
      merged.positionPrecisionBits = withPosition.positionPrecisionBits;
    }
    // Carried from the SAME record as the coordinates, for the same reason the
    // precision is: a timestamp spliced from another source would describe a
    // fix that isn't the one being rendered.
    if (withPosition.positionTimestamp != null) {
      merged.positionTimestamp = withPosition.positionTimestamp;
    }
    // Aircraft classification + the altitude it was computed from
    // (#5364/#5365 Phase 1 WP4): assigned even when null (unlike the fields
    // above) so a value spliced in from another source's row via the generic
    // loop can't leak through — the client twin of the server's
    // `mergeNodesAcrossSources.ts` unconditional copy from `bestPosition`.
    merged.altitude = withPosition.altitude ?? null;
    merged.likelyAircraft = withPosition.likelyAircraft ?? null;
    merged.aircraftBasis = withPosition.aircraftBasis ?? null;
    merged.groundElevation = withPosition.groundElevation ?? null;
    merged.heightAboveGround = withPosition.heightAboveGround ?? null;
    merged.aircraftAgedOutAt = withPosition.aircraftAgedOutAt ?? null;
    merged.aircraftFixedAt = withPosition.aircraftFixedAt ?? null;
    merged.aircraftManualMark = withPosition.aircraftManualMark ?? null;
    merged.aircraftManualMarkAt = withPosition.aircraftManualMarkAt ?? null;
    merged.aircraftManualMarkBy = withPosition.aircraftManualMarkBy ?? null;
    // #5363: from the same record, or absent, never spliced from another.
    if (withPosition.positionSignFlipCorrected === true) {
      merged.positionSignFlipCorrected = true;
      merged.reportedLatitude = withPosition.reportedLatitude;
      merged.reportedLongitude = withPosition.reportedLongitude;
    }
  }

  merged.lastHeard = sortedNewestFirst.reduce(
    (acc: number | null, r) => {
      const v = r.lastHeard;
      if (typeof v !== 'number') return acc;
      return acc == null || v > acc ? v : acc;
    },
    null,
  );
  merged.isFavorite = sortedNewestFirst.some((r) => r.isFavorite === true);
  merged.isIgnored = sortedNewestFirst.length > 0 && sortedNewestFirst.every((r) => r.isIgnored === true);

  return merged;
}

/**
 * Describes one source that reported a node, attached to each merged Unified
 * node so the map popup can list "seen by source X over protocol Y".
 */
export interface NodeSourceRef {
  sourceId: string;
  sourceName: string;
  protocol: 'Meshtastic' | 'MeshCore';
}

/**
 * Describes one gateway that relayed a node, attached to each merged Unified
 * node (#6175). Carries `sourceId` so the popup can nest gateway chips under
 * their owning MQTT source, and `lastHeard` so the map can ring a multi-gateway
 * node by its most-recently-heard gateway. Deduped by `(sourceId, gatewayId)`.
 */
export interface NodeGatewayRef {
  sourceId: string;
  gatewayId: string;
  gatewayNodeNum: number | null;
  receptionCount: number;
  lastHeard: number;
}

/**
 * One source's data bundle plus its identifying metadata. The metadata is
 * optional so legacy callers (and tests) that only pass data still work — when
 * absent, merged nodes simply carry no `sources` array.
 */
export interface UnifiedSourceBundle {
  sourceId?: string;
  sourceName?: string;
  protocol?: 'Meshtastic' | 'MeshCore';
  nodes: unknown[];
  traceroutes: unknown[];
  neighborInfo: unknown[];
  channels: unknown[];
  /** Per-`(node, gateway)` membership for this source (#6175); MQTT-only. */
  gatewayMembership?: MqttGatewayMembershipRow[];
}

interface CachedNodeMerge {
  inputs: unknown[];
  sourceSig: string;
  /** Signature of the node's gateway membership (#6175); a change re-merges. */
  gatewaySig: string;
  merged: unknown;
}

/**
 * Per-node merge results from the previous `mergeUnifiedSourceData` call, so an
 * unchanged node keeps the same merged object (and the node array keeps its
 * reference when nothing changed). Hold one per consumer, e.g. in a ref.
 */
export interface UnifiedMergeCache {
  byKey: Map<string, CachedNodeMerge>;
  nodes: unknown[] | null;
  discard: boolean | null;
}

export function createUnifiedMergeCache(): UnifiedMergeCache {
  return { byKey: new Map(), nodes: null, discard: null };
}

/**
 * Merge the same record type fetched from N sources into a single array.
 *
 * - **Nodes**: grouped by nodeNum, then field-level merged via
 *   `mergeNodeRecords` so position/user/role survive across sources. Each
 *   merged node also gets a `sources` array (deduped by sourceId) naming every
 *   source that reported it and its protocol — consumed by the map popup on
 *   the Unified view.
 * - **NeighborInfo / Traceroutes**: simply concatenated; each row is a
 *   per-source observation and the map renders one polyline per row.
 * - **Channels**: taken from the first source that returned any. The
 *   dashboard map doesn't render channel data; we just need a non-empty
 *   array so other consumers don't break.
 */
export function mergeUnifiedSourceData(
  perSource: UnifiedSourceBundle[],
  cache?: UnifiedMergeCache,
): { nodes: unknown[]; traceroutes: unknown[]; neighborInfo: unknown[]; channels: unknown[] } {
  // A change to the discard-invalid-positions toggle changes how positions
  // merge, so nothing merged under the old value may be reused.
  const discard = getDiscardInvalidPositions();
  if (cache && cache.discard !== discard) {
    cache.byKey = new Map();
    cache.nodes = null;
    cache.discard = discard;
  }
  const nextByKey = new Map<string, CachedNodeMerge>();
  // Keys are stringified and namespaced (`mt:`/`mc:`) so MeshCore contacts
  // (which carry no meshtastic nodeNum) don't collapse into the nodeNum=0
  // bucket. MeshCore nodes key on publicKey so the same physical node merges
  // across sources (see keying block below). Each bucket entry pairs the raw
  // node record with the source it came from so we can rebuild `sources` after
  // the field-level merge collapses the records.
  const recordsByKey = new Map<string, Array<{ node: any; source: NodeSourceRef | null }>>();
  // #6175: gateway membership per `(sourceId, fromNode)`, assembled from every
  // per-source bundle, so each merged node can be given a deduped `gateways`
  // list. MQTT-only; non-MQTT/disabled sources carry no membership, so this map
  // is simply empty for them and the node gets no `gateways` field.
  const gatewayBySourceNode = new Map<string, MqttGatewayMembershipRow[]>();
  const gatewayKey = (sourceId: string, fromNode: number) => `${sourceId}\u0001${fromNode}`;
  const traceroutes: unknown[] = [];
  const neighborInfo: unknown[] = [];
  // Tracks canonical (min,max) nodeNum pairs already added to neighborInfo so the
  // same physical link reported by multiple sources renders as a single line.
  const seenNeighborPairs = new Set<string>();
  let channels: unknown[] = [];

  for (const ps of perSource) {
    const source: NodeSourceRef | null = ps.sourceId
      ? {
          sourceId: ps.sourceId,
          sourceName: ps.sourceName ?? ps.sourceId,
          protocol: ps.protocol ?? 'Meshtastic',
        }
      : null;
    for (const n of ps.nodes as any[]) {
      if (n == null) continue;
      // A MeshCore contact's identity is its public key — stable across
      // sources. The server-built `nodeId` embeds the reporting source
      // (`mc:<sourceId>:<pubkeyPrefix>`), so keying on it would put the same
      // physical node into a separate bucket per source and it would always
      // show as "seen by 1 source". Key on publicKey so the same node merges
      // across MeshCore sources; fall back to nodeId only when no key exists.
      // `unifiedNodeKey` is the single source of truth for this bucketing —
      // it must stay in sync with the node-selection feature (#3788), which
      // keys markers/trails identically.
      const key = unifiedNodeKey(n);
      // #4573: a null key silently removes the node from the unified view while
      // the per-source view still shows it — the undercount users actually see.
      // `unifiedNodeKey` now falls back through BIGINT-string nodeNums, the hex
      // `!aabbccdd` nodeId, and finally any stable id, so this is unreachable
      // for a node carrying any identity at all. It remains as a guard against
      // a genuinely identity-less record poisoning the `mt:undefined` bucket.
      if (key == null) continue;
      const entry = { node: n, source };
      const bucket = recordsByKey.get(key);
      if (bucket) bucket.push(entry);
      else recordsByKey.set(key, [entry]);
    }
    traceroutes.push(...ps.traceroutes);
    for (const link of ps.neighborInfo as any[]) {
      if (link == null) continue;
      // Deduplicate across sources: the same physical pair (A,B) reported by
      // multiple sources should render as a single line. Server-side
      // buildSourceNeighborInfo already collapses bidirectional A↔B pairs within
      // one source; here we also collapse the same pair appearing in a second
      // source's neighborInfo bundle.
      const numA = Number(link.nodeNum ?? 0);
      const numB = Number(link.neighborNodeNum ?? 0);
      if (numA !== 0 || numB !== 0) {
        const pairKey = `${Math.min(numA, numB)}-${Math.max(numA, numB)}`;
        if (seenNeighborPairs.has(pairKey)) continue;
        seenNeighborPairs.add(pairKey);
      }
      neighborInfo.push(link);
    }
    if (channels.length === 0 && ps.channels.length > 0) {
      channels = ps.channels;
    }
    // #6175: index this source's gateway membership by (sourceId, fromNode).
    for (const row of ps.gatewayMembership ?? []) {
      if (row == null || row.gatewayId == null) continue;
      const k = gatewayKey(row.sourceId, Number(row.fromNode));
      const bucket = gatewayBySourceNode.get(k);
      if (bucket) bucket.push(row);
      else gatewayBySourceNode.set(k, [row]);
    }
  }

  const nodes = Array.from(recordsByKey.entries()).map(([key, entries]) => {
    const inputs = entries.map((e) => e.node);
    const sourceSig = entries
      .map((e) => (e.source ? `${e.source.sourceId}\u0001${e.source.sourceName}\u0001${e.source.protocol}` : ''))
      .join('\u0002');
    // #6175: this node's gateway membership across every source that heard it,
    // deduped by (sourceId, gatewayId), newest gateway first. The server
    // already collapses to one row per (sourceId, fromNode, gatewayId), so the
    // dedup here only guards against a node reported by multiple sources.
    const gatewaySeen = new Map<string, NodeGatewayRef>();
    for (const e of entries) {
      if (!e.source) continue;
      const nodeNum = Number(e.node?.nodeNum);
      if (!Number.isFinite(nodeNum)) continue;
      for (const row of gatewayBySourceNode.get(gatewayKey(e.source.sourceId, nodeNum)) ?? []) {
        const dk = `${row.sourceId}\u0001${row.gatewayId}`;
        const existing = gatewaySeen.get(dk);
        if (!existing || row.lastHeard > existing.lastHeard) {
          gatewaySeen.set(dk, {
            sourceId: row.sourceId,
            gatewayId: row.gatewayId,
            gatewayNodeNum: row.gatewayNodeNum ?? null,
            receptionCount: row.receptionCount,
            lastHeard: row.lastHeard,
          });
        }
      }
    }
    const nodeGateways = Array.from(gatewaySeen.values()).sort(
      (a, b) => b.lastHeard - a.lastHeard || a.gatewayId.localeCompare(b.gatewayId),
    );
    const gatewaySig = nodeGateways
      .map((g) => `${g.sourceId}\u0001${g.gatewayId}\u0001${g.lastHeard}\u0001${g.receptionCount}`)
      .join('\u0002');
    // Reuse last merge's object when this node's input records are the same
    // objects as last time (TanStack's structural sharing keeps an unchanged
    // record's reference across polls). That keeps an unchanged node's
    // identity stable, so per-node memos and marker components downstream
    // can skip it. The gateway signature is part of the key so a membership
    // change forces a fresh merge even when the node records are unchanged.
    const prev = cache?.byKey.get(key);
    if (
      prev &&
      prev.sourceSig === sourceSig &&
      prev.gatewaySig === gatewaySig &&
      prev.inputs.length === inputs.length &&
      prev.inputs.every((r, i) => r === inputs[i])
    ) {
      nextByKey.set(key, prev);
      return prev.merged;
    }
    const merged = mergeNodeRecords(inputs);
    const seen = new Map<string, NodeSourceRef>();
    for (const e of entries) {
      if (e.source && !seen.has(e.source.sourceId)) seen.set(e.source.sourceId, e.source);
    }
    if (seen.size > 0) merged.sources = Array.from(seen.values());
    if (nodeGateways.length > 0) merged.gateways = nodeGateways;
    // Union of transport classes across every per-source record so the map's
    // RF/UDP/MQTT toggles are additive — a node heard via RF on one source and
    // MQTT on another stays visible under "Show RF" even with "Show MQTT" off.
    // The whole-record merge keeps only the newest transportMechanism, which
    // would otherwise drop the other transports.
    // #4240: merge the per-transport last-seen stamps by taking the MAX across
    // sources, rather than precomputing a class list here. Keeping timestamps
    // (not classes) is what lets the consumer apply the user's active window —
    // a precomputed list would freeze in whatever staleness state it was built
    // with, and Unified nodes would never decay.
    const maxStamp = (key: 'transportLastRf' | 'transportLastMqtt' | 'transportLastUdp') => {
      let best: number | null = null;
      for (const e of entries) {
        const v = (e.node as Record<string, unknown>)[key];
        if (typeof v === 'number' && (best === null || v > best)) best = v;
      }
      return best;
    };
    merged.transportLastRf = maxStamp('transportLastRf');
    merged.transportLastMqtt = maxStamp('transportLastMqtt');
    merged.transportLastUdp = maxStamp('transportLastUdp');

    // Legacy union, still consulted for records that carry no stamps at all
    // (pre-migration-126 rows).
    const classes = new Set<NodeTransportClass>();
    for (const e of entries) {
      for (const c of getNodeTransportClasses(e.node)) classes.add(c);
    }
    merged.transportClasses = Array.from(classes);
    nextByKey.set(key, { inputs, sourceSig, gatewaySig, merged });
    return merged;
  });

  let stableNodes: unknown[] = nodes;
  if (cache) {
    // Every node reused in the same order: hand back last call's array too.
    const prevNodes = cache.nodes;
    if (prevNodes && prevNodes.length === nodes.length && prevNodes.every((n, i) => n === nodes[i])) {
      stableNodes = prevNodes;
    }
    cache.byKey = nextByKey;
    cache.nodes = stableNodes;
  }

  return {
    nodes: stableNodes,
    traceroutes,
    neighborInfo,
    channels,
  };
}

/**
 * The raw per-source bundles behind useDashboardUnifiedData: ONE request for
 * the whole unified view instead of four GETs per source per poll (#3735),
 * polled every 15 s. Exported for a page that needs each source's own rows
 * (the Workspace Overview dashboard's device rows, Task 8.2).
 */
export function useUnifiedDashboardBundles(sourceIds: string[], enabled: boolean, options?: DashboardDataOptions) {
  const { isAuthenticated, authResolved } = useDashboardAuthGate();
  // An explicit `options` wins; otherwise a surrounding scope's (the Workspace Overview, #6365).
  const scoped = useContext(DashboardDataOptionsContext);
  const ageWindow = (options ?? scoped)?.ageWindow === true;
  const sourcesKey = sourceIds.join(',');
  return useQuery({
    queryKey: ['dashboard', 'unified-dashboard', sourcesKey, isAuthenticated, ageWindow],
    queryFn: () =>
      fetchJson<SourceDashboardBundle[]>(
        `${appBasename}/api/unified/dashboard?sources=${encodeURIComponent(sourcesKey)}${ageWindow ? '&ageWindow=settings' : ''}`,
      ),
    enabled: enabled && sourceIds.length > 0 && authResolved,
    retry: false,
    refetchInterval: DASHBOARD_POLL_INTERVAL,
  });
}

/**
 * Hook that fetches the same per-source data as useDashboardSourceData but
 * for *every* source in parallel, then merges into a single dataset for the
 * synthetic "Unified" view. Disabled (returns empty) when `enabled` is false
 * so we don't fan out N HTTP requests when the user isn't on the unified
 * tab.
 */
export function useDashboardUnifiedData(
  sources: Array<string | DashboardSource>,
  enabled: boolean,
  options?: DashboardDataOptions,
): DashboardSourceData {
  // Accept either bare source-id strings (MapAnalysis layers, which never use
  // the per-node `sources` field) or full DashboardSource objects (the Unified
  // dashboard map, which needs source names + protocol for the popup).
  // Callers usually pass a fresh array each render, so everything below keys
  // on a string of the fields the merge reads rather than on `sources` itself.
  const sourceMetaKey = JSON.stringify(
    sources.map((s) =>
      typeof s === 'string'
        ? [s]
        : [s.id, s.name, isAnyMeshCoreSourceType(s.type) ? 'MeshCore' : 'Meshtastic'],
    ),
  );
  const sourceMeta = useMemo(
    () => JSON.parse(sourceMetaKey) as Array<[string] | [string, string, 'MeshCore' | 'Meshtastic']>,
    [sourceMetaKey],
  );
  const sourceIds = sourceMeta.map((m) => m[0]);

  // We re-key the per-source bundles by sourceId and stamp the caller's
  // name/protocol metadata back on so the merge can attribute each node to its source.
  const active = enabled && sourceIds.length > 0;
  const query = useUnifiedDashboardBundles(sourceIds, enabled, options);

  // The merge is expensive on a large mesh (100+ ms), so it runs only when the
  // fetched data, the source metadata or the position-discard toggle changes,
  // not on every render of the consumer. The cache keeps unchanged nodes'
  // merged objects (and the array itself) referentially stable across polls.
  const mergeCacheRef = useRef<UnifiedMergeCache | null>(null);
  const discardInvalid = getDiscardInvalidPositions();
  const merged = useMemo(() => {
    if (!active) return null;
    // A toggle of discard-invalid-positions changes how positions merge, so
    // start a fresh cache rather than reuse nodes merged under the old value.
    if (!mergeCacheRef.current || mergeCacheRef.current.discard !== discardInvalid) {
      mergeCacheRef.current = createUnifiedMergeCache();
    }
    const bundlesById = new Map<string, SourceDashboardBundle>(
      (query.data ?? []).map((b: SourceDashboardBundle): [string, SourceDashboardBundle] => [b.sourceId, b]),
    );
    // Re-attach id/name/protocol so the merge can stamp `sources` onto every node
    // (MeshCore source types map to the MeshCore protocol; everything else is
    // Meshtastic). Bare-string callers carry no metadata, so merged nodes get no
    // `sources` field — matching the previous behavior.
    const perSource: UnifiedSourceBundle[] = sourceMeta.map((m) => {
      const b = bundlesById.get(m[0]);
      return {
        sourceId: m.length > 1 ? m[0] : undefined,
        sourceName: m.length > 1 ? m[1] : undefined,
        protocol: m.length > 1 ? m[2] : undefined,
        nodes: b?.nodes ?? [],
        traceroutes: b?.traceroutes ?? [],
        neighborInfo: b?.neighborInfo ?? [],
        channels: b?.channels ?? [],
        gatewayMembership: b?.gatewayMembership ?? [],
      };
    });
    return mergeUnifiedSourceData(perSource, mergeCacheRef.current);
  }, [active, query.data, sourceMeta, discardInvalid]);

  const isLoading = query.isLoading;
  const isError = query.isError;
  return useMemo<DashboardSourceData>(
    () =>
      merged
        ? { ...merged, status: null, isLoading, isError }
        : {
            nodes: EMPTY,
            traceroutes: EMPTY,
            neighborInfo: EMPTY,
            channels: EMPTY,
            status: null,
            isLoading: false,
            isError: false,
          },
    [merged, isLoading, isError],
  );
}
