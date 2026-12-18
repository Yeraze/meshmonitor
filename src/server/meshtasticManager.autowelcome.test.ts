import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MeshtasticManager } from './meshtasticManager.js';
import databaseService from '../services/database.js';
import { messageQueueService } from './messageQueueService.js';

// Mock the database service
vi.mock('../services/database.js', () => ({
  default: {
    getSetting: vi.fn(),
    getNode: vi.fn(),
    getActiveNodes: vi.fn(),
    upsertNode: vi.fn(),
    setSetting: vi.fn(),
    markNodeAsWelcomedIfNotAlready: vi.fn(),
    settings: {
      getSetting: vi.fn(),
      setSetting: vi.fn(),
      getSettingForSource: vi.fn((_sourceId: string | null | undefined, key: string) =>
        (databaseService.settings.getSetting as any)(key)
      ),
    },
    nodes: {
      getNode: vi.fn(),
      getAllNodes: vi.fn().mockResolvedValue([]),
      getActiveNodes: vi.fn().mockResolvedValue([]),
      getActiveNodeCount: vi.fn().mockResolvedValue(0),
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
    },
    neighbors: {
      upsertNeighborInfo: vi.fn().mockResolvedValue(undefined),
      deleteNeighborInfoForNode: vi.fn().mockResolvedValue(0),
    },
    recordTracerouteRequest: vi.fn(),
    logKeyRepairAttemptAsync: vi.fn().mockResolvedValue(0),
    clearKeyRepairStateAsync: vi.fn().mockResolvedValue(undefined),
    deleteNodeAsync: vi.fn().mockResolvedValue({}),
    getNodeNeedingTracerouteAsync: vi.fn().mockResolvedValue(null),
    logAutoTracerouteAttemptAsync: vi.fn().mockResolvedValue(0),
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
    updateAutoTracerouteResultByNodeAsync: vi.fn().mockResolvedValue(undefined),
    getAllGeofenceCooldownsAsync: vi.fn().mockResolvedValue([]),
    setGeofenceCooldownAsync: vi.fn().mockResolvedValue(undefined),
    markMessageAsReadAsync: vi.fn().mockResolvedValue(true),
  },
}));

// Mock the message queue service — unify the singleton and per-instance
// constructor return value so assertions on `messageQueueService.enqueue`
// still work for code that now routes through `new MessageQueueService()`.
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
  // Regular function — arrow functions can't be called with `new`.
  function MessageQueueService() { return mockInstance as any; }
  return {
    messageQueueService: mockInstance,
    MessageQueueService,
  };
});

// Mock the meshtasticProtobufService
vi.mock('../services/meshtasticProtobufService.js', () => ({
  default: {
    createTextMessage: vi.fn(() => ({
      data: new Uint8Array([1, 2, 3]),
      messageId: 12345,
    })),
  },
}));

describe('MeshtasticManager - Auto Welcome Integration', () => {
  let manager: MeshtasticManager;
  let mockTransport: any;

  beforeEach(() => {
    vi.clearAllMocks();

    manager = new MeshtasticManager();

    // Mock transport
    mockTransport = {
      send: vi.fn().mockResolvedValue(undefined),
      isConnected: true,
    };

    // Set up the manager with mock transport and local node info
    (manager as any).transport = mockTransport;
    (manager as any).isConnected = true;
    (manager as any).localNodeInfo = {
      nodeNum: 123456,
      nodeId: '!0001e240',
      longName: 'Local Node',
      shortName: 'LOCAL',
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('checkAutoWelcome', () => {
    it('should not send welcome when auto-welcome is disabled', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'false';
        return null;
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      expect(mockTransport.send).not.toHaveBeenCalled();
    });

    it('should skip welcoming local node', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        return null;
      });

      await (manager as any).checkAutoWelcome(123456, '!0001e240');

      expect(mockTransport.send).not.toHaveBeenCalled();
    });

    it('should skip node if not found in database', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        return null;
      });
      vi.mocked(databaseService.nodes.getNode).mockResolvedValue(null);

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      expect(mockTransport.send).not.toHaveBeenCalled();
    });

    it('should skip node that has already been welcomed', async () => {
      const previouslyWelcomedTime = Date.now() - 30 * 24 * 60 * 60 * 1000; // 30 days ago

      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        welcomedAt: previouslyWelcomedTime, // Node has been welcomed before
        createdAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
        updatedAt: Date.now(),
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      // Should not send welcome again - nodes are only welcomed once
      expect(mockTransport.send).not.toHaveBeenCalled();
    });

    it('should skip node with default name when waitForName is enabled', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeWaitForName') return 'true';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Node !000f423f',
        shortName: '0f42',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      expect(mockTransport.send).not.toHaveBeenCalled();
    });

    it('should skip node with default short name when waitForName is enabled', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeWaitForName') return 'true';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: '423f', // Default short name (last 4 chars of nodeId)
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      expect(mockTransport.send).not.toHaveBeenCalled();
    });

    it('should send welcome message to new node with proper name', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeMessage') return 'Welcome {LONG_NAME} ({SHORT_NAME})!';
        if (key === 'autoWelcomeTarget') return 'dm';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      // Welcome now goes through message queue
      expect(messageQueueService.enqueue).toHaveBeenCalledTimes(1);
      // markNodeAsWelcomedIfNotAlready is called immediately after enqueue (not in callback)
      expect(databaseService.nodes.markNodeAsWelcomedIfNotAlready).toHaveBeenCalledWith(999999, '!000f423f', 'default');
      // maxAttemptsOverride=1 to prevent DM retries on missing remote ACK
      const enqueueCall = vi.mocked(messageQueueService.enqueue).mock.calls[0];
      expect(enqueueCall[6]).toBe(1);
    });

    it('should send welcome as DM when target is dm', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeMessage') return 'Welcome!';
        if (key === 'autoWelcomeTarget') return 'dm';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      // Welcome now goes through message queue
      expect(messageQueueService.enqueue).toHaveBeenCalledWith(
        'Welcome!',
        999999, // destination (DM to node)
        undefined, // replyId
        expect.any(Function), // onSuccess
        expect.any(Function), // onFailure
        undefined, // channel (undefined for DM)
        1, // maxAttemptsOverride: send once
        undefined, // emoji
        undefined, // hopLimitOverride
        'automation', // origin (#5414)
      );
    });

    it('should send welcome to channel when target is channel number', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeMessage') return 'Welcome!';
        if (key === 'autoWelcomeTarget') return '2';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      // Welcome now goes through message queue
      expect(messageQueueService.enqueue).toHaveBeenCalledWith(
        'Welcome!',
        0, // destination (0 for channel message)
        undefined, // replyId
        expect.any(Function), // onSuccess
        expect.any(Function), // onFailure
        2, // channel
        1, // maxAttemptsOverride: send once
        undefined, // emoji
        undefined, // hopLimitOverride
        'automation', // origin (#5414)
      );
    });

    it('defers the send by the configured delay, then enqueues after it elapses (#3439)', async () => {
      vi.useFakeTimers();
      try {
        vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
          if (key === 'autoWelcomeEnabled') return 'true';
          if (key === 'localNodeNum') return '123456';
          if (key === 'autoWelcomeTarget') return 'dm';
          if (key === 'autoWelcomeDelay') return '30';
          return null;
        });
        vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
          nodeNum: 999999,
          nodeId: '!000f423f',
          longName: 'Test Node',
          shortName: 'TEST',
          hwModel: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        } as any);

        await (manager as any).checkAutoWelcome(999999, '!000f423f');
        // Deferred — nothing enqueued yet.
        expect(messageQueueService.enqueue).not.toHaveBeenCalled();

        // After the 30s delay the deferred send fires.
        await vi.advanceTimersByTimeAsync(30000);
        expect(messageQueueService.enqueue).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('skips the deferred send if the node was welcomed during the delay (#3439)', async () => {
      vi.useFakeTimers();
      try {
        vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
          if (key === 'autoWelcomeEnabled') return 'true';
          if (key === 'localNodeNum') return '123456';
          if (key === 'autoWelcomeTarget') return 'dm';
          if (key === 'autoWelcomeDelay') return '30';
          return null;
        });
        const base = {
          nodeNum: 999999,
          nodeId: '!000f423f',
          longName: 'Test Node',
          shortName: 'TEST',
          hwModel: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        // Validation sees an un-welcomed node; the post-delay re-check sees it
        // welcomed (e.g. a manual DM or another path marked it during the wait).
        vi.mocked(databaseService.nodes.getNode)
          .mockResolvedValueOnce(base as any)
          .mockResolvedValue({ ...base, welcomedAt: Date.now() } as any);

        await (manager as any).checkAutoWelcome(999999, '!000f423f');
        await vi.advanceTimersByTimeAsync(30000);
        expect(messageQueueService.enqueue).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('should use default welcome message when not configured', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeTarget') return 'dm';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      // Welcome now goes through message queue with default message
      expect(messageQueueService.enqueue).toHaveBeenCalledWith(
        'Welcome Test Node (TEST) to the mesh!',
        999999, // destination (DM)
        undefined, // replyId
        expect.any(Function), // onSuccess
        expect.any(Function), // onFailure
        undefined, // channel (undefined for DM)
        1, // maxAttemptsOverride: send once
        undefined, // emoji
        undefined, // hopLimitOverride
        'automation', // origin (#5414)
      );
    });

    it('should handle errors gracefully without crashing', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        throw new Error('Database error');
      });

      // Should not throw
      await expect((manager as any).checkAutoWelcome(999999, '!000f423f')).resolves.not.toThrow();
    });

    it('should prevent duplicate welcomes when called in parallel (race condition protection)', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeMessage') return 'Welcome!';
        if (key === 'autoWelcomeTarget') return 'dm';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      vi.mocked(databaseService.nodes.markNodeAsWelcomedIfNotAlready).mockResolvedValue(true);

      // Call checkAutoWelcome twice in parallel (simulating race condition)
      const promise1 = (manager as any).checkAutoWelcome(999999, '!000f423f');
      const promise2 = (manager as any).checkAutoWelcome(999999, '!000f423f');

      await Promise.all([promise1, promise2]);

      // Should only enqueue welcome message once due to in-memory tracking
      expect(messageQueueService.enqueue).toHaveBeenCalledTimes(1);
    });

    it('should handle atomic database operation correctly when node already marked by another process', async () => {
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'autoWelcomeEnabled') return 'true';
        if (key === 'autoWelcomeDelay') return '0'; // immediate send in tests (delay covered separately)
        if (key === 'localNodeNum') return '123456';
        if (key === 'autoWelcomeMessage') return 'Welcome!';
        if (key === 'autoWelcomeTarget') return 'dm';
        return null;
      });

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      // Simulate that another process already marked the node
      vi.mocked(databaseService.nodes.markNodeAsWelcomedIfNotAlready).mockResolvedValue(false);

      await (manager as any).checkAutoWelcome(999999, '!000f423f');

      // Should enqueue the message and call markNodeAsWelcomedIfNotAlready immediately after
      expect(messageQueueService.enqueue).toHaveBeenCalledTimes(1);
      expect(databaseService.nodes.markNodeAsWelcomedIfNotAlready).toHaveBeenCalledWith(999999, '!000f423f', 'default');
    });
  });

  describe('replaceWelcomeTokens', () => {
    it('should replace all token types correctly', async () => {
      const mockNode = {
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        firmwareVersion: '2.3.1',
        createdAt: Date.now() - 2 * 24 * 60 * 60 * 1000, // 2 days ago
        updatedAt: Date.now(),
      };

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue(mockNode);
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'maxNodeAgeHours') return '24';
        return null;
      });
      // {NODECOUNT} uses getActiveNodeCount (2h window, matches Sources panel #3388);
      // {DIRECTCOUNT} still pulls the node list to count 0-hop nodes.
      vi.mocked(databaseService.nodes.getActiveNodeCount).mockResolvedValue(3);
      vi.mocked(databaseService.nodes.getActiveNodes).mockResolvedValue([
        mockNode,
        { ...mockNode, nodeNum: 888888, hopsAway: 0 },
        { ...mockNode, nodeNum: 777777, hopsAway: 1 },
      ]);

      const template =
        'Welcome {LONG_NAME} ({SHORT_NAME})! Version: {VERSION}, Active for: {DURATION}. Nodes: {NODECOUNT}, Direct: {DIRECTCOUNT}';

      const result = await (manager as any).replaceWelcomeTokens(template, 999999, '!000f423f');

      expect(result).toContain('Test Node');
      expect(result).toContain('TEST');
      expect(result).toContain('2.3.1');
      expect(result).toContain('3'); // NODECOUNT
      expect(result).toContain('1'); // DIRECTCOUNT (only one node with hopsAway: 0)
    });

    // Issue #3388: {NODECOUNT} must report the same "active" figure the Sources
    // panel badge shows (nodes heard in the last 2h via getActiveNodeCount),
    // NOT the wider maxNodeAgeHours window that previously made the sent message
    // read e.g. "99" while the UI showed "62 active".
    it('replaces {NODECOUNT} with the 2h active count (matches Sources panel #3388)', async () => {
      const mockNode = {
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        firmwareVersion: '2.3.1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      vi.mocked(databaseService.nodes.getNode).mockResolvedValue(mockNode);
      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'maxNodeAgeHours') return '24';
        return null;
      });
      // Badge-style active count (2h window) = 62; total ever seen = 99.
      vi.mocked(databaseService.nodes.getActiveNodeCount).mockResolvedValue(62);
      vi.mocked(databaseService.nodes.getAllNodes).mockResolvedValue(
        Array.from({ length: 99 }, (_, i) => ({ ...mockNode, nodeNum: 100000 + i }))
      );

      const result = await (manager as any).replaceWelcomeTokens(
        '{NODECOUNT} / {TOTALNODES}',
        999999,
        '!000f423f'
      );

      expect(result).toBe('62 / 99'); // NODECOUNT is the 2h active count, not the 99 total
      // Queried with the 2h window (7200s), matching the Sources panel badge.
      expect(databaseService.nodes.getActiveNodeCount).toHaveBeenCalledWith('default', 7200);
    });

    it('should handle missing node gracefully with fallbacks', async () => {
      vi.mocked(databaseService.nodes.getNode).mockResolvedValue(null);

      const template = 'Welcome {LONG_NAME} ({SHORT_NAME})!';

      const result = await (manager as any).replaceWelcomeTokens(template, 999999, '!000f423f');

      expect(result).toBe('Welcome Unknown (????)!');
    });

    it('should format duration correctly', async () => {
      const twoDaysAgo = Date.now() - (2 * 24 * 60 * 60 * 1000 + 5 * 60 * 60 * 1000); // 2 days, 5 hours ago

      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: twoDaysAgo,
        updatedAt: Date.now(),
      });

      const template = 'Active for {DURATION}';

      const result = await (manager as any).replaceWelcomeTokens(template, 999999, '!000f423f');

      expect(result).toMatch(/2d.*5h/); // Should contain "2d" and "5h"
    });

    it('should handle node without createdAt for duration', async () => {
      const now = Date.now();
      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: undefined, // Testing the case where createdAt is missing
        updatedAt: now,
      } as any);

      const template = 'Active for {DURATION}';

      const result = await (manager as any).replaceWelcomeTokens(template, 999999, '!000f423f');

      expect(result).toBe('Active for just now');
    });

    it('should replace FEATURES token with enabled automation features', async () => {
      vi.mocked(databaseService.nodes.getNode).mockResolvedValue({
        nodeNum: 999999,
        nodeId: '!000f423f',
        longName: 'Test Node',
        shortName: 'TEST',
        hwModel: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      vi.mocked(databaseService.settings.getSetting).mockImplementation((key: string) => {
        if (key === 'tracerouteIntervalMinutes') return '5';
        if (key === 'autoAckEnabled') return 'true';
        if (key === 'autoAnnounceEnabled') return 'true';
        return null;
      });

      const template = 'Features: {FEATURES}';

      const result = await (manager as any).replaceWelcomeTokens(template, 999999, '!000f423f');

      expect(result).toBe('Features: 🗺️ 🤖 📢');
    });

    // Key repair resolves each key as "source row, else global row", so a
    // global-only Auto Key Management runs on this source and must show 🔑.
    describe('FEATURES key icon follows key repair resolution', () => {
      const withSettings = (sourceRow: string | null, globalRow: string | null) => {
        vi.mocked(databaseService.settings.getSettingForSource).mockImplementation(
          (async (_sourceId: string | null | undefined, key: string) =>
            key === 'autoKeyManagementEnabled' ? sourceRow : null) as any
        );
        vi.mocked(databaseService.settings.getSetting).mockImplementation(
          (async (key: string) => (key === 'autoKeyManagementEnabled' ? globalRow : null)) as any
        );
      };

      afterEach(() => {
        vi.mocked(databaseService.settings.getSettingForSource).mockImplementation(
          ((_sourceId: string | null | undefined, key: string) =>
            (databaseService.settings.getSetting as any)(key)) as any
        );
      });

      it.each([
        ['welcome', (m: any, t: string) => m.replaceWelcomeTokens(t, 999999, '!000f423f')],
        ['announcement', (m: any, t: string) => m.replaceAnnouncementTokens(t)],
      ])('%s: shows 🔑 when only the global setting enables key repair', async (_name, expand) => {
        vi.mocked(databaseService.nodes.getNode).mockResolvedValue(null as any);
        withSettings(null, 'true');
        expect(await expand(manager, 'F:{FEATURES}')).toBe('F:🔑');
      });

      it.each([
        ['welcome', (m: any, t: string) => m.replaceWelcomeTokens(t, 999999, '!000f423f')],
        ['announcement', (m: any, t: string) => m.replaceAnnouncementTokens(t)],
      ])('%s: the source row overrides the global row', async (_name, expand) => {
        vi.mocked(databaseService.nodes.getNode).mockResolvedValue(null as any);
        withSettings('false', 'true');
        expect(await expand(manager, 'F:{FEATURES}')).toBe('F:');
        withSettings('true', null);
        expect(await expand(manager, 'F:{FEATURES}')).toBe('F:🔑');
      });
    });
  });
});
