/**
 * Shared hooks and utils serve both layouts, so they never import from the Workspace layout
 * (src/workspace). A helper both need lives in src/utils (#6365: appReload moved there).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = fileURLToPath(new URL('..', import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('shared layering', () => {
  it.each(['hooks', 'utils'])('src/%s imports nothing from src/workspace', (folder) => {
    const offenders = sourceFiles(join(srcDir, folder)).filter((file) =>
      /from\s+['"](\.\.\/)+workspace\//.test(readFileSync(file, 'utf8')),
    );
    expect(offenders.map((f) => f.slice(srcDir.length))).toEqual([]);
  });
});
