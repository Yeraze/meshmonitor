import { describe, it, expect } from 'vitest';
import {
  buildSubscribeRequest,
  encodeMinDeltas,
  parseSubscribeReply,
  randomPushTag,
} from './meshcoreTelemetrySubscription.js';

describe('meshcoreTelemetrySubscription wire format (#6695)', () => {
  it('encodes min-deltas as big-endian LPP triples on channel 1', () => {
    // 0.1 V → 10 (0.01 V units), type 116; 1.5 °C → 15 (0.1 °C units), type 103.
    expect(encodeMinDeltas(0.1, 1.5)).toEqual([1, 116, 0, 10, 1, 103, 0, 15]);
    expect(encodeMinDeltas(5, 25)).toEqual([1, 116, 0x01, 0xf4, 1, 103, 0x00, 0xfa]);
  });

  it('builds the subscribe body: type, LE tag, LE timeout, reserved, length, deltas', () => {
    const deltas = encodeMinDeltas(0.1, 1);
    const body = buildSubscribeRequest(0xfedcba98, 3600, deltas);
    expect(body.slice(0, 9)).toEqual([0x08, 0x98, 0xba, 0xdc, 0xfe, 0x10, 0x0e, 0, 8]);
    expect(body.slice(9)).toEqual(deltas);
    // Firmware needs 3..14 delta bytes.
    expect(deltas.length).toBeGreaterThanOrEqual(3);
    expect(deltas.length).toBeLessThanOrEqual(14);
  });

  it('parses the reply: LE expiry seconds and the scope name', () => {
    const scope = [...'de-by'].map((c) => c.charCodeAt(0));
    expect(parseSubscribeReply([0x10, 0x0e, 0, 0, ...scope])).toEqual({ expirySecs: 3600, scope: 'de-by' });
    expect(parseSubscribeReply([0x10, 0x0e, 0, 0])).toEqual({ expirySecs: 3600, scope: '' });
    // Refused: expiry 0.
    expect(parseSubscribeReply([0, 0, 0, 0])).toEqual({ expirySecs: 0, scope: '' });
    expect(parseSubscribeReply([])).toEqual({ expirySecs: 0, scope: '' });
    // Control bytes in the scope are dropped.
    expect(parseSubscribeReply([1, 0, 0, 0, 0x61, 0x07, 0x62]).scope).toBe('ab');
  });

  it('random push tags are non-zero u32', () => {
    for (let i = 0; i < 50; i++) {
      const t = randomPushTag();
      expect(Number.isInteger(t)).toBe(true);
      expect(t).toBeGreaterThan(0);
      expect(t).toBeLessThanOrEqual(0xffffffff);
    }
  });
});
