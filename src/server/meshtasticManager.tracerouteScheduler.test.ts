import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock dependencies before any imports
const mockGetSetting = vi.fn();
const mockSetSetting = vi.fn();
const mockGetNodeNeedingTracerouteAsync = vi.fn();
const mockLogAutoTracerouteAttemptAsync = vi.fn();
const mockUpdateAutoTracerouteResultByNodeAsync = vi.fn();
const mockRecordTracerouteRequest = vi.fn();
const mockFindUserByIdAsync = vi.fn();
const mockFindUserByUsernameAsync = vi.fn();
const mockCheckPermissionAsync = vi.fn();
const mockGetUserPermissionSetAsync = vi.fn();
const mockSelectQueuedTracerouteTargetAsync = vi.fn();
const mockGetNodeNumsWithRoute = vi.fn();

vi.mock('../services/database.js', () => ({
  default: {
    getSetting: mockGetSetting,
    setSetting: mockSetSetting,
    getNodeNeedingTracerouteAsync: mockGetNodeNeedingTracerouteAsync,
    selectQueuedTracerouteTargetAsync: mockSelectQueuedTracerouteTargetAsync,
    isAutoTracerouteDailyCapReachedAsync: async () => false,
    logAutoTracerouteAttemptAsync: mockLogAutoTracerouteAttemptAsync,
    updateAutoTracerouteResultByNodeAsync: mockUpdateAutoTracerouteResultByNodeAsync,
    recordTracerouteRequest: mockRecordTracerouteRequest,
    findUserByIdAsync: mockFindUserByIdAsync,
    findUserByUsernameAsync: mockFindUserByUsernameAsync,
    checkPermissionAsync: mockCheckPermissionAsync,
    getUserPermissionSetAsync: mockGetUserPermissionSetAsync,
    settings: {
      getSetting: mockGetSetting,
      setSetting: mockSetSetting,
      // Per-source settings lookup — delegates to the same stub used for
      // global settings so existing tests against `mockGetSetting` still work
      // after the multi-source refactor routed these reads through
      // `getSettingForSource(this.sourceId, ...)`.
      getSettingForSource: vi.fn((_sourceId: string, key: string) => mockGetSetting(key)),
      setSettingForSource: vi.fn((_sourceId: string, key: string, value: string) => mockSetSetting(key, value)),
      setSourceSetting: vi.fn().mockResolvedValue(undefined),
    },
    nodes: {
      getNode: vi.fn().mockResolvedValue(null),
      getAllNodes: vi.fn().mockResolvedValue([]),
      getActiveNodes: vi.fn().mockResolvedValue([]),
      upsertNode: vi.fn().mockResolvedValue(undefined),
      markNodeAsWelcomedIfNotAlready: vi.fn().mockResolvedValue(false),
      getNodeCount: vi.fn().mockResolvedValue(0),
      setNodeFavorite: vi.fn().mockResolvedValue(undefined),
      updateNodeMessageHops: vi.fn().mockResolvedValue(undefined),
    },
    channels: {
      getChannelById: vi.fn().mockResolvedValue(null),
      getAllChannels: vi.fn().mockResolvedValue([]),
      upsertChannel: vi.fn().mockResolvedValue(undefined),
      getChannelCount: vi.fn().mockResolvedValue(0),
    },
    telemetry: {
      insertTelemetry: vi.fn().mockResolvedValue(undefined),
      insertTelemetryBatch: vi.fn().mockResolvedValue(0),
      getLatestTelemetryForType: vi.fn().mockResolvedValue(null),
    },
    messages: {
      insertMessage: vi.fn().mockResolvedValue(true),
      getMessages: vi.fn().mockResolvedValue([]),
      updateMessageTimestamps: vi.fn().mockResolvedValue(true),
      updateMessageDeliveryState: vi.fn().mockResolvedValue(true),
    },
    traceroutes: {
      insertTraceroute: vi.fn().mockResolvedValue(undefined),
      insertRouteSegment: vi.fn().mockResolvedValue(undefined),
      getNodeNumsWithRoute: mockGetNodeNumsWithRoute,
    },
    neighbors: {
      upsertNeighborInfo: vi.fn().mockResolvedValue(undefined),
      deleteNeighborInfoForNode: vi.fn().mockResolvedValue(0),
    },
    logKeyRepairAttemptAsync: vi.fn().mockResolvedValue(0),
    clearKeyRepairStateAsync: vi.fn().mockResolvedValue(undefined),
    deleteNodeAsync: vi.fn().mockResolvedValue({}),
    getNodeNeedingTimeSyncAsync: vi.fn().mockResolvedValue(null),
    getNodeNeedingRemoteAdminCheckAsync: vi.fn().mockResolvedValue(null),
    updateNodeRemoteAdminStatusAsync: vi.fn().mockResolvedValue(undefined),
    getNodesNeedingKeyRepairAsync: vi.fn().mockResolvedValue([]),
    getKeyRepairLogAsync: vi.fn().mockResolvedValue([]),
    setKeyRepairStateAsync: vi.fn().mockResolvedValue(undefined),
    insertTelemetryAsync: vi.fn().mockResolvedValue(undefined),
    getLatestTelemetryForTypeAsync: vi.fn().mockResolvedValue(null),
    getMessageByRequestIdAsync: vi.fn().mockResolvedValue(null),
    updateNodeMobilityAsync: vi.fn().mockResolvedValue(0),
    getRecentEstimatedPositionsAsync: vi.fn().mockResolvedValue([]),
    getAllGeofenceCooldownsAsync: vi.fn().mockResolvedValue([]),
    setGeofenceCooldownAsync: vi.fn().mockResolvedValue(undefined),
    markMessageAsReadAsync: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('./meshtasticProtobufService.js', () => ({
  default: {
    initialize: vi.fn(),
    createMeshPacket: vi.fn(),
    normalizePortNum: vi.fn((p: unknown) => p),
  },
}));

vi.mock('./protobufService.js', () => ({
  default: {
    encode: vi.fn(),
    decode: vi.fn(),
  },
  convertIpv4ConfigToStrings: vi.fn(),
}));

vi.mock('./protobufLoader.js', () => ({
  getProtobufRoot: vi.fn(),
}));

vi.mock('./tcpTransport.js', () => ({
  TcpTransport: vi.fn(),
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('./services/notificationService.js', () => ({
  notificationService: {
    checkAndSendNotifications: vi.fn(),
  },
}));

vi.mock('./services/serverEventNotificationService.js', () => ({
  serverEventNotificationService: {
    notifyNodeConnected: vi.fn(),
    notifyNodeDisconnected: vi.fn(),
  },
}));

vi.mock('./services/packetLogService.js', () => ({
  default: {
    logPacket: vi.fn(),
  },
}));

vi.mock('./services/channelDecryptionService.js', () => ({
  channelDecryptionService: {
    tryDecrypt: vi.fn(),
  },
}));

vi.mock('./services/dataEventEmitter.js', () => ({
  dataEventEmitter: {
    emit: vi.fn(),
    on: vi.fn(),
  },
}));

vi.mock('./messageQueueService.js', () => {
  const mockInstance = {
    enqueue: vi.fn(),
    setSendCallback: vi.fn(),
    handleAck: vi.fn(),
    handleFailure: vi.fn(),
    recordExternalSend: vi.fn(),
    clear: vi.fn(),
    getStatus: vi.fn(() => ({ queueLength: 0, pendingAcks: 0, processing: false })),
  };
  // Use a regular function (not arrow) so it's callable with `new`.
  // Returning `mockInstance` from a constructor replaces `this` with it.
  function MessageQueueService() { return mockInstance as any; }
  return {
    messageQueueService: mockInstance,
    MessageQueueService,
  };
});

vi.mock('./utils/cronScheduler.js', () => ({
  validateCron: vi.fn(() => true),
  scheduleCron: vi.fn((_expression: string, _callback: () => void) => ({
    stop: vi.fn(),
  })),
}));

vi.mock('./config/environment.js', () => ({
  getEnvironmentConfig: vi.fn(() => ({
    NODE_IP: '127.0.0.1',
    TCP_PORT: 4403,
    LOG_LEVEL: 'info',
  })),
}));

vi.mock('../utils/autoResponderUtils.js', () => ({
  normalizeTriggerPatterns: vi.fn(),
}));

vi.mock('../utils/nodeHelpers.js', () => ({
  isNodeComplete: vi.fn(),
}));

const mockTargetNode = {
  nodeNum: 99999,
  nodeId: '!00099999',
  longName: 'Target Node',
  channel: 0,
};

// Loaded once while the file is collected, not inside a hook. A dynamic import in
// `beforeEach` charged the manager's module load (~2 s idle, 10 s+ on a busy
// host) to the first test's hook budget; collection has no such budget.
const managerModule = await import('./meshtasticManager.js');

describe('MeshtasticManager - Traceroute Scheduler', () => {
  let manager: any;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();

    // Make jitter deterministic: 0 jitter means immediate execution
    vi.spyOn(Math, 'random').mockReturnValue(0);

    manager = managerModule.fallbackManager;

    // Set up the manager to think it's connected with local node info
    manager.isConnected = true;
    manager.localNodeInfo = {
      nodeNum: 1234567890,
      nodeId: '!12345678',
      longName: 'Test Node',
      shortName: 'TN',
    };

    // Reset rate limiting timestamp
    manager.lastTracerouteSentTime = 0;

    // Mock sendTraceroute to avoid actually sending
    manager.sendTraceroute = vi.fn().mockResolvedValue(undefined);
    manager.checkTracerouteTimeouts = vi.fn();

    // Mock database calls
    mockGetNodeNeedingTracerouteAsync.mockResolvedValue(mockTargetNode);
    mockLogAutoTracerouteAttemptAsync.mockResolvedValue(undefined);
  });

  afterEach(() => {
    // Clean up timers
    manager.tracerouteIntervalMinutes = 0;
    if (manager.tracerouteJitterTimeout) {
      clearTimeout(manager.tracerouteJitterTimeout);
      manager.tracerouteJitterTimeout = null;
    }
    if (manager.tracerouteInterval) {
      clearInterval(manager.tracerouteInterval);
      manager.tracerouteInterval = null;
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /**
   * Helper: bind and call startTracerouteScheduler with the given interval
   */
  async function startScheduler(minutes: number) {
    manager.tracerouteIntervalMinutes = minutes;
    const fn = manager['startTracerouteScheduler'].bind(manager);
    await fn();
  }

  describe('Timer leak prevention', () => {
    it('should clear pending jitter timeout when scheduler is restarted', async () => {
      // Use non-zero jitter for this test to verify the timeout is cleared
      vi.spyOn(Math, 'random').mockReturnValue(0.5);

      await startScheduler(2); // 2-minute interval, jitter = 0.5 * 2min = 1 min

      // Jitter timeout should be set
      expect(manager.tracerouteJitterTimeout).not.toBeNull();

      // Restart scheduler before jitter fires (simulates settings change)
      // Reset jitter to 0 so second scheduler fires immediately
      vi.spyOn(Math, 'random').mockReturnValue(0);
      await startScheduler(2);

      // Fire the immediate timeout (jitter = 0)
      await vi.advanceTimersByTimeAsync(0);

      // Only one traceroute from the second scheduler start
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);

      // Now advance past the first scheduler's jitter time (1 min) AND the interval (2 min)
      // If the old timeout leaked, it would create a second interval and we'd get extra calls
      manager.sendTraceroute.mockClear();
      manager.lastTracerouteSentTime = 0;
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);

      // Should have 1 call from the interval, not 2 (would be 2 if old timeout leaked and created extra interval)
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
    });

    it('should not leak intervals when scheduler is restarted multiple times', async () => {
      // Restart scheduler 5 times rapidly (simulates repeated settings changes)
      for (let i = 0; i < 5; i++) {
        await startScheduler(1);
      }

      // With jitter=0, the timeout fires immediately
      await vi.advanceTimersByTimeAsync(0);

      // Only one traceroute should fire (from the last scheduler start)
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);

      // Reset and advance by exactly one interval
      manager.sendTraceroute.mockClear();
      manager.lastTracerouteSentTime = 0;
      await vi.advanceTimersByTimeAsync(60 * 1000);

      // Only one more traceroute should fire (from the single remaining interval)
      // If intervals leaked, we'd see up to 5 calls
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
    });

    it('should clear jitter timeout on disconnect', async () => {
      // Use non-zero jitter to keep timeout pending
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      await startScheduler(1);

      expect(manager.tracerouteJitterTimeout).not.toBeNull();

      // Disconnect should clear the jitter timeout
      manager.disconnect();

      expect(manager.tracerouteJitterTimeout).toBeNull();
      expect(manager.tracerouteInterval).toBeNull();
    });
  });

  describe('Rate limiting', () => {
    it('should skip traceroute if less than 30 seconds since last send', async () => {
      // Set lastTracerouteSentTime to "now" in fake timer land
      // so the rate limit will trigger
      manager.lastTracerouteSentTime = Date.now();

      await startScheduler(1);

      // Advance just past 0ms jitter but not past 30 seconds
      await vi.advanceTimersByTimeAsync(10);

      // The rate limit check should prevent the send
      expect(manager.sendTraceroute).not.toHaveBeenCalled();
    });

    it('should allow traceroute if more than 30 seconds since last send', async () => {
      // Set lastTracerouteSentTime to 60 seconds in the past
      manager.lastTracerouteSentTime = Date.now() - 60000;

      await startScheduler(1);

      // Advance past 0ms jitter
      await vi.advanceTimersByTimeAsync(0);

      // Should have sent
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
    });

    it('should allow first traceroute when lastTracerouteSentTime is 0', async () => {
      manager.lastTracerouteSentTime = 0;

      await startScheduler(1);

      // Advance past 0ms jitter
      await vi.advanceTimersByTimeAsync(0);

      // First traceroute should be allowed (lastTracerouteSentTime === 0 bypass)
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
    });
  });

  describe('Scheduler disabled', () => {
    it('should not schedule anything when interval is 0', async () => {
      await startScheduler(0);

      expect(manager.tracerouteJitterTimeout).toBeNull();
      expect(manager.tracerouteInterval).toBeNull();
    });

    it('should clear existing timers when interval is set to 0', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      await startScheduler(1);

      expect(manager.tracerouteJitterTimeout).not.toBeNull();

      // Disable by setting to 0
      await startScheduler(0);

      expect(manager.tracerouteJitterTimeout).toBeNull();
      expect(manager.tracerouteInterval).toBeNull();
    });
  });

  describe('Jitter timeout nullification', () => {
    it('should set tracerouteJitterTimeout to null after timeout fires', async () => {
      await startScheduler(1);

      // With jitter=0, timeout fires on next tick
      expect(manager.tracerouteJitterTimeout).not.toBeNull();

      await vi.advanceTimersByTimeAsync(0);

      // After firing, jitter timeout should be nulled and interval set
      expect(manager.tracerouteJitterTimeout).toBeNull();
      expect(manager.tracerouteInterval).not.toBeNull();
    });
  });

  describe('TX-disabled skip (#4294 WP3)', () => {
    it('does not call sendTraceroute when TX is disabled, but keeps the interval running', async () => {
      manager.actualDeviceConfig = { lora: { txEnabled: false } };
      manager.lastTracerouteSentTime = 0;

      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(0);

      expect(manager.sendTraceroute).not.toHaveBeenCalled();
      // The interval itself must still be armed so a later TX re-enable resumes.
      expect(manager.tracerouteInterval).not.toBeNull();
    });

    it('calls sendTraceroute once TX is re-enabled on a later tick', async () => {
      manager.actualDeviceConfig = { lora: { txEnabled: false } };
      manager.lastTracerouteSentTime = 0;

      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.sendTraceroute).not.toHaveBeenCalled();

      // TX comes back on before the next tick.
      manager.actualDeviceConfig = { lora: { txEnabled: true } };
      manager.lastTracerouteSentTime = 0;
      await vi.advanceTimersByTimeAsync(60 * 1000);

      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
    });

    it('calls sendTraceroute normally when TX is enabled', async () => {
      manager.actualDeviceConfig = { lora: { txEnabled: true } };
      manager.lastTracerouteSentTime = 0;

      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(0);

      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
    });

    it('does not log at error level across repeated ticks while TX is disabled', async () => {
      const { logger } = await import('../utils/logger.js');
      manager.actualDeviceConfig = { lora: { txEnabled: false } };
      manager.lastTracerouteSentTime = 0;

      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60 * 1000);
      await vi.advanceTimersByTimeAsync(60 * 1000);

      expect(manager.sendTraceroute).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('Event-driven queue (#6740)', () => {
    const QUEUED = { nodeNum: 4242, nodeId: '!00001092', longName: 'Queued Node', channel: 0 };
    const LOCAL = 1234567890;

    function settings(values: Record<string, string | null>) {
      mockGetSetting.mockImplementation(async (key: string) => values[key] ?? null);
    }

    function livePacket(over: Record<string, unknown> = {}) {
      return {
        id: 0x1234,
        rxTime: Math.floor(Date.now() / 1000),
        viaMqtt: false,
        decoded: { portnum: 1 },
        ...over,
      };
    }

    async function enable(routes: number[] = []) {
      settings({ tracerouteEventDrivenEnabled: 'true', tracerouteEventDrivenCooldownHours: '6' });
      mockGetNodeNumsWithRoute.mockResolvedValue(routes);
      await manager.refreshTracerouteEventDrivenSettings({ reseedRoutes: true });
    }

    function note(fromNum: number, hops: number, packet = livePacket(), context?: Record<string, unknown>) {
      manager['noteTracerouteEvent'](fromNum, hops, packet, context);
    }

    beforeEach(() => {
      // The TX-disabled tests above leave txEnabled false on the shared manager.
      manager.actualDeviceConfig = { lora: { txEnabled: true } };
      manager.tracerouteEventTrigger.clear();
      manager.tracerouteEventTrigger.unseedRoutes();
      manager.tracerouteEventDrivenEnabled = false;
      mockSelectQueuedTracerouteTargetAsync.mockResolvedValue({ node: null, ineligible: [] });
    });

    afterEach(() => {
      manager.tracerouteEventTrigger.clear();
      manager.tracerouteEventTrigger.unseedRoutes();
      manager.tracerouteEventDrivenEnabled = false;
    });

    it('caches the setting, clamps the cooldown and seeds routes for this source', async () => {
      settings({ tracerouteEventDrivenEnabled: 'true', tracerouteEventDrivenCooldownHours: '99' });
      mockGetNodeNumsWithRoute.mockResolvedValue([7]);
      await manager.refreshTracerouteEventDrivenSettings({ reseedRoutes: true });
      expect(manager.tracerouteEventDrivenEnabled).toBe(true);
      expect(manager.tracerouteEventDrivenCooldownHours).toBe(24);
      expect(mockGetNodeNumsWithRoute).toHaveBeenCalledWith(LOCAL, manager.sourceId);
      expect(manager.tracerouteEventTrigger.hasRoute(7)).toBe(true);
    });

    it('turning the mode off drops the queue', async () => {
      await enable();
      note(QUEUED.nodeNum, 2);
      expect(manager.tracerouteEventTrigger.size).toBe(1);
      settings({ tracerouteEventDrivenEnabled: 'false' });
      await manager.refreshTracerouteEventDrivenSettings();
      expect(manager.tracerouteEventDrivenEnabled).toBe(false);
      expect(manager.tracerouteEventTrigger.size).toBe(0);
    });

    it.each<[string, () => void]>([
      ['MQTT flag', () => note(QUEUED.nodeNum, 2, livePacket({ viaMqtt: true }))],
      ['MQTT transport', () => note(QUEUED.nodeNum, 2, livePacket({ transportMechanism: 5 }))],
      ['MQTT proxy', () => note(QUEUED.nodeNum, 2, livePacket(), { fromMqttProxy: true })],
      ['0 hops', () => note(QUEUED.nodeNum, 0)],
      ['old rx_time (replay)', () => note(QUEUED.nodeNum, 2, livePacket({ rxTime: Math.floor(Date.now() / 1000) - 3600 }))],
      ['store and forward', () => note(QUEUED.nodeNum, 2, livePacket(), { viaStoreForward: true })],
      ['own node', () => note(LOCAL, 2)],
      ['traceroute reply', () => note(QUEUED.nodeNum, 2, livePacket({ decoded: { portnum: 70 } }))],
    ])('does not queue: %s', async (_label, send) => {
      await enable();
      send();
      expect(manager.tracerouteEventTrigger.size).toBe(0);
    });

    it('queues a live multi-hop packet from a node with no route', async () => {
      await enable();
      note(QUEUED.nodeNum, 2);
      expect(manager.tracerouteEventTrigger.reasonFor(QUEUED.nodeNum)).toBe('queued: no route');
    });

    it('needs two consecutive packets with the new hop count', async () => {
      await enable([QUEUED.nodeNum]);
      note(QUEUED.nodeNum, 2);
      note(QUEUED.nodeNum, 4);
      expect(manager.tracerouteEventTrigger.size).toBe(0);
      note(QUEUED.nodeNum, 4);
      expect(manager.tracerouteEventTrigger.reasonFor(QUEUED.nodeNum)).toBe('queued: hops 2→4');
    });

    it('a tick sends to the queued node first and logs the reason', async () => {
      await enable();
      note(QUEUED.nodeNum, 2);
      mockSelectQueuedTracerouteTargetAsync.mockResolvedValue({ node: QUEUED, ineligible: [] });

      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(0);

      expect(mockSelectQueuedTracerouteTargetAsync).toHaveBeenCalledWith(LOCAL, manager.sourceId, [QUEUED.nodeNum], 6);
      expect(mockGetNodeNeedingTracerouteAsync).not.toHaveBeenCalled();
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
      expect(manager.sendTraceroute.mock.calls[0][0]).toBe(QUEUED.nodeNum);
      expect(mockLogAutoTracerouteAttemptAsync).toHaveBeenCalledWith(
        QUEUED.nodeNum, 'Queued Node', manager.sourceId, 'queued: no route', expect.any(Number));
      expect(manager.tracerouteEventTrigger.size).toBe(0);
    });

    it('falls back to the normal pick when nothing queued is eligible, dropping the ineligible', async () => {
      await enable();
      note(QUEUED.nodeNum, 2);
      mockSelectQueuedTracerouteTargetAsync.mockResolvedValue({ node: null, ineligible: [QUEUED.nodeNum] });

      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(0);

      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
      expect(manager.sendTraceroute.mock.calls[0][0]).toBe(mockTargetNode.nodeNum);
      expect(mockLogAutoTracerouteAttemptAsync).toHaveBeenCalledWith(
        mockTargetNode.nodeNum, 'Target Node', manager.sourceId, 'scheduled', expect.any(Number));
      expect(manager.tracerouteEventTrigger.size).toBe(0);
    });

    it('does not read the queue when the mode is off', async () => {
      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(mockSelectQueuedTracerouteTargetAsync).not.toHaveBeenCalled();
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
    });

    it('the 30 s gap still applies to a queued node', async () => {
      await enable();
      note(QUEUED.nodeNum, 2);
      mockSelectQueuedTracerouteTargetAsync.mockResolvedValue({ node: QUEUED, ineligible: [] });
      manager.lastTracerouteSentTime = Date.now();

      await startScheduler(1);
      await vi.advanceTimersByTimeAsync(10);

      expect(manager.sendTraceroute).not.toHaveBeenCalled();
      expect(manager.tracerouteEventTrigger.size).toBe(1);
    });

    it('still sends at most one traceroute per interval', async () => {
      await enable();
      for (let n = 1; n <= 5; n++) note(5000 + n, 2);
      mockSelectQueuedTracerouteTargetAsync.mockImplementation(async (_l: number, _s: string, queued: number[]) => ({
        node: { ...QUEUED, nodeNum: queued[0] }, ineligible: [],
      }));

      await startScheduler(3);
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60 * 1000);
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
      expect(manager.sendTraceroute).toHaveBeenCalledTimes(2);
    });
  });
});
