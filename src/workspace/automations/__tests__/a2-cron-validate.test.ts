import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import { builtinTable, type MeshtasticCtx } from '../builtins';

const t = ((k: string, d?: unknown) => (typeof d === 'string' ? d : k)) as unknown as TFunction;
const announce = builtinTable(t, { channels: [{ id: 0, name: 'ch0' }], nodes: [], scripts: [], candidates: [], localNodeNum: null } as unknown as MeshtasticCtx).find((b) => b.id === 'auto-announce')!;
const check = (schedule: string) => announce.validate!({ autoAnnounceUseSchedule: true, autoAnnounceChannelIndexes: [0], autoAnnounceSchedule: schedule });

describe('Auto-announce schedule validation matches Classic (#6365)', () => {
  it.each(['0 9 ? * MON', '0 9 * * mon', '0 9 * jan *', '0 */6 * * *'])('accepts %s', (s) => expect(check(s)).toBeNull());
  it.each(['@daily', 'not a cron', '99 * * * *'])('rejects %s', (s) => expect(check(s)).toBe('automation.auto_announce.cannot_save_invalid_cron'));
});
