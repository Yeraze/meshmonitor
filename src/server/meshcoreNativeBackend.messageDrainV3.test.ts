/**
 * Tests for MeshCore companion v3 message frames (ContactMsgRecvV3 = 16,
 * ChannelMsgRecvV3 = 17) and bounded, leak-free message draining.
 *
 * Reproduces the shared-proxy deadlock where another client (e.g. meshcore_py
 * / mccli) sends DeviceQuery(>=3), flipping the companion radio globally to v3
 * frames that `@liamcottle/meshcore.js` drops as unhandled — previously leaving
 * `syncNextMessage()` unresolved and `drainInFlight` stuck true forever.
 *
 * Includes integration tests against the REAL `@liamcottle/meshcore.js`
 * `Connection` (and its custom async `setTimeout(0)` `events.js` emitter) so
 * listener teardown (`on`/`off` vs broken `once`/`off`) and coalesced-burst
 * frame ordering are verified against real library behavior, not Node's
 * synchronous EventEmitter.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
// @ts-expect-error — upstream meshcore.js ships untyped ESM
import { Connection as RealMeshCoreConnection, Constants as RealConstants, Packet as RealPacket } from '@liamcottle/meshcore.js';
import {
  MeshCoreNativeBackend,
  __setMeshCoreModule,
  MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS,
  parseChannelMsgRecvV3Frame,
  parseContactMsgRecvV3Frame,
  splitSignedPlainPayload,
} from './meshcoreNativeBackend.js';

const BaseResponseCodes = {
  Ok: 0,
  Err: 1,
  ContactsStart: 2,
  Contact: 3,
  EndOfContacts: 4,
  SelfInfo: 5,
  Sent: 6,
  ContactMsgRecv: 7,
  ChannelMsgRecv: 8,
  CurrTime: 9,
  NoMoreMessages: 10,
  Stats: 24,
  ChannelDataRecv: 27,
};

const PushCodes = {
  Advert: 0x80,
  PathUpdated: 0x81,
  MsgWaiting: 0x83,
  LogRxData: 0x88,
  NewAdvert: 0x8a,
};

const TxtTypes = { Plain: 0, CliData: 1, SignedPlain: 2 };

function encodeU32LE(value: number): number[] {
  const v = value >>> 0;
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

function buildChannelMsgV3Frame(opts: {
  snrRaw: number;
  channelIdx: number;
  pathLen: number;
  txtType?: number;
  senderTimestamp: number;
  text: string;
}): Uint8Array {
  const textBytes = new TextEncoder().encode(opts.text);
  return Uint8Array.from([
    17,
    opts.snrRaw & 0xff,
    0,
    0,
    opts.channelIdx & 0xff,
    opts.pathLen & 0xff,
    (opts.txtType ?? 0) & 0xff,
    ...encodeU32LE(opts.senderTimestamp),
    ...textBytes,
  ]);
}

function buildContactMsgV3Frame(opts: {
  snrRaw: number;
  pubKeyPrefix: number[];
  pathLen: number;
  txtType: number;
  senderTimestamp: number;
  payload: Uint8Array | string;
}): Uint8Array {
  const body =
    typeof opts.payload === 'string' ? new TextEncoder().encode(opts.payload) : opts.payload;
  return Uint8Array.from([
    16,
    opts.snrRaw & 0xff,
    0,
    0,
    ...opts.pubKeyPrefix.slice(0, 6),
    opts.pathLen & 0xff,
    opts.txtType & 0xff,
    ...encodeU32LE(opts.senderTimestamp),
    ...body,
  ]);
}

function buildContactMsgV1Frame(opts: {
  pubKeyPrefix: number[];
  pathLen: number;
  txtType: number;
  senderTimestamp: number;
  payload: Uint8Array | string;
}): Uint8Array {
  const body =
    typeof opts.payload === 'string' ? new TextEncoder().encode(opts.payload) : opts.payload;
  return Uint8Array.from([
    7,
    ...opts.pubKeyPrefix.slice(0, 6),
    opts.pathLen & 0xff,
    opts.txtType & 0xff,
    ...encodeU32LE(opts.senderTimestamp),
    ...body,
  ]);
}

function buildSelfInfoFrame(): Uint8Array {
  // [5][type=1][txPower=18][maxTxPower=22][pubKey x32][lat i32le][lon i32le]
  // [reserved x3][manualAdd=1][freq u32le][bw u32le][sf=7][cr=5][name]
  const buf = new Uint8Array(1 + 1 + 1 + 1 + 32 + 4 + 4 + 3 + 1 + 4 + 4 + 1 + 1 + 12);
  let o = 0;
  buf[o++] = RealConstants.ResponseCodes.SelfInfo;
  buf[o++] = 1; // Chat
  buf[o++] = 18;
  buf[o++] = 22;
  buf.fill(0x11, o, o + 32);
  o += 32;
  const view = new DataView(buf.buffer);
  view.setInt32(o, 37_430_000, true); o += 4;
  view.setInt32(o, -122_140_000, true); o += 4;
  o += 3; // reserved
  buf[o++] = 1; // manualAddContacts
  view.setUint32(o, 910525, true); o += 4;
  view.setUint32(o, 62500, true); o += 4;
  buf[o++] = 7; // sf
  buf[o++] = 5; // cr
  buf.set(new TextEncoder().encode('Polaris-Base'), o);
  return buf;
}

function buildDeviceInfoFrame(fwVer: number = 14): Uint8Array {
  const buf = new Uint8Array(1 + 1 + 1 + 1 + 4 + 12 + 40 + 20);
  buf[0] = RealConstants.ResponseCodes.DeviceInfo;
  buf[1] = fwVer;
  buf[2] = 175; // maxContacts/2 = 350
  buf[3] = 40; // maxChannels
  return buf;
}

function buildChannelDataRecvFrame(opts: {
  snrRaw: number;
  channelIdx: number;
  pathLen: number;
  dataType: number;
  data: Uint8Array;
}): Uint8Array {
  // Firmware RESP_CODE_CHANNEL_DATA_RECV (27 / 0x1B):
  // [27][snr i8][res x2][channelIdx u8][pathLen u8][dataType u16le][dataLen u8][data...]
  return Uint8Array.from([
    27,
    opts.snrRaw & 0xff,
    0,
    0,
    opts.channelIdx & 0xff,
    opts.pathLen & 0xff,
    opts.dataType & 0xff,
    (opts.dataType >>> 8) & 0xff,
    opts.data.length & 0xff,
    ...opts.data,
  ]);
}

/**
 * Real `@liamcottle/meshcore.js` Connection subclass backed by an in-memory
 * script. Uses the real `events.js` async `setTimeout(0)` EventEmitter and
 * real `Connection.prototype.onFrameReceived` / `BufferReader` / `Constants`.
 */
class InMemoryRealConnection extends RealMeshCoreConnection {
  public syncCommandCount = 0;
  public syncScript: Array<() => void> = [];
  public sentFrames: Uint8Array[] = [];

  async connect() {
    this.onConnected();
  }

  async close() {
    // Explicit close without emitting 'disconnected'
  }

  async sendToRadioFrame(bytes: Uint8Array) {
    this.sentFrames.push(Uint8Array.from(bytes));
    const cmd = bytes[0];
    if (cmd === RealConstants.CommandCodes.AppStart) {
      this.onFrameReceived(Array.from(buildSelfInfoFrame()));
    } else if (cmd === RealConstants.CommandCodes.DeviceQuery) {
      this.onFrameReceived(Array.from(buildDeviceInfoFrame(14)));
    } else if (cmd === RealConstants.CommandCodes.SyncNextMessage) {
      this.syncCommandCount++;
      const step = this.syncScript.shift();
      if (step) {
        step();
      }
    }
  }

  listenerCountFor(event: string | number): number {
    return (this.eventListenersMap.get(event) ?? []).length;
  }
}

/**
 * Lightweight mock connection for testing scenarios that need custom
 * `Constants`, handshake failure injection, or sync-send error injection.
 */
class WireMockConnection extends EventEmitter {
  public unhandledFrames: Array<ArrayLike<number>> = [];
  public syncCommandCount = 0;
  public syncScript: Array<() => void> = [];
  public nativeV3 = false;
  public failSelfInfo = false;
  public onConnectHook: (() => void) | null = null;
  public onSyncSendError: (() => unknown) | null = null;

  async connect() {
    this.onConnectHook?.();
  }

  async close() {
    // Close without emitting 'disconnected'
  }

  async getSelfInfo() {
    if (this.failSelfInfo) {
      throw new Error('SelfInfo handshake timeout');
    }
    return {
      type: 1,
      txPower: 18,
      maxTxPower: 22,
      publicKey: new Uint8Array(32).fill(0x11),
      advLat: 37_430_000,
      advLon: -122_140_000,
      manualAddContacts: 1,
      radioFreq: 910525,
      radioBw: 62500,
      radioSf: 7,
      radioCr: 5,
      name: 'Polaris-Base',
    };
  }

  async deviceQuery() {
    return { firmwareVer: 14 };
  }

  sendCommandSyncNextMessage(): Promise<void> {
    this.syncCommandCount++;
    if (this.onSyncSendError) {
      return this.onSyncSendError() as Promise<void>;
    }
    const step = this.syncScript.shift();
    if (step) {
      queueMicrotask(step);
    }
    return Promise.resolve();
  }

  onFrameReceived(frame: ArrayLike<number>) {
    this.emit('rx', frame);
    const bytes = frame instanceof Uint8Array ? frame : Uint8Array.from(frame);
    const code = bytes[0];
    if (code === BaseResponseCodes.NoMoreMessages) {
      this.emit(BaseResponseCodes.NoMoreMessages, {});
    } else if (code === BaseResponseCodes.ChannelMsgRecv) {
      const ts = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
      this.emit(BaseResponseCodes.ChannelMsgRecv, {
        channelIdx: bytes[1],
        pathLen: bytes[2],
        txtType: bytes[3],
        senderTimestamp: ts,
        text: new TextDecoder().decode(bytes.subarray(8)),
      });
    } else if (code === BaseResponseCodes.ContactMsgRecv) {
      const ts = (bytes[9] | (bytes[10] << 8) | (bytes[11] << 16) | (bytes[12] << 24)) >>> 0;
      this.emit(BaseResponseCodes.ContactMsgRecv, {
        pubKeyPrefix: bytes.slice(1, 7),
        pathLen: bytes[7],
        txtType: bytes[8],
        senderTimestamp: ts,
        text: new TextDecoder().decode(bytes.subarray(13)),
      });
    } else if (code === BaseResponseCodes.ChannelDataRecv) {
      const snr = ((bytes[1] << 24) >> 24) / 4;
      const dataType = bytes[6] | (bytes[7] << 8);
      const dataLen = bytes[8];
      this.emit(BaseResponseCodes.ChannelDataRecv, {
        snr,
        channelIdx: bytes[4],
        pathLen: bytes[5],
        dataType,
        dataLen,
        data: bytes.slice(9, 9 + dataLen),
      });
    } else if (this.nativeV3 && code === 16) {
      const decoded = parseContactMsgRecvV3Frame(bytes);
      if (decoded) this.emit(16, decoded);
    } else if (this.nativeV3 && code === 17) {
      const decoded = parseChannelMsgRecvV3Frame(bytes);
      if (decoded) this.emit(17, decoded);
    } else {
      this.unhandledFrames.push(frame);
    }
  }
}

const lastConnRef: { current: WireMockConnection | null } = { current: null };
const lastRealConnRef: { current: InMemoryRealConnection | null } = { current: null };

function installMock(opts?: {
  includeNativeV3Codes?: boolean;
  includeNativeV3Handlers?: boolean;
  includeUpstream114V3Handlers?: boolean;
  omitChannelDataRecvCode?: boolean;
  nextConnSetup?: (conn: WireMockConnection) => void;
}) {
  const responseCodes: Record<string, number> = { ...BaseResponseCodes };
  if (opts?.omitChannelDataRecvCode) {
    delete responseCodes.ChannelDataRecv;
  }
  if (opts?.includeNativeV3Codes) {
    responseCodes.ContactMsgRecvV3 = 16;
    responseCodes.ChannelMsgRecvV3 = 17;
  }
  class TrackedWireMockConnection extends WireMockConnection {
    onContactMsgRecvV3Response?: () => void;
    onChannelMsgRecvV3Response?: () => void;
    onContactMsgRecvResponse?: (br: unknown, isV3: boolean) => void;
    onChannelMsgRecvResponse?: (br: unknown, isV3: boolean) => void;
    public upstream114DelegatedCount = 0;
    constructor() {
      super();
      this.nativeV3 = Boolean(
        opts?.includeNativeV3Codes && (opts?.includeNativeV3Handlers || opts?.includeUpstream114V3Handlers),
      );
      if (opts?.includeNativeV3Handlers) {
        this.onContactMsgRecvV3Response = () => {};
        this.onChannelMsgRecvV3Response = () => {};
      }
      if (opts?.includeUpstream114V3Handlers) {
        // Mirrors upstream liamcottle/meshcore.js v1.14.0 (commit d7d6721):
        // 2-arg onContactMsgRecvResponse(bufferReader, isV3) emitting code 7/8 with `snr`.
        this.onContactMsgRecvResponse = (_br: unknown, _isV3: boolean) => {};
        this.onChannelMsgRecvResponse = (_br: unknown, _isV3: boolean) => {};
      }
      opts?.nextConnSetup?.(this);
      lastConnRef.current = this;
    }

    override onFrameReceived(frame: ArrayLike<number>) {
      if (opts?.includeUpstream114V3Handlers) {
        const bytes = frame instanceof Uint8Array ? frame : Uint8Array.from(frame);
        if (bytes[0] === 16 || bytes[0] === 17) {
          this.emit('rx', frame);
          this.upstream114DelegatedCount++;
          if (bytes[0] === 16) {
            const decoded = parseContactMsgRecvV3Frame(bytes);
            if (decoded) this.emit(BaseResponseCodes.ContactMsgRecv, decoded);
          } else {
            const decoded = parseChannelMsgRecvV3Frame(bytes);
            if (decoded) this.emit(BaseResponseCodes.ChannelMsgRecv, decoded);
          }
          return;
        }
      }
      super.onFrameReceived(frame);
    }
  }
  __setMeshCoreModule({
    NodeJSSerialConnection: TrackedWireMockConnection as any,
    TCPConnection: TrackedWireMockConnection as any,
    Constants: {
      ResponseCodes: responseCodes,
      PushCodes,
      CommandCodes: {},
      StatsTypes: { Core: 0, Radio: 1, Packets: 2 },
      SelfAdvertTypes: { ZeroHop: 0, Flood: 1 },
      BinaryRequestTypes: { GetTelemetryData: 0x03 },
      AdvType: { None: 0, Chat: 1, Repeater: 2, Room: 3 },
      TxtTypes,
    },
    Packet: RealPacket as any,
  });
}

function installRealMeshCoreMock() {
  class TrackedRealConnection extends InMemoryRealConnection {
    constructor() {
      super();
      lastRealConnRef.current = this;
    }
  }
  __setMeshCoreModule({
    NodeJSSerialConnection: TrackedRealConnection as any,
    TCPConnection: TrackedRealConnection as any,
    Constants: RealConstants as any,
    Packet: RealPacket as any,
  });
}

describe('V3 message frame parsers', () => {
  it('parses ChannelMsgRecvV3 from Uint8Array and plain number[], including boundary SNR, channelIdx >= 128, packed pathLen, and empty text', () => {
    const frame = buildChannelMsgV3Frame({
      snrRaw: 48, // +12.0 dB
      channelIdx: 6,
      pathLen: 10,
      txtType: 0,
      senderTimestamp: 1798842601,
      text: 'Anon_404*: 🚧 ROAD CLOSURE',
    });

    expect(parseChannelMsgRecvV3Frame(frame)).toEqual({
      snr: 12,
      channelIdx: 6,
      pathLen: 10,
      txtType: 0,
      senderTimestamp: 1798842601,
      text: 'Anon_404*: 🚧 ROAD CLOSURE',
    });

    // Plain number[] with extreme negative SNR (-128 -> -32 dB), high-bit channelIdx & timestamp, 2-byte packed pathLen (0x42).
    const minSnr = Array.from(
      buildChannelMsgV3Frame({
        snrRaw: -128,
        channelIdx: 200,
        pathLen: 0x42,
        txtType: 0,
        senderTimestamp: 0x80000005,
        text: '',
      }),
    );
    expect(minSnr).toHaveLength(11);
    expect(parseChannelMsgRecvV3Frame(minSnr)).toEqual({
      snr: -32,
      channelIdx: 200,
      pathLen: 0x42,
      txtType: 0,
      senderTimestamp: 0x80000005,
      text: '',
    });

    // Max positive int8 SNR (+127 -> +31.75 dB) and 0 dB.
    expect(
      parseChannelMsgRecvV3Frame(
        buildChannelMsgV3Frame({ snrRaw: 127, channelIdx: 0, pathLen: 0x83, senderTimestamp: 1, text: 'hi' }),
      )?.snr,
    ).toBe(31.75);
    expect(
      parseChannelMsgRecvV3Frame(
        buildChannelMsgV3Frame({ snrRaw: 0, channelIdx: 0, pathLen: 0xff, senderTimestamp: 1, text: 'hi' }),
      )?.snr,
    ).toBe(0);
  });

  it('parses ContactMsgRecvV3 including exact 16-byte min length, negative SNR, and 3-byte packed pathLen', () => {
    const emptyText = buildContactMsgV3Frame({
      snrRaw: -1, // -0.25 dB
      pubKeyPrefix: [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff],
      pathLen: 0x83,
      txtType: TxtTypes.Plain,
      senderTimestamp: 1798843000,
      payload: '',
    });
    expect(emptyText).toHaveLength(16);

    const parsed = parseContactMsgRecvV3Frame(emptyText);
    expect(parsed).not.toBeNull();
    expect(parsed!.snr).toBe(-0.25);
    expect(Array.from(parsed!.pubKeyPrefix)).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
    expect(parsed!.pathLen).toBe(0x83);
    expect(parsed!.txtType).toBe(TxtTypes.Plain);
    expect(parsed!.senderTimestamp).toBe(1798843000);
    expect(parsed!.text).toBe('');
  });

  it('returns null for truncated or wrong-code frames', () => {
    expect(parseChannelMsgRecvV3Frame(new Uint8Array([17, 48, 0, 0, 6]))).toBeNull();
    expect(parseChannelMsgRecvV3Frame(new Uint8Array(10).fill(17))).toBeNull();
    expect(parseChannelMsgRecvV3Frame(new Uint8Array(12).fill(8))).toBeNull();
    expect(parseContactMsgRecvV3Frame(new Uint8Array(15).fill(16))).toBeNull();
    expect(parseContactMsgRecvV3Frame(new Uint8Array(20).fill(7))).toBeNull();
  });

  it('splitSignedPlainPayload extracts high-bit author prefix bytes from both v1 and v3 frames', () => {
    const authorAndBody = Uint8Array.from([
      0xde, 0xad, 0xbe, 0xef,
      ...new TextEncoder().encode('Room post body 🚀'),
    ]);

    const v1 = buildContactMsgV1Frame({
      pubKeyPrefix: [1, 2, 3, 4, 5, 6],
      pathLen: 0xff,
      txtType: TxtTypes.SignedPlain,
      senderTimestamp: 1700000000,
      payload: authorAndBody,
    });
    expect(splitSignedPlainPayload(v1)).toEqual({
      authorPrefixHex: 'deadbeef',
      body: 'Room post body 🚀',
    });

    const v3 = buildContactMsgV3Frame({
      snrRaw: 24,
      pubKeyPrefix: [1, 2, 3, 4, 5, 6],
      pathLen: 0xff,
      txtType: TxtTypes.SignedPlain,
      senderTimestamp: 1700000000,
      payload: authorAndBody,
    });
    expect(splitSignedPlainPayload(v3)).toEqual({
      authorPrefixHex: 'deadbeef',
      body: 'Room post body 🚀',
    });
  });
});

describe('Real @liamcottle/meshcore.js Connection integration (events.js async emit & listener teardown)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    lastRealConnRef.current = null;
    installRealMeshCoreMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    __setMeshCoreModule(null);
  });

  it('leaks zero listeners in real events.js eventListenersMap across v3/v1/ChannelData drains, timeouts, malformed frames, and disconnects, and suppresses console.log', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const backend = new MeshCoreNativeBackend('src-real', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));

    const connectPromise = backend.connect();
    await vi.advanceTimersByTimeAsync(10);
    await connectPromise;

    const conn = lastRealConnRef.current!;
    const baseListeners = {
      contact: conn.listenerCountFor(RealConstants.ResponseCodes.ContactMsgRecv),
      channel: conn.listenerCountFor(RealConstants.ResponseCodes.ChannelMsgRecv),
      channelData: conn.listenerCountFor(RealConstants.ResponseCodes.ChannelDataRecv),
      noMore: conn.listenerCountFor(RealConstants.ResponseCodes.NoMoreMessages),
      disconnected: conn.listenerCountFor('disconnected'),
    };

    const assertListenersAtBaseline = () => {
      expect(conn.listenerCountFor(RealConstants.ResponseCodes.ContactMsgRecv)).toBe(baseListeners.contact);
      expect(conn.listenerCountFor(RealConstants.ResponseCodes.ChannelMsgRecv)).toBe(baseListeners.channel);
      expect(conn.listenerCountFor(RealConstants.ResponseCodes.ChannelDataRecv)).toBe(baseListeners.channelData);
      expect(conn.listenerCountFor(RealConstants.ResponseCodes.NoMoreMessages)).toBe(baseListeners.noMore);
      expect(conn.listenerCountFor('disconnected')).toBe(baseListeners.disconnected);
    };

    // 1. Drain v3 channel + v3 DM + v3 room + v1 channel + ChannelDataRecv + NoMoreMessages
    conn.syncScript.push(
      () =>
        conn.onFrameReceived(
          Array.from(
            buildChannelMsgV3Frame({
              snrRaw: 48,
              channelIdx: 6,
              pathLen: 10,
              senderTimestamp: 1798842601,
              text: 'Anon_404*: 🚧 ROAD CLOSURE',
            }),
          ),
        ),
      () =>
        conn.onFrameReceived(
          Array.from(
            buildContactMsgV3Frame({
              snrRaw: -14,
              pubKeyPrefix: [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc],
              pathLen: 0xff,
              txtType: TxtTypes.Plain,
              senderTimestamp: 1798842605,
              payload: 'real dm',
            }),
          ),
        ),
      () =>
        conn.onFrameReceived(
          Array.from(
            buildContactMsgV3Frame({
              snrRaw: 32,
              pubKeyPrefix: [0xfe, 0x04, 0xe2, 0xba, 0xeb, 0x33],
              pathLen: 0xff,
              txtType: TxtTypes.SignedPlain,
              senderTimestamp: 1798842608,
              payload: Uint8Array.from([0xf1, 0x80, 0x99, 0xfe, ...new TextEncoder().encode('Room post')]),
            }),
          ),
        ),
      () =>
        conn.onFrameReceived(
          Array.from(
            buildChannelDataRecvFrame({
              snrRaw: 24,
              channelIdx: 1,
              pathLen: 2,
              dataType: 0x1234, // non-MCO datagram (ignored cleanly, still resolves sync)
              data: Uint8Array.from([1, 2, 3]),
            }),
          ),
        ),
      () => conn.onFrameReceived([RealConstants.ResponseCodes.NoMoreMessages]),
    );

    conn.onFrameReceived([RealConstants.PushCodes.MsgWaiting]);
    await vi.advanceTimersByTimeAsync(20);

    expect(logSpy).not.toHaveBeenCalled();
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      event_type: 'channel_message',
      data: { channel_idx: 6, text: 'Anon_404*: 🚧 ROAD CLOSURE', snr: 12 },
    });
    expect(events[1]).toMatchObject({
      event_type: 'contact_message',
      data: { pubkey_prefix: '123456789abc', text: 'real dm', snr: -3.5 },
    });
    expect(events[2]).toMatchObject({
      event_type: 'room_message',
      data: {
        room_pubkey_prefix: 'fe04e2baeb33',
        author_pubkey_prefix: 'f18099fe',
        text: 'Room post',
        snr: undefined,
      },
    });
    assertListenersAtBaseline();

    // 2. Unknown future response code (0x1f) times out cleanly and leaves ZERO leaked listeners.
    conn.syncScript.push(() => conn.onFrameReceived([0x1f, 0x01, 0x02]));
    conn.onFrameReceived([RealConstants.PushCodes.MsgWaiting]);
    await vi.advanceTimersByTimeAsync(MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS + 10);
    assertListenersAtBaseline();

    // 3. Malformed V3 frame fails fast (no 10s stall) and leaves ZERO leaked listeners.
    conn.syncScript.push(() => conn.onFrameReceived([17, 48, 0]));
    conn.onFrameReceived([RealConstants.PushCodes.MsgWaiting]);
    await vi.advanceTimersByTimeAsync(10);
    assertListenersAtBaseline();
    expect(vi.getTimerCount()).toBe(0);

    // 4. Transport 'disconnected' mid-drain immediately tears down listeners and timer.
    conn.onFrameReceived([RealConstants.PushCodes.MsgWaiting]);
    await vi.advanceTimersByTimeAsync(5);
    expect(conn.listenerCountFor(RealConstants.ResponseCodes.NoMoreMessages)).toBe(baseListeners.noMore + 1);
    conn.emit('disconnected');
    await vi.advanceTimersByTimeAsync(10);
    assertListenersAtBaseline();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves SignedPlain author bytes across coalesced multi-frame bursts under real events.js setTimeout(0) delivery', async () => {
    const backend = new MeshCoreNativeBackend('src-burst', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));

    const connectPromise = backend.connect();
    await vi.advanceTimersByTimeAsync(10);
    await connectPromise;

    const conn = lastRealConnRef.current!;
    const room1 = buildContactMsgV3Frame({
      snrRaw: 28,
      pubKeyPrefix: [0xfe, 0x04, 0xe2, 0xba, 0xeb, 0x33],
      pathLen: 0xff,
      txtType: TxtTypes.SignedPlain,
      senderTimestamp: 1798842608,
      // [0xf1, 0x80, 0x99, 0xfe] decodes to only 2 U+FFFD chars under UTF-8,
      // so falling back to msg.text.substring(4) would corrupt "Room update" -> "om update".
      payload: Uint8Array.from([0xf1, 0x80, 0x99, 0xfe, ...new TextEncoder().encode('Room update')]),
    });
    const room2 = buildContactMsgV3Frame({
      snrRaw: 16,
      pubKeyPrefix: [0xfe, 0x04, 0xe2, 0xba, 0xeb, 0x33],
      pathLen: 0xff,
      txtType: TxtTypes.SignedPlain,
      senderTimestamp: 1798842609,
      payload: Uint8Array.from([0xde, 0xad, 0xbe, 0xef, ...new TextEncoder().encode('Second post')]),
    });
    const advertFrame = Uint8Array.from([RealConstants.PushCodes.Advert, ...new Uint8Array(32).fill(0x55)]);

    // Simulate a single TCP chunk delivering [room1, advert, room2] in one synchronous turn.
    conn.onFrameReceived(Array.from(room1));
    conn.onFrameReceived(Array.from(advertFrame));
    conn.onFrameReceived(Array.from(room2));

    await vi.advanceTimersByTimeAsync(20);

    const roomEvents = events.filter((e) => e.event_type === 'room_message');
    expect(roomEvents).toHaveLength(2);
    expect(roomEvents[0].data).toMatchObject({
      room_pubkey_prefix: 'fe04e2baeb33',
      author_pubkey_prefix: 'f18099fe',
      text: 'Room update',
      sender_timestamp: 1798842608,
      snr: undefined,
    });
    expect(roomEvents[1].data).toMatchObject({
      room_pubkey_prefix: 'fe04e2baeb33',
      author_pubkey_prefix: 'deadbeef',
      text: 'Second post',
      sender_timestamp: 1798842609,
      snr: undefined,
    });
  });
});

describe('MeshCoreNativeBackend V3 message draining and edge cases', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    lastConnRef.current = null;
    installMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    __setMeshCoreModule(null);
  });

  it('drains mixed v3 and v1 channel, DM, CLI, CLI-command drop, and truncated SignedPlain cleanly', async () => {
    const backend = new MeshCoreNativeBackend('src-v3', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();

    const conn = lastConnRef.current!;
    const v3CliReply = buildContactMsgV3Frame({
      snrRaw: 20, // +5.0 dB
      pubKeyPrefix: [0x2f, 0x25, 0x59, 0xb2, 0x99, 0x76],
      pathLen: 0,
      txtType: TxtTypes.CliData,
      senderTimestamp: 1798842606,
      payload: 'OK',
    });
    const v3CliCmdDropped = buildContactMsgV3Frame({
      snrRaw: 16,
      pubKeyPrefix: [0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa],
      pathLen: 1,
      txtType: 3, // TXT_TYPE_CLI_COMMAND — must be dropped
      senderTimestamp: 1798842607,
      payload: 'reboot',
    });
    // SignedPlain truncated inside the 4-byte author prefix (len=18 < 20):
    // must fall back cleanly with empty author prefix instead of crashing.
    const v3RoomTruncated = buildContactMsgV3Frame({
      snrRaw: 12,
      pubKeyPrefix: [0xfe, 0x04, 0xe2, 0xba, 0xeb, 0x33],
      pathLen: 0xff,
      txtType: TxtTypes.SignedPlain,
      senderTimestamp: 1798842608,
      payload: Uint8Array.from([0xaa, 0xbb]),
    });
    const v1Channel = Uint8Array.from([
      8, 1, 5, 0,
      ...encodeU32LE(1798842610),
      ...new TextEncoder().encode('BlorkoBot: copy'),
    ]);

    conn.syncScript.push(
      () => conn.onFrameReceived(Array.from(v3CliReply)),
      () => conn.onFrameReceived(Array.from(v3CliCmdDropped)),
      () => conn.onFrameReceived(Array.from(v3RoomTruncated)),
      () => conn.onFrameReceived(Array.from(v1Channel)),
      () => conn.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages])),
    );

    conn.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);

    expect(conn.unhandledFrames).toHaveLength(0);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      event_type: 'cli_reply',
      data: { pubkey_prefix: '2f2559b29976', text: 'OK', snr: 5 },
    });
    expect(events[1]).toMatchObject({
      event_type: 'room_message',
      data: {
        room_pubkey_prefix: 'fe04e2baeb33',
        author_pubkey_prefix: '',
        text: '',
        snr: undefined,
      },
    });
    expect(events[2]).toMatchObject({
      event_type: 'channel_message',
      data: { channel_idx: 1, text: 'BlorkoBot: copy', path_len: 5, snr: undefined },
    });
  });

  it('handles future meshcore.js both when V3 constants exist without handlers AND when full native V3 handlers exist', async () => {
    // Case A: constants exist (like LoginFail=0x86), but handler methods do NOT -> our shim still runs.
    installMock({ includeNativeV3Codes: true, includeNativeV3Handlers: false });
    const backendA = new MeshCoreNativeBackend('src-const-only', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const eventsA: Array<{ event_type: string; data: any }> = [];
    backendA.on('event', (e) => eventsA.push(e));
    await backendA.connect();
    const connA = lastConnRef.current!;
    connA.syncScript.push(
      () =>
        connA.onFrameReceived(
          buildChannelMsgV3Frame({ snrRaw: 20, channelIdx: 0, pathLen: 1, senderTimestamp: 1, text: 'const-only' }),
        ),
      () => connA.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages])),
    );
    connA.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(eventsA).toHaveLength(1);
    expect(eventsA[0].data.text).toBe('const-only');

    // Case B: both constants AND handler methods exist -> delegates natively with zero double-emit.
    installMock({ includeNativeV3Codes: true, includeNativeV3Handlers: true });
    const backendB = new MeshCoreNativeBackend('src-native-v3', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const eventsB: Array<{ event_type: string; data: any }> = [];
    backendB.on('event', (e) => eventsB.push(e));
    await backendB.connect();

    const connB = lastConnRef.current!;
    connB.syncScript.push(
      () =>
        connB.onFrameReceived(
          buildChannelMsgV3Frame({ snrRaw: 40, channelIdx: 2, pathLen: 3, senderTimestamp: 1798842800, text: 'Native V3' }),
        ),
      () =>
        connB.onFrameReceived(
          buildContactMsgV3Frame({
            snrRaw: 12,
            pubKeyPrefix: [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff],
            pathLen: 0xff,
            txtType: TxtTypes.SignedPlain,
            senderTimestamp: 1798842801,
            payload: Uint8Array.from([0x99, 0x88, 0x77, 0x66, ...new TextEncoder().encode('Hi room')]),
          }),
        ),
      () => connB.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages])),
    );
    connB.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(eventsB).toHaveLength(2);
    expect(eventsB[0].data).toMatchObject({ channel_idx: 2, text: 'Native V3', snr: 10 });
    expect(eventsB[1].data).toMatchObject({
      room_pubkey_prefix: 'aabbccddeeff',
      author_pubkey_prefix: '99887766',
      text: 'Hi room',
      snr: undefined,
    });

    // Case C: upstream liamcottle/meshcore.js v1.14.0 (commit d7d6721) —
    // 2-arg onContactMsgRecvResponse(br, isV3) / onChannelMsgRecvResponse(br, isV3)
    // emitting code 7/8 with `snr`: our wrapper yields cleanly with zero double-emit.
    installMock({ includeNativeV3Codes: true, includeUpstream114V3Handlers: true });
    const backendC = new MeshCoreNativeBackend('src-upstream-114', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const eventsC: Array<{ event_type: string; data: any }> = [];
    backendC.on('event', (e) => eventsC.push(e));
    await backendC.connect();

    const connC = lastConnRef.current! as WireMockConnection & { upstream114DelegatedCount: number };
    connC.syncScript.push(
      () =>
        connC.onFrameReceived(
          buildChannelMsgV3Frame({ snrRaw: 32, channelIdx: 3, pathLen: 2, senderTimestamp: 1798842810, text: 'Upstream 1.14' }),
        ),
      () =>
        connC.onFrameReceived(
          buildContactMsgV3Frame({
            snrRaw: 16,
            pubKeyPrefix: [0x11, 0x22, 0x33, 0x44, 0x55, 0x66],
            pathLen: 0xff,
            txtType: TxtTypes.SignedPlain,
            senderTimestamp: 1798842811,
            payload: Uint8Array.from([0xfe, 0xdc, 0xba, 0x98, ...new TextEncoder().encode('Room 1.14')]),
          }),
        ),
      () => connC.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages])),
    );
    connC.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(connC.upstream114DelegatedCount).toBe(2);
    expect(eventsC).toHaveLength(2);
    expect(eventsC[0].data).toMatchObject({ channel_idx: 3, text: 'Upstream 1.14', snr: 8 });
    expect(eventsC[1].data).toMatchObject({
      room_pubkey_prefix: '112233445566',
      author_pubkey_prefix: 'fedcba98',
      text: 'Room 1.14',
      snr: undefined,
    });
  });

  it('uses LogRxData SNR (including 0 dB) over V3 fallback and uses V3 SNR for DM tie-breaking', async () => {
    const backend = new MeshCoreNativeBackend('src-logrx', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();

    const conn = lastConnRef.current!;

    // Build two minimal flood TXT_MSG OTA packets with the same srcHash (0x12) and pathLen (1 hop):
    // Header byte: (payloadType=0x02 << 2) | routeType=0x01 = 0x09
    // Packet 1 (hop 0xaa) at SNR +8.0 dB, Packet 2 (hop 0xbb) at SNR 0.0 dB.
    const makeTxtOta = (hopByte: number) =>
      Uint8Array.from([
        (0x02 << 2) | 0x01, // FLOOD TXT_MSG
        0x01, // pathLen = 1 hop, 1-byte hash
        hopByte,
        0x11, // dest_hash matches our own publicKey[0] (0x11)
        0x12, // src_hash matches pubKeyPrefix[0]
        0xde, 0xad, 0xbe, 0xef, // ciphertext bytes
      ]);

    conn.emit(PushCodes.LogRxData, { lastSnr: 8, lastRssi: -80, raw: makeTxtOta(0xaa) });
    conn.emit(PushCodes.LogRxData, { lastSnr: 0, lastRssi: -95, raw: makeTxtOta(0xbb) });

    // V3 DM with snr = +0.25 dB (snrRaw = 1, within the 0.25 dB tie-break
    // tolerance of Packet 2's 0 dB) should tie-break to Packet 2 (hop 'bb',
    // rssi -95) and preserve consumedPath.snr = 0 rather than falling back to 0.25.
    const v3DmNearZeroSnr = buildContactMsgV3Frame({
      snrRaw: 1,
      pubKeyPrefix: [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc],
      pathLen: 0x01,
      txtType: TxtTypes.Plain,
      senderTimestamp: 1798842999,
      payload: 'tie break',
    });
    conn.onFrameReceived(v3DmNearZeroSnr);

    const contactEvents = events.filter((e) => e.event_type === 'contact_message');
    expect(contactEvents).toHaveLength(1);
    expect(contactEvents[0]).toMatchObject({
      event_type: 'contact_message',
      data: {
        pubkey_prefix: '123456789abc',
        text: 'tie break',
        path_hops: ['bb'],
        snr: 0,
        rssi: -95,
      },
    });
  });

  it('resolves ChannelDataRecv (code 27) during drain even when ResponseCodes.ChannelDataRecv is omitted', async () => {
    installMock({ omitChannelDataRecvCode: true });
    const backend = new MeshCoreNativeBackend('src-chandata', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();

    const conn = lastConnRef.current!;
    const afterMsg = buildChannelMsgV3Frame({
      snrRaw: 24,
      channelIdx: 0,
      pathLen: 1,
      senderTimestamp: 1798843050,
      text: 'After datagram',
    });
    conn.syncScript.push(
      () =>
        conn.onFrameReceived(
          buildChannelDataRecvFrame({
            snrRaw: 16,
            channelIdx: 1,
            pathLen: 1,
            dataType: 0x0001,
            data: Uint8Array.from([1, 2]),
          }),
        ),
      () => conn.onFrameReceived(afterMsg),
      () => conn.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages])),
    );

    conn.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);

    expect(events).toHaveLength(1);
    expect(events[0].data.text).toBe('After datagram');
  });

  it('cleans up listeners/timers and unsticks drain when sendCommandSyncNextMessage throws synchronously or rejects asynchronously', async () => {
    const backend = new MeshCoreNativeBackend('src-send-err', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();

    const conn = lastConnRef.current!;
    const baseNoMore = conn.listenerCount(BaseResponseCodes.NoMoreMessages);

    // 1. Synchronous throw
    conn.onSyncSendError = () => {
      throw new Error('serial write failed');
    };
    conn.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(conn.listenerCount(BaseResponseCodes.NoMoreMessages)).toBe(baseNoMore);
    expect(vi.getTimerCount()).toBe(0);

    // 2. Async rejection
    conn.onSyncSendError = () => Promise.reject(new Error('socket closed'));
    conn.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(conn.listenerCount(BaseResponseCodes.NoMoreMessages)).toBe(baseNoMore);
    expect(vi.getTimerCount()).toBe(0);

    // 3. Recovery on next MsgWaiting
    conn.onSyncSendError = null;
    conn.syncScript.push(
      () =>
        conn.onFrameReceived(
          buildChannelMsgV3Frame({ snrRaw: 20, channelIdx: 0, pathLen: 1, senderTimestamp: 1, text: 'recovered' }),
        ),
      () => conn.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages])),
    );
    conn.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toHaveLength(1);
    expect(events[0].data.text).toBe('recovered');
  });

  it('re-drains when MsgWaiting arrives mid-drain and caps consecutive failed retries to 1', async () => {
    const backend = new MeshCoreNativeBackend('src-pending', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();

    const conn = lastConnRef.current!;
    const secondMsg = buildChannelMsgV3Frame({
      snrRaw: 16,
      channelIdx: 0,
      pathLen: 1,
      senderTimestamp: 1798843000,
      text: 'Late arrival',
    });

    conn.syncScript.push(
      () => {
        conn.emit(PushCodes.MsgWaiting);
        conn.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages]));
      },
      () => conn.onFrameReceived(secondMsg),
      () => conn.onFrameReceived(Uint8Array.from([BaseResponseCodes.NoMoreMessages])),
    );

    conn.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);

    expect(events).toHaveLength(1);
    expect(events[0].data.text).toBe('Late arrival');

    // Consecutive timeouts with concurrent MsgWaiting: at most 1 retry.
    const beforeCount = conn.syncCommandCount;
    conn.syncScript.push(
      () => conn.emit(PushCodes.MsgWaiting),
      () => conn.emit(PushCodes.MsgWaiting),
    );

    conn.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS * 3);
    expect(conn.syncCommandCount - beforeCount).toBe(2);
  });

  it('cleans up an early MsgWaiting drain timer when connect() fails during SelfInfo handshake', async () => {
    installMock({
      nextConnSetup: (c) => {
        c.failSelfInfo = true;
        c.onConnectHook = () => {
          // Radio/proxy pushes MsgWaiting as soon as the socket opens, before getSelfInfo settles.
          c.emit(PushCodes.MsgWaiting);
        };
      },
    });
    const backend = new MeshCoreNativeBackend('src-fail-connect', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });

    await expect(backend.connect()).rejects.toThrow(/SelfInfo handshake timeout/);
    // resetDrainState() in catch must have torn down the 10s sync timer immediately.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores stale deferred events from an old connection after disconnect/reconnect and cancels own-override timers', async () => {
    const backend = new MeshCoreNativeBackend('src-stale', {
      connectionType: 'tcp',
      tcpHost: '127.0.0.1',
      tcpPort: 5000,
    });
    const events: Array<{ event_type: string; data: any }> = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();

    const conn1 = lastConnRef.current! as WireMockConnection & {
      syncNextMessage?: () => Promise<unknown>;
    };
    let calls = 0;
    conn1.syncNextMessage = () => {
      calls++;
      return new Promise(() => {}); // hangs forever
    };

    conn1.emit(PushCodes.MsgWaiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);

    // Explicit disconnect must cancel the own-override timeout timer immediately,
    // and a deferred MsgWaiting firing while close() yields asynchronously must
    // NOT re-arm a drain timer.
    const origClose = conn1.close.bind(conn1);
    conn1.close = async () => {
      await Promise.resolve();
      conn1.emit(PushCodes.MsgWaiting);
      await origClose();
    };
    await backend.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    expect(calls).toBe(1);

    // Reconnect on conn2
    await backend.connect();
    const conn2 = lastConnRef.current!;

    // Stale events from conn1 must be ignored completely (must not drain conn2 or emit events).
    const beforeConn2Syncs = conn2.syncCommandCount;
    conn1.emit(PushCodes.MsgWaiting);
    conn1.onFrameReceived(
      buildChannelMsgV3Frame({ snrRaw: 20, channelIdx: 0, pathLen: 1, senderTimestamp: 1, text: 'stale' }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(conn2.syncCommandCount).toBe(beforeConn2Syncs);
    expect(events).toHaveLength(0);
  });
});
