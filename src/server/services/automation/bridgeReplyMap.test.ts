import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  BoundedTtlMap,
  BRIDGE_REPLY_TTL_MS,
  BRIDGE_REPLY_MAX_ENTRIES,
  bridgeRelayDirection,
  clearBridgeReplyMaps,
  lookupRelayedFromMeshtastic,
  mentionName,
  recordRelayedFromMeshtastic,
  resolveBridgedMention,
} from './bridgeReplyMap.js';
import { executeAction, type ActionDeps } from './actionExecutor.js';
import type { EngineEvalContext } from './engineContext.js';
import type { AutomationNode } from '../../../types/automation.js';
import type { VariableResolver } from './variableResolver.js';
import { REPLY_CONTEXT_REPLY, REPLY_CONTEXT_TAPBACK } from '../../../utils/replyContext.js';

describe('BoundedTtlMap', () => {
  it('expires an entry after the TTL', () => {
    const m = new BoundedTtlMap<number>();
    m.set('a', 1, 0);
    expect(m.get('a', BRIDGE_REPLY_TTL_MS - 1)).toBe(1);
    expect(m.get('a', BRIDGE_REPLY_TTL_MS)).toBeUndefined();
    expect(m.size).toBe(0);
  });

  it('evicts the oldest entry past the cap', () => {
    const m = new BoundedTtlMap<number>();
    for (let i = 0; i <= BRIDGE_REPLY_MAX_ENTRIES; i++) m.set(`k${i}`, i, i);
    expect(m.size).toBe(BRIDGE_REPLY_MAX_ENTRIES);
    expect(m.get('k0', 1000)).toBeUndefined();
    expect(m.get('k1', 1000)).toBe(1);
    expect(m.get(`k${BRIDGE_REPLY_MAX_ENTRIES}`, 1000)).toBe(BRIDGE_REPLY_MAX_ENTRIES);
  });

  it('a re-set moves the key to newest so it survives eviction', () => {
    const m = new BoundedTtlMap<number>(BRIDGE_REPLY_TTL_MS, 2);
    m.set('a', 1, 0);
    m.set('b', 2, 1);
    m.set('a', 3, 2);
    m.set('c', 4, 3);
    expect(m.get('b', 4)).toBeUndefined();
    expect(m.get('a', 4)).toBe(3);
  });
});

describe('mentions', () => {
  it('treats MT@name and name as the same sender', () => {
    expect(mentionName('MT@bob')).toBe('bob');
    expect(mentionName(' mt@Bob ')).toBe('Bob');
    expect(mentionName('bob')).toBe('bob');
  });

  const known = (n: string) => (n.toLowerCase() === 'bob' ? 42 : undefined);

  it('strips the leading @[name] token (with or without a colon)', () => {
    expect(resolveBridgedMention('@[bob] thanks', known)).toEqual({ value: 42, stripped: 'thanks' });
    expect(resolveBridgedMention('@[bob]: thanks', known)).toEqual({ value: 42, stripped: 'thanks' });
    expect(resolveBridgedMention('@[MT@bob] thanks', known)).toEqual({ value: 42, stripped: 'thanks' });
  });

  it('strips a mention in the middle of the text', () => {
    expect(resolveBridgedMention('thanks @[Bob] see you', known)).toEqual({ value: 42, stripped: 'thanks see you' });
  });

  it('skips unknown mentions and uses the first known one', () => {
    expect(resolveBridgedMention('@[zed] @[bob] hi', known)).toEqual({ value: 42, stripped: '@[zed] hi' });
    expect(resolveBridgedMention('@[zed] hi', known)).toBeUndefined();
    expect(resolveBridgedMention('bob hi', known)).toBeUndefined();
  });

  it('leaves a mention-only message alone', () => {
    expect(resolveBridgedMention('@[bob]', known)).toBeUndefined();
  });
});

describe('bridgeRelayDirection', () => {
  it('needs a channel message with its own protocol tag', () => {
    expect(bridgeRelayDirection({ protocol: 'meshtastic', isChannel: true, isDM: false }, 'MT@bob: hi')).toBe('mt-to-mc');
    expect(bridgeRelayDirection({ protocol: 'meshcore', isChannel: true, isDM: false }, 'MC@al: hi')).toBe('mc-to-mt');
    expect(bridgeRelayDirection({ protocol: 'meshtastic', isChannel: true, isDM: false }, 'hello bob')).toBeNull();
    expect(bridgeRelayDirection({ protocol: 'meshtastic', isChannel: false, isDM: true }, 'MT@bob: hi')).toBeNull();
    expect(bridgeRelayDirection({ protocol: 'meshcore', isChannel: true, isDM: false }, 'MT@bob: hi')).toBeNull();
  });
});

// ---- End to end through action.sendMessage, with the stock Bridge action ----

const BRIDGE_TEXT = '{{ trigger.protocolShort }}@{{ trigger.fromName }}: {{ trigger.replyContext }}{{ trigger.text }}';
const MT = 'mt-src';
const MC = 'mc-src';

const toMc: AutomationNode = { id: 'a', type: 'action.sendMessage' as any, params: { text: BRIDGE_TEXT, sourceIds: [MC], channels: [{ name: 'Public', protocol: 'meshcore' }] } };
const toMt: AutomationNode = { id: 'a', type: 'action.sendMessage' as any, params: { text: BRIDGE_TEXT, sourceIds: [MT], channels: [{ name: 'Primary', protocol: 'meshtastic' }] } };

function harness(mtPacketId = 5555) {
  const sends: any[] = [];
  const deps = {
    sendMessage: async (a: any) => { sends.push(a); return a.sourceId === MT ? mtPacketId : true; },
  } as unknown as ActionDeps;
  return { sends, deps };
}

function ctx(sourceId: string, fields: Record<string, unknown>, dryRun = false): EngineEvalContext {
  const protocols: Record<string, string> = { [MT]: 'meshtastic', [MC]: 'meshcore' };
  const channels: Record<string, Array<{ id: number; name: string; role: number }>> = {
    [MT]: [{ id: 0, name: 'Primary', role: 1 }],
    [MC]: [{ id: 0, name: 'Public', role: 1 }],
  };
  return {
    trigger: { triggerType: 'trigger.message', sourceId, subjectNodeNum: 1, timestamp: 0, fields },
    vars: { getValue: async () => null } as unknown as VariableResolver,
    data: {
      getNode: async () => null,
      getTelemetry: async () => null,
      getSourceProtocol: async (sid: string) => protocols[sid] ?? null,
      getChannels: async (sid: string) => channels[sid] ?? [],
    } as any,
    varCtx: { sourceId, nodeNum: 1 },
    now: 0,
    ...(dryRun ? { dryRun: true } : {}),
  };
}

const mtMsg = (f: Record<string, unknown>) => ({
  protocol: 'meshtastic', protocolShort: 'MT', isChannel: true, isDM: false, channel: 0, replyContext: '', ...f,
});
const mcMsg = (f: Record<string, unknown>) => ({
  protocol: 'meshcore', protocolShort: 'MC', isChannel: true, isDM: false, channel: 0, replyContext: '', isTapback: false, ...f,
});

describe('MT↔MC Bridge reply threading (#6667)', () => {
  beforeEach(() => {
    clearBridgeReplyMaps();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it('MC→MT: an @[name] mention of a relayed MT sender threads onto their packet and drops the token', async () => {
    const h = harness();
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'bob', text: 'hello', packetId: 1001 })), h.deps);
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0].text).toBe('MT@bob: hello');

    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: '@[bob] thanks' })), h.deps);
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1]).toMatchObject({ sourceId: MT, channel: 0, text: 'MC@alice: thanks', replyId: 1001 });
  });

  it('MC→MT: the @[MT@name] form resolves too', async () => {
    const h = harness();
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'Bob', text: 'hello', packetId: 1001 })), h.deps);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: '@[MT@bob]: ok' })), h.deps);
    expect(h.sends[1]).toMatchObject({ text: 'MC@alice: ok', replyId: 1001 });
  });

  it('MC→MT: uses the sender\'s LAST relayed packet', async () => {
    const h = harness();
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'bob', text: 'one', packetId: 1001 })), h.deps);
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'bob', text: 'two', packetId: 1002 })), h.deps);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: '@[bob] hi' })), h.deps);
    expect(h.sends[2].replyId).toBe(1002);
  });

  it('MC→MT: no mention, or an unknown one, relays exactly as today', async () => {
    const h = harness();
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'bob', text: 'hello', packetId: 1001 })), h.deps);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: 'plain' })), h.deps);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: '@[zed] hi' })), h.deps);
    expect(h.sends[1]).toMatchObject({ text: 'MC@alice: plain', replyId: undefined });
    expect(h.sends[2]).toMatchObject({ text: 'MC@alice: @[zed] hi', replyId: undefined });
  });

  it('MC→MT: the mapping expires after 2 hours', async () => {
    const h = harness();
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'bob', text: 'hello', packetId: 1001 })), h.deps);
    vi.setSystemTime(1_000_000 + BRIDGE_REPLY_TTL_MS);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: '@[bob] late' })), h.deps);
    expect(h.sends[1]).toMatchObject({ text: 'MC@alice: @[bob] late', replyId: undefined });
  });

  it('MT→MC: a reply to a packet relayed from MeshCore mentions the MeshCore sender', async () => {
    const h = harness(7777);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: 'anyone there?' })), h.deps);
    expect(h.sends[0].text).toBe('MC@alice: anyone there?');

    await executeAction(toMc, ctx(MT, mtMsg({
      fromName: 'carol', text: 'yes', packetId: 2001, replyId: 7777, replyContext: REPLY_CONTEXT_REPLY,
    })), h.deps);
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1]).toMatchObject({ sourceId: MC, text: 'MT@carol: @[alice] yes' });
  });

  it('MT→MC: tapbacks and replies to other packets keep today\'s prefix', async () => {
    const h = harness(7777);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: 'hi' })), h.deps);
    await executeAction(toMc, ctx(MT, mtMsg({
      fromName: 'carol', text: '👍', packetId: 2001, replyId: 7777, replyContext: REPLY_CONTEXT_TAPBACK, isTapback: true,
    })), h.deps);
    await executeAction(toMc, ctx(MT, mtMsg({
      fromName: 'carol', text: 'hm', packetId: 2002, replyId: 9999, replyContext: REPLY_CONTEXT_REPLY,
    })), h.deps);
    expect(h.sends[1].text).toBe(`MT@carol: ${REPLY_CONTEXT_TAPBACK}👍`);
    expect(h.sends[2].text).toBe(`MT@carol: ${REPLY_CONTEXT_REPLY}hm`);
  });

  it('MT→MC: a reply on another Meshtastic source does not match', async () => {
    const h = harness(7777);
    await executeAction(toMt, ctx(MC, mcMsg({ fromName: 'alice', text: 'hi' })), h.deps);
    await executeAction(toMc, ctx('other-mt', mtMsg({
      fromName: 'carol', text: 'yes', packetId: 2001, replyId: 7777, replyContext: REPLY_CONTEXT_REPLY,
    })), h.deps);
    expect(h.sends[1].text).toBe(`MT@carol: ${REPLY_CONTEXT_REPLY}yes`);
  });

  it('a dry run records nothing', async () => {
    const h = harness();
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'bob', text: 'hello', packetId: 1001 }), true), h.deps);
    expect(lookupRelayedFromMeshtastic(MT, 0, 'bob', Date.now())).toBeUndefined();
  });

  it('a relay that was skipped records nothing', async () => {
    const sends: any[] = [];
    const deps = { sendMessage: async (a: any) => { sends.push(a); return { skipped: true, reason: 'x' }; } } as unknown as ActionDeps;
    await executeAction(toMc, ctx(MT, mtMsg({ fromName: 'bob', text: 'hello', packetId: 1001 })), deps);
    expect(lookupRelayedFromMeshtastic(MT, 0, 'bob', Date.now())).toBeUndefined();
  });

  it('per source + channel: a packet on one MT channel never threads onto another', () => {
    recordRelayedFromMeshtastic(MT, 1, 'bob', 1001, Date.now());
    expect(lookupRelayedFromMeshtastic(MT, 0, 'bob', Date.now())).toBeUndefined();
    expect(lookupRelayedFromMeshtastic(MT, 1, 'BOB', Date.now())).toBe(1001);
  });
});
