/**
 * MeshCoreRepository.getMessagesForVnReplay (#6868): one source's messages
 * after a (createdAt, id) keyset cursor, oldest first, newest kept at the
 * limit, room posts and CLI replies left out.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { MeshCoreRepository, type DbMeshCoreMessage } from './meshcore.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

describe('MeshCoreRepository.getMessagesForVnReplay', () => {
  let db: Database.Database;
  let repo: MeshCoreRepository;

  beforeEach(() => {
    const t = createTestDb();
    db = t.sqlite;
    repo = new MeshCoreRepository(t.db, 'sqlite');
  });
  afterEach(() => db.close());

  const insert = (id: string, sourceId: string, createdAt: number, extra: Partial<DbMeshCoreMessage> = {}) =>
    repo.insertMessage({
      id, fromPublicKey: 'channel-1', toPublicKey: null as any, text: id, timestamp: createdAt,
      messageType: 'text', sourceId, createdAt, ...extra,
    } as DbMeshCoreMessage, sourceId);

  it('returns only this source, strictly after the cursor, oldest first', async () => {
    await insert('old', 'a', 100);
    await insert('m1', 'a', 200);
    await insert('m2', 'a', 300);
    await insert('other-source', 'b', 250);
    const rows = await repo.getMessagesForVnReplay('a', 100, 'old', 100);
    expect(rows.map((r) => r.id)).toEqual(['m1', 'm2']);
  });

  it('breaks createdAt ties on id so a cursor never skips or repeats a row', async () => {
    await insert('x1', 'a', 500);
    await insert('x2', 'a', 500);
    await insert('x3', 'a', 500);
    const rows = await repo.getMessagesForVnReplay('a', 500, 'x1', 100);
    expect(rows.map((r) => r.id)).toEqual(['x2', 'x3']);
  });

  it('leaves out room posts and CLI replies but keeps DMs and untyped rows', async () => {
    await insert('room', 'a', 100, { messageType: 'room_post' });
    await insert('cli', 'a', 110, { messageType: 'cli_reply' });
    await insert('dm', 'a', 120, { fromPublicKey: 'bb'.repeat(6), toPublicKey: 'aa'.repeat(32) });
    await insert('untyped', 'a', 130, { messageType: null });
    const rows = await repo.getMessagesForVnReplay('a', 0, '', 100);
    expect(rows.map((r) => r.id)).toEqual(['dm', 'untyped']);
  });

  it('keeps the newest rows at the limit', async () => {
    await insert('m1', 'a', 100);
    await insert('m2', 'a', 200);
    await insert('m3', 'a', 300);
    const rows = await repo.getMessagesForVnReplay('a', 0, '', 2);
    expect(rows.map((r) => r.id)).toEqual(['m2', 'm3']);
  });
});
