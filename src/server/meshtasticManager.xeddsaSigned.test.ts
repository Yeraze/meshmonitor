/**
 * #6950: a verified XEdDSA signature is stored on the sender's node row, from a
 * received packet and from the radio's NodeDB, and never from a flag that some
 * other client only claims.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockUpsert = vi.fn().mockResolvedValue(undefined);

vi.mock('../services/database.js', () => ({
  default: {
    upsertNodeAsync: mockUpsert,
    nodes: { getNode: vi.fn().mockResolvedValue(null), updateNodeMessageHops: vi.fn().mockResolvedValue(undefined), upsertNode: vi.fn(), getAllNodes: vi.fn().mockResolvedValue([]) },
    telemetry: { insertTelemetry: vi.fn().mockResolvedValue(undefined), getTelemetryByNode: vi.fn().mockResolvedValue([]) },
    messages: { getDirectMessages: vi.fn().mockResolvedValue([]), getMessage: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn() },
}));
vi.mock('./services/packetLogService.js', () => ({
  default: { isEnabled: vi.fn().mockResolvedValue(false), logPacket: vi.fn() },
}));
vi.mock('./services/transportTrafficService.js', () => ({
  transportTrafficService: { recordRx: vi.fn() },
}));

const managerModule = await import('./meshtasticManager.js');
const protoModule = await import('./meshtasticProtobufService.js');

const FROM = 0x11111111;

describe('MeshtasticManager signed packets (#6950)', () => {
  let manager: any;
  const now = () => Math.floor(Date.now() / 1000);

  beforeEach(() => {
    vi.clearAllMocks();
    manager = managerModule.fallbackManager;
    vi.spyOn(manager, 'trackPKIEncryption').mockResolvedValue(undefined);
    vi.spyOn(manager, 'maybeRecordHeardReflood').mockResolvedValue(undefined);
    vi.spyOn(manager, 'processTelemetryMessageProtobuf').mockResolvedValue(undefined);
    vi.spyOn(protoModule.default, 'processPayload').mockImplementation(() => ({}) as any);
    manager.localNodeInfo = { nodeNum: 0xaaaaaaaa, nodeId: '!aaaaaaaa', longName: 'Local', shortName: 'LOCL' };
  });
  afterEach(() => vi.restoreAllMocks());

  const receive = async (packet: Record<string, unknown>, context?: Record<string, unknown>) => {
    await manager.processMeshPacket({
      from: FROM, to: 0xffffffff, id: 77, channel: 0, rxTime: now(), rxSnr: 5, hopStart: 3, hopLimit: 3, transportMechanism: 1,
      decoded: { portnum: 67, payload: new Uint8Array([1]) }, ...packet,
    }, context);
    const rows = mockUpsert.mock.calls.map((c) => c[0]).filter((n) => n.nodeNum === FROM);
    expect(rows.length).toBeGreaterThan(0);
    return rows[0];
  };

  it('stamps the sender of a verified packet', async () => {
    const row = await receive({ xeddsaSigned: true });
    expect(row.hasXeddsaSigned).toBe(true);
    expect(Math.abs(row.lastSignedAt - now())).toBeLessThan(5);
  });

  it('leaves both fields out for an unsigned packet, so the stored ones stay', async () => {
    const row = await receive({});
    expect(row).not.toHaveProperty('hasXeddsaSigned');
    expect(row).not.toHaveProperty('lastSignedAt');
  });

  it.each([{ fromMqttProxy: true }, { virtualNodeRequestId: 9 }])('ignores a claimed flag (%j)', async (context) => {
    expect(await receive({ xeddsaSigned: true }, context)).not.toHaveProperty('hasXeddsaSigned');
  });

  it('takes the flag, without a time, from the radio NodeDB', async () => {
    await manager.processNodeInfoProtobuf({ num: FROM, hasXeddsaSigned: true });
    await manager.processNodeInfoProtobuf({ num: FROM, hasXeddsaSigned: false });
    const rows = mockUpsert.mock.calls.map((c) => c[0]).filter((n) => n.nodeNum === FROM);
    expect(rows[0].hasXeddsaSigned).toBe(true);
    expect(rows[0]).not.toHaveProperty('lastSignedAt');
    expect(rows[1]).not.toHaveProperty('hasXeddsaSigned');
  });
});
