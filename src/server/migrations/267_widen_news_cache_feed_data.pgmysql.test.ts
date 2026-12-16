/**
 * Migration 267 — MySQL container behaviour (#6846).
 *
 * Builds `news_cache` exactly as the pre-fix baseline did (`feedData TEXT`),
 * confirms a >64 KiB feed is rejected, runs migration 267 (twice, for
 * idempotency) and confirms the same feed now round-trips. Skips silently
 * without the :3307 container — check `numPendingTests` (see CLAUDE.md).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mysql from 'mysql2/promise';
import { runMigration267Mysql } from './267_widen_news_cache_feed_data.js';
import { mysqlAvailable, createIsolatedMysqlDatabase } from '../../db/repositories/test-utils.js';

describe.skipIf(!mysqlAvailable)('migration 267 — MySQL (container)', () => {
  let pool: mysql.Pool;
  let cleanup: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ pool, cleanup } = await createIsolatedMysqlDatabase('mig267'));
    await pool.query('DROP TABLE IF EXISTS news_cache');
    await pool.query(`CREATE TABLE news_cache (
      id INT AUTO_INCREMENT PRIMARY KEY,
      feedData TEXT NOT NULL,
      fetchedAt BIGINT NOT NULL,
      sourceUrl VARCHAR(512) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  });

  afterAll(async () => {
    await cleanup?.();
  });

  it('widens feedData to MEDIUMTEXT, is idempotent, and stores a >64 KiB feed', async () => {
    const feedData = JSON.stringify({ items: Array.from({ length: 2500 }, (_, i) => ({ id: `n-${i}`, body: 'x'.repeat(100) })) });
    expect(Buffer.byteLength(feedData, 'utf8')).toBeGreaterThan(65_535);
    const insert = () => pool.query(
      'INSERT INTO news_cache (feedData, fetchedAt, sourceUrl) VALUES (?, ?, ?)',
      [feedData, Date.now(), 'https://example.com/news.json'],
    );

    await expect(insert()).rejects.toThrow(/too long/i);

    await runMigration267Mysql(pool);
    await expect(runMigration267Mysql(pool)).resolves.toBeUndefined();

    const [cols] = await pool.query(
      `SELECT DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'news_cache' AND COLUMN_NAME = 'feedData'`,
    );
    const col = (cols as Array<{ DATA_TYPE: string; IS_NULLABLE: string }>)[0];
    expect(col.DATA_TYPE.toLowerCase()).toBe('mediumtext');
    expect(col.IS_NULLABLE).toBe('NO');

    await insert();
    const [rows] = await pool.query('SELECT feedData FROM news_cache');
    expect((rows as Array<{ feedData: string }>)[0].feedData).toBe(feedData);
  });
});
