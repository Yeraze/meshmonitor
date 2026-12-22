/**
 * Apply per-source (fallback global) scheduler settings to a MeshtasticManager
 * before it starts connecting. Without this, additional source managers stay at
 * class-field defaults and ignore both per-source and global user settings —
 * which manifests as only one source firing auto-traceroute / LocalStats /
 * key-repair on a multi-source install.
 *
 * Called once per source before `sourceManagerRegistry.addManager` triggers
 * `start*Scheduler`: at startup from `bootstrapSources.ts`, and for a manager
 * started at runtime (create, enable, Connect) from `routes/sourceRoutes.ts`.
 *
 * Globally-scoped schedulers (Announce, Timer, DistanceDelete, RemoteAdminScanner,
 * TimeSync) self-bootstrap inside their own `start*Scheduler` methods via
 * `getSettingForSource(this.sourceId, ...)`, so this helper intentionally does
 * NOT duplicate that work. (The Remote Admin Scanner reads its interval
 * through {@link resolveRemoteAdminScannerIntervalMinutes}, #6365.)
 *
 * Auto Key Management resolves each key as "the source's own row, else the
 * global row" (#6365). The Remote Admin Scanner reads only the source's own
 * row: a source scans only when its own setting says so, so a legacy global
 * interval never starts probes on a source (#2839). A settings save re-applies
 * them through {@link reapplyKeyRepairSettings} /
 * {@link reapplyRemoteAdminScannerInterval}. Neither sends anything: the
 * manager setters only re-arm a timer, and only when its timing changed.
 */
import type { MeshtasticManager } from './meshtasticManager.js';
import type { ISourceManager } from './sourceManagerRegistry.js';
import { isMeshtasticManager } from './sourceManagerTypes.js';
import { getLocalStatsIntervalMinutes } from './services/nodeDisplaySettings.js';
import { normalizeTracerouteIntervalMinutes } from './utils/tracerouteInterval.js';
import { clampIntervalSetting, REMOTE_ADMIN_SCANNER_MINUTES } from './utils/schedulerInterval.js';
import { logger } from '../utils/logger.js';

/**
 * Structural subset of DatabaseService that applyManagerSettings needs.
 * Satisfied by the real databaseService and by lightweight bootstrap/test
 * stubs (see bootstrapSources.ts BootstrapDb) — a type-only loosening with
 * no runtime change.
 */
export interface ManagerSettingsDb {
  settings: {
    getSetting(key: string): Promise<string | null>;
    getSettingForSource(sourceId: string | null | undefined, key: string): Promise<string | null>;
  };
}

export async function applyManagerSettings(
  manager: MeshtasticManager,
  sourceId: string,
  db: ManagerSettingsDb
): Promise<void> {
  const trInterval = await db.settings.getSettingForSource(sourceId, 'tracerouteIntervalMinutes');
  if (trInterval !== null) {
    // 0 or 3–60; a stored 1 or 2 (below the UI minimum) rises to 3.
    const n = normalizeTracerouteIntervalMinutes(parseInt(trInterval, 10));
    if (n !== null) manager.setTracerouteInterval(n);
  }

  // #4412 Phase 2: localStatsIntervalMinutes is one of the ten Node Display
  // keys — resolved via the shared per-source accessor so an unset/invalid
  // stored value clamps to the same default (15) as every other reader,
  // instead of silently skipping the call and relying on the class-field
  // default to happen to match.
  manager.setLocalStatsInterval(await getLocalStatsIntervalMinutes(db.settings, sourceId));

  // Remote LocalStats automation interval (issue #3398). Higher ceiling (1440)
  // than the gateway LocalStats poll since remote polling is intentionally slower.
  const rlsInterval = await db.settings.getSettingForSource(sourceId, 'remoteLocalStatsIntervalMinutes');
  if (rlsInterval !== null) {
    const n = parseInt(rlsInterval, 10);
    if (!isNaN(n) && n >= 0 && n <= 1440) manager.setRemoteLocalStatsInterval(n);
  }

  manager.setKeyRepairSettings(await resolveKeyRepairSettings(db, sourceId));
}

/** The Auto Key Management settings keys, all resolved per source (#6365). */
export const KEY_REPAIR_SETTING_KEYS = [
  'autoKeyManagementEnabled',
  'autoKeyManagementIntervalMinutes',
  'autoKeyManagementMaxExchanges',
  'autoKeyManagementAutoPurge',
  'autoKeyManagementImmediatePurge',
] as const;

export interface KeyRepairSettings {
  enabled: boolean;
  intervalMinutes: number;
  maxExchanges: number;
  autoPurge: boolean;
  immediatePurge: boolean;
}

/** Ranges MeshtasticManager.setKeyRepairSettings accepts (it throws outside them). */
const KEY_REPAIR_INTERVAL_MINUTES = { min: 1, max: 60 };
const KEY_REPAIR_MAX_EXCHANGES = { min: 1, max: 10 };

/**
 * The source's own row for `key`, else the global row. An empty source row
 * counts as unset. getSettingForSource() alone has no global fallback
 * (#2839/#2840).
 */
async function resolveSourceSetting(
  db: ManagerSettingsDb,
  sourceId: string,
  key: string
): Promise<string | null> {
  const own = await db.settings.getSettingForSource(sourceId, key);
  if (own !== null && own !== '') return own;
  return db.settings.getSetting(key);
}

/**
 * Auto Key Management settings for one source, each key resolved on its own
 * (source row, else global, else the default). Numbers are clamped into the
 * range the manager setter accepts, so a stored out-of-range value cannot make
 * it throw.
 */
export async function resolveKeyRepairSettings(
  db: ManagerSettingsDb,
  sourceId: string
): Promise<KeyRepairSettings> {
  const [enabled, interval, maxExchanges, autoPurge, immediatePurge] = await Promise.all(
    KEY_REPAIR_SETTING_KEYS.map((key) => resolveSourceSetting(db, sourceId, key))
  );
  return {
    enabled: enabled === 'true',
    intervalMinutes: interval
      ? clampIntervalSetting(parseInt(interval, 10), KEY_REPAIR_INTERVAL_MINUTES, `Source ${sourceId} autoKeyManagementIntervalMinutes`, 5)
      : 5,
    maxExchanges: maxExchanges
      ? clampIntervalSetting(parseInt(maxExchanges, 10), KEY_REPAIR_MAX_EXCHANGES, `Source ${sourceId} autoKeyManagementMaxExchanges`, 3)
      : 3,
    autoPurge: autoPurge === 'true',
    immediatePurge: immediatePurge === 'true',
  };
}

/**
 * Whether Auto Key Management is on for one source, resolved exactly as
 * {@link resolveKeyRepairSettings} resolves it (source row, else global row).
 * The `{FEATURES}` token reads this so its 🔑 shows when key repair runs.
 */
export async function resolveKeyRepairEnabled(
  db: ManagerSettingsDb,
  sourceId: string
): Promise<boolean> {
  return (await resolveSourceSetting(db, sourceId, 'autoKeyManagementEnabled')) === 'true';
}

/**
 * Remote Admin Scanner interval for one source in minutes: the source's own
 * row, else 0 (off). No global fallback, on purpose: the scanner transmits,
 * and upgraded installs can still hold a legacy global interval (migration 050
 * copied it to the default source but kept the row), which must not start
 * probes on every other source (#2839, #6365). Anything but 0 is clamped to
 * 1–60, the range the manager setter accepts.
 */
export async function resolveRemoteAdminScannerIntervalMinutes(
  db: ManagerSettingsDb,
  sourceId: string
): Promise<number> {
  const stored = await db.settings.getSettingForSource(sourceId, 'remoteAdminScannerIntervalMinutes');
  const parsed = stored ? parseInt(stored, 10) || 0 : 0;
  return parsed === 0
    ? 0
    : clampIntervalSetting(parsed, REMOTE_ADMIN_SCANNER_MINUTES, `Source ${sourceId} remoteAdminScannerIntervalMinutes`);
}

/** Registry subset the save-time re-apply needs; sourceManagerRegistry satisfies it. */
export interface SchedulerManagerLookup {
  getManager(sourceId: string): ISourceManager | undefined;
  getAllManagers(): ISourceManager[];
}

/** That source's own Meshtastic manager, or every Meshtastic manager for null. */
function meshtasticManagersFor(
  registry: SchedulerManagerLookup,
  sourceId: string | null
): MeshtasticManager[] {
  if (sourceId === null) return registry.getAllManagers().filter(isMeshtasticManager);
  const manager = registry.getManager(sourceId);
  return manager && isMeshtasticManager(manager) ? [manager] : [];
}

/**
 * Re-apply Auto Key Management after a settings save: to `sourceId`'s own
 * Meshtastic manager, or (null, a global save) to every Meshtastic manager,
 * each resolving its own override first. Sends nothing.
 */
export async function reapplyKeyRepairSettings(
  registry: SchedulerManagerLookup,
  db: ManagerSettingsDb,
  sourceId: string | null
): Promise<void> {
  for (const manager of meshtasticManagersFor(registry, sourceId)) {
    // One source's failure (a DB read, a setter) must not leave the remaining
    // sources on stale settings until restart.
    try {
      manager.setKeyRepairSettings(await resolveKeyRepairSettings(db, manager.sourceId));
    } catch (err) {
      logger.warn(`Failed to re-apply auto key repair settings for source ${manager.sourceId}:`, err);
    }
  }
}

/**
 * Same as {@link reapplyKeyRepairSettings}, for the Remote Admin Scanner
 * interval. Each manager reads only its own row, so a source with no scanner
 * row resolves to 0 and is never armed by this.
 */
export async function reapplyRemoteAdminScannerInterval(
  registry: SchedulerManagerLookup,
  db: ManagerSettingsDb,
  sourceId: string | null
): Promise<void> {
  for (const manager of meshtasticManagersFor(registry, sourceId)) {
    try {
      manager.setRemoteAdminScannerInterval(await resolveRemoteAdminScannerIntervalMinutes(db, manager.sourceId));
    } catch (err) {
      logger.warn(`Failed to re-apply remote admin scanner interval for source ${manager.sourceId}:`, err);
    }
  }
}
