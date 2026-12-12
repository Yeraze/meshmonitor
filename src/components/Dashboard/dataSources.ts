/**
 * Dashboard data sources — abstraction layer that lets the per-source
 * Dashboard component render for either a Meshtastic or a MeshCore source.
 *
 * The Dashboard was originally built against Meshtastic-only assumptions
 * (`/api/nodes` endpoint, `user.id`-keyed node map, `getDeviceRoleName`
 * for role labels, custom widgets that depend on Meshtastic protocol
 * concepts). This module abstracts those bits so the same component can
 * back both source types — see issue #3139.
 *
 * The Meshtastic source preserves prior behaviour byte-for-byte and is
 * the default when no explicit data source is passed.
 */

import api from '../../services/api';
import { getDeviceRoleName } from '../../utils/deviceRole';
import { nodeNumFromPubkey } from '../../utils/meshcoreNodeNum';
import type { WidgetType } from '../AddWidgetModal';
import type { NodeInfo } from './types';

/** Every custom widget type, for sources that support the full set. */
const ALL_WIDGET_TYPES: ReadonlySet<WidgetType> = new Set<WidgetType>([
  'nodeStatus', 'traceroute', 'hopDistribution', 'distanceDistribution', 'hopDistanceHeatmap', 'liveMeshActivity',
]);

/** Which custom widgets a source offers, and how NodeStatus finds a missing voltage. */
export interface DashboardWidgetSupport {
  /** Widget types the "Add Widget" modal offers; an empty set hides the button. */
  readonly supported: ReadonlySet<WidgetType>;
  /**
   * NodeStatus asks `/api/telemetry/:nodeId` for a voltage the node row lacks.
   * That route is Meshtastic-only, so other sources turn it off.
   */
  readonly voltageFallback: boolean;
}

/**
 * Shape of the data the per-source Dashboard needs from its source. Each
 * implementation knows how to fetch and adapt its native node shape into
 * the common `NodeInfo` type the Dashboard renders against.
 */
export interface DashboardDataSource {
  /** Identifier for testing / debug logs. */
  readonly kind: 'meshtastic' | 'meshcore' | 'reticulum';

  /** Fetch the source's nodes and return them as `NodeInfo`s. */
  fetchNodes: (sourceId: string | null) => Promise<NodeInfo[]>;

  /** Extract the dedup / lookup key (matches `FavoriteChart.nodeId`). */
  nodeKey: (node: NodeInfo) => string | undefined;

  /** Human-readable display name; falls back to `fallbackId` when node is unknown. */
  getDisplayName: (node: NodeInfo | undefined, fallbackId: string) => string;

  /** Device-role label for the filter dropdown, or null if the node has no role. */
  getRoleName: (node: NodeInfo | undefined) => string | null;

  /** Telemetry types that should show the solar overlay on by default. */
  readonly solarDefaultTypes: ReadonlySet<string>;

  /** Custom-widget support (replaces the old `showCustomWidgets` flag, #6263 S6). */
  readonly widgets: DashboardWidgetSupport;

  /** Whether the device-role filter dropdown is shown. */
  readonly showRoleFilter: boolean;

  /**
   * How the Add Widget node picker asks a node for telemetry (#6599). Absent
   * = the picker does not offer a query for this source.
   */
  readonly telemetryQuery?: DashboardTelemetryQuery;

  /**
   * Metrics the picker offers under "Track anyway" when a node has no
   * telemetry yet (#6599). The widget stays empty until data arrives.
   */
  readonly trackAnywayTypes: readonly string[];
}

/** Result of one telemetry query send (#6599). */
export interface DashboardTelemetryQueryResult {
  /** Rows the server already stored from the reply (blocking mode only). */
  written?: number;
}

/**
 * One source's "ask this node for telemetry" call (#6599). Both modes put
 * packets on the mesh; the picker confirms with the user first.
 */
export interface DashboardTelemetryQuery {
  /**
   * `poll`: the send returns once the packet is queued; the picker watches the
   * stored telemetry for `replyWaitMs`. `blocking`: the send returns once the
   * node answered or every try ran out (server-side retry cascade).
   */
  readonly mode: 'poll' | 'blocking';
  /** How long the picker watches for rows in `poll` mode. */
  readonly replyWaitMs: number;
  /** Telemetry kinds the user can choose (first = default); empty = no choice. */
  readonly kinds: readonly string[];
  send: (sourceId: string | null, node: NodeInfo, kind?: string) => Promise<DashboardTelemetryQueryResult>;
}

/** Meshtastic waits this long for a telemetry reply; no retry (#6599). */
export const MESHTASTIC_TELEMETRY_REPLY_WAIT_MS = 60_000;

// ---------------------------------------------------------------------------
// Meshtastic data source (default)
// ---------------------------------------------------------------------------

const MESHTASTIC_SOLAR_DEFAULT_ON_TYPES = new Set<string>([
  'batteryLevel', 'voltage',
  'ch1Voltage', 'ch1Current',
  'ch2Voltage', 'ch2Current',
  'ch3Voltage', 'ch3Current',
  'ch4Voltage', 'ch4Current',
  'ch5Voltage', 'ch5Current',
  'ch6Voltage', 'ch6Current',
  'ch7Voltage', 'ch7Current',
  'ch8Voltage', 'ch8Current',
  'temperature', 'humidity', 'pressure',
]);

export const meshtasticDashboardSource: DashboardDataSource = {
  kind: 'meshtastic',
  fetchNodes: async (sourceId) => {
    const sourceQuery = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    return api.get<NodeInfo[]>(`/api/nodes${sourceQuery}`);
  },
  nodeKey: (node) => node.user?.id,
  getDisplayName: (node, fallbackId) =>
    node?.user?.longName || node?.user?.shortName || fallbackId,
  getRoleName: (node) => {
    const role = node?.user?.role;
    if (role === undefined || role === null) return null;
    return getDeviceRoleName(role);
  },
  solarDefaultTypes: MESHTASTIC_SOLAR_DEFAULT_ON_TYPES,
  widgets: { supported: ALL_WIDGET_TYPES, voltageFallback: true },
  showRoleFilter: true,
  // One request through POST /api/telemetry/request (meshtasticDeviceLimiter),
  // then watch for rows for 60 s. No retry.
  telemetryQuery: {
    mode: 'poll',
    replyWaitMs: MESHTASTIC_TELEMETRY_REPLY_WAIT_MS,
    kinds: ['device', 'environment', 'power', 'airQuality'],
    send: async (sourceId, node, kind) => {
      await api.post('/api/telemetry/request', {
        destination: node.nodeNum,
        telemetryType: kind || 'device',
        sourceId: sourceId || undefined,
      });
      return {};
    },
  },
  trackAnywayTypes: ['batteryLevel', 'voltage', 'temperature', 'humidity', 'pressure'],
};

// ---------------------------------------------------------------------------
// MeshCore data source
// ---------------------------------------------------------------------------

/**
 * Raw shape returned by `GET /api/sources/:id/meshcore/nodes` (the
 * registered serverside `MeshCoreNode`). Kept as a local type — we
 * deliberately don't import the server's interface so this module stays
 * frontend-only.
 */
interface RawMeshCoreNode {
  publicKey: string;
  name: string;
  advType: number; // 0=unknown, 1=companion, 2=repeater, 3=room server
  lastHeard?: number;
  rssi?: number;
  snr?: number;
  latitude?: number;
  longitude?: number;
  /** Hop count of the stored route; absent or negative = flood / unknown. */
  pathLen?: number;
  batteryMv?: number;
  uptimeSecs?: number;
  /** The node's favourite flag; the Workspace's health tiles keep favourites past the age window, as the Nodes table does. */
  isFavorite?: boolean;
}

const MESHCORE_ADV_TYPE_LABELS: Record<number, string> = {
  0: 'Unknown',
  1: 'Companion',
  2: 'Repeater',
  3: 'Room Server',
};

// LPP env-sensor types that warrant the solar overlay. Status counters
// (uptime, packets, rssi/snr) don't benefit from a solar curve.
const MESHCORE_SOLAR_DEFAULT_ON_TYPES = new Set<string>([
  // Multi-channel battery / voltage / current
  ...['ch1', 'ch2', 'ch3', 'ch4', 'ch5', 'ch6', 'ch7', 'ch8'].flatMap((ch) => [
    `mc_battery_volts_${ch}`,
    `mc_voltage_${ch}`,
    `mc_current_${ch}`,
  ]),
  // Environmental sensors (single-channel typical, but support up to 4)
  ...['ch1', 'ch2', 'ch3', 'ch4'].flatMap((ch) => [
    `mc_temperature_${ch}`,
    `mc_humidity_${ch}`,
    `mc_pressure_${ch}`,
  ]),
]);

export const meshcoreDashboardSource: DashboardDataSource = {
  kind: 'meshcore',
  fetchNodes: async (sourceId) => {
    if (!sourceId) return [];
    // MeshCore nodes are served per-source, not globally.
    const response = await api.get<{ data?: RawMeshCoreNode[] } | RawMeshCoreNode[]>(
      `/api/sources/${encodeURIComponent(sourceId)}/meshcore/nodes`,
    );
    const raw: RawMeshCoreNode[] = Array.isArray(response)
      ? response
      : (response?.data ?? []);
    return raw.map((mc): NodeInfo => ({
      // Synthetic, display-only number (collides with a Meshtastic nodeNum
      // about 1 in 2^31). Identity stays `user.id` (the public key).
      nodeNum: nodeNumFromPubkey(mc.publicKey),
      user: {
        id: mc.publicKey,
        longName: mc.name,
        shortName: mc.name?.slice(0, 4),
        role: mc.advType,
      },
      // MeshCore stores lastHeard in ms; every widget reads seconds.
      lastHeard: mc.lastHeard != null ? Math.floor(mc.lastHeard / 1000) : undefined,
      // Hop count of the stored route; the widgets read it as hopsAway.
      hopsAway: mc.pathLen != null && mc.pathLen >= 0 && mc.pathLen < 64 ? mc.pathLen : undefined,
      deviceMetrics:
        mc.batteryMv != null || mc.uptimeSecs != null
          ? {
              voltage: mc.batteryMv != null ? mc.batteryMv / 1000 : undefined,
              uptimeSeconds: mc.uptimeSecs ?? undefined,
            }
          : undefined,
      snr: mc.snr,
      rssi: mc.rssi,
      position:
        mc.latitude != null && mc.longitude != null
          ? { latitude: mc.latitude, longitude: mc.longitude }
          : undefined,
      isFavorite: mc.isFavorite === true,
    } as NodeInfo));
  },
  nodeKey: (node) => node.user?.id,
  getDisplayName: (node, fallbackId) =>
    node?.user?.longName || node?.user?.shortName || fallbackId,
  getRoleName: (node) => {
    const advType = node?.user?.role;
    if (advType === undefined || advType === null) return null;
    const key = typeof advType === 'number' ? advType : Number(advType);
    return MESHCORE_ADV_TYPE_LABELS[key] ?? null;
  },
  solarDefaultTypes: MESHCORE_SOLAR_DEFAULT_ON_TYPES,
  // All six widgets read fields the adapter above supplies (#6263 S6).
  widgets: { supported: ALL_WIDGET_TYPES, voltageFallback: false },
  showRoleFilter: true,
  // Server-side cascade (3 direct tries, path reset, 1 flood) under one
  // manual mesh-TX slot; answers once the node replied or every try ran out.
  telemetryQuery: {
    mode: 'blocking',
    replyWaitMs: 0,
    kinds: [],
    send: async (sourceId, node) => {
      if (!sourceId || !node.user?.id) throw new Error('No MeshCore source');
      const res = await api.post<{ success: boolean; data?: { written?: number } }>(
        `/api/sources/${encodeURIComponent(sourceId)}/meshcore/nodes/${encodeURIComponent(node.user.id)}/telemetry/query`,
        {},
      );
      return { written: res?.data?.written ?? 0 };
    },
  },
  trackAnywayTypes: [
    'mc_status_battery_volts', 'mc_voltage_ch1', 'mc_temperature_ch1', 'mc_humidity_ch1', 'mc_pressure_ch1',
  ],
};

// ---------------------------------------------------------------------------
// Reticulum data source (#3960 Phase 1b WP1)
// ---------------------------------------------------------------------------

/**
 * Raw shape returned by `GET /api/sources/:id/reticulum/interfaces` (mirrors
 * the server's `ReticulumInterfaceRow`, `src/db/repositories/reticulum.ts`).
 * Kept as a local type — like `RawMeshCoreNode` above, this module
 * deliberately doesn't import server types so it stays frontend-only.
 */
interface RawReticulumInterface {
  interfaceName: string;
  interfaceType: string | null;
  mode: string | null;
  status: string;
  online: boolean;
  bitrate: number | null;
  txBytes: number;
  rxBytes: number;
  lastSeenAt: number;
}

/**
 * Synthetic node-id for a Reticulum interface's throughput-history telemetry
 * rows. MUST equal `reticulumInterfaceNodeId()` in
 * `src/server/services/reticulumTelemetry.ts` — the server-side function
 * that actually derives the `telemetry.nodeId` these history rows are keyed
 * on (§3e of the Phase 1b build spec). Re-declared rather than imported to
 * keep this module frontend-only, matching the MeshCore adapter's
 * convention above.
 */
function reticulumInterfaceNodeId(interfaceName: string): string {
  return `rns:iface:${interfaceName}`;
}

/**
 * Raw shape returned by `GET /api/sources/:id/reticulum/destinations` (mirrors
 * the server's `ReticulumDestinationRow`). Only the fields this adapter reads.
 */
interface RawReticulumDestination {
  destinationHash: string;
  displayName: string | null;
  appName: string | null;
  isFavorite: boolean;
  lastSeen: number;
  positionUpdatedAt: number | null;
}

/**
 * Synthetic node-id for a Reticulum destination's Sideband sensor-history
 * rows. MUST equal `reticulumDestinationNodeId()` in
 * `src/server/services/reticulumTelemetry.ts` (Phase 3 WP4) — the server keys
 * the shared `telemetry` rows on this exact string. Re-declared, not imported,
 * to keep this module frontend-only (matches the interface helper above).
 */
function reticulumDestinationNodeId(destinationHash: string): string {
  return `rns:dest:${destinationHash}`;
}

export const reticulumDashboardSource: DashboardDataSource = {
  kind: 'reticulum',
  fetchNodes: async (sourceId) => {
    if (!sourceId) return [];
    // Reticulum data is served per-source, not globally. Interfaces carry
    // throughput history; destinations carry Sideband sensor/position history
    // (Phase 3). Fetch both so the Dashboard lists the peers actually sharing
    // telemetry with this identity.
    const base = `/api/sources/${encodeURIComponent(sourceId)}/reticulum`;
    const [ifaceRes, destRes] = await Promise.all([
      api.get<{ data?: RawReticulumInterface[] } | RawReticulumInterface[]>(`${base}/interfaces`),
      api.get<{ data?: RawReticulumDestination[] } | RawReticulumDestination[]>(`${base}/destinations`)
        .catch(() => [] as RawReticulumDestination[]),
    ]);
    const interfaces: RawReticulumInterface[] = Array.isArray(ifaceRes)
      ? ifaceRes
      : (ifaceRes?.data ?? []);
    const destinations: RawReticulumDestination[] = Array.isArray(destRes)
      ? destRes
      : (destRes?.data ?? []);

    const interfaceNodes = interfaces.map((iface): NodeInfo => ({
      // Reticulum interfaces have no integer nodeNum — leave 0, matching the
      // MeshCore adapter's convention; the Dashboard's nodeNum-dependent
      // custom-widget machinery is hidden via `widgets.supported` below.
      nodeNum: 0,
      user: {
        id: reticulumInterfaceNodeId(iface.interfaceName),
        longName: iface.interfaceName,
        shortName: iface.interfaceName?.slice(0, 4),
      },
      lastHeard: iface.lastSeenAt,
    }));

    // Only surface destinations that actually share telemetry with us — those
    // with a Sideband position, or explicit favorites (peers the user tracks).
    // Announced-only destinations would flood the list with no history to show.
    const destinationNodes = destinations
      .filter(d => d.positionUpdatedAt != null || d.isFavorite)
      .map((d): NodeInfo => ({
        nodeNum: 0,
        user: {
          id: reticulumDestinationNodeId(d.destinationHash),
          longName: d.displayName || d.appName || d.destinationHash.slice(0, 12),
          shortName: d.destinationHash.slice(0, 4),
        },
        lastHeard: d.positionUpdatedAt ?? d.lastSeen,
      }));

    return [...interfaceNodes, ...destinationNodes];
  },
  nodeKey: (node) => node.user?.id,
  getDisplayName: (node, fallbackId) =>
    node?.user?.longName || node?.user?.shortName || fallbackId,
  // R3 (Phase 1b build spec §0): nodeTypeCategory / role concept is a no-op
  // this phase — Reticulum interfaces have no analogous role field.
  getRoleName: () => null,
  // R1 (Phase 1b build spec §0): interface gauges besides bitrate/tx/rx are
  // descoped, and none of the persisted fields warrant a solar overlay.
  solarDefaultTypes: new Set<string>(),
  widgets: { supported: new Set<WidgetType>(), voltageFallback: false },
  showRoleFilter: false,
  trackAnywayTypes: [],
};
