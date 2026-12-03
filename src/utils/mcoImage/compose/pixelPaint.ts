/**
 * Pixel Paint (#6680): a small drawing turned into an MCOimg picture.
 *
 * The grid and palette match MeshCore One's Pixel Paint (Avi0n/MeshCoreOne
 * PR #491, PixelPaintDraft) so a drawing looks the same in both apps:
 * a 16 x 16 grid, palette profile 2 (master8: white, gray, black, red,
 * yellow, green, blue, purple), white background, black brush.
 *
 * The drawing goes through the same encoder as an uploaded picture: as an
 * RGBA image whose every pixel is an exact palette colour, so the resize and
 * quantize steps leave the indices unchanged.
 */
import { PaletteProfile, type PaletteProfileId } from '../v3/constants.js';
import { PALETTE_RGB } from '../v3/palettes.js';
import type { RgbaImage } from './types.js';

export const PIXEL_PAINT_SIDE = 16;
export const PIXEL_PAINT_PROFILE: PaletteProfileId = PaletteProfile.master8;
/** Palette index of the background (white); the eraser paints this. */
export const PIXEL_PAINT_BACKGROUND = 0;
/** Palette index the brush starts with (black). */
export const PIXEL_PAINT_INITIAL_COLOR = 2;
/** Undo steps kept. */
export const PIXEL_PAINT_HISTORY_LIMIT = 100;

/** Palette colours as 0xRRGGBB, in index order. */
export const PIXEL_PAINT_PALETTE: readonly number[] = PALETTE_RGB[PIXEL_PAINT_PROFILE];
/** i18n key suffixes in palette order. */
export const PIXEL_PAINT_COLOR_KEYS = ['white', 'gray', 'black', 'red', 'yellow', 'green', 'blue', 'purple'] as const;

export type PixelPaintTool = 'brush' | 'eraser' | 'fill';

export function blankPixels(): Uint8Array {
  return new Uint8Array(PIXEL_PAINT_SIDE * PIXEL_PAINT_SIDE).fill(PIXEL_PAINT_BACKGROUND);
}

export function isBlank(pixels: ArrayLike<number>): boolean {
  for (let i = 0; i < pixels.length; i++) if (pixels[i] !== PIXEL_PAINT_BACKGROUND) return false;
  return true;
}

/** CSS colour for a palette index (picture content, not a theme colour). */
export function paletteCss(index: number): string {
  return `#${(PIXEL_PAINT_PALETTE[index] ?? 0).toString(16).padStart(6, '0')}`;
}

/** Copy with cell (x, y) set to `color`; the same array when nothing changes. */
export function paintCell(pixels: Uint8Array, x: number, y: number, color: number): Uint8Array {
  if (x < 0 || y < 0 || x >= PIXEL_PAINT_SIDE || y >= PIXEL_PAINT_SIDE) return pixels;
  const i = y * PIXEL_PAINT_SIDE + x;
  if (pixels[i] === color) return pixels;
  const next = pixels.slice();
  next[i] = color;
  return next;
}

/** 4-connected flood fill from (x, y); the same array when nothing changes. */
export function floodFill(pixels: Uint8Array, x: number, y: number, color: number): Uint8Array {
  const side = PIXEL_PAINT_SIDE;
  if (x < 0 || y < 0 || x >= side || y >= side) return pixels;
  const target = pixels[y * side + x];
  if (target === color) return pixels;
  const next = pixels.slice();
  const stack = [y * side + x];
  while (stack.length > 0) {
    const i = stack.pop() as number;
    if (next[i] !== target) continue;
    next[i] = color;
    const cx = i % side;
    const cy = (i - cx) / side;
    if (cx > 0) stack.push(i - 1);
    if (cx < side - 1) stack.push(i + 1);
    if (cy > 0) stack.push(i - side);
    if (cy < side - 1) stack.push(i + side);
  }
  return next;
}

/** The drawing as an opaque RGBA image of exact palette colours. */
export function pixelsToRgba(pixels: ArrayLike<number>): RgbaImage {
  const side = PIXEL_PAINT_SIDE;
  const rgba = new Uint8ClampedArray(side * side * 4);
  for (let i = 0; i < side * side; i++) {
    const c = PIXEL_PAINT_PALETTE[pixels[i]] ?? PIXEL_PAINT_PALETTE[PIXEL_PAINT_BACKGROUND];
    rgba[i * 4] = (c >> 16) & 0xff;
    rgba[i * 4 + 1] = (c >> 8) & 0xff;
    rgba[i * 4 + 2] = c & 0xff;
    rgba[i * 4 + 3] = 0xff;
  }
  return { width: side, height: side, rgba };
}
