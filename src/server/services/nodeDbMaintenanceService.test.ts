/**
 * Tests for NodeDB maintenance operations (#3962 Phase 4.2a PR2 §4f).
 *
 * `mapDbNodeToDeviceInfo` is a pure function — tested directly, including the
 * BIGINT-coercion pin (CLAUDE.md multi-DB rule): `nodeNum` passes through as
 * whatever type the (already-normalized) DB row provides, with no accidental
 * stringification/boxing along the way.
 *
 * `NodeDbMaintenanceService` is tested against a minimal fake implementing
 * only the narrow public surface it depends on (mirrors the real
 * MeshtasticManager accessors added for this extraction:
 * `isTransportReady`/`isDeviceConnected`/`getLocalNodeInfo`/
 * `sendLocalAdminPacket`/`removeDeviceNodeNum`/`connect`/`sendWantConfigId`/
 * `requestAllModuleConfigs`).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getLatestTelemetryValueForAllNodes = vi.fn();
const getLatestTelemetrySampleForAllNodes = vi.fn();
const getAllNodes = vi.fn();

vi.mock('../../services/database.js', () => ({
  default: {
    telemetry: {
      getLatestTelemetryValueForAllNodes: (...args: unknown[]) => getLatestTelemetryValueForAllNodes(...args),
      getLatestTelemetrySampleForAllNodes: (...args: unknown[]) => getLatestTelemetrySampleForAllNodes(...args),
    },
    nodes: {
      getAllNodes: (...args: unknown[]) => getAllNodes(...args),
    },
  },
}));

const createPurgeNodeDbMessage = vi.fn();
const createAdminPacket = vi.fn();
const createRemoveNodeMessage = vi.fn();

vi.mock('../protobufService.js', () => ({
  default: {
    createPurgeNodeDbMessage: (...args: unknown[]) => createPurgeNodeDbMessage(...args),
    createAdminPacket: (...args: unknown[]) => createAdminPacket(...args),
    createRemoveNodeMessage: (...args: unknown[]) => createRemoveNodeMessage(...args),
  },
}));

import { mapDbNodeToDeviceInfo as mapDbNodeTwin } from '../utils/dbNodeMapper.js';
import { mapDbNodeToDeviceInfo, NodeDbMaintenanceService } from './nodeDbMaintenanceService.js';

describe('mapDbNodeToDeviceInfo', () => {
  /**
   * #5317: this mapper is an explicit allowlist, so a new column reaches the
   * client only if it is named here. `importedAt` was added to the schema, the
   * repository and the route, and still arrived undefined in /api/poll until
   * this line existed — the node list could not badge an imported node.
   */
  it('carries importedAt through so the client can badge a never-heard import', () => {
    const result = mapDbNodeToDeviceInfo({
      nodeNum: 0x3f60a525,
      nodeId: '!3f60a525',
      longName: 'Rigel',
      shortName: 'Rig',
      importedAt: 1_700_000_000_000,
    });
    expect(result.importedAt).toBe(1_700_000_000_000);
  });

  it('carries hideFromMap through so the client knows a node is hidden (#5952)', () => {
    const base = { nodeNum: 0x3f60a525, nodeId: '!3f60a525', longName: 'Rigel', shortName: 'Rig' };
    expect(mapDbNodeToDeviceInfo({ ...base, hideFromMap: 1 }).hideFromMap).toBe(true);
    expect(mapDbNodeToDeviceInfo({ ...base, hideFromMap: true }).hideFromMap).toBe(true);
    expect(mapDbNodeToDeviceInfo({ ...base, hideFromMap: 0 }).hideFromMap).toBe(false);
    expect(mapDbNodeToDeviceInfo({ ...base, hideFromMap: null }).hideFromMap).toBeUndefined();
  });

  it('carries notes through so other browsers see a saved note (#3921)', () => {
    const base = { nodeNum: 0x3f60a525, nodeId: '!3f60a525', longName: 'Rigel', shortName: 'Rig' };
    expect(mapDbNodeToDeviceInfo({ ...base, notes: 'rooftop, solar' }).notes).toBe('rooftop, solar');
    expect(mapDbNodeToDeviceInfo({ ...base, notes: '' }).notes).toBe('');
    expect(mapDbNodeToDeviceInfo({ ...base, notes: null }).notes).toBeUndefined();
  });

  it.each([['service', mapDbNodeToDeviceInfo], ['twin', mapDbNodeTwin]])('carries version and signing through (#6950, %s)', (_name, map) => {
    const base = { nodeNum: 0x3f60a525, nodeId: '!3f60a525', longName: 'Rigel', shortName: 'Rig' };
    expect(map({ ...base, firmwareVersion: '2.8.1.abc', hasXeddsaSigned: 1, lastSignedAt: 1_700_000_000 }))
      .toMatchObject({ firmwareVersion: '2.8.1.abc', hasXeddsaSigned: true, lastSignedAt: 1_700_000_000 });
    const plain = map({ ...base, firmwareVersion: null, hasXeddsaSigned: null, lastSignedAt: null });
    for (const k of ['firmwareVersion', 'hasXeddsaSigned', 'lastSignedAt']) expect(plain).not.toHaveProperty(k);
  });

  it('omits importedAt for a node that was heard rather than imported', () => {
    const result = mapDbNodeToDeviceInfo({
      nodeNum: 0x3f60a525,
      nodeId: '!3f60a525',
      longName: 'Rigel',
      shortName: 'Rig',
      importedAt: null,
    });
    expect(result.importedAt).toBeUndefined();
  });

  it('passes nodeNum through verbatim (BIGINT coercion happens upstream in the repository, not here)', () => {
    const node = {
      nodeNum: 123456789,
      nodeId: '!075bcd15',
      longName: 'Test Node',
      shortName: 'TST',
    };
    const result = mapDbNodeToDeviceInfo(node);
    expect(result.nodeNum).toBe(123456789);
    expect(typeof result.nodeNum).toBe('number');
  });

  it('maps core user/device fields', () => {
    const node = {
      nodeNum: 42,
      nodeId: '!0000002a',
      longName: 'Alpha',
      shortName: 'A1',
      hwModel: 9,
      batteryLevel: 87,
      lastHeard: 1000,
      snr: 5.5,
      rssi: -90,
    };
    const result: any = mapDbNodeToDeviceInfo(node, 3600, -110);
    expect(result.user?.longName).toBe('Alpha');
    expect(result.user?.shortName).toBe('A1');
    expect(result.deviceMetrics?.batteryLevel).toBe(87);
    expect(result.deviceMetrics?.uptimeSeconds).toBe(3600);
    // `noiseFloor` is populated at runtime but not declared on the DeviceInfo
    // interface (pre-existing gap, same as isFavorite/keyIsLowEntropy/etc.).
    expect(result.deviceMetrics?.noiseFloor).toBe(-110);
    expect(result.lastHeard).toBe(1000);
    expect(result.snr).toBe(5.5);
    expect(result.rssi).toBe(-90);
  });

  it('omits optional fields the row does not carry, and includes boolean flags only when present', () => {
    const node = { nodeNum: 1, nodeId: '!00000001', longName: '', shortName: '' };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.isFavorite).toBeUndefined();
    expect(result.position).toBeUndefined();

    const withFlags = { ...node, isFavorite: 1, isIgnored: 0, latitude: 1.5, longitude: 2.5, altitude: 10 };
    const result2: any = mapDbNodeToDeviceInfo(withFlags);
    expect(result2.isFavorite).toBe(true);
    expect(result2.isIgnored).toBe(false);
    expect(result2.position).toEqual({ latitude: 1.5, longitude: 2.5, altitude: 10 });
  });

  /**
   * #5101 WP4 / R1: the four transport-stamp fields the client's
   * `getNodeTransportClasses` reads. Without this pass-through the
   * per-source Nodes map fell back to `viaMqtt` alone (no UDP, no #4240
   * decay) — see finding 1 in TRANSPORT_BREAKDOWN_P1_SPEC.md.
   */
  it('passes the four transport-stamp fields through, Number-coerced', () => {
    const node = {
      nodeNum: 1,
      nodeId: '!00000001',
      longName: '',
      shortName: '',
      transportMechanism: 5,
      transportLastRf: 1_700_000_000,
      transportLastMqtt: 1_700_000_100,
      transportLastUdp: 1_700_000_200,
    };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.transportMechanism).toBe(5);
    expect(result.transportLastRf).toBe(1_700_000_000);
    expect(result.transportLastMqtt).toBe(1_700_000_100);
    expect(result.transportLastUdp).toBe(1_700_000_200);
  });

  it('coerces PG BIGINT strings on the transport stamps to numbers', () => {
    const node = {
      nodeNum: 1,
      nodeId: '!00000001',
      longName: '',
      shortName: '',
      transportLastRf: '1700000000' as unknown as number,
    };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.transportLastRf).toBe(1700000000);
    expect(typeof result.transportLastRf).toBe('number');
  });

  it('omits the transport-stamp fields the row does not carry', () => {
    const node = { nodeNum: 1, nodeId: '!00000001', longName: '', shortName: '' };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.transportMechanism).toBeUndefined();
    expect(result.transportLastRf).toBeUndefined();
    expect(result.transportLastMqtt).toBeUndefined();
    expect(result.transportLastUdp).toBeUndefined();
  });

  /**
   * #5364/#5365: the likely-aircraft classification fields. SQLite stores
   * `likelyAircraft` as 0/1 — the mapper must coerce it to a real boolean,
   * not pass the integer through.
   */
  it('maps the likely-aircraft classification fields (SQLite 1 -> true)', () => {
    const node = {
      nodeNum: 1,
      nodeId: '!00000001',
      longName: '',
      shortName: '',
      likelyAircraft: 1,
      aircraftBasis: 'agl',
      groundElevation: 200,
      heightAboveGround: 3000,
    };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.likelyAircraft).toBe(true);
    expect(result.aircraftBasis).toBe('agl');
    expect(result.groundElevation).toBe(200);
    expect(result.heightAboveGround).toBe(3000);
  });

  it('maps likelyAircraft=0 to false, not omitted', () => {
    const node = { nodeNum: 1, nodeId: '!00000001', longName: '', shortName: '', likelyAircraft: 0, aircraftBasis: 'msl' };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.likelyAircraft).toBe(false);
    expect(result.aircraftBasis).toBe('msl');
  });

  it('omits the aircraft fields the row does not carry (never classified)', () => {
    const node = { nodeNum: 1, nodeId: '!00000001', longName: '', shortName: '' };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.likelyAircraft).toBeUndefined();
    expect(result.aircraftBasis).toBeUndefined();
    expect(result.groundElevation).toBeUndefined();
    expect(result.heightAboveGround).toBeUndefined();
    expect(result.aircraftAgedOutAt).toBeUndefined();
    expect(result.aircraftFixedAt).toBeUndefined();
  });

  it('maps the Phase 2 aged-out and fixed marks (#5364/#5365)', () => {
    const node = {
      nodeNum: 1, nodeId: '!00000001', longName: '', shortName: '',
      aircraftAgedOutAt: '1700000000000', aircraftFixedAt: 1_700_000_000_500,
    };
    const result: any = mapDbNodeToDeviceInfo(node);
    expect(result.aircraftAgedOutAt).toBe(1_700_000_000_000);
    expect(result.aircraftFixedAt).toBe(1_700_000_000_500);
  });
});

/** Minimal fake implementing only what NodeDbMaintenanceService touches. */
function makeFakeManager(overrides: Partial<{
  transportReady: boolean;
  deviceConnected: boolean;
  localNodeInfo: { nodeNum: number; isLocked?: boolean } | null;
}> = {}) {
  const state = {
    transportReady: overrides.transportReady ?? true,
    deviceConnected: overrides.deviceConnected ?? true,
    localNodeInfo: overrides.localNodeInfo === undefined
      ? { nodeNum: 111, isLocked: true }
      : overrides.localNodeInfo,
  };
  return {
    state,
    isTransportReady: vi.fn(() => state.transportReady),
    isDeviceConnected: vi.fn(() => state.deviceConnected),
    getLocalNodeInfo: vi.fn(() => state.localNodeInfo),
    sendLocalAdminPacket: vi.fn().mockResolvedValue(undefined),
    removeDeviceNodeNum: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    sendWantConfigId: vi.fn().mockResolvedValue(undefined),
    requestAllModuleConfigs: vi.fn().mockResolvedValue(undefined),
  };
}

describe('NodeDbMaintenanceService', () => {
  beforeEach(() => {
    getLatestTelemetryValueForAllNodes.mockReset().mockResolvedValue(new Map());
    getLatestTelemetrySampleForAllNodes.mockReset().mockResolvedValue(new Map());
    getAllNodes.mockReset().mockResolvedValue([]);
    createPurgeNodeDbMessage.mockReset().mockReturnValue(new Uint8Array([1]));
    createAdminPacket.mockReset().mockReturnValue(new Uint8Array([2]));
    createRemoveNodeMessage.mockReset().mockReturnValue(new Uint8Array([3]));
  });

  describe('purgeNodeDb', () => {
    it('throws without building/sending anything when the transport is not ready', async () => {
      const mgr = makeFakeManager({ transportReady: false });
      const svc = new NodeDbMaintenanceService(mgr as any);

      await expect(svc.purgeNodeDb(5)).rejects.toThrow('Not connected to Meshtastic node');
      expect(createPurgeNodeDbMessage).not.toHaveBeenCalled();
      expect(mgr.sendLocalAdminPacket).not.toHaveBeenCalled();
    });

    it('builds the purge message and sends it via the manager when ready', async () => {
      const mgr = makeFakeManager();
      const svc = new NodeDbMaintenanceService(mgr as any);

      await svc.purgeNodeDb(30);
      expect(createPurgeNodeDbMessage).toHaveBeenCalledWith(30);
      expect(createAdminPacket).toHaveBeenCalledWith(expect.any(Uint8Array), 111, 111);
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalledWith(expect.any(Uint8Array));
    });

    it('defaults seconds to 0', async () => {
      const mgr = makeFakeManager();
      const svc = new NodeDbMaintenanceService(mgr as any);
      await svc.purgeNodeDb();
      expect(createPurgeNodeDbMessage).toHaveBeenCalledWith(0);
    });
  });

  describe('sendRemoveNode', () => {
    it('throws when the transport is not ready', async () => {
      const mgr = makeFakeManager({ transportReady: false });
      const svc = new NodeDbMaintenanceService(mgr as any);
      await expect(svc.sendRemoveNode(999)).rejects.toThrow('Not connected to Meshtastic node');
    });

    it('throws when local node info is unavailable', async () => {
      const mgr = makeFakeManager({ localNodeInfo: null });
      const svc = new NodeDbMaintenanceService(mgr as any);
      await expect(svc.sendRemoveNode(999)).rejects.toThrow('Local node information not available');
    });

    it('sends the remove-node admin packet and drops the node from device tracking (#3914-adjacent state)', async () => {
      const mgr = makeFakeManager();
      const svc = new NodeDbMaintenanceService(mgr as any);

      await svc.sendRemoveNode(999);
      expect(createRemoveNodeMessage).toHaveBeenCalledWith(999, expect.any(Uint8Array));
      expect(mgr.sendLocalAdminPacket).toHaveBeenCalled();
      expect(mgr.removeDeviceNodeNum).toHaveBeenCalledWith(999);
    });

    it('propagates a transport send failure without removing device tracking', async () => {
      const mgr = makeFakeManager();
      mgr.sendLocalAdminPacket.mockRejectedValue(new Error('boom'));
      const svc = new NodeDbMaintenanceService(mgr as any);

      await expect(svc.sendRemoveNode(1)).rejects.toThrow('boom');
      expect(mgr.removeDeviceNodeNum).not.toHaveBeenCalled();
    });
  });

  describe('refreshNodeDatabase', () => {
    it('reconnects when not connected, clears the localNodeInfo lock, and requests config', async () => {
      vi.useFakeTimers();
      const localNodeInfo = { nodeNum: 111, isLocked: true };
      const mgr = makeFakeManager({ deviceConnected: false, localNodeInfo });
      const svc = new NodeDbMaintenanceService(mgr as any);

      await svc.refreshNodeDatabase();

      expect(mgr.connect).toHaveBeenCalled();
      expect(localNodeInfo.isLocked).toBe(false);
      expect(mgr.sendWantConfigId).toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect(mgr.requestAllModuleConfigs).toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('does not reconnect when already connected', async () => {
      vi.useFakeTimers();
      const mgr = makeFakeManager({ deviceConnected: true });
      const svc = new NodeDbMaintenanceService(mgr as any);

      await svc.refreshNodeDatabase();
      expect(mgr.connect).not.toHaveBeenCalled();
      vi.useRealTimers();
    });
  });

  describe('getAllNodesAsync', () => {
    it('delegates to databaseService with the given sourceId (no cross-source merge)', async () => {
      getAllNodes.mockResolvedValue([{ nodeNum: 7, nodeId: '!00000007', longName: 'N7', shortName: 'N7' }]);
      const mgr = makeFakeManager();
      const svc = new NodeDbMaintenanceService(mgr as any);

      const result = await svc.getAllNodesAsync('source-A');
      expect(getAllNodes).toHaveBeenCalledWith('source-A');
      expect(result).toHaveLength(1);
      expect(result[0].nodeNum).toBe(7);
    });

    it('passes uptime/noise-floor telemetry maps through to the mapper', async () => {
      getAllNodes.mockResolvedValue([{ nodeNum: 7, nodeId: '!00000007', longName: '', shortName: '' }]);
      getLatestTelemetrySampleForAllNodes.mockImplementation((type: string) => {
        if (type === 'uptimeSeconds') {
          return Promise.resolve(new Map([['!00000007', { value: 500, timestamp: 1700 }]]));
        }
        return Promise.resolve(new Map());
      });
      getLatestTelemetryValueForAllNodes.mockImplementation((type: string) => {
        if (type === 'noiseFloor') return Promise.resolve(new Map([['!00000007', -95]]));
        return Promise.resolve(new Map());
      });
      const mgr = makeFakeManager();
      const svc = new NodeDbMaintenanceService(mgr as any);

      const result: any[] = await svc.getAllNodesAsync('source-A');
      expect(result[0].deviceMetrics?.uptimeSeconds).toBe(500);
      expect(result[0].deviceMetrics?.noiseFloor).toBe(-95);
      // #5033: the uptime sample's timestamp rides along as telemetryTimestamp.
      expect(result[0].telemetryTimestamp).toBe(1700);
    });

    it('#5390: carries firstHeard through, Number-coerced, and omits it when unknown', async () => {
      getAllNodes.mockResolvedValue([
        { nodeNum: 7, nodeId: '!00000007', longName: '', shortName: '', lastHeard: 1_760_000_100, firstHeard: '1760000000' },
        { nodeNum: 8, nodeId: '!00000008', longName: '', shortName: '', lastHeard: 1_760_000_100, firstHeard: null },
      ]);
      getLatestTelemetrySampleForAllNodes.mockResolvedValue(new Map());
      getLatestTelemetryValueForAllNodes.mockResolvedValue(new Map());
      const svc = new NodeDbMaintenanceService(makeFakeManager() as any);

      const result: any[] = await svc.getAllNodesAsync('source-A');
      expect(result[0].firstHeard).toBe(1_760_000_000);
      expect(result[1].firstHeard).toBeUndefined();
    });
  });
});

describe('macaddr (#6942)', () => {
  it('reaches user.macaddr', () => {
    const row = { nodeNum: 1, nodeId: '!00000001', macaddr: 'aabbccddeeff' };
    expect(mapDbNodeToDeviceInfo(row as any).user?.macaddr).toBe('aabbccddeeff');
    expect(mapDbNodeToDeviceInfo({ ...row, macaddr: null } as any).user?.macaddr).toBeUndefined();
  });
});
