/**
 * On PostgreSQL/MySQL the mark-read facade methods used to start the write and
 * return 0 straight away. The route then answered before the rows existed (a
 * client refetching unread counts could race the write) and always reported
 * `marked: 0`. They now wait for the write and return its count.
 */
import { describe, it, expect, vi } from 'vitest';
import databaseService from './database.js';

const proto = Object.getPrototypeOf(databaseService);

/** A repo whose write settles only when `finish()` runs. */
function slowRepo(count: number) {
  let finish!: () => void;
  const done = new Promise<number>((r) => (finish = () => r(count)));
  const call = vi.fn(() => done);
  return {
    finish,
    fake: (method: string) => ({ drizzleDbType: 'postgres', notificationsRepo: { [method]: call } }),
  };
}

async function settlesOnlyAfterWrite(method: string, repoMethod: string, args: unknown[]) {
  const repo = slowRepo(7);
  let settled = false;
  const p = proto[method].apply(repo.fake(repoMethod), args).then((n: number) => {
    settled = true;
    return n;
  });
  await new Promise((r) => setTimeout(r, 10));
  expect(settled).toBe(false);
  repo.finish();
  expect(await p).toBe(7);
}

describe('mark-read facade waits for the PostgreSQL/MySQL write', () => {
  it('markAllDMMessagesAsReadAsync', () =>
    settlesOnlyAfterWrite('markAllDMMessagesAsReadAsync', 'markAllDMMessagesAsRead', ['!local', 1, 'src-a']));

  it('markChannelMessagesAsReadAsync', () =>
    settlesOnlyAfterWrite('markChannelMessagesAsReadAsync', 'markChannelMessagesAsRead', [0, 1, undefined, 'src-a']));

  it('markDMMessagesAsReadAsync', () =>
    settlesOnlyAfterWrite('markDMMessagesAsReadAsync', 'markDMMessagesAsRead', ['!local', '!remote', 1, undefined, 'src-a']));

  it('a failed write still answers 0 instead of throwing', async () => {
    const fake = { drizzleDbType: 'mysql', notificationsRepo: { markAllDMMessagesAsRead: vi.fn().mockRejectedValue(new Error('boom')) } };
    expect(await proto.markAllDMMessagesAsReadAsync.call(fake, '!local', 1)).toBe(0);
  });
});
