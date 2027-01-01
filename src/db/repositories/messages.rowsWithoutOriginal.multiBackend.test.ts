/**
 * Cross-dialect coverage for `MessagesRepository.hasRowsWithoutOriginal`
 * (#7025): does a virtual channel hold anything the given radio slots do not?
 * The table holds only the columns the query reads.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { MessagesRepository } from './messages.js';
import {
  createSqliteBackend,
  createPostgresBackend,
  createMysqlBackend,
  clearTable,
  postgresAvailable,
  mysqlAvailable,
  type TestBackend,
} from './test-utils.js';

const A = 'src-a';
const B = 'src-b';
const VIRTUAL = 140;

function runTests(getBackend: () => TestBackend) {
  let repo: MessagesRepository;
  const q = (name: string) => (getBackend().dbType === 'postgres' ? `"${name}"` : name);
  const add = (id: string, channel: number, source = A) =>
    getBackend().exec(`INSERT INTO messages (id, channel, ${q('sourceId')}) VALUES ('${id}', ${channel}, '${source}')`);
  const has = (slots: number[]) => repo.hasRowsWithoutOriginal(VIRTUAL, slots, A);

  beforeEach(async () => {
    await clearTable(getBackend(), 'messages');
    repo = new MessagesRepository(getBackend().drizzleDb, getBackend().dbType);
  });

  it('is false for an empty channel and when every copy has its original on a given slot', async () => {
    expect(await has([0, 1])).toBe(false);
    await add('src-a_1_10', 1);
    await add('src-a_1_10_dbchan', VIRTUAL);
    // Filed on slot 0 before its name was known: still readable there.
    await add('src-a_1_11', 0);
    await add('src-a_1_11_dbchan', VIRTUAL);
    expect(await has([0, 1])).toBe(false);
  });

  it('is true when an original sits on a slot that was not given, or no slot was given', async () => {
    await add('src-a_1_11', 0);
    await add('src-a_1_11_dbchan', VIRTUAL);
    expect(await has([1])).toBe(true);
    expect(await has([])).toBe(true);
  });

  it('is true for a virtual-only message and for a copy whose original is gone', async () => {
    await add('src-a_1_12', VIRTUAL);
    expect(await has([0, 1])).toBe(true);
    await clearTable(getBackend(), 'messages');
    await add('src-a_1_13_dbchan', VIRTUAL);
    expect(await has([0, 1])).toBe(true);
  });

  it('takes only the exact suffix as a copy', async () => {
    await add('src-a_1_14', 1);
    await add('src-a_1_14xdbchan', VIRTUAL);
    expect(await has([0, 1])).toBe(true);
  });

  it('reads one source only', async () => {
    await add('src-b_1_15', VIRTUAL, B);
    expect(await has([0, 1])).toBe(false);
    await add('x_1_16', 1, B);
    await add('x_1_16_dbchan', VIRTUAL);
    expect(await has([0, 1])).toBe(true);
  });
}

const SUITE = 'MessagesRepository.hasRowsWithoutOriginal';
const KEY = 'r_msg_rows_without_original';
const BACKENDS = [
  {
    name: 'SQLite',
    available: true,
    create: () => createSqliteBackend('CREATE TABLE messages (id TEXT PRIMARY KEY, channel INTEGER NOT NULL, sourceId TEXT)'),
  },
  {
    name: 'PostgreSQL',
    available: postgresAvailable,
    create: () => createPostgresBackend(
      'DROP TABLE IF EXISTS messages CASCADE; CREATE TABLE messages (id TEXT PRIMARY KEY, channel INTEGER NOT NULL, "sourceId" TEXT)', KEY),
  },
  {
    name: 'MySQL',
    available: mysqlAvailable,
    create: () => createMysqlBackend(
      'DROP TABLE IF EXISTS messages; CREATE TABLE messages (id VARCHAR(64) PRIMARY KEY, channel INT NOT NULL, sourceId VARCHAR(64))', KEY),
  },
];

for (const { name, available, create } of BACKENDS) {
  describe.skipIf(!available)(`${SUITE} - ${name} Backend`, () => {
    let backend: TestBackend;
    beforeAll(async () => { backend = await create(); });
    afterAll(async () => { await backend?.close(); });
    runTests(() => backend);
  });
}
