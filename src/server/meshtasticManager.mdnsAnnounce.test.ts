import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the VirtualNodeServer so tests never bind a real TCP port
const vnRunning = vi.hoisted(() => ({ value: true }));
const { startMock, stopMock, VNConstructor } = vi.hoisted(() => {
  const startMock = vi.fn().mockResolvedValue(undefined);
  const stopMock = vi.fn().mockResolvedValue(undefined);
  const broadcastMock = vi.fn().mockResolvedValue(undefined);
  const VNConstructor = vi.fn(function (this: any, _opts: any) {
    this.start = startMock;
    this.stop = stopMock;
    this.broadcastToClients = broadcastMock;
    this.isRunning = () => vnRunning.value;
    this.getPort = () => _opts.port;
    this.getClientCount = () => 0;
  });
  return { startMock, stopMock, VNConstructor };
});
vi.mock('./virtualNodeServer.js', () => ({
  VirtualNodeServer: VNConstructor,
}));

// Stub the TCP transport so constructing a manager never touches a real socket
vi.mock('./tcpTransport.js', () => ({
  TcpTransport: class {
    connect = vi.fn().mockResolvedValue(undefined);
    disconnect = vi.fn().mockResolvedValue(undefined);
    send = vi.fn().mockResolvedValue(undefined);
    on = vi.fn();
    off = vi.fn();
    isConnected = () => true;
    setStaleConnectionTimeout = vi.fn();
    setConnectTimeout = vi.fn();
    setReconnectTiming = vi.fn();
  },
}));

// Prevent the constructor's async position-recalc path from touching the DB
const { getNodeMock } = vi.hoisted(() => ({
  getNodeMock: vi.fn().mockResolvedValue({
    nodeNum: 123,
    nodeId: '!0000007b',
    longName: 'Test Node',
    shortName: 'TN',
    hwModel: 1,
  }),
}));
vi.mock('../services/database.js', () => {
  const shared = {
    waitForReady: vi.fn().mockResolvedValue(undefined),
    settings: {
      getSetting: vi.fn().mockResolvedValue(null),
      setSetting: vi.fn().mockResolvedValue(undefined),
    },
    getAllTraceroutesForRecalculationAsync: vi.fn().mockResolvedValue([]),
    // #3796: meshtasticManager routes node writes through upsertNodeAsync.
    upsertNodeAsync: vi.fn().mockResolvedValue(undefined),
    sources: {
      getSource: vi.fn().mockResolvedValue(null),
    },
    nodes: {
      getNode: getNodeMock,
      upsertNode: vi.fn().mockResolvedValue(undefined),
      getActiveNodes: vi.fn().mockResolvedValue([]),
      getAllNodes: vi.fn().mockResolvedValue([]),
    },
    recordTracerouteRequestAsync: vi.fn().mockResolvedValue(undefined),
  };
  return { default: shared, databaseService: shared };
});

// Mock the protobuf service so we can assert on encoded outputs without
// touching the real protobuf root.
const { createNodeInfoMock, createFromRadioWithPacketMock } = vi.hoisted(() => ({
  createNodeInfoMock: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  createFromRadioWithPacketMock: vi.fn().mockResolvedValue(new Uint8Array([4, 5, 6])),
}));
vi.mock('./meshtasticProtobufService.js', () => {
  const svc = {
    createNodeInfo: createNodeInfoMock,
    createFromRadioWithPacket: createFromRadioWithPacketMock,
    getPortNumName: (n: number) => `PORT_${n}`,
    normalizePortNum: (n: any) => (typeof n === 'number' ? n : 0),
    processPayload: vi.fn(),
  };
  return { default: svc, meshtasticProtobufService: svc };
});

// Stub packet-log service so processMeshPacket's logging branch stays quiet
vi.mock('./services/packetLogService.js', () => {
  const svc = { isEnabled: vi.fn().mockResolvedValue(false), logPacket: vi.fn() };
  return { default: svc, packetLogService: svc };
});
vi.mock('./services/channelDecryptionService.js', () => ({
  channelDecryptionService: { isEnabled: () => false, tryDecrypt: vi.fn() },
}));

// The announcer is replaced whole: these tests are about WHEN the manager
// announces and withdraws, not about mDNS itself (see mdnsAnnouncer.test.ts).
const { announceMock, withdrawMock, getStateMock } = vi.hoisted(() => ({
  announceMock: vi.fn().mockResolvedValue(undefined),
  withdrawMock: vi.fn().mockResolvedValue(undefined),
  getStateMock: vi.fn().mockReturnValue({ state: 'announced', serviceName: 'x' }),
}));
vi.mock('./services/mdnsAnnouncer.js', () => ({
  mdnsAnnouncer: { announce: announceMock, withdraw: withdrawMock, getState: getStateMock },
}));

import { MeshtasticManager } from './meshtasticManager.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeManager(virtualNode?: Record<string, unknown>) {
  return new MeshtasticManager('src-1', { host: '127.0.0.1', port: 4403, virtualNode: virtualNode as any });
}

describe('MeshtasticManager: mDNS announcing of the Virtual Node (#6010)', () => {
  beforeEach(() => {
    vnRunning.value = true;
    announceMock.mockClear();
    withdrawMock.mockClear();
    startMock.mockReset().mockResolvedValue(undefined);
    stopMock.mockClear();
  });

  it('announces after the Virtual Node starts, under the source name with the suffix', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    expect(announceMock).toHaveBeenCalledTimes(1);
    expect(announceMock).toHaveBeenCalledWith({
      key: 'src-1:meshtastic',
      type: 'meshtastic',
      // getSource() is mocked to null, so the name falls back to the source id.
      name: 'src-1 (MM Virtual Node)',
      port: 4503,
      txt: { shortname: 'src-1 (MM Virtual Node)', via: 'meshmonitor' },
      stillValid: expect.any(Function),
    });
  });

  it('hands the announcer a guard that turns false once the listener stops', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    const { stillValid } = announceMock.mock.calls[0][0];
    expect(stillValid()).toBe(true);
    vnRunning.value = false;
    expect(stillValid()).toBe(false);
  });

  it('announces nothing when the source has no Virtual Node', async () => {
    const mgr = makeManager();
    await mgr.start();
    await flush();
    expect(announceMock).not.toHaveBeenCalled();
  });

  it('does not announce a Virtual Node that failed to listen', async () => {
    vnRunning.value = false;
    startMock.mockRejectedValueOnce(new Error('EADDRINUSE'));
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    expect(announceMock).not.toHaveBeenCalled();
    expect(mgr.getVirtualNodeAnnouncementState()).toEqual({ state: 'off', reason: 'not-running' });
  });

  it('stays quiet by default when admin commands are allowed', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: true });
    await mgr.start();
    await flush();
    expect(announceMock).not.toHaveBeenCalled();
    expect(mgr.getVirtualNodeAnnouncementState()).toEqual({ state: 'off', reason: 'source-disabled' });
  });

  it('announces with admin commands allowed once the user turns it on', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: true, announce: true });
    await mgr.start();
    await flush();
    expect(announceMock).toHaveBeenCalledTimes(1);
  });

  it('honours an explicit announce: false', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false, announce: false });
    await mgr.start();
    await flush();
    expect(announceMock).not.toHaveBeenCalled();
  });

  it('adds the radio short name and id once the identity is known', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    (mgr as any).localNodeInfo = { nodeNum: 0xa1b2c3d4, nodeId: '!a1b2c3d4', longName: 'Home Base', shortName: 'BASE' };
    await mgr.syncVirtualNodeAnnouncement();
    expect(announceMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: 'src-1 (MM Virtual Node)',
        txt: { shortname: 'BASE (MM Virtual Node)', id: '!a1b2c3d4', via: 'meshmonitor' },
      }),
    );
  });

  it('ignores the placeholder short names used before the radio reports its own', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    (mgr as any).localNodeInfo = { nodeNum: 1, nodeId: '!00000001', longName: 'Unknown', shortName: 'UNK' };
    await mgr.start();
    await flush();
    expect(announceMock.mock.calls[0][0].txt.shortname).toBe('src-1 (MM Virtual Node)');
  });

  it('withdraws after the listener stops, so a queued announce cannot outlive it', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    const order: string[] = [];
    withdrawMock.mockImplementationOnce(async () => { order.push('withdraw'); });
    stopMock.mockImplementationOnce(async () => { order.push('stop'); });
    await mgr.stop();
    expect(order).toEqual(['stop', 'withdraw']);
  });

  it('keeps the listener when only the announce toggle changes', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    stopMock.mockClear();
    withdrawMock.mockClear();
    await mgr.reconfigureVirtualNode({ enabled: true, port: 4503, allowAdminCommands: false, announce: false });
    await flush();
    expect(stopMock).not.toHaveBeenCalled();
    expect(withdrawMock).toHaveBeenCalledWith('src-1:meshtastic');
  });

  it('withdraws and re-announces on reconfigure, on the new port', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    announceMock.mockClear();
    withdrawMock.mockClear();
    await mgr.reconfigureVirtualNode({ enabled: true, port: 4600, allowAdminCommands: false });
    await flush();
    expect(withdrawMock).toHaveBeenCalledWith('src-1:meshtastic');
    expect(announceMock).toHaveBeenCalledWith(expect.objectContaining({ port: 4600 }));
  });

  it('withdraws and stays quiet when reconfigured to announce: false', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    announceMock.mockClear();
    await mgr.reconfigureVirtualNode({ enabled: true, port: 4503, allowAdminCommands: false, announce: false });
    await flush();
    expect(withdrawMock).toHaveBeenCalledWith('src-1:meshtastic');
    expect(announceMock).not.toHaveBeenCalled();
  });

  it('re-announces under the new name when the source is renamed', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    await flush();
    mgr.setSourceName('Home Base');
    await flush();
    expect(announceMock).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Home Base (MM Virtual Node)' }));
  });

  it('reports the announcer state when running and enabled', async () => {
    const mgr = makeManager({ enabled: true, port: 4503, allowAdminCommands: false });
    await mgr.start();
    expect(mgr.getVirtualNodeAnnouncementState()).toEqual({ state: 'announced', serviceName: 'x' });
    expect(getStateMock).toHaveBeenCalledWith('src-1:meshtastic');
  });
});
