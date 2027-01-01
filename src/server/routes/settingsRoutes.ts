/**
 * Settings Routes
 *
 * GET /settings   — read all settings (public, optionalAuth)
 * POST /settings  — save settings (requires settings:write)
 * DELETE /settings — reset to defaults (requires settings:write)
 *
 * Extracted from server.ts so the real filtering/validation logic
 * can be tested without importing the entire monolith.
 */

import { isValidHopEmojiSetting, HOP_EMOJI_SETTING_MAX_LENGTH } from '../../utils/hopEmoji.js';
import { Router, Request, Response } from 'express';
import { optionalAuth, requirePermission, requireAdmin, hasPermission } from '../auth/authMiddleware.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { compileUserRegex } from '../../utils/safeRegex.js';
import { parseDiscardInvalidPositions } from '../../utils/positionIngestConfig.js';
import { parseNoIndexEnabled } from '../../utils/robotsConfig.js';
import { securityDigestService } from '../services/securityDigestService.js';
import { invalidatePkiDmGlobalCache } from '../services/sourcePkiKeyStore.js';
import { invalidateCoverageMqttEnabled } from '../services/coverageMqttSettings.js';
import { invalidateSignFlipContext, SIGN_FLIP_SETTING_KEYS } from '../services/signFlipCorrection.js';
import { COVERAGE_MQTT_ENABLED_SETTING } from '../../utils/coverage.js';
import { CHART_Y_RANGE_SETTING, normalizeChartYRangeMap } from '../../utils/chartYRange.js';
import {
  WALKABOUT_SNR_BANDS_SETTING,
  WALKABOUT_SNR_BAND_RANGE,
  formatWalkaboutSnrBands,
  parseWalkaboutSnrBandsText,
  validateWalkaboutSnrBands,
} from '../../utils/walkabout.js';
import { VALID_SETTINGS_KEYS, GLOBAL_ONLY_SETTINGS_KEYS, ADMIN_ONLY_SETTINGS_KEYS, VIEWER_PER_SOURCE_SETTINGS_KEYS, NO_GLOBAL_BACKFILL_SETTINGS_KEYS, stripSecretSettings, isSecretSettingKey, isValidSecurityDeadNodeDays, SECURITY_DEAD_NODE_DAYS_RANGE } from '../constants/settings.js';
import { TRANSLATION_PROVIDER_URL_SETTING_KEYS } from '../../types/translationProviders.js';
import { ok, fail } from '../utils/apiResponse.js';
import { assertSafeUrl, SsrfBlockedError } from '../utils/ssrfGuard.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { getPrimaryMeshtasticManager } from '../sourceManagerTypes.js';
import { KEY_REPAIR_SETTING_KEYS } from '../applyManagerSettings.js';
import { DEFAULT_MESHTASTIC_SOURCE_SETTING, applyDefaultMeshtasticSource } from '../utils/defaultMeshtasticSource.js';
import {
  clampNeighborSampleCount,
  parseManualNeighborNodes,
  MIN_NEIGHBOR_UTIL_SAMPLE_COUNT,
  MAX_NEIGHBOR_UTIL_SAMPLE_COUNT,
} from '../utils/airtimeCutoff.js';
import { parseAutoPingSettingsUpdate, readAutoPingSettings } from '../utils/autoPingSettings.js';
import { validateResponderTrigger } from '../utils/autoResponderMatcher.js';
import { isResponderSyntax } from '../../utils/responderTrigger.js';
import {
  requireSourcePermission,
  getSourceTarget,
  listPermittedSourceIds,
  readNewestAcrossSources,
} from '../utils/sourceScopedAccess.js';
import { validateFilterNameRegexOnSave } from '../utils/filterNameRegex.js';
import { validateNodeNameSanitizerSettings } from '../../utils/nodeNameSanitizer.js';
import { NODE_NAME_SANITIZE_KEYS } from '../../utils/nodeNameSanitizerConstants.js';
import { reloadNodeNameSanitizer } from '../services/nodeNameSanitizerService.js';
import { reloadPublicInstanceConfig } from '../services/publicInstanceConfig.js';
import { PUBLIC_INSTANCE_SETTING_KEYS } from '../../utils/publicInstanceMode.js';
import { positionEstimationScheduler } from '../services/positionEstimationScheduler.js';
import {
  autoEnrichmentScheduler,
  AutoEnrichmentInProgressError,
  cronFiresAtMostHourly,
  MIN_INTERVAL_MINUTES as AUTO_ENRICHMENT_MIN_INTERVAL_MINUTES,
  MAX_INTERVAL_MINUTES as AUTO_ENRICHMENT_MAX_INTERVAL_MINUTES,
} from '../services/autoEnrichmentScheduler.js';
import {
  meshwarsForwarder,
  MESHWARS_SETTINGS,
  normalizeBaseUrl as normalizeMeshWarsBaseUrl,
} from '../services/meshwarsForwarder.js';
import { autoDeleteByDistanceService } from '../services/autoDeleteByDistanceService.js';
import { NODE_DISPLAY_RANGES, MAX_INFRA_NODE_AGE_HOURS_RANGE, NODE_DETAILS_MAX_AGE_HOURS_RANGE, TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_RANGE } from '../../constants/nodeDisplayDefaults.js';
import { resolveAppriseServerUrl } from '../services/appriseNotificationService.js';
import {
  AIRCRAFT_AGL_RANGE,
  AIRCRAFT_MSL_RANGE,
  AIRCRAFT_AGE_OUT_HOURS_RANGE,
  isAircraftAgeOutAction,
} from '../../utils/aircraftClassification.js';
import { aircraftClassificationService } from '../services/aircraftClassificationService.js';
import { isAdsbFeed, ADSB_FEED_IDS } from '../../utils/adsbFeeds.js';
import { parseReliablePkiMode, isValidReliablePkiSourceMode } from '../services/reliablePki.js';
import {
  AUTO_ACK_MAX_RESPONSES_MAX,
  AUTO_ACK_MAX_RESPONSES_MIN,
  isValidAutoAckMaxResponses,
} from '../autoAckResponseCap.js';
import { normalizeTimeZone } from '../utils/nodeTimezone.js';
import { clampIntervalSetting, GEOFENCE_WHILE_INSIDE_MINUTES } from '../utils/schedulerInterval.js';
import { normalizeTracerouteIntervalMinutes } from '../utils/tracerouteInterval.js';
import { clampTracerouteEventCooldownHours } from '../../constants/tracerouteEventDriven.js';
import { clampTracerouteDailyCap } from '../../constants/autoTracerouteLimits.js';
import { isValidChannelIndex, parseTracerouteChannel } from '../utils/resolveDestinationChannel.js';
import { GEOFENCE_RADIUS_KM_MAX } from '../../utils/geofenceLimits.js';
import { keepServerRunState, parseStoredTriggers } from '../utils/timerRunState.js';
import { findSplitTimerTooFrequent, findTimerTooManyChannels } from '../utils/timerSplitGuard.js';
import { SPLIT_TIMER_MIN_INTERVAL_MINUTES, MESHCORE_TIMER_MAX_CHANNELS } from '../../utils/messageSplitLimits.js';

/** #6740: settings the manager caches for the event-driven trigger. */
const TRACEROUTE_EVENT_DRIVEN_KEYS = ['tracerouteEventDrivenEnabled', 'tracerouteEventDrivenCooldownHours'];

// ─── Tile URL validation ─────────────────────────────────────────────────

export function validateTileUrl(url: string): boolean {
  if (!url.includes('{z}') || !url.includes('{x}') || !url.includes('{y}')) {
    return false;
  }
  try {
    const testUrl = url
      .replace(/{z}/g, '0')
      .replace(/{x}/g, '0')
      .replace(/{y}/g, '0')
      .replace(/{s}/g, 'a');
    const parsedUrl = new URL(testUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function validateCustomTilesets(tilesets: any[]): boolean {
  if (!Array.isArray(tilesets)) {
    return false;
  }

  for (const tileset of tilesets) {
    if (
      typeof tileset.id !== 'string' ||
      typeof tileset.name !== 'string' ||
      typeof tileset.url !== 'string' ||
      typeof tileset.attribution !== 'string' ||
      typeof tileset.maxZoom !== 'number' ||
      typeof tileset.description !== 'string' ||
      typeof tileset.createdAt !== 'number' ||
      typeof tileset.updatedAt !== 'number'
    ) {
      return false;
    }

    if (!tileset.id.startsWith('custom-')) {
      return false;
    }

    if (
      tileset.name.length > 100 ||
      tileset.url.length > 500 ||
      tileset.attribution.length > 200 ||
      tileset.description.length > 200
    ) {
      return false;
    }

    if (tileset.maxZoom < 1 || tileset.maxZoom > 22) {
      return false;
    }

    if (!validateTileUrl(tileset.url)) {
      return false;
    }
  }

  return true;
}

function normalizeIgnoredNodeIds(rawValue: string): string {
  const tokens = rawValue
    .split(/[\s,]+/)
    .map(token => token.trim().toLowerCase())
    .filter(Boolean);

  const normalized = new Set<string>();

  for (const token of tokens) {
    if (!/^!?[0-9a-f]{8}$/.test(token)) {
      throw new Error('Node ignore list entries must be 8-digit hex node IDs (example: !b29fa8d4)');
    }

    const hex = token.startsWith('!') ? token.slice(1) : token;
    normalized.add(`!${hex}`);
  }

  return [...normalized].join(',');
}

// ─── Side-effect callbacks ───────────────────────────────────────────────
// These are injected by server.ts so the route handler doesn't directly
// depend on meshtasticManager / inactiveNodeNotificationService / etc.

export interface SettingsCallbacks {
  refreshTileHostnameCache?: () => void | Promise<void>;
  setTracerouteInterval?: (interval: number) => void;
  // Auto Key Management / Remote Admin Scanner (#6365): re-apply the stored
  // values to that source's own manager, or to every Meshtastic source for
  // null. Key repair resolves source row, else global; the scanner reads only
  // the source row. Both only re-arm timers; nothing is sent.
  applyRemoteAdminScannerInterval?: (sourceId: string | null) => void | Promise<void>;
  setLocalStatsInterval?: (interval: number, sourceId?: string | null) => void;
  applyKeyRepairSettings?: (sourceId: string | null) => void | Promise<void>;
  // Per-source (#4412 Phase 2): the service resolves threshold/interval/cooldown
  // per source on each tick, so a save only needs to invalidate that source's
  // next-run timestamp. A null/omitted sourceId invalidates every source.
  rescheduleInactiveNodeService?: (sourceId?: string | null) => void;
  stopInactiveNodeService?: () => void;
  restartLowBatteryService?: (check: number, cooldown: number) => void;
  stopLowBatteryService?: () => void;
  restartAnnounceScheduler?: (sourceId?: string | null) => void;
  restartTimerScheduler?: (sourceId?: string | null) => void;
  /** #7019: move every armed cron schedule to the new Schedule time zone. Sends nothing. */
  applyScheduleTimezone?: () => void;
  restartGeofenceEngine?: (sourceId?: string | null) => void;
  setAutomationAirtimeCutoffThreshold?: (threshold: number, sourceId?: string | null) => void;
  setAutomationAirtimeCutoffSource?: (source: string, sourceId?: string | null) => void;
  setAutomationAirtimeCutoffNeighborMaxHops?: (hops: number, sourceId?: string | null) => void;
  setAutomationAirtimeCutoffNeighborSelection?: (
    selection: { mode?: string; sampleCount?: number | string; nodes?: unknown },
    sourceId?: string | null,
  ) => void;
  handleAutoWelcomeEnabled?: () => number;
  invalidateHtmlCache?: () => void;
  // Global (default ON): push the new discard-invalid-positions value into the
  // cached ingest gate so it takes effect immediately, no restart.
  setDiscardInvalidPositions?: (enabled: boolean) => void;
  // Global (default OFF): push the new no-index value into the cached gate so
  // the X-Robots-Tag header + /robots.txt body take effect immediately (#4202).
  setNoIndexEnabled?: (enabled: boolean) => void;
  // Per-source (#3901): the scheduler reads the source's own interval, so no
  // intervalHours arg. A null sourceId is a no-op (no global scheduler).
  restartAutoDeleteByDistanceService?: (sourceId?: string | null) => void;
  stopAutoDeleteByDistanceService?: (sourceId?: string | null) => void;
  // MeshCore receive-only (#4547): the manager caches the flag for sync,
  // DB-free guards, so a scoped save must push the new value immediately
  // rather than waiting for the source to reconnect.
  refreshMeshcoreReceiveOnly?: (sourceId: string) => void;
  /**
   * #6740: push saved event-driven Auto Traceroute settings into the manager
   * cache (one source, or every Meshtastic source for a global save).
   */
  refreshTracerouteEventDriven?: (sourceId?: string | null) => void;
  // ATAK/CoT Phase 3 (issue #3691): global singleton (not per-source). Re-read
  // cotFeedEnabled/cotFeedPort and (re)start or stop the CoT feed server.
  restartCotFeed?: () => void;
  stopCotFeed?: () => void;
}

let callbacks: SettingsCallbacks = {};

export function setSettingsCallbacks(cb: SettingsCallbacks): void {
  callbacks = cb;
}

/**
 * Re-apply Auto Key Management and the Remote Admin Scanner after a save that
 * touched them (#6365): `sourceId` for a per-source save, null for a global
 * one (key repair only; the scanner has no global value). Runs after the
 * write, so the callbacks read the values just saved.
 * Only re-arms timers (never sends), and a failure is logged rather than
 * failing a save that has already been stored.
 */
async function reapplyAutomationSchedulers(
  saved: Record<string, string>,
  sourceId: string | null
): Promise<void> {
  const scope = sourceId ?? 'all sources';
  if (KEY_REPAIR_SETTING_KEYS.some((key) => key in saved)) {
    try {
      await callbacks.applyKeyRepairSettings?.(sourceId);
      logger.debug(`✅ Auto key repair settings applied (${scope})`);
    } catch (err) {
      logger.warn(`Failed to apply auto key repair settings (${scope}):`, err);
    }
  }
  // The scanner reads only a source's own row, so a global save re-arms
  // nothing: it must not start probes on a source that never enabled them.
  if (sourceId !== null && 'remoteAdminScannerIntervalMinutes' in saved) {
    // An out-of-range value is stored but re-arms nothing, as before.
    const interval = parseInt(saved.remoteAdminScannerIntervalMinutes, 10);
    if (!isNaN(interval) && interval >= 0 && interval <= 60) {
      try {
        await callbacks.applyRemoteAdminScannerInterval?.(sourceId);
      } catch (err) {
        logger.warn(`Failed to apply remote admin scanner interval (${scope}):`, err);
      }
    }
  }
}

// #4412 Phase 2: the three inactiveNodeNotificationService config keys.
// Hoisted to module scope so both the per-source and global save paths reuse
// the same list instead of each declaring their own copy.
// Issue #6007: the airtime-cutoff neighbour selection keys, pushed to the
// source's manager together after a save.
const AIRTIME_NEIGHBOR_SELECTION_KEYS = [
  'automationAirtimeCutoffNeighborMode',
  'automationAirtimeCutoffNeighborSampleCount',
  'automationAirtimeCutoffNeighborNodes',
] as const;

function airtimeNeighborSelection(settings: Record<string, unknown>): { mode?: string; sampleCount?: string; nodes?: string } {
  const str = (v: unknown): string | undefined => (v === undefined ? undefined : String(v));
  return {
    mode: str(settings.automationAirtimeCutoffNeighborMode),
    sampleCount: str(settings.automationAirtimeCutoffNeighborSampleCount),
    nodes: str(settings.automationAirtimeCutoffNeighborNodes),
  };
}

const INACTIVE_NODE_KEYS = [
  'inactiveNodeThresholdHours',
  'inactiveNodeCheckIntervalMinutes',
  'inactiveNodeCooldownHours',
] as const;

/**
 * The `settings` row key that holds the current value of `key` for this write's scope:
 * `source:{id}:{key}` for a scoped POST, the bare key for a global one.
 *
 * `currentSettings` is one `getAllSettings()` snapshot containing BOTH namespaces, so
 * scoped change-detection costs no extra query — that is the whole point (#4419).
 * Any pre-write comparison inside `POST /` that can run with a non-null `sourceId` MUST
 * go through this; reading `currentSettings.<bareKey>` directly compares a per-source
 * save against the global row.
 */
function scopedSettingKey(key: string, sourceId: string | null): string {
  return sourceId ? `source:${sourceId}:${key}` : key;
}

/**
 * Audit-log a settings write. Called from BOTH the per-source branch and the
 * global branch, so per-source changes stop being invisible (epic #4412 bug #6).
 *
 * `currentSettings` is the pre-write snapshot from getAllSettings(), which
 * includes `source:{id}:{key}` rows — so the per-source before-value needs no
 * extra query.
 *
 * The explicit allowlist check is retained so static analyzers can see that
 * `key` cannot be an attacker-controlled property name like `__proto__`.
 */
async function auditSettingsWrite(
  req: Request,
  currentSettings: Record<string, string>,
  filteredSettings: Record<string, string>,
  sourceId: string | null,
): Promise<void> {
  const validKeySet = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
  const changed: Record<string, { before: string | undefined; after: string }> = {};
  for (const key of Object.keys(filteredSettings)) {
    if (!validKeySet.has(key)) continue;
    const before = currentSettings[scopedSettingKey(key, sourceId)];
    if (before !== filteredSettings[key]) {
      // `Object.defineProperty` (not `changed[key] = ...`) is deliberate, not
      // stylistic: it's how the code proved to static analysis / CodeQL that
      // `key` — checked against `validKeySet` above, but still a
      // request-derived string — can't trigger prototype pollution via a
      // plain-assignment sink. Preserved verbatim from the pre-extraction
      // code (Phase 1); swapping it for `changed[key] = ...` risks reopening
      // that finding even though `key` is allowlisted here.
      Object.defineProperty(changed, key, {
        value: { before, after: filteredSettings[key] },
        enumerable: true, writable: true, configurable: true,
      });
    }
  }
  if (Object.keys(changed).length === 0) return;

  void databaseService.auditLogAsync(
    req.user!.id,
    'settings_updated',
    'settings',
    JSON.stringify({ sourceId, keys: Object.keys(changed) }),
    req.ip || null,
    JSON.stringify(Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.before]))),
    JSON.stringify(Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.after]))),
  );
}

// ─── Router ──────────────────────────────────────────────────────────────

const router = Router();

// GET /settings — read settings (public)
// ?sourceId=<id>  → global settings merged with per-source overrides (source wins)
//
// Secret-bearing keys (VAPID private key, apprise URLs, analytics tokens, etc.)
// are stripped from the response for non-admin callers (MM-SEC-1) — see
// `stripSecretSettings` and `SECRET_SETTINGS_KEYS` in `constants/settings.ts`.
router.get('/', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId : null;
    const isAdmin = (req as any).user?.isAdmin === true;

    const globalSettings = await databaseService.settings.getAllSettings();

    if (sourceId) {
      // Strip source: prefixed keys from global (they are internal implementation detail).
      //
      // #4412 Phase 3 (D5): the ten Node Display keys have no runtime global
      // fallback on the read path (getSettingForSource lost it in #2839/#2840), so
      // back-filling them here would show a value the backend will never use — a
      // source created after migration 131 has no seeded per-source row, and would
      // otherwise display the legacy global value while behaving as the hardcoded
      // default. Exclude them from the global back-fill; they end up present only
      // when the per-source row exists. Same for the later standalone per-source
      // keys in SETTINGS_TAB_PER_SOURCE_KEYS (#5376), and the remote admin
      // scanner keys (#6365). NO_GLOBAL_BACKFILL_SETTINGS_KEYS holds them all.
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(globalSettings)) {
        if (k.startsWith('source:')) continue;
        if (NO_GLOBAL_BACKFILL_SETTINGS_KEYS.has(k)) continue;
        cleaned[k] = v;
      }
      const sourceSettings = await databaseService.settings.getSourceSettings(sourceId);
      // #6647: the source's own rows hold automation config (trigger URLs,
      // script args, auto-ack/welcome text). Without settings:read on this
      // source, merge only the display keys every viewer of it needs.
      const user = req.user;
      const canReadSourceSettings = isAdmin
        || (user ? await hasPermission(user, 'settings', 'read', sourceId) : false);
      // A global-only key always reads its global value (#5558). The POST
      // already drops these from sourced saves, but a stale source copy
      // (written before a key joined GLOBAL_ONLY_SETTINGS_KEYS) would
      // otherwise win here — that is how per-source pages ended up dark
      // while the landing page stayed light.
      const sourceOverrides: Record<string, string> = {};
      for (const [k, v] of Object.entries(sourceSettings)) {
        if (GLOBAL_ONLY_SETTINGS_KEYS.has(k)) continue;
        if (!canReadSourceSettings && !VIEWER_PER_SOURCE_SETTINGS_KEYS.has(k)) continue;
        // defineProperty, not assignment — a stored `__proto__` row must not
        // reach the prototype setter (see SettingsRepository.getSourceSettings).
        Object.defineProperty(sourceOverrides, k, {
          value: v, enumerable: true, writable: true, configurable: true,
        });
      }
      const merged = { ...cleaned, ...sourceOverrides };
      res.json(stripSecretSettings(merged, isAdmin));
    } else {
      // Return only non-namespaced keys for global view
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(globalSettings)) {
        if (!k.startsWith('source:')) cleaned[k] = v;
      }
      res.json(stripSecretSettings(cleaned, isAdmin));
    }
  } catch (error) {
    logger.error('Error fetching settings:', error);
    fail(res, 500, 'SETTINGS_FETCH_FAILED', 'Failed to fetch settings');
  }
});

// POST /settings — save settings
// ?sourceId=<id>  → save as per-source settings (skips global side-effects)
router.post('/', requirePermission('settings', 'write', { sourceIdFrom: 'query' }), async (req: Request, res: Response) => {
  try {
    const settings = req.body;
    const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId : null;

    // Get current settings for before/after comparison
    const currentSettings = await databaseService.settings.getAllSettings();

    // Validate settings
    //
    // Deny-list, not allow-list (see PER_SOURCE_NODE_DISPLAY_PHASE1_SPEC.md §2.2).
    // A global-only key we failed to enumerate writes one junk row nobody reads;
    // a per-source key wrongly excluded from an allow-list would silently stop
    // persisting. The global path is byte-identical to today (sourceId is null,
    // so the deny branch is unreachable and ignoredKeys stays empty).
    const filteredSettings: Record<string, string> = {};
    const ignoredKeys: string[] = [];
    // Secret keys are never sent to non-admins (stripSecretSettings), so a
    // non-admin's Settings save carries them blank. Drop them rather than let
    // that save wipe a stored key (#5374; elevationSourceUrl had the same gap).
    const isAdminWriter = req.user?.isAdmin === true;
    for (const key of VALID_SETTINGS_KEYS) {
      if (!(key in settings)) continue;
      if (!isAdminWriter && isSecretSettingKey(key)) continue;
      // Admin-only keys (#5734): dropped for non-admins, like secrets above.
      if (!isAdminWriter && ADMIN_ONLY_SETTINGS_KEYS.has(key)) continue;
      // Global-only keys (AUTHZ-06, issue #6070). These are install-wide and
      // security-relevant (externalUrl, pkiDmDecryptionGloballyEnabled,
      // position_estimation_*, …). They are dropped from a per-source save
      // (meaningless in a source namespace) AND from any non-admin save — a
      // non-admin holding settings:write on a single source must not be able to
      // overwrite them via a global (no-sourceId) POST. Only an admin writing
      // in the global scope reaches the write below.
      if (GLOBAL_ONLY_SETTINGS_KEYS.has(key) && (sourceId || !isAdminWriter)) {
        ignoredKeys.push(key);
        continue;
      }
      filteredSettings[key] = String(settings[key]);
    }
    if (ignoredKeys.length > 0) {
      logger.warn(
        `POST /api/settings?sourceId=${sourceId}: dropped ${ignoredKeys.length} global-only ` +
        `key(s), meaningless in a source namespace: ${ignoredKeys.join(', ')}`
      );
    }

    if ('defaultLayout' in filteredSettings && !['classic', 'workspace'].includes(filteredSettings.defaultLayout)) {
      return fail(res, 400, 'INVALID_SETTING_VALUE', 'defaultLayout must be classic or workspace');
    }

    // Keys whose consumers compare against the exact string 'true'. `String(v)` above
    // happily stores '1' / 'yes' / 'TRUE', every one of which those consumers read as
    // FALSE — a silent fail-OPEN for a safety flag (#4547 Phase 1 review). Reject rather
    // than coerce: a client sending a non-boolean is a client with a bug, and quietly
    // normalizing it would hide that bug in the one place it matters.
    //
    // Declared module-locally (not in src/server/constants/settings.ts) so
    // settings.allowlist.test.ts's exact-equality assertions over that file's key
    // arrays stay unmodified (#4547 Phase 2 WP2). Sits before both write paths
    // (setSourceSettings below and setSettings further down) and before
    // callbacks.refreshMeshcoreReceiveOnly fires, so a rejected request writes nothing.
    const STRICT_BOOLEAN_SETTINGS_KEYS = [
      'meshcoreReceiveOnly',
      // Likely-aircraft detection (#5364/#5365 spec §4.5): both booleans gate
      // real behavior (classification writes / Auto-Favorite exclusion), so a
      // typo'd value should 400 rather than silently read as false.
      'aircraftDetectionEnabled',
      'autoFavoriteExcludeAircraft',
      // Aircraft age-out (#5364/#5365 Phase 2): ignores or deletes nodes.
      'aircraftAgeOutEnabled',
      // ADS-B flight matching (#5374): turns on third-party HTTP requests.
      'adsbMatchEnabled',
      // Ducting overlay (#5734): lets map viewers trigger NOAA requests.
      'ductingOverlayEnabled',
      // MQTT root directory refresh (#6337): lets finder users trigger
      // requests to api.meshtastic.org.
      'mqttRootDirectoryRefreshEnabled',
      // Workspace banner offer (#6365): exact 'true'/'false' only.
      'offerWorkspaceBanner',
    ] as const;

    for (const key of STRICT_BOOLEAN_SETTINGS_KEYS) {
      if (!(key in filteredSettings)) continue;
      const v = filteredSettings[key];
      if (v !== 'true' && v !== 'false') {
        return fail(res, 400, 'INVALID_BOOLEAN_SETTING',
          `${key} must be the boolean true or false (received "${v}")`);
      }
    }

    // Node-name anti-spam (#6382): booleans, the placeholder size, and every
    // custom pattern (RE2, at most 256 characters) must be valid before any
    // write, so a bad regex is a 400 rather than a silently skipped rule.
    {
      const sanitizerError = validateNodeNameSanitizerSettings(filteredSettings);
      if (sanitizerError) {
        return fail(res, 400, 'INVALID_NODE_NAME_SANITIZER_SETTING', sanitizerError);
      }
    }

    // Reliable PKI (#5691). An unknown mode would read as 'off' — reject it so
    // a client bug is visible instead of silently disabling the feature.
    if ('reliablePkiMode' in filteredSettings && !parseReliablePkiMode(filteredSettings.reliablePkiMode)) {
      return fail(res, 400, 'INVALID_RELIABLE_PKI_MODE', 'reliablePkiMode must be "off", "asNeeded" or "avoid"');
    }
    if ('reliablePkiSourceMode' in filteredSettings
      && !isValidReliablePkiSourceMode(filteredSettings.reliablePkiSourceMode)) {
      return fail(res, 400, 'INVALID_RELIABLE_PKI_MODE', 'reliablePkiSourceMode must be "inherit", "off", "asNeeded" or "avoid"');
    }

    // Schedule time zone (#7019): blank (= the server's zone) or a zone this
    // server knows. Checked only when it changes, as below.
    if ('scheduleTimezone' in filteredSettings) {
      const zone = String(filteredSettings.scheduleTimezone ?? '').trim();
      if (zone && zone !== (currentSettings.scheduleTimezone ?? '') && !normalizeTimeZone(zone)) {
        return fail(res, 400, 'INVALID_TIMEZONE', 'scheduleTimezone must be blank or an IANA time zone, for example America/New_York');
      }
      filteredSettings.scheduleTimezone = zone;
    }

    // Default Meshtastic source (#5245): blank (= Automatic) or the id of an
    // existing meshtastic_tcp source. A disabled one is allowed: it takes over
    // when it is enabled. Anything else would be stored and silently ignored.
    // Checked only when the value changes: a stored choice whose source was
    // deleted since must not make every later Settings save fail (#3806 shape).
    if (DEFAULT_MESHTASTIC_SOURCE_SETTING in filteredSettings) {
      const chosen = filteredSettings[DEFAULT_MESHTASTIC_SOURCE_SETTING].trim();
      const stored = (currentSettings[DEFAULT_MESHTASTIC_SOURCE_SETTING] ?? '').trim();
      if (chosen && chosen !== stored) {
        const source = await databaseService.sources.getSource(chosen);
        if (!source || source.type !== 'meshtastic_tcp') {
          return fail(res, 400, 'INVALID_DEFAULT_MESHTASTIC_SOURCE',
            'defaultMeshtasticSourceId must be blank (automatic) or the id of a Meshtastic TCP source');
        }
      }
      filteredSettings[DEFAULT_MESHTASTIC_SOURCE_SETTING] = chosen;
    }

    // Auto-Enrichment schedule floor (#5287). The scheduler clamps and rejects
    // these again at read time; validating here as well turns a bad value into
    // a visible 400 instead of a schedule that silently never fires.
    if ('autoEnrichmentIntervalMinutes' in filteredSettings) {
      const minutes = Number(filteredSettings.autoEnrichmentIntervalMinutes);
      if (!Number.isInteger(minutes)
        || minutes < AUTO_ENRICHMENT_MIN_INTERVAL_MINUTES
        || minutes > AUTO_ENRICHMENT_MAX_INTERVAL_MINUTES) {
        return fail(res, 400, 'INVALID_AUTO_ENRICHMENT_INTERVAL',
          `autoEnrichmentIntervalMinutes must be a whole number from ${AUTO_ENRICHMENT_MIN_INTERVAL_MINUTES} to ${AUTO_ENRICHMENT_MAX_INTERVAL_MINUTES}`);
      }
    }
    if ('autoEnrichmentScheduleType' in filteredSettings
      && !['interval', 'cron'].includes(filteredSettings.autoEnrichmentScheduleType)) {
      return fail(res, 400, 'INVALID_AUTO_ENRICHMENT_SCHEDULE_TYPE',
        'autoEnrichmentScheduleType must be "interval" or "cron"');
    }
    {
      // A cron only has to be valid when it is the schedule in effect, so a
      // user can switch to interval mode without first clearing a bad cron.
      const effectiveType = filteredSettings.autoEnrichmentScheduleType
        ?? currentSettings.autoEnrichmentScheduleType;
      const cron = filteredSettings.autoEnrichmentCron ?? currentSettings.autoEnrichmentCron ?? '';
      if (effectiveType === 'cron'
        && ('autoEnrichmentCron' in filteredSettings || 'autoEnrichmentScheduleType' in filteredSettings)
        && !cronFiresAtMostHourly(cron)) {
        return fail(res, 400, 'INVALID_AUTO_ENRICHMENT_CRON',
          'autoEnrichmentCron must be a valid cron expression that fires at most once an hour');
      }
    }

    // Validate autoAckRegex pattern.
    //
    // The pattern is validated with RE2 (compileUserRegex), which — unlike the
    // browser's native RegExp used by the client — rejects lookaround and
    // backreferences (`(?=`, `(?<=`, `(?!`, `(?<!`, `\1`, …). Without the guard
    // below, an install that previously persisted such a pattern would be
    // permanently stuck: every save re-POSTs the stored regex and the whole
    // request 400s, so the user can't even toggle auto-ack OFF (#3806).
    //
    // We therefore only hard-validate when the regex actually matters: when
    // auto-acknowledge is being (or staying) enabled, or when the regex value
    // is actually changing. Disabling auto-ack — or re-saving an unchanged bad
    // pattern while it's disabled — is always allowed so the section unsticks.
    if ('autoAckRegex' in filteredSettings) {
      const pattern = filteredSettings.autoAckRegex;

      const willBeEnabled =
        'autoAckEnabled' in filteredSettings
          ? filteredSettings.autoAckEnabled === 'true'
          : currentSettings[scopedSettingKey('autoAckEnabled', sourceId)] === 'true';
      const regexChanged = pattern !== (currentSettings[scopedSettingKey('autoAckRegex', sourceId)] ?? '');

      if (willBeEnabled || regexChanged) {
        if (pattern.length > 100) {
          return res.status(400).json({ error: 'Regex pattern too long (max 100 characters)' });
        }

        if (/(\.\*){2,}|(\+.*\+)|(\*.*\*)|(\{[0-9]{3,}\})|(\{[0-9]+,\})/.test(pattern)) {
          return res.status(400).json({ error: 'Regex pattern too complex or may cause performance issues' });
        }

        try {
          compileUserRegex(pattern, 'i');
        } catch (error) {
          return res.status(400).json({
            error:
              'Invalid regex syntax: lookaround and backreferences (e.g. (?=, (?!, (?<=, \\1) are not supported. Use a simpler pattern.',
          });
        }
      }
    }

    // Validate autoAckChannels
    if ('autoAckChannels' in filteredSettings) {
      const channelList = filteredSettings.autoAckChannels.split(',');
      const validChannels = channelList
        .map((c) => parseInt(c.trim()))
        .filter((n) => !isNaN(n) && n >= 0 && n < 8);
      filteredSettings.autoAckChannels = validChannels.join(',');
    }

    // 0-10, whole numbers only (0 = no cap). Rejected, not clamped: a typo
    // must not silently become "answer every time".
    if ('autoAckMaxResponses' in filteredSettings && !isValidAutoAckMaxResponses(filteredSettings.autoAckMaxResponses)) {
      return fail(res, 400, 'INVALID_AUTO_ACK_MAX_RESPONSES',
        `autoAckMaxResponses must be a whole number between ${AUTO_ACK_MAX_RESPONSES_MIN} and ${AUTO_ACK_MAX_RESPONSES_MAX} (0 = no cap)`);
    }

    // #5890: blank (= built-in glyph) or one short emoji, never message text.
    for (const key of ['hopEmojiZeroHop', 'hopEmojiMqtt'] as const) {
      if (key in filteredSettings && !isValidHopEmojiSetting(filteredSettings[key])) {
        return fail(res, 400, 'INVALID_INPUT',
          `${key} must be blank or a single emoji (at most ${HOP_EMOJI_SETTING_MAX_LENGTH} characters, no spaces)`);
      }
    }

    if ('autoAckIgnoredNodes' in filteredSettings) {
      try {
        filteredSettings.autoAckIgnoredNodes = normalizeIgnoredNodeIds(filteredSettings.autoAckIgnoredNodes);
      } catch (error) {
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Invalid node ignore list format',
        });
      }
    }

    // Range-validate the node-age window. The floor is now 0 (#4947): 0 = "never
    // / show all", the escape hatch for stealthy MeshCore companions. A negative
    // value is still rejected — it would invert every `Date.now() - h*3600e3`
    // window.
    if ('maxNodeAgeHours' in filteredSettings) {
      const hours = parseInt(filteredSettings.maxNodeAgeHours, 10);
      const R = NODE_DISPLAY_RANGES.maxNodeAgeHours!;
      if (isNaN(hours) || hours < R.min || hours > R.max) {
        return fail(res, 400, 'INVALID_MAX_NODE_AGE_HOURS',
          `maxNodeAgeHours must be between ${R.min} and ${R.max} hours (0 = show all)`);
      }
    }

    // P7a (#6254): Security tab dead-node threshold, whole days.
    if ('securityDeadNodeDays' in filteredSettings && !isValidSecurityDeadNodeDays(filteredSettings.securityDeadNodeDays)) {
      return fail(res, 400, 'INVALID_SECURITY_DEAD_NODE_DAYS',
        `securityDeadNodeDays must be a whole number between ${SECURITY_DEAD_NODE_DAYS_RANGE.min} and ${SECURITY_DEAD_NODE_DAYS_RANGE.max}`);
    }

    // #4899: separate Infrastructure age window (MeshCore repeaters/room
    // servers). 0 is valid and means "never expire", so the floor is 0 here.
    if ('maxInfraNodeAgeHours' in filteredSettings) {
      const hours = parseInt(filteredSettings.maxInfraNodeAgeHours, 10);
      const R = MAX_INFRA_NODE_AGE_HOURS_RANGE;
      if (isNaN(hours) || hours < R.min || hours > R.max) {
        return fail(res, 400, 'INVALID_MAX_INFRA_NODE_AGE_HOURS',
          `maxInfraNodeAgeHours must be between ${R.min} and ${R.max} hours (0 = never expire)`);
      }
    }

    // Likely-aircraft detection thresholds (#5364/#5365 spec §4.5). Both are
    // required integers within range — no "0 = unlimited" escape hatch here,
    // unlike the age windows above.
    if ('aircraftAglThresholdMeters' in filteredSettings) {
      const meters = parseInt(filteredSettings.aircraftAglThresholdMeters, 10);
      const R = AIRCRAFT_AGL_RANGE;
      if (isNaN(meters) || meters < R.min || meters > R.max) {
        return fail(res, 400, 'INVALID_AIRCRAFT_AGL_THRESHOLD',
          `aircraftAglThresholdMeters must be between ${R.min} and ${R.max} meters`);
      }
    }
    if ('aircraftMslThresholdMeters' in filteredSettings) {
      const meters = parseInt(filteredSettings.aircraftMslThresholdMeters, 10);
      const R = AIRCRAFT_MSL_RANGE;
      if (isNaN(meters) || meters < R.min || meters > R.max) {
        return fail(res, 400, 'INVALID_AIRCRAFT_MSL_THRESHOLD',
          `aircraftMslThresholdMeters must be between ${R.min} and ${R.max} meters`);
      }
    }

    // Aircraft age-out (#5364/#5365 Phase 2). Whole hours in 6–168, and an
    // explicit 'ignore' | 'delete' — 'delete' is destructive, so a typo must
    // 400 rather than fall back silently.
    if ('aircraftAgeOutHours' in filteredSettings) {
      const raw = String(filteredSettings.aircraftAgeOutHours).trim();
      const hours = raw === '' ? NaN : Number(raw);
      const R = AIRCRAFT_AGE_OUT_HOURS_RANGE;
      if (!Number.isInteger(hours) || hours < R.min || hours > R.max) {
        return fail(res, 400, 'INVALID_AIRCRAFT_AGE_OUT_HOURS',
          `aircraftAgeOutHours must be a whole number between ${R.min} and ${R.max}`);
      }
    }
    // ADS-B flight matching (#5374): only the feeds the client knows.
    if ('adsbFeed' in filteredSettings && !isAdsbFeed(filteredSettings.adsbFeed)) {
      return fail(res, 400, 'INVALID_ADSB_FEED',
        `adsbFeed must be one of: ${ADSB_FEED_IDS.join(', ')}`);
    }
    // OpenSky (#5877) has no anonymous mode: the feed needs both credentials,
    // whether they arrive in this save or are already stored. Also refuses a
    // save that clears a credential while OpenSky stays selected.
    if (['adsbFeed', 'adsb_opensky_client_id', 'adsb_opensky_client_secret'].some((k) => k in filteredSettings)) {
      const effective = async (k: string): Promise<string> =>
        (k in filteredSettings ? filteredSettings[k] : await databaseService.settings.getSetting(k)) ?? '';
      if ((await effective('adsbFeed')) === 'opensky') {
        const id = String(await effective('adsb_opensky_client_id')).trim();
        const secret = String(await effective('adsb_opensky_client_secret')).trim();
        if (!id || !secret) {
          return fail(res, 400, 'ADSB_OPENSKY_CREDENTIALS_REQUIRED',
            'OpenSky Network needs both a client ID and a client secret');
        }
      }
    }
    // MeshWars forwarder: an http(s) base URL, and turning it on needs a
    // source and an API key, whether they arrive in this save or are stored.
    if ('meshwarsBaseUrl' in filteredSettings
      && String(filteredSettings.meshwarsBaseUrl).trim() !== ''
      && !normalizeMeshWarsBaseUrl(String(filteredSettings.meshwarsBaseUrl))) {
      return fail(res, 400, 'INVALID_MESHWARS_BASE_URL', 'MeshWars URL must start with http:// or https://');
    }
    if (Object.values(MESHWARS_SETTINGS).some((k) => k in filteredSettings)) {
      const effective = async (k: string): Promise<string> =>
        String((k in filteredSettings ? filteredSettings[k] : await databaseService.settings.getSetting(k)) ?? '').trim();
      if ((await effective(MESHWARS_SETTINGS.enabled)) === 'true'
        && (!(await effective(MESHWARS_SETTINGS.sourceId)) || !(await effective(MESHWARS_SETTINGS.apiKey)))) {
        return fail(res, 400, 'MESHWARS_CONFIG_REQUIRED', 'MeshWars needs a MeshCore source and an API key');
      }
    }
    if ('aircraftAgeOutAction' in filteredSettings
      && !isAircraftAgeOutAction(filteredSettings.aircraftAgeOutAction)) {
      return fail(res, 400, 'INVALID_AIRCRAFT_AGE_OUT_ACTION',
        `aircraftAgeOutAction must be 'ignore' or 'delete'`);
    }

    // #5728: Independent age window for the Node Details page. 0 = show all.
    if ('nodeDetailsMaxAgeHours' in filteredSettings) {
      const raw = filteredSettings.nodeDetailsMaxAgeHours;
      const hours = Number(raw);
      const R = NODE_DETAILS_MAX_AGE_HOURS_RANGE;
      if (raw.trim() === '' || !Number.isInteger(hours) || hours < R.min || hours > R.max) {
        return fail(res, 400, 'INVALID_NODE_DETAILS_MAX_AGE_HOURS',
          `nodeDetailsMaxAgeHours must be a whole number between ${R.min} and ${R.max} hours`);
      }
    }

    // #5376: TX-target window used when maxNodeAgeHours is 0 ("unlimited").
    // It bounds which nodes auto-traceroute / remote-admin / remote LocalStats
    // may transmit to, so 0 ("no bound") is rejected here.
    if ('txTargetMaxAgeHoursWhenUnlimited' in filteredSettings) {
      const raw = filteredSettings.txTargetMaxAgeHoursWhenUnlimited;
      const hours = Number(raw);
      const R = TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_RANGE;
      if (raw.trim() === '' || !Number.isInteger(hours) || hours < R.min || hours > R.max) {
        return fail(res, 400, 'INVALID_TX_TARGET_MAX_AGE_HOURS',
          `txTargetMaxAgeHoursWhenUnlimited must be a whole number between ${R.min} and ${R.max} hours`);
      }
    }

    // Validate inactive node notification settings. Bounds are sourced from
    // NODE_DISPLAY_RANGES so this validation can never disagree with the
    // clamp inside getInactiveNodeConfig() (#4412 Phase 2). Status codes and
    // message strings are kept in their pre-existing bare-`{error}` form —
    // tests pin them, and converting to fail() is a separate opportunistic
    // change.
    //
    // #4412 Phase 2: inactiveNodeNotificationService now resolves
    // threshold/interval/cooldown per source on every tick, so BOTH the
    // per-source and global save paths fire a reschedule side-effect — see
    // the per-source branch below and the global branch further down.
    if ('inactiveNodeThresholdHours' in filteredSettings) {
      const threshold = parseInt(filteredSettings.inactiveNodeThresholdHours, 10);
      const R = NODE_DISPLAY_RANGES.inactiveNodeThresholdHours!;
      if (isNaN(threshold) || threshold < R.min || threshold > R.max) {
        return res.status(400).json({ error: `inactiveNodeThresholdHours must be between ${R.min} and ${R.max} hours` });
      }
    }

    if ('inactiveNodeCheckIntervalMinutes' in filteredSettings) {
      const interval = parseInt(filteredSettings.inactiveNodeCheckIntervalMinutes, 10);
      const R = NODE_DISPLAY_RANGES.inactiveNodeCheckIntervalMinutes!;
      if (isNaN(interval) || interval < R.min || interval > R.max) {
        return res
          .status(400)
          .json({ error: `inactiveNodeCheckIntervalMinutes must be between ${R.min} and ${R.max} minutes` });
      }
    }

    if ('inactiveNodeCooldownHours' in filteredSettings) {
      const cooldown = parseInt(filteredSettings.inactiveNodeCooldownHours, 10);
      const R = NODE_DISPLAY_RANGES.inactiveNodeCooldownHours!;
      if (isNaN(cooldown) || cooldown < R.min || cooldown > R.max) {
        return res.status(400).json({ error: `inactiveNodeCooldownHours must be between ${R.min} and ${R.max} hours` });
      }
    }

    // Validate low battery notification settings
    if ('lowBatteryCheckIntervalMinutes' in filteredSettings) {
      const interval = parseInt(filteredSettings.lowBatteryCheckIntervalMinutes, 10);
      if (isNaN(interval) || interval < 1 || interval > 1440) {
        return res
          .status(400)
          .json({ error: 'lowBatteryCheckIntervalMinutes must be between 1 and 1440 minutes' });
      }
    }

    if ('lowBatteryCooldownHours' in filteredSettings) {
      const cooldown = parseInt(filteredSettings.lowBatteryCooldownHours, 10);
      if (isNaN(cooldown) || cooldown < 1 || cooldown > 720) {
        return res.status(400).json({ error: 'lowBatteryCooldownHours must be between 1 and 720 hours' });
      }
    }

    // Validate airtime cutoff threshold (0 = disabled, 1-100 = percent Channel Utilization)
    if ('automationAirtimeCutoffThreshold' in filteredSettings) {
      const threshold = parseInt(filteredSettings.automationAirtimeCutoffThreshold, 10);
      if (isNaN(threshold) || threshold < 0 || threshold > 100) {
        return res
          .status(400)
          .json({ error: 'automationAirtimeCutoffThreshold must be between 0 and 100 (0 = disabled)' });
      }
    }

    // Validate airtime cutoff source ('local' or 'neighbors')
    if ('automationAirtimeCutoffSource' in filteredSettings) {
      const source = filteredSettings.automationAirtimeCutoffSource;
      if (source !== 'local' && source !== 'neighbors') {
        return res
          .status(400)
          .json({ error: "automationAirtimeCutoffSource must be 'local' or 'neighbors'" });
      }
    }

    // Validate airtime cutoff neighbour max hops (0-7). 0 = directly heard only.
    if ('automationAirtimeCutoffNeighborMaxHops' in filteredSettings) {
      const hops = parseInt(filteredSettings.automationAirtimeCutoffNeighborMaxHops, 10);
      if (isNaN(hops) || hops < 0 || hops > 7) {
        return res
          .status(400)
          .json({ error: 'automationAirtimeCutoffNeighborMaxHops must be between 0 and 7' });
      }
    }

    // Issue #6007: neighbour selection mode ('auto' | 'manual').
    if ('automationAirtimeCutoffNeighborMode' in filteredSettings) {
      const mode = filteredSettings.automationAirtimeCutoffNeighborMode;
      if (mode !== 'auto' && mode !== 'manual') {
        return fail(res, 400, 'INVALID_AIRTIME_NEIGHBOR_MODE', "automationAirtimeCutoffNeighborMode must be 'auto' or 'manual'");
      }
    }

    // Issue #6007: sample count is user-set, clamped server-side to 3-5.
    if ('automationAirtimeCutoffNeighborSampleCount' in filteredSettings) {
      const count = parseInt(String(filteredSettings.automationAirtimeCutoffNeighborSampleCount), 10);
      if (isNaN(count)) {
        return fail(res, 400, 'INVALID_AIRTIME_SAMPLE_COUNT', 'automationAirtimeCutoffNeighborSampleCount must be a number (3-5)');
      }
      filteredSettings.automationAirtimeCutoffNeighborSampleCount = String(clampNeighborSampleCount(count));
    }

    // Issue #6007: manual picks are a JSON array of 3-5 unique node numbers
    // (or empty, to clear). Manual mode needs a valid list in the same save.
    if ('automationAirtimeCutoffNeighborNodes' in filteredSettings) {
      const raw = filteredSettings.automationAirtimeCutoffNeighborNodes;
      let arr: unknown;
      try {
        arr = typeof raw === 'string' ? JSON.parse(raw === '' ? '[]' : raw) : raw;
      } catch {
        arr = null;
      }
      const nodes = parseManualNeighborNodes(arr);
      if (!Array.isArray(arr) || nodes.length !== arr.length) {
        return fail(res, 400, 'INVALID_AIRTIME_NEIGHBOR_NODES', 'automationAirtimeCutoffNeighborNodes must be a JSON array of unique node numbers');
      }
      if (nodes.length !== 0 && (nodes.length < MIN_NEIGHBOR_UTIL_SAMPLE_COUNT || nodes.length > MAX_NEIGHBOR_UTIL_SAMPLE_COUNT)) {
        return fail(res, 400, 'INVALID_AIRTIME_NEIGHBOR_NODES', `automationAirtimeCutoffNeighborNodes must list ${MIN_NEIGHBOR_UTIL_SAMPLE_COUNT}-${MAX_NEIGHBOR_UTIL_SAMPLE_COUNT} nodes`);
      }
      filteredSettings.automationAirtimeCutoffNeighborNodes = JSON.stringify(nodes);
    }
    if (filteredSettings.automationAirtimeCutoffNeighborMode === 'manual') {
      const nodes = parseManualNeighborNodes(filteredSettings.automationAirtimeCutoffNeighborNodes);
      if (nodes.length < MIN_NEIGHBOR_UTIL_SAMPLE_COUNT || nodes.length > MAX_NEIGHBOR_UTIL_SAMPLE_COUNT) {
        return fail(res, 400, 'INVALID_AIRTIME_NEIGHBOR_NODES', `Manual mode needs automationAirtimeCutoffNeighborNodes with ${MIN_NEIGHBOR_UTIL_SAMPLE_COUNT}-${MAX_NEIGHBOR_UTIL_SAMPLE_COUNT} nodes`);
      }
    }

    // Issue #6348: per-widget fixed Y-axis range. A JSON object of
    // widgetKey -> { min?, max? }; non-finite bounds and min >= max pairs are
    // dropped, so the stored value is always one the charts can draw.
    if (CHART_Y_RANGE_SETTING in filteredSettings) {
      const raw = filteredSettings[CHART_Y_RANGE_SETTING];
      let parsed: unknown;
      try {
        parsed = typeof raw === 'string' ? JSON.parse(raw === '' ? '{}' : raw) : raw;
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return fail(res, 400, 'INVALID_CHART_Y_RANGE', `${CHART_Y_RANGE_SETTING} must be a JSON object`);
      }
      filteredSettings[CHART_Y_RANGE_SETTING] = JSON.stringify(normalizeChartYRangeMap(parsed));
    }

    // Issue #6571: walkabout hex map SNR band edges, "strong,medium,weak" dB.
    // Blank resets to the defaults. Otherwise three numbers, in range, strictly
    // descending; stored normalized.
    if (WALKABOUT_SNR_BANDS_SETTING in filteredSettings) {
      const raw = String(filteredSettings[WALKABOUT_SNR_BANDS_SETTING] ?? '').trim();
      if (raw !== '') {
        const bands = parseWalkaboutSnrBandsText(raw);
        const err = bands ? validateWalkaboutSnrBands(bands) : 'not_number';
        if (!bands || err) {
          const R = WALKABOUT_SNR_BAND_RANGE;
          return fail(res, 400, 'INVALID_WALKABOUT_SNR_BANDS',
            `${WALKABOUT_SNR_BANDS_SETTING} must be three numbers "strong,medium,weak" between ${R.min} and ${R.max} dB, strictly descending`,
            { reason: err });
        }
        filteredSettings[WALKABOUT_SNR_BANDS_SETTING] = formatWalkaboutSnrBands(bands);
      } else {
        filteredSettings[WALKABOUT_SNR_BANDS_SETTING] = '';
      }
    }

    // Validate autoResponderTriggers JSON
    if ('autoResponderTriggers' in filteredSettings) {
      try {
        const triggers = JSON.parse(filteredSettings.autoResponderTriggers);

        if (!Array.isArray(triggers)) {
          return res.status(400).json({ error: 'autoResponderTriggers must be an array' });
        }

        for (const trigger of triggers) {
          // Mailbox is a built-in handler that parses the message itself — it
          // carries no `response`, so exempt it from the response-required check.
          const responseRequired = trigger.responseType !== 'mailbox';
          if (!trigger.id || !trigger.trigger || !trigger.responseType || (responseRequired && !trigger.response)) {
            return res
              .status(400)
              .json({ error: 'Each trigger must have id, trigger, responseType, and response fields' });
          }

          if (Array.isArray(trigger.trigger) && trigger.trigger.length === 0) {
            return res.status(400).json({ error: 'Trigger array cannot be empty' });
          }
          if (!Array.isArray(trigger.trigger) && typeof trigger.trigger !== 'string') {
            return res.status(400).json({ error: 'Trigger must be a string or array of strings' });
          }

          // Per-trigger switch (#6405). Optional; when present it must be a boolean.
          if (trigger.enabled !== undefined && typeof trigger.enabled !== 'boolean') {
            return fail(res, 400, 'INVALID_INPUT', 'enabled must be a boolean');
          }

          // Trigger syntax (#5924). Missing = 'pattern' (the DSL). A regex-mode
          // trigger gets the same store-time checks as a MeshCore one; pattern
          // mode is left as it was, so older triggers still save.
          if (trigger.syntax !== undefined && !isResponderSyntax(trigger.syntax)) {
            return fail(res, 400, 'INVALID_REGEX', 'syntax must be "pattern" or "regex"');
          }
          if (trigger.syntax === 'regex') {
            const v = validateResponderTrigger(trigger.trigger, 'regex');
            if (!v.ok) {
              return fail(res, 400, 'INVALID_REGEX', `Invalid regex for trigger ${trigger.id}: ${v.error}`);
            }
          }

          if (
            trigger.responseType !== 'text' &&
            trigger.responseType !== 'http' &&
            trigger.responseType !== 'script' &&
            trigger.responseType !== 'mailbox'
          ) {
            return res.status(400).json({ error: 'responseType must be "text", "http", "script", or "mailbox"' });
          }

          if (trigger.responseType === 'script') {
            if (!trigger.response.startsWith('/data/scripts/')) {
              return res.status(400).json({ error: 'Script path must start with /data/scripts/' });
            }
            if (trigger.response.includes('..')) {
              return res.status(400).json({ error: 'Script path cannot contain ..' });
            }
            const ext = trigger.response.split('.').pop()?.toLowerCase();
            if (!ext || !['js', 'mjs', 'py', 'sh'].includes(ext)) {
              return res.status(400).json({ error: 'Script must have .js, .mjs, .py, or .sh extension' });
            }
          }
        }
      } catch (error) {
        return res.status(400).json({ error: 'Invalid JSON format for autoResponderTriggers' });
      }
    }

    // Validate timerTriggers JSON
    if ('timerTriggers' in filteredSettings) {
      try {
        const triggers = JSON.parse(filteredSettings.timerTriggers);

        if (!Array.isArray(triggers)) {
          return res.status(400).json({ error: 'timerTriggers must be an array' });
        }

        for (const trigger of triggers) {
          if (!trigger.id || !trigger.name || !trigger.cronExpression) {
            return res
              .status(400)
              .json({ error: 'Each timer trigger must have id, name, and cronExpression fields' });
          }

          const responseType = trigger.responseType || 'script';
          if (responseType !== 'script' && responseType !== 'text') {
            return res.status(400).json({ error: 'responseType must be "script" or "text"' });
          }

          if (responseType === 'script') {
            if (!trigger.scriptPath) {
              return res.status(400).json({ error: 'Script timer triggers must have a scriptPath' });
            }
            if (!trigger.scriptPath.startsWith('/data/scripts/')) {
              return res.status(400).json({ error: 'Timer script path must start with /data/scripts/' });
            }
            if (trigger.scriptPath.includes('..')) {
              return res.status(400).json({ error: 'Timer script path cannot contain ..' });
            }
            const ext = trigger.scriptPath.split('.').pop()?.toLowerCase();
            if (!ext || !['js', 'mjs', 'py', 'sh'].includes(ext)) {
              return res.status(400).json({ error: 'Timer script must have .js, .mjs, .py, or .sh extension' });
            }
          } else if (responseType === 'text') {
            if (!trigger.response || typeof trigger.response !== 'string' || trigger.response.trim().length === 0) {
              return res
                .status(400)
                .json({ error: 'Text timer triggers must have a non-empty response message' });
            }
          }

          if (typeof trigger.cronExpression !== 'string' || trigger.cronExpression.trim().length === 0) {
            return res.status(400).json({ error: 'cronExpression must be a non-empty string' });
          }

          if (trigger.enabled !== undefined && typeof trigger.enabled !== 'boolean') {
            return res.status(400).json({ error: 'enabled must be a boolean' });
          }
        }

        // A timer that splits long messages must fire at most every 5 minutes
        // (#6330, same floor as MeshCore #6316).
        const tooFast = findSplitTimerTooFrequent(triggers);
        if (tooFast) {
          return fail(res, 400, 'SPLIT_TIMER_INTERVAL_TOO_SHORT',
            `Trigger ${tooFast.id}: a timer that splits long messages needs an interval of at least ${SPLIT_TIMER_MIN_INTERVAL_MINUTES} minutes`);
        }
      } catch (error) {
        return res.status(400).json({ error: 'Invalid JSON format for timerTriggers' });
      }
    }

    // MeshCore timers through the generic route (restore, scripts): the same
    // 4-channel cap as the timer route (4.17.3 review M5).
    if ('meshcoreTimerTriggers' in filteredSettings) {
      let parsed: unknown = null;
      try { parsed = JSON.parse(filteredSettings.meshcoreTimerTriggers); } catch { parsed = null; }
      const tooMany = Array.isArray(parsed) ? findTimerTooManyChannels(parsed) : undefined;
      if (tooMany) {
        return fail(res, 400, 'TIMER_TOO_MANY_CHANNELS',
          `Trigger ${tooMany.id}: a timer can send to at most ${MESHCORE_TIMER_MAX_CHANNELS} channels (it has ${tooMany.channels})`);
      }
    }

    // Validate geofenceTriggers JSON
    if ('geofenceTriggers' in filteredSettings) {
      try {
        const triggers = JSON.parse(filteredSettings.geofenceTriggers);
        let geofenceTriggersClamped = false;

        if (!Array.isArray(triggers)) {
          return res.status(400).json({ error: 'geofenceTriggers must be an array' });
        }

        for (const trigger of triggers) {
          if (
            !trigger.id ||
            !trigger.name ||
            !trigger.shape ||
            !trigger.event ||
            !trigger.responseType ||
            trigger.channel === undefined
          ) {
            return res.status(400).json({
              error: 'Each geofence trigger must have id, name, shape, event, responseType, and channel fields',
            });
          }

          if (trigger.enabled !== undefined && typeof trigger.enabled !== 'boolean') {
            return res.status(400).json({ error: 'enabled must be a boolean' });
          }

          // Validate shape
          if (trigger.shape.type === 'circle') {
            if (
              !trigger.shape.center ||
              typeof trigger.shape.center.lat !== 'number' ||
              typeof trigger.shape.center.lng !== 'number'
            ) {
              return res.status(400).json({ error: 'Circle geofence must have a center with lat and lng' });
            }
            if (trigger.shape.center.lat < -90 || trigger.shape.center.lat > 90) {
              return res.status(400).json({ error: 'Circle center latitude must be between -90 and 90' });
            }
            if (trigger.shape.center.lng < -180 || trigger.shape.center.lng > 180) {
              return res.status(400).json({ error: 'Circle center longitude must be between -180 and 180' });
            }
            if (typeof trigger.shape.radiusKm !== 'number' || trigger.shape.radiusKm <= 0) {
              return res.status(400).json({ error: 'Circle geofence must have a positive radiusKm' });
            }
            // Rejected like the lat/lng checks above, not clamped: this is shape
            // data with no timer or mesh-traffic risk, and the UI already clamps
            // to the same ceiling, so only a direct API caller can hit this.
            if (trigger.shape.radiusKm > GEOFENCE_RADIUS_KM_MAX) {
              return res
                .status(400)
                .json({ error: `Circle geofence radiusKm must be at most ${GEOFENCE_RADIUS_KM_MAX}` });
            }
          } else if (trigger.shape.type === 'polygon') {
            if (!Array.isArray(trigger.shape.vertices) || trigger.shape.vertices.length < 3) {
              return res.status(400).json({ error: 'Polygon geofence must have at least 3 vertices' });
            }
            for (const v of trigger.shape.vertices) {
              if (typeof v.lat !== 'number' || typeof v.lng !== 'number') {
                return res.status(400).json({ error: 'Each polygon vertex must have numeric lat and lng' });
              }
              if (v.lat < -90 || v.lat > 90 || v.lng < -180 || v.lng > 180) {
                return res.status(400).json({ error: 'Polygon vertex coordinates out of range' });
              }
            }
          } else {
            return res.status(400).json({ error: 'Shape type must be "circle" or "polygon"' });
          }

          if (!['entry', 'exit', 'while_inside'].includes(trigger.event)) {
            return res.status(400).json({ error: 'event must be "entry", "exit", or "while_inside"' });
          }

          if (trigger.event === 'while_inside') {
            if (typeof trigger.whileInsideIntervalMinutes !== 'number' || !Number.isFinite(trigger.whileInsideIntervalMinutes)) {
              return res
                .status(400)
                .json({ error: 'whileInsideIntervalMinutes must be a number when event is "while_inside"' });
            }
            // Clamp rather than reject: above ~35,791 minutes the scheduler's
            // setInterval delay overflows and fires every 1 ms. The manager
            // clamps again when it arms the timer, for rows already stored.
            const clamped = clampIntervalSetting(
              trigger.whileInsideIntervalMinutes,
              GEOFENCE_WHILE_INSIDE_MINUTES,
              `Geofence "${trigger.name}" whileInsideIntervalMinutes (save)`,
            );
            if (clamped !== trigger.whileInsideIntervalMinutes) {
              trigger.whileInsideIntervalMinutes = clamped;
              geofenceTriggersClamped = true;
            }
          }

          if (trigger.responseType !== 'text' && trigger.responseType !== 'script') {
            return res.status(400).json({ error: 'Geofence responseType must be "text" or "script"' });
          }

          if (trigger.responseType === 'text') {
            if (!trigger.response || typeof trigger.response !== 'string' || trigger.response.trim().length === 0) {
              return res
                .status(400)
                .json({ error: 'Text geofence triggers must have a non-empty response message' });
            }
          } else if (trigger.responseType === 'script') {
            if (!trigger.scriptPath) {
              return res.status(400).json({ error: 'Script geofence triggers must have a scriptPath' });
            }
            if (!trigger.scriptPath.startsWith('/data/scripts/')) {
              return res.status(400).json({ error: 'Geofence script path must start with /data/scripts/' });
            }
            if (trigger.scriptPath.includes('..')) {
              return res.status(400).json({ error: 'Geofence script path cannot contain ..' });
            }
            const ext = trigger.scriptPath.split('.').pop()?.toLowerCase();
            if (!ext || !['js', 'mjs', 'py', 'sh'].includes(ext)) {
              return res
                .status(400)
                .json({ error: 'Geofence script must have .js, .mjs, .py, or .sh extension' });
            }
          }

          if (
            trigger.channel !== 'dm' &&
            trigger.channel !== 'none' &&
            (typeof trigger.channel !== 'number' || trigger.channel < 0 || trigger.channel > 7)
          ) {
            return res
              .status(400)
              .json({ error: 'Geofence channel must be "dm", "none", or a number between 0 and 7' });
          }

          if (trigger.nodeFilter) {
            if (trigger.nodeFilter.type !== 'all' && trigger.nodeFilter.type !== 'selected') {
              return res.status(400).json({ error: 'nodeFilter type must be "all" or "selected"' });
            }
            if (trigger.nodeFilter.type === 'selected') {
              if (!Array.isArray(trigger.nodeFilter.nodeNums) || trigger.nodeFilter.nodeNums.length === 0) {
                return res
                  .status(400)
                  .json({ error: 'Selected node filter must include at least one node number' });
              }
            }
          }
        }
        if (geofenceTriggersClamped) {
          filteredSettings.geofenceTriggers = JSON.stringify(triggers);
        }
      } catch (error) {
        return res.status(400).json({ error: 'Invalid JSON format for geofenceTriggers' });
      }
    }

    // Validate customTilesets JSON
    if ('customTilesets' in filteredSettings) {
      try {
        const tilesets = JSON.parse(filteredSettings.customTilesets);

        if (!Array.isArray(tilesets)) {
          return res.status(400).json({ error: 'customTilesets must be an array' });
        }

        if (tilesets.length > 50) {
          return res.status(400).json({ error: 'Maximum 50 custom tilesets allowed' });
        }

        if (!validateCustomTilesets(tilesets)) {
          return res
            .status(400)
            .json({ error: 'Invalid custom tileset configuration. Check field types, lengths, and URL format.' });
        }
      } catch (error) {
        return res.status(400).json({ error: 'Invalid JSON format for customTilesets' });
      }
    }

    if ('autoDeleteByDistanceIntervalHours' in filteredSettings) {
      const interval = parseInt(filteredSettings.autoDeleteByDistanceIntervalHours, 10);
      if (isNaN(interval) || ![6, 12, 24, 48].includes(interval)) {
        return res.status(400).json({ error: 'autoDeleteByDistanceIntervalHours must be 6, 12, 24, or 48' });
      }
    }

    if ('autoDeleteByDistanceThresholdKm' in filteredSettings) {
      const threshold = parseFloat(filteredSettings.autoDeleteByDistanceThresholdKm);
      if (isNaN(threshold) || threshold <= 0 || threshold > 50000) {
        return res.status(400).json({ error: 'autoDeleteByDistanceThresholdKm must be between 0 and 50000' });
      }
    }

    // An empty home coordinate clears the home point (#6365); with no home the
    // distance delete does not run (autoDeleteByDistanceService skips it).
    for (const key of ['autoDeleteByDistanceLat', 'autoDeleteByDistanceLon'] as const) {
      if (key in filteredSettings && filteredSettings[key].trim() === '') filteredSettings[key] = '';
    }
    if ('autoDeleteByDistanceLat' in filteredSettings && filteredSettings.autoDeleteByDistanceLat !== '') {
      const lat = parseFloat(filteredSettings.autoDeleteByDistanceLat);
      if (isNaN(lat) || lat < -90 || lat > 90) {
        return res.status(400).json({ error: 'autoDeleteByDistanceLat must be between -90 and 90' });
      }
    }

    if ('autoDeleteByDistanceLon' in filteredSettings && filteredSettings.autoDeleteByDistanceLon !== '') {
      const lon = parseFloat(filteredSettings.autoDeleteByDistanceLon);
      if (isNaN(lon) || lon < -180 || lon > 180) {
        return res.status(400).json({ error: 'autoDeleteByDistanceLon must be between -180 and 180' });
      }
    }

    // Apprise API server URL (global; #3012). Empty string clears the override
    // so the resolver falls back to APPRISE_URL env / bundled localhost default.
    if ('appriseApiServerUrl' in filteredSettings) {
      const raw = filteredSettings.appriseApiServerUrl.trim();
      if (raw.length > 0) {
        try {
          const parsed = new URL(raw);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return res.status(400).json({ error: 'appriseApiServerUrl must use http:// or https://' });
          }
        } catch {
          return res.status(400).json({ error: 'appriseApiServerUrl must be a valid http(s) URL' });
        }
      }
      filteredSettings.appriseApiServerUrl = raw;
    }

    // External URL (#4437). The absolute origin this MeshMonitor install is
    // reachable at, used to build the "View details" link in security digests
    // (securityDigestService.ts detailsLink()). Empty string clears it, which
    // keeps detailsLink() returning null exactly as it does today when unset.
    if ('externalUrl' in filteredSettings) {
      let raw = filteredSettings.externalUrl.trim();
      if (raw.length > 0) {
        let parsed: URL;
        try {
          parsed = new URL(raw);
        } catch {
          return res.status(400).json({ error: 'externalUrl must be a valid http(s) URL' });
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return res.status(400).json({ error: 'externalUrl must use http:// or https://' });
        }
        // Strip ALL trailing slashes — detailsLink() emits `${baseUrl}/security`
        // verbatim, so a trailing slash here would double up to `//security`.
        let end = raw.length;
        while (end > 0 && raw.charCodeAt(end - 1) === 47 /* '/' */) {
          end--;
        }
        raw = raw.slice(0, end);
      }
      filteredSettings.externalUrl = raw;
    }

    // Validate translation endpoint URLs on save
    // (every `kind: 'url'` field in the provider descriptors, #5518)
    for (const key of TRANSLATION_PROVIDER_URL_SETTING_KEYS) {
      if (key in filteredSettings) {
        const raw = (filteredSettings[key] || '').trim();
        if (raw.length > 0) {
          try {
            const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw);
            const withProtocol = hasScheme ? raw : `https://${raw}`;
            const parsed = new URL(withProtocol);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              return fail(res, 400, 'INVALID_TRANSLATION_URL', `${key} must be a valid http(s) URL`);
            }
          } catch {
            return fail(res, 400, 'INVALID_TRANSLATION_URL', `${key} must be a valid http(s) URL`);
          }
        }
      }
    }

    // Event-driven Auto Traceroute (#6740): the per-node cooldown is a mesh
    // safety limit, so clamp it to 1–24 h here as well as in the UI.
    if ('tracerouteEventDrivenCooldownHours' in filteredSettings) {
      filteredSettings.tracerouteEventDrivenCooldownHours = String(
        clampTracerouteEventCooldownHours(filteredSettings.tracerouteEventDrivenCooldownHours),
      );
    }
    // Auto Traceroute daily cap (#4959): a mesh safety limit, clamped here too.
    if ('tracerouteDailyCap' in filteredSettings) {
      filteredSettings.tracerouteDailyCap = String(clampTracerouteDailyCap(filteredSettings.tracerouteDailyCap));
    }
    // Traceroute channel (#6954): a slot 0-7, anything else is automatic.
    if ('tracerouteChannel' in filteredSettings) {
      filteredSettings.tracerouteChannel = String(parseTracerouteChannel(filteredSettings.tracerouteChannel) ?? 'auto');
    }
    if ('tracerouteEventDrivenEnabled' in filteredSettings) {
      filteredSettings.tracerouteEventDrivenEnabled =
        String(filteredSettings.tracerouteEventDrivenEnabled) === 'true' ? 'true' : 'false';
    }

    // Timer run state (lastRun / lastResult / lastError) is the scheduler's,
    // not the page's: keep the stored values so a save can't roll back a
    // newer run (#5827).
    if ('timerTriggers' in filteredSettings) {
      const storedJson = sourceId
        ? await databaseService.settings.getSettingForSource(sourceId, 'timerTriggers')
        : await databaseService.settings.getSetting('timerTriggers');
      filteredSettings.timerTriggers = JSON.stringify(
        keepServerRunState(JSON.parse(filteredSettings.timerTriggers), parseStoredTriggers(storedJson)),
      );
    }

    // Save to database
    if (sourceId) {
      // Per-source: store with source: prefix
      await databaseService.settings.setSourceSettings(sourceId, filteredSettings);

      // Per-source scheduler side-effects (announce / timer / geofence schedulers
      // each read `getSettingForSource(this.sourceId, ...)`, so we must restart
      // the scheduler on the matching source manager when its settings change).
      const announceKeys = [
        'autoAnnounceEnabled',
        'autoAnnounceIntervalHours',
        'autoAnnounceUseSchedule',
        'autoAnnounceSchedule',
      ];
      if (announceKeys.some((key) => key in filteredSettings)) {
        callbacks.restartAnnounceScheduler?.(sourceId);
      }
      if ('timerTriggers' in filteredSettings) {
        callbacks.restartTimerScheduler?.(sourceId);
      }
      if ('geofenceTriggers' in filteredSettings) {
        callbacks.restartGeofenceEngine?.(sourceId);
      }
      if ('automationAirtimeCutoffThreshold' in filteredSettings) {
        const threshold = parseInt(filteredSettings.automationAirtimeCutoffThreshold, 10);
        if (!isNaN(threshold)) {
          callbacks.setAutomationAirtimeCutoffThreshold?.(threshold, sourceId);
        }
      }
      if ('automationAirtimeCutoffSource' in filteredSettings) {
        callbacks.setAutomationAirtimeCutoffSource?.(filteredSettings.automationAirtimeCutoffSource, sourceId);
      }
      if ('automationAirtimeCutoffNeighborMaxHops' in filteredSettings) {
        const hops = parseInt(filteredSettings.automationAirtimeCutoffNeighborMaxHops, 10);
        if (!isNaN(hops)) {
          callbacks.setAutomationAirtimeCutoffNeighborMaxHops?.(hops, sourceId);
        }
      }
      if (AIRTIME_NEIGHBOR_SELECTION_KEYS.some((key) => key in filteredSettings)) {
        callbacks.setAutomationAirtimeCutoffNeighborSelection?.(airtimeNeighborSelection(filteredSettings), sourceId);
      }

      // #4412: localStatsIntervalMinutes is read per-source by
      // applyManagerSettings.ts:42, but this branch never told the source's own
      // manager about a change — so a scoped save only took effect on reconnect.
      if ('localStatsIntervalMinutes' in filteredSettings) {
        const interval = parseInt(filteredSettings.localStatsIntervalMinutes, 10);
        if (!isNaN(interval) && interval >= 0 && interval <= 60) {
          callbacks.setLocalStatsInterval?.(interval, sourceId);
        }
      }

      // Auto Key Management and the Remote Admin Scanner are per-source
      // (#6365): this branch used to return without telling the source's
      // manager, so it kept running on the global values.
      await reapplyAutomationSchedulers(filteredSettings, sourceId);

      // Auto-delete-by-distance is per-source (#3901): restart this source's
      // own scheduler so a settings change takes effect without waiting for the
      // source to reconnect. The scheduler reads enabled/interval itself.
      const distanceDeleteKeys = [
        'autoDeleteByDistanceEnabled',
        'autoDeleteByDistanceIntervalHours',
        'autoDeleteByDistanceThresholdKm',
        'autoDeleteByDistanceLat',
        'autoDeleteByDistanceLon',
        'autoDeleteByDistanceAction',
      ];
      if (distanceDeleteKeys.some((key) => key in filteredSettings)) {
        // Deliberately a post-write read, not a pre-write check: setSourceSettings()
        // above has already persisted this payload, so this reflects the value the
        // caller just saved — and falls back to the stored one when the payload
        // changed a sibling key without touching the enabled flag.
        const enabled = await databaseService.settings.getSettingForSource(sourceId, 'autoDeleteByDistanceEnabled');
        if (enabled === 'true') {
          callbacks.restartAutoDeleteByDistanceService?.(sourceId);
          logger.debug(`✅ Auto-delete-by-distance scheduler restarted (source: ${sourceId})`);
        } else {
          callbacks.stopAutoDeleteByDistanceService?.(sourceId);
          logger.debug(`⏹️ Auto-delete-by-distance scheduler stopped (source: ${sourceId})`);
        }
      }

      // #4412 Phase 2: the inactive-node service reads threshold/interval/cooldown
      // per source on each tick, so a scoped save only needs to invalidate THIS
      // source's next-run timestamp. No global restart, no other source affected.
      if (INACTIVE_NODE_KEYS.some((key) => key in filteredSettings)) {
        callbacks.rescheduleInactiveNodeService?.(sourceId);
        logger.debug(`✅ Inactive node check rescheduled (source: ${sourceId})`);
      }

      // MeshCore receive-only (#4547): the manager caches this flag for sync,
      // DB-free guards, so a scoped save must push the new value immediately
      // rather than waiting for the source to reconnect.
      if ('meshcoreReceiveOnly' in filteredSettings) {
        callbacks.refreshMeshcoreReceiveOnly?.(sourceId);
      }

      if (TRACEROUTE_EVENT_DRIVEN_KEYS.some((key) => key in filteredSettings)) {
        callbacks.refreshTracerouteEventDriven?.(sourceId);
      }

      // Coverage Report MQTT gateway-reception recording (#5277 P2): the
      // ingest hook reads this flag through a 30s TTL cache
      // (coverageMqttSettings.ts) so a busy MQTT feed doesn't hit the
      // settings table per packet — invalidate it here so a scoped save
      // takes effect immediately rather than waiting out the TTL.
      // Sign-flip correction (#5363): the MQTT ingest gates read the
      // per-source context through a 60s cache; drop it so a save applies now.
      if (Object.values(SIGN_FLIP_SETTING_KEYS).some((key) => key in filteredSettings)) {
        invalidateSignFlipContext(sourceId);
      }

      if (COVERAGE_MQTT_ENABLED_SETTING in filteredSettings) {
        invalidateCoverageMqttEnabled(sourceId);
      }

      // Likely-aircraft detection (#5364/#5365 D6/D7): a threshold or
      // enable/disable change gets a silent, no-network recompute from
      // stored values so the map/badge reflect the new setting immediately,
      // without waiting for the next position packet. Not awaited — the
      // response must not wait on a (possibly large) per-source recompute.
      // `autoFavoriteExcludeAircraft` alone triggers nothing here: the
      // Auto-Favorite sweep reads it directly on its own schedule.
      const aircraftDetectionKeys = [
        'aircraftDetectionEnabled',
        'aircraftAglThresholdMeters',
        'aircraftMslThresholdMeters',
      ];
      if (aircraftDetectionKeys.some((key) => key in filteredSettings)) {
        void aircraftClassificationService.reclassifySource(sourceId).catch((err) =>
          logger.warn(`Aircraft reclassify failed for source ${sourceId}:`, err));
      }

      await auditSettingsWrite(req, currentSettings, filteredSettings, sourceId);
      return ok(res, { ignoredKeys });
    }

    await databaseService.settings.setSettings(filteredSettings);
    if (Object.values(MESHWARS_SETTINGS).some((k) => k in filteredSettings)) void meshwarsForwarder.refreshConfig();

    // ─── Side effects ───────────────────────────────────────────────────
    // PKI DM decryption master switch (#3441): invalidate the cached flag, and
    // when it's turned OFF, forget every stored private key so the master switch
    // is a true off — keys are re-extracted per source only after it's re-enabled.
    if ('pkiDmDecryptionGloballyEnabled' in filteredSettings) {
      invalidatePkiDmGlobalCache();
      if (filteredSettings.pkiDmDecryptionGloballyEnabled !== 'true') {
        try {
          const cleared = await databaseService.sourcePkiKeys.deleteAll();
          logger.info(`🔒 PKI DM decryption disabled globally — cleared ${cleared} stored key(s)`);
        } catch (err) {
          logger.warn('Failed to clear stored PKI keys after global disable:', err);
        }
      }
    }

    if (DEFAULT_MESHTASTIC_SOURCE_SETTING in filteredSettings) {
      // Live, no restart: later source-less resolutions see the new primary.
      applyDefaultMeshtasticSource(sourceManagerRegistry, filteredSettings[DEFAULT_MESHTASTIC_SOURCE_SETTING]);
    }

    if ('customTilesets' in filteredSettings) {
      void callbacks.refreshTileHostnameCache?.();
      logger.debug('🗺️ Refreshed CSP tile hostname cache after customTilesets update');
    }

    if ('analyticsProvider' in filteredSettings || 'analyticsConfig' in filteredSettings) {
      callbacks.invalidateHtmlCache?.();
      logger.debug('📊 Analytics settings updated - HTML cache invalidated');
    }

    if ('discardInvalidPositions' in filteredSettings) {
      const enabled = parseDiscardInvalidPositions(filteredSettings.discardInvalidPositions);
      callbacks.setDiscardInvalidPositions?.(enabled);
      logger.debug(`🗺️ discardInvalidPositions set to ${enabled} — ingest gate updated`);
    }

    if (NODE_NAME_SANITIZE_KEYS.some((key) => key in filteredSettings)) {
      // Rebuild the cached rules; ingest never reads these settings per packet.
      await reloadNodeNameSanitizer();
    }

    if (Object.values(PUBLIC_INSTANCE_SETTING_KEYS).some((key) => key in filteredSettings)) {
      await reloadPublicInstanceConfig();
    }

    if ('noIndexEnabled' in filteredSettings) {
      const enabled = parseNoIndexEnabled(filteredSettings.noIndexEnabled);
      callbacks.setNoIndexEnabled?.(enabled);
      logger.debug(`🤖 noIndexEnabled set to ${enabled} — robots gate updated`);
    }

    if ('autoWelcomeEnabled' in filteredSettings) {
      // Global-branch only: the `if (sourceId)` branch above returns at :842, so
      // `currentSettings[...]` here is always the un-prefixed global row by construction (#4419).
      const wasEnabled = currentSettings['autoWelcomeEnabled'] === 'true';
      const nowEnabled = filteredSettings['autoWelcomeEnabled'] === 'true';
      if (!wasEnabled && nowEnabled) {
        logger.debug('👋 Auto-welcome being enabled - marking existing nodes as welcomed...');
        const markedCount = callbacks.handleAutoWelcomeEnabled?.() ?? 0;
        if (markedCount > 0) {
          logger.debug(`✅ Marked ${markedCount} existing node(s) as welcomed to prevent spam`);
        }
      }
    }

    if (TRACEROUTE_EVENT_DRIVEN_KEYS.some((key) => key in filteredSettings)) {
      callbacks.refreshTracerouteEventDriven?.(null);
    }

    if ('tracerouteIntervalMinutes' in filteredSettings) {
      const interval = parseInt(filteredSettings.tracerouteIntervalMinutes);
      if (!isNaN(interval) && (interval === 0 || (interval >= 3 && interval <= 60))) {
        callbacks.setTracerouteInterval?.(interval);
      }
    }

    if ('localStatsIntervalMinutes' in filteredSettings) {
      const interval = parseInt(filteredSettings.localStatsIntervalMinutes);
      if (!isNaN(interval) && interval >= 0 && interval <= 60) {
        callbacks.setLocalStatsInterval?.(interval);
      }
    }

    if ('automationAirtimeCutoffThreshold' in filteredSettings) {
      const threshold = parseInt(filteredSettings.automationAirtimeCutoffThreshold, 10);
      if (!isNaN(threshold) && threshold >= 0 && threshold <= 100) {
        callbacks.setAutomationAirtimeCutoffThreshold?.(threshold, sourceId);
      }
    }

    if ('automationAirtimeCutoffSource' in filteredSettings) {
      callbacks.setAutomationAirtimeCutoffSource?.(filteredSettings.automationAirtimeCutoffSource, sourceId);
    }

    if ('automationAirtimeCutoffNeighborMaxHops' in filteredSettings) {
      const hops = parseInt(filteredSettings.automationAirtimeCutoffNeighborMaxHops, 10);
      if (!isNaN(hops) && hops >= 0 && hops <= 7) {
        callbacks.setAutomationAirtimeCutoffNeighborMaxHops?.(hops, sourceId);
      }
    }

    if (AIRTIME_NEIGHBOR_SELECTION_KEYS.some((key) => key in filteredSettings)) {
      callbacks.setAutomationAirtimeCutoffNeighborSelection?.(airtimeNeighborSelection(filteredSettings), sourceId);
    }

    // Global values reach every source that has no override of its own.
    await reapplyAutomationSchedulers(filteredSettings, null);

    if (INACTIVE_NODE_KEYS.some((key) => key in filteredSettings)) {
      // These keys are per-source now; a global write still has to invalidate
      // every source's cached next-run so the change is picked up.
      callbacks.rescheduleInactiveNodeService?.(null);
      logger.debug('✅ Inactive node check rescheduled for all sources');
    }

    const lowBatterySettings = [
      'lowBatteryCheckIntervalMinutes',
      'lowBatteryCooldownHours',
    ];
    const lowBatterySettingsChanged = lowBatterySettings.some((key) => key in filteredSettings);
    if (lowBatterySettingsChanged) {
      const dbCheckInterval = await databaseService.settings.getSetting('lowBatteryCheckIntervalMinutes');
      const dbCooldown = await databaseService.settings.getSetting('lowBatteryCooldownHours');
      const checkInterval = parseInt(
        filteredSettings.lowBatteryCheckIntervalMinutes ||
          dbCheckInterval ||
          '60',
        10
      );
      const cooldown = parseInt(
        filteredSettings.lowBatteryCooldownHours ||
          dbCooldown ||
          '24',
        10
      );

      if (!isNaN(checkInterval) && checkInterval > 0 && !isNaN(cooldown) && cooldown > 0) {
        callbacks.stopLowBatteryService?.();
        callbacks.restartLowBatteryService?.(checkInterval, cooldown);
        logger.debug(
          `✅ Low battery notification service restarted (check: ${checkInterval}min, cooldown: ${cooldown}h)`
        );
      }
    }

    // ATAK/CoT Phase 3 (issue #3691): global singleton (this code path only
    // runs for global saves — the `if (sourceId)` branch above returns
    // early). A single restart callback covers both the enable-toggle and a
    // port change; restartCotFeed internally calls
    // cotFeedService.startFromSettings(), which stops the feed when
    // disabled, so stopCotFeed is invoked too only for symmetry/explicitness.
    const cotFeedSettings = ['cotFeedEnabled', 'cotFeedPort'];
    const cotFeedSettingsChanged = cotFeedSettings.some((key) => key in filteredSettings);
    if (cotFeedSettingsChanged) {
      callbacks.restartCotFeed?.();
      logger.debug('✅ CoT feed server settings applied');
    }

    const announceSettings = [
      'autoAnnounceEnabled',
      'autoAnnounceIntervalHours',
      'autoAnnounceUseSchedule',
      'autoAnnounceSchedule',
    ];
    const announceSettingsChanged = announceSettings.some((key) => key in filteredSettings);
    if (announceSettingsChanged) {
      callbacks.restartAnnounceScheduler?.(null);
    }

    if ('timerTriggers' in filteredSettings) {
      callbacks.restartTimerScheduler?.(null);
    }

    // Settings saves post every global key, so re-arm only on a real change.
    if ('scheduleTimezone' in filteredSettings
      && filteredSettings.scheduleTimezone !== (currentSettings.scheduleTimezone ?? '')) {
      callbacks.applyScheduleTimezone?.();
    }

    if ('geofenceTriggers' in filteredSettings) {
      callbacks.restartGeofenceEngine?.(null);
    }

    // Auto-delete-by-distance is per-source only (#3901). A global (null-source)
    // save persists the keys but drives no scheduler — every source owns its own
    // via its manager lifecycle + the per-source branch above.

    // Audit log with before/after values.
    await auditSettingsWrite(req, currentSettings, filteredSettings, null);

    // Reschedule security digest if any digest setting changed
    if (Object.keys(filteredSettings).some(k => k.startsWith('securityDigest'))) {
      securityDigestService.reschedule();
    }

    res.json({ success: true, settings: filteredSettings });
  } catch (error) {
    logger.error('Error saving settings:', error);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

// POST /settings/test-apprise — probe an Apprise API server URL (#3012).
// If `url` is supplied in the body, that URL is tested directly (so admins can
// validate a value before saving it). Otherwise the currently-saved global
// setting is used, falling back to the same precedence as the resolver
// (APPRISE_URL env / bundled http://localhost:8000).
export const MAX_APPRISE_PROBE_URL_LENGTH = 2048;

// Hostnames/IPs that resolve to cloud Instance Metadata Service endpoints.
// Even though this route is admin-only and never returns the upstream body,
// allowing `fetch()` at these hosts gives a stolen settings:write token a
// reliable SSRF primitive against AWS/GCP/Azure IMDS. Block them by name and
// by the 169.254.0.0/16 link-local range that backs the IPv4 IMDS.
const BLOCKED_APPRISE_PROBE_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.azure.com',
]);

function isBlockedAppriseProbeHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (BLOCKED_APPRISE_PROBE_HOSTNAMES.has(h)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

export interface AppriseProbeUrlValidation {
  ok: boolean;
  error?: string;
  probeUrl?: string;
}

export function validateAppriseProbeUrl(raw: string): AppriseProbeUrlValidation {
  if (raw.length === 0) return { ok: false, error: 'URL is required' };
  if (raw.length > MAX_APPRISE_PROBE_URL_LENGTH) return { ok: false, error: 'URL is too long' };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'URL must use http:// or https://' };
  }
  if (isBlockedAppriseProbeHost(parsed.hostname)) {
    return { ok: false, error: 'Host is not permitted' };
  }
  let pathEnd = parsed.pathname.length;
  while (pathEnd > 0 && parsed.pathname.charCodeAt(pathEnd - 1) === 47 /* '/' */) {
    pathEnd--;
  }
  const probeUrl = `${parsed.origin}${parsed.pathname.slice(0, pathEnd)}/health`;
  return { ok: true, probeUrl };
}

router.post('/test-apprise', requirePermission('settings', 'write'), async (req: Request, res: Response) => {
  try {
    const requestUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';

    const target = requestUrl.length > 0
      ? requestUrl
      : await resolveAppriseServerUrl(databaseService.settings, null);

    const validation = validateAppriseProbeUrl(target);
    if (!validation.ok || !validation.probeUrl) {
      return res.status(400).json({ ok: false, error: validation.error || 'Invalid URL', url: target });
    }
    const probeUrl = validation.probeUrl;
    // Route the probe through the SSRF guard (SSRF-04, issue #6079). The
    // hand-rolled denylist in validateAppriseProbeUrl only blocked the
    // dotted-decimal 169.254/16 form and two metadata hostnames — it missed the
    // IPv4-mapped IPv6 metadata form and every other link-local/multicast range.
    // allowLoopback keeps the bundled Apprise server on localhost:8000 testable;
    // non-strict keeps LAN/docker targets testable. A blocked target throws
    // SsrfBlockedError, handled in the catch as a 400.
    const start = Date.now();
    try {
      await assertSafeUrl(probeUrl, { strict: false, allowLoopback: true });
      const response = await fetch(probeUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });
      const latencyMs = Date.now() - start;

      if (!response.ok) {
        return res.json({
          ok: false,
          status: response.status,
          latencyMs,
          error: `Apprise server returned HTTP ${response.status}`,
          url: target,
        });
      }

      return res.json({
        ok: true,
        status: response.status,
        latencyMs,
        url: target,
      });
    } catch (error: any) {
      // A blocked target is a validation failure, not a probe result — return
      // 400 so we don't hand back a timing/status oracle for it (SSRF-04).
      if (error instanceof SsrfBlockedError) {
        return res.status(400).json({ ok: false, error: 'Host is not permitted', url: target });
      }
      const latencyMs = Date.now() - start;
      const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      const message = isTimeout
        ? 'Connection timed out after 5000ms'
        : (error?.message || String(error));
      return res.json({
        ok: false,
        latencyMs,
        error: message,
        url: target,
      });
    }
  } catch (error) {
    logger.error('Error testing Apprise connection:', error);
    res.status(500).json({ ok: false, error: 'Failed to test Apprise connection' });
  }
});

// DELETE /settings — reset to defaults
//
// Not tied to one source: it clears the global rows, which by the standing
// ruling (PER_SOURCE_NODE_DISPLAY_PHASE6_SPEC §11) anyone holding
// `settings:write` on some source may write. It also clears per-source rows,
// and those only for the sources the caller holds `settings:write` on (every
// source for an admin). It used to delete every source's rows for anyone.
//
// #6647: a non-admin resets only what a non-admin save could write. Global
// rows must be in VALID_SETTINGS_KEYS and not secret, admin-only or
// global-only (so VAPID keys, public-instance mode, backup schedule and
// migration markers survive); per-source rows keep their secret and
// admin-only keys.
const VALID_SETTINGS_KEY_SET = new Set<string>(VALID_SETTINGS_KEYS);
function nonAdminMayReset(bareKey: string, isSourceRow: boolean): boolean {
  if (isSecretSettingKey(bareKey) || ADMIN_ONLY_SETTINGS_KEYS.has(bareKey)) return false;
  if (isSourceRow) return true;
  return VALID_SETTINGS_KEY_SET.has(bareKey) && !GLOBAL_ONLY_SETTINGS_KEYS.has(bareKey);
}

router.delete('/', requirePermission('settings', 'write'), async (req: Request, res: Response) => {
  try {
    const currentSettings = await databaseService.settings.getAllSettings();

    const writable = await listPermittedSourceIds(req.user, 'settings', 'write');
    if (writable === 'all') {
      await databaseService.settings.deleteAllSettings();
      void meshwarsForwarder.refreshConfig();
    } else {
      await databaseService.settings.deleteGlobalAndSourceSettings(writable, nonAdminMayReset);
    }
    callbacks.setTracerouteInterval?.(0);
    // #6382: the reset removed the anti-spam settings, so the filter goes off.
    await reloadNodeNameSanitizer();
    // #5156: the reset removed the public-instance settings, so the mode goes off.
    await reloadPublicInstanceConfig();
    // #5245: the reset removed the stored default, so go back to Automatic.
    applyDefaultMeshtasticSource(
      sourceManagerRegistry,
      await databaseService.settings.getSetting(DEFAULT_MESHTASTIC_SOURCE_SETTING),
    );

    void databaseService.auditLogAsync(
      req.user!.id,
      'settings_reset',
      'settings',
      'All settings reset to defaults',
      req.ip || null,
      JSON.stringify(currentSettings),
      null
    );

    res.json({ success: true, message: 'Settings reset to defaults' });
  } catch (error) {
    logger.error('Error resetting settings:', error);
    res.status(500).json({ error: 'Failed to reset settings' });
  }
});

// ─── Extracted from server.ts (#3502 PR2) ─────────────────────────────────
// The following 17 handlers were `apiRouter.*('/settings/...')` inline in
// server.ts; moved verbatim (only the leading route registration rewritten
// from `apiRouter.<m>('/settings/...')` to `router.<m>('/...')`).

// The per-source automation routes below share one rule. The gate resolves
// the source once: the named `sourceId` (query or body), else the primary
// Meshtastic source. `settings:read`/`write` is checked on that source, and
// the handler reads and writes that source's rows and re-arms that source's
// own scheduler. They serve every source type: a source with no radio of its
// own keeps its settings and has no scheduler to re-arm.
const perSourceSettings = (action: 'read' | 'write') =>
  requireSourcePermission('settings', action, { whenOmitted: 'primary' });

router.post('/traceroute-interval', perSourceSettings('write'), async (req, res) => {
  try {
    const { intervalMinutes } = req.body;
    // 0 (off) or 3–60, the same set the Automation tab offers and the
    // scheduler accepts at startup (applyManagerSettings).
    const normalized = typeof intervalMinutes === 'number'
      ? normalizeTracerouteIntervalMinutes(intervalMinutes)
      : null;
    if (normalized === null || normalized !== intervalMinutes) {
      return fail(res, 400, 'INVALID_INTERVAL', 'Invalid interval. Must be 0 (disabled) or 3–60 minutes.');
    }

    // Save it for this source, the key applyManagerSettings reads at startup,
    // so the value survives a restart (same row POST /api/settings writes).
    const target = getSourceTarget(req);
    if (target.sourceId) {
      await databaseService.settings.setSourceSetting(target.sourceId, 'tracerouteIntervalMinutes', String(intervalMinutes));
    } else {
      await databaseService.settings.setSetting('tracerouteIntervalMinutes', String(intervalMinutes));
    }

    // Apply only to THIS source's own radio. A non-Meshtastic source has none;
    // re-arming the primary's scheduler would change its airtime (#5375).
    target.manager?.setTracerouteInterval(intervalMinutes);
    res.json({ success: true, intervalMinutes });
  } catch (error) {
    logger.error('Error setting traceroute interval:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to set traceroute interval');
  }
});

router.post('/remote-localstats-interval', perSourceSettings('write'), async (req, res) => {
  try {
    const { intervalMinutes } = req.body;
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 0 || intervalMinutes > 1440) {
      return fail(res, 400, 'INVALID_INTERVAL', 'Invalid interval. Must be a whole number between 0 and 1440 minutes (0 = disabled).');
    }
    // Save it for this source, the key applyManagerSettings reads at startup,
    // so the value survives a restart (same row POST /api/settings writes).
    const target = getSourceTarget(req);
    if (target.sourceId) {
      await databaseService.settings.setSourceSetting(target.sourceId, 'remoteLocalStatsIntervalMinutes', String(intervalMinutes));
    } else {
      await databaseService.settings.setSetting('remoteLocalStatsIntervalMinutes', String(intervalMinutes));
    }
    // Own radio only; never the primary's scheduler (#5375).
    target.manager?.setRemoteLocalStatsInterval(intervalMinutes);
    res.json({ success: true, intervalMinutes });
  } catch (error) {
    logger.error('Error setting remote LocalStats interval:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to set remote LocalStats interval');
  }
});

router.get('/traceroute-nodes', perSourceSettings('read'), async (req, res) => {
  try {
    const traceNodesSourceId = getSourceTarget(req).sourceId as string;
    const settings = await databaseService.getTracerouteFilterSettingsAsync(traceNodesSourceId);
    res.json(settings);
  } catch (error) {
    logger.error('Error fetching auto-traceroute node filter:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch auto-traceroute node filter');
  }
});

router.post('/traceroute-nodes', perSourceSettings('write'), async (req, res) => {
  try {
    const {
      enabled, nodeNums, nodeChannels, filterChannels, filterRoles, filterHwModels, filterNameRegex,
      filterNodesEnabled, filterChannelsEnabled, filterRolesEnabled, filterHwModelsEnabled, filterRegexEnabled,
      filterNodesMode, filterChannelsMode, filterRolesMode, filterHwModelsMode, filterRegexMode,
      expirationHours, sortByHops,
      filterLastHeardEnabled, filterLastHeardHours,
      filterHopsEnabled, filterHopsMin, filterHopsMax,
    } = req.body;

    // Validate input
    if (typeof enabled !== 'boolean') {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid enabled value. Must be a boolean.');
    }

    if (!Array.isArray(nodeNums)) {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid nodeNums value. Must be an array.');
    }

    // Validate all node numbers are valid integers
    for (const nodeNum of nodeNums) {
      if (!Number.isInteger(nodeNum) || nodeNum < 0) {
        return fail(res, 400, 'INVALID_REQUEST', 'All node numbers must be positive integers.');
      }
    }

    // Validate optional filter arrays
    const validateIntArray = (arr: unknown, name: string): number[] => {
      if (arr === undefined || arr === null) return [];
      if (!Array.isArray(arr)) {
        throw new Error(`Invalid ${name} value. Must be an array.`);
      }
      for (const item of arr) {
        if (!Number.isInteger(item) || item < 0) {
          throw new Error(`All ${name} values must be non-negative integers.`);
        }
      }
      return arr as number[];
    };

    let validatedChannels: number[];
    let validatedRoles: number[];
    let validatedHwModels: number[];
    try {
      validatedChannels = validateIntArray(filterChannels, 'filterChannels');
      validatedRoles = validateIntArray(filterRoles, 'filterRoles');
      validatedHwModels = validateIntArray(filterHwModels, 'filterHwModels');
    } catch (error) {
      return fail(res, 400, 'INVALID_REQUEST', (error as Error).message);
    }

    // Per-node channel overrides (#6954). Omitted: the stored ones are kept.
    if (nodeChannels !== undefined && (
      typeof nodeChannels !== 'object' || nodeChannels === null || Array.isArray(nodeChannels) ||
      !Object.keys(nodeChannels).every((nodeNum) => /^\d+$/.test(nodeNum)) ||
      !Object.values(nodeChannels).every(isValidChannelIndex)
    )) {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid nodeChannels value. Must map node numbers to channel slots 0-7.');
    }

    // Current stored settings — needed to decide whether the regex must be
    // hard-validated (see validateFilterNameRegexOnSave / #3934).
    const traceNodesPostSourceId = getSourceTarget(req).sourceId as string;
    const currentTraceSettings = await databaseService.getTracerouteFilterSettingsAsync(traceNodesPostSourceId);

    // Validate regex if provided — only hard-validate (RE2) when it will actually
    // be applied or the pattern changed, so a stored RE2-incompatible pattern
    // can't permanently brick the automation (#3934, mirrors #3806).
    let validatedRegex = '.*';
    if (filterNameRegex !== undefined && filterNameRegex !== null) {
      if (typeof filterNameRegex !== 'string') {
        return fail(res, 400, 'INVALID_REQUEST', 'Invalid filterNameRegex value. Must be a string.');
      }
      const regexWillBeApplied =
        enabled &&
        (filterRegexEnabled !== undefined ? filterRegexEnabled === true : currentTraceSettings.filterRegexEnabled);
      const regexResult = validateFilterNameRegexOnSave(filterNameRegex, {
        willBeApplied: regexWillBeApplied,
        storedRegex: currentTraceSettings.filterNameRegex,
      });
      if ('error' in regexResult) {
        return fail(res, 400, 'INVALID_REQUEST', regexResult.error);
      }
      validatedRegex = regexResult.regex;
    }

    // Validate individual filter enabled flags (optional booleans, default to true)
    const validateOptionalBoolean = (value: unknown, name: string): boolean | undefined => {
      if (value === undefined) return undefined;
      if (typeof value !== 'boolean') {
        throw new Error(`Invalid ${name} value. Must be a boolean.`);
      }
      return value;
    };

    let validatedFilterNodesEnabled: boolean | undefined;
    let validatedFilterChannelsEnabled: boolean | undefined;
    let validatedFilterRolesEnabled: boolean | undefined;
    let validatedFilterHwModelsEnabled: boolean | undefined;
    let validatedFilterRegexEnabled: boolean | undefined;
    let validatedSortByHops: boolean | undefined;
    try {
      validatedFilterNodesEnabled = validateOptionalBoolean(filterNodesEnabled, 'filterNodesEnabled');
      validatedFilterChannelsEnabled = validateOptionalBoolean(filterChannelsEnabled, 'filterChannelsEnabled');
      validatedFilterRolesEnabled = validateOptionalBoolean(filterRolesEnabled, 'filterRolesEnabled');
      validatedFilterHwModelsEnabled = validateOptionalBoolean(filterHwModelsEnabled, 'filterHwModelsEnabled');
      validatedFilterRegexEnabled = validateOptionalBoolean(filterRegexEnabled, 'filterRegexEnabled');
      validatedSortByHops = validateOptionalBoolean(sortByHops, 'sortByHops');
    } catch (error) {
      return fail(res, 400, 'INVALID_REQUEST', (error as Error).message);
    }

    // Validate the per-filter combine modes (#5230). Rejected rather than
    // silently coerced: a typo'd mode that quietly became 'or' would widen the
    // selection — more airtime, not less — which is the opposite of what a user
    // reaching for 'and' is asking for.
    const validateOptionalMode = (value: unknown, name: string): 'or' | 'and' | undefined => {
      if (value === undefined || value === null) return undefined;
      if (value !== 'or' && value !== 'and') {
        throw new Error(`Invalid ${name} value. Must be "or" or "and".`);
      }
      return value;
    };

    let validatedFilterNodesMode: 'or' | 'and' | undefined;
    let validatedFilterChannelsMode: 'or' | 'and' | undefined;
    let validatedFilterRolesMode: 'or' | 'and' | undefined;
    let validatedFilterHwModelsMode: 'or' | 'and' | undefined;
    let validatedFilterRegexMode: 'or' | 'and' | undefined;
    try {
      validatedFilterNodesMode = validateOptionalMode(filterNodesMode, 'filterNodesMode');
      validatedFilterChannelsMode = validateOptionalMode(filterChannelsMode, 'filterChannelsMode');
      validatedFilterRolesMode = validateOptionalMode(filterRolesMode, 'filterRolesMode');
      validatedFilterHwModelsMode = validateOptionalMode(filterHwModelsMode, 'filterHwModelsMode');
      validatedFilterRegexMode = validateOptionalMode(filterRegexMode, 'filterRegexMode');
    } catch (error) {
      return fail(res, 400, 'INVALID_REQUEST', (error as Error).message);
    }

    // Validate expirationHours (optional, must be an integer between 0 and 168; 0 = always retraceroute)
    let validatedExpirationHours: number | undefined;
    if (expirationHours !== undefined) {
      if (!Number.isInteger(expirationHours) || expirationHours < 0 || expirationHours > 168) {
        return fail(res, 400, 'INVALID_REQUEST', 'Invalid expirationHours value. Must be an integer between 0 and 168.');
      }
      validatedExpirationHours = expirationHours;
    }

    // Validate filterLastHeardEnabled (optional boolean)
    let validatedFilterLastHeardEnabled: boolean | undefined;
    try {
      validatedFilterLastHeardEnabled = validateOptionalBoolean(filterLastHeardEnabled, 'filterLastHeardEnabled');
    } catch (error) {
      return fail(res, 400, 'INVALID_REQUEST', (error as Error).message);
    }

    // Validate filterLastHeardHours (optional, must be integer >= 1)
    let validatedFilterLastHeardHours: number | undefined;
    if (filterLastHeardHours !== undefined) {
      if (!Number.isInteger(filterLastHeardHours) || filterLastHeardHours < 1) {
        return fail(res, 400, 'INVALID_REQUEST', 'Invalid filterLastHeardHours value. Must be an integer >= 1.');
      }
      validatedFilterLastHeardHours = filterLastHeardHours;
    }

    // Validate filterHopsEnabled (optional boolean)
    let validatedFilterHopsEnabled: boolean | undefined;
    try {
      validatedFilterHopsEnabled = validateOptionalBoolean(filterHopsEnabled, 'filterHopsEnabled');
    } catch (error) {
      return fail(res, 400, 'INVALID_REQUEST', (error as Error).message);
    }

    // Validate filterHopsMin/Max (optional, must be integers >= 0, min <= max)
    let validatedFilterHopsMin: number | undefined;
    let validatedFilterHopsMax: number | undefined;
    if (filterHopsMin !== undefined) {
      if (!Number.isInteger(filterHopsMin) || filterHopsMin < 0) {
        return fail(res, 400, 'INVALID_REQUEST', 'Invalid filterHopsMin value. Must be a non-negative integer.');
      }
      validatedFilterHopsMin = filterHopsMin;
    }
    if (filterHopsMax !== undefined) {
      if (!Number.isInteger(filterHopsMax) || filterHopsMax < 0) {
        return fail(res, 400, 'INVALID_REQUEST', 'Invalid filterHopsMax value. Must be a non-negative integer.');
      }
      validatedFilterHopsMax = filterHopsMax;
    }
    if (validatedFilterHopsMin !== undefined && validatedFilterHopsMax !== undefined && validatedFilterHopsMin > validatedFilterHopsMax) {
      return fail(res, 400, 'INVALID_REQUEST', 'filterHopsMin cannot be greater than filterHopsMax.');
    }

    // Update all settings (scoped to source when provided; sourceId resolved above)
    await databaseService.setTracerouteFilterSettingsAsync({
      enabled,
      nodeNums,
      nodeChannels,
      filterChannels: validatedChannels,
      filterRoles: validatedRoles,
      filterHwModels: validatedHwModels,
      filterNameRegex: validatedRegex,
      filterNodesEnabled: validatedFilterNodesEnabled,
      filterChannelsEnabled: validatedFilterChannelsEnabled,
      filterRolesEnabled: validatedFilterRolesEnabled,
      filterHwModelsEnabled: validatedFilterHwModelsEnabled,
      filterRegexEnabled: validatedFilterRegexEnabled,
      filterNodesMode: validatedFilterNodesMode,
      filterChannelsMode: validatedFilterChannelsMode,
      filterRolesMode: validatedFilterRolesMode,
      filterHwModelsMode: validatedFilterHwModelsMode,
      filterRegexMode: validatedFilterRegexMode,
      expirationHours: validatedExpirationHours,
      sortByHops: validatedSortByHops,
      filterLastHeardEnabled: validatedFilterLastHeardEnabled,
      filterLastHeardHours: validatedFilterLastHeardHours,
      filterHopsEnabled: validatedFilterHopsEnabled,
      filterHopsMin: validatedFilterHopsMin,
      filterHopsMax: validatedFilterHopsMax,
    }, traceNodesPostSourceId);

    // Get the updated settings to return (includes resolved default values)
    const updatedSettings = await databaseService.getTracerouteFilterSettingsAsync(traceNodesPostSourceId);

    res.json({
      success: true,
      ...updatedSettings,
    });
  } catch (error) {
    logger.error('Error updating auto-traceroute node filter:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to update auto-traceroute node filter');
  }
});

router.get('/remote-localstats-nodes', perSourceSettings('read'), async (req, res) => {
  try {
    const sourceId = getSourceTarget(req).sourceId as string;
    const settings = await databaseService.getRemoteLocalStatsFilterSettingsAsync(sourceId);
    res.json(settings);
  } catch (error) {
    logger.error('Error fetching remote LocalStats node filter:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch remote LocalStats node filter');
  }
});

// Explicit sourceId only, as before: 400 MISSING_SOURCE_ID without one.
router.post('/remote-localstats-nodes', requireSourcePermission('settings', 'write', { whenOmitted: 'required' }), async (req, res) => {
  try {
    const {
      enabled, nodeNums, filterRoles, filterNameRegex,
      filterNodesEnabled, filterRolesEnabled, filterFavoriteEnabled, filterRegexEnabled,
      filterLastHeardEnabled, filterLastHeardHours,
    } = req.body;

    if (typeof enabled !== 'boolean') {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid enabled value. Must be a boolean.');
    }
    if (!Array.isArray(nodeNums)) {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid nodeNums value. Must be an array.');
    }
    for (const nodeNum of nodeNums) {
      if (!Number.isInteger(nodeNum) || nodeNum < 0) {
        return fail(res, 400, 'INVALID_REQUEST', 'All node numbers must be positive integers.');
      }
    }

    const validateIntArray = (arr: unknown, name: string): number[] => {
      if (arr === undefined || arr === null) return [];
      if (!Array.isArray(arr)) {
        throw new Error(`Invalid ${name} value. Must be an array.`);
      }
      for (const item of arr) {
        if (!Number.isInteger(item) || item < 0) {
          throw new Error(`All ${name} values must be non-negative integers.`);
        }
      }
      return arr as number[];
    };

    let validatedRoles: number[];
    try {
      validatedRoles = validateIntArray(filterRoles, 'filterRoles');
    } catch (error) {
      return fail(res, 400, 'INVALID_REQUEST', (error as Error).message);
    }

    // sourceId is required here (the gate refuses a request without one).
    const sourceId = getSourceTarget(req).sourceId as string;
    const currentRemoteSettings = await databaseService.getRemoteLocalStatsFilterSettingsAsync(sourceId);

    // Validate regex — only hard-validate (RE2) when it will actually be applied
    // or the pattern changed, so a stored RE2-incompatible pattern can't
    // permanently brick the automation (#3934, mirrors #3806).
    let validatedRegex = '.*';
    if (filterNameRegex !== undefined && filterNameRegex !== null) {
      if (typeof filterNameRegex !== 'string') {
        return fail(res, 400, 'INVALID_REQUEST', 'Invalid filterNameRegex value. Must be a string.');
      }
      const regexWillBeApplied =
        enabled &&
        (filterRegexEnabled !== undefined ? filterRegexEnabled === true : currentRemoteSettings.filterRegexEnabled);
      const regexResult = validateFilterNameRegexOnSave(filterNameRegex, {
        willBeApplied: regexWillBeApplied,
        storedRegex: currentRemoteSettings.filterNameRegex,
      });
      if ('error' in regexResult) {
        return fail(res, 400, 'INVALID_REQUEST', regexResult.error);
      }
      validatedRegex = regexResult.regex;
    }

    const validateOptionalBoolean = (value: unknown, name: string): boolean | undefined => {
      if (value === undefined) return undefined;
      if (typeof value !== 'boolean') {
        throw new Error(`Invalid ${name} value. Must be a boolean.`);
      }
      return value;
    };

    let validatedFilterNodesEnabled: boolean | undefined;
    let validatedFilterRolesEnabled: boolean | undefined;
    let validatedFilterFavoriteEnabled: boolean | undefined;
    let validatedFilterRegexEnabled: boolean | undefined;
    let validatedFilterLastHeardEnabled: boolean | undefined;
    try {
      validatedFilterNodesEnabled = validateOptionalBoolean(filterNodesEnabled, 'filterNodesEnabled');
      validatedFilterRolesEnabled = validateOptionalBoolean(filterRolesEnabled, 'filterRolesEnabled');
      validatedFilterFavoriteEnabled = validateOptionalBoolean(filterFavoriteEnabled, 'filterFavoriteEnabled');
      validatedFilterRegexEnabled = validateOptionalBoolean(filterRegexEnabled, 'filterRegexEnabled');
      validatedFilterLastHeardEnabled = validateOptionalBoolean(filterLastHeardEnabled, 'filterLastHeardEnabled');
    } catch (error) {
      return fail(res, 400, 'INVALID_REQUEST', (error as Error).message);
    }

    let validatedFilterLastHeardHours: number | undefined;
    if (filterLastHeardHours !== undefined) {
      if (!Number.isInteger(filterLastHeardHours) || filterLastHeardHours < 1) {
        return fail(res, 400, 'INVALID_REQUEST', 'Invalid filterLastHeardHours value. Must be an integer >= 1.');
      }
      validatedFilterLastHeardHours = filterLastHeardHours;
    }

    await databaseService.setRemoteLocalStatsFilterSettingsAsync({
      enabled,
      nodeNums,
      filterRoles: validatedRoles,
      filterNameRegex: validatedRegex,
      filterNodesEnabled: validatedFilterNodesEnabled,
      filterRolesEnabled: validatedFilterRolesEnabled,
      filterFavoriteEnabled: validatedFilterFavoriteEnabled,
      filterRegexEnabled: validatedFilterRegexEnabled,
      filterLastHeardEnabled: validatedFilterLastHeardEnabled,
      filterLastHeardHours: validatedFilterLastHeardHours,
    }, sourceId);

    const updatedSettings = await databaseService.getRemoteLocalStatsFilterSettingsAsync(sourceId);
    res.json({ success: true, ...updatedSettings });
  } catch (error) {
    logger.error('Error updating remote LocalStats node filter:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to update remote LocalStats node filter');
  }
});

// The three log routes and the two bulk actions below share the other rule.
// With a `sourceId`, the permission is checked on it and only its rows are
// read or changed. With none they cover several sources: every source for an
// admin (unchanged), and for anyone else only the sources they hold the
// permission on. A source the caller lacks it on is never read or changed.
const acrossSources = (action: 'read' | 'write') =>
  requireSourcePermission('settings', action, { whenOmitted: 'permitted' });

router.get('/traceroute-log', acrossSources('read'), async (req, res) => {
  try {
    const { sourceId: traceLogSourceId, sourceIds } = getSourceTarget(req);
    const log = sourceIds === 'all'
      ? await databaseService.getAutoTracerouteLogAsync(10, traceLogSourceId ?? undefined)
      : await readNewestAcrossSources(
          sourceIds,
          (id, limit) => databaseService.getAutoTracerouteLogAsync(limit, id),
          (row) => row.timestamp,
          10,
        );
    res.json({
      success: true,
      log,
    });
  } catch (error) {
    logger.error('Error fetching auto-traceroute log:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch auto-traceroute log');
  }
});

// Auto Traceroute send counters and daily cap for one source (#4959).
router.get('/traceroute-stats', perSourceSettings('read'), async (req, res) => {
  try {
    ok(res, await databaseService.getAutoTracerouteStatsAsync(getSourceTarget(req).sourceId as string));
  } catch (error) {
    logger.error('Error fetching auto-traceroute stats:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch auto-traceroute stats');
  }
});

router.get('/time-sync-nodes', perSourceSettings('read'), async (req, res) => {
  try {
    const sourceId = getSourceTarget(req).sourceId as string;
    const settings = await databaseService.getTimeSyncFilterSettingsAsync(sourceId);
    res.json(settings);
  } catch (error) {
    logger.error('Error fetching auto time sync settings:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch auto time sync settings');
  }
});

router.post('/time-sync-nodes', perSourceSettings('write'), async (req, res) => {
  try {
    const { enabled, nodeNums, filterEnabled, expirationHours, intervalMinutes } = req.body;
    const { sourceId: resolvedSourceId, manager: timeSyncManager } = getSourceTarget(req);
    const sourceId = resolvedSourceId as string;

    // Validate input
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid enabled value. Must be a boolean.');
    }

    if (nodeNums !== undefined && !Array.isArray(nodeNums)) {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid nodeNums value. Must be an array.');
    }

    // Validate all node numbers are valid integers
    if (nodeNums) {
      for (const nodeNum of nodeNums) {
        if (!Number.isInteger(nodeNum) || nodeNum < 0) {
          return fail(res, 400, 'INVALID_REQUEST', 'All node numbers must be positive integers.');
        }
      }
    }

    if (filterEnabled !== undefined && typeof filterEnabled !== 'boolean') {
      return fail(res, 400, 'INVALID_REQUEST', 'Invalid filterEnabled value. Must be a boolean.');
    }

    if (expirationHours !== undefined) {
      const hours = Number(expirationHours);
      if (!Number.isInteger(hours) || hours < 1 || hours > 24) {
        return fail(res, 400, 'INVALID_REQUEST', 'Expiration hours must be an integer between 1 and 24.');
      }
    }

    if (intervalMinutes !== undefined) {
      const minutes = Number(intervalMinutes);
      if (!Number.isInteger(minutes) || (minutes !== 0 && (minutes < 15 || minutes > 1440))) {
        return fail(res, 400, 'INVALID_REQUEST', 'Interval must be 0 (disabled) or between 15 and 1440 minutes.');
      }
    }

    // Update settings
    await databaseService.setTimeSyncFilterSettingsAsync({
      enabled,
      nodeNums,
      filterEnabled,
      expirationHours: expirationHours !== undefined ? Number(expirationHours) : undefined,
      intervalMinutes: intervalMinutes !== undefined ? Number(intervalMinutes) : undefined,
    }, sourceId);

    // Read back the saved values (per-source with global fallback), so a
    // request that sends only one of enabled / intervalMinutes uses the
    // stored value for the other. A missing `enabled` used to read as false
    // and turned Time Sync off on an interval-only save.
    const updatedSettings = await databaseService.getTimeSyncFilterSettingsAsync(sourceId);

    // Own radio only; a non-Meshtastic source never re-arms the primary's
    // time-sync scheduler (#5375).
    if (timeSyncManager && (enabled !== undefined || intervalMinutes !== undefined)) {
      timeSyncManager.setTimeSyncInterval(updatedSettings.enabled ? updatedSettings.intervalMinutes : 0);
    }

    res.json({
      success: true,
      ...updatedSettings,
    });
  } catch (error) {
    logger.error('Error updating auto time sync settings:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to update auto time sync settings');
  }
});

router.get('/auto-ping', perSourceSettings('read'), async (req, res) => {
  try {
    // Sessions come from THIS source's own radio; a source with none (MQTT
    // broker/bridge, disconnected TCP) has no sessions, not the primary's (#5375).
    const { sourceId: autoPingSourceId, manager: autoPingManager } = getSourceTarget(req);
    // Per-source settings layered on top of globals (source override wins)
    const sourceOverrides = autoPingSourceId
      ? await databaseService.settings.getSourceSettings(autoPingSourceId)
      : {};
    const readSetting = async (key: string): Promise<string | null> => {
      if (key in sourceOverrides) return sourceOverrides[key];
      return await databaseService.settings.getSetting(key);
    };
    const settings = await readAutoPingSettings(readSetting);
    const sessions = autoPingManager ? await autoPingManager.getAutoPingSessions() : [];
    res.json({ settings, sessions });
  } catch (error) {
    logger.error('Error fetching auto-ping settings:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch auto-ping settings');
  }
});

router.post('/auto-ping', perSourceSettings('write'), async (req, res) => {
  try {
    const autoPingSourceId = getSourceTarget(req).sourceId;
    // Validate every field before writing any (ranges shared with the
    // MeshCore route, #5953).
    const parsed = parseAutoPingSettingsUpdate(req.body);
    if (!parsed.ok) {
      return fail(res, 400, parsed.code, parsed.message);
    }
    const writeSetting = async (key: string, value: string) => {
      if (autoPingSourceId) {
        await databaseService.settings.setSourceSetting(autoPingSourceId, key, value);
      } else {
        await databaseService.settings.setSetting(key, value);
      }
    };
    const sourceOverrides = autoPingSourceId
      ? await databaseService.settings.getSourceSettings(autoPingSourceId)
      : {};
    const readSetting = async (key: string): Promise<string | null> => {
      if (key in sourceOverrides) return sourceOverrides[key];
      return await databaseService.settings.getSetting(key);
    };

    for (const [key, value] of parsed.updates) {
      await writeSetting(key, value);
      sourceOverrides[key] = value;
    }

    const settings = await readAutoPingSettings(readSetting);

    res.json({ success: true, settings });
  } catch (error) {
    logger.error('Error updating auto-ping settings:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to update auto-ping settings');
  }
});

router.get('/key-repair-log', acrossSources('read'), async (req, res) => {
  try {
    const { sourceId: krSourceId, sourceIds } = getSourceTarget(req);
    const log = sourceIds === 'all'
      ? await databaseService.getKeyRepairLogAsync(50, krSourceId ?? undefined)
      : await readNewestAcrossSources(
          sourceIds,
          (id, limit) => databaseService.getKeyRepairLogAsync(limit, id),
          (row) => row.timestamp,
          50,
        );
    res.json({
      success: true,
      log,
    });
  } catch (error) {
    logger.error('Error fetching auto key repair log:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch auto key repair log');
  }
});

router.get('/distance-delete/log', acrossSources('read'), async (req, res) => {
  try {
    const { sourceId: distLogSourceId, sourceIds } = getSourceTarget(req);
    const entries = sourceIds === 'all'
      ? await databaseService.distanceDeleteLog.getDistanceDeleteLog(10, distLogSourceId ?? undefined)
      : await readNewestAcrossSources(
          sourceIds,
          (id, limit) => databaseService.distanceDeleteLog.getDistanceDeleteLog(limit, id),
          (row) => Number(row.timestamp),
          10,
        );
    res.json(entries);
  } catch (error) {
    logger.error('Error fetching distance-delete log:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch log');
  }
});

// Deletes or ignores nodes. One source when named. With none: an admin runs
// the unscoped cycle as before; anyone else runs one cycle per source they
// hold `settings:write` on, each with that source's own settings.
router.post('/distance-delete/run-now', acrossSources('write'), async (req, res) => {
  try {
    const { sourceId: distDelSourceId, sourceIds } = getSourceTarget(req);
    if (sourceIds === 'all') {
      res.json(await autoDeleteByDistanceService.runNow(distDelSourceId ?? undefined));
      return;
    }
    let deletedCount = 0;
    for (const id of sourceIds) {
      deletedCount += (await autoDeleteByDistanceService.runNow(id)).deletedCount;
    }
    res.json({ deletedCount });
  } catch (error) {
    logger.error('Error running distance-delete:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to run distance delete');
  }
});

// GET /settings/default-meshtastic-source (#5245) — what a source-less request
// resolves to right now, so the Settings page can show what "Automatic" picked
// and whether the chosen default is in effect. Admin only, like the setting.
//   mode 'automatic'  — no default set; effective = first TCP source started
//   mode 'configured' — the chosen default is registered and in effect
//   mode 'fallback'   — a default is set but not running (disabled, deleted,
//                       not connected at boot); effective = the automatic pick
router.get('/default-meshtastic-source', requireAdmin(), async (_req, res) => {
  try {
    const stored = await databaseService.settings.getSetting(DEFAULT_MESHTASTIC_SOURCE_SETTING);
    const configuredSourceId = stored && stored.trim() ? stored.trim() : null;
    const effectiveSourceId = getPrimaryMeshtasticManager(sourceManagerRegistry)?.sourceId ?? null;
    const effective = effectiveSourceId ? await databaseService.sources.getSource(effectiveSourceId) : null;
    const mode = !configuredSourceId
      ? 'automatic'
      : effectiveSourceId === configuredSourceId ? 'configured' : 'fallback';
    return ok(res, {
      configuredSourceId,
      effectiveSourceId,
      effectiveSourceName: effective?.name ?? null,
      mode,
    });
  } catch (error) {
    logger.error('Error resolving default Meshtastic source:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Failed to resolve the default Meshtastic source');
  }
});

router.get('/position-estimation/status', requirePermission('settings', 'read'), async (_req, res) => {
  try {
    const status = await positionEstimationScheduler.getStatus();
    res.json(status);
  } catch (error) {
    logger.error('Error fetching position estimation status:', error);
    res.status(500).json({ error: 'Failed to fetch position estimation status' });
  }
});

// Recomputes the global estimated_positions table from every source's
// observations. Admin only: `settings:write` on one source is not a grant
// over the others.
router.post('/position-estimation/run-now', requireAdmin(), async (req, res) => {
  try {
    const result = await positionEstimationScheduler.runNow();
    void databaseService.auditLogAsync(
      req.user!.id,
      'position_estimation_run',
      'settings',
      `Ran position estimation: ${result.estimatedNodeCount} node(s) estimated`,
      req.ip || null,
      null,
      JSON.stringify(result)
    );
    res.json(result);
  } catch (error) {
    logger.error('Error running position estimation:', error);
    const message = error instanceof Error && /in progress/.test(error.message)
      ? 'Position estimation already in progress'
      : 'Failed to run position estimation';
    res.status(message.includes('in progress') ? 409 : 500).json({ error: message });
  }
});

/**
 * MeshWars forwarder status. Settings save through POST /api/settings; this
 * reports what was last sent, never the API key. Admin only, like the
 * settings themselves: it names the source whose position is being sent.
 */
router.get('/meshwars/status', requireAdmin(), async (_req, res) => {
  try {
    return ok(res, await meshwarsForwarder.getStatus());
  } catch (error) {
    logger.error('Error fetching MeshWars status:', error);
    return fail(res, 500, 'MESHWARS_STATUS_FAILED', 'Failed to fetch MeshWars status');
  }
});

/**
 * Auto-Enrichment (#5287): scheduled NodeInfo Enrichment "Fix All".
 * Settings themselves save through POST /api/settings; these report status
 * and trigger a run outside the schedule.
 */
router.get('/auto-enrichment/status', requirePermission('settings', 'read'), async (_req, res) => {
  try {
    return ok(res, await autoEnrichmentScheduler.getStatus());
  } catch (error) {
    logger.error('Error fetching auto-enrichment status:', error);
    return fail(res, 500, 'AUTO_ENRICHMENT_STATUS_FAILED', 'Failed to fetch auto-enrichment status');
  }
});

/**
 * Run now. Resolves after the database pass; any NodeInfo pushes follow in the
 * background under the same per-run cap and spacing as a scheduled run.
 * Counts as a run, so it also resets the schedule's clock.
 * Admin only: the run copies NodeInfo between every pair of sources and may
 * push to their radios, so `settings:write` on one source does not cover it.
 */
router.post('/auto-enrichment/run-now', requireAdmin(), async (req, res) => {
  try {
    const summary = await autoEnrichmentScheduler.runNow('manual');
    void databaseService.auditLogAsync(
      req.user!.id,
      'auto_enrichment_run',
      'settings',
      `Ran auto-enrichment: ${summary.nodesFilled} node(s) filled, ${summary.pushesPending} push(es) queued`,
      req.ip || null,
      null,
      JSON.stringify(summary),
    );
    return ok(res, summary);
  } catch (error) {
    if (error instanceof AutoEnrichmentInProgressError) {
      return fail(res, 409, 'AUTO_ENRICHMENT_IN_PROGRESS', 'Auto-enrichment is already running');
    }
    logger.error('Error running auto-enrichment:', error);
    return fail(res, 500, 'AUTO_ENRICHMENT_RUN_FAILED', 'Failed to run auto-enrichment');
  }
});

router.post('/mark-all-welcomed', acrossSources('write'), async (req, res) => {
  try {
    const { sourceId, sourceIds } = getSourceTarget(req);
    let count = 0;
    if (sourceIds === 'all') {
      count = await databaseService.markAllNodesAsWelcomedAsync(sourceId);
    } else {
      for (const id of sourceIds) {
        count += await databaseService.markAllNodesAsWelcomedAsync(id);
      }
    }
    logger.debug(`👋 Manually marked ${count} nodes as welcomed via API${sourceId ? ` (source=${sourceId})` : ''}`);

    // Audit log
    void databaseService.auditLogAsync(
      req.user!.id,
      'mark_all_welcomed',
      'nodes',
      `Marked ${count} nodes as welcomed${sourceId ? ` for source ${sourceId}` : ''}`,
      req.ip || null,
      null,
      JSON.stringify({ count, sourceId })
    );

    res.json({ success: true, count, message: `Marked ${count} nodes as welcomed` });
  } catch (error) {
    logger.error('Error marking all nodes as welcomed:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to mark nodes as welcomed');
  }
});

export default router;
