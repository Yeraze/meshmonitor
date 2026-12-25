/**
 * "Send as" on the Workspace's MeshCore Auto-ack and Auto-announce pages (#6937).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { TFunction } from 'i18next';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../../services/api', () => ({ default: api }));

import { builtinTable } from '../automations/builtins';

const t = ((key: string) => key) as unknown as TFunction;
const builtin = (id: string, senderNames?: string[]) =>
  builtinTable(t, { channels: [], contacts: [], scripts: [], senderNames }).find((b) => b.id === id)!;
const field = (id: string, v: Record<string, unknown>, names?: string[]) =>
  builtin(id, names).fields(v).find((f) => f.key === 'senderName')!;

describe.each(['auto-ack', 'auto-announce'])('%s Send as', (id) => {
  beforeEach(() => { api.get.mockReset(); api.post.mockReset().mockResolvedValue({}); });

  it('offers the allowed names, and hides with nothing to pick', () => {
    const f = field(id, { senderName: '' }, ['Bot']);
    expect(f.options!.map((o) => o.value)).toEqual(['', 'Bot']);
    expect(f.showIf!({ senderName: '' })).toBe(true);
    expect(field(id, { senderName: '' }).showIf!({ senderName: '' })).toBe(false);
  });

  it('keeps a stored name that is no longer allowed visible, so it can be cleared', () => {
    const f = field(id, { senderName: 'Gone' }, []);
    expect(f.showIf!({ senderName: 'Gone' })).toBe(true);
    expect(f.options!.map((o) => o.value)).toEqual(['', 'Gone']);
  });

  it('loads and saves the name', async () => {
    api.get.mockResolvedValue({ data: { senderName: 'Bot' } });
    const b = builtin(id, ['Bot']);
    const v = await b.load('s1');
    expect(v.senderName).toBe('Bot');
    await b.save('s1', v, v);
    expect(api.post.mock.calls[0][1]).toMatchObject({ senderName: 'Bot' });
  });
});

it('auto-ack hides Send as when replies always go out as DMs', () => {
  expect(field('auto-ack', { senderName: 'Bot', useDM: true }, ['Bot']).showIf!({ senderName: 'Bot', useDM: true })).toBe(false);
});
