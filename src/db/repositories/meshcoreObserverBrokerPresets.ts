/**
 * Repository for `meshcore_observer_broker_presets` (migration 274): MeshCore
 * Analyzer Observer brokers an admin saved for reuse on every MeshCore source.
 *
 * GLOBAL by design — no sourceId. A short admin-curated list, so reads return
 * every row. The rows hold no secrets (routes/meshcoreObserverBrokerPresetRoutes.ts).
 */
import { asc, eq } from 'drizzle-orm';
import { BaseRepository, DrizzleDatabase } from './base.js';
import { DatabaseType } from '../types.js';

export type ObserverBrokerPresetAuthMode = 'token' | 'password';

export interface MeshCoreObserverBrokerPreset {
  id: number;
  name: string;
  url: string;
  authMode: ObserverBrokerPresetAuthMode;
  /** Signed-token brokers only; null for username/password brokers. */
  tokenAudience: string | null;
  verifyTls: boolean;
  /** ms since epoch */
  createdAt: number;
  /** ms since epoch */
  updatedAt: number;
}

export type MeshCoreObserverBrokerPresetInput = Omit<MeshCoreObserverBrokerPreset, 'id' | 'createdAt' | 'updatedAt'>;

/** API field `tokenAudience` is stored in the `audience` column. */
function toRow(input: MeshCoreObserverBrokerPresetInput) {
  const { tokenAudience, ...rest } = input;
  return { ...rest, audience: tokenAudience };
}

export class MeshCoreObserverBrokerPresetsRepository extends BaseRepository {
  constructor(db: DrizzleDatabase, dbType: DatabaseType) {
    super(db, dbType);
  }

  private toPreset(r: Record<string, unknown>): MeshCoreObserverBrokerPreset {
    return {
      id: Number(r.id),
      name: String(r.name),
      url: String(r.url),
      authMode: r.authMode === 'password' ? 'password' : 'token',
      tokenAudience: (r.audience as string | null) ?? null,
      // Stored default is "verify"; only an explicit false/0 turns it off.
      verifyTls: !(r.verifyTls === false || r.verifyTls === 0),
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
    };
  }

  /** Every saved broker, by name. */
  async listAsync(): Promise<MeshCoreObserverBrokerPreset[]> {
    const { meshcoreObserverBrokerPresets } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcoreObserverBrokerPresets)
      .orderBy(asc(meshcoreObserverBrokerPresets.name));
    return (rows as Record<string, unknown>[]).map(r => this.toPreset(r));
  }

  async getAsync(id: number): Promise<MeshCoreObserverBrokerPreset | null> {
    const { meshcoreObserverBrokerPresets } = this.tables;
    const rows = await this.db
      .select()
      .from(meshcoreObserverBrokerPresets)
      .where(eq(meshcoreObserverBrokerPresets.id, id))
      .limit(1);
    const row = (rows as Record<string, unknown>[])[0];
    return row ? this.toPreset(row) : null;
  }

  /** Insert one saved broker and return it. The name must be free (see `isNameTakenAsync`). */
  async createAsync(
    input: MeshCoreObserverBrokerPresetInput,
    now: number = Date.now(),
  ): Promise<MeshCoreObserverBrokerPreset> {
    const { meshcoreObserverBrokerPresets } = this.tables;
    await this.db.insert(meshcoreObserverBrokerPresets).values({ ...toRow(input), createdAt: now, updatedAt: now });
    // Read back by the unique name: works on all three backends, unlike RETURNING.
    const rows = await this.db
      .select()
      .from(meshcoreObserverBrokerPresets)
      .where(eq(meshcoreObserverBrokerPresets.name, input.name))
      .limit(1);
    return this.toPreset((rows as Record<string, unknown>[])[0]);
  }

  /** Replace one saved broker's fields. Returns null when there is no such row. */
  async updateAsync(
    id: number,
    input: MeshCoreObserverBrokerPresetInput,
    now: number = Date.now(),
  ): Promise<MeshCoreObserverBrokerPreset | null> {
    const { meshcoreObserverBrokerPresets } = this.tables;
    await this.db
      .update(meshcoreObserverBrokerPresets)
      .set({ ...toRow(input), updatedAt: now })
      .where(eq(meshcoreObserverBrokerPresets.id, id));
    return this.getAsync(id);
  }

  /** Returns false when there was no such row. */
  async deleteAsync(id: number): Promise<boolean> {
    if (!(await this.getAsync(id))) return false;
    const { meshcoreObserverBrokerPresets } = this.tables;
    await this.db.delete(meshcoreObserverBrokerPresets).where(eq(meshcoreObserverBrokerPresets.id, id));
    return true;
  }

  /** Is `name` used by a row other than `exceptId`? Case-insensitive. */
  async isNameTakenAsync(name: string, exceptId?: number): Promise<boolean> {
    const wanted = name.trim().toLowerCase();
    return (await this.listAsync()).some(p => p.id !== exceptId && p.name.trim().toLowerCase() === wanted);
  }
}
