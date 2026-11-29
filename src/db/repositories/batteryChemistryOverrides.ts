/**
 * Battery Chemistry Overrides Repository (#6600)
 *
 * The operator's battery chemistry for a node. GLOBAL — keyed by the node's
 * telemetry id, not scoped by source; see
 * `src/db/schema/batteryChemistryOverrides.ts` for why.
 *
 * At most one row per node, so a write is an upsert. Clearing deletes the row,
 * which returns the node to the default chemistry.
 */
import { eq } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';
import { logger } from '../../utils/logger.js';
import { isBatteryChemistry, type BatteryChemistry } from '../../utils/batteryChemistry.js';

export class BatteryChemistryOverridesRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  /** nodeId → chemistry. Small table — one row per node the operator set. */
  async getMapAsync(): Promise<Map<string, BatteryChemistry>> {
    const { batteryChemistryOverrides } = this.tables;
    const rows = await this.db.select().from(batteryChemistryOverrides);
    const map = new Map<string, BatteryChemistry>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- row shape varies by dialect; mirrors sibling repositories
    for (const r of rows as any[]) {
      if (isBatteryChemistry(r.chemistry)) map.set(String(r.nodeId), r.chemistry);
    }
    return map;
  }

  /** Set a node's chemistry. `nodeId` must already be normalized (`batteryChemistryKey`). */
  async setAsync(nodeId: string, chemistry: BatteryChemistry, updatedBy?: string | null): Promise<void> {
    const { batteryChemistryOverrides } = this.tables;
    const now = this.now();
    const author = (updatedBy ?? '').trim() || null;
    const where = eq(batteryChemistryOverrides.nodeId, nodeId);

    const existing = await this.db.select().from(batteryChemistryOverrides).where(where).limit(1);
    const update = () =>
      this.db.update(batteryChemistryOverrides).set({ chemistry, updatedBy: author, updatedAt: now }).where(where);

    if (existing.length > 0) {
      await update();
    } else {
      try {
        await this.db
          .insert(batteryChemistryOverrides)
          .values({ nodeId, chemistry, updatedBy: author, updatedAt: now });
      } catch (err) {
        // Two first writes can both miss the SELECT; the loser hits the primary
        // key. If the row now exists that was the race, so update instead.
        const raced = await this.db.select().from(batteryChemistryOverrides).where(where).limit(1);
        if (raced.length === 0) throw err;
        await update();
      }
    }
    logger.debug(`Set battery chemistry for ${nodeId} → ${chemistry}`);
  }

  /** Return a node to the default chemistry. Silent when no row existed. */
  async clearAsync(nodeId: string): Promise<void> {
    const { batteryChemistryOverrides } = this.tables;
    await this.db.delete(batteryChemistryOverrides).where(eq(batteryChemistryOverrides.nodeId, nodeId));
  }
}
