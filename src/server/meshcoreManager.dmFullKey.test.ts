/**
 * #6790: a MeshCore DM carries only the sender's 6-byte key prefix. The stored
 * and emitted message must use the contact's FULL public key, so the Automation
 * Engine's `trigger.fromId`, node-scoped variables and per-node cooldowns match
 * the key users copy from Node Details. An unknown sender keeps the prefix.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MeshCoreManager, MeshCoreDeviceType, MeshCoreMessage } from './meshcoreManager.js';
import databaseService from '../services/database.js';
import { buildMeshCoreMessageContext } from './services/automation/triggerContext.js';

const FULL = 'c0ffee' + 'ab'.repeat(29);
const PREFIX = FULL.slice(0, 12);

function makeManager(withContact: boolean) {
  const m = new MeshCoreManager('test-source');
  (m as any).deviceType = MeshCoreDeviceType.COMPANION;
  (m as any).connected = true;
  (m as any).localNode = { publicKey: 'aa'.repeat(32) };
  if (withContact) {
    (m as any).contacts.set(FULL, { publicKey: FULL, advType: 1, advName: 'Alice' });
  }
  const emitted: MeshCoreMessage[] = [];
  m.on('message', (msg: MeshCoreMessage) => emitted.push(msg));
  const insertMessage = vi.spyOn(databaseService.meshcore, 'insertMessage').mockResolvedValue(undefined as any);
  return { manager: m, emitted, insertMessage };
}

function sendDm(manager: MeshCoreManager, text = 'hello') {
  (manager as any).handleBridgeEvent({
    event_type: 'contact_message',
    data: { pubkey_prefix: PREFIX, text, sender_timestamp: 1700000000 },
  });
}

describe('MeshCore DM sender key (#6790)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('stores and emits the full public key for a known contact', () => {
    const { manager, emitted, insertMessage } = makeManager(true);
    sendDm(manager);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].fromPublicKey).toBe(FULL);
    expect(insertMessage).toHaveBeenCalledWith(expect.objectContaining({ fromPublicKey: FULL }), expect.anything());
  });

  it('gives the Automation Engine the full key as from / fromId / subjectNodeKey', () => {
    const { manager, emitted } = makeManager(true);
    sendDm(manager);
    const ctx = buildMeshCoreMessageContext(emitted[0], 'test-source', Date.now());
    expect(ctx.fields.from).toBe(FULL);
    expect(ctx.fields.fromId).toBe(FULL);
    expect(ctx.subjectNodeKey).toBe(FULL);
  });

  it('keeps the prefix when the sender is not a known contact', () => {
    const { manager, emitted } = makeManager(false);
    sendDm(manager);
    expect(emitted[0].fromPublicKey).toBe(PREFIX);
  });

  it('passes the full key to reaction ingest as peer and reactor', () => {
    const { manager } = makeManager(true);
    const ingest = vi.spyOn(manager as any, 'ingestPossibleReaction').mockResolvedValue(undefined);
    (manager as any).handleBridgeEvent({
      event_type: 'contact_message',
      data: { pubkey_prefix: PREFIX, text: 'r:deadbeef12', sender_timestamp: 1700000000 },
    });
    expect(ingest).toHaveBeenCalledTimes(1);
    const [msg, opts] = ingest.mock.calls[0] as [MeshCoreMessage, { peerKey: string; reactorKey: string }];
    expect(msg.fromPublicKey).toBe(FULL);
    expect(opts.peerKey).toBe(FULL);
    expect(opts.reactorKey).toBe(FULL);
  });
});
