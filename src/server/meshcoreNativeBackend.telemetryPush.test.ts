/**
 * MeshCoreNativeBackend — telemetry subscription pushes (#6695).
 *
 * Companion firmware v1.19 forwards a response it has no pending request for
 * as PUSH_CODE_BINARY_RESPONSE (0x8C) with the node's push tag in the tag
 * field. A known tag becomes a `telemetry_push` event; any other tag is left
 * alone so request replies keep working.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { MeshCoreNativeBackend, __setMeshCoreModule } from './meshcoreNativeBackend.js';

const ResponseCodes = {
  Ok: 0, Err: 1, ContactsStart: 2, Contact: 3, EndOfContacts: 4,
  SelfInfo: 5, Sent: 6, ContactMsgRecv: 7, ChannelMsgRecv: 8,
  CurrTime: 9, NoMoreMessages: 10, Stats: 24,
};
const PushCodes = {
  Advert: 0x80, PathUpdated: 0x81, MsgWaiting: 0x83, NewAdvert: 0x8a,
  BinaryResponse: 0x8c, TraceData: 0x89, LoginSuccess: 0x85,
};
const AdvType = { None: 0, Chat: 1, Repeater: 2, Room: 3 };
const TxtTypes = { Plain: 0, CliData: 1, SignedPlain: 2 };

class MockConnection extends EventEmitter {
  async connect() { /* no-op */ }
  async close() { /* no-op */ }
  async getSelfInfo() {
    return { type: AdvType.Chat, publicKey: Uint8Array.from(Array(32).fill(0)), name: 'TestNode' };
  }
  async getContacts() { return []; }
  sendToRadioFrame(_frame: Uint8Array) { /* no-op */ }
}

async function connectedBackend() {
  __setMeshCoreModule({
    NodeJSSerialConnection: MockConnection as any,
    TCPConnection: MockConnection as any,
    Constants: { ResponseCodes, PushCodes, AdvType, TxtTypes } as any,
    Packet: {} as any,
  });
  const backend = new MeshCoreNativeBackend('src-push', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
  await backend.connect();
  const events: any[] = [];
  backend.on('event', (e: any) => { if (e.event_type === 'telemetry_push') events.push(e.data); });
  return { backend, conn: (backend as any).connection as MockConnection, events };
}

// timestamp 0x01020304 (LE) + LPP: ch1 voltage 4.12 V (412 = 0x019C), ch1 temp 21.5 °C (215 = 0x00D7)
const PAYLOAD = Uint8Array.from([0x04, 0x03, 0x02, 0x01, 1, 116, 0x01, 0x9c, 1, 103, 0x00, 0xd7]);

describe('MeshCoreNativeBackend — telemetry pushes (#6695)', () => {
  afterEach(() => { __setMeshCoreModule(null as any); });

  it('emits telemetry_push only for registered tags', async () => {
    const { backend, conn, events } = await connectedBackend();
    conn.emit(PushCodes.BinaryResponse, { reserved: 0, tag: 0xfedcba98, responseData: PAYLOAD });
    expect(events).toEqual([]);

    const res = await backend.sendCommand('set_telemetry_push_tags', { tags: [0xfedcba98] });
    expect(res.success).toBe(true);
    conn.emit(PushCodes.BinaryResponse, { reserved: 0, tag: 0xfedcba98, responseData: PAYLOAD });

    expect(events).toHaveLength(1);
    expect(events[0].tag).toBe(0xfedcba98);
    expect(events[0].timestamp).toBe(0x01020304);
    expect(events[0].records).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 1, type: 116 }),
      expect.objectContaining({ channel: 1, type: 103 }),
    ]));
  });

  it('forgets tags on a new sync', async () => {
    const { backend, conn, events } = await connectedBackend();
    await backend.sendCommand('set_telemetry_push_tags', { tags: [5] });
    await backend.sendCommand('set_telemetry_push_tags', { tags: [] });
    conn.emit(PushCodes.BinaryResponse, { reserved: 0, tag: 5, responseData: PAYLOAD });
    expect(events).toEqual([]);
  });
});
