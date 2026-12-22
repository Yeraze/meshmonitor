/**
 * @vitest-environment jsdom
 *
 * The Workspace marks <html> while it is mounted, which scopes its search
 * fields' clear button (styles/search.css) to the Workspace; Classic, mounted
 * after it, gets no mark.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderHook } from '@testing-library/react';
import { useLayoutMarker } from '../useLayoutMarker';

describe('useLayoutMarker', () => {
  it('sets data-layout="workspace" on <html> while mounted and removes it after', () => {
    const { unmount } = renderHook(() => useLayoutMarker());
    expect(document.documentElement).toHaveAttribute('data-layout', 'workspace');
    unmount();
    expect(document.documentElement).not.toHaveAttribute('data-layout');
  });

  it('the search clear-button rule is scoped to it and coloured by tokens only', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/search.css'), 'utf8');
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+\{[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule.trim().startsWith(":root[data-layout='workspace'] input[type='search']::-webkit-search-cancel-button")).toBe(true);
      expect(rule).toMatch(/background-color: var\(--color-[a-z-]+\);/);
    }
  });

  it('WorkspaceApp loads the sheet and marks the page', () => {
    const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../WorkspaceApp.tsx'), 'utf8');
    expect(app).toContain("import './styles/search.css';");
    expect(app).toMatch(/useLayoutMarker\(\);/);
  });
});
