/**
 * Tests for the Dashboard data-source adapters (meshtastic + meshcore).
 * Regression coverage for #3139 — verifies the MeshCore adapter maps
 * its native node shape into the NodeInfo shape the Dashboard consumes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/api', () => ({
  default: { get: vi.fn() },
}));
vi.mock('../../utils/deviceRole', () => ({
  // Stand-in that returns a recognisable label per Meshtastic role int
  getDeviceRoleName: (r: number | string) => `role-${r}`,
}));

import api from '../../services/api';
import { nodeNumFromPubkey } from '../../utils/meshcoreNodeNum';
import { meshcoreDashboardSource, meshtasticDashboardSource, reticulumDashboardSource } from './dataSources';

const mockedApiGet = api.get as unknown as ReturnType<typeof vi.fn>;

describe('meshcoreDashboardSource', () => {
  beforeEach(() => {
    mockedApiGet.mockReset();
  });

  it('fetches per-source MeshCore nodes and adapts them into NodeInfo', async () => {
    mockedApiGet.mockResolvedValueOnce({
      data: [
        {
          publicKey: 'abcd1234',
          name: 'Repeater A',
          advType: 2,
          lastHeard: 1_700_000_000_000, // ms, as the server stores it
          rssi: -90,
          snr: 5.5,
          pathLen: 3,
          batteryMv: 4100,
          uptimeSecs: 86_400,
          latitude: 30.1,
          longitude: -90.1,
        },
        {
          publicKey: 'ef567890',
          name: 'Companion B',
          advType: 1,
          // no location — should not synthesize a position
        },
      ],
    });

    const nodes = await meshcoreDashboardSource.fetchNodes('src-1');

    expect(mockedApiGet).toHaveBeenCalledWith('/api/sources/src-1/meshcore/nodes');
    expect(nodes).toHaveLength(2);

    expect(nodes[0]).toMatchObject({
      nodeNum: nodeNumFromPubkey('abcd1234'),
      hopsAway: 3,
      deviceMetrics: { voltage: 4.1, uptimeSeconds: 86_400 },
      user: {
        id: 'abcd1234',
        longName: 'Repeater A',
        role: 2,
      },
      lastHeard: 1_700_000_000, // seconds: the widgets' unit
      rssi: -90,
      snr: 5.5,
      position: { latitude: 30.1, longitude: -90.1 },
    });

    expect(nodes[1].position).toBeUndefined();
  });

  it('carries the favourite flag, so the age window keeps a favourite as the Nodes table does', async () => {
    mockedApiGet.mockResolvedValueOnce({ data: [
      { publicKey: 'fav', name: 'Fav', advType: 1, isFavorite: true },
      { publicKey: 'plain', name: 'Plain', advType: 1 },
    ] });
    const nodes = await meshcoreDashboardSource.fetchNodes('src-1');
    expect((nodes[0] as { isFavorite?: boolean }).isFavorite).toBe(true);
    expect((nodes[1] as { isFavorite?: boolean }).isFavorite).toBe(false);
  });

  it('returns an empty array when no sourceId is provided', async () => {
    const nodes = await meshcoreDashboardSource.fetchNodes(null);
    expect(nodes).toEqual([]);
    expect(mockedApiGet).not.toHaveBeenCalled();
  });

  it('tolerates an unwrapped array response (no { data } envelope)', async () => {
    mockedApiGet.mockResolvedValueOnce([
      { publicKey: 'pk1', name: 'N1', advType: 1 },
    ]);
    const nodes = await meshcoreDashboardSource.fetchNodes('src-1');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].user?.id).toBe('pk1');
  });

  it('keys nodes by publicKey (via user.id)', () => {
    const node = { nodeNum: 0, user: { id: 'pk-xyz' } };
    expect(meshcoreDashboardSource.nodeKey(node)).toBe('pk-xyz');
  });

  it('uses longName for display, falling back to shortName then the fallback id', () => {
    expect(meshcoreDashboardSource.getDisplayName(
      { nodeNum: 0, user: { id: 'pk', longName: 'Full Name', shortName: 'FN' } },
      'pk',
    )).toBe('Full Name');

    expect(meshcoreDashboardSource.getDisplayName(
      { nodeNum: 0, user: { id: 'pk', shortName: 'FN' } },
      'pk',
    )).toBe('FN');

    expect(meshcoreDashboardSource.getDisplayName(undefined, 'fallback-id')).toBe('fallback-id');
  });

  it('labels MeshCore advType correctly (companion/repeater/room)', () => {
    expect(meshcoreDashboardSource.getRoleName({ nodeNum: 0, user: { id: 'a', role: 1 } })).toBe('Companion');
    expect(meshcoreDashboardSource.getRoleName({ nodeNum: 0, user: { id: 'a', role: 2 } })).toBe('Repeater');
    expect(meshcoreDashboardSource.getRoleName({ nodeNum: 0, user: { id: 'a', role: 3 } })).toBe('Room Server');
    expect(meshcoreDashboardSource.getRoleName({ nodeNum: 0, user: { id: 'a', role: 0 } })).toBe('Unknown');
    expect(meshcoreDashboardSource.getRoleName(undefined)).toBeNull();
    expect(meshcoreDashboardSource.getRoleName({ nodeNum: 0, user: { id: 'a' } })).toBeNull();
  });

  it('supports all six custom widgets and skips the Meshtastic voltage fallback', () => {
    expect([...meshcoreDashboardSource.widgets.supported].sort()).toEqual([
      'distanceDistribution', 'hopDistanceHeatmap', 'hopDistribution', 'liveMeshActivity', 'nodeStatus', 'traceroute',
    ]);
    expect(meshcoreDashboardSource.widgets.voltageFallback).toBe(false);
  });

  it('leaves hopsAway and deviceMetrics unset for flood routes and silent nodes', async () => {
    mockedApiGet.mockResolvedValueOnce({
      data: [
        { publicKey: 'aa'.repeat(32), name: 'Flood', advType: 1, pathLen: -1 },
        { publicKey: 'bb'.repeat(32), name: 'Unknown', advType: 1, pathLen: 255 },
        { publicKey: 'cc'.repeat(32), name: 'Direct', advType: 1, pathLen: 0 },
      ],
    });
    const nodes = await meshcoreDashboardSource.fetchNodes('src-1');
    expect(nodes[0].hopsAway).toBeUndefined();
    expect(nodes[1].hopsAway).toBeUndefined();
    expect(nodes[2].hopsAway).toBe(0);
    expect((nodes[0] as { deviceMetrics?: unknown }).deviceMetrics).toBeUndefined();
    expect(nodes[0].lastHeard).toBeUndefined();
  });

  it('marks ch1..ch4 LPP env sensors as solar-default-on', () => {
    expect(meshcoreDashboardSource.solarDefaultTypes.has('mc_battery_volts_ch1')).toBe(true);
    expect(meshcoreDashboardSource.solarDefaultTypes.has('mc_battery_volts_ch4')).toBe(true);
    expect(meshcoreDashboardSource.solarDefaultTypes.has('mc_temperature_ch1')).toBe(true);
    expect(meshcoreDashboardSource.solarDefaultTypes.has('mc_humidity_ch2')).toBe(true);
    expect(meshcoreDashboardSource.solarDefaultTypes.has('mc_status_uptime_secs')).toBe(false);
  });
});

describe('reticulumDashboardSource', () => {
  beforeEach(() => {
    mockedApiGet.mockReset();
  });

  // fetchNodes (Phase 3) fans out to BOTH /interfaces and /destinations, so
  // tests route by URL rather than relying on call order.
  function mockEndpoints(opts: { interfaces?: unknown; destinations?: unknown } = {}) {
    mockedApiGet.mockImplementation((url: string) => {
      if (url.endsWith('/interfaces')) return Promise.resolve(opts.interfaces ?? { data: [] });
      if (url.endsWith('/destinations')) return Promise.resolve(opts.destinations ?? { data: [] });
      return Promise.resolve({ data: [] });
    });
  }

  it('fetches per-source Reticulum interfaces and adapts them into NodeInfo', async () => {
    mockEndpoints({
      interfaces: {
        data: [
          {
            interfaceName: 'TCPServer',
            interfaceType: 'TCPServerInterface',
            mode: 'full',
            status: 'online',
            online: true,
            bitrate: 115200,
            txBytes: 1024,
            rxBytes: 2048,
            lastSeenAt: 1_700_000_000,
          },
        ],
      },
    });

    const nodes = await reticulumDashboardSource.fetchNodes('src-1');

    expect(mockedApiGet).toHaveBeenCalledWith('/api/sources/src-1/reticulum/interfaces');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      nodeNum: 0,
      user: {
        id: 'rns:iface:TCPServer',
        longName: 'TCPServer',
        shortName: 'TCPS',
      },
      lastHeard: 1_700_000_000,
    });
  });

  it('keys the synthetic node id as rns:iface:<interfaceName> — must match reticulumInterfaceNodeId()', async () => {
    mockEndpoints({
      interfaces: {
        data: [{ interfaceName: 'RNode_1', status: 'online', online: true, txBytes: 0, rxBytes: 0, lastSeenAt: 0 }],
      },
    });
    const nodes = await reticulumDashboardSource.fetchNodes('src-1');
    expect(nodes[0].user?.id).toBe('rns:iface:RNode_1');
  });

  it('returns an empty array when no sourceId is provided', async () => {
    const nodes = await reticulumDashboardSource.fetchNodes(null);
    expect(nodes).toEqual([]);
    expect(mockedApiGet).not.toHaveBeenCalled();
  });

  it('tolerates an unwrapped array response (no { data } envelope)', async () => {
    mockEndpoints({
      interfaces: [
        { interfaceName: 'Iface1', status: 'online', online: true, txBytes: 0, rxBytes: 0, lastSeenAt: 0 },
      ],
    });
    const nodes = await reticulumDashboardSource.fetchNodes('src-1');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].user?.id).toBe('rns:iface:Iface1');
  });

  it('surfaces destinations that share a position, keyed as rns:dest:<hash>', async () => {
    mockEndpoints({
      destinations: {
        data: [
          { destinationHash: 'deadbeefcafef00d', displayName: 'Alice', appName: 'sideband', isFavorite: false, lastSeen: 100, positionUpdatedAt: 1_700_000_500 },
          { destinationHash: 'feedface00000000', displayName: 'NoTelemetry', appName: null, isFavorite: false, lastSeen: 90, positionUpdatedAt: null },
        ],
      },
    });
    const nodes = await reticulumDashboardSource.fetchNodes('src-1');
    expect(mockedApiGet).toHaveBeenCalledWith('/api/sources/src-1/reticulum/destinations');
    // Only the positioned destination surfaces; the announce-only one is dropped.
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      nodeNum: 0,
      user: { id: 'rns:dest:deadbeefcafef00d', longName: 'Alice', shortName: 'dead' },
      lastHeard: 1_700_000_500,
    });
  });

  it('surfaces favorite destinations even without a position', async () => {
    mockEndpoints({
      destinations: {
        data: [
          { destinationHash: 'abc123abc123abc1', displayName: null, appName: 'nomadnet', isFavorite: true, lastSeen: 200, positionUpdatedAt: null },
        ],
      },
    });
    const nodes = await reticulumDashboardSource.fetchNodes('src-1');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].user?.id).toBe('rns:dest:abc123abc123abc1');
    // Falls back to appName when displayName is null.
    expect(nodes[0].user?.longName).toBe('nomadnet');
    expect(nodes[0].lastHeard).toBe(200);
  });

  it('tolerates a failed destinations fetch (interfaces still surface)', async () => {
    mockedApiGet.mockImplementation((url: string) => {
      if (url.endsWith('/interfaces')) {
        return Promise.resolve({ data: [{ interfaceName: 'Only', status: 'online', online: true, txBytes: 0, rxBytes: 0, lastSeenAt: 5 }] });
      }
      return Promise.reject(new Error('destinations boom'));
    });
    const nodes = await reticulumDashboardSource.fetchNodes('src-1');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].user?.id).toBe('rns:iface:Only');
  });

  it('keys nodes by interface id (via user.id)', () => {
    const node = { nodeNum: 0, user: { id: 'rns:iface:Foo' } };
    expect(reticulumDashboardSource.nodeKey(node)).toBe('rns:iface:Foo');
  });

  it('uses longName for display, falling back to shortName then the fallback id', () => {
    expect(reticulumDashboardSource.getDisplayName(
      { nodeNum: 0, user: { id: 'rns:iface:X', longName: 'Full Name', shortName: 'FN' } },
      'rns:iface:X',
    )).toBe('Full Name');

    expect(reticulumDashboardSource.getDisplayName(undefined, 'fallback-id')).toBe('fallback-id');
  });

  it('has no role concept this phase (R3 no-op)', () => {
    expect(reticulumDashboardSource.getRoleName({ nodeNum: 0, user: { id: 'a' } })).toBeNull();
    expect(reticulumDashboardSource.getRoleName(undefined)).toBeNull();
  });

  it('hides custom widgets and the role filter (R1/R3 descope)', () => {
    expect(reticulumDashboardSource.widgets.supported.size).toBe(0);
    expect(reticulumDashboardSource.showRoleFilter).toBe(false);
  });

  it('has no solar-default telemetry types this phase (R1 descope)', () => {
    expect(reticulumDashboardSource.solarDefaultTypes.size).toBe(0);
  });
});

describe('meshtasticDashboardSource (regression — default unchanged)', () => {
  beforeEach(() => {
    mockedApiGet.mockReset();
  });

  it('still hits /api/nodes with the source-query suffix', async () => {
    mockedApiGet.mockResolvedValueOnce([
      { nodeNum: 1, user: { id: '!aabb' } },
    ]);
    const nodes = await meshtasticDashboardSource.fetchNodes('src-2');
    expect(mockedApiGet).toHaveBeenCalledWith('/api/nodes?sourceId=src-2');
    expect(nodes).toHaveLength(1);
  });

  it('shows custom widgets (Meshtastic preserves the prior behaviour)', () => {
    expect(meshtasticDashboardSource.widgets.supported.size).toBe(6);
    expect(meshtasticDashboardSource.widgets.voltageFallback).toBe(true);
  });

  it('keys nodes by user.id', () => {
    expect(meshtasticDashboardSource.nodeKey({ nodeNum: 1, user: { id: '!abcd' } })).toBe('!abcd');
  });
});
