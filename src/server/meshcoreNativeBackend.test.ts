/**
 * Tests for MeshCoreNativeBackend.
 *
 * Mocks meshcore.js so we exercise the bridge-shaped command/event surface
 * without needing actual hardware or the upstream npm package installed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import {
  MeshCoreNativeBackend,
  __setMeshCoreModule,
  formatOutPath,
  decodeOutPathLen,
  encodeOutPathLen,
  OUT_PATH_UNKNOWN,
} from './meshcoreNativeBackend.js';

// ---------------- mock meshcore.js ----------------

const ResponseCodes = {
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
};
const PushCodes = {
  Advert: 0x80,
  PathUpdated: 0x81,
  MsgWaiting: 0x83,
  NewAdvert: 0x8a,
};
const StatsTypes = { Core: 0, Radio: 1, Packets: 2 };
const SelfAdvertTypes = { ZeroHop: 0, Flood: 1 };
const BinaryRequestTypes = { GetTelemetryData: 0x03 };
const AdvType = { None: 0, Chat: 1, Repeater: 2, Room: 3 };
const TxtTypes = { Plain: 0, CliData: 1, SignedPlain: 2 };

/** Flush pending microtasks + setImmediate so async fire-and-forget work runs. */
const flushAsync = () => new Promise<void>((r) => setImmediate(r));

/** Mock Connection that surfaces every method the backend touches. */
class MockConnection extends EventEmitter {
  public connectCalled = 0;
  public closeCalled = 0;
  public sentTextMessages: Array<{ key: Uint8Array; text: string }> = [];
  public sentChannelMessages: Array<{ channel: number; text: string }> = [];
  public sentAdverts: number[] = [];
  public setAdvertNameCalls: string[] = [];
  public setAdvertLatLongCalls: Array<[number, number]> = [];
  public setRadioParamsCalls: Array<[number, number, number, number]> = [];
  public setAdvertLocPolicyCalls: number[] = [];
  public setTelemetryModeBaseCalls: number[] = [];
  public setTelemetryModeLocCalls: number[] = [];
  public setTelemetryModeEnvCalls: number[] = [];
  public setOtherParamsCalls: Array<Record<string, number>> = [];
  public statsRequests: number[] = [];
  public binaryRequests: Array<{ key: Uint8Array; req: number[] }> = [];
  public syncNextMessageQueue: any[] = [];
  public setDeviceTimeCalls: number[] = [];
  public setDeviceTimeErr = false;
  public deviceTimeResponse: { epochSecs: number } | null = { epochSecs: 1700000000 };
  public statsResponse: any = {
    type: StatsTypes.Core,
    data: { batteryMilliVolts: 4100, uptimeSecs: 12345, errors: 7, queueLen: 3 },
  };
  public deviceQueryResponse: any = {
    firmwareVer: 4,
    firmware_build_date: '01 Jan 2026',
    manufacturerModel: 'Heltec V3',
  };
  public contactsResponse: any[] = [];
  public loginResolveValue: any = { ok: true };
  public statusResolveValue: any = {
    batt_milli_volts: 4000,
    total_up_time_secs: 999,
  };
  public selfInfoEmitDelay = 5;

  /** Required: the backend imports SelfInfo via a once() listener and then
   *  calls connect(). Our mock fires SelfInfo on the next tick. */
  public selfInfoToEmit: any = {
    type: AdvType.Chat,
    txPower: 22,
    maxTxPower: 22,
    publicKey: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    advLat: 40_000_000,
    advLon: -75_000_000,
    manualAddContacts: 1,
    // Wire-format units: freq in kHz, bw in Hz. 915525 kHz == 915.525 MHz, 62500 Hz == 62.5 kHz.
    radioFreq: 915525,
    radioBw: 62500,
    radioSf: 11,
    radioCr: 5,
    name: 'TestNode',
  };

  async connect() {
    this.connectCalled++;
    setTimeout(() => {
      this.emit(ResponseCodes.SelfInfo, this.selfInfoToEmit);
    }, this.selfInfoEmitDelay);
  }

  async close() {
    this.closeCalled++;
  }

  async sendTextMessage(key: Uint8Array, text: string) {
    this.sentTextMessages.push({ key, text });
    return { result: 0 };
  }

  async sendChannelTextMessage(channel: number, text: string) {
    this.sentChannelMessages.push({ channel, text });
  }

  // Low-level primitives (#5202): fire-and-forget on the wire, like the real
  // library — the backend's own Sent/Ok listener correlates the response.
  public sendCommandSendTxtMsgCalls: Array<{ txtType: number; attempt: number; senderTimestamp: number; pubKey: Uint8Array; text: string }> = [];
  public sentTxtMsgAckCrc = 0xdeadbeef;
  public sentTxtMsgEstTimeout = 8000;
  async sendCommandSendTxtMsg(txtType: number, attempt: number, senderTimestamp: number, pubKey: Uint8Array, text: string) {
    this.sendCommandSendTxtMsgCalls.push({ txtType, attempt, senderTimestamp, pubKey, text });
    setTimeout(() => {
      this.emit(ResponseCodes.Sent, { expectedAckCrc: this.sentTxtMsgAckCrc, estTimeout: this.sentTxtMsgEstTimeout });
    }, 1);
  }

  public sendCommandSendChannelTxtMsgCalls: Array<{ txtType: number; channelIdx: number; senderTimestamp: number; text: string }> = [];
  async sendCommandSendChannelTxtMsg(txtType: number, channelIdx: number, senderTimestamp: number, text: string) {
    this.sendCommandSendChannelTxtMsgCalls.push({ txtType, channelIdx, senderTimestamp, text });
    setTimeout(() => {
      this.emit(ResponseCodes.Ok, {});
    }, 1);
  }

  async sendAdvert(type: number) {
    this.sentAdverts.push(type);
  }

  async setAdvertName(name: string) {
    this.setAdvertNameCalls.push(name);
  }

  async setAdvertLatLong(lat: number, lon: number) {
    this.setAdvertLatLongCalls.push([lat, lon]);
  }

  async setRadioParams(freq: number, bw: number, sf: number, cr: number) {
    this.setRadioParamsCalls.push([freq, bw, sf, cr]);
  }

  // The backend drives set_device_time via this low-level send and then waits
  // for an Ok/Err response event (issue #3570). Emit on the next tick so the
  // backend's once() listeners are attached first.
  async sendCommandSetDeviceTime(epochSecs: number) {
    this.setDeviceTimeCalls.push(epochSecs);
    setTimeout(() => {
      this.emit(this.setDeviceTimeErr ? ResponseCodes.Err : ResponseCodes.Ok, {});
    }, 1);
  }

  // Flood-scope (#3667 / #4932). The [54][0x00][key] forms the library exposes:
  public clearFloodScopeCalls = 0;
  public setFloodScopeCalls: Uint8Array[] = [];
  // Raw frames the backend sends itself (the truly-unscoped [54][0x01] form):
  public rawFrames: Uint8Array[] = [];
  public floodScopeErr = false;

  async clearFloodScope() {
    this.clearFloodScopeCalls++;
  }

  async setFloodScope(key: Uint8Array) {
    this.setFloodScopeCalls.push(key);
  }

  sendToRadioFrame(bytes: Uint8Array) {
    this.rawFrames.push(bytes);
    // The backend awaits an Ok/Err after sending the raw unscoped frame.
    setTimeout(() => {
      this.emit(this.floodScopeErr ? ResponseCodes.Err : ResponseCodes.Ok, {});
    }, 1);
  }

  async setAdvertLocPolicy(policy: number) {
    this.setAdvertLocPolicyCalls.push(policy);
  }

  async setOtherParams(opts: Record<string, number>) {
    this.setOtherParamsCalls.push(opts);
  }

  async setTelemetryModeBase(mode: number) {
    this.setTelemetryModeBaseCalls.push(mode);
  }

  async setTelemetryModeLoc(mode: number) {
    this.setTelemetryModeLocCalls.push(mode);
  }

  async setTelemetryModeEnv(mode: number) {
    this.setTelemetryModeEnvCalls.push(mode);
  }

  async getSelfInfo(_timeoutMs?: number) {
    return this.selfInfoToEmit;
  }

  async getContacts() {
    return this.contactsResponse;
  }

  async getStats(type: number) {
    this.statsRequests.push(type);
    return { ...this.statsResponse, type };
  }

  async getDeviceTime() {
    return this.deviceTimeResponse;
  }

  async deviceQuery() {
    return this.deviceQueryResponse;
  }

  async login() {
    return this.loginResolveValue;
  }

  async getStatus() {
    return this.statusResolveValue;
  }

  async sendBinaryRequest(_key: Uint8Array, req: number[]) {
    this.binaryRequests.push({ key: _key, req });
    // LPP-encoded voltage 4.10V on channel 1: [channel=1, type=116, 0x01, 0x9A] => 410/100 = 4.10
    return new Uint8Array([0x01, 0x74, 0x01, 0x9a]);
  }

  async syncNextMessage() {
    return this.syncNextMessageQueue.shift() ?? null;
  }

  // Channels — meshcore.js Connection.getChannels iterates until the device
  // errors. Our mock just returns a programmable array.
  public channelsResponse: Array<{ channelIdx: number; name: string; secret: Uint8Array }> = [];
  public setChannelCalls: Array<{ idx: number; name: string; secret: Uint8Array }> = [];
  public deleteChannelCalls: number[] = [];
  async getChannels() {
    return this.channelsResponse;
  }
  async setChannel(idx: number, name: string, secret: Uint8Array) {
    this.setChannelCalls.push({ idx, name, secret });
  }
  async deleteChannel(idx: number) {
    this.deleteChannelCalls.push(idx);
  }

  public resetPathCalls: Uint8Array[] = [];
  async resetPath(pubKey: Uint8Array) {
    this.resetPathCalls.push(pubKey);
  }

  public shareContactCalls: Uint8Array[] = [];
  async shareContact(pubKey: Uint8Array) {
    this.shareContactCalls.push(pubKey);
  }

  public setContactPathCalls: Array<{ contact: any; path: Uint8Array }> = [];
  async setContactPath(contact: any, path: Uint8Array) {
    this.setContactPathCalls.push({ contact, path });
    // Simulate a device that persists the write, so set_out_path's #4631
    // read-back verification sees the stored path. Tests that want to model a
    // lost ack / genuine reject override this method.
    contact.outPathLen = path.length;
    contact.outPath = new Uint8Array(64);
    contact.outPath.set(path.subarray(0, 64));
  }

  public addOrUpdateContactCalls: Array<any[]> = [];
  async addOrUpdateContact(...args: any[]) {
    this.addOrUpdateContactCalls.push(args);
    const [pk, , , outPathLen, outPath, advName] = args;
    const target = this.contactsResponse.find(
      (ct: any) => ct.publicKey && Buffer.from(ct.publicKey).equals(Buffer.from(pk)),
    );
    if (target) {
      // Real meshcore.js writes the byte raw but reads it back with
      // readInt8(), so bit-7 values (3-byte widths, 0xFF) come back negative
      // (#5554). Model that so read-back verification sees what it would live.
      if (typeof outPathLen === 'number') target.outPathLen = (outPathLen << 24) >> 24;
      if (outPath) target.outPath = outPath;
      if (typeof advName === 'string') target.advName = advName;
    }
  }
}

function installMockModule(MockConn: typeof MockConnection): MockConnection {
  const lastInstance: { current: MockConnection | null } = { current: null };

  class TrackedSerial extends MockConn {
    constructor(_path: string) {
      super();
      lastInstance.current = this;
    }
  }
  class TrackedTCP extends MockConn {
    constructor(_h: string, _p: number) {
      super();
      lastInstance.current = this;
    }
  }

  __setMeshCoreModule({
    NodeJSSerialConnection: TrackedSerial as any,
    TCPConnection: TrackedTCP as any,
    Constants: {
      ResponseCodes,
      PushCodes,
      StatsTypes,
      SelfAdvertTypes,
      BinaryRequestTypes,
      AdvType,
      TxtTypes,
      CommandCodes: { SetFloodScope: 54 },
    } as any,
  });
  // Force the first new(...) to populate lastInstance — but we instead expose
  // a getter so the test can grab whichever was actually constructed.
  return lastInstance as unknown as MockConnection;
}

describe('MeshCoreNativeBackend', () => {
  let lastInstanceRef: { current: MockConnection | null };

  beforeEach(() => {
    lastInstanceRef = installMockModule(MockConnection) as any;
  });

  afterEach(() => {
    __setMeshCoreModule(null);
  });

  it('connects via serial and captures SelfInfo from AppStart', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
      baudRate: 115200,
    });
    await backend.connect();
    expect(backend.isConnected()).toBe(true);

    const resp = await backend.sendCommand('get_self_info', {});
    expect(resp.success).toBe(true);
    expect(resp.data?.name).toBe('TestNode');
    expect(resp.data?.public_key).toMatch(/^01020304/);
    // Library yields wire-format kHz/Hz; the backend must normalize to MHz/kHz
    // so the rest of MeshMonitor (UI presets, validation) sees consistent units.
    expect(resp.data?.radio_freq).toBe(915.525);
    expect(resp.data?.radio_bw).toBe(62.5);
    expect(resp.data?.latitude).toBeCloseTo(40, 4);
    expect(resp.data?.longitude).toBeCloseTo(-75, 4);
    // #3904 follow-up: manual_add_contacts must be surfaced (was dropped),
    // so the Virtual Node can report the real value in SelfInfo.
    expect(resp.data?.manual_add_contacts).toBe(1);

    await backend.disconnect();
    expect(backend.isConnected()).toBe(false);
  });

  it('connects via TCP', async () => {
    const backend = new MeshCoreNativeBackend('src-tcp', {
      connectionType: 'tcp',
      tcpHost: '192.168.1.10',
      tcpPort: 4403,
    });
    await backend.connect();
    expect(backend.isConnected()).toBe(true);
    await backend.disconnect();
  });

  it('rejects unknown commands as a bridge-shaped failure', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const resp = await backend.sendCommand('bogus_command', {});
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/Unknown native command/);
  });

  it('share_contact resolves the key and calls the library', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const pubkey = 'aa'.repeat(32); // full 64-char hex → no contact lookup needed
    const resp = await backend.sendCommand('share_contact', { public_key: pubkey });
    expect(resp.success).toBe(true);
    expect(lastInstanceRef.current!.shareContactCalls).toHaveLength(1);
    expect(Array.from(lastInstanceRef.current!.shareContactCalls[0])).toEqual(
      Array.from(Uint8Array.from(Buffer.from(pubkey, 'hex'))),
    );
  });

  it('share_contact converts the library bare reject() into an actionable error', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    // meshcore.js rejects with NO argument on a firmware Err response.
    lastInstanceRef.current!.shareContact = () => Promise.reject(undefined);

    const resp = await backend.sendCommand('share_contact', { public_key: 'aa'.repeat(32) });
    expect(resp.success).toBe(false);
    // Not the useless "undefined" — a real, actionable message.
    expect(resp.error).toMatch(/firmware may not support CMD_SHARE_CONTACT/i);
    expect(resp.error).not.toBe('undefined');
  });

  it('drainWaitingMessages does not crash the process when syncNextMessage bare-rejects (#5102)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    // meshcore.js's uncorrelated global Ok/Err ack can reject syncNextMessage()
    // with NO argument when a concurrent command's Err frame is misattributed
    // to it (same as the `share_contact` case above). drainWaitingMessages is
    // invoked fire-and-forget from a MsgWaiting push (`void
    // this.drainWaitingMessages()`), so before the fix, reading `.message` off
    // the undefined reason threw a TypeError with no catch anywhere in the
    // chain — a genuinely unhandled promise rejection that crashed the whole
    // process.
    conn.syncNextMessage = () => Promise.reject(undefined);

    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      conn.emit(PushCodes.MsgWaiting);
      // Flush microtasks/macrotasks so the fire-and-forget async IIFE settles.
      await flushAsync();
      await flushAsync();
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
    expect(unhandled).toHaveLength(0);
  });

  it('send_advert maps mode to the CMD_SEND_SELF_ADVERT type byte', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    expect((await backend.sendCommand('send_advert', { mode: 'zero_hop' })).success).toBe(true);
    expect((await backend.sendCommand('send_advert', { mode: 'flood' })).success).toBe(true);
    expect(conn.sentAdverts).toEqual([SelfAdvertTypes.ZeroHop, SelfAdvertTypes.Flood]);
  });

  it('send_advert refuses a missing mode instead of guessing', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('send_advert', {});
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/requires mode/);
    expect(conn.sentAdverts).toEqual([]);
  });

  it('set_device_time resolves on Ok and forwards the epoch', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_device_time', { epoch: 1700000000 });
    expect(resp.success).toBe(true);
    expect(conn.setDeviceTimeCalls).toEqual([1700000000]);
  });

  it('set_device_time turns a firmware Err into an actionable error, not "undefined" (issue #3570)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.setDeviceTimeErr = true;

    const resp = await backend.sendCommand('set_device_time', {});
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/Err to set_device_time/i);
    expect(resp.error).not.toBe('undefined');
    // Falls back to "now" when no epoch is supplied (still issues the command).
    expect(conn.setDeviceTimeCalls).toHaveLength(1);
  });

  it('maps get_contacts to bridge-shaped contact rows', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.contactsResponse = [
      {
        publicKey: Uint8Array.from([0xab, 0xcd, 0xef, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        type: AdvType.Chat,
        advName: 'Alice',
        advLat: 35_000_000,
        advLon: -120_000_000,
        lastAdvert: 1234567,
        lastMod: 1790000000,
      },
    ];

    const resp = await backend.sendCommand('get_contacts', {});
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual([
      expect.objectContaining({
        public_key: expect.stringMatching(/^abcdef/),
        adv_name: 'Alice',
        latitude: 35,
        longitude: -120,
        last_advert: 1234567,
        // Companion-clock "last heard" drives Last Heard (#5339).
        last_mod: 1790000000,
      }),
    ]);
  });

  it('get_contacts surfaces the firmware favourite bit and raw flags', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.contactsResponse = [
      // flags 0xA1 = favourite (bit 0) + telemetry-permission bits in the top.
      { publicKey: Uint8Array.from([0xab, 0xcd, 0xef, ...new Array(29).fill(0)]), type: AdvType.Chat, advName: 'Fav', flags: 0xa1 },
      // flags 0xA0 = same telemetry perms, favourite bit clear.
      { publicKey: Uint8Array.from([0x11, 0x22, 0x33, ...new Array(29).fill(0)]), type: AdvType.Chat, advName: 'Plain', flags: 0xa0 },
    ];

    const resp = await backend.sendCommand('get_contacts', {});
    expect(resp.success).toBe(true);
    expect(resp.data[0]).toEqual(expect.objectContaining({ flags: 0xa1, favorite: true }));
    expect(resp.data[1]).toEqual(expect.objectContaining({ flags: 0xa0, favorite: false }));
  });

  it('set_contact_favorite sets flags bit 0 while preserving the upper bits', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const key = Uint8Array.from([0xab, 0xcd, 0xef, ...new Array(29).fill(0)]);
    // flags 0xA0 = telemetry-permission bits set, favourite bit clear.
    conn.contactsResponse = [
      { publicKey: key, type: AdvType.Repeater, flags: 0xa0, outPathLen: 0xff, outPath: new Uint8Array(64), advName: 'Rptr', lastAdvert: 42, advLat: 1, advLon: 2 },
    ];

    const resp = await backend.sendCommand('set_contact_favorite', {
      public_key: 'abcdef' + '00'.repeat(29),
      favorite: true,
    });
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual(expect.objectContaining({ favorite: true, flags: 0xa1 }));
    // Read-modify-write: only the favourite LSB flipped; every other field
    // re-sent unchanged so the device record isn't clobbered.
    expect(conn.addOrUpdateContactCalls).toHaveLength(1);
    const [pk, type, flags, outPathLen, , advName, lastAdvert, advLat, advLon] = conn.addOrUpdateContactCalls[0];
    expect(Buffer.from(pk as Uint8Array).toString('hex')).toBe('abcdef' + '00'.repeat(29));
    expect(type).toBe(AdvType.Repeater);
    expect(flags).toBe(0xa1);
    expect(outPathLen).toBe(0xff);
    expect(advName).toBe('Rptr');
    expect(lastAdvert).toBe(42);
    expect(advLat).toBe(1);
    expect(advLon).toBe(2);
  });

  // #5350: the Virtual Node's AddUpdateContact relay renames through this.
  describe('set_contact_name (#5350)', () => {
    const KEY_HEX = 'abcdef' + '00'.repeat(29);
    const KEY = Uint8Array.from([0xab, 0xcd, 0xef, ...new Array(29).fill(0)]);

    async function makeBackend() {
      const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
      await backend.connect();
      const conn = lastInstanceRef.current as MockConnection;
      const path = new Uint8Array(64);
      path.set([0x41, 0x42]);
      conn.contactsResponse = [
        { publicKey: KEY, type: AdvType.Repeater, flags: 0xa1, outPathLen: 0x41, outPath: path, advName: 'Rptr', lastAdvert: 42, advLat: 1, advLon: 2 },
      ];
      return { backend, conn };
    }

    it('rewrites only the name, re-sending every other device field unchanged', async () => {
      const { backend, conn } = await makeBackend();
      const resp = await backend.sendCommand('set_contact_name', { public_key: KEY_HEX, name: 'North Hill' });
      expect(resp.success).toBe(true);
      expect(conn.addOrUpdateContactCalls).toHaveLength(1);
      const [, type, flags, outPathLen, outPath, advName, lastAdvert, advLat, advLon] = conn.addOrUpdateContactCalls[0];
      expect(type).toBe(AdvType.Repeater);
      expect(flags).toBe(0xa1); // favourite + telemetry bits kept
      expect(outPathLen).toBe(0x41); // packed 2-byte-hash length kept
      expect(Array.from((outPath as Uint8Array).subarray(0, 2))).toEqual([0x41, 0x42]);
      expect(advName).toBe('North Hill');
      expect([lastAdvert, advLat, advLon]).toEqual([42, 1, 2]);
    });

    it('trusts the read-back when the ack errored but the device stored the name', async () => {
      const { backend, conn } = await makeBackend();
      conn.addOrUpdateContact = async (...args: any[]) => {
        conn.contactsResponse[0].advName = args[5];
        throw undefined; // meshcore.js rejects with no argument on Err
      };
      const resp = await backend.sendCommand('set_contact_name', { public_key: KEY_HEX, name: 'North Hill' });
      expect(resp.success).toBe(true);
    });

    it('fails when the read-back shows the name was not stored', async () => {
      const { backend, conn } = await makeBackend();
      conn.addOrUpdateContact = async () => { /* device ignored the write */ };
      const resp = await backend.sendCommand('set_contact_name', { public_key: KEY_HEX, name: 'North Hill' });
      expect(resp.success).toBe(false);
      expect(resp.error).toMatch(/not confirmed on device/i);
    });

    it('rejects a name longer than the firmware 31-byte limit without writing', async () => {
      const { backend, conn } = await makeBackend();
      const resp = await backend.sendCommand('set_contact_name', { public_key: KEY_HEX, name: 'x'.repeat(32) });
      expect(resp.success).toBe(false);
      expect(conn.addOrUpdateContactCalls).toHaveLength(0);
    });
  });

  // #4631: set_out_path must trust the DEVICE read-back, not the tag-less
  // Ok/Err ack that a concurrent command can cannibalise on a busy WiFi link.
  describe('set_out_path read-back verification (#4631)', () => {
    const KEY_HEX = 'abcdef' + '00'.repeat(29);
    const KEY = Uint8Array.from([0xab, 0xcd, 0xef, ...new Array(29).fill(0)]);

    async function makeBackendWithRepeater() {
      const backend = new MeshCoreNativeBackend('src-1', {
        connectionType: 'serial',
        serialPort: '/dev/ttyUSB0',
      });
      await backend.connect();
      const conn = lastInstanceRef.current as MockConnection;
      conn.contactsResponse = [
        { publicKey: KEY, type: AdvType.Repeater, flags: 0xa0, outPathLen: 0xff, outPath: new Uint8Array(64), advName: 'Rptr', lastAdvert: 42, advLat: 1, advLon: 2 },
      ];
      return { backend, conn };
    }

    // Simulate the device persisting the path (mutating the contact record the
    // mock's getContacts hands back).
    const storeOnContact = (contact: any, path: Uint8Array) => {
      contact.outPathLen = path.length;
      contact.outPath = new Uint8Array(64);
      contact.outPath.set(path);
    };

    it('succeeds when the device stored the path AND the ack was clean', async () => {
      const { backend, conn } = await makeBackendWithRepeater();
      conn.setContactPath = async (contact: any, path: Uint8Array) => { storeOnContact(contact, path); };
      const resp = await backend.sendCommand('set_out_path', { public_key: KEY_HEX, out_path: [0xa3, 0x7f], hash_bytes: 1 });
      expect(resp.success).toBe(true);
      expect(resp.data).toEqual(expect.objectContaining({ verified: true }));
    });

    it('succeeds when the write ack ERRORED but the device stored the path anyway (the #4631 bug)', async () => {
      const { backend, conn } = await makeBackendWithRepeater();
      // Device applied the write, but its Ok was lost / a foreign Err rejected
      // the tag-less ack — the exact WiFi-companion failure. Read-back rescues it.
      conn.setContactPath = async (contact: any, path: Uint8Array) => {
        storeOnContact(contact, path);
        throw new Error('Err');
      };
      const resp = await backend.sendCommand('set_out_path', { public_key: KEY_HEX, out_path: [0xa3, 0x7f], hash_bytes: 1 });
      expect(resp.success).toBe(true);
      expect(resp.data).toEqual(expect.objectContaining({ verified: true }));
    });

    it('fails honestly when the device did NOT store the path (genuine reject)', async () => {
      const { backend, conn } = await makeBackendWithRepeater();
      conn.setContactPath = async () => { throw new Error('Err'); }; // no store
      const resp = await backend.sendCommand('set_out_path', { public_key: KEY_HEX, out_path: [0xa3, 0x7f], hash_bytes: 1 });
      expect(resp.success).toBe(false);
      expect(resp.error).toMatch(/not confirmed on device/i);
    });

    it('packs the length for a 2-byte hash width and verifies the stored value', async () => {
      const { backend, conn } = await makeBackendWithRepeater();
      // 2-byte hashes, 1 hop → packedLen = ((2-1)<<6) | 1 = 0x41. The mock stores
      // exactly what addOrUpdateContact was handed.
      conn.addOrUpdateContact = async (...args: any[]) => {
        const [, , , outPathLen, outPath] = args;
        const contact = conn.contactsResponse.find((ct: any) => Buffer.from(ct.publicKey).equals(Buffer.from(KEY)));
        contact.outPathLen = outPathLen;
        contact.outPath = outPath;
      };
      const resp = await backend.sendCommand('set_out_path', { public_key: KEY_HEX, out_path: [0xa3, 0x7f], hash_bytes: 2 });
      expect(resp.success).toBe(true);
      expect(resp.data).toEqual(expect.objectContaining({ verified: true }));
    });
  });

  it('set_contact_favorite clears flags bit 0 while preserving the upper bits', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const key = Uint8Array.from([0xab, 0xcd, 0xef, ...new Array(29).fill(0)]);
    conn.contactsResponse = [
      { publicKey: key, type: AdvType.Chat, flags: 0xa1, outPathLen: 0, outPath: new Uint8Array(64), advName: 'X', lastAdvert: 1, advLat: 0, advLon: 0 },
    ];

    const resp = await backend.sendCommand('set_contact_favorite', {
      public_key: 'abcdef' + '00'.repeat(29),
      favorite: false,
    });
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual(expect.objectContaining({ favorite: false, flags: 0xa0 }));
    expect(conn.addOrUpdateContactCalls[0][2]).toBe(0xa0);
  });

  it('set_contact_favorite is a no-op write when the bit is already in the desired state', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.contactsResponse = [
      { publicKey: Uint8Array.from([0xab, 0xcd, 0xef, ...new Array(29).fill(0)]), type: AdvType.Chat, flags: 0x01, outPathLen: 0, outPath: new Uint8Array(64), advName: 'Y', lastAdvert: 1, advLat: 0, advLon: 0 },
    ];

    const resp = await backend.sendCommand('set_contact_favorite', {
      public_key: 'abcdef' + '00'.repeat(29),
      favorite: true,
    });
    expect(resp.success).toBe(true);
    expect(conn.addOrUpdateContactCalls).toHaveLength(0);
  });

  it('set_contacts_favorite applies many favourites with a single getContacts read', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const keyA = Uint8Array.from([0xab, 0xcd, 0xef, ...new Array(29).fill(0)]);
    const keyB = Uint8Array.from([0x11, 0x22, 0x33, ...new Array(29).fill(0)]);
    conn.contactsResponse = [
      { publicKey: keyA, type: AdvType.Chat, flags: 0xa0, outPathLen: 0, outPath: new Uint8Array(64), advName: 'A', lastAdvert: 1, advLat: 0, advLon: 0 },
      { publicKey: keyB, type: AdvType.Chat, flags: 0x01, outPathLen: 0, outPath: new Uint8Array(64), advName: 'B', lastAdvert: 1, advLat: 0, advLon: 0 },
    ];
    // Count getContacts round-trips.
    let getContactsCalls = 0;
    const origGet = conn.getContacts.bind(conn);
    conn.getContacts = async () => { getContactsCalls++; return origGet(); };

    const resp = await backend.sendCommand('set_contacts_favorite', {
      favorites: [
        { public_key: 'abcdef' + '00'.repeat(29), favorite: true },   // 0xa0 -> 0xa1 (changed)
        { public_key: '112233' + '00'.repeat(29), favorite: true },   // 0x01 -> 0x01 (no-op)
        { public_key: 'ff'.repeat(32), favorite: true },              // not in table -> missing
      ],
    });
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual(expect.objectContaining({ updated: 1, missing: ['ff'.repeat(32)] }));
    // Only the changed contact was re-sent, and the device list was read once.
    expect(conn.addOrUpdateContactCalls).toHaveLength(1);
    expect(conn.addOrUpdateContactCalls[0][2]).toBe(0xa1);
    expect(getContactsCalls).toBe(1);
  });

  it('set_contact_favorite fails when the contact is not in the device table', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.contactsResponse = [];

    const resp = await backend.sendCommand('set_contact_favorite', {
      public_key: 'abcdef' + '00'.repeat(29),
      favorite: true,
    });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/not in device contact list/i);
  });

  it('routes broadcast send_message to channel 0', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const resp = await backend.sendCommand('send_message', { text: 'hello world' });
    expect(resp.success).toBe(true);
    expect(conn.sentChannelMessages).toEqual([{ channel: 0, text: 'hello world' }]);
    // No explicit sender_timestamp (e.g. sendRoomPost, or any other caller that
    // doesn't need retry control) → the low-level path must NOT be taken (#5202).
    expect(conn.sendCommandSendChannelTxtMsgCalls).toHaveLength(0);
  });

  it('routes DM send_message to the resolved contact pubkey', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = Uint8Array.from([
      0xde, 0xad, 0xbe, 0xef, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    conn.contactsResponse = [{ publicKey: targetBytes, type: AdvType.Chat, advName: 'Bob' }];

    const resp = await backend.sendCommand('send_message', { text: 'dm', to: 'deadbeef' });
    expect(resp.success).toBe(true);
    expect(conn.sentTextMessages).toHaveLength(1);
    expect(conn.sentTextMessages[0].text).toBe('dm');
    // No explicit sender_timestamp (e.g. sendRoomPost, or any other caller that
    // doesn't need retry control) → the low-level path must NOT be taken (#5202).
    expect(conn.sendCommandSendTxtMsgCalls).toHaveLength(0);
  });

  it('DM send_message with explicit attempt/sender_timestamp bypasses sendTextMessage() and drives sendCommandSendTxtMsg directly (#5202)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = Uint8Array.from([
      0xde, 0xad, 0xbe, 0xef, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    conn.contactsResponse = [{ publicKey: targetBytes, type: AdvType.Chat, advName: 'Bob' }];
    conn.sentTxtMsgAckCrc = 0x1234;
    conn.sentTxtMsgEstTimeout = 9000;

    const resp = await backend.sendCommand('send_message', {
      text: 'retry dm',
      to: 'deadbeef',
      attempt: 2,
      sender_timestamp: 1_700_000_000,
    });

    expect(resp.success).toBe(true);
    // The library wrapper (which would mint a fresh timestamp / attempt=0) is
    // NOT used for this send.
    expect(conn.sentTextMessages).toHaveLength(0);
    // The low-level command is driven directly with the CALLER's values.
    expect(conn.sendCommandSendTxtMsgCalls).toHaveLength(1);
    expect(conn.sendCommandSendTxtMsgCalls[0].attempt).toBe(2);
    expect(conn.sendCommandSendTxtMsgCalls[0].senderTimestamp).toBe(1_700_000_000);
    expect(conn.sendCommandSendTxtMsgCalls[0].text).toBe('retry dm');
    // The firmware's Sent response is still surfaced to the caller.
    expect(resp.data).toEqual({ sent: true, expectedAckCrc: 0x1234, estTimeout: 9000 });
  });

  it('channel send_message with an explicit sender_timestamp bypasses sendChannelTextMessage() and drives sendCommandSendChannelTxtMsg directly (#5202)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('send_message', {
      text: 'retry chan',
      channel_idx: 1,
      sender_timestamp: 1_700_000_000,
    });

    expect(resp.success).toBe(true);
    expect(conn.sentChannelMessages).toHaveLength(0);
    expect(conn.sendCommandSendChannelTxtMsgCalls).toHaveLength(1);
    expect(conn.sendCommandSendChannelTxtMsgCalls[0].channelIdx).toBe(1);
    expect(conn.sendCommandSendChannelTxtMsgCalls[0].senderTimestamp).toBe(1_700_000_000);
    expect(conn.sendCommandSendChannelTxtMsgCalls[0].text).toBe('retry chan');
  });

  it('translates push events into bridge-shaped events', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    const events: any[] = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    // ContactMsgRecv
    conn.emit(ResponseCodes.ContactMsgRecv, {
      pubKeyPrefix: Uint8Array.from([1, 2, 3, 4, 5, 6]),
      pathLen: 1,
      txtType: 0,
      senderTimestamp: 1700000001,
      text: 'hi there',
    });
    // ChannelMsgRecv
    conn.emit(ResponseCodes.ChannelMsgRecv, {
      channelIdx: 0,
      pathLen: 0,
      txtType: 0,
      senderTimestamp: 1700000002,
      text: 'Alice: yo',
    });
    // PathUpdated
    conn.emit(PushCodes.PathUpdated, {
      publicKey: Uint8Array.from([
        0x11, 0x22, 0x33, 0x44, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ]),
    });
    // NewAdvert (manual-add mode)
    conn.emit(PushCodes.NewAdvert, {
      publicKey: Uint8Array.from([
        0xaa, 0xbb, 0xcc, 0xdd, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ]),
      type: AdvType.Chat,
      advName: 'Carol',
      advLat: 10_000_000,
      advLon: 20_000_000,
      lastAdvert: 555,
    });

    expect(events.map((e) => e.event_type)).toEqual([
      'contact_message',
      'channel_message',
      'contact_path_updated',
      'contact_added',
    ]);

    expect(events[0].data).toEqual(
      expect.objectContaining({
        pubkey_prefix: '010203040506',
        text: 'hi there',
        sender_timestamp: 1700000001,
      }),
    );
    expect(events[1].data).toEqual(
      expect.objectContaining({ channel_idx: 0, text: 'Alice: yo' }),
    );
    expect(events[2].data.public_key).toMatch(/^11223344/);
    expect(events[3].data).toEqual(
      expect.objectContaining({
        adv_name: 'Carol',
        latitude: 10,
        longitude: 20,
      }),
    );
  });

  // Build the wire frame meshcore.js receives, and replay it the way the
  // library does: 'rx' with the raw frame, then the decoded event whose text
  // went through a lossy UTF-8 decode (#5774).
  function emitRoomFrame(
    conn: MockConnection,
    opts: { prefix: number[]; body: string; tx?: number; skipRx?: boolean; senderPrefix?: number[]; plainArray?: boolean },
  ): void {
    const senderPrefix = opts.senderPrefix ?? [0x01, 0x02, 0x03, 0x04, 0x05, 0x06];
    const bodyBytes = new TextEncoder().encode(opts.body);
    const ts = 1700000099;
    const frame = Uint8Array.from([
      7, ...senderPrefix, 2, opts.tx ?? 2,
      ts & 0xff, (ts >> 8) & 0xff, (ts >> 16) & 0xff, (ts >>> 24) & 0xff,
      ...opts.prefix, ...bodyBytes,
    ]);
    // meshcore.js's serial and TCP transports assemble frames in a plain
    // number[] (readBuffer.slice), not a Uint8Array.
    if (!opts.skipRx) conn.emit('rx', opts.plainArray ? Array.from(frame) : frame);
    conn.emit(ResponseCodes.ContactMsgRecv, {
      pubKeyPrefix: Uint8Array.from(senderPrefix),
      pathLen: 2,
      txtType: opts.tx ?? 2,
      senderTimestamp: ts,
      text: new TextDecoder().decode(frame.subarray(13)),
    });
  }

  async function connectBackend() {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    const events: any[] = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();
    return { events, conn: lastInstanceRef.current as MockConnection };
  }

  it('routes SignedPlain (txtType=2) as room_message', async () => {
    const { events, conn } = await connectBackend();
    emitRoomFrame(conn, { prefix: [0x6a, 0x12, 0x34, 0x56], body: 'Hello from room!' });

    const room = events.filter((e) => e.event_type === 'room_message');
    expect(room).toHaveLength(1);
    expect(room[0].data.room_pubkey_prefix).toBe('010203040506');
    expect(room[0].data.author_pubkey_prefix).toBe('6a123456');
    expect(room[0].data.text).toBe('Hello from room!');
    expect(room[0].data.sender_timestamp).toBe(1700000099);
  });

  it.each([
    [[0x6a, 0xb2, 0xc4, 0xd8], '6ab2c4d8'],
    [[0xe1, 0x9c, 0xa7, 0xf0], 'e19ca7f0'],
    [[0xc5, 0x4d, 0x31, 0x9e], 'c54d319e'],
  ])('keeps author prefix bytes >= 0x80 intact (#5774): %j', async (prefix, hex) => {
    const { events, conn } = await connectBackend();
    emitRoomFrame(conn, { prefix, body: 'hi \u{1F44B} caf\u00e9' });
    const room = events.find((e) => e.event_type === 'room_message');
    expect(room.data.author_pubkey_prefix).toBe(hex);
    expect(room.data.text).toBe('hi \u{1F44B} caf\u00e9');
  });

  it('reads a room post from a serial frame delivered as a plain array', async () => {
    // A number[] frame used to throw "frame.subarray is not a function" inside
    // the listener, which crashed the server and lost every room post.
    const { events, conn } = await connectBackend();
    expect(() => emitRoomFrame(conn, { prefix: [0xe1, 0x9c, 0xa7, 0xf0], body: 'ciao caf\u00e9', plainArray: true })).not.toThrow();
    const room = events.find((e) => e.event_type === 'room_message');
    expect(room.data.author_pubkey_prefix).toBe('e19ca7f0');
    expect(room.data.text).toBe('ciao caf\u00e9');
  });

  it('leaves the author unknown when no raw frame was seen (#5774)', async () => {
    const { events, conn } = await connectBackend();
    emitRoomFrame(conn, { prefix: [0x6a, 0xb2, 0xc4, 0xd8], body: 'hello', skipRx: true });
    const room = events.find((e) => e.event_type === 'room_message');
    expect(room.data.author_pubkey_prefix).toBe('');
  });

  it('never reuses one frame for a later message (#5774)', async () => {
    const { events, conn } = await connectBackend();
    // Frame A is consumed by its own event; B arrives with no raw frame.
    emitRoomFrame(conn, { prefix: [0xe1, 0x9c, 0xa7, 0xf0], body: 'first' });
    emitRoomFrame(conn, { prefix: [0x6a, 0xb2, 0xc4, 0xd8], body: 'second', skipRx: true });
    const room = events.filter((e) => e.event_type === 'room_message');
    expect(room[0].data.author_pubkey_prefix).toBe('e19ca7f0');
    expect(room[1].data.author_pubkey_prefix).toBe('');
  });

  it('ignores a raw frame that belongs to a different message (#5774)', async () => {
    const { events, conn } = await connectBackend();
    // Raw frame from sender X, decoded event from sender Y.
    conn.emit('rx', Uint8Array.from([7, 9, 9, 9, 9, 9, 9, 2, 2, 0, 0, 0, 0, 0xe1, 0x9c, 0xa7, 0xf0, 0x68]));
    conn.emit(ResponseCodes.ContactMsgRecv, {
      pubKeyPrefix: Uint8Array.from([1, 2, 3, 4, 5, 6]),
      pathLen: 2,
      txtType: 2,
      senderTimestamp: 0,
      text: '\ufffd\ufffd\ufffd\ufffdh',
    });
    const room = events.find((e) => e.event_type === 'room_message');
    expect(room.data.author_pubkey_prefix).toBe('');
  });

  it('routes CliData (txtType=1) as cli_reply', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    const events: any[] = [];
    backend.on('event', (e) => events.push(e));
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    conn.emit(ResponseCodes.ContactMsgRecv, {
      pubKeyPrefix: Uint8Array.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]),
      pathLen: 1,
      txtType: 1, // CliData
      senderTimestamp: 1700000100,
      text: 'ver 1.2.3',
    });

    expect(events).toHaveLength(1);
    expect(events[0].event_type).toBe('cli_reply');
  });

  it('maps get_stats to snake_case bridge shape', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const resp = await backend.sendCommand('get_stats', { type: 'core' });
    expect(resp.success).toBe(true);
    // `errors` sits between uptime and queue_len in the Core stats payload.
    // The pinned meshcore.js used to skip it, so queue_len read the low byte
    // of errors and `errors` never surfaced at all (#5125).
    expect(resp.data).toEqual({ battery_mv: 4100, uptime_secs: 12345, errors: 7, queue_len: 3 });
  });

  it('core stats survive a device that omits errors/queue_len (#5125)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    // meshcore.js reports a short payload's trailing fields as null.
    conn.statsResponse = {
      type: StatsTypes.Core,
      data: { batteryMilliVolts: 4100, uptimeSecs: 12345, errors: null, queueLen: null },
    };
    const resp = await backend.sendCommand('get_stats', { type: 'core' });
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual({ battery_mv: 4100, uptime_secs: 12345, errors: undefined, queue_len: undefined });
  });

  it('get_status forwards the trailing RepeaterStats counters (#5125)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.contactsResponse = [{ publicKey: Uint8Array.from(Array.from({ length: 32 }, (_, i) => i + 1)) }];
    // firmware >= v1.8 appends total_rx_air_time_secs; >= v1.12 appends
    // n_recv_errors. meshcore.js only decodes them from upstream PR #37 on.
    conn.statusResolveValue = {
      batt_milli_volts: 4000,
      total_up_time_secs: 999,
      total_air_time_secs: 120,
      total_rx_air_time_secs: 456,
      n_recv_errors: 12,
    };
    const pubkeyHex = Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');
    const resp = await backend.sendCommand('get_status', { public_key: pubkeyHex });
    expect(resp.success).toBe(true);
    expect(resp.data).toMatchObject({
      air_time_secs: 120,
      rx_air_time_secs: 456,
      recv_errors: 12,
    });
  });

  it('get_status leaves the trailing counters undefined on pre-v1.8 firmware (#5125)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.contactsResponse = [{ publicKey: Uint8Array.from(Array.from({ length: 32 }, (_, i) => i + 1)) }];
    // Short payload — meshcore.js reports the absent trailing fields as null.
    conn.statusResolveValue = {
      batt_milli_volts: 4000,
      total_up_time_secs: 999,
      total_rx_air_time_secs: null,
      n_recv_errors: null,
    };
    const pubkeyHex = Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');
    const resp = await backend.sendCommand('get_status', { public_key: pubkeyHex });
    expect(resp.success).toBe(true);
    expect(resp.data.rx_air_time_secs).toBeUndefined();
    expect(resp.data.recv_errors).toBeUndefined();
  });

  it('maps get_device_time to { time }', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const resp = await backend.sendCommand('get_device_time', {});
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual({ time: 1700000000 });
  });

  it('device_query: splits NUL-separated remainder into model + version', async () => {
    // Newer Meshcore firmware packs the model name and a firmware-version
    // string as NUL-terminated segments into the DeviceInfo frame remainder.
    // The upstream meshcore.js library decodes the whole remainder as one
    // UTF-8 string, so we have to split it ourselves — otherwise the Info
    // panel's Model row shows "<model><NUL><version>" with unprintable boxes.
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.deviceQueryResponse = {
      firmwareVer: 4,
      firmware_build_date: '01 Jan 2026',
      manufacturerModel: 'Heltec V3\u0000v1.7.0\u0000',
    };

    const resp = await backend.sendCommand('device_query', {});
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual({
      'fw ver': 4,
      fw_build: '01 Jan 2026',
      model: 'Heltec V3',
      ver: 'v1.7.0',
    });
  });

  it('device_query: handles plain model with no trailing version string', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.deviceQueryResponse = {
      firmwareVer: 3,
      firmware_build_date: '12 Mar 2025',
      manufacturerModel: 'RAK4631',
    };

    const resp = await backend.sendCommand('device_query', {});
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual({
      'fw ver': 3,
      fw_build: '12 Mar 2025',
      model: 'RAK4631',
      ver: undefined,
    });
  });

  it('device_query: empty manufacturerModel falls back to empty model + undefined ver', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.deviceQueryResponse = {
      firmwareVer: 2,
      firmware_build_date: '01 Jan 2024',
      manufacturerModel: '',
    };

    const resp = await backend.sendCommand('device_query', {});
    expect(resp.success).toBe(true);
    expect(resp.data.model).toBe('');
    expect(resp.data.ver).toBeUndefined();
  });

  it('device_query: manufacturerModel that is only NUL padding yields empty model', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.deviceQueryResponse = {
      firmwareVer: 5,
      firmware_build_date: '01 May 2026',
      manufacturerModel: '\u0000\u0000\u0000',
    };

    const resp = await backend.sendCommand('device_query', {});
    expect(resp.success).toBe(true);
    expect(resp.data.model).toBe('');
    expect(resp.data.ver).toBeUndefined();
  });

  it('routes telemetry/advert-loc commands to fork helpers', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const policyResp = await backend.sendCommand('set_advert_loc_policy', { policy: 1 });
    expect(policyResp.success).toBe(true);
    expect(conn.setAdvertLocPolicyCalls).toEqual([1]);

    const baseResp = await backend.sendCommand('set_telemetry_mode_base', { mode: 'always' });
    expect(baseResp.success).toBe(true);
    expect(conn.setTelemetryModeBaseCalls).toEqual([2]);

    const locResp = await backend.sendCommand('set_telemetry_mode_loc', { mode: 'device' });
    expect(locResp.success).toBe(true);
    expect(conn.setTelemetryModeLocCalls).toEqual([1]);

    const envResp = await backend.sendCommand('set_telemetry_mode_env', { mode: 'never' });
    expect(envResp.success).toBe(true);
    expect(conn.setTelemetryModeEnvCalls).toEqual([0]);
  });

  it('set_other_params forwards all fields atomically in one SetOtherParams frame (#3904)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    // Raw 2-bit telemetry values pass straight through (no string conversion).
    const resp = await backend.sendCommand('set_other_params', {
      manualAddContacts: 1,
      telemetryModeBase: 2,
      telemetryModeLoc: 1,
      telemetryModeEnv: 0,
      advLocPolicy: 1,
    });
    expect(resp.success).toBe(true);
    // P8a #6257: one raw frame [38][manual raw byte][telemetry packed][advLoc];
    // the device reports manual=1, so bit 0 stays set and no other bits appear.
    expect(conn.setOtherParamsCalls).toEqual([]);
    expect(conn.rawFrames).toHaveLength(1);
    expect(Array.from(conn.rawFrames[0])).toEqual([38, 1, 2 | (1 << 2), 1]);
  });

  // Regression: issue #3352 — MeshCore's wire protocol expects fixed-point
  // microdegrees (deg × 1e6). Passing raw decimal degrees to setAdvertLatLong
  // (which writes via DataView.setInt32) truncated to the integer degree, saving
  // coordinates ~6 decimal places off.
  it('set_coords converts decimal degrees to fixed-point microdegrees before sending to device', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_coords', { lat: 40.712776, lon: -74.005974 });
    expect(resp.success).toBe(true);

    // Device must receive microdegrees, NOT the truncated integer degree (40, -74).
    expect(conn.setAdvertLatLongCalls).toHaveLength(1);
    expect(conn.setAdvertLatLongCalls[0]).toEqual([40712776, -74005974]);

    // Cache mirrors the same fixed-point values so the UI and device agree.
    const selfResp = await backend.sendCommand('get_self_info', {});
    expect(selfResp.data?.latitude).toBeCloseTo(40.712776, 5);
    expect(selfResp.data?.longitude).toBeCloseTo(-74.005974, 5);
  });

  it('decodes request_telemetry response with the local Cayenne-LPP decoder', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.contactsResponse = [
      {
        publicKey: Uint8Array.from([
          0x01, 0x02, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ]),
        advName: 'Target',
        type: AdvType.Chat,
      },
    ];

    const resp = await backend.sendCommand('request_telemetry', { public_key: '01020304' });
    expect(resp.success).toBe(true);
    expect(Array.isArray(resp.data.records)).toBe(true);
    expect(resp.data.records[0]).toEqual({ channel: 1, type: 116, value: 4.1 });
  });

  it('times out long-running commands', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    // Hang getDeviceTime by replacing it.
    conn.getDeviceTime = () => new Promise(() => { /* never resolves */ });

    const resp = await backend.sendCommand('get_device_time', {}, 50);
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/timeout/i);
  });

  // ---------- radio commands ----------

  it('set_radio scales MHz/kHz floats to wire-format kHz/Hz integers', async () => {
    // Regression for issue #3048: the meshcore.js wire protocol writes radioFreq
    // as a uint32 in kHz and radioBw as a uint32 in Hz. Passing the UI's MHz/kHz
    // floats raw to writeUInt32LE truncates them and the device rejects the frame,
    // so the user sees a "Failed to update radio params" toast.
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_radio', {
      freq: 910.525,
      bw: 62.5,
      sf: 7,
      cr: 5,
    });
    expect(resp.success).toBe(true);
    expect(conn.setRadioParamsCalls).toEqual([[910525, 62500, 7, 5]]);

    // The bridge-shaped get_self_info readback should keep UI units (MHz/kHz).
    const after = await backend.sendCommand('get_self_info', {});
    expect(after.data?.radio_freq).toBe(910.525);
    expect(after.data?.radio_bw).toBe(62.5);
    expect(after.data?.radio_sf).toBe(7);
    expect(after.data?.radio_cr).toBe(5);
  });

  // ---------- channel commands ----------

  it('get_channels maps meshcore.js rows to snake_case bridge shape with hex secret', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.channelsResponse = [
      {
        channelIdx: 0,
        name: 'Public',
        secret: Uint8Array.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99]),
      },
      {
        channelIdx: 1,
        name: 'Private',
        secret: new Uint8Array(16),
      },
    ];

    const resp = await backend.sendCommand('get_channels', {});
    expect(resp.success).toBe(true);
    expect(resp.data).toEqual([
      { channel_idx: 0, name: 'Public', secret_hex: 'aabbccddeeff00112233445566778899' },
      { channel_idx: 1, name: 'Private', secret_hex: '00'.repeat(16) },
    ]);
  });

  it('set_channel passes idx + name + decoded 16-byte secret to the connection', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_channel', {
      idx: 2,
      name: 'New',
      secret_hex: 'aabbccddeeff00112233445566778899',
    });
    expect(resp.success).toBe(true);
    expect(conn.setChannelCalls).toHaveLength(1);
    expect(conn.setChannelCalls[0].idx).toBe(2);
    expect(conn.setChannelCalls[0].name).toBe('New');
    expect(conn.setChannelCalls[0].secret.length).toBe(16);
    expect(Array.from(conn.setChannelCalls[0].secret).map((b) => b.toString(16).padStart(2, '0')).join(''))
      .toBe('aabbccddeeff00112233445566778899');
  });

  it('set_channel rejects a non-16-byte secret', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();

    const resp = await backend.sendCommand('set_channel', {
      idx: 0,
      name: 'TooShort',
      secret_hex: 'aabb', // 1 byte, not 16
    });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/must be 16 bytes/);
  });

  it('set_channel rejects an out-of-range index', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();

    const resp = await backend.sendCommand('set_channel', {
      idx: 999,
      name: 'OutOfRange',
      secret_hex: '00'.repeat(16),
    });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/Invalid channel index/);
  });

  it('delete_channel passes idx to the connection', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('delete_channel', { idx: 4 });
    expect(resp.success).toBe(true);
    expect(conn.deleteChannelCalls).toEqual([4]);
  });

  it('get_contacts surfaces out_path and path_len from meshcore.js', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const pubKey = new Uint8Array(32);
    pubKey[0] = 0xaa; pubKey[1] = 0xbb;
    const outPath = new Uint8Array(64);
    outPath[0] = 0xa3; outPath[1] = 0x7f; outPath[2] = 0x02;
    conn.contactsResponse = [
      {
        publicKey: pubKey, type: AdvType.Chat, advName: 'Bob',
        outPath, outPathLen: 3,
        advLat: 0, advLon: 0, lastAdvert: 1700000000,
      },
      // Unknown path: firmware sentinel 0xFF arrives as -1 over meshcore.js Int8 read.
      {
        publicKey: pubKey, type: AdvType.Chat, advName: 'Alice',
        outPath: new Uint8Array(64), outPathLen: -1,
        advLat: 0, advLon: 0, lastAdvert: 1700000001,
      },
      // Zero-hop direct neighbour.
      {
        publicKey: pubKey, type: AdvType.Chat, advName: 'Self',
        outPath: new Uint8Array(64), outPathLen: 0,
        advLat: 0, advLon: 0, lastAdvert: 1700000002,
      },
    ];

    const resp = await backend.sendCommand('get_contacts', {});
    expect(resp.success).toBe(true);
    expect(Array.isArray(resp.data)).toBe(true);
    expect(resp.data).toHaveLength(3);
    expect(resp.data[0]).toEqual(expect.objectContaining({ out_path: 'a3,7f,02', path_len: 3 }));
    expect(resp.data[1]).toEqual(expect.objectContaining({ out_path: null, path_len: null }));
    expect(resp.data[2]).toEqual(expect.objectContaining({ out_path: '', path_len: 0 }));
  });

  it('get_contacts decodes 2-byte hash paths correctly (issue #3421)', async () => {
    // Firmware with PATH_HASH_SIZE=2 stores outPathLen as a packed byte:
    // top 2 bits = hash_size-1 (0x01 for 2 bytes), bottom 6 bits = hop count.
    // 4 hops with 2-byte hashes: (1 << 6) | 4 = 0x44 = 68.
    // Before the fix, this was treated as 68 byte-count with 1-byte hashes,
    // reading all 64 bytes and producing 8 non-zero hops instead of 4.
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const pubKey = new Uint8Array(32);
    pubKey[0] = 0xcc;
    const outPath = new Uint8Array(64);
    // 4 hops × 2 bytes: 8542 8960 8940 8920
    outPath[0] = 0x85; outPath[1] = 0x42;
    outPath[2] = 0x89; outPath[3] = 0x60;
    outPath[4] = 0x89; outPath[5] = 0x40;
    outPath[6] = 0x89; outPath[7] = 0x20;
    conn.contactsResponse = [{
      publicKey: pubKey, type: AdvType.Chat, advName: 'Carol',
      outPath, outPathLen: 68, // packed: (1 << 6) | 4 = 68
      advLat: 0, advLon: 0, lastAdvert: 1700000000,
    }];

    const resp = await backend.sendCommand('get_contacts', {});
    expect(resp.success).toBe(true);
    expect(resp.data[0]).toEqual(expect.objectContaining({
      out_path: '8542,8960,8940,8920',
      path_len: 4,
    }));
  });

  it.each([
    // [label, raw outPathLen as meshcore.js reads it (Int8), bytes, expected hex]
    ['1-byte', 0x03, [0xa3, 0x7f, 0x02], 'a3,7f,02'],
    ['2-byte', 0x42, [0xa3, 0xf2, 0x7f, 0x01], 'a3f2,7f01'],
    ['3-byte (negative Int8)', 0x82 - 256, [0xa3, 0xf2, 0x10, 0x7f, 0x01, 0x22], 'a3f210,7f0122'],
  ])('get_contacts decodes a %s hash path (#5554)', async (_label, rawLen, bytes, hex) => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const pubKey = new Uint8Array(32);
    pubKey[0] = 0xcc;
    const outPath = new Uint8Array(64);
    outPath.set(bytes as number[]);
    conn.contactsResponse = [{
      publicKey: pubKey, type: AdvType.Chat, advName: 'Carol',
      outPath, outPathLen: rawLen,
      advLat: 0, advLon: 0, lastAdvert: 1700000000,
    }];
    const resp = await backend.sendCommand('get_contacts', {});
    expect(resp.success).toBe(true);
    expect(resp.data[0]).toEqual(expect.objectContaining({
      out_path: hex,
      path_len: (hex as string).split(',').length,
    }));
  });

  it('get_contacts treats 0xFF read as -1 as flood (unknown path)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const pubKey = new Uint8Array(32);
    pubKey[0] = 0xcc;
    conn.contactsResponse = [{
      publicKey: pubKey, type: AdvType.Chat, advName: 'Carol',
      outPath: new Uint8Array(64), outPathLen: -1,
      advLat: 0, advLon: 0, lastAdvert: 1700000000,
    }];
    const resp = await backend.sendCommand('get_contacts', {});
    expect(resp.data[0]).toEqual(expect.objectContaining({ out_path: null, path_len: null }));
  });

  it('reset_path forwards the resolved pubkey to the connection', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = new Uint8Array(32);
    targetBytes[0] = 0xde; targetBytes[1] = 0xad; targetBytes[2] = 0xbe; targetBytes[3] = 0xef;
    conn.contactsResponse = [{ publicKey: targetBytes, type: AdvType.Chat, advName: 'Bob' }];

    const resp = await backend.sendCommand('reset_path', { public_key: 'deadbeef' });
    expect(resp.success).toBe(true);
    expect(conn.resetPathCalls).toHaveLength(1);
    expect(Array.from(conn.resetPathCalls[0]).slice(0, 4)).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });

  it('reset_path returns an error when the contact cannot be resolved', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();

    const resp = await backend.sendCommand('reset_path', { public_key: 'cafebabe' });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/Reset-path target not found/);
  });

  it('share_contact forwards the resolved pubkey to the connection', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = new Uint8Array(32);
    targetBytes[0] = 0xfe; targetBytes[1] = 0xed; targetBytes[2] = 0xfa; targetBytes[3] = 0xce;
    conn.contactsResponse = [{ publicKey: targetBytes, type: AdvType.Chat, advName: 'Carol' }];

    const resp = await backend.sendCommand('share_contact', { public_key: 'feedface' });
    expect(resp.success).toBe(true);
    expect(conn.shareContactCalls).toHaveLength(1);
    expect(Array.from(conn.shareContactCalls[0]).slice(0, 4)).toEqual([0xfe, 0xed, 0xfa, 0xce]);
  });

  it('share_contact returns an error when the contact cannot be resolved', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();

    const resp = await backend.sendCommand('share_contact', { public_key: 'cafebabe' });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/Share-contact target not found/);
  });

  it('set_out_path forwards the resolved contact and path bytes to setContactPath', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = new Uint8Array(32);
    targetBytes[0] = 0xab; targetBytes[1] = 0xcd; targetBytes[2] = 0xef; targetBytes[3] = 0x01;
    // setContactPath needs the full contact object so it can preserve
    // type/flags/name/advert timestamp/lat/lon — verify it's the one
    // returned by getContacts(), not a synthesised stub.
    const fullContact = {
      publicKey: targetBytes,
      type: AdvType.Chat,
      flags: 0,
      outPathLen: 0xff,
      outPath: new Uint8Array(64),
      advName: 'Bob',
      lastAdvert: 1700000000,
      advLat: 10_000_000,
      advLon: 20_000_000,
      lastMod: 1700000000,
    };
    conn.contactsResponse = [fullContact];

    const pathBytes = Uint8Array.from([0xa3, 0x7f, 0x02]);
    const resp = await backend.sendCommand('set_out_path', {
      public_key: 'abcdef01' + '0'.repeat(56),
      out_path: pathBytes,
    });

    expect(resp.success).toBe(true);
    expect(conn.setContactPathCalls).toHaveLength(1);
    expect(conn.setContactPathCalls[0].contact).toBe(fullContact);
    expect(Array.from(conn.setContactPathCalls[0].path)).toEqual([0xa3, 0x7f, 0x02]);
    // 1-byte width keeps the proven library path, never the packed bypass.
    expect(conn.addOrUpdateContactCalls).toHaveLength(0);
  });

  it('set_out_path packs out_path_len for a 2-byte-width path via addOrUpdateContact', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = new Uint8Array(32);
    targetBytes[0] = 0xab; targetBytes[1] = 0xcd; targetBytes[2] = 0xef; targetBytes[3] = 0x01;
    const fullContact = {
      publicKey: targetBytes,
      type: AdvType.Chat,
      flags: 0,
      outPathLen: 0xff,
      outPath: new Uint8Array(64),
      advName: 'Bob',
      lastAdvert: 1700000000,
      advLat: 10_000_000,
      advLon: 20_000_000,
      lastMod: 1700000000,
    };
    conn.contactsResponse = [fullContact];

    // Two 2-byte hops: a3f2, 7f01 → 4 flat bytes, hop_count 2.
    const pathBytes = Uint8Array.from([0xa3, 0xf2, 0x7f, 0x01]);
    const resp = await backend.sendCommand('set_out_path', {
      public_key: 'abcdef01' + '0'.repeat(56),
      out_path: pathBytes,
      hash_bytes: 2,
    });

    expect(resp.success).toBe(true);
    // Multi-byte width must bypass the library's plain-count setContactPath.
    expect(conn.setContactPathCalls).toHaveLength(0);
    expect(conn.addOrUpdateContactCalls).toHaveLength(1);
    const args = conn.addOrUpdateContactCalls[0];
    // addOrUpdateContact(publicKey, type, flags, outPathLen, outPath, advName, lastAdvert, advLat, advLon)
    const packedLen = args[3];
    const outPath = args[4] as Uint8Array;
    // packed = ((2-1)<<6) | hop_count(2) = 0x42 (66)
    expect(packedLen).toBe(0x42);
    expect(Array.from(outPath.slice(0, 4))).toEqual([0xa3, 0xf2, 0x7f, 0x01]);
    expect(outPath.length).toBe(64);
    expect(args[1]).toBe(fullContact.type); // preserves contact fields
    expect(args[5]).toBe('Bob');
  });

  it('set_out_path accepts a 3-byte-width path whose read-back arrives as a negative Int8 (#5554)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = new Uint8Array(32);
    targetBytes[0] = 0xab; targetBytes[1] = 0xcd; targetBytes[2] = 0xef; targetBytes[3] = 0x01;
    const fullContact = {
      publicKey: targetBytes,
      type: AdvType.Chat,
      flags: 0,
      outPathLen: -1,
      outPath: new Uint8Array(64),
      advName: 'Bob',
      lastAdvert: 1700000000,
      advLat: 10_000_000,
      advLon: 20_000_000,
      lastMod: 1700000000,
    };
    conn.contactsResponse = [fullContact];

    // Three 3-byte hops → 9 bytes, packed = (2<<6)|3 = 0x83.
    const pathBytes = Uint8Array.from([0xa3, 0xf2, 0x10, 0x7f, 0x01, 0x22, 0x55, 0x66, 0x77]);
    const resp = await backend.sendCommand('set_out_path', {
      public_key: 'abcdef01' + '0'.repeat(56),
      out_path: pathBytes,
      hash_bytes: 3,
    });

    expect(resp.success).toBe(true);
    expect(conn.addOrUpdateContactCalls).toHaveLength(1);
    expect(conn.addOrUpdateContactCalls[0][3]).toBe(0x83);
    // The mock read it back signed, exactly like meshcore.js.
    expect(fullContact.outPathLen).toBe(0x83 - 256);

    // And get_contacts renders the stored path, not flood/unknown.
    const contacts = await backend.sendCommand('get_contacts', {});
    expect(contacts.data[0]).toEqual(expect.objectContaining({
      out_path: 'a3f210,7f0122,556677',
      path_len: 3,
    }));
  });

  it('set_out_path still fails when the read-back shows a different stored length', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = new Uint8Array(32);
    targetBytes[0] = 0xab; targetBytes[1] = 0xcd; targetBytes[2] = 0xef; targetBytes[3] = 0x01;
    const fullContact = {
      publicKey: targetBytes, type: AdvType.Chat, flags: 0, outPathLen: -1,
      outPath: new Uint8Array(64), advName: 'Bob', lastAdvert: 1700000000,
      advLat: 0, advLon: 0, lastMod: 1700000000,
    };
    conn.contactsResponse = [fullContact];
    // Device "stores" a 2-byte width instead of the requested 3-byte one.
    conn.addOrUpdateContact = async (...args: any[]) => {
      conn.addOrUpdateContactCalls.push(args);
      fullContact.outPathLen = 0x43;
      fullContact.outPath = args[4];
    };

    const resp = await backend.sendCommand('set_out_path', {
      public_key: 'abcdef01' + '0'.repeat(56),
      out_path: Uint8Array.from([0xa3, 0xf2, 0x10, 0x7f, 0x01, 0x22, 0x55, 0x66, 0x77]),
      hash_bytes: 3,
    });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/not confirmed on device/);
  });

  it('set_out_path rejects oversize paths (>64 bytes)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    const targetBytes = new Uint8Array(32);
    targetBytes[0] = 0xab;
    conn.contactsResponse = [{ publicKey: targetBytes, type: AdvType.Chat, advName: 'Bob' }];

    const tooLong = new Uint8Array(65);
    const resp = await backend.sendCommand('set_out_path', {
      public_key: 'ab' + '0'.repeat(62),
      out_path: tooLong,
    });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/out_path too long/);
    expect(conn.setContactPathCalls).toHaveLength(0);
  });

  it('set_out_path returns an error when the contact is missing from the device list', async () => {
    const backend = new MeshCoreNativeBackend('src-1', {
      connectionType: 'serial',
      serialPort: '/dev/ttyUSB0',
    });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    // Backend can resolve the pubkey from the 64-char hex form even
    // without a contact match — but setContactPath needs the full
    // contact object, so the second lookup against getContacts() should
    // produce the "not in device contact list" error.
    conn.contactsResponse = [];

    const resp = await backend.sendCommand('set_out_path', {
      public_key: 'a'.repeat(64),
      out_path: Uint8Array.from([0x01]),
    });
    expect(resp.success).toBe(false);
    expect(resp.error).toMatch(/Set-out-path target not in device contact list/);
  });

  // ---- flood scope (#3667 / #4932) ----

  it('set_flood_scope with a named region derives the sha256 transport key', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_flood_scope', { region: 'muenchen' });
    expect(resp.success).toBe(true);
    expect(conn.setFloodScopeCalls).toHaveLength(1);
    expect(conn.setFloodScopeCalls[0]).toHaveLength(16);
    expect(conn.clearFloodScopeCalls).toBe(0);
    expect(conn.rawFrames).toHaveLength(0);
  });

  it('set_flood_scope with null region clears the scope (revert to node default)', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_flood_scope', { region: null });
    expect(resp.success).toBe(true);
    expect(conn.clearFloodScopeCalls).toBe(1);
    expect(conn.rawFrames).toHaveLength(0);
  });

  it('set_flood_scope unscoped degrades to clear on pre-v12 firmware (#4932)', async () => {
    // Default mock firmwareVer is 4 — no transient-unscoped command exists, so
    // it must fall back to clearFloodScope (node default) and report degraded.
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_flood_scope', { unscoped: true });
    expect(resp.success).toBe(true);
    expect(resp.data?.degraded).toBe(true);
    expect(conn.clearFloodScopeCalls).toBe(1);
    expect(conn.rawFrames).toHaveLength(0); // no raw [54,1] on old firmware
  });

  it('set_flood_scope unscoped sends the raw [54,0x01] frame on v12+ firmware (#4932)', async () => {
    lastInstanceRef = installMockModule(MockConnectionV12) as any;
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_flood_scope', { unscoped: true });
    expect(resp.success).toBe(true);
    expect(resp.data?.unscoped).toBe(true);
    expect(conn.rawFrames).toHaveLength(1);
    expect(Array.from(conn.rawFrames[0])).toEqual([54, 0x01]); // CMD_SET_FLOOD_SCOPE, sub-command 1
    expect(conn.clearFloodScopeCalls).toBe(0);
    expect(conn.setFloodScopeCalls).toHaveLength(0);
  });

  // ---- default path hash size (#4945) ----

  it('set_path_hash_mode sends the raw [61,0,size-1] frame', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    for (const [size, mode] of [[1, 0], [2, 1], [3, 2]] as const) {
      conn.rawFrames.length = 0;
      const resp = await backend.sendCommand('set_path_hash_mode', { size });
      expect(resp.success).toBe(true);
      expect(resp.data?.size).toBe(size);
      expect(conn.rawFrames).toHaveLength(1);
      // CMD_SET_PATH_HASH_MODE=61, reserved 0, mode=size-1.
      expect(Array.from(conn.rawFrames[0])).toEqual([61, 0, mode]);
    }
  });

  it('set_path_hash_mode rejects an out-of-range size without sending a frame', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;

    const resp = await backend.sendCommand('set_path_hash_mode', { size: 4 });
    expect(resp.success).toBe(false);
    expect(conn.rawFrames).toHaveLength(0);
  });

  // ---- MCOimg picture as group data (#6680) ----

  it('send_channel_data sends the raw flood frame [62][ch][0xFF][type LE][payload]', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.rawFrames.length = 0;

    const resp = await backend.sendCommand('send_channel_data', { channel_idx: 4, data_type: 0x0120, payload_hex: '05416c69636514aabb' });
    expect(resp.success).toBe(true);
    expect(conn.rawFrames).toHaveLength(1);
    expect(Array.from(conn.rawFrames[0])).toEqual([62, 4, 0xff, 0x20, 0x01, 0x05, 0x41, 0x6c, 0x69, 0x63, 0x65, 0x14, 0xaa, 0xbb]);
  });

  it('send_channel_data refuses a bad payload or one over 165 bytes without sending', async () => {
    const backend = new MeshCoreNativeBackend('src-1', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
    await backend.connect();
    const conn = lastInstanceRef.current as MockConnection;
    conn.rawFrames.length = 0;

    expect((await backend.sendCommand('send_channel_data', { channel_idx: 0, data_type: 0x0120, payload_hex: 'zz' })).success).toBe(false);
    expect((await backend.sendCommand('send_channel_data', { channel_idx: 0, data_type: 0, payload_hex: '00' })).success).toBe(false);
    expect((await backend.sendCommand('send_channel_data', { channel_idx: 0, data_type: 0x0120, payload_hex: '00'.repeat(166) })).success).toBe(false);
    expect(conn.rawFrames).toHaveLength(0);
  });
});

/** Firmware new enough (companion protocol v12) for the transient unscoped command. */
class MockConnectionV12 extends MockConnection {
  public deviceQueryResponse: any = {
    firmwareVer: 12,
    firmware_build_date: '01 Jan 2026',
    manufacturerModel: 'Heltec V3',
  };
}

describe('decodeOutPathLen (#5554)', () => {
  it('returns undefined when the field is absent', () => {
    expect(decodeOutPathLen(undefined)).toBeUndefined();
    expect(decodeOutPathLen(null)).toBeUndefined();
  });

  it('treats 0xFF (and its Int8 form -1) as OUT_PATH_UNKNOWN', () => {
    expect(decodeOutPathLen(0xff)).toBeNull();
    expect(decodeOutPathLen(-1)).toBeNull();
  });

  it('treats the reserved 4-byte width (top bits 11) as unknown', () => {
    expect(decodeOutPathLen(0xc2)).toBeNull();
    expect(decodeOutPathLen(0xc2 - 256)).toBeNull();
  });

  it('decodes 1-, 2- and 3-byte widths', () => {
    expect(decodeOutPathLen(0)).toEqual({ hopHashBytes: 1, hopCount: 0, byteCount: 0 });
    expect(decodeOutPathLen(0x05)).toEqual({ hopHashBytes: 1, hopCount: 5, byteCount: 5 });
    expect(decodeOutPathLen(0x44)).toEqual({ hopHashBytes: 2, hopCount: 4, byteCount: 8 });
    expect(decodeOutPathLen(0x83)).toEqual({ hopHashBytes: 3, hopCount: 3, byteCount: 9 });
  });

  it('unsigns a 3-byte width read as a negative Int8', () => {
    // 0x83 read by readInt8() = -125.
    expect(decodeOutPathLen(-125)).toEqual({ hopHashBytes: 3, hopCount: 3, byteCount: 9 });
    // 0x80 = 3-byte width, zero hops = direct.
    expect(decodeOutPathLen(-128)).toEqual({ hopHashBytes: 3, hopCount: 0, byteCount: 0 });
  });
});

describe('encodeOutPathLen', () => {
  it('packs firmware-style: ((width - 1) << 6) | hops', () => {
    expect(encodeOutPathLen(0, 1)).toBe(0x00);
    expect(encodeOutPathLen(5, 1)).toBe(0x05);
    expect(encodeOutPathLen(4, 2)).toBe(0x44);
    expect(encodeOutPathLen(3, 3)).toBe(0x83);
  });

  it('defaults to 1-byte hashes', () => {
    expect(encodeOutPathLen(7)).toBe(0x07);
  });

  it('packs no route as OUT_PATH_UNKNOWN (0xFF)', () => {
    expect(OUT_PATH_UNKNOWN).toBe(0xff);
    expect(encodeOutPathLen(null)).toBe(0xff);
    expect(encodeOutPathLen(undefined)).toBe(0xff);
  });

  it('packs the longest path each width can hold in 64 bytes', () => {
    expect(encodeOutPathLen(63, 1)).toBe(0x3f); // 63 bytes
    expect(encodeOutPathLen(32, 2)).toBe(0x40 | 32); // 64 bytes
    expect(encodeOutPathLen(21, 3)).toBe(0x80 | 21); // 63 bytes
  });

  it('refuses what firmware isValidPathLen refuses, as 0xFF', () => {
    expect(encodeOutPathLen(64, 1)).toBe(0xff); // hop count needs 7 bits
    expect(encodeOutPathLen(33, 2)).toBe(0xff); // 66 bytes > MAX_PATH_SIZE
    expect(encodeOutPathLen(22, 3)).toBe(0xff); // 66 bytes > MAX_PATH_SIZE
    expect(encodeOutPathLen(2, 4)).toBe(0xff); // reserved width
    expect(encodeOutPathLen(2, 0)).toBe(0xff);
    expect(encodeOutPathLen(-1, 1)).toBe(0xff);
    expect(encodeOutPathLen(1.5, 1)).toBe(0xff);
  });

  it('round-trips every valid (width, hops) pair through decodeOutPathLen', () => {
    for (const width of [1, 2, 3] as const) {
      for (let hops = 0; hops * width <= 64 && hops <= 63; hops++) {
        const byte = encodeOutPathLen(hops, width);
        expect(byte).not.toBe(0xff);
        const expected = { hopHashBytes: width, hopCount: hops, byteCount: hops * width };
        expect(decodeOutPathLen(byte)).toEqual(expected);
        // meshcore.js reads the byte signed; the decoder must agree either way.
        expect(decodeOutPathLen((byte << 24) >> 24)).toEqual(expected);
      }
    }
  });

  it('round-trips every wire byte the decoder accepts', () => {
    for (let byte = 0; byte <= 0xff; byte++) {
      const d = decodeOutPathLen(byte);
      if (!d) continue;
      if (d.byteCount > 64) {
        // Decodable, but firmware would refuse it: never re-emit it.
        expect(encodeOutPathLen(d.hopCount, d.hopHashBytes)).toBe(0xff);
      } else {
        expect(encodeOutPathLen(d.hopCount, d.hopHashBytes)).toBe(byte);
      }
    }
  });
});

describe('formatOutPath', () => {
  it('returns nulls for the OUT_PATH_UNKNOWN sentinel (0xFF or -1)', () => {
    expect(formatOutPath(new Uint8Array(64), 0xff)).toEqual({ outPathHex: null, pathLen: null });
    expect(formatOutPath(new Uint8Array(64), -1)).toEqual({ outPathHex: null, pathLen: null });
    expect(formatOutPath(undefined, undefined)).toEqual({ outPathHex: null, pathLen: null });
  });

  it('renders zero-hop direct as empty string with pathLen=0', () => {
    expect(formatOutPath(new Uint8Array(64), 0)).toEqual({ outPathHex: '', pathLen: 0 });
  });

  it('renders multi-hop path as comma-separated hex truncated to outPathLen', () => {
    const buf = new Uint8Array(64);
    buf[0] = 0xa3; buf[1] = 0x7f; buf[2] = 0x02; buf[3] = 0x10;
    expect(formatOutPath(buf, 3)).toEqual({ outPathHex: 'a3,7f,02', pathLen: 3 });
  });

  it('filters out 0x00 padding bytes and reports the real hop count (issue #3149)', () => {
    // Firmware sometimes reports outPathLen=64 with only a couple of real hops
    // and the rest of the buffer zero-padded. The displayed path should only
    // contain the real hops.
    const buf = new Uint8Array(64);
    buf[0] = 0xad; buf[1] = 0xb0;
    expect(formatOutPath(buf, 64)).toEqual({ outPathHex: 'ad,b0', pathLen: 2 });
  });

  it('strips interior 0x00 bytes from the hex chain', () => {
    const buf = new Uint8Array(64);
    buf[0] = 0xa3; buf[1] = 0x00; buf[2] = 0x7f; buf[3] = 0x00; buf[4] = 0x02;
    expect(formatOutPath(buf, 5)).toEqual({ outPathHex: 'a3,7f,02', pathLen: 3 });
  });

  it('returns empty string when every reported byte is 0x00 padding', () => {
    expect(formatOutPath(new Uint8Array(64), 8)).toEqual({ outPathHex: '', pathLen: 0 });
  });

  it('groups bytes into 2-byte hops when hopHashBytes=2', () => {
    const buf = new Uint8Array(64);
    buf[0] = 0xad; buf[1] = 0xb0; buf[2] = 0x12; buf[3] = 0x34;
    expect(formatOutPath(buf, 4, 2)).toEqual({ outPathHex: 'adb0,1234', pathLen: 2 });
  });

  it('groups bytes into 3-byte hops when hopHashBytes=3', () => {
    const buf = new Uint8Array(64);
    buf[0] = 0xad; buf[1] = 0xb0; buf[2] = 0x12; buf[3] = 0x34; buf[4] = 0x56; buf[5] = 0x78;
    expect(formatOutPath(buf, 6, 3)).toEqual({ outPathHex: 'adb012,345678', pathLen: 2 });
  });

  it('skips entirely-zero hop chunks at 2-byte width', () => {
    const buf = new Uint8Array(64);
    // Real hop at offset 0; zero-padded slot at offset 2; real hop at offset 4.
    buf[0] = 0xad; buf[1] = 0xb0; buf[4] = 0x12; buf[5] = 0x34;
    expect(formatOutPath(buf, 6, 2)).toEqual({ outPathHex: 'adb0,1234', pathLen: 2 });
  });

  it('preserves interior 0x00 bytes inside a wider hop chunk', () => {
    // 2-byte hop "ad00" is NOT all-zero — must be kept, not stripped.
    const buf = new Uint8Array(64);
    buf[0] = 0xad; buf[1] = 0x00; buf[2] = 0x00; buf[3] = 0xb0;
    expect(formatOutPath(buf, 4, 2)).toEqual({ outPathHex: 'ad00,00b0', pathLen: 2 });
  });

  it('discards a trailing partial hop that does not fit hopHashBytes', () => {
    const buf = new Uint8Array(64);
    buf[0] = 0xad; buf[1] = 0xb0; buf[2] = 0x12;  // 3 bytes, but hop width is 2
    expect(formatOutPath(buf, 3, 2)).toEqual({ outPathHex: 'adb0', pathLen: 1 });
  });
});

// ---------------- Heartbeat tests (manager-level, also using the mock) ----------------

import { MeshCoreManager, ConnectionType } from './meshcoreManager.js';

describe('MeshCoreManager heartbeat (native backend)', () => {
  beforeEach(() => {
    installMockModule(MockConnection);
  });
  afterEach(() => {
    __setMeshCoreModule(null);
    vi.useRealTimers();
  });

  it('default-disabled heartbeat: no timer, no state churn', async () => {
    const mgr = new MeshCoreManager('hb-src');
    const ok = await mgr.connect({
      connectionType: ConnectionType.SERIAL,
      serialPort: '/dev/ttyUSB0',
      firmwareType: 'companion',
    });
    expect(ok).toBe(true);
    expect(mgr.getHeartbeatStatus().state).toBe('connected');
    // No interval scheduled — give it a tick and confirm nothing increments.
    await new Promise((r) => setTimeout(r, 20));
    expect(mgr.getHeartbeatStatus().consecutiveFailures).toBe(0);
    expect(mgr.getHeartbeatStatus().lastSuccessfulProbeAt).toBeNull();
    await mgr.disconnect();
  });

  it('successful probes reset failure counter and emit heartbeat_ok', async () => {
    const mgr = new MeshCoreManager('hb-src');
    const ok = await mgr.connect({
      connectionType: ConnectionType.SERIAL,
      serialPort: '/dev/ttyUSB0',
      firmwareType: 'companion',
      heartbeatIntervalSeconds: 1,
      heartbeatTimeoutMs: 500,
    });
    expect(ok).toBe(true);
    const okEvents: any[] = [];
    mgr.on('heartbeat_ok', (e) => okEvents.push(e));

    // Wait a bit longer than one interval.
    await new Promise((r) => setTimeout(r, 1200));
    expect(okEvents.length).toBeGreaterThanOrEqual(1);
    expect(mgr.getHeartbeatStatus().consecutiveFailures).toBe(0);
    expect(mgr.getHeartbeatStatus().lastSuccessfulProbeAt).not.toBeNull();
    await mgr.disconnect();
  });

  it('disconnect() during heartbeat-active state clears timers and reconnect intent', async () => {
    const mgr = new MeshCoreManager('hb-src');
    await mgr.connect({
      connectionType: ConnectionType.SERIAL,
      serialPort: '/dev/ttyUSB0',
      firmwareType: 'companion',
      heartbeatIntervalSeconds: 1,
    });
    await mgr.disconnect();
    expect(mgr.getHeartbeatStatus().state).toBe('disconnected');
  });

  it('N consecutive probe failures → heartbeat_failed emitted N times and beginReconnect reached', async () => {
    // Install a mock where getDeviceTime() always throws so every heartbeat
    // probe returns { success: false } via sendCommand's catch wrapper.
    class FailingConnection extends MockConnection {
      async getDeviceTime(): Promise<{ epochSecs: number } | null> {
        throw new Error('simulated device timeout');
      }
    }
    const lastRef = installMockModule(FailingConnection as unknown as typeof MockConnection) as any;

    const mgr = new MeshCoreManager('hb-fail-src');
    const ok = await mgr.connect({
      connectionType: ConnectionType.SERIAL,
      serialPort: '/dev/ttyUSB0',
      firmwareType: 'companion',
      heartbeatIntervalSeconds: 1,    // 1s interval
      heartbeatTimeoutMs: 200,
      heartbeatMaxFailures: 3,
    });
    expect(ok).toBe(true);
    // Verify we actually got a FailingConnection instance
    expect(lastRef.current).toBeInstanceOf(FailingConnection);

    const failedEvents: any[] = [];
    mgr.on('heartbeat_failed', (e) => failedEvents.push(e));

    // Wait for 3 probes to fire and fail (3× 1s interval + a little slack).
    await new Promise((r) => setTimeout(r, 3500));

    // All 3 failures should have been emitted.
    expect(failedEvents.length).toBeGreaterThanOrEqual(3);
    expect(failedEvents[0]).toMatchObject({ sourceId: 'hb-fail-src', consecutiveFailures: 1 });
    expect(failedEvents[1]).toMatchObject({ sourceId: 'hb-fail-src', consecutiveFailures: 2 });
    expect(failedEvents[2]).toMatchObject({ sourceId: 'hb-fail-src', consecutiveFailures: 3 });

    // After heartbeatMaxFailures, beginReconnect() fires and transitions to 'reconnecting'.
    expect(mgr.getHeartbeatStatus().state).toBe('reconnecting');
  });
});
