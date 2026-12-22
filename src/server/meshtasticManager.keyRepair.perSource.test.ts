/**
 * MeshtasticManager - key repair is source-scoped.
 *
 * `nodes` holds one row per (nodeNum, sourceId) while the repair state
 * (`auto_key_repair_state`) is keyed by nodeNum alone. Each source's pass must
 * send NodeInfo exchanges only for mismatched nodes on ITS source, at most once
 * per node per pass, on the channel from that source's row. The attempt state
 * stays shared per nodeNum.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MeshtasticManager } from './meshtasticManager.js';

interface FakeNodeRow {
  nodeNum: number;
  nodeId: string;
  longName: string;
  shortName: string;
  sourceId: string;
  channel: number;
  keyMismatchDetected: boolean;
}
interface FakeState { attemptCount: number; lastAttemptTime: number | null; exhausted: boolean; startedAt: number }
interface FakeLog { nodeNum: number; action: string; sourceId: string | null }

const db = vi.hoisted(() => ({
  nodes: [] as FakeNodeRow[],
  state: new Map<number, FakeState>(),
  log: [] as FakeLog[],
  /** When set, the next needing-repair read returns every row twice. */
  duplicateRows: false,
}));

vi.mock('../services/database.js', () => {
  const needing = vi.fn(async (sourceId?: string) => {
    const rows = db.nodes
      .filter(n => n.keyMismatchDetected && (!sourceId || n.sourceId === sourceId))
      .filter(n => !db.state.get(n.nodeNum)?.exhausted)
      .map(n => {
        const s = db.state.get(n.nodeNum);
        return {
          nodeNum: n.nodeNum,
          nodeId: n.nodeId,
          longName: n.longName,
          shortName: n.shortName,
          attemptCount: s?.attemptCount ?? 0,
          lastAttemptTime: s?.lastAttemptTime ?? null,
          startedAt: s?.startedAt ?? null,
        };
      });
    return db.duplicateRows ? [...rows, ...rows] : rows;
  });
  return {
    default: {
      getNodesNeedingKeyRepairAsync: needing,
      getKeyRepairLogAsync: vi.fn(async (limit: number, sourceId?: string) =>
        db.log.filter(e => !sourceId || e.sourceId === sourceId).slice(0, limit)),
      isNodeSuppressedAsync: vi.fn().mockResolvedValue(false),
      setKeyRepairStateAsync: vi.fn(async (nodeNum: number, st: Partial<FakeState>) => {
        const prev = db.state.get(nodeNum) ?? { attemptCount: 0, lastAttemptTime: null, exhausted: false, startedAt: Date.now() };
        db.state.set(nodeNum, { ...prev, ...Object.fromEntries(Object.entries(st).filter(([, v]) => v !== undefined)) } as FakeState);
      }),
      logKeyRepairAttemptAsync: vi.fn().mockResolvedValue(1),
      nodes: {
        getNode: vi.fn(async (nodeNum: number, sourceId?: string) =>
          db.nodes.find(n => n.nodeNum === nodeNum && (!sourceId || n.sourceId === sourceId)) ?? null),
      },
      sources: { getSource: vi.fn().mockResolvedValue(null) },
      settings: {
        getSetting: vi.fn().mockResolvedValue(null),
        setSetting: vi.fn().mockResolvedValue(undefined),
        getSettingForSource: vi.fn().mockResolvedValue(null),
      },
    },
  };
});

vi.mock('./services/dataEventEmitter.js', () => ({
  dataEventEmitter: { emit: vi.fn(), on: vi.fn() },
}));

vi.mock('./messageQueueService.js', () => {
  const mockInstance = {
    enqueue: vi.fn(),
    setSendCallback: vi.fn(),
    clear: vi.fn(),
    getStatus: vi.fn(() => ({ queueLength: 0, pendingAcks: 0, processing: false })),
  };
  function MessageQueueService() { return mockInstance as any; }
  return { messageQueueService: mockInstance, MessageQueueService };
});

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SHARED = 0x11110001; // on source A (channel 1) and source B (channel 2)
const ONLY_B = 0x22220002; // on source B only (channel 3)

function row(nodeNum: number, sourceId: string, channel: number): FakeNodeRow {
  return {
    nodeNum,
    nodeId: `!${nodeNum.toString(16)}`,
    longName: `Node ${nodeNum.toString(16)}`,
    shortName: 'N',
    sourceId,
    channel,
    keyMismatchDetected: true,
  };
}

function makeManager(sourceId: string): any {
  const mgr: any = new MeshtasticManager(sourceId);
  mgr.isConnected = true;
  mgr.localNodeInfo = { nodeNum: 0x0abc0001, nodeId: '!0abc0001', longName: 'Local', shortName: 'L' };
  mgr.keyRepairEnabled = true;
  mgr.keyRepairIntervalMinutes = 5;
  mgr.keyRepairMaxExchanges = 3;
  mgr.keyRepairAutoPurge = false;
  mgr.keyRepairImmediatePurge = false;
  mgr.canTransmit = () => true;
  mgr.isAutomationAirtimeGated = vi.fn().mockResolvedValue(false);
  mgr.sendNodeInfoRequest = vi.fn().mockResolvedValue(undefined);
  mgr.sendRemoveNode = vi.fn().mockResolvedValue(undefined);
  return mgr;
}

describe('MeshtasticManager - key repair is source-scoped', () => {
  beforeEach(() => {
    db.nodes = [row(SHARED, 'source-a', 1), row(SHARED, 'source-b', 2), row(ONLY_B, 'source-b', 3)];
    db.state = new Map();
    db.log = [];
    db.duplicateRows = false;
  });

  it('source A does not send for a node that only source B has', async () => {
    const a = makeManager('source-a');
    await a.processKeyRepairs();

    const sent = a.sendNodeInfoRequest.mock.calls.map((c: any[]) => c[0]);
    expect(sent).not.toContain(ONLY_B);
    expect(sent).toEqual([SHARED]);
    // ...and on source A's own channel for that node.
    expect(a.sendNodeInfoRequest).toHaveBeenCalledWith(SHARED, 1, { origin: 'automation' });
  });

  it('a node on two sources gets one exchange per pass from each source, on that source\'s channel', async () => {
    const a = makeManager('source-a');
    const b = makeManager('source-b');

    await a.processKeyRepairs();
    expect(a.sendNodeInfoRequest).toHaveBeenCalledTimes(1);
    expect(a.sendNodeInfoRequest).toHaveBeenCalledWith(SHARED, 1, { origin: 'automation' });

    // A fresh interval later (attempt state is shared per nodeNum), B's pass.
    db.state.set(SHARED, { ...db.state.get(SHARED)!, lastAttemptTime: Date.now() - 6 * 60 * 1000 });
    await b.processKeyRepairs();
    const bShared = b.sendNodeInfoRequest.mock.calls.filter((c: any[]) => c[0] === SHARED);
    expect(bShared).toHaveLength(1);
    expect(bShared[0][1]).toBe(2);
    expect(b.sendNodeInfoRequest).toHaveBeenCalledWith(ONLY_B, 3, { origin: 'automation' });
    expect(b.sendNodeInfoRequest).toHaveBeenCalledTimes(2);
    // The shared budget counted both sources' attempts.
    expect(db.state.get(SHARED)!.attemptCount).toBe(2);
  });

  it('attempt state stays per node: B skips a node A attempted inside the interval', async () => {
    const a = makeManager('source-a');
    const b = makeManager('source-b');
    await a.processKeyRepairs();
    await b.processKeyRepairs();
    expect(b.sendNodeInfoRequest.mock.calls.map((c: any[]) => c[0])).toEqual([ONLY_B]);
  });

  it('sends at most one exchange per node per pass even if a node is listed twice', async () => {
    db.duplicateRows = true;
    const b = makeManager('source-b');
    await b.processKeyRepairs();
    const shared = b.sendNodeInfoRequest.mock.calls.filter((c: any[]) => c[0] === SHARED);
    expect(shared).toHaveLength(1);
    expect(b.sendNodeInfoRequest).toHaveBeenCalledTimes(2);
  });

  it('immediate purge skip reads only this source\'s log', async () => {
    // Source B purged SHARED at detection; source A's radio still has it.
    db.log = [{ nodeNum: SHARED, action: 'purge', sourceId: 'source-b' }];
    const a = makeManager('source-a');
    a.keyRepairImmediatePurge = true;
    const b = makeManager('source-b');
    b.keyRepairImmediatePurge = true;

    await a.processKeyRepairs();
    expect(a.sendNodeInfoRequest).toHaveBeenCalledWith(SHARED, 1, { origin: 'automation' });

    await b.processKeyRepairs();
    expect(b.sendNodeInfoRequest.mock.calls.map((c: any[]) => c[0])).toEqual([ONLY_B]);
  });

  it('the post-purge exchange uses this source\'s channel', async () => {
    db.state.set(SHARED, { attemptCount: 3, lastAttemptTime: null, exhausted: false, startedAt: Date.now() });
    const b = makeManager('source-b');
    b.keyRepairAutoPurge = true;
    await b.processKeyRepairs();
    expect(b.sendRemoveNode).toHaveBeenCalledWith(SHARED);
    expect(b.sendNodeInfoRequest).toHaveBeenCalledWith(SHARED, 2, { origin: 'automation' });
  });
});
