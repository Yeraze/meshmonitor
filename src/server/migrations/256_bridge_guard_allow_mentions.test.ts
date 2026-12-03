/**
 * Migration 256 (#6667): saved stock MT↔MC Bridge rules swap their
 * `notContains` MT@/MC@ guards for the template's `notRegex` guards; anything
 * user-edited is left alone. PG/MySQL blocks use isolated databases and skip
 * when no container listens.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { migration, runMigration256Postgres, runMigration256Mysql, upgradeBridgeGuards, BRIDGE_GUARD_REWRITES } from './256_bridge_guard_allow_mentions.js';
import { bridgeTemplate, BRIDGE_GUARD_MT, BRIDGE_GUARD_MC } from '../../components/automations/templates/bridge.js';
import { compile, decompile } from '../../components/automations/compile.js';
import type { BuiltAutomation } from '../../components/automations/templates/types.js';
import {
  postgresAvailable,
  mysqlAvailable,
  createIsolatedPostgresDatabase,
  createIsolatedMysqlDatabase,
} from '../../db/repositories/test-utils.js';

type Graph = { nodes: Array<{ id: string; type: string; params: Record<string, unknown> }>; edges: unknown[] };

const PARAMS = {
  mtSource: ['mt1'],
  mtChannel: [{ name: 'General', protocol: 'meshtastic' }],
  mcSource: ['mc1'],
  mcChannel: [{ name: 'General', protocol: 'meshcore' }],
};
const [current] = bridgeTemplate.build(PARAMS) as BuiltAutomation[];

/** The current template rule with its guards put back the way older releases saved them. */
function legacy(edit?: (g: Graph) => void): Graph {
  const g = structuredClone(current.config) as unknown as Graph;
  for (const n of g.nodes) {
    if (n.type === 'condition.string' && n.params.op === 'notRegex') {
      n.params = { field: 'text', op: 'notContains', value: n.params.value === BRIDGE_GUARD_MT ? 'MT@' : 'MC@' };
    }
  }
  edit?.(g);
  return g;
}
const send = (g: Graph) => g.nodes.find((n) => n.type === 'action.sendMessage')!;

describe('upgradeBridgeGuards', () => {
  it('writes exactly the patterns the template uses', () => {
    expect(BRIDGE_GUARD_REWRITES['MT@']).toBe(BRIDGE_GUARD_MT);
    expect(BRIDGE_GUARD_REWRITES['MC@']).toBe(BRIDGE_GUARD_MC);
  });

  it('turns a saved stock rule into the current template rule', () => {
    const out = upgradeBridgeGuards(JSON.stringify(legacy()));
    expect(out).not.toBeNull();
    expect(JSON.parse(out!)).toEqual(current.config);
  });

  it('the upgraded rule still decompiles into the builder and recompiles unchanged', () => {
    const upgraded = JSON.parse(upgradeBridgeGuards(JSON.stringify(legacy()))!);
    const form = decompile(upgraded);
    expect(form).not.toBeNull();
    expect(compile(form!)).toEqual(upgraded);
  });

  it('upgrades a rule saved before replyContext was added to the send text', () => {
    const g = legacy((x) => { send(x).params.text = '{{ trigger.protocolShort }}@{{ trigger.fromName }}: {{ trigger.text }}'; });
    expect(upgradeBridgeGuards(JSON.stringify(g))).not.toBeNull();
  });

  it('is idempotent: an upgraded rule is not touched again', () => {
    const once = upgradeBridgeGuards(JSON.stringify(legacy()))!;
    expect(upgradeBridgeGuards(once)).toBeNull();
  });

  it.each([
    ['only one stock guard', (g: Graph) => { g.nodes = g.nodes.filter((n) => n.params.value !== 'MC@'); }],
    ['a guard value edited', (g: Graph) => { g.nodes.find((n) => n.params.value === 'MT@')!.params.value = 'mt@'; }],
    ['a guard op edited', (g: Graph) => { g.nodes.find((n) => n.params.value === 'MT@')!.params.op = 'contains'; }],
    ['a guard with an extra param', (g: Graph) => { g.nodes.find((n) => n.params.value === 'MT@')!.params.note = 'x'; }],
    ['send text no longer starts with the stock tag', (g: Graph) => { send(g).params.text = '[MT@{{ trigger.fromName }}]: {{ trigger.text }}'; }],
    ['an extra non-send action', (g: Graph) => { g.nodes.push({ id: 'a9', type: 'action.notify', params: {} }); }],
    ['no message trigger', (g: Graph) => { g.nodes.find((n) => n.type === 'trigger.message')!.type = 'trigger.schedule'; }],
  ])('leaves a rule alone with %s', (_label, edit) => {
    expect(upgradeBridgeGuards(JSON.stringify(legacy(edit)))).toBeNull();
  });

  it('ignores bad JSON and unrelated shapes', () => {
    expect(upgradeBridgeGuards('not json')).toBeNull();
    expect(upgradeBridgeGuards('{}')).toBeNull();
    expect(upgradeBridgeGuards('null')).toBeNull();
  });
});

const OTHER = JSON.stringify({ version: 1, nodes: [{ id: 't', type: 'trigger.message', params: {} }], edges: [] });
const EDITED = JSON.stringify(legacy((g) => { send(g).params.text = 'hi {{ trigger.text }}'; }));
const STOCK = JSON.stringify(legacy());
const UPGRADED = JSON.stringify(current.config);

function expectRows(rows: Array<{ id: string; config: string }>) {
  const byId = Object.fromEntries(rows.map((r) => [r.id, r.config]));
  expect(JSON.parse(byId.stock)).toEqual(current.config);
  expect(byId.edited).toBe(EDITED);
  expect(byId.other).toBe(OTHER);
  expect(byId.done).toBe(UPGRADED);
}

describe('Migration 256 — SQLite', () => {
  it('rewrites only stock bridge rules and is idempotent', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE automations (id TEXT PRIMARY KEY, config TEXT NOT NULL DEFAULT '{}')`);
    const ins = db.prepare('INSERT INTO automations (id, config) VALUES (?, ?)');
    ins.run('stock', STOCK); ins.run('edited', EDITED); ins.run('other', OTHER); ins.run('done', UPGRADED);
    migration.up(db);
    migration.up(db);
    expectRows(db.prepare('SELECT id, config FROM automations').all() as Array<{ id: string; config: string }>);
  });
});

describe.skipIf(!postgresAvailable)('Migration 256 — PostgreSQL (container)', () => {
  let pool: pg.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedPostgresDatabase('mig256'));
  });
  afterAll(async () => {
    await cleanup?.();
  });

  it('rewrites only stock bridge rules and is idempotent', async () => {
    await pool.query(`CREATE TABLE automations (id TEXT PRIMARY KEY, config TEXT NOT NULL DEFAULT '{}')`);
    for (const [id, cfg] of [['stock', STOCK], ['edited', EDITED], ['other', OTHER], ['done', UPGRADED]]) {
      await pool.query('INSERT INTO automations (id, config) VALUES ($1, $2)', [id, cfg]);
    }
    const client = await pool.connect();
    try {
      await runMigration256Postgres(client);
      await runMigration256Postgres(client);
    } finally {
      client.release();
    }
    expectRows((await pool.query('SELECT id, config FROM automations')).rows);
  });
});

describe.skipIf(!mysqlAvailable)('Migration 256 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig256'));
  });
  afterAll(async () => {
    await cleanup?.();
  });

  it('rewrites only stock bridge rules and is idempotent', async () => {
    await pool.query(`CREATE TABLE automations (id VARCHAR(36) PRIMARY KEY, config TEXT NOT NULL)`);
    for (const [id, cfg] of [['stock', STOCK], ['edited', EDITED], ['other', OTHER], ['done', UPGRADED]]) {
      await pool.query('INSERT INTO automations (id, config) VALUES (?, ?)', [id, cfg]);
    }
    await runMigration256Mysql(pool);
    await runMigration256Mysql(pool);
    const [rows] = await pool.query('SELECT id, config FROM automations');
    expectRows(rows as Array<{ id: string; config: string }>);
  });
});
