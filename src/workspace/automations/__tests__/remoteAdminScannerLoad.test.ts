/**
 * Remote Admin Scanner load (#6365). `GET /api/settings?sourceId=` no longer
 * back-fills the scanner keys from the global row, so a source with none of
 * its own reads as off, matching the server (which reads only the source row).
 */
import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import { builtinTable, type MeshtasticCtx } from '../builtins';

const t = ((key: string, def?: unknown) => (typeof def === 'string' ? def : key)) as unknown as TFunction;

function scanner(settings: Record<string, unknown>) {
  const ctx: MeshtasticCtx = {
    channels: [], nodes: [], scripts: [], candidates: [], localNodeNum: null,
    settings: async () => settings,
  };
  const b = builtinTable(t, ctx).find((x) => x.id === 'remote-admin-scanner');
  if (!b) throw new Error('remote-admin-scanner built-in missing');
  return b;
}

describe('remote-admin-scanner load (#6365)', () => {
  it('reads as off, with the 168 h default expiry, when the source has no scanner rows', async () => {
    const v = await scanner({}).load('src-a');
    expect(v.enabled).toBe(false);
    expect(v.expirationHours).toBe(168);
  });

  it("reads the source's own interval as on", async () => {
    const v = await scanner({ remoteAdminScannerIntervalMinutes: '15', remoteAdminScannerExpirationHours: '48' }).load('src-a');
    expect(v).toMatchObject({ enabled: true, intervalMinutes: 15, expirationHours: 48 });
  });
});
