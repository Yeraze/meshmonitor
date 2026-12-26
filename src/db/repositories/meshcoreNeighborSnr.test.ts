/**
 * MeshCoreNeighborSnrRepository (#6948) on SQLite, PostgreSQL and MySQL, with
 * the table built by migration 271 itself (run twice: it must be idempotent).
 *
 * PostgreSQL / MySQL run against the test containers on 5433 / 3307, each in a
 * private database. They skip silently without the containers.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import * as schema from '../schema/index.js';
import { MeshCoreNeighborSnrRepository } from './meshcoreNeighborSnr.js';
import {
  migration as migration271,
  runMigration271Postgres,
  runMigration271Mysql,
} from '../../server/migrations/271_create_meshcore_neighbor_snr.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from './test-utils.js';
import { createTestDb } from '../../server/test-helpers/testDb.js';

const A = 'src-a';
const B = 'src-b';
const REP = 'a'.repeat(64);
const N1 = 'b'.repeat(64);
const N2 = 'c'.repeat(64);
// A real ms clock: overflows a 32-bit INTEGER.
const T0 = 1_790_000_000_000;
const MIN = 60_000;

const reading = (neighborPublicKey: string, snr: number | null, lastHeardSecs: number | null = 10) =>
  ({ neighborPublicKey, snr, lastHeardSecs });

function runRepoSuite(getRepo: () => MeshCoreNeighborSnrRepository, clear: () => Promise<void>) {
  let repo: MeshCoreNeighborSnrRepository;
  beforeEach(async () => {
    await clear();
    repo = getRepo();
  });

  it('requires a sourceId', async () => {
    await expect(repo.insertReadings('', REP, [reading(N1, 1)], T0)).rejects.toThrow(/sourceId/);
    await expect(repo.getLinks('', REP, 0, 1)).rejects.toThrow(/sourceId/);
    await expect(repo.deleteBySourceId('')).rejects.toThrow(/sourceId/);
  });

  it('keeps every read, lowercases keys and skips a reading with no SNR', async () => {
    await repo.insertReadings(A, REP.toUpperCase(), [reading(N1.toUpperCase(), -7.25, 30), reading(N2, null)], T0);
    await repo.insertReadings(A, REP, [reading(N1, 3.5, null)], T0 + MIN);
    expect(await repo.getSamples(A, REP, N1, 0, T0 + MIN, 10)).toEqual([
      { timestamp: T0, snr: -7.25, lastHeardSecs: 30 },
      { timestamp: T0 + MIN, snr: 3.5, lastHeardSecs: null },
    ]);
    expect(await repo.getSamples(A, REP, N2, 0, T0 + MIN, 10)).toEqual([]);
  });

  it('caps samples to the newest and honours both window edges', async () => {
    for (let i = 0; i < 5; i++) await repo.insertReadings(A, REP, [reading(N1, i)], T0 + i * MIN);
    expect((await repo.getSamples(A, REP, N1, 0, T0 + 9 * MIN, 2)).map((s) => s.snr)).toEqual([3, 4]);
    expect((await repo.getSamples(A, REP, N1, T0 + MIN, T0 + 3 * MIN, 9)).map((s) => s.snr)).toEqual([1, 2, 3]);
  });

  it('getLinks: stats cover every sample, points average per bucket, newest link first', async () => {
    const base = Math.ceil(T0 / (10 * MIN)) * 10 * MIN;
    await repo.insertReadings(A, REP, [reading(N1, 2, 50), reading(N2, 9)], base);
    await repo.insertReadings(A, REP, [reading(N1, 5, 20)], base + MIN);
    await repo.insertReadings(A, REP, [reading(N1, -4, 70)], base + 10 * MIN);
    const links = await repo.getLinks(A, REP, base, 10 * MIN);
    expect(links.map((l) => l.neighborPublicKey)).toEqual([N1, N2]);
    expect(links[0]).toEqual({
      neighborPublicKey: N1, count: 3, avgSnr: 1, minSnr: -4, maxSnr: 5, lastTimestamp: base + 10 * MIN,
      points: [
        { timestamp: base + MIN, snr: 3.5, lastHeardSecs: 20 },
        { timestamp: base + 10 * MIN, snr: -4, lastHeardSecs: 70 },
      ],
    });
    expect((await repo.getLinks(A, REP, base + 5 * MIN, 1)).map((l) => l.count)).toEqual([1]);
  });

  it('isolates sources on read, prune and delete', async () => {
    for (const s of [A, B]) {
      await repo.insertReadings(s, REP, [reading(N1, s === A ? 1 : 2)], T0);
      await repo.insertReadings(s, REP, [reading(N1, s === A ? 1 : 2)], T0 + MIN);
    }
    expect((await repo.getLinks(A, REP, 0, 1))[0]).toMatchObject({ count: 2, maxSnr: 1 });
    await repo.deleteOlderThan(A, T0 + MIN);
    expect((await repo.getLinks(A, REP, 0, 1))[0].count).toBe(1);
    expect((await repo.getLinks(B, REP, 0, 1))[0].count).toBe(2);
    await repo.deleteBySourceId(A);
    expect(await repo.getLinks(A, REP, 0, 1)).toEqual([]);
    expect((await repo.getLinks(B, REP, 0, 1))[0].count).toBe(2);
  });
}

describe('MeshCoreNeighborSnrRepository — SQLite (migration registry)', () => {
  let t: ReturnType<typeof createTestDb>;
  beforeAll(() => { t = createTestDb(); });
  afterAll(() => { t.sqlite.close(); });

  it('migration 271 is idempotent on SQLite', () => {
    expect(() => migration271.up(t.sqlite)).not.toThrow();
  });

  runRepoSuite(
    () => new MeshCoreNeighborSnrRepository(t.db, 'sqlite'),
    async () => { t.sqlite.prepare('DELETE FROM meshcore_neighbor_snr').run(); },
  );
});

describe.skipIf(!postgresAvailable)('MeshCoreNeighborSnrRepository — PostgreSQL (container)', () => {
  let pool: import('pg').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzlePostgres>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig271'));
    const client = await pool.connect();
    try {
      await runMigration271Postgres(client);
      await runMigration271Postgres(client); // idempotent
    } finally {
      client.release();
    }
    db = drizzlePostgres(pool, { schema });
  });
  afterAll(async () => { await cleanup?.(); });

  runRepoSuite(
    () => new MeshCoreNeighborSnrRepository(db as never, 'postgres'),
    async () => { await pool.query('DELETE FROM meshcore_neighbor_snr'); },
  );
});

describe.skipIf(!mysqlAvailable)('MeshCoreNeighborSnrRepository — MySQL (container)', () => {
  let pool: import('mysql2/promise').Pool;
  let cleanup: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzleMysql>;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig271'));
    await runMigration271Mysql(pool);
    await runMigration271Mysql(pool); // idempotent
    db = drizzleMysql(pool, { schema, mode: 'default' });
  });
  afterAll(async () => { await cleanup?.(); });

  runRepoSuite(
    () => new MeshCoreNeighborSnrRepository(db as never, 'mysql'),
    async () => { await pool.query('DELETE FROM meshcore_neighbor_snr'); },
  );
});
