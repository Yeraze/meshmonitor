/**
 * RESP_CODE_CHANNEL_DATA_RECV (0x1B) → channel_message for MCOimg group
 * datagrams (#6680). Other datagrams are dropped.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import { MeshCoreNativeBackend, __setMeshCoreModule } from './meshcoreNativeBackend.js';
import { base91Encode } from '../utils/mcoImage/base91.js';

const AdvType = { None: 0, Chat: 1, Repeater: 2, Room: 3 };

class MockConnection extends EventEmitter {
  async connect() { /* no-op */ }
  async close() { /* no-op */ }
  async getSelfInfo() {
    return { type: AdvType.Chat, publicKey: Uint8Array.from(Array(32).fill(0)), name: 'TestNode' };
  }
  getContacts = vi.fn().mockResolvedValue([]);
  async getChannels() { return []; }
}

async function connectedBackend() {
  __setMeshCoreModule({
    NodeJSSerialConnection: MockConnection as any,
    TCPConnection: MockConnection as any,
    Constants: {
      ResponseCodes: { ChannelDataRecv: 27 },
      PushCodes: {},
      StatsTypes: {},
      SelfAdvertTypes: {},
      BinaryRequestTypes: {},
      AdvType,
      TxtTypes: {},
    } as any,
    Packet: {} as any,
  });
  const backend = new MeshCoreNativeBackend('src-chdata', { connectionType: 'serial', serialPort: '/dev/ttyUSB0' });
  await backend.connect();
  const events: any[] = [];
  backend.on('event', (e: any) => events.push(e));
  return { backend, conn: (backend as any).connection as MockConnection, events };
}

// A tiny v4 body is enough here: the backend only checks the envelope.
const BODY = Uint8Array.of(0x10, 0x20, 0x30, 0x40, 0x50, 0x60);
const envelope = (name: string, sv: number) => Uint8Array.from([name.length, ...Buffer.from(name), sv, ...BODY]);

describe('MeshCoreNativeBackend — channel datagrams (#6680)', () => {
  afterEach(() => {
    __setMeshCoreModule(null);
    vi.restoreAllMocks();
  });

  it('emits an MCOimg datagram as a channel_message with an explicit sender name', async () => {
    const { conn, events } = await connectedBackend();
    const data = envelope('Alice', 0x14);
    conn.emit(27, { snr: 6.25, channelIdx: 1, pathLen: 2, dataType: 0x0120, dataLen: data.length, data });
    const msgs = events.filter(e => e.event_type === 'channel_message');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].data).toEqual({
      channel_idx: 1,
      text: `im4:${base91Encode(BODY)}`,
      sender_name: 'Alice',
      datagram: true,
      path_len: 2,
      snr: 6.25,
    });
  });

  it('drops a datagram of another application or subtype', async () => {
    const { conn, events } = await connectedBackend();
    const other = envelope('Alice', 0x20);
    conn.emit(27, { snr: 0, channelIdx: 0, pathLen: 0xff, dataType: 0x0120, dataLen: other.length, data: other });
    const foreign = Uint8Array.of(1, 2, 3);
    conn.emit(27, { snr: 0, channelIdx: 0, pathLen: 0xff, dataType: 0xffff, dataLen: 3, data: foreign });
    expect(events.filter(e => e.event_type === 'channel_message')).toHaveLength(0);
  });
});
