/**
 * #6806: auto-traceroute log rows with no reply must turn "failed" after the
 * timeout instead of staying "waiting" forever.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AutoTracerouteRepository } from './autoTraceroute.js';
import { createTestDb, type TestDb } from '../../server/test-helpers/testDb.js';

const NODE = 0x12345678;
const TIMEOUT_MS = 5 * 60 * 1000;

describe('AutoTracerouteRepository stale log rows (#6806)', () => {
  let t: TestDb;
  let repo: AutoTracerouteRepository;

  beforeEach(() => {
    t = createTestDb();
    repo = new AutoTracerouteRepository(t.db as any, 'sqlite');
  });

  afterEach(() => t.close());

  /** Insert a pending row, then back-date it by `ageMs`. */
  function addPending(ageMs: number, sourceId = 'src-a', node = NODE): number {
    const id = repo.logAutoTracerouteAttemptSync(node, 'Target', sourceId, 'scheduled');
    t.sqlite.prepare('UPDATE auto_traceroute_log SET timestamp = ? WHERE id = ?').run(Date.now() - ageMs, id);
    return id;
  }

  function statusOf(id: number): number | null {
    const row = t.sqlite.prepare('SELECT success FROM auto_traceroute_log WHERE id = ?').get(id) as { success: number | null };
    return row.success;
  }

  it('fails every stale pending row for one node, not just the newest', () => {
    const older = addPending(3 * 60 * 60 * 1000);
    const old = addPending(2 * 60 * 60 * 1000);
    const fresh = addPending(60 * 1000);

    const changed = repo.failStaleAutoTraceroutesSync(Date.now() - TIMEOUT_MS, 'src-a');

    expect(changed).toBe(2);
    expect(statusOf(older)).toBe(0);
    expect(statusOf(old)).toBe(0);
    expect(statusOf(fresh)).toBeNull();
  });

  it('leaves resolved rows and other sources alone', () => {
    const done = addPending(2 * 60 * 60 * 1000);
    repo.updateAutoTracerouteResultByNodeSync(NODE, true, 'src-a');
    const otherSource = addPending(2 * 60 * 60 * 1000, 'src-b');

    repo.failStaleAutoTraceroutesSync(Date.now() - TIMEOUT_MS, 'src-a');

    expect(statusOf(done)).toBe(1);
    expect(statusOf(otherSource)).toBeNull();
  });

  it('async form matches the sync form', async () => {
    const stale = addPending(2 * 60 * 60 * 1000);
    const changed = await repo.failStaleAutoTraceroutes(Date.now() - TIMEOUT_MS, 'src-a');
    expect(changed).toBe(1);
    expect(statusOf(stale)).toBe(0);
  });

  it('result-by-node only touches rows of the given source', () => {
    const a = addPending(60 * 1000, 'src-a');
    const b = addPending(30 * 1000, 'src-b');

    repo.updateAutoTracerouteResultByNodeSync(NODE, true, 'src-a');

    expect(statusOf(a)).toBe(1);
    expect(statusOf(b)).toBeNull();
  });
});
