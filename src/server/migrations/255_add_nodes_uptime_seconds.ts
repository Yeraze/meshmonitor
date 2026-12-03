/**
 * Migration 255: nodes.uptimeSeconds (#6675).
 *
 * The latest device-metrics uptime, kept on the node row like batteryLevel so
 * it outlives the 7-day telemetry purge. Nullable: null = never reported.
 *
 * Backfill: each row with no value takes its newest `uptimeSeconds` telemetry
 * sample on the same source (one correlated lookup per row, served by
 * idx_telemetry_position_lookup on (nodeId, telemetryType, timestamp)). Rows
 * already set are left alone, so a re-run changes nothing it already filled.
 * Idempotent on all three backends.
 */
import type { Database } from 'better-sqlite3';
import { addColumnIfMissing, addColumnIfMissingPostgres, addColumnIfMissingMysql } from './helpers.js';

export const migration = {
  up: (db: Database): void => {
    addColumnIfMissing(db, 'nodes', 'uptimeSeconds', 'uptimeSeconds INTEGER');
    db.prepare(`
      UPDATE nodes SET uptimeSeconds = (
        SELECT CAST(t.value AS INTEGER) FROM telemetry t
        WHERE t.nodeId = nodes.nodeId AND t.telemetryType = 'uptimeSeconds'
          AND t.sourceId IS nodes.sourceId
        ORDER BY t.timestamp DESC LIMIT 1
      )
      WHERE uptimeSeconds IS NULL
    `).run();
  },
};

export async function runMigration255Postgres(client: import('pg').PoolClient): Promise<void> {
  await addColumnIfMissingPostgres(client, 'nodes', 'uptimeSeconds', '"uptimeSeconds" BIGINT');
  await client.query(`
    UPDATE nodes n SET "uptimeSeconds" = (
      SELECT ROUND(t.value)::BIGINT FROM telemetry t
      WHERE t."nodeId" = n."nodeId" AND t."telemetryType" = 'uptimeSeconds'
        AND t."sourceId" IS NOT DISTINCT FROM n."sourceId"
      ORDER BY t.timestamp DESC LIMIT 1
    )
    WHERE n."uptimeSeconds" IS NULL
  `);
}

export async function runMigration255Mysql(pool: import('mysql2/promise').Pool): Promise<void> {
  await addColumnIfMissingMysql(pool, 'nodes', 'uptimeSeconds', '`uptimeSeconds` BIGINT NULL');
  await pool.query(`
    UPDATE nodes n SET n.uptimeSeconds = (
      SELECT ROUND(t.value) FROM telemetry t
      WHERE t.nodeId = n.nodeId AND t.telemetryType = 'uptimeSeconds'
        AND t.sourceId <=> n.sourceId
      ORDER BY t.timestamp DESC LIMIT 1
    )
    WHERE n.uptimeSeconds IS NULL
  `);
}
