/**
 * The settings-save wiring for auto-delete-by-distance (#6365): server.ts
 * routes the settings route's restart/stop callbacks to the source's own
 * manager through these functions. Every save, including one that turns the
 * feature on, must re-arm with 'settingsSaved': saving does not start a run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

import {
  restartDistanceDeleteAfterSave,
  stopDistanceDeleteAfterSave,
} from './distanceDeleteSaveCallbacks.js';

function makeRegistry() {
  const mgr = {
    startDistanceDeleteScheduler: vi.fn(async () => {}),
    stopDistanceDeleteScheduler: vi.fn(),
  };
  const getManager = vi.fn((id: string) => (id === 'src-1' ? mgr : undefined));
  return { mgr, registry: { getManager } };
}

describe('distance delete save callbacks', () => {
  let r: ReturnType<typeof makeRegistry>;
  beforeEach(() => { r = makeRegistry(); });

  it("a save re-arms the source's scheduler with 'settingsSaved', never 'startup'", () => {
    restartDistanceDeleteAfterSave(r.registry, 'src-1');
    expect(r.mgr.startDistanceDeleteScheduler).toHaveBeenCalledTimes(1);
    expect(r.mgr.startDistanceDeleteScheduler).toHaveBeenCalledWith('settingsSaved');
  });

  it('is a no-op for a null sourceId or an unknown source', () => {
    restartDistanceDeleteAfterSave(r.registry, null);
    restartDistanceDeleteAfterSave(r.registry, 'nope');
    stopDistanceDeleteAfterSave(r.registry, undefined);
    stopDistanceDeleteAfterSave(r.registry, 'nope');
    expect(r.mgr.startDistanceDeleteScheduler).not.toHaveBeenCalled();
    expect(r.mgr.stopDistanceDeleteScheduler).not.toHaveBeenCalled();
  });

  it("stop routes to the source's own manager", () => {
    stopDistanceDeleteAfterSave(r.registry, 'src-1');
    expect(r.mgr.stopDistanceDeleteScheduler).toHaveBeenCalledTimes(1);
  });

  it('logs, not throws, when the restart fails', async () => {
    r.mgr.startDistanceDeleteScheduler.mockRejectedValueOnce(new Error('boom'));
    expect(() => restartDistanceDeleteAfterSave(r.registry, 'src-1')).not.toThrow();
    await Promise.resolve();
  });
});

// server.ts is too heavy to import in a unit test; read its source instead
// (the same approach as server.settings-persistence.test.ts).
describe('server.ts wiring', () => {
  const serverSource = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../server.ts'),
    'utf8',
  );

  it('routes the settings callbacks through these functions', () => {
    expect(serverSource).toMatch(
      /restartAutoDeleteByDistanceService:\s*\(sourceId\?: string \| null\)\s*=>\s*restartDistanceDeleteAfterSave\(sourceManagerRegistry, sourceId\)/,
    );
    expect(serverSource).toMatch(
      /stopAutoDeleteByDistanceService:\s*\(sourceId\?: string \| null\)\s*=>\s*stopDistanceDeleteAfterSave\(sourceManagerRegistry, sourceId\)/,
    );
  });

  it('does not start the distance delete scheduler directly from server.ts', () => {
    const codeLines = serverSource.split('\n').filter((line) => !line.trim().startsWith('//'));
    expect(codeLines.filter((line) => line.includes('startDistanceDeleteScheduler('))).toEqual([]);
  });
});
