/**
 * Regression tests for Classic header button icon alignment and mobile height.
 *
 * 1. `.back-to-sources-btn` renders `<UiIcon name="back" size={16} /> Sources`.
 *    Without flex centering, the inline `<svg>` sits on the text baseline and
 *    leaves descender space below it, visually misaligning the arrow and text.
 * 2. Classic header icon wrappers (`.user-icon`, `.admin-badge`,
 *    `.update-method-indicator`, `.app-header .login-button > span:first-child`)
 *    each wrap an inline `<UiIcon>` inside a flex container. Without
 *    `display: inline-flex; align-items: center; justify-content: center;
 *    line-height: 1`, each span keeps an inline line box with descender space
 *    below the SVG, shifting the icon upward relative to sibling text and
 *    inflating button height.
 * 3. On mobile (`max-width: 768px`) and compact landscape (`max-height: 500px`
 *    in landscape), `--header-height` drops to `40px`. Without reduced padding
 *    (and landscape font-size/line-height), `.user-menu-button` keeps its
 *    desktop `8px 16px` padding and nearly fills or overflows the 40px bar.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createResolver,
  type Viewport,
  PORTRAIT_PHONE,
  LANDSCAPE_PHONE,
  LANDSCAPE_BIG_PHONE,
  LANDSCAPE_SMALL_PHONE,
  DESKTOP,
} from './cssCascadeResolver';

const appCss = readFileSync(resolve('src/App.css'), 'utf-8');
const headerCss = readFileSync(resolve('src/components/AppHeader/AppHeader.css'), 'utf-8');
const dashboardCss = readFileSync(resolve('src/styles/dashboard.css'), 'utf-8');

const resolveApp = createResolver(appCss);
const resolveHeader = createResolver(headerCss);
const resolveDashboard = createResolver(dashboardCss);

/** Smallest phone width still in circulation (matches AppHeader.mobileChrome.test.tsx). */
const NARROW_PHONE: Viewport = { width: 320, height: 568 };

const ALL_VIEWPORTS: Array<[string, Viewport]> = [
  ['narrow portrait phone (320)', NARROW_PHONE],
  ['portrait phone', PORTRAIT_PHONE],
  ['landscape phone', LANDSCAPE_PHONE],
  ['landscape big phone', LANDSCAPE_BIG_PHONE],
  ['landscape small phone', LANDSCAPE_SMALL_PHONE],
  ['desktop', DESKTOP],
];

const NARROW_COMPACT_VIEWPORTS: Array<[string, Viewport]> = [
  ['narrow portrait phone (320)', NARROW_PHONE],
  ['portrait phone', PORTRAIT_PHONE],
  ['landscape small phone', LANDSCAPE_SMALL_PHONE],
];

const WIDE_LANDSCAPE_VIEWPORTS: Array<[string, Viewport]> = [
  ['landscape phone', LANDSCAPE_PHONE],
  ['landscape big phone', LANDSCAPE_BIG_PHONE],
];

const COMPACT_HEADER_VIEWPORTS: Array<[string, Viewport]> = [
  ...NARROW_COMPACT_VIEWPORTS,
  ...WIDE_LANDSCAPE_VIEWPORTS,
];

function lengthToPx(token: string): number {
  if (token === '0') return 0;
  const px = /^([\d.]+)px$/.exec(token);
  if (px) return Number(px[1]);
  const rem = /^([\d.]+)rem$/.exec(token);
  if (rem) return Number(rem[1]) * 16;
  throw new Error(`Unsupported CSS length token: ${token}`);
}

/**
 * Total vertical padding (top + bottom) in px for a selector at a viewport,
 * accounting for 1/2/3/4-value `padding` shorthand as well as longhand overrides.
 */
function resolvedVerticalPaddingPx(
  resolver: ReturnType<typeof createResolver>,
  selector: string,
  vp: Viewport
): number {
  const shorthand = resolver(selector, 'padding', vp);
  expect(shorthand).not.toBeNull();
  const tokens = shorthand!.trim().split(/\s+/);
  let top = lengthToPx(tokens[0]);
  let bottom = lengthToPx(tokens.length >= 3 ? tokens[2] : tokens[0]);

  const paddingBlock = resolver(selector, 'padding-block', vp);
  if (paddingBlock !== null) {
    const blockTokens = paddingBlock.trim().split(/\s+/);
    top = lengthToPx(blockTokens[0]);
    bottom = lengthToPx(blockTokens[1] ?? blockTokens[0]);
  }
  const paddingTop = resolver(selector, 'padding-top', vp);
  if (paddingTop !== null) top = lengthToPx(paddingTop.trim());
  const paddingBottom = resolver(selector, 'padding-bottom', vp);
  if (paddingBottom !== null) bottom = lengthToPx(paddingBottom.trim());

  return top + bottom;
}

describe('Classic header button icon alignment and mobile height', () => {
  it.each(ALL_VIEWPORTS)('vertically aligns icon and label in .back-to-sources-btn on %s', (_label, vp) => {
    expect(resolveHeader('.back-to-sources-btn', 'display', vp)).toBe('inline-flex');
    expect(resolveHeader('.back-to-sources-btn', 'align-items', vp)).toBe('center');
    const gap = resolveHeader('.back-to-sources-btn', 'gap', vp);
    expect(gap).not.toBeNull();
    expect(parseFloat(gap!)).toBeGreaterThan(0);

    // dashboard.css is loaded after AppHeader.css for 4 of the 5 Classic
    // source headers; ensure it does not clobber flex alignment.
    const dashDisplay = resolveDashboard('.dashboard-topbar .back-to-sources-btn', 'display', vp);
    expect(dashDisplay === null || dashDisplay === 'inline-flex' || dashDisplay === 'flex').toBe(true);
    const dashAlign = resolveDashboard('.dashboard-topbar .back-to-sources-btn', 'align-items', vp);
    expect(dashAlign === null || dashAlign === 'center').toBe(true);
  });

  it.each(ALL_VIEWPORTS)('centers icons without baseline descender offset in Classic header icon wrappers on %s', (_label, vp) => {
    for (const selector of ['.user-icon', '.admin-badge']) {
      expect(resolveApp(selector, 'display', vp)).toBe('inline-flex');
      expect(resolveApp(selector, 'align-items', vp)).toBe('center');
      expect(resolveApp(selector, 'justify-content', vp)).toBe('center');
      expect(resolveApp(selector, 'line-height', vp)).toBe('1');
    }

    for (const selector of ['.update-method-indicator', '.app-header .login-button > span:first-child']) {
      expect(resolveHeader(selector, 'display', vp)).toBe('inline-flex');
      expect(resolveHeader(selector, 'align-items', vp)).toBe('center');
      expect(resolveHeader(selector, 'justify-content', vp)).toBe('center');
      expect(resolveHeader(selector, 'line-height', vp)).toBe('1');
    }
  });

  it.each(COMPACT_HEADER_VIEWPORTS)('keeps .user-menu-button flex-centered and compacts padding/gap on %s', (_label, vp) => {
    expect(resolveApp('.user-menu-button', 'display', vp)).toBe('flex');
    expect(resolveApp('.user-menu-button', 'align-items', vp)).toBe('center');
    expect(resolveApp('.dashboard-topbar-actions .user-menu', 'margin-left', vp)).toBe('0');

    const desktopVertPad = resolvedVerticalPaddingPx(resolveApp, '.user-menu-button', DESKTOP);
    const compactVertPad = resolvedVerticalPaddingPx(resolveApp, '.user-menu-button', vp);
    expect(compactVertPad).toBeLessThan(desktopVertPad);
    expect(resolveApp('.user-menu-button', 'gap', vp)).toBe('6px');

    // No explicit height/min-height override inflating the button past the 40px bar.
    for (const prop of ['height', 'min-height'] as const) {
      const val = resolveApp('.user-menu-button', prop, vp);
      if (val !== null) expect(lengthToPx(val)).toBeLessThanOrEqual(32);
    }
  });

  it.each(NARROW_COMPACT_VIEWPORTS)('fits collapsed icon-only .user-menu-button comfortably inside the 40px header on %s', (_label, vp) => {
    expect(resolveApp('.user-name', 'display', vp)).toBe('none');
    const compactVertPad = resolvedVerticalPaddingPx(resolveApp, '.user-menu-button', vp);
    // 18px default UiIcon + 2px top/bottom border + vertical padding.
    expect(18 + 2 + compactVertPad).toBeLessThanOrEqual(32);
  });

  it.each(WIDE_LANDSCAPE_VIEWPORTS)('keeps .user-name visible and constrains typography inside the 40px landscape header on %s', (_label, vp) => {
    expect(resolveApp('.user-name', 'display', vp)).toBeNull();
    const fontSize = resolveApp('.user-menu-button', 'font-size', vp);
    expect(fontSize).toBe('0.85em');
    const lineHeight = resolveApp('.user-menu-button', 'line-height', vp);
    expect(lineHeight).toBe('1.2');

    const compactVertPad = resolvedVerticalPaddingPx(resolveApp, '.user-menu-button', vp);
    // At 16px body, 0.85em * 1.2 ≈ 16.32px < 18px icon height, so 18px icon governs.
    const textLineHeightPx = 16 * parseFloat(fontSize!) * Number(lineHeight!);
    const contentHeightPx = Math.max(18, textLineHeightPx);
    expect(contentHeightPx + 2 + compactVertPad).toBeLessThanOrEqual(32);
  });

  it('preserves desktop .user-menu-button padding, gap, and visible username', () => {
    expect(resolveApp('.user-menu-button', 'display', DESKTOP)).toBe('flex');
    expect(resolveApp('.user-menu-button', 'align-items', DESKTOP)).toBe('center');
    expect(resolveApp('.user-menu-button', 'padding', DESKTOP)).toBe('8px 16px');
    expect(resolveApp('.user-menu-button', 'gap', DESKTOP)).toBe('8px');
    expect(resolveApp('.user-name', 'display', DESKTOP)).toBeNull();
  });
});
