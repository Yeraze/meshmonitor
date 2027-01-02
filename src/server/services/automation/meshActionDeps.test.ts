import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the unified registry so we can inject fake Meshtastic / MeshCore
// managers. Since #3962 Ph2 ALL managers (Meshtastic, MQTT, MeshCore) live in
// sourceManagerRegistry — the deps resolve every source from it.
const getManager = vi.fn();
vi.mock('../../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: { getManager: (id: string) => getManager(id) },
}));
// The deps module also imports these at load time; stub to harmless objects.
const mockDb = vi.hoisted(() => ({
  getAssetNodeAsync: vi.fn(),
  deleteNodeAsync: vi.fn(),
}));
vi.mock('../../../services/database.js', () => ({ default: mockDb }));
vi.mock('../appriseNotificationService.js', () => ({ appriseNotificationService: {} }));
vi.mock('../../utils/scriptRunner.js', () => ({ runScript: vi.fn() }));
const mockUpsertAndBroadcast = vi.hoisted(() => vi.fn());
vi.mock('../waypointService.js', () => ({
  waypointService: { upsertAndBroadcastForAutomation: mockUpsertAndBroadcast },
}));

import { createMeshActionDeps } from './meshActionDeps.js';
import { MeshCoreReactionError } from '../../errors/meshcoreReactionError.js';
import { TxDisabledError } from '../../errors/txDisabledError.js';

/** Every Meshtastic send from the Automation Engine is tagged (#5414). */
const AUTOMATION = { origin: 'automation' };

describe('createMeshActionDeps sendMessage — MeshCore scope (#3833)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('forwards scopeOverride to a MeshCore manager (sendMessage signature)', async () => {
    const sendMessage = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage }); // MeshCore-shaped manager
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 2, scopeOverride: 'paris' });

    // raw.sendMessage(text, toPublicKey=undefined, channelIdx, scopeOverride, autoRetryOnMiss)
    // The Automation Engine is an automated sender, so it opts into the
    // channel-send auto-retry (#3979) with the trailing `true`.
    expect(sendMessage).toHaveBeenCalledWith('hi', undefined, 2, 'paris', true);
  });

  it('passes an empty-string (unscoped) override through unchanged', async () => {
    const sendMessage = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 0, scopeOverride: '' });

    expect(sendMessage).toHaveBeenCalledWith('hi', undefined, 0, '', true);
  });

  it('drops scopeOverride for a Meshtastic manager (no scope concept)', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage }); // Meshtastic-shaped manager
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 3, scopeOverride: 'paris' });

    // sendTextMessage(text, channel, destination, replyId, emoji) — no scope arg.
    expect(sendTextMessage).toHaveBeenCalledWith('hi', 3, undefined, undefined, 0, undefined, undefined, AUTOMATION);
  });
});

// Regression tests for #4018: a MeshCore DM destination is a pubkey string, and
// must reach the manager as `toPublicKey`, not be silently dropped.
describe('createMeshActionDeps sendMessage — MeshCore split (#6316)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('routes a MeshCore channel send through sendAutomatedText with split off by default', async () => {
    const sendAutomatedText = vi.fn().mockResolvedValue({ ok: true, totalParts: 1, truncated: true });
    const sendMessage = vi.fn();
    getManager.mockReturnValue({ sendMessage, sendAutomatedText });
    const deps = createMeshActionDeps();
    const r = await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 2, scopeOverride: 'paris' });
    expect(sendAutomatedText).toHaveBeenCalledWith('hi', expect.objectContaining({ channelIdxs: [2], scopeOverride: 'paris', split: false }));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, parts: 1, truncated: true });
  });

  it('passes split on and a DM key', async () => {
    const sendAutomatedText = vi.fn().mockResolvedValue({ ok: true, totalParts: 3, truncated: false });
    getManager.mockReturnValue({ sendMessage: vi.fn(), sendAutomatedText });
    const deps = createMeshActionDeps();
    await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 0, destination: 'abcd', splitLongMessages: true });
    expect(sendAutomatedText).toHaveBeenCalledWith('hi', expect.objectContaining({ toPublicKey: 'abcd', split: true }));
  });

  it('forwards senderName on a MeshCore channel send only (#6341 P4)', async () => {
    const sendAutomatedText = vi.fn().mockResolvedValue({ ok: true, totalParts: 1, truncated: false });
    getManager.mockReturnValue({ sendMessage: vi.fn(), sendAutomatedText });
    const deps = createMeshActionDeps();
    await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 2, senderName: 'Bob' });
    expect(sendAutomatedText.mock.calls[0][1]).toMatchObject({ channelIdxs: [2], senderName: 'Bob' });
    await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 2, destination: 'abcd', senderName: 'Bob' });
    expect('senderName' in sendAutomatedText.mock.calls[1][1]).toBe(false);
    await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 2 });
    expect('senderName' in sendAutomatedText.mock.calls[2][1]).toBe(false);
  });

  it('throws when no part could be sent', async () => {
    getManager.mockReturnValue({ sendMessage: vi.fn(), sendAutomatedText: vi.fn().mockResolvedValue({ ok: false, totalParts: 1, truncated: false }) });
    const deps = createMeshActionDeps();
    await expect(deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 0 })).rejects.toThrow(/failed to send/);
  });
});

describe('createMeshActionDeps sendMessage — MeshCore DM destination (#4018)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('forwards a string destination as the MeshCore toPublicKey', async () => {
    const sendMessage = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage }); // MeshCore-shaped manager
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mc', text: 'pong', channel: 0, destination: '3745442c10a1' });

    // raw.sendMessage(text, toPublicKey, channelIdx, scopeOverride, autoRetryOnMiss)
    expect(sendMessage).toHaveBeenCalledWith('pong', '3745442c10a1', 0, undefined, true);
  });

  it('a numeric destination reaching a MeshCore manager is dropped, not miscoerced', async () => {
    const sendMessage = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 0, destination: 777 });

    expect(sendMessage).toHaveBeenCalledWith('hi', undefined, 0, undefined, true);
  });

  it('a string destination reaching a Meshtastic manager is dropped, not sent as NaN', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 0, destination: 'not-a-node' as unknown as number });

    expect(sendTextMessage).toHaveBeenCalledWith('hi', 0, undefined, undefined, 0, undefined, undefined, AUTOMATION);
  });
});

// Regression tests for #3915 (updated for #3962 Ph2): MeshCore managers now
// live in the unified sourceManagerRegistry — automation actions targeting a
// MeshCore source must resolve and use them (no separate registry fallback).
describe('createMeshActionDeps — MeshCore source resolved from sourceManagerRegistry (#3915/#3962)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('sendMessage reaches a MeshCore manager in the unified registry', async () => {
    const sendMessage = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage }); // MeshCore-shaped manager
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mc', text: 'PINGTEST received!', channel: 1, scopeOverride: '' });

    expect(sendMessage).toHaveBeenCalledWith('PINGTEST received!', undefined, 1, '', true);
  });

  it('requestData reaches a MeshCore manager in the unified registry', async () => {
    const requestRemoteTelemetry = vi.fn().mockResolvedValue({});
    getManager.mockReturnValue({ sendMessage: vi.fn(), requestRemoteTelemetry });
    const deps = createMeshActionDeps();

    await deps.requestData({ sourceId: 'mc', op: 'telemetry', target: 'aabbcc', channel: 0 });

    expect(requestRemoteTelemetry).toHaveBeenCalledWith('aabbcc');
  });

  it('throws when the registry has no manager for the source', async () => {
    getManager.mockReturnValue(undefined);
    const deps = createMeshActionDeps();

    await expect(deps.sendMessage({ sourceId: 'ghost', text: 'hi', channel: 0 }))
      .rejects.toThrow(/cannot send messages/);
  });

  it('surfaces a MeshCore send failure (sendMessage resolves false) as a thrown error', async () => {
    const sendMessage = vi.fn().mockResolvedValue(false); // node disconnected / send rejected
    getManager.mockReturnValue({ sendMessage });
    const deps = createMeshActionDeps();

    await expect(deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 0 }))
      .rejects.toThrow(/failed to send the MeshCore message/);
  });
});

// #4340 Phase 3, WP3 §3.5: maxAttempts routes a Meshtastic DM through the
// manager's MessageQueueService instead of the direct sendTextMessage call.
describe('createMeshActionDeps sendMessage — maxAttempts through the queue (#4340 Phase 3)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('no maxAttempts ⇒ sendTextMessage is called, enqueue is not', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    const enqueue = vi.fn().mockReturnValue('q1');
    getManager.mockReturnValue({ sendTextMessage, messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 0, destination: 777 });

    expect(sendTextMessage).toHaveBeenCalledWith('hi', 0, 777, undefined, 0, undefined, undefined, AUTOMATION);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('maxAttempts + numeric destination ⇒ enqueue is called with the documented arg order, sendTextMessage is not', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    const enqueue = vi.fn().mockReturnValue('q42');
    getManager.mockReturnValue({ sendTextMessage, messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    const result = await deps.sendMessage({ sourceId: 'mt', text: 'pong', channel: 0, destination: 777, replyId: 5, maxAttempts: 3 });

    expect(enqueue).toHaveBeenCalledTimes(1);
    const args = enqueue.mock.calls[0];
    expect(args[0]).toBe('pong');       // text
    expect(args[1]).toBe(777);          // destination
    expect(args[2]).toBe(5);            // replyId
    expect(typeof args[3]).toBe('function'); // onSuccess
    expect(typeof args[4]).toBe('function'); // onFailure
    expect(args[5]).toBeUndefined();    // channel: undefined ⇒ a DM
    expect(args[6]).toBe(3);            // maxAttemptsOverride
    expect(args[7]).toBeUndefined();    // emoji (0 || undefined)
    expect(args[9]).toBe('automation'); // origin (#5414)
    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(result).toEqual({ queued: true, messageId: 'q42', maxAttempts: 3 });
  });

  it('maxAttempts set but no destination (a channel send) ⇒ sendTextMessage, not enqueue', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    const enqueue = vi.fn().mockReturnValue('q1');
    getManager.mockReturnValue({ sendTextMessage, messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 2, maxAttempts: 3 });

    expect(sendTextMessage).toHaveBeenCalledWith('hi', 2, undefined, undefined, 0, undefined, undefined, AUTOMATION);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('a manager with no messageQueue degrades gracefully to sendTextMessage', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage }); // no messageQueue at all
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 0, destination: 777, maxAttempts: 3 });

    expect(sendTextMessage).toHaveBeenCalledWith('hi', 0, 777, undefined, 0, undefined, undefined, AUTOMATION);
  });

  it('a MeshCore manager (only sendMessage) ignores maxAttempts, no throw', async () => {
    const sendMessage = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage }); // MeshCore-shaped, no messageQueue/sendTextMessage
    const deps = createMeshActionDeps();

    await expect(deps.sendMessage({ sourceId: 'mc', text: 'hi', channel: 0, destination: '3745442c10a1', maxAttempts: 3 }))
      .resolves.toBe(true);
    expect(sendMessage).toHaveBeenCalledWith('hi', '3745442c10a1', 0, undefined, true);
  });
});

describe('createMeshActionDeps requestData — node operations (#3835)', () => {
  beforeEach(() => { getManager.mockReset(); });

  function meshtasticManager() {
    return {
      sendTextMessage: vi.fn(),
      sendTelemetryRequest: vi.fn().mockResolvedValue({ packetId: 1, requestId: 2 }),
      sendPositionRequest: vi.fn().mockResolvedValue({}),
      sendTraceroute: vi.fn().mockResolvedValue(undefined),
      sendNodeInfoRequest: vi.fn().mockResolvedValue({}),
      sendNeighborInfoRequest: vi.fn().mockResolvedValue({}),
      broadcastNodeInfoToChannel: vi.fn().mockResolvedValue({}),
    };
  }

  it('dispatches each op to the right Meshtastic method (node # target)', async () => {
    const m = meshtasticManager();
    getManager.mockReturnValue(m);
    const deps = createMeshActionDeps();

    await deps.requestData({ sourceId: 'mt', op: 'telemetry', target: '123', channel: 2, telemetryType: 'environment' });
    expect(m.sendTelemetryRequest).toHaveBeenCalledWith(123, 2, 'environment', AUTOMATION);

    await deps.requestData({ sourceId: 'mt', op: 'position', target: '123', channel: 0 });
    expect(m.sendPositionRequest).toHaveBeenCalledWith(123, 0, AUTOMATION);

    await deps.requestData({ sourceId: 'mt', op: 'traceroute', target: '123', channel: 1 });
    expect(m.sendTraceroute).toHaveBeenCalledWith(123, 1, AUTOMATION);

    await deps.requestData({ sourceId: 'mt', op: 'nodeinfo', target: '123', channel: 0 });
    expect(m.sendNodeInfoRequest).toHaveBeenCalledWith(123, 0, AUTOMATION);

    await deps.requestData({ sourceId: 'mt', op: 'neighbors', target: '123', channel: 0 });
    expect(m.sendNeighborInfoRequest).toHaveBeenCalledWith(123, 0, AUTOMATION);

    await deps.requestData({ sourceId: 'mt', op: 'advert', target: '', channel: 5 });
    expect(m.broadcastNodeInfoToChannel).toHaveBeenCalledWith(5, AUTOMATION);
  });

  function meshcoreManager() {
    return {
      sendMessage: vi.fn(),
      requestRemoteTelemetry: vi.fn().mockResolvedValue({}),
      traceContactPath: vi.fn().mockResolvedValue({}),
      requestNeighbors: vi.fn().mockResolvedValue({}),
      sendAutomatedAdvert: vi.fn().mockResolvedValue({ sent: true }),
    };
  }

  it('dispatches each supported op to the right MeshCore method (pubkey target)', async () => {
    const m = meshcoreManager();
    getManager.mockReturnValue(m);
    const deps = createMeshActionDeps();

    await deps.requestData({ sourceId: 'mc', op: 'telemetry', target: 'aabbcc', channel: 0 });
    expect(m.requestRemoteTelemetry).toHaveBeenCalledWith('aabbcc');

    await deps.requestData({ sourceId: 'mc', op: 'traceroute', target: 'aabbcc', channel: 0 });
    expect(m.traceContactPath).toHaveBeenCalledWith('aabbcc', { origin: 'automation' });

    await deps.requestData({ sourceId: 'mc', op: 'neighbors', target: 'aabbcc', channel: 0 });
    expect(m.requestNeighbors).toHaveBeenCalledWith('aabbcc');

    await deps.requestData({ sourceId: 'mc', op: 'advert', target: '', channel: 0, advertMode: 'zero_hop' });
    expect(m.sendAutomatedAdvert).toHaveBeenCalledWith('zero_hop', expect.any(String));
  });

  it('MeshCore advert: absent mode (legacy action) goes through the floor as flood', async () => {
    const m = meshcoreManager();
    getManager.mockReturnValue(m);
    const deps = createMeshActionDeps();
    await deps.requestData({ sourceId: 'mc', op: 'advert', target: '', channel: 0 });
    expect(m.sendAutomatedAdvert).toHaveBeenCalledWith('flood', expect.any(String));
  });

  it('MeshCore advert: a flood skipped by the floor fails the step with the reason', async () => {
    const m = meshcoreManager();
    m.sendAutomatedAdvert.mockResolvedValue({ sent: false, reason: 'flood advert skipped: last flood was 5 min ago' });
    getManager.mockReturnValue(m);
    const deps = createMeshActionDeps();
    await expect(deps.requestData({ sourceId: 'mc', op: 'advert', target: '', channel: 0, advertMode: 'flood' }))
      .rejects.toThrow(/flood advert skipped/);
  });

  it('throws for a MeshCore-unsupported op reaching the deps directly', async () => {
    getManager.mockReturnValue(meshcoreManager());
    const deps = createMeshActionDeps();
    await expect(deps.requestData({ sourceId: 'mc', op: 'position', target: 'aabbcc', channel: 0 }))
      .rejects.toThrow(/not supported on MeshCore/);
  });

  it('rejects a non-numeric Meshtastic target instead of sending NaN', async () => {
    const m = meshtasticManager();
    getManager.mockReturnValue(m);
    const deps = createMeshActionDeps();
    await expect(deps.requestData({ sourceId: 'mt', op: 'telemetry', target: 'not-a-node', channel: 0 }))
      .rejects.toThrow(/invalid Meshtastic target/);
    expect(m.sendTelemetryRequest).not.toHaveBeenCalled();
  });
});

describe('createMeshActionDeps rebootDevice — device reboot action (#3995)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('calls a Meshtastic manager rebootDevice with the seconds delay', async () => {
    const rebootDevice = vi.fn().mockResolvedValue(undefined); // void
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), rebootDevice });
    const deps = createMeshActionDeps();

    const result = await deps.rebootDevice({ sourceId: 'mt', seconds: 30 });

    expect(rebootDevice).toHaveBeenCalledWith(30);
    // void return → normalized to a success marker so the run-log records success.
    expect(result).toEqual({ rebooted: true });
  });

  it('reaches a MeshCore manager via the unified registry', async () => {
    const rebootDevice = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage: vi.fn(), rebootDevice });
    const deps = createMeshActionDeps();

    const result = await deps.rebootDevice({ sourceId: 'mc' });

    expect(rebootDevice).toHaveBeenCalledWith(undefined); // MeshCore ignores seconds
    expect(result).toBe(true);
  });

  it('surfaces a MeshCore reboot failure (resolves false) as a thrown error', async () => {
    const rebootDevice = vi.fn().mockResolvedValue(false); // repeater fw / disconnected
    getManager.mockReturnValue({ sendMessage: vi.fn(), rebootDevice });
    const deps = createMeshActionDeps();

    await expect(deps.rebootDevice({ sourceId: 'mc' })).rejects.toThrow(/failed to reboot/);
  });

  it('throws when the source has no manager / no rebootDevice method', async () => {
    getManager.mockReturnValue(undefined);
    const deps = createMeshActionDeps();
    await expect(deps.rebootDevice({ sourceId: 'ghost' })).rejects.toThrow(/cannot reboot/);
  });

  it('throws when no source is provided', async () => {
    const deps = createMeshActionDeps();
    await expect(deps.rebootDevice({ sourceId: null })).rejects.toThrow(/requires a target source/);
  });

  // ── remote-admin reboot (#4126) ────────────────────────────────────────────
  it('with a targetNodeNum, calls sendRebootCommand(target, seconds) not the local rebootDevice', async () => {
    const sendRebootCommand = vi.fn().mockResolvedValue(undefined);
    const rebootDevice = vi.fn().mockResolvedValue(undefined);
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), sendRebootCommand, rebootDevice });
    const deps = createMeshActionDeps();

    const result = await deps.rebootDevice({ sourceId: 'mt', seconds: 15, targetNodeNum: 123456789 });

    expect(sendRebootCommand).toHaveBeenCalledWith(123456789, 15);
    expect(rebootDevice).not.toHaveBeenCalled();
    expect(result).toEqual({ rebooted: true, targetNodeNum: 123456789 });
  });

  it('with a targetNodeNum and no seconds, lets the manager apply its own default', async () => {
    const sendRebootCommand = vi.fn().mockResolvedValue(undefined);
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), sendRebootCommand, rebootDevice: vi.fn() });
    const deps = createMeshActionDeps();

    await deps.rebootDevice({ sourceId: 'mt', targetNodeNum: 42 });

    expect(sendRebootCommand).toHaveBeenCalledWith(42);
  });

  it('throws when a targetNodeNum is set on a source without sendRebootCommand (e.g. MeshCore)', async () => {
    // MeshCore managers expose rebootDevice() but no sendRebootCommand — a remote
    // target is Meshtastic-only.
    getManager.mockReturnValue({ sendMessage: vi.fn(), rebootDevice: vi.fn() });
    const deps = createMeshActionDeps();

    await expect(deps.rebootDevice({ sourceId: 'mc', targetNodeNum: 42 }))
      .rejects.toThrow(/remote-admin reboot \(Meshtastic sources only\)/);
  });

  // ── self-target collapses to the local path (#4847) ─────────────────────────
  it('with a targetNodeNum equal to the source own node, uses the local rebootDevice not sendRebootCommand', async () => {
    // A directly-connected (e.g. BLE-bridged) node targeted by its own nodeNum is a
    // LOCAL reboot; the remote-admin passkey handshake would stall and hang Run Now.
    const sendRebootCommand = vi.fn().mockResolvedValue(undefined);
    const rebootDevice = vi.fn().mockResolvedValue(undefined);
    const getLocalNodeInfo = vi.fn().mockReturnValue({ nodeNum: 123456789 });
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), sendRebootCommand, rebootDevice, getLocalNodeInfo });
    const deps = createMeshActionDeps();

    const result = await deps.rebootDevice({ sourceId: 'mt', seconds: 15, targetNodeNum: 123456789 });

    expect(rebootDevice).toHaveBeenCalledWith(15);
    expect(sendRebootCommand).not.toHaveBeenCalled();
    expect(result).toEqual({ rebooted: true });
  });

  it('with a targetNodeNum for a DIFFERENT node, still uses the remote sendRebootCommand', async () => {
    const sendRebootCommand = vi.fn().mockResolvedValue(undefined);
    const rebootDevice = vi.fn().mockResolvedValue(undefined);
    const getLocalNodeInfo = vi.fn().mockReturnValue({ nodeNum: 111 });
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), sendRebootCommand, rebootDevice, getLocalNodeInfo });
    const deps = createMeshActionDeps();

    const result = await deps.rebootDevice({ sourceId: 'mt', seconds: 20, targetNodeNum: 222 });

    expect(sendRebootCommand).toHaveBeenCalledWith(222, 20);
    expect(rebootDevice).not.toHaveBeenCalled();
    expect(result).toEqual({ rebooted: true, targetNodeNum: 222 });
  });
});

describe('createMeshActionDeps — hop-limit override (#5121)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('passes the override to sendTextMessage as its options argument', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 1, hopLimitOverride: 2 });

    expect(sendTextMessage).toHaveBeenCalledWith('hi', 1, undefined, undefined, 0, undefined, undefined, { hopLimitOverride: 2, origin: 'automation' });
  });

  it('carries the override through the queue when maxAttempts is set', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    const enqueue = vi.fn().mockReturnValue('q7');
    getManager.mockReturnValue({ sendTextMessage, messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 0, destination: 777, maxAttempts: 3, hopLimitOverride: 1 });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][8]).toBe(1); // hopLimitOverride
    expect(sendTextMessage).not.toHaveBeenCalled();
  });

  it('bypasses the queue for a zero-hop DM — one send, no blind resends', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    const enqueue = vi.fn().mockReturnValue('q8');
    getManager.mockReturnValue({ sendTextMessage, messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 0, destination: 777, maxAttempts: 3, hopLimitOverride: 0 });

    expect(enqueue).not.toHaveBeenCalled();
    expect(sendTextMessage).toHaveBeenCalledWith('hi', 0, 777, undefined, 0, undefined, undefined, { hopLimitOverride: 0, origin: 'automation' });
  });

  it('passes the override on a tapback', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();

    await deps.sendTapback({ sourceId: 'mt', emoji: '👍', channel: 2, replyId: 9, hopLimitOverride: 0 });

    expect(sendTextMessage).toHaveBeenCalledWith('👍', 2, undefined, 9, 1, undefined, undefined, { hopLimitOverride: 0, origin: 'automation' });
  });

  it('keeps the original tapback call shape without an override', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();

    await deps.sendTapback({ sourceId: 'mt', emoji: '👍', channel: 2, replyId: 9 });

    expect(sendTextMessage).toHaveBeenCalledWith('👍', 2, undefined, 9, 1, undefined, undefined, AUTOMATION);
  });
});

// #5354: the automation "delete node" action is an automated cleanup, so it
// must skip a tracked asset (a manual Delete Node still works).
describe('createMeshActionDeps manageNode delete — tracked assets (#5354)', () => {
  beforeEach(() => {
    getManager.mockReset().mockReturnValue({ sendTextMessage: vi.fn() });
    mockDb.getAssetNodeAsync.mockReset().mockResolvedValue(null);
    mockDb.deleteNodeAsync.mockReset().mockResolvedValue(undefined);
  });

  it('skips a tracked asset and reports why', async () => {
    mockDb.getAssetNodeAsync.mockResolvedValue({ nodeNum: 7, retentionDays: 90 });
    const deps = createMeshActionDeps();

    const out = await deps.manageNode({ sourceId: 'mt', nodeNum: 7, op: 'delete' });

    expect(out).toEqual({ skipped: true, reason: 'node is a tracked asset' });
    expect(mockDb.deleteNodeAsync).not.toHaveBeenCalled();
  });

  it('still deletes a node that is not an asset', async () => {
    const deps = createMeshActionDeps();
    await deps.manageNode({ sourceId: 'mt', nodeNum: 8, op: 'delete' });
    expect(mockDb.deleteNodeAsync).toHaveBeenCalledWith(8, 'mt');
  });

  it('deletes a node on an MQTT source without requiring a Meshtastic send manager', async () => {
    getManager.mockReturnValue({ sourceType: 'mqtt-bridge' });
    const deps = createMeshActionDeps();

    await deps.manageNode({ sourceId: 'mqtt-1', nodeNum: 42, op: 'delete' });

    expect(mockDb.deleteNodeAsync).toHaveBeenCalledWith(42, 'mqtt-1');
  });

  it('deletes a node on a disabled or unregistered source (no manager in registry)', async () => {
    getManager.mockReturnValue(undefined);
    const deps = createMeshActionDeps();

    await deps.manageNode({ sourceId: 'disabled-src', nodeNum: 99, op: 'delete' });

    expect(mockDb.deleteNodeAsync).toHaveBeenCalledWith(99, 'disabled-src');
  });

  it('still skips a tracked asset when the source has no Meshtastic manager', async () => {
    getManager.mockReturnValue(undefined);
    mockDb.getAssetNodeAsync.mockResolvedValue({ nodeNum: 7, retentionDays: 90 });
    const deps = createMeshActionDeps();

    const out = await deps.manageNode({ sourceId: 'mqtt-1', nodeNum: 7, op: 'delete' });

    expect(out).toEqual({ skipped: true, reason: 'node is a tracked asset' });
    expect(mockDb.deleteNodeAsync).not.toHaveBeenCalled();
  });

  it('throws when delete has no target source', async () => {
    getManager.mockReturnValue(undefined);
    const deps = createMeshActionDeps();

    await expect(deps.manageNode({ sourceId: null, nodeNum: 8, op: 'delete' }))
      .rejects.toThrow(/requires a target source/);
    expect(mockDb.deleteNodeAsync).not.toHaveBeenCalled();
  });

  it.each(['favorite', 'unfavorite', 'ignore', 'unignore'] as const)(
    'still requires a Meshtastic send manager for %s',
    async (op) => {
      getManager.mockReturnValue({ sourceType: 'mqtt-bridge' });
      const deps = createMeshActionDeps();

      await expect(deps.manageNode({ sourceId: 'mqtt-1', nodeNum: 42, op }))
        .rejects.toThrow(/cannot send messages/);
    },
  );
});

describe('createMeshActionDeps broadcastWaypoint (#5482)', () => {
  it('delegates to waypointService, which owns the floor and TX checks', async () => {
    mockUpsertAndBroadcast.mockResolvedValue({ waypointId: 3, sent: true, packetId: 9 });
    const args = {
      sourceId: 'mt', automationKey: 'a:k', latitude: 1, longitude: 2, name: 'n', description: '',
      icon: null, expireAt: null, channel: 0, hopLimit: 1, onlyWhenChanged: false,
    };
    await expect(createMeshActionDeps().broadcastWaypoint(args)).resolves.toEqual({ waypointId: 3, sent: true, packetId: 9 });
    expect(mockUpsertAndBroadcast).toHaveBeenCalledWith(args);
  });
});

describe('createMeshActionDeps sendTapback — MeshCore reactions (#5762)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('calls sendReaction(messageId, emoji) on a MeshCore manager', async () => {
    const sendReaction = vi.fn().mockResolvedValue({ id: 'r1' });
    getManager.mockReturnValue({ sourceType: 'meshcore', sendReaction });
    const out = await createMeshActionDeps().sendTapback({ sourceId: 'mc', emoji: '👍', meshcoreMessageId: 'm1' });
    expect(sendReaction).toHaveBeenCalledWith('m1', '👍');
    expect(out).toEqual({ id: 'r1' });
  });

  it('turns a skip-code refusal into a recorded skip', async () => {
    const sendReaction = vi.fn().mockRejectedValue(new MeshCoreReactionError('DUPLICATE_REACTION', 'dup'));
    getManager.mockReturnValue({ sourceType: 'meshcore', sendReaction });
    await expect(createMeshActionDeps().sendTapback({ sourceId: 'mc', emoji: '👍', meshcoreMessageId: 'm1' }))
      .resolves.toEqual({ skipped: true, reason: 'meshcore reaction: DUPLICATE_REACTION' });
  });

  it.each(['SEND_FAILED', 'SOURCE_NOT_CONNECTED'] as const)('rethrows %s as a failed step', async (code) => {
    const sendReaction = vi.fn().mockRejectedValue(new MeshCoreReactionError(code, 'boom'));
    getManager.mockReturnValue({ sourceType: 'meshcore', sendReaction });
    await expect(createMeshActionDeps().sendTapback({ sourceId: 'mc', emoji: '👍', meshcoreMessageId: 'm1' }))
      .rejects.toThrow(code);
  });

  it('lets TxDisabledError propagate', async () => {
    const sendReaction = vi.fn().mockRejectedValue(new TxDisabledError());
    getManager.mockReturnValue({ sourceType: 'meshcore', sendReaction });
    await expect(createMeshActionDeps().sendTapback({ sourceId: 'mc', emoji: '👍', meshcoreMessageId: 'm1' }))
      .rejects.toBeInstanceOf(TxDisabledError);
  });
});

// #6143: a Reticulum manager's sendMessage takes ONE object ({ to, content, … }),
// not the positional form. ReticulumManager ALSO has a `sendMessage` method, so
// this branch must win over the MeshCore duck-typed branch.
describe('createMeshActionDeps sendMessage — Reticulum (#6143)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('calls sendMessage with the object form { to, content } for a Reticulum DM', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ id: 'ret_x', state: 'outbound' });
    getManager.mockReturnValue({ sourceType: 'reticulum', sendMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'ret', text: 'pong', channel: 0, destination: 'a1b2c3d4e5f6' });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({ to: 'a1b2c3d4e5f6', content: 'pong' });
  });

  it('threads replyToHash into the object when replying to the triggering message', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ id: 'ret_x', state: 'outbound' });
    getManager.mockReturnValue({ sourceType: 'reticulum', sendMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'ret', text: 'pong', channel: 0, destination: 'a1b2c3d4e5f6', replyToHash: 'lxmf-9' });

    expect(sendMessage).toHaveBeenCalledWith({ to: 'a1b2c3d4e5f6', content: 'pong', replyToHash: 'lxmf-9' });
  });

  it('throws (failed step) when a Reticulum send has no destination address', async () => {
    const sendMessage = vi.fn();
    getManager.mockReturnValue({ sourceType: 'reticulum', sendMessage });
    const deps = createMeshActionDeps();

    await expect(deps.sendMessage({ sourceId: 'ret', text: 'pong', channel: 0 }))
      .rejects.toThrow(/destination/i);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('propagates a send rejection as a failed step (not connected / rejected)', async () => {
    const sendMessage = vi.fn().mockRejectedValue(new Error('ReticulumManager(ret): not connected'));
    getManager.mockReturnValue({ sourceType: 'reticulum', sendMessage });
    const deps = createMeshActionDeps();

    await expect(deps.sendMessage({ sourceId: 'ret', text: 'pong', channel: 0, destination: 'a1b2c3' }))
      .rejects.toThrow(/not connected/);
  });
});

// A Meshtastic text payload holds about 200 bytes (#6202). The engine must cut
// the body like every other automation sender does, and leave MeshCore alone.
describe('createMeshActionDeps sendMessage — Meshtastic 200-byte cut (#6202)', () => {
  beforeEach(() => { getManager.mockReset(); });

  const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

  it('cuts a long body to 200 bytes ending in ... on the direct Meshtastic path', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'x'.repeat(1257), channel: 0 });

    const sent = sendTextMessage.mock.calls[0][0] as string;
    expect(bytes(sent)).toBe(200);
    expect(sent.endsWith('...')).toBe(true);
  });

  it('cuts on a character boundary, never inside a multi-byte character', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: '\u{1F600}'.repeat(100), channel: 0 }); // 400 bytes of 4-byte emoji

    const sent = sendTextMessage.mock.calls[0][0] as string;
    expect(bytes(sent)).toBeLessThanOrEqual(200);
    expect(sent.endsWith('...')).toBe(true);
    expect(Array.from(sent.slice(0, -3)).every((ch) => ch === '\u{1F600}')).toBe(true);
  });

  it('cuts the queued DM path too', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    const enqueue = vi.fn().mockReturnValue('q1');
    getManager.mockReturnValue({ sendTextMessage, messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'y'.repeat(500), channel: 0, destination: 123, maxAttempts: 3 });

    expect(bytes(enqueue.mock.calls[0][0] as string)).toBe(200);
    expect(sendTextMessage).not.toHaveBeenCalled();
  });

  it('cuts the queued DM path on a character boundary too', async () => {
    const enqueue = vi.fn().mockReturnValue('q1');
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: '\u{1F600}'.repeat(100), channel: 0, destination: 123, maxAttempts: 3 });

    const sent = enqueue.mock.calls[0][0] as string;
    expect(bytes(sent)).toBeLessThanOrEqual(200);
    expect(sent.endsWith('...')).toBe(true);
    expect(Array.from(sent.slice(0, -3)).every((ch) => ch === '\u{1F600}')).toBe(true);
  });

  it('leaves a queued DM body that fits untouched', async () => {
    const enqueue = vi.fn().mockReturnValue('q1');
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), messageQueue: { enqueue } });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'z'.repeat(200), channel: 0, destination: 123, maxAttempts: 3 });

    expect(enqueue.mock.calls[0][0]).toBe('z'.repeat(200));
  });

  it('leaves a body that fits untouched', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'z'.repeat(200), channel: 0 });

    expect(sendTextMessage.mock.calls[0][0]).toBe('z'.repeat(200));
  });

  it('does not cut a MeshCore send', async () => {
    const sendMessage = vi.fn().mockResolvedValue(true);
    getManager.mockReturnValue({ sendMessage });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mc', text: 'w'.repeat(500), channel: 0 });

    expect(sendMessage.mock.calls[0][0]).toBe('w'.repeat(500));
  });
});

// #6330: the engine's split option now covers Meshtastic too, through the
// manager's shared sendAutomatedText.
describe('createMeshActionDeps sendMessage — Meshtastic split (#6330)', () => {
  beforeEach(() => { getManager.mockReset(); });

  it('sends a channel split direct through sendAutomatedText', async () => {
    const sendTextMessage = vi.fn();
    const sendAutomatedText = vi.fn().mockResolvedValue({ ok: true, totalParts: 2, truncated: false });
    getManager.mockReturnValue({ sendTextMessage, sendAutomatedText });
    const deps = createMeshActionDeps();

    const res = await deps.sendMessage({ sourceId: 'mt', text: 'z'.repeat(300), channel: 2, splitLongMessages: true, hopLimitOverride: 1 });

    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(sendAutomatedText).toHaveBeenCalledWith('z'.repeat(300), expect.objectContaining({
      channels: [2], split: true, direct: true, hopLimitOverride: 1,
    }));
    expect(res).toEqual({ ok: true, parts: 2, truncated: false });
  });

  it('keeps a queued DM on the queue (maxAttempts) when splitting', async () => {
    const sendAutomatedText = vi.fn().mockResolvedValue({ ok: true, totalParts: 3, truncated: true });
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), sendAutomatedText });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'q'.repeat(700), channel: 0, destination: 123, maxAttempts: 3, splitLongMessages: true });

    const opts = sendAutomatedText.mock.calls[0][1];
    expect(opts).toMatchObject({ destination: 123, maxAttempts: 3, split: true });
    expect(opts.direct).toBeUndefined();
  });

  it('throws when no part went out', async () => {
    const sendAutomatedText = vi.fn().mockResolvedValue({ ok: false, totalParts: 2, truncated: false });
    getManager.mockReturnValue({ sendTextMessage: vi.fn(), sendAutomatedText });
    const deps = createMeshActionDeps();

    await expect(deps.sendMessage({ sourceId: 'mt', text: 'z'.repeat(300), channel: 0, splitLongMessages: true }))
      .rejects.toThrow(/failed to send the Meshtastic message/);
  });

  it('ignores senderName on Meshtastic (#6341 P4)', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    getManager.mockReturnValue({ sendTextMessage });
    const deps = createMeshActionDeps();
    await deps.sendMessage({ sourceId: 'mt', text: 'hi', channel: 0, senderName: 'Bob' });
    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendTextMessage.mock.calls[0])).not.toContain('Bob');
  });

  it('split off keeps the old single truncated send', async () => {
    const sendTextMessage = vi.fn().mockResolvedValue(1);
    const sendAutomatedText = vi.fn();
    getManager.mockReturnValue({ sendTextMessage, sendAutomatedText });
    const deps = createMeshActionDeps();

    await deps.sendMessage({ sourceId: 'mt', text: 'x'.repeat(300), channel: 0 });

    expect(sendAutomatedText).not.toHaveBeenCalled();
    expect(Buffer.byteLength(sendTextMessage.mock.calls[0][0] as string, 'utf8')).toBe(200);
  });
});
