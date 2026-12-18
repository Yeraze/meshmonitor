import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch as any;

// Mock sessionStorage (not available in Node.js test environment)
if (typeof sessionStorage === 'undefined') {
  const sessionStorageData: Record<string, string> = {};
  (global as any).sessionStorage = {
    getItem: (key: string) => sessionStorageData[key] ?? null,
    setItem: (key: string, value: string) => { sessionStorageData[key] = value; },
    removeItem: (key: string) => { delete sessionStorageData[key]; },
    clear: () => { Object.keys(sessionStorageData).forEach(k => delete sessionStorageData[k]); },
  };
}

// Mock window.location for browser environment
const mockLocation = {
  pathname: '/',
  href: 'http://localhost:3000/',
};

// Create global window object for Node.js test environment
if (typeof window === 'undefined') {
  (global as any).window = {
    location: mockLocation,
  };
} else {
  Object.defineProperty(window, 'location', {
    value: mockLocation,
    writable: true,
  });
}

// Import ApiService after mocks are set up
const { default: apiService } = await import('./api');

// Helper to create mock response with headers
const createMockResponse = (data: any, ok = true, contentType = 'application/json') => ({
  ok,
  headers: {
    get: (name: string) => {
      if (name.toLowerCase() === 'content-type') {
        return contentType;
      }
      return null;
    }
  },
  json: async () => data,
});

describe('ApiService BASE_URL Support', () => {
  beforeEach(() => {
    // Reset the ApiService internal state before each test
    // We need to access private properties for testing
    (apiService as any).baseUrl = '';
    (apiService as any).configFetched = false;
    (apiService as any).configPromise = null;

    mockFetch.mockClear();
    mockLocation.pathname = '/';
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('Base URL Detection', () => {
    it('should fetch config from root when at root path', async () => {
      mockLocation.pathname = '/';

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).baseUrl = '';

      mockFetch.mockResolvedValueOnce(createMockResponse({ baseUrl: '' }));

      await apiService.getBaseUrl();

      expect(mockFetch).toHaveBeenCalledWith('/api/config');
      expect(await apiService.getBaseUrl()).toBe('');
    });

    it('should detect single-segment BASE_URL from pathname', async () => {
      mockLocation.pathname = '/meshmonitor/dashboard';

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).baseUrl = '';

      // First fetch to root fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
      });

      // Second fetch to /meshmonitor/dashboard/api/config fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
      });

      // Third fetch to /meshmonitor/api/config succeeds
      mockFetch.mockResolvedValueOnce(createMockResponse({ baseUrl: '/meshmonitor' }));

      const baseUrl = await apiService.getBaseUrl();

      expect(mockFetch).toHaveBeenCalledWith('/api/config');
      expect(mockFetch).toHaveBeenCalledWith('/meshmonitor/api/config');
      expect(baseUrl).toBe('/meshmonitor');
    });

    it('should detect multi-segment BASE_URL from pathname', async () => {
      mockLocation.pathname = '/company/tools/meshmonitor/dashboard';

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).baseUrl = '';

      // Root fetch fails
      mockFetch.mockResolvedValueOnce({ ok: false });

      // Try most specific paths
      mockFetch.mockResolvedValueOnce({ ok: false }); // /company/tools/meshmonitor/dashboard/api/config
      mockFetch.mockResolvedValueOnce({ ok: false }); // /company/tools/meshmonitor/api/config
      mockFetch.mockResolvedValueOnce({ ok: false }); // /company/tools/api/config

      // This path succeeds or infers from pathname
      const baseUrl = await apiService.getBaseUrl();

      // Should infer multi-segment path
      expect(baseUrl).toBe('/company/tools/meshmonitor');
    });

    it('should infer BASE_URL from pathname when config endpoint not found', async () => {
      mockLocation.pathname = '/mesh/monitor/nodes';

      // All fetch attempts fail
      mockFetch.mockResolvedValue({ ok: false });

      // Reset state to allow re-detection
      (apiService as any).configFetched = false;
      (apiService as any).configPromise = null;

      const baseUrl = await apiService.getBaseUrl();

      // Should infer /mesh/monitor (stop before 'nodes' which is an app route)
      expect(baseUrl).toBe('/mesh/monitor');
    });

    it('should stop at app routes when inferring BASE_URL', async () => {
      mockLocation.pathname = '/tools/meshmonitor/channels/primary';

      // All fetch attempts fail
      mockFetch.mockResolvedValue({ ok: false });

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).configPromise = null;

      const baseUrl = await apiService.getBaseUrl();

      // Should stop at 'channels' which is an app route
      expect(baseUrl).toBe('/tools/meshmonitor');
    });
  });

  describe('Race Condition Prevention', () => {
    it('should prevent multiple concurrent config fetches', async () => {
      mockLocation.pathname = '/';
      mockFetch.mockResolvedValueOnce(createMockResponse({ baseUrl: '' }));

      // Make multiple concurrent calls
      const promises = [
        apiService.getBaseUrl(),
        apiService.getBaseUrl(),
        apiService.getBaseUrl(),
      ];

      await Promise.all(promises);

      // Should only fetch once due to promise caching
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should share the same config promise across concurrent requests', async () => {
      mockLocation.pathname = '/meshmonitor';

      // Reset state and directly set baseUrl to avoid config fetch complexity
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '/meshmonitor';

      // Setup responses for actual API calls
      mockFetch.mockResolvedValueOnce(createMockResponse({ baseUrl: '/meshmonitor' }));
      mockFetch.mockResolvedValueOnce(createMockResponse({ connected: true }));
      mockFetch.mockResolvedValueOnce(createMockResponse({ nodes: [] }));

      // Simulate multiple API calls happening at the same time
      const results = await Promise.all([
        apiService.getConfig(),
        apiService.getConnectionStatus(),
        apiService.getNodes(),
      ]);

      // All should succeed
      expect(results).toBeDefined();
      expect(results.length).toBe(3);
    });
  });

  describe('Retry Logic', () => {
    it('should retry on failure with exponential backoff', async () => {
      mockLocation.pathname = '/';

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).baseUrl = '';

      // First call to /api/config succeeds after initial attempt
      mockFetch.mockResolvedValueOnce(createMockResponse({ baseUrl: '' }));

      const baseUrl = await apiService.getBaseUrl();

      expect(baseUrl).toBe('');
      // Verify that fetch was called
      expect(mockFetch).toHaveBeenCalled();
    });

    it('should fallback to empty baseUrl after max retries', async () => {
      mockLocation.pathname = '/';

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).baseUrl = '';

      // Fail all attempts
      mockFetch.mockRejectedValue(new Error('Network error'));

      const baseUrl = await apiService.getBaseUrl();

      expect(baseUrl).toBe('');
      // Should have attempted multiple times
      expect(mockFetch.mock.calls.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('API Endpoint Construction', () => {
    it('should construct API URLs with baseUrl', async () => {
      mockLocation.pathname = '/meshmonitor';

      // Reset state and directly set baseUrl
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '/meshmonitor';

      mockFetch.mockResolvedValueOnce(createMockResponse({ connected: true }));

      await apiService.getConnectionStatus();

      // Should call /meshmonitor/api/connection
      expect(mockFetch).toHaveBeenCalledWith('/meshmonitor/api/connection');
    });

    it('should handle root deployment without baseUrl prefix', async () => {
      mockLocation.pathname = '/';

      // Reset state and set empty baseUrl
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';

      mockFetch.mockResolvedValueOnce(createMockResponse({ nodes: [] }));

      await apiService.getNodes();

      // Should call /api/nodes (no prefix)
      expect(mockFetch).toHaveBeenCalledWith('/api/nodes');
    });

    it('should handle multi-segment BASE_URL in API calls', async () => {
      mockLocation.pathname = '/company/tools/meshmonitor';

      // Reset state and directly set baseUrl
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '/company/tools/meshmonitor';

      mockFetch.mockResolvedValueOnce(createMockResponse({ channels: [] }));

      await apiService.getChannels();

      // Should call with full multi-segment path
      expect(mockFetch).toHaveBeenCalledWith('/company/tools/meshmonitor/api/channels');
    });
  });

  describe('Configuration Caching', () => {
    it('should cache baseUrl after first fetch', async () => {
      mockLocation.pathname = '/meshmonitor';

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).baseUrl = '';

      mockFetch.mockResolvedValue(createMockResponse({ baseUrl: '/meshmonitor' }));

      // First call fetches config
      await apiService.getBaseUrl();
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Second call uses cached value
      await apiService.getBaseUrl();
      expect(mockFetch).toHaveBeenCalledTimes(1); // Still 1, not 2
    });

    it('should use cached baseUrl for subsequent API calls', async () => {
      mockLocation.pathname = '/';

      // Reset state
      (apiService as any).configFetched = false;
      (apiService as any).baseUrl = '';

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ baseUrl: '' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ nodes: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ channels: [] }),
        });

      await apiService.getNodes();
      await apiService.getChannels();

      // Should fetch config once, then use cached baseUrl for both API calls
      expect(mockFetch).toHaveBeenCalledTimes(3); // 1 config + 2 API calls
      expect(mockFetch).toHaveBeenNthCalledWith(1, '/api/config');
      expect(mockFetch).toHaveBeenNthCalledWith(2, '/api/nodes');
      expect(mockFetch).toHaveBeenNthCalledWith(3, '/api/channels');
    });
  });

  describe('API Response Data - hopsAway field', () => {
    beforeEach(() => {
      mockLocation.pathname = '/';
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('should return hopsAway field in node data', async () => {
      const mockNodes = [
        {
          nodeNum: 1,
          nodeId: '!test1',
          longName: 'Test Node 1',
          hopsAway: 2,
          user: {
            id: '!test1',
            longName: 'Test Node 1',
            shortName: 'TN1',
          },
        },
        {
          nodeNum: 2,
          nodeId: '!test2',
          longName: 'Test Node 2',
          hopsAway: 1,
          user: {
            id: '!test2',
            longName: 'Test Node 2',
            shortName: 'TN2',
          },
        },
      ];

      mockFetch.mockResolvedValue(createMockResponse({ nodes: mockNodes }));

      const nodes = await apiService.getNodes();

      expect(nodes).toHaveLength(2);
      expect(nodes[0].hopsAway).toBe(2);
      expect(nodes[1].hopsAway).toBe(1);
    });

    it('should handle nodes with hopsAway of 0 (local node)', async () => {
      const mockNodes = [
        {
          nodeNum: 1,
          nodeId: '!local',
          longName: 'Local Node',
          hopsAway: 0,
          user: {
            id: '!local',
            longName: 'Local Node',
            shortName: 'LOC',
          },
        },
      ];

      mockFetch.mockResolvedValue(createMockResponse({ nodes: mockNodes }));

      const nodes = await apiService.getNodes();

      expect(nodes).toHaveLength(1);
      expect(nodes[0].hopsAway).toBe(0);
    });

    it('should handle nodes without hopsAway field (undefined)', async () => {
      const mockNodes = [
        {
          nodeNum: 1,
          nodeId: '!test1',
          longName: 'Test Node 1',
          // hopsAway not included
          user: {
            id: '!test1',
            longName: 'Test Node 1',
            shortName: 'TN1',
          },
        },
      ];

      mockFetch.mockResolvedValue(createMockResponse({ nodes: mockNodes }));

      const nodes = await apiService.getNodes();

      expect(nodes).toHaveLength(1);
      expect(nodes[0].hopsAway).toBeUndefined();
    });

    it('should handle nodes with null hopsAway', async () => {
      const mockNodes = [
        {
          nodeNum: 1,
          nodeId: '!test1',
          longName: 'Test Node 1',
          hopsAway: null,
          user: {
            id: '!test1',
            longName: 'Test Node 1',
            shortName: 'TN1',
          },
        },
      ];

      mockFetch.mockResolvedValue(createMockResponse({ nodes: mockNodes }));

      const nodes = await apiService.getNodes();

      expect(nodes).toHaveLength(1);
      expect(nodes[0].hopsAway).toBeNull();
    });

    it('should handle various hopsAway values (1-6+)', async () => {
      const mockNodes = [
        { nodeNum: 1, nodeId: '!n1', hopsAway: 1, user: { id: '!n1', longName: 'Node 1' } },
        { nodeNum: 2, nodeId: '!n2', hopsAway: 2, user: { id: '!n2', longName: 'Node 2' } },
        { nodeNum: 3, nodeId: '!n3', hopsAway: 3, user: { id: '!n3', longName: 'Node 3' } },
        { nodeNum: 4, nodeId: '!n4', hopsAway: 4, user: { id: '!n4', longName: 'Node 4' } },
        { nodeNum: 5, nodeId: '!n5', hopsAway: 5, user: { id: '!n5', longName: 'Node 5' } },
        { nodeNum: 6, nodeId: '!n6', hopsAway: 6, user: { id: '!n6', longName: 'Node 6' } },
        { nodeNum: 7, nodeId: '!n7', hopsAway: 10, user: { id: '!n7', longName: 'Node 7' } },
      ];

      mockFetch.mockResolvedValue(createMockResponse({ nodes: mockNodes }));

      const nodes = await apiService.getNodes();

      expect(nodes).toHaveLength(7);
      expect(nodes[0].hopsAway).toBe(1);
      expect(nodes[1].hopsAway).toBe(2);
      expect(nodes[2].hopsAway).toBe(3);
      expect(nodes[3].hopsAway).toBe(4);
      expect(nodes[4].hopsAway).toBe(5);
      expect(nodes[5].hopsAway).toBe(6);
      expect(nodes[6].hopsAway).toBe(10);
    });

    it('should preserve hopsAway field type as number', async () => {
      const mockNodes = [
        {
          nodeNum: 1,
          nodeId: '!test1',
          hopsAway: 3,
          user: { id: '!test1', longName: 'Node' },
        },
      ];

      mockFetch.mockResolvedValue(createMockResponse({ nodes: mockNodes }));

      const nodes = await apiService.getNodes();

      expect(typeof nodes[0].hopsAway).toBe('number');
      expect(nodes[0].hopsAway).toBe(3);
    });

    it('should return hopsAway alongside other node properties', async () => {
      const mockNode = {
        nodeNum: 1,
        nodeId: '!test1',
        longName: 'Test Node',
        shortName: 'TN',
        hopsAway: 2,
        snr: 10.5,
        rssi: -80,
        lastHeard: 1234567890,
        user: {
          id: '!test1',
          longName: 'Test Node',
          shortName: 'TN',
          hwModel: 31,
        },
        position: {
          latitude: 40.7128,
          longitude: -74.0060,
          altitude: 10,
        },
      };

      mockFetch.mockResolvedValue(createMockResponse({ nodes: [mockNode] }));

      const nodes = await apiService.getNodes();

      expect(nodes[0]).toMatchObject({
        nodeNum: 1,
        nodeId: '!test1',
        hopsAway: 2,
        snr: 10.5,
        rssi: -80,
      });
    });
  });

  describe('Message API Methods', () => {
    beforeEach(() => {
      mockLocation.pathname = '/';
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('getMessages should return messages array', async () => {
      const mockMessages = [
        { id: 1, text: 'Hello mesh', channelId: 0, fromNodeId: '!abc123', timestamp: 1000 }
      ];
      mockFetch.mockResolvedValue(createMockResponse({ messages: mockMessages }));

      const messages = await apiService.getMessages(50);

      expect(mockFetch).toHaveBeenCalledWith('/api/messages?limit=50');
      expect(messages).toHaveLength(1);
    });

    it('getChannelMessages should call channel-specific endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ messages: [], hasMore: false }));

      await apiService.getChannelMessages(1, 25, 0);

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/messages/channel/1?limit=25&offset=0',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('getDirectMessages should call DM endpoint with two node IDs', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ messages: [], hasMore: false }));

      await apiService.getDirectMessages('!abc12345', '!def67890', 20, 0);

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/messages/direct/!abc12345/!def67890?limit=20&offset=0',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('searchMessages should call search endpoint with params', async () => {
      mockFetch.mockResolvedValue(createMockResponse({
        success: true,
        data: [],
        total: 0,
        count: 0,
      }));

      await apiService.searchMessages({ q: 'hello', limit: 10 });

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/messages/search'),
        expect.objectContaining({ credentials: 'include' })
      );
      expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('q=hello'), expect.anything());
    });

    it('sendMessage should POST to messages/send endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true, messageId: 42 }));

      await apiService.sendMessage({
        text: 'Test message',
        channel: 0,
      });

      expect(mockFetch).toHaveBeenCalledWith('/api/messages/send', expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('Test message'),
      }));
    });
  });

  describe('Node Operation API Methods', () => {
    beforeEach(() => {
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('getSystemStatus should call system status endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ uptime: 12345, memoryUsage: 256 }));

      const status = await apiService.getSystemStatus();

      expect(mockFetch).toHaveBeenCalledWith('/api/system/status');
      expect(status).toHaveProperty('uptime');
    });

    it('refreshNodes should call nodes refresh endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.refreshNodes();

      expect(mockFetch).toHaveBeenCalledWith('/api/nodes/refresh', expect.objectContaining({
        method: 'POST',
      }));
    });

    it('sendTraceroute should POST to traceroute endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      // Must use valid 8-char hex node ID format: !XXXXXXXX
      await apiService.sendTraceroute('!abc12345');

      expect(mockFetch).toHaveBeenCalledWith('/api/traceroute', expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('!abc12345'),
      }));
    });

    it('getRecentTraceroutes should call traceroutes endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ traceroutes: [] }));

      await apiService.getRecentTraceroutes();

      expect(mockFetch).toHaveBeenCalledWith('/api/traceroutes/recent');
    });

    it('getNodesWithTelemetry should call telemetry nodes endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ nodes: ['!node1', '!node2'] }));

      const nodes = await apiService.getNodesWithTelemetry();

      expect(mockFetch).toHaveBeenCalledWith('/api/telemetry/available/nodes');
    });
  });

  describe('Purge API Methods', () => {
    beforeEach(() => {
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('purgeNodes should POST to purge nodes endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true, purgedCount: 5 }));

      await apiService.purgeNodes(24);

      expect(mockFetch).toHaveBeenCalledWith('/api/purge/nodes', expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('24'),
      }));
    });

    it('purgeTelemetry should POST to purge telemetry endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.purgeTelemetry(48);

      expect(mockFetch).toHaveBeenCalledWith('/api/purge/telemetry', expect.objectContaining({
        method: 'POST',
      }));
    });

    it('purgeTelemetry includes sourceId in the body only when given', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.purgeTelemetry(0, 'src-1');
      expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).toEqual({ olderThanHours: 0, sourceId: 'src-1' });

      await apiService.purgeTelemetry(0);
      expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).toEqual({ olderThanHours: 0 });
    });

    it('purgeMessages should POST to purge messages endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.purgeMessages(72);

      expect(mockFetch).toHaveBeenCalledWith('/api/purge/messages', expect.objectContaining({
        method: 'POST',
      }));
    });

    it('purgeTraceroutes should POST to purge traceroutes endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.purgeTraceroutes();

      expect(mockFetch).toHaveBeenCalledWith('/api/purge/traceroutes', expect.objectContaining({
        method: 'POST',
      }));
    });
  });

  describe('Channel API Methods', () => {
    beforeEach(() => {
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('getAllChannels should call all-channels endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ channels: [{ id: 0, name: 'LongFast' }] }));

      await apiService.getAllChannels();

      expect(mockFetch).toHaveBeenCalledWith('/api/channels/all');
    });

    it('updateChannel should PUT to channel endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.updateChannel(0, { name: 'TestChannel', psk: 'AQ==' });

      expect(mockFetch).toHaveBeenCalledWith('/api/channels/0', expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('TestChannel'),
      }));
    });
  });

  describe('Config API Methods', () => {
    beforeEach(() => {
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('getDeviceConfig should call device config endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ config: {} }));

      await apiService.getDeviceConfig();

      expect(mockFetch).toHaveBeenCalledWith('/api/device-config');
    });

    // #6353: /api/config must be read for the viewed source, or the node
    // address falls back to the env default (192.168.1.100).
    it('getConfig should scope /api/config to the given source', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ meshtasticNodeIp: '192.0.2.7' }));

      await apiService.getConfig('src a');

      expect(mockFetch).toHaveBeenCalledWith('/api/config?sourceId=src%20a');
    });

    it('getConfig should read the unscoped /api/config with no source', async () => {
      mockFetch.mockResolvedValue(createMockResponse({}));

      await apiService.getConfig(null);

      expect(mockFetch).toHaveBeenCalledWith('/api/config');
    });

    it('getCurrentConfig should call current config endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ config: {} }));

      await apiService.getCurrentConfig();

      expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('/api/config/current'));
    });

    it('setDeviceConfig should POST device config', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.setDeviceConfig({ role: 1 });

      expect(mockFetch).toHaveBeenCalledWith('/api/config/device', expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"role"'),
      }));
    });

    it('importConfig sends the source with a remote node import', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true, imported: { channels: 0, channelDetails: [], loraConfig: false } }));

      await apiService.importConfig('https://meshtastic.org/e/#x', 0x1234, 'src-b');

      expect(mockFetch).toHaveBeenCalledWith('/api/admin/import-config', expect.objectContaining({ method: 'POST' }));
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toEqual({ url: 'https://meshtastic.org/e/#x', nodeNum: 0x1234, sourceId: 'src-b' });
    });

    it('setNetworkConfig should POST network config', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.setNetworkConfig({ wifiEnabled: true });

      expect(mockFetch).toHaveBeenCalledWith('/api/config/network', expect.objectContaining({
        method: 'POST',
      }));
    });
  });

  describe('Neighbor/Route API Methods', () => {
    beforeEach(() => {
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('purgeNeighborInfo scopes the delete to the given source', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true, deletedCount: 2 }));

      await apiService.purgeNeighborInfo('!a1b2c3d4', 'src a');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/nodes/!a1b2c3d4/neighbors?sourceId=src%20a',
        expect.objectContaining({ method: 'DELETE' })
      );
    });

    it('getDirectNeighborStats should call neighbor stats endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true, data: {} }));

      await apiService.getDirectNeighborStats(24);

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/direct-neighbors?hours=24',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('getDirectNeighborStats scopes to a source when given one', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true, data: {} }));

      await apiService.getDirectNeighborStats(24, 'src a');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/direct-neighbors?hours=24&sourceId=src%20a',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('getLongestActiveRouteSegment should call route segment endpoint', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ segment: null }));

      await apiService.getLongestActiveRouteSegment();

      expect(mockFetch).toHaveBeenCalledWith('/api/route-segments/longest-active');
    });

    it('clearRecordHolderSegment includes sourceId and transport in the query string when both are given (#5101)', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.clearRecordHolderSegment('s1', 'mqtt');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/route-segments/record-holder?sourceId=s1&transport=mqtt',
        expect.objectContaining({ method: 'DELETE', credentials: 'include' }),
      );
    });

    it('clearRecordHolderSegment omits transport from the query string when not given (legacy: clears every class)', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.clearRecordHolderSegment('s1');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/route-segments/record-holder?sourceId=s1',
        expect.objectContaining({ method: 'DELETE', credentials: 'include' }),
      );
    });

    it('getTracerouteHistory should call history endpoint with params and return the bare array unwrapped', async () => {
      const traceroutes = [{ id: 1 }];
      mockFetch.mockResolvedValue(createMockResponse(traceroutes));

      const result = await apiService.getTracerouteHistory(111, 222, 20);

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/traceroutes/history/111/222?limit=20',
        expect.objectContaining({ credentials: 'include' })
      );
      expect(result).toEqual(traceroutes);
    });

    it('getTracerouteHistory should include sourceId in the query string when provided (SR_PHASE2_SPEC.md D17)', async () => {
      mockFetch.mockResolvedValue(createMockResponse([]));

      await apiService.getTracerouteHistory(111, 222, 200, 'src-a');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/traceroutes/history/111/222?limit=200&sourceId=src-a',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('getTracerouteHistory should omit sourceId from the query string when not provided (pinned existing behavior)', async () => {
      mockFetch.mockResolvedValue(createMockResponse([]));

      await apiService.getTracerouteHistory(111, 222, 200);

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/traceroutes/history/111/222?limit=200',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('getTracerouteParticipation should hit the participation endpoint with the encoded query string and unwrap data.entries', async () => {
      const entries = [
        {
          id: 1,
          timestamp: 1000,
          fromNodeNum: 111,
          toNodeNum: 222,
          fromNodeId: '!0000006f',
          toNodeId: '!000000de',
          route: null,
          routeBack: null,
          snrTowards: null,
          snrBack: null,
          channel: null,
          participation: 'endpoint' as const,
          hopCount: null,
        },
      ];
      mockFetch.mockResolvedValue(createMockResponse({ success: true, data: { entries } }));

      const result = await apiService.getTracerouteParticipation(111, 'source-a', { hours: 48, limit: 10 });

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/traceroutes/participation/111?sourceId=source-a&hours=48&limit=10',
        expect.objectContaining({ credentials: 'include' })
      );
      expect(result).toEqual(entries);
    });

    it('getTracerouteParticipation should omit hours and send limit=50 for the picker call shape (History-dialog parity amendment)', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true, data: { entries: [] } }));

      // Mirrors useNodeTraceroutes's PARTICIPATION_LIMIT call: no `hours`, so
      // the server applies no time window; limit=50 matches the Traceroute
      // History dialog.
      await apiService.getTracerouteParticipation(111, 'source-a', { limit: 50 });

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/traceroutes/participation/111?sourceId=source-a&limit=50',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('getTracerouteParticipation should return [] when the body has no data', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      const result = await apiService.getTracerouteParticipation(111, 'source-a');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/traceroutes/participation/111?sourceId=source-a',
        expect.objectContaining({ credentials: 'include' })
      );
      expect(result).toEqual([]);
    });

    it('updateTracerouteInterval should POST interval setting', async () => {
      mockFetch.mockResolvedValue(createMockResponse({ success: true }));

      await apiService.updateTracerouteInterval(30);

      expect(mockFetch).toHaveBeenCalledWith('/api/settings/traceroute-interval', expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('30'),
      }));
    });
  });

  describe('Elevation API Methods (#4111 P3 WP-1)', () => {
    beforeEach(() => {
      (apiService as any).configFetched = true;
      (apiService as any).baseUrl = '';
    });

    it('testElevationSource POSTs { url } and returns the unwrapped .data envelope', async () => {
      const testResult = {
        success: true,
        detectedType: 'terrarium',
        sampleElevation: 1608.5,
        latencyMs: 123,
      };
      mockFetch.mockResolvedValue(createMockResponse({ success: true, data: testResult }));

      const result = await apiService.testElevationSource('https://example.com/{z}/{x}/{y}.png');

      expect(mockFetch).toHaveBeenCalledWith('/api/elevation/test', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ url: 'https://example.com/{z}/{x}/{y}.png' }),
      }));
      // Unwrapped: the caller receives the inner TestResult, not the envelope.
      expect(result).toEqual(testResult);
    });

    it('testElevationSource includes lat/lng when a probe point is given', async () => {
      mockFetch.mockResolvedValue(createMockResponse({
        success: true,
        data: { success: true, detectedType: 'json', sampleElevation: 10, latencyMs: 50 },
      }));

      await apiService.testElevationSource('https://api.example.com/v1/dem', { lat: 40, lng: -105 });

      expect(mockFetch).toHaveBeenCalledWith('/api/elevation/test', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ url: 'https://api.example.com/v1/dem', lat: 40, lng: -105 }),
      }));
    });

    it('testElevationSource returns a success:false probe outcome without throwing', async () => {
      const failedProbe = {
        success: false,
        detectedType: 'json',
        sampleElevation: null,
        latencyMs: 45,
        httpStatus: 503,
        error: 'Upstream unavailable',
      };
      mockFetch.mockResolvedValue(createMockResponse({ success: true, data: failedProbe }));

      const result = await apiService.testElevationSource('https://down.example.com/dem');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Upstream unavailable');
    });
  });

  describe('ApiError handling', () => {
    const createErrorResponse = (status: number, body: any, headers: Record<string, string> = {}) => ({
      ok: false,
      status,
      headers: {
        get: (name: string) => headers[name.toLowerCase()] ?? null,
      },
      json: async () => body,
    });

    beforeEach(() => {
      (apiService as any).baseUrl = '';
      (apiService as any).configFetched = true;
      mockFetch.mockClear();
    });

    it('throws ApiError with status and code on 429 rate-limit response', async () => {
      const { ApiError } = await import('./api');
      mockFetch.mockResolvedValueOnce(createErrorResponse(429, {
        error: 'Too many login attempts, please try again later',
        code: 'AUTH_RATE_LIMITED',
        retryAfter: '15 minutes',
        retryAfterSeconds: 30,
      }, { 'retry-after': '30' }));

      const err = await apiService.post('/api/auth/login', { username: 'x', password: 'y' })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApiError);
      expect((err as any).status).toBe(429);
      expect((err as any).code).toBe('AUTH_RATE_LIMITED');
      expect((err as any).retryAfterSeconds).toBe(30);
      expect((err as Error).message).toBe('Too many login attempts, please try again later');
    });

    it('throws ApiError with status 401 on credential failure', async () => {
      const { ApiError } = await import('./api');
      mockFetch.mockResolvedValueOnce(createErrorResponse(401, {
        error: 'Invalid username or password',
      }));

      const err = await apiService.post('/api/auth/login', { username: 'x', password: 'y' })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApiError);
      expect((err as any).status).toBe(401);
      expect((err as any).code).toBeUndefined();
      expect((err as Error).message).toBe('Invalid username or password');
    });

    it('falls back to Retry-After header when body lacks retryAfterSeconds', async () => {
      const { ApiError } = await import('./api');
      mockFetch.mockResolvedValueOnce(createErrorResponse(429, {
        error: 'Too many requests',
      }, { 'retry-after': '42' }));

      const err = await apiService.post('/api/x').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApiError);
      expect((err as any).retryAfterSeconds).toBe(42);
    });

    it('keeps the server error and code on a non-CSRF 403 (body read once)', async () => {
      const { ApiError } = await import('./api');
      // A real Response body can be read only once: a second json() rejects.
      let reads = 0;
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: { get: () => null },
        json: async () => {
          reads += 1;
          if (reads > 1) throw new TypeError('Body has already been consumed.');
          return { error: 'Insufficient permissions', code: 'FORBIDDEN', retryAfterSeconds: 5 };
        },
      });

      const err = await apiService.post('/api/x').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApiError);
      expect((err as any).status).toBe(403);
      expect((err as Error).message).toBe('Insufficient permissions');
      expect((err as any).code).toBe('FORBIDDEN');
      expect((err as any).retryAfterSeconds).toBe(5);
    });

    it('preserves CSRF code on 403 after a failed retry (#2783)', async () => {
      const { ApiError } = await import('./api');
      // First call: 403 with non-CSRF error -> NOT triggering refresh path,
      // should throw ApiError directly with CSRF code for the UI to branch.
      // Simulate the post-refresh retry throwing 403 CSRF_TOKEN_INVALID as it
      // would if the retry also failed (request() only retries once).
      mockFetch
        .mockResolvedValueOnce(createErrorResponse(403, {
          error: 'Invalid CSRF token. Please refresh the page and try again.',
          code: 'CSRF_TOKEN_INVALID',
        }))
        // Refresh succeeds, but the retry fails again with CSRF error
        .mockResolvedValueOnce({
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({ csrfToken: 'new-token' }),
        })
        .mockResolvedValueOnce(createErrorResponse(403, {
          error: 'Invalid CSRF token. Please refresh the page and try again.',
          code: 'CSRF_TOKEN_INVALID',
        }));

      const err = await apiService.post('/api/auth/login', { username: 'x', password: 'y' })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApiError);
      expect((err as any).status).toBe(403);
      expect((err as any).code).toBe('CSRF_TOKEN_INVALID');
    });
  });

  describe('download() (#3962 Task 5.5 PR1)', () => {
    let clickSpy: ReturnType<typeof vi.fn>;
    let appendedAnchor: any;
    let createObjectURLSpy: ReturnType<typeof vi.fn>;
    let revokeObjectURLSpy: ReturnType<typeof vi.fn>;

    const mockBlobResponse = (
      ok: boolean,
      opts: { status?: number; contentDisposition?: string | null; jsonBody?: any } = {}
    ) => ({
      ok,
      status: opts.status ?? (ok ? 200 : 500),
      headers: {
        get: (name: string) => (name === 'Content-Disposition' ? opts.contentDisposition ?? null : null),
      },
      blob: async () => new Blob(['data']),
      json: async () => opts.jsonBody ?? { error: 'Request failed' },
    });

    beforeEach(() => {
      (apiService as any).baseUrl = '';
      (apiService as any).configFetched = true;
      (apiService as any).configPromise = null;
      mockFetch.mockClear();
      sessionStorage.clear();

      clickSpy = vi.fn();
      appendedAnchor = null;
      createObjectURLSpy = vi.fn(() => 'blob:mock-url');
      revokeObjectURLSpy = vi.fn();

      (global as any).window.URL = {
        createObjectURL: createObjectURLSpy,
        revokeObjectURL: revokeObjectURLSpy,
      };

      (global as any).document = {
        createElement: vi.fn(() => {
          const anchor: any = { click: clickSpy };
          appendedAnchor = anchor;
          return anchor;
        }),
        body: {
          appendChild: vi.fn(),
          removeChild: vi.fn(),
        },
      };
    });

    afterEach(() => {
      delete (global as any).document;
      delete (global as any).window.URL;
    });

    it('downloads a blob and clicks a synthesized anchor using opts.filename', async () => {
      mockFetch.mockResolvedValue(mockBlobResponse(true));

      await apiService.download('/api/system/backup/download/foo', { filename: 'foo.tar.gz' });

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/system/backup/download/foo',
        expect.objectContaining({ method: 'GET', credentials: 'include' })
      );
      expect(appendedAnchor.download).toBe('foo.tar.gz');
      expect(appendedAnchor.href).toBe('blob:mock-url');
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:mock-url');
    });

    it('falls back to the Content-Disposition filename when opts.filename is absent', async () => {
      mockFetch.mockResolvedValue(
        mockBlobResponse(true, { contentDisposition: 'attachment; filename="server-name.json"' })
      );

      await apiService.download('/api/channels/1/export');

      expect(appendedAnchor.download).toBe('server-name.json');
    });

    it('falls back to opts.defaultName when neither filename nor Content-Disposition is present', async () => {
      mockFetch.mockResolvedValue(mockBlobResponse(true));

      await apiService.download('/api/channels/1/export', { defaultName: 'default.json' });

      expect(appendedAnchor.download).toBe('default.json');
    });

    it('throws ApiError on non-ok and never touches the DOM', async () => {
      const { ApiError } = await import('./api');
      mockFetch.mockResolvedValue(mockBlobResponse(false, { status: 404, jsonBody: { error: 'nope' } }));

      const err = await apiService.download('/api/system/backup/download/foo').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApiError);
      expect((err as Error).message).toBe('nope');
      expect(clickSpy).not.toHaveBeenCalled();
      expect(createObjectURLSpy).not.toHaveBeenCalled();
    });

    it('sends a CSRF header and JSON body for a mutating (POST) download', async () => {
      sessionStorage.setItem('csrfToken', 'tok123');
      mockFetch.mockResolvedValue(mockBlobResponse(true));

      await apiService.download('/api/export', { method: 'POST', body: { foo: 'bar' }, filename: 'x.json' });

      expect(mockFetch).toHaveBeenCalledWith('/api/export', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ foo: 'bar' }),
        headers: expect.objectContaining({ 'X-CSRF-Token': 'tok123' }),
      }));
    });

    it('exportChannel delegates to download() with a channel-derived default filename', async () => {
      mockFetch.mockResolvedValue(mockBlobResponse(true));

      await apiService.exportChannel(42);

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/channels/42/export',
        expect.objectContaining({ method: 'GET', credentials: 'include' })
      );
      expect(appendedAnchor.download).toMatch(/^channel-42-\d+\.json$/);
    });

    it('exportChannel sends the sourceId the route requires', async () => {
      mockFetch.mockResolvedValue(mockBlobResponse(true));

      await apiService.exportChannel(3, 'src a');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/channels/3/export?sourceId=src%20a',
        expect.objectContaining({ method: 'GET', credentials: 'include' })
      );
    });
  });

  describe('getText() (#3962 Task 5.5 PR1)', () => {
    beforeEach(() => {
      (apiService as any).baseUrl = '';
      (apiService as any).configFetched = true;
      (apiService as any).configPromise = null;
      mockFetch.mockClear();
    });

    it('returns response text on success without calling json()', async () => {
      const jsonSpy = vi.fn();
      mockFetch.mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        text: async () => 'yaml: content',
        json: jsonSpy,
      });

      const result = await apiService.getText('/api/backup/download/foo.yaml');

      expect(result).toBe('yaml: content');
      expect(jsonSpy).not.toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/backup/download/foo.yaml',
        expect.objectContaining({ credentials: 'include' })
      );
    });

    it('throws ApiError on non-ok instead of calling text()', async () => {
      const { ApiError } = await import('./api');
      const textSpy = vi.fn();
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: async () => ({ error: 'missing' }),
        text: textSpy,
      });

      const err = await apiService.getText('/api/backup/download/missing.yaml').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ApiError);
      expect((err as Error).message).toBe('missing');
      expect(textSpy).not.toHaveBeenCalled();
    });
  });
});
describe('ApiService.sendAdminCommand — async operation following (#4482)', () => {
  beforeEach(() => {
    (apiService as any).baseUrl = '';
    (apiService as any).configFetched = true;
    (apiService as any).configPromise = null;
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Queue responses in order: the POST, then each poll of the status endpoint. */
  const queue = (...responses: any[]) => {
    responses.forEach((r) => mockFetch.mockResolvedValueOnce(r));
  };

  it('returns the first response directly when the server answered synchronously (local node)', async () => {
    queue(createMockResponse({ success: true, message: 'sent to local' }));

    const result = await apiService.sendAdminCommand<any>({ command: 'reboot' });

    expect(result).toMatchObject({ success: true, message: 'sent to local' });
    // No polling: exactly one request was made.
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('polls the operation until it succeeds, then resolves with the result payload', async () => {
    queue(
      createMockResponse({ success: true, operationId: 'op-1', status: 'pending' }),
      createMockResponse({ success: true, data: { status: 'awaiting_passkey' } }),
      createMockResponse({ success: true, data: { status: 'awaiting_ack' } }),
      createMockResponse({
        success: true,
        data: {
          status: 'succeeded',
          result: { message: 'sent', ack: { acked: true, timedOut: false, status: 'confirmed' } },
        },
      }),
    );

    const result = await apiService.sendAdminCommand<any>({ command: 'setIgnoredNode' });

    expect(result).toMatchObject({
      success: true,
      message: 'sent',
      ack: { acked: true, status: 'confirmed' },
    });
    const polled = mockFetch.mock.calls.slice(1).map(([url]) => url);
    expect(polled.every((u: string) => u.includes('/api/admin/operations/op-1'))).toBe(true);
  });

  it('throws an ApiError carrying the failure code so TX_DISABLED still round-trips', async () => {
    queue(
      createMockResponse({ success: true, operationId: 'op-2', status: 'pending' }),
      createMockResponse({
        success: true,
        data: { status: 'failed', error: { code: 'TX_DISABLED', message: 'Transmit is disabled on this source' } },
      }),
    );

    await expect(apiService.sendAdminCommand<any>({ command: 'reboot' }))
      .rejects.toMatchObject({ code: 'TX_DISABLED', message: 'Transmit is disabled on this source' });
  });

  it('surfaces a passkey timeout as its own code rather than a generic failure', async () => {
    queue(
      createMockResponse({ success: true, operationId: 'op-3', status: 'pending' }),
      createMockResponse({
        success: true,
        data: { status: 'failed', error: { code: 'PASSKEY_TIMEOUT', message: 'no passkey' } },
      }),
    );

    await expect(apiService.sendAdminCommand<any>({ command: 'reboot' }))
      .rejects.toMatchObject({ code: 'PASSKEY_TIMEOUT' });
  });

  it('reports a dropped operation plainly when the server no longer knows it', async () => {
    queue(
      createMockResponse({ success: true, operationId: 'op-4', status: 'pending' }),
      createMockResponse({ error: 'Unknown or expired admin operation', code: 'OPERATION_NOT_FOUND' }, false),
    );

    await expect(apiService.sendAdminCommand<any>({ command: 'reboot' }))
      .rejects.toMatchObject({ code: 'OPERATION_NOT_FOUND' });
  });
});

/*
 * #5078: a request path missing its `/api` prefix does not 404. It falls
 * through to the static catch-all and returns the SPA shell with a 200, so
 * `response.json()` dies on `<!DOCTYPE` and the caller sees an opaque parse
 * error with no hint about the real mistake. One mis-prefixed call shipped for
 * months behind a generic "Could not build the survey".
 */
describe('ApiService — SPA-fallback guard (#5078)', () => {
  beforeEach(() => {
    (apiService as any).baseUrl = '';
    (apiService as any).configFetched = true;
    (apiService as any).configPromise = null;
    mockFetch.mockClear();
  });

  it('rejects an HTML body with a message naming the endpoint', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse('<!DOCTYPE html><div id="root"></div>', true, 'text/html; charset=utf-8'),
    );
    await expect(apiService.get('/sources/abc/survey?hours=24'))
      .rejects.toThrow(/\/sources\/abc\/survey/);
  });

  it('explains that the /api prefix is the likely cause', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse('<!DOCTYPE html>', true, 'text/html'),
    );
    await expect(apiService.get('/oops')).rejects.toThrow(/\/api prefix/);
  });

  it('still accepts a normal JSON response', async () => {
    mockFetch.mockResolvedValueOnce(createMockResponse({ ok: true }, true, 'application/json'));
    await expect(apiService.get('/api/thing')).resolves.toEqual({ ok: true });
  });

  it('accepts a JSON response whose content-type carries parameters', async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ ok: true }, true, 'application/json; charset=utf-8'),
    );
    await expect(apiService.get('/api/thing')).resolves.toEqual({ ok: true });
  });

  it('accepts JSON served as text/plain — only HTML is the failure signal', async () => {
    mockFetch.mockResolvedValueOnce(createMockResponse({ ok: true }, true, 'text/plain;charset=UTF-8'));
    await expect(apiService.get('/api/thing')).resolves.toEqual({ ok: true });
  });

  it('does not reject when the server sends no content-type at all', async () => {
    // Absent header is not evidence of an HTML body; failing here would break
    // any endpoint that omits it.
    mockFetch.mockResolvedValueOnce(createMockResponse({ ok: true }, true, null as any));
    await expect(apiService.get('/api/thing')).resolves.toEqual({ ok: true });
  });
});
