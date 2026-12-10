/**
 * #6787: the phone tab bar is `--ws-tabbar-height` + `env(safe-area-inset-bottom)`
 * tall, but `--app-nav-bar-height` (like Classic's) carries only the first part.
 * A Workspace page that docks to the bar must add the inset itself, or its
 * bottom ~34 px sits under the bar in an iOS standalone PWA (Safari's own
 * inset is 0, so it only shows on the Home Screen app).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [],
  );
}

describe('Workspace pages clear the phone tab bar safe-area inset (#6787)', () => {
  it('every declaration using the bar height also adds env(safe-area-inset-bottom)', () => {
    const offenders: string[] = [];
    for (const file of cssFiles(resolve('src/workspace'))) {
      readFileSync(file, 'utf-8').split(/[;{}]/).forEach((decl) => {
        if (/var\(--(app-nav-bar-height|ws-tabbar-height)\b/.test(decl) && !decl.includes('safe-area-inset-bottom')) {
          offenders.push(`${file}: ${decl.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
