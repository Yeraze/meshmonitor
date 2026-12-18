/**
 * Single-node Copy NodeInfo with push on (#6365).
 *
 * It used to send its NodeInfo request inline, unpaced, so every click put a
 * request on the air (about 8 transmissions on a 3-hop path, request plus
 * reply). It now joins the one global enrichment chain: each push waits
 * PUSH_SPACING_MS after the previous one, and the response says the request
 * was queued, not sent. Runs the real scheduler on a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  getNodeMock: vi.fn(),
  getManagerMock: vi.fn(),
}));

vi.mock('../../services/database.js', () => ({
  default: {
    nodes: {
      getNode: h.getNodeMock,
      upsertNode: vi.fn().mockResolvedValue(undefined),
    },
    sources: { getSource: vi.fn().mockResolvedValue(null), getAllSources: vi.fn().mockResolvedValue([]) },
    settings: {
      getSetting: vi.fn(async (key: string) => h.store.get(key) ?? null),
      setSetting: vi.fn(async (key: string, value: string) => { h.store.set(key, value); }),
      deleteSetting: vi.fn(async (key: string) => { h.store.delete(key); }),
    },
  },
}));

vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: { getManager: h.getManagerMock },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { copyNodeInfo } from './nodeInfoCopyService.js';
import { PUSH_SPACING_MS } from './autoEnrichmentScheduler.js';

const row = (sourceId: string, overrides: Record<string, unknown> = {}) => ({
  nodeNum: 100,
  nodeId: '!00000064',
  sourceId,
  longName: null,
  shortName: null,
  hwModel: null,
  role: null,
  macaddr: null,
  publicKey: null,
  hasPKC: null,
  firmwareVersion: null,
  channel: 2,
  updatedAt: 1000,
  ...overrides,
});

describe('single-node Copy NodeInfo push joins the global 30 s chain', () => {
  const sendTimes: number[] = [];
  const sendNodeInfoRequest = vi.fn(async () => { sendTimes.push(Date.now()); });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0));
    h.store.clear();
    sendTimes.length = 0;
    sendNodeInfoRequest.mockClear();
    h.getManagerMock.mockReturnValue({ sendNodeInfoRequest });
    h.getNodeMock.mockImplementation(async (_n: number, sourceId: string) =>
      sourceId === 'donor' ? row('donor', { longName: 'Donor Name' }) : row('target'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('two quick clicks: the response says queued, and the pushes go out 30 s apart', async () => {
    const first = await copyNodeInfo(100, 'donor', 'target', true, ['longName']);
    const second = await copyNodeInfo(100, 'donor', 'target', true, ['longName']);

    for (const result of [first, second]) {
      expect(result.copiedFields).toEqual(['longName']);
      expect(result.pushQueued).toBe(true);
      // Never claims a send it has not made.
      expect(result.pushedToDevice).toBe(false);
    }

    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS - 1_000);
    expect(sendNodeInfoRequest).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(sendNodeInfoRequest).toHaveBeenCalledTimes(2);
    expect(sendTimes[1] - sendTimes[0]).toBeGreaterThanOrEqual(PUSH_SPACING_MS);
    // On the target row's channel, tagged as a user's action.
    expect(sendNodeInfoRequest).toHaveBeenCalledWith(100, 2, { origin: 'manual' });
  });

  it('push off queues nothing and sends nothing', async () => {
    const result = await copyNodeInfo(100, 'donor', 'target', false, ['longName']);
    expect(result.pushQueued).toBe(false);
    await vi.advanceTimersByTimeAsync(PUSH_SPACING_MS * 2);
    expect(sendNodeInfoRequest).not.toHaveBeenCalled();
  });

  it('a source that cannot send NodeInfo requests is not queued', async () => {
    h.getManagerMock.mockReturnValue({});
    const result = await copyNodeInfo(100, 'donor', 'target', true, ['longName']);
    expect(result.copiedFields).toEqual(['longName']);
    expect(result.pushQueued).toBe(false);
    expect(h.store.get('autoEnrichmentSendingPushes') ?? '[]').toBe('[]');
  });
});
