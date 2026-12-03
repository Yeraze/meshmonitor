/**
 * Migration 256: let saved MT↔MC Bridge rules pass a MeshCore mention (#6667).
 *
 * The Bridge template used to guard each direction with
 * `condition.string text notContains 'MT@'` and `... 'MC@'`. That also dropped
 * a MeshCore reply such as `@[MT@alice] yes`. The template now uses
 * `notRegex '(?i)(^|[^\[])MT@'` (and the same for MC@): a tag right after "["
 * passes, every other one is still blocked.
 *
 * This rewrites ONLY those two stock guard nodes, and only in a rule that is
 * still recognisably a stock bridge rule:
 *  - a `trigger.message` node,
 *  - BOTH stock guards (exact params: field `text`, op `notContains`, value
 *    `MT@` / `MC@`, no other keys),
 *  - every action node is `action.sendMessage` whose text starts with the
 *    stock tag `{{ trigger.protocolShort }}@{{ trigger.fromName }}: `.
 * The last check matters for loop safety: the new guard relies on every relay
 * starting with its tag. A rule whose send text was edited (say, to
 * "[MT@name]: ...") keeps the old guard. Anything else is left alone.
 *
 * Idempotent: a rewritten guard no longer matches the stock shape, so a re-run
 * changes nothing. `automations.config` is JSON in a TEXT column on all three
 * backends. The rows are few (user-authored rules), so this reads them all.
 */
import type { Database } from 'better-sqlite3';
import { logger } from '../../utils/logger.js';

const LABEL = 'Migration 256';

/** Old guard value → new `notRegex` pattern. Frozen here; bridge.test.ts checks the template matches. */
export const BRIDGE_GUARD_REWRITES: Readonly<Record<string, string>> = {
  'MT@': '(?i)(^|[^\\[])MT@',
  'MC@': '(?i)(^|[^\\[])MC@',
};

const STOCK_SEND_PREFIX = '{{ trigger.protocolShort }}@{{ trigger.fromName }}: ';

interface GraphNode { id?: unknown; type?: unknown; params?: unknown }

function isStockGuard(n: GraphNode, value: string): boolean {
  if (n.type !== 'condition.string' || !n.params || typeof n.params !== 'object') return false;
  const p = n.params as Record<string, unknown>;
  const keys = Object.keys(p).sort().join(',');
  return keys === 'field,op,value' && p.field === 'text' && p.op === 'notContains' && p.value === value;
}

function isStockSend(n: GraphNode): boolean {
  if (n.type !== 'action.sendMessage' || !n.params || typeof n.params !== 'object') return false;
  const text = (n.params as Record<string, unknown>).text;
  return typeof text === 'string' && text.startsWith(STOCK_SEND_PREFIX);
}

/**
 * Return the rewritten config JSON, or null when the rule is not a stock
 * bridge rule (or is already upgraded). Pure; exported for tests.
 */
export function upgradeBridgeGuards(configJson: string): string | null {
  let graph: unknown;
  try { graph = JSON.parse(configJson); } catch { return null; }
  if (!graph || typeof graph !== 'object') return null;
  const nodes = (graph as { nodes?: unknown }).nodes;
  if (!Array.isArray(nodes)) return null;
  const list = nodes.filter((n): n is GraphNode => !!n && typeof n === 'object');

  if (!list.some((n) => n.type === 'trigger.message')) return null;
  const mt = list.filter((n) => isStockGuard(n, 'MT@'));
  const mc = list.filter((n) => isStockGuard(n, 'MC@'));
  if (mt.length === 0 || mc.length === 0) return null;
  const actions = list.filter((n) => typeof n.type === 'string' && n.type.startsWith('action.'));
  if (actions.length === 0 || !actions.every(isStockSend)) return null;

  for (const n of [...mt, ...mc]) {
    const p = n.params as Record<string, unknown>;
    n.params = { ...p, op: 'notRegex', value: BRIDGE_GUARD_REWRITES[p.value as string] };
  }
  return JSON.stringify(graph);
}

// ============ SQLite ============

export const migration = {
  up: (db: Database): void => {
    const rows = db.prepare('SELECT id, config FROM automations').all() as Array<{ id: string; config: string }>;
    const update = db.prepare('UPDATE automations SET config = ? WHERE id = ?');
    let changed = 0;
    for (const row of rows) {
      const next = upgradeBridgeGuards(row.config);
      if (next === null) continue;
      update.run(next, row.id);
      changed++;
    }
    logger.info(`${LABEL} (SQLite): upgraded loop guards in ${changed} bridge automation(s)`);
  },
};

// ============ PostgreSQL ============

export async function runMigration256Postgres(client: import('pg').PoolClient): Promise<void> {
  const res = await client.query('SELECT id, config FROM automations');
  let changed = 0;
  for (const row of res.rows as Array<{ id: string; config: string }>) {
    const next = upgradeBridgeGuards(row.config);
    if (next === null) continue;
    await client.query('UPDATE automations SET config = $1 WHERE id = $2', [next, row.id]);
    changed++;
  }
  logger.info(`${LABEL} (PostgreSQL): upgraded loop guards in ${changed} bridge automation(s)`);
}

// ============ MySQL ============

export async function runMigration256Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  const [rows] = await pool.query('SELECT id, config FROM automations');
  let changed = 0;
  for (const row of rows as Array<{ id: string; config: string }>) {
    const next = upgradeBridgeGuards(row.config);
    if (next === null) continue;
    await pool.query('UPDATE automations SET config = ? WHERE id = ?', [next, row.id]);
    changed++;
  }
  logger.info(`${LABEL} (MySQL): upgraded loop guards in ${changed} bridge automation(s)`);
}
