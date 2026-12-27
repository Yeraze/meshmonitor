import { describe, expect, it } from 'vitest';
import {
  countQuickMessagePick, parseChannelQuickMessages, parseQuickMessageUsage, quickMessageChannelKey, quickMessageId, sortByUsage,
} from './quickMessages.js';

const list = ['a', 'b', 'c'].map((text) => ({ label: '', text }));

describe('quick message channels and usage (#6955)', () => {
  it('matches channels by name without case or a leading #', () => {
    expect(['#Test', ' test ', 'TEST', undefined].map(quickMessageChannelKey)).toEqual(['test', 'test', 'test', '']);
  });

  it('tells an empty own list from no own list, and ignores inherited keys', () => {
    expect(parseChannelQuickMessages({ test: [] }, 'test')).toEqual([]);
    expect(parseChannelQuickMessages({ test: [] }, 'other')).toBeNull();
    expect(parseChannelQuickMessages({}, 'constructor')).toBeNull();
    expect(parseChannelQuickMessages(undefined, 'test')).toBeNull();
  });

  it('sorts by count per scope and keeps the own order for ties', () => {
    let usage = countQuickMessagePick({}, 'x', 'c', list);
    usage = countQuickMessagePick(usage, 'x', 'c', list);
    usage = countQuickMessagePick(usage, 'y', 'b', list);
    expect(sortByUsage(list, usage, 'x').map((m) => m.text)).toEqual(['c', 'a', 'b']);
    expect(sortByUsage(list, usage, 'y').map((m) => m.text)).toEqual(['b', 'a', 'c']);
    expect(sortByUsage(list, usage, '').map((m) => m.text)).toEqual(['a', 'b', 'c']);
  });

  it('drops the counts of deleted messages and the oldest scope past the cap', () => {
    const before = { x: { [quickMessageId('gone')]: 9 } };
    expect(countQuickMessagePick(before, 'x', 'a', list)).toEqual({ x: { [quickMessageId('a')]: 1 } });
    const full = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`c${i}`, {}]));
    const next = Object.keys(countQuickMessagePick(full, 'new', 'a', list));
    expect(next).toHaveLength(51);
    expect(next).not.toContain('c0');
    expect(next.at(-1)).toBe('new');
  });

  it('reads malformed counts as none', () => {
    expect(parseQuickMessageUsage({ x: { a: 'many', b: 2, c: -1 }, y: 3 })).toEqual({ x: { b: 2 } });
    expect(parseQuickMessageUsage([1])).toEqual({});
  });
});
