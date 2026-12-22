/**
 * Warning words (--ws-warning-text) stay readable: at least 4.5:1 (WCAG AA,
 * normal text) on Latte's surface, raised and sunken backgrounds, where the
 * shared 25% mix measured 3.92:1 on --color-surface. Computed from the theme
 * tokens in src/App.css and the mix in tokens.css, as the browser's
 * `color-mix(in srgb, …)` does.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const app = readFileSync(join(here, '../../App.css'), 'utf8');
const tokens = readFileSync(join(here, '../styles/tokens.css'), 'utf8');

const block = (css: string, selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return '';
  return css.slice(at, css.indexOf('}', at));
};
const hex = (body: string, name: string): number[] => {
  const m = new RegExp(`--${name}:\\s*#([0-9a-fA-F]{6})`).exec(body);
  if (!m) throw new Error(`no --${name}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
};
const share = (body: string): number | null => {
  const m = /--ws-warning-text:\s*color-mix\(in srgb, var\(--color-warning\) (\d+)%, var\(--color-text\)\)/.exec(body);
  return m ? Number(m[1]) / 100 : null;
};
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('warning text contrast', () => {
  it('Latte: 4.5:1 or better on surface, bg-raised and bg-sunken', () => {
    const theme = block(app, ":root[data-theme='latte']");
    const p = share(block(tokens, ":root[data-theme='latte']")) ?? share(block(tokens, ':root'));
    expect(p).not.toBeNull();
    const warn = hex(theme, 'color-warning');
    const text = hex(theme, 'color-text');
    const mixed = warn.map((w, i) => Math.round(w * p! + text[i] * (1 - p!)));
    for (const bg of ['color-surface', 'color-bg-raised', 'color-bg-sunken']) {
      expect(ratio(mixed, hex(theme, bg)), bg).toBeGreaterThanOrEqual(4.5);
    }
  });
});
