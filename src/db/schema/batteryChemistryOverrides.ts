/**
 * Drizzle schema for the `battery_chemistry_overrides` table (issue #6600).
 *
 * Nodes that report battery voltage but no percent (all MeshCore nodes, some
 * Meshtastic ones) get an estimated percent from a per-chemistry discharge
 * curve (`src/utils/batteryChemistry.ts`). This table records the chemistry the
 * operator chose for a node. Absence of a row means the default (NMC).
 *
 * GLOBAL by design — intentionally NO `sourceId` column. The battery is part of
 * the physical node, not of the source that heard it; a per-source value would
 * let one node read 40% on one source and 70% on another. Mirrors
 * `solar_node_overrides` (#3195). Reads are filtered to nodes the viewer can see
 * on a permitted source (`batteryChemistryRoutes.ts`).
 *
 * `nodeId` is the telemetry node id: Meshtastic `!xxxxxxxx` or MeshCore 64-hex
 * public key, lowercased (`batteryChemistryKey`).
 */
import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText, bigint as pgBigint } from 'drizzle-orm/pg-core';
import { mysqlTable, varchar as myVarchar, bigint as myBigint } from 'drizzle-orm/mysql-core';

// SQLite
export const batteryChemistryOverridesSqlite = sqliteTable('battery_chemistry_overrides', {
  nodeId: text('nodeId').primaryKey(),
  chemistry: text('chemistry').notNull(),
  updatedBy: text('updatedBy'),
  updatedAt: integer('updatedAt').notNull(),
});

// PostgreSQL
export const batteryChemistryOverridesPostgres = pgTable('battery_chemistry_overrides', {
  nodeId: pgText('nodeId').primaryKey(),
  chemistry: pgText('chemistry').notNull(),
  updatedBy: pgText('updatedBy'),
  updatedAt: pgBigint('updatedAt', { mode: 'number' }).notNull(),
});

// MySQL
export const batteryChemistryOverridesMysql = mysqlTable('battery_chemistry_overrides', {
  nodeId: myVarchar('nodeId', { length: 64 }).primaryKey(),
  chemistry: myVarchar('chemistry', { length: 16 }).notNull(),
  updatedBy: myVarchar('updatedBy', { length: 191 }),
  updatedAt: myBigint('updatedAt', { mode: 'number' }).notNull(),
});
