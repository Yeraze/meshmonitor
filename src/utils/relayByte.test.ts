import { describe, it, expect } from 'vitest';
import { relayByteOf } from './relayByte.js';

describe('relayByteOf', () => {
  it('is the low byte, with 0x00 mapped to 0xFF like firmware (#6785)', () => {
    expect(relayByteOf(0xdeadbeef)).toBe(0xef);
    expect(relayByteOf(0xdead6e00)).toBe(0xff);
    expect(relayByteOf(0xdeadbeff)).toBe(0xff);
  });
});
