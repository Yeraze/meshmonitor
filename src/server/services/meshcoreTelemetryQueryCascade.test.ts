/**
 * MeshCore telemetry query cascade (#6599): 3 direct tries, path reset, 1 flood.
 * Pure stubs; no RF.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  runTelemetryQueryCascade,
  meshcoreContactHasKnownPath,
  TELEMETRY_QUERY_DIRECT_TRIES,
  TELEMETRY_QUERY_FLOOD_TRIES,
} from './meshcoreTelemetryQueryCascade.js';

const empty = { written: 0, sources: [] as string[] };
const hit = { written: 3, sources: ['lpp:3'] };

function deps(results: Array<typeof empty>, opts: { knownPath?: boolean; reset?: boolean } = {}) {
  const order: string[] = [];
  const queue = [...results];
  return {
    order,
    d: {
      hasKnownPath: vi.fn(() => opts.knownPath ?? true),
      attempt: vi.fn(async () => {
        order.push('attempt');
        return queue.shift() ?? empty;
      }),
      resetPath: vi.fn(async () => {
        order.push('reset');
        return opts.reset ?? true;
      }),
      beforeRetry: vi.fn(() => order.push('stamp')),
    },
  };
}

describe('runTelemetryQueryCascade', () => {
  it('uses the approved budget: 3 direct + 1 flood', () => {
    expect(TELEMETRY_QUERY_DIRECT_TRIES).toBe(3);
    expect(TELEMETRY_QUERY_FLOOD_TRIES).toBe(1);
  });

  it('runs 3 direct tries, resets the path, then floods once when nothing answers', async () => {
    const { d, order } = deps([]);
    const r = await runTelemetryQueryCascade(d);
    expect(r.written).toBe(0);
    expect(r.attempts.map((a) => a.route)).toEqual(['direct', 'direct', 'direct', 'flood']);
    expect(r.pathReset).toBe(true);
    expect(d.attempt).toHaveBeenCalledTimes(4);
    expect(d.resetPath).toHaveBeenCalledTimes(1);
    // The reset sits between the last direct try and the flood; the floor is
    // re-stamped before every try after the first.
    expect(order).toEqual(['attempt', 'stamp', 'attempt', 'stamp', 'attempt', 'reset', 'stamp', 'attempt']);
  });

  it('stops at the first try that answers', async () => {
    const { d } = deps([empty, hit]);
    const r = await runTelemetryQueryCascade(d);
    expect(r.written).toBe(3);
    expect(r.sources).toEqual(['lpp:3']);
    expect(d.attempt).toHaveBeenCalledTimes(2);
    expect(d.resetPath).not.toHaveBeenCalled();
  });

  it('an answer on the flood try counts', async () => {
    const { d } = deps([empty, empty, empty, hit]);
    const r = await runTelemetryQueryCascade(d);
    expect(r.written).toBe(3);
    expect(r.attempts.at(-1)).toEqual({ route: 'flood', written: 3 });
  });

  it('with no known path sends ONE flood and does not reset', async () => {
    const { d } = deps([], { knownPath: false });
    const r = await runTelemetryQueryCascade(d);
    expect(r.attempts).toEqual([{ route: 'flood', written: 0 }]);
    expect(d.resetPath).not.toHaveBeenCalled();
    expect(d.beforeRetry).not.toHaveBeenCalled();
  });

  it('a failed path reset skips the flood (no reset, no flood)', async () => {
    const { d } = deps([], { reset: false });
    const r = await runTelemetryQueryCascade(d);
    expect(d.attempt).toHaveBeenCalledTimes(3);
    expect(r.stoppedEarly).toBe('reset_failed');
  });

  it('stops before the next try once shouldContinue turns false', async () => {
    const { d } = deps([]);
    let calls = 0;
    const r = await runTelemetryQueryCascade({ ...d, shouldContinue: () => calls++ < 1 });
    expect(d.attempt).toHaveBeenCalledTimes(1);
    expect(r.stoppedEarly).toBe('cancelled');
  });
});

describe('meshcoreContactHasKnownPath', () => {
  it.each([
    [{ pathLen: 0 }, true],
    [{ pathLen: 2 }, true],
    [{ pathLen: -1 }, false],
    [{ pathLen: 0xff }, false],
    [{ pathLen: null }, false],
    [{}, false],
    [undefined, false],
  ])('%j -> %s', (contact, expected) => {
    expect(meshcoreContactHasKnownPath(contact as never)).toBe(expected);
  });
});
