import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const script = path.join(import.meta.dirname, 'contact-sheet.mjs');

function run(phase) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  fs.writeFileSync(path.join(d, 'spec.md'), '- **P1 (1):** 01-01\n');
  fs.writeFileSync(path.join(d, 'canvas.json'), JSON.stringify({ order: ['01-01-shell.dc.html'] }));
  const r = spawnSync('node', [script, phase, '--spec', 'spec.md', '--canvas', 'canvas.json', '--out', 'out'], { cwd: d, encoding: 'utf8' });
  return { r, d };
}

test('a plain phase name builds its contact sheet', () => {
  const { r, d } = run('P1');
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(d, 'out/contact-P1.html'), 'utf8'), /01-01-shell/);
});

test('a phase with regex syntax is refused before it reaches the RegExp', () => {
  const { r } = run('P1|.*');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});
