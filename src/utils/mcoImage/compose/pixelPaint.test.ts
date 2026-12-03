import { describe, expect, it } from 'vitest';
import { encodeV3 } from '../v3/encoder/encode.js';
import { decodeV3Text } from '../v3/decoder.js';
import { decodeV4Text } from '../v4/decoder.js';
import { encodeCandidate } from './encodeCandidate.js';
import { encodeMcoChannelDatagram, decodeMcoChannelDatagram, MCO_ADVANCED_DATA_TYPE } from '../channelDatagram.js';
import {
  blankPixels,
  floodFill,
  isBlank,
  paintCell,
  paletteCss,
  pixelsToRgba,
  PIXEL_PAINT_PALETTE,
  PIXEL_PAINT_PROFILE,
  PIXEL_PAINT_SIDE,
} from './pixelPaint.js';

const S = PIXEL_PAINT_SIDE;

describe('pixelPaint model (#6680)', () => {
  it('matches MeshCore One: 16 x 16, master8 palette white..purple', () => {
    expect(S).toBe(16);
    expect(PIXEL_PAINT_PROFILE).toBe(2);
    expect(PIXEL_PAINT_PALETTE.map((_, i) => paletteCss(i))).toEqual([
      '#ffffff', '#8d8d8d', '#000000', '#fe2400', '#f1d100', '#47c000', '#3d69ff', '#7900ff',
    ]);
  });

  it('paints one cell and returns the same array for a no-op', () => {
    const a = blankPixels();
    const b = paintCell(a, 3, 4, 2);
    expect(b).not.toBe(a);
    expect(b[4 * S + 3]).toBe(2);
    expect(isBlank(a)).toBe(true);
    expect(isBlank(b)).toBe(false);
    expect(paintCell(b, 3, 4, 2)).toBe(b);
    expect(paintCell(b, -1, 0, 2)).toBe(b);
    expect(paintCell(b, S, 0, 2)).toBe(b);
  });

  it('fills the 4-connected region only', () => {
    let p = blankPixels();
    // A closed box from (2,2) to (5,5).
    for (let i = 2; i <= 5; i++) {
      p = paintCell(p, i, 2, 2);
      p = paintCell(p, i, 5, 2);
      p = paintCell(p, 2, i, 2);
      p = paintCell(p, 5, i, 2);
    }
    const inside = floodFill(p, 3, 3, 3);
    expect(inside[3 * S + 3]).toBe(3);
    expect(inside[4 * S + 4]).toBe(3);
    expect(inside[0]).toBe(0); // outside untouched
    expect(floodFill(inside, 3, 3, 3)).toBe(inside);
    const outside = floodFill(p, 0, 0, 4);
    expect(outside[0]).toBe(4);
    expect(outside[3 * S + 3]).toBe(0);
  });

  it('round-trips a drawing through the shared encoder as IM3, IM4 and a group datagram', () => {
    let p = blankPixels();
    for (let c = 0; c < 8; c++) for (let x = 0; x < S; x++) p = paintCell(p, x, c * 2, c);
    p = paintCell(p, 7, 7, 6);
    const r = encodeCandidate(pixelsToRgba(p), { longest: S, profile: PIXEL_PAINT_PROFILE, dither: false }, 'normal', () => 0, { encodeV3 });
    expect([r.w, r.h]).toEqual([S, S]);
    expect(Array.from(decodeV3Text(r.im3Text).pixels)).toEqual(Array.from(p));
    const fig = decodeV4Text(r.im4Text).document.figures[0];
    expect(fig.kind).toBe('raster');
    expect(Array.from((fig as { pixels: ArrayLike<number> }).pixels)).toEqual(Array.from(p));
    for (const text of [r.im3Text, r.im4Text]) {
      const dg = encodeMcoChannelDatagram(text, 'Painter');
      expect(dg).not.toBeNull();
      expect(decodeMcoChannelDatagram(MCO_ADVANCED_DATA_TYPE, dg)?.text).toBe(text);
    }
  });
});
