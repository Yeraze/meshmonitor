import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// jsdom does no layout, so guard the stylesheet itself: a bare `1fr` track
// cannot shrink below its button's min-content width, which pushed the 8th
// column out of the 400px modal once the scrollbar took its share.
const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'EmojiPickerModal.css'),
  'utf8',
);

describe('EmojiPickerModal grid CSS', () => {
  it('uses shrinkable 8-column tracks', () => {
    const tracks = [...css.matchAll(/grid-template-columns:\s*([^;]+);/g)].map(m => m[1].trim());
    expect(tracks).toEqual(['repeat(8, minmax(0, 1fr))']);
  });

  it('lets grid items shrink below their content width', () => {
    const item = css.match(/\.emoji-picker-item\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(item).toMatch(/min-width:\s*0/);
  });
});
