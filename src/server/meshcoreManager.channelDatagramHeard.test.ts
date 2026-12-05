/**
 * #6698: a channel picture sent as group data (#6680) gets heard-by and can be
 * resent. Its echo is a GRP_DATA (0x06) packet, matched by the datagram bytes;
 * a resend goes out as the same datagram, never as channel text.
 *
 * Runs against the real `:memory:` SQLite singleton like the #5512 resend
 * suite; only the radio, the channel lookup and settings are stubbed.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { encodeGroupDataPayload, encodeGroupTextPayload } from './utils/meshcoreGroupEcho.js';
import { isMeshCoreResendError } from './errors/meshcoreResendError.js';
import { encodeMcoChannelDatagram, MCO_ADVANCED_DATA_TYPE } from '../utils/mcoImage/channelDatagram.js';

interface BridgeCall { cmd: string; params: Record<string, unknown>; }

const SELF_KEY = 'a'.repeat(64);
const SELF_NAME = 'MyNode';
const CHANNEL = 1;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const IM3 = 'im3:2nTxb8bL@u#f!+~Xv(}LpQrfRJ+tBMPKr*JTvu0t6EbJbeD"%qhto7o)L(:>=5Mf%u}"[7EE%MACq%H"EA';

const SECRET = new Uint8Array(16).map((_, i) => (i * 11 + 3) & 0xff);
const SECRET_B64 = Buffer.from(SECRET).toString('base64');
const DATAGRAM = encodeMcoChannelDatagram(IM3, SELF_NAME)!;
const DATAGRAM_HEX = Buffer.from(DATAGRAM).toString('hex');

let sourceCounter = 0;

function makeManager(sourceId: string): { manager: MeshCoreManager; calls: BridgeCall[] } {
  const m = new MeshCoreManager(sourceId);
  (m as any).deviceType = MeshCoreDeviceType.COMPANION;
  (m as any).connected = true;
  (m as any).localNode = { publicKey: SELF_KEY, name: SELF_NAME, firmwareVer: 11 };
  const calls: BridgeCall[] = [];
  (m as any).sendBridgeCommand = async (cmd: string, params: Record<string, unknown>) => {
    calls.push({ cmd, params });
    return { id: '1', success: true, data: {} };
  };
  return { manager: m, calls };
}

const radioSends = (calls: BridgeCall[]) =>
  calls.filter(c => c.cmd === 'send_message' || c.cmd === 'send_channel_data');

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
}

/** An OTA frame (FLOOD + payload type) carrying `payloadHex` over `hops`. */
function ota(payloadType: number, payloadHex: string, hops: string[]): Record<string, unknown> {
  const header = 0x01 | (payloadType << 2);
  const bytes = [header, hops.length & 0x3f, ...hops.map(h => parseInt(h, 16) & 0xff)];
  return {
    payload_type: payloadType,
    path_hops: hops,
    snr: 5,
    raw_hex: Buffer.concat([Buffer.from(bytes), Buffer.from(payloadHex, 'hex')]).toString('hex'),
  };
}

const dataEcho = (data: Uint8Array, hops: string[], secret = SECRET) =>
  ota(0x06, encodeGroupDataPayload(secret, MCO_ADVANCED_DATA_TYPE, data), hops);

describe('MeshCoreManager.findEchoMatch for group data (#6698)', () => {
  const WINDOW = 30_000;
  const now = 1_000_000;
  const opts = { selfName: SELF_NAME, resolveChannelSecret: (idx: number) => (idx === CHANNEL ? SECRET : null) };

  it('matches a GRP_DATA echo to the pending datagram send', () => {
    const pending = new Map([
      ['pic', { channelIdx: CHANNEL, sentAt: now - 1_000, text: IM3, datagramHex: DATAGRAM_HEX }],
    ]);
    const match = MeshCoreManager.findEchoMatch(dataEcho(DATAGRAM, ['a3', '7f']), pending, now, WINDOW, opts);
    expect(match?.messageId).toBe('pic');
    expect(match?.pathHops).toEqual(['a3', '7f']);
    expect(match?.lastHop).toBe('7f');
  });

  it('rejects GRP_DATA with other bytes, another channel key, or another data type', () => {
    const pending = new Map([
      ['pic', { channelIdx: CHANNEL, sentAt: now - 1_000, text: IM3, datagramHex: DATAGRAM_HEX }],
    ]);
    const other = encodeMcoChannelDatagram(IM3, 'SomeoneElse')!;
    expect(MeshCoreManager.findEchoMatch(dataEcho(other, ['a3']), pending, now, WINDOW, opts)).toBeNull();
    const wrongKey = new Uint8Array(16).fill(9);
    expect(MeshCoreManager.findEchoMatch(dataEcho(DATAGRAM, ['a3'], wrongKey), pending, now, WINDOW, opts)).toBeNull();
    const wrongType = ota(0x06, encodeGroupDataPayload(SECRET, 0x0001, DATAGRAM), ['a3']);
    expect(MeshCoreManager.findEchoMatch(wrongType, pending, now, WINDOW, opts)).toBeNull();
  });

  it('never matches a GRP_DATA echo to a text send, nor a GRP_TXT echo to a datagram send', () => {
    const textPending = new Map([['txt', { channelIdx: CHANNEL, sentAt: now - 1_000, text: IM3 }]]);
    expect(MeshCoreManager.findEchoMatch(dataEcho(DATAGRAM, ['a3']), textPending, now, WINDOW, opts)).toBeNull();

    const picPending = new Map([
      ['pic', { channelIdx: CHANNEL, sentAt: now - 1_000, text: IM3, datagramHex: DATAGRAM_HEX }],
    ]);
    const txtEcho = ota(0x05, encodeGroupTextPayload(SECRET, SELF_NAME, IM3, 1_700_000_000), ['a3']);
    expect(MeshCoreManager.findEchoMatch(txtEcho, picPending, now, WINDOW, opts)).toBeNull();
  });

  it('still matches a GRP_TXT echo to a text send', () => {
    const pending = new Map([['txt', { channelIdx: CHANNEL, sentAt: now - 1_000, text: 'hello' }]]);
    const txtEcho = ota(0x05, encodeGroupTextPayload(SECRET, SELF_NAME, 'hello', 1_700_000_000), ['a3']);
    expect(MeshCoreManager.findEchoMatch(txtEcho, pending, now, WINDOW, opts)?.messageId).toBe('txt');
  });
});

describe('MeshCoreManager picture sent as group data: heard-by and resend (#6698)', () => {
  let sourceId: string;

  beforeAll(async () => {
    await databaseService.waitForReady();
  });

  beforeEach(() => {
    sourceId = `datagram-src-${++sourceCounter}`;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    vi.spyOn(databaseService, 'channels', 'get').mockReturnValue({
      getChannelById: vi.fn(async (idx: number) => (idx === CHANNEL ? { id: CHANNEL, psk: SECRET_B64 } : null)),
    } as any);
    vi.spyOn(databaseService, 'settings', 'get').mockReturnValue({
      getSettingForSource: vi.fn(async () => null),
      setSourceSetting: vi.fn(async () => {}),
      getSettingAsBoolean: vi.fn(async (_key: string, def: boolean) => def),
    } as any);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function sendPicture(m: MeshCoreManager): Promise<string> {
    await m.sendMessage(IM3, undefined, CHANNEL);
    await settle();
    const msgs = (m as any).messages as Array<{ id: string }>;
    return msgs[msgs.length - 1].id;
  }

  it('records repeaters heard relaying the GRP_DATA echo', async () => {
    const { manager, calls } = makeManager(sourceId);
    const id = await sendPicture(manager);
    expect(radioSends(calls).map(c => c.cmd)).toEqual(['send_channel_data']);

    await (manager as any).correlateChannelEcho(dataEcho(DATAGRAM, ['7f']));
    const heard = await databaseService.meshcore.getHeardRepeatersForMessage(id, sourceId);
    expect(heard.map(h => h.repeaterHash)).toEqual(['7f']);
  });

  it('resends an unheard picture as the same group datagram, under the shared limits', async () => {
    const { manager, calls } = makeManager(sourceId);
    const id = await sendPicture(manager);

    // Shared 30 s cooldown still applies.
    vi.setSystemTime(T0 + 10_000);
    await expect(manager.resendChannelMessage(id)).rejects.toSatisfy(
      (e: unknown) => isMeshCoreResendError(e) && (e as any).code === 'RESEND_COOLDOWN',
    );

    vi.setSystemTime(T0 + 31_000);
    const res = await manager.resendChannelMessage(id);
    expect(res.resendCount).toBe(1);

    const sent = radioSends(calls);
    expect(sent.map(c => c.cmd)).toEqual(['send_channel_data', 'send_channel_data']);
    expect(sent[1].params).toEqual(sent[0].params);
    expect(sent[1].params.payload_hex).toBe(DATAGRAM_HEX);

    // The resend's echo credits the original row.
    await (manager as any).correlateChannelEcho(dataEcho(DATAGRAM, ['a3']));
    const heard = await databaseService.meshcore.getHeardRepeatersForMessage(id, sourceId);
    expect(heard.map(h => h.repeaterHash)).toEqual(['a3']);
  });

  it('refuses to resend a picture a repeater already relayed', async () => {
    const { manager, calls } = makeManager(sourceId);
    const id = await sendPicture(manager);
    await (manager as any).correlateChannelEcho(dataEcho(DATAGRAM, ['7f']));
    vi.setSystemTime(T0 + 31_000);
    await expect(manager.resendChannelMessage(id)).rejects.toSatisfy(
      (e: unknown) => isMeshCoreResendError(e) && (e as any).code === 'ALREADY_HEARD',
    );
    expect(radioSends(calls)).toHaveLength(1);
  });
});
