/**
 * #6680: a channel message that is one MCOimg picture goes out as group data
 * (CMD_SEND_CHANNEL_DATA) when the companion has the command (code >= 11),
 * as MeshCore One does. Everything else keeps the text path.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType, MeshCoreMessage } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { decodeMcoChannelDatagram, MCO_ADVANCED_DATA_TYPE } from '../utils/mcoImage/channelDatagram.js';
import { base91Encode } from '../utils/mcoImage/base91.js';

const SELF_KEY = 'aa'.repeat(32);
const SELF_NAME = 'Base';
const IM3 = 'im3:2nTxb8bL@u#f!+~Xv(}LpQrfRJ+tBMPKr*JTvu0t6EbJbeD"%qhto7o)L(:>=5Mf%u}"[7EE%MACq%H"EA';

// 145-byte body: about 183 chars as text (over the channel cap), 155 bytes as group data.
const BIG_PIC = `im4:${base91Encode(Uint8Array.from({ length: 145 }, (_, i) => (i * 37 + 11) & 0xff))}`;

function makeManager(firmwareVer: number | undefined, deviceQueryVer?: number) {
  const m = new MeshCoreManager('test-source');
  (m as any).deviceType = MeshCoreDeviceType.COMPANION;
  (m as any).connected = true;
  (m as any).localNode = { publicKey: SELF_KEY, name: SELF_NAME, firmwareVer };
  const bridge = vi.fn(async (cmd: string) => {
    if (cmd === 'device_query') {
      return { success: true, data: deviceQueryVer === undefined ? {} : { 'fw ver': deviceQueryVer } };
    }
    return { success: true, data: {} };
  });
  (m as any).sendBridgeCommand = bridge;
  const autoResend = vi.spyOn(m as any, 'maybeArmAutoResend').mockResolvedValue(undefined);
  const emitted: MeshCoreMessage[] = [];
  m.on('message', (msg: MeshCoreMessage) => emitted.push(msg));
  const insertMessage = vi.spyOn(databaseService.meshcore, 'insertMessage').mockResolvedValue(undefined as any);
  vi.spyOn(databaseService.channels, 'getChannelById').mockResolvedValue(null as any);
  vi.spyOn(databaseService.settings, 'getSettingForSource').mockResolvedValue(null as any);
  return { manager: m, bridge, emitted, insertMessage, autoResend };
}

const sendCalls = (bridge: ReturnType<typeof vi.fn>) =>
  bridge.mock.calls.filter(([cmd]) => cmd === 'send_message' || cmd === 'send_channel_data');

describe('MeshCoreManager channel picture as group data (#6680)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('sends a channel picture as CMD_SEND_CHANNEL_DATA on code 11 and stores it as our message', async () => {
    const { manager, bridge, emitted, insertMessage, autoResend } = makeManager(11);
    const res = await (manager as any).performScopedSend(IM3, undefined, 2);
    expect(res.ok).toBe(true);

    const calls = sendCalls(bridge);
    expect(calls).toHaveLength(1);
    const [cmd, params] = calls[0] as [string, any];
    expect(cmd).toBe('send_channel_data');
    expect(params.channel_idx).toBe(2);
    expect(params.data_type).toBe(MCO_ADVANCED_DATA_TYPE);
    const payload = Uint8Array.from(Buffer.from(params.payload_hex, 'hex'));
    expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, payload)).toEqual({ senderName: SELF_NAME, text: IM3 });

    // Our own outgoing row carries the picture text, so the chat draws it.
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ text: IM3, toPublicKey: 'channel-2', fromName: SELF_NAME });
    // No wire timestamp, so no MC1 reaction hash. The echo is tracked by the
    // datagram bytes and Auto Resend is armed (#6698).
    expect(emitted[0].senderTimestamp).toBeUndefined();
    expect(insertMessage).toHaveBeenCalledWith(expect.objectContaining({ text: IM3 }), 'test-source');
    const pending = [...(manager as any).pendingChannelSends.values()];
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ channelIdx: 2, datagramHex: params.payload_hex });
    expect(autoResend).toHaveBeenCalledWith(emitted[0].id, 'channel-2');
  });

  it('falls back to im3 channel text on a radio older than code 11', async () => {
    const { manager, bridge, emitted } = makeManager(10);
    await (manager as any).performScopedSend(IM3, undefined, 0);
    const calls = sendCalls(bridge);
    expect(calls.map(c => c[0])).toEqual(['send_message']);
    expect((calls[0][1] as any).text).toBe(IM3);
    expect(emitted[0].text).toBe(IM3);
    expect(typeof emitted[0].senderTimestamp).toBe('number');
  });

  it('reads the companion code once when the poller has not stamped it', async () => {
    const { manager, bridge } = makeManager(undefined, 12);
    await (manager as any).performScopedSend(IM3, undefined, 0);
    expect(bridge.mock.calls.some(([cmd]) => cmd === 'device_query')).toBe(true);
    expect(sendCalls(bridge).map(c => c[0])).toEqual(['send_channel_data']);
  });

  it('keeps text when the code stays unknown', async () => {
    const { manager, bridge } = makeManager(undefined, undefined);
    await (manager as any).performScopedSend(IM3, undefined, 0);
    expect(sendCalls(bridge).map(c => c[0])).toEqual(['send_message']);
  });

  it('always sends a picture DM as im3 text', async () => {
    const { manager, bridge } = makeManager(14);
    await (manager as any).performScopedSend(IM3, 'bb'.repeat(32));
    const calls = sendCalls(bridge);
    expect(calls.map(c => c[0])).toEqual(['send_message']);
    expect((calls[0][1] as any).text).toBe(IM3);
  });

  it('sends ordinary channel text as text on a new radio', async () => {
    const { manager, bridge } = makeManager(14);
    await (manager as any).performScopedSend('hello', undefined, 0);
    expect(sendCalls(bridge).map(c => c[0])).toEqual(['send_message']);
  });

  it('sends a picture too long for channel text as group data on code 11', async () => {
    const { manager, bridge } = makeManager(11);
    const res = await (manager as any).performScopedSend(BIG_PIC, undefined, 0);
    expect(res.ok).toBe(true);
    expect(sendCalls(bridge).map(c => c[0])).toEqual(['send_channel_data']);
  });

  it('refuses, rather than sends cut-off text, a datagram-only picture on an old radio', async () => {
    const { manager, bridge, emitted } = makeManager(10);
    const res = await (manager as any).performScopedSend(BIG_PIC, undefined, 0);
    expect(res.ok).toBe(false);
    expect(sendCalls(bridge)).toHaveLength(0);
    expect(emitted).toHaveLength(0);
  });

  it('reports supportsChannelData from the shared predicate', async () => {
    expect(await makeManager(11).manager.supportsChannelData()).toBe(true);
    expect(await makeManager(10).manager.supportsChannelData()).toBe(false);
    expect(await makeManager(undefined, 12).manager.supportsChannelData()).toBe(true);
  });

  it('reports a failed datagram send as not sent and stores nothing', async () => {
    const { manager, bridge, emitted } = makeManager(11);
    bridge.mockImplementation(async (cmd: string) =>
      cmd === 'send_channel_data' ? { success: false, error: 'Device rejected channel data send' } : { success: true, data: {} },
    );
    const res = await (manager as any).performScopedSend(IM3, undefined, 0);
    expect(res.ok).toBe(false);
    expect(emitted).toHaveLength(0);
  });
});
