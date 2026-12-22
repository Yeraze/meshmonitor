/** VnReplayCursorStore (#6868): per-IP cursors that only move forward, persist, and prune. */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../services/database.js', () => ({ default: {} }));

import { VnReplayCursorStore, VN_REPLAY_CURSOR_TTL_MS, VN_REPLAY_SAVE_EVERY_MS, compareVnReplayCursor } from './vnReplayCursorStore.js';

function makeStore(initial: Record<string, unknown> | null = null) {
  const settings = new Map<string, string>();
  if (initial) settings.set('meshcoreVirtualNode.replayCursors.s', JSON.stringify(initial));
  let now = 1_000_000_000_000;
  const setSetting = vi.fn(async (k: string, v: string) => { settings.set(k, v); });
  const store = new VnReplayCursorStore('meshcoreVirtualNode.replayCursors.s', { getSetting: async (k) => settings.get(k) ?? null, setSetting }, () => now);
  const saved = () => JSON.parse(settings.get('meshcoreVirtualNode.replayCursors.s') ?? '{}');
  return { store, setSetting, saved, tick: (ms: number) => { now += ms; }, now: () => now };
}

describe('VnReplayCursorStore', () => {
  it('returns null for an unknown IP and the stored cursor for a known one', async () => {
    const { store } = makeStore({ '10.0.0.1': { at: 5, id: 'a', seen: 5 } });
    expect(await store.get('10.0.0.2')).toBeNull();
    expect(await store.get('10.0.0.1')).toEqual({ at: 5, id: 'a' });
  });

  it('never moves a cursor backwards', async () => {
    const { store } = makeStore();
    await store.advance('ip', { at: 200, id: 'b' }, true);
    await store.advance('ip', { at: 100, id: 'z' }, true);
    await store.advance('ip', { at: 200, id: 'a' }, true);
    expect(await store.get('ip')).toEqual({ at: 200, id: 'b' });
  });

  it('keeps IPs independent', async () => {
    const { store } = makeStore();
    await store.advance('phone', { at: 300, id: 'x' }, true);
    await store.advance('tablet', { at: 100, id: 'y' }, true);
    expect(await store.get('tablet')).toEqual({ at: 100, id: 'y' });
  });

  it('throttles writes to once a minute unless forced or flushed', async () => {
    const { store, setSetting, tick } = makeStore();
    await store.advance('ip', { at: 1, id: 'a' });
    await store.advance('ip', { at: 2, id: 'b' });
    expect(setSetting).toHaveBeenCalledTimes(1);
    tick(VN_REPLAY_SAVE_EVERY_MS);
    await store.advance('ip', { at: 3, id: 'c' });
    expect(setSetting).toHaveBeenCalledTimes(2);
    await store.advance('ip', { at: 4, id: 'd' });
    await store.flush();
    expect(setSetting).toHaveBeenCalledTimes(3);
  });

  it('forgets IPs not seen for the TTL when it saves', async () => {
    const { store, saved, now } = makeStore({ stale: { at: 1, id: 'a', seen: 1 } });
    await store.advance('fresh', { at: now(), id: 'b' }, true);
    expect(Object.keys(saved())).toEqual(['fresh']);
    expect(VN_REPLAY_CURSOR_TTL_MS).toBeGreaterThan(0);
  });

  it('survives a corrupt stored value', async () => {
    const settings = new Map([['meshcoreVirtualNode.replayCursors.s', '{not json']]);
    const store = new VnReplayCursorStore('meshcoreVirtualNode.replayCursors.s', { getSetting: async (k) => settings.get(k) ?? null, setSetting: async () => {} });
    expect(await store.get('ip')).toBeNull();
  });
});

describe('compareVnReplayCursor', () => {
  it('orders by time, then id', () => {
    expect(compareVnReplayCursor({ at: 1, id: 'b' }, { at: 2, id: 'a' })).toBeLessThan(0);
    expect(compareVnReplayCursor({ at: 2, id: 'a' }, { at: 2, id: 'b' })).toBeLessThan(0);
    expect(compareVnReplayCursor({ at: 2, id: 'a' }, { at: 2, id: 'a' })).toBe(0);
  });
});
