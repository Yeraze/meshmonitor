import { describe, expect, it } from 'vitest';
import { base91Encode } from './base91.js';
import { encodeMcoChannelDatagram, mcoChannelDatagramLength, MESHCORE_MAX_GROUP_DATA_LENGTH } from './channelDatagram.js';
import { encodeCandidate } from './compose/encodeCandidate.js';
import { blankPixels, paintCell, pixelsToRgba, PIXEL_PAINT_PROFILE, PIXEL_PAINT_SIDE } from './compose/pixelPaint.js';
import { encodeV3 } from './v3/encoder/encode.js';
import { meshcoreChannelDataAvailable, mcoImageBudget, mcoImageLimit, measureMcoMessage } from './imageBudget.js';
import { meshcoreChannelMaxBytes } from '../meshcoreMessageLimits.js';

/** Deterministic bytes, so the Base91 text is canonical. */
function bytes(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

describe('meshcoreChannelDataAvailable (#6680)', () => {
  it('needs a channel, no override and a known code of 11+', () => {
    expect(meshcoreChannelDataAvailable({ isChannel: true, firmwareVer: 11 })).toBe(true);
    expect(meshcoreChannelDataAvailable({ isChannel: true, firmwareVer: 14 })).toBe(true);
    expect(meshcoreChannelDataAvailable({ isChannel: true, firmwareVer: 10 })).toBe(false);
    expect(meshcoreChannelDataAvailable({ isChannel: true, firmwareVer: undefined })).toBe(false);
    expect(meshcoreChannelDataAvailable({ isChannel: true, firmwareVer: null })).toBe(false);
    expect(meshcoreChannelDataAvailable({ isChannel: false, firmwareVer: 14 })).toBe(false);
    expect(meshcoreChannelDataAvailable({ isChannel: true, senderNameOverride: true, firmwareVer: 14 })).toBe(false);
  });
});

describe('measureMcoMessage (#6680)', () => {
  const pic = `im4:${base91Encode(bytes(145))}`;

  it('text budget: UTF-8 bytes against the conversation limit', () => {
    const m = measureMcoMessage(pic, mcoImageBudget(155));
    expect(m).toEqual({ bytes: pic.length, limit: 155, channelData: false });
    expect(mcoImageLimit(mcoImageBudget(155))).toBe(155);
    expect(measureMcoMessage('héllo', mcoImageBudget(155)).bytes).toBe(6);
  });

  it('channel-data budget: the real envelope against 165, name included', () => {
    const b = mcoImageBudget(155, 'Bob');
    const m = measureMcoMessage(pic, b);
    // varuint(3) + "Bob" + 0x14 + 145-byte body
    expect(m).toEqual({ bytes: 1 + 3 + 1 + 145, limit: MESHCORE_MAX_GROUP_DATA_LENGTH, channelData: true });
    expect(m.bytes).toBe(encodeMcoChannelDatagram(pic, 'Bob')!.length);
    expect(mcoImageLimit(b)).toBe(165);
  });

  it('counts plain text as text even under a channel-data budget', () => {
    expect(measureMcoMessage('hello', mcoImageBudget(155, 'Bob'))).toEqual({ bytes: 5, limit: 155, channelData: false });
  });

  it('reports the uncapped size of a picture too big for a datagram', () => {
    const big = `im4:${base91Encode(bytes(200))}`;
    expect(mcoChannelDatagramLength(big, 'Bob')).toBe(205);
    expect(encodeMcoChannelDatagram(big, 'Bob')).toBeNull();
    const m = measureMcoMessage(big, mcoImageBudget(155, 'Bob'));
    expect(m.bytes > m.limit).toBe(true);
  });

  it('a busy drawing fits as channel data but not as channel text', () => {
    let p = blankPixels();
    const noise = bytes(PIXEL_PAINT_SIDE * PIXEL_PAINT_SIDE, 3);
    for (let i = 0; i < noise.length; i++) p = paintCell(p, i % PIXEL_PAINT_SIDE, Math.floor(i / PIXEL_PAINT_SIDE), noise[i] % 8);
    const r = encodeCandidate(pixelsToRgba(p), { longest: PIXEL_PAINT_SIDE, profile: PIXEL_PAINT_PROFILE, dither: false }, 'high', () => 0, { encodeV3 });
    const name = 'N'.repeat(31);
    const textLimit = meshcoreChannelMaxBytes(name);
    const asText = measureMcoMessage(r.im4Text, mcoImageBudget(textLimit));
    const asData = measureMcoMessage(r.im4Text, mcoImageBudget(textLimit, name));
    expect(asText.bytes).toBeGreaterThan(asText.limit);
    expect(asData.bytes).toBeLessThanOrEqual(asData.limit);
  });
});
