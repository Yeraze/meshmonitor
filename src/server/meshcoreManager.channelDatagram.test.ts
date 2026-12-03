/**
 * MCOimg channel datagrams (#6680): the native backend hands the manager a
 * `channel_message` with `datagram: true`, the picture text and the envelope's
 * sender name. It is stored like a channel text picture, but the name comes
 * from the envelope, not a "Name: " prefix, and nothing is sent in reply.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType, MeshCoreMessage } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { dataEventEmitter } from './services/dataEventEmitter.js';
import { meshcoreMessageFilter } from './services/meshcoreMessageFilter.js';

const SRC = 'test-source';
const PICTURE = 'im4:2nTxb8bL@u#f!+~Xv';

function makeManager() {
  const m = new MeshCoreManager(SRC);
  (m as any).deviceType = MeshCoreDeviceType.COMPANION;
  (m as any).connected = true;
  (m as any).localNode = { publicKey: 'aa'.repeat(32), name: 'Me' };
  const emitted: MeshCoreMessage[] = [];
  m.on('message', (msg: MeshCoreMessage) => emitted.push(msg));
  const insertMessage = vi.spyOn(databaseService.meshcore, 'insertMessage').mockResolvedValue(undefined as any);
  const busEmits = vi.spyOn(dataEventEmitter, 'emitMeshCoreMessage');
  const autoAck = vi.fn().mockResolvedValue(undefined);
  const autoPing = vi.fn().mockResolvedValue(undefined);
  const forwarding = vi.fn().mockResolvedValue(undefined);
  (m as any).checkAutoAcknowledge = autoAck;
  (m as any).checkAutoPingThenResponder = autoPing;
  (m as any).checkForwarding = forwarding;
  return { m, emitted, insertMessage, busEmits, autoAck, autoPing, forwarding };
}

const datagram = (senderName: string) => ({
  event_type: 'channel_message',
  data: { channel_idx: 1, text: PICTURE, sender_name: senderName, datagram: true, path_len: 0x02, snr: 4.5 },
});

describe('MeshCoreManager — MCOimg channel datagrams (#6680)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    meshcoreMessageFilter.resetForTests();
  });
  afterEach(() => meshcoreMessageFilter.resetForTests());

  it('stores the picture text under the envelope sender name on its channel', () => {
    const h = makeManager();
    const before = Date.now();
    (h.m as any).handleBridgeEvent(datagram('Alice'));
    expect(h.insertMessage).toHaveBeenCalledTimes(1);
    const stored = h.insertMessage.mock.calls[0][0] as MeshCoreMessage;
    expect(h.insertMessage.mock.calls[0][1]).toBe(SRC);
    expect(stored).toMatchObject({
      fromPublicKey: MeshCoreManager.channelPublicKey(1),
      fromName: 'Alice',
      text: PICTURE,
      snr: 4.5,
      hopCount: 2,
      sourceId: SRC,
    });
    // No sender clock on a datagram: receive time.
    expect(stored.timestamp).toBeGreaterThanOrEqual(before);
    expect(h.busEmits).toHaveBeenCalledTimes(1);
    expect(h.emitted).toHaveLength(1);
  });

  it('does not read "im4" as a sender name when the envelope name is empty', () => {
    const h = makeManager();
    (h.m as any).handleBridgeEvent(datagram(''));
    const stored = h.insertMessage.mock.calls[0][0] as MeshCoreMessage;
    expect(stored.fromName ?? null).toBeNull();
    expect(stored.text).toBe(PICTURE);
  });

  it('sends nothing in reply: no auto-ack, auto-responder or forwarding', () => {
    const h = makeManager();
    (h.m as any).handleBridgeEvent(datagram('Alice'));
    expect(h.autoAck).not.toHaveBeenCalled();
    expect(h.autoPing).not.toHaveBeenCalled();
    expect(h.forwarding).not.toHaveBeenCalled();
  });

  it('a text channel message still splits its "Name: " prefix and auto-replies', () => {
    const h = makeManager();
    (h.m as any).handleBridgeEvent({
      event_type: 'channel_message',
      data: { channel_idx: 0, text: 'Bob: hi', sender_timestamp: 1_700_000_000 },
    });
    expect(h.insertMessage.mock.calls[0][0]).toMatchObject({ fromName: 'Bob', text: 'hi' });
    expect(h.autoAck).toHaveBeenCalledTimes(1);
  });
});
