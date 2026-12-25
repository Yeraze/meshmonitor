/**
 * #6942: a directly connected source stores the MAC from NodeInfo, from the mesh
 * and from the device's NodeDB sync, and never writes six zero bytes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockUpsertNodeAsync = vi.fn().mockResolvedValue(undefined);
const mockGetNode = vi.fn().mockResolvedValue(null);

vi.mock('../services/database.js', () => ({
  default: {
    upsertNodeAsync: mockUpsertNodeAsync,
    nodes: { getNode: mockGetNode, upsertNode: vi.fn(), getAllNodes: vi.fn().mockResolvedValue([]) },
    telemetry: { insertTelemetry: vi.fn().mockResolvedValue(undefined) },
    messages: { getDirectMessages: vi.fn().mockResolvedValue([]), getMessage: vi.fn().mockResolvedValue(null) },
  },
}));

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Loaded once while the file is collected, not inside a hook. A dynamic import in
// `beforeEach` charged the manager's module load (~2 s idle, 10 s+ on a busy
// host) to the first test's hook budget; collection has no such budget.
const managerModule = await import('./meshtasticManager.js');

const MAC = Uint8Array.from([0xaa, 0xbb, 0xcc, 0x0d, 0x0e, 0xff]);
const ZERO = new Uint8Array(6);

describe('MeshtasticManager macaddr (#6942)', () => {
  let manager: any;
  const user = (macaddr?: Uint8Array) => ({ id: '!44444444', longName: 'Node', shortName: 'N', hwModel: 9, role: 0, macaddr });
  const stored = () => mockUpsertNodeAsync.mock.calls.map((c) => c[0]).filter((n) => n.longName === 'Node');

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetNode.mockResolvedValue(null);
    manager = managerModule.fallbackManager;
    vi.spyOn(manager, 'trackPKIEncryption').mockResolvedValue(undefined);
  });

  const paths: Array<[string, (mac?: Uint8Array) => Promise<void>]> = [
    ['mesh NodeInfo', (mac) => manager.processNodeInfoMessageProtobuf({ from: 0x44444444, id: 1, rxTime: Math.floor(Date.now() / 1000) }, user(mac))],
    ['device NodeDB sync', (mac) => manager.processNodeInfoProtobuf({ num: 0x44444444, user: user(mac) })],
  ];

  it.each(paths)('%s stores the MAC as hex', async (_name, run) => {
    await run(MAC);
    expect(stored()).toHaveLength(1);
    expect(stored()[0].macaddr).toBe('aabbcc0d0eff');
  });

  it.each(paths)('%s leaves a zero or missing MAC out', async (_name, run) => {
    await run(ZERO);
    await run(undefined);
    expect(stored()).toHaveLength(2);
    for (const row of stored()) expect(row).not.toHaveProperty('macaddr');
  });
});
