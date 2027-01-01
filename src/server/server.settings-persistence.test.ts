/**
 * Settings Persistence Tests
 *
 * Verifies that EVERY setting in VALID_SETTINGS_KEYS can be saved via
 * POST /api/settings and read back via GET /api/settings. Both the server
 * and this test import from the same shared constant
 * (src/server/constants/settings.ts).
 *
 * The test also reads the frontend source files (SettingsTab.tsx and
 * SettingsContext.tsx) and regex-extracts which keys they actually
 * reference. This catches desyncs automatically — if a developer adds a
 * setting to the frontend but forgets the server allowlist, this test
 * fails without anyone needing to update a hardcoded list.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import express, { Express } from 'express';
import session from 'express-session';
import request from 'supertest';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { VALID_SETTINGS_KEYS, GLOBAL_ONLY_SETTINGS_KEYS, SECRET_SETTINGS_KEYS, isSecretSettingKey } from './constants/settings.js';
import {
  TRANSLATION_PROVIDER_DESCRIPTORS,
  TRANSLATION_PROVIDER_SETTING_KEYS,
  type TranslationProviderDescriptor,
} from '../types/translationProviders.js';
import { NODE_DISPLAY_SETTING_KEYS, SETTINGS_TAB_PER_SOURCE_KEYS } from '../constants/nodeDisplayDefaults.js';

// ─── Database mock ────────────────────────────────────────────────────────
// In-memory store that mimics setSetting / getAllSettings round-trip
const settingsStore: Record<string, string> = {};

vi.mock('../services/database.js', () => ({
  default: {
    drizzleDbType: 'sqlite',
    waitForReady: vi.fn(async () => {}),
    settings: {
      getAllSettings: vi.fn(async () => ({ ...settingsStore })),
      setSettings: vi.fn(async (settings: Record<string, string>) => {
        Object.assign(settingsStore, settings);
      }),
      setSetting: vi.fn(async (key: string, value: string) => {
        settingsStore[key] = value;
      }),
      getSetting: vi.fn(async (key: string) => settingsStore[key] ?? null),
      deleteAllSettings: vi.fn(async () => {
        Object.keys(settingsStore).forEach((k) => delete settingsStore[k]);
      }),
    },
    handleAutoWelcomeEnabled: vi.fn(() => 0),
    // defaultMeshtasticSourceId (#5245) is checked against the sources table:
    // any id reads as a Meshtastic TCP source here.
    sources: {
      getSource: vi.fn(async (id: string) => ({ id, name: id, type: 'meshtastic_tcp', enabled: true })),
    },
    sourcePkiKeys: {
      deleteAll: vi.fn(async () => 0),
    },
    auditLogAsync: vi.fn(),
    // Async methods required by authMiddleware
    findUserByIdAsync: vi.fn(),
    findUserByUsernameAsync: vi.fn(),
    checkPermissionAsync: vi.fn(),
    getUserPermissionSetAsync: vi.fn(),
  },
}));

// Must import AFTER the mock is set up
import databaseService from '../services/database.js';

const mockDb = databaseService as unknown as {
  settings: {
    getAllSettings: ReturnType<typeof vi.fn>;
    setSettings: ReturnType<typeof vi.fn>;
    setSetting: ReturnType<typeof vi.fn>;
    getSetting: ReturnType<typeof vi.fn>;
    deleteAllSettings: ReturnType<typeof vi.fn>;
  };
  auditLogAsync: ReturnType<typeof vi.fn>;
  findUserByIdAsync: ReturnType<typeof vi.fn>;
  findUserByUsernameAsync: ReturnType<typeof vi.fn>;
  checkPermissionAsync: ReturnType<typeof vi.fn>;
  getUserPermissionSetAsync: ReturnType<typeof vi.fn>;
};

// ─── Helpers ──────────────────────────────────────────────────────────────

const adminUser = {
  id: 1,
  username: 'admin',
  isActive: true,
  isAdmin: true,
};

// Import the REAL settings router — this is what server.ts mounts
import settingsRoutes from './routes/settingsRoutes.js';

/** Build an Express app that mounts the real settings routes */
async function createApp(): Promise<Express> {
  const app = express();
  app.use(express.json());
  app.use(
    session({
      secret: 'test-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { secure: false },
    })
  );

  // Inject authenticated admin session + req.user (needed by the real handler)
  app.use((req, _res, next) => {
    req.session.userId = adminUser.id;
    req.session.username = adminUser.username;
    (req as any).user = adminUser;
    next();
  });

  // Mount the real settings router at /api/settings
  app.use('/api/settings', settingsRoutes);

  return app;
}

// ─── The canonical list of ALL valid settings ─────────────────────────────
// Imported from the shared constant — single source of truth for server.ts
// and this test file.
const ALL_VALID_KEYS: readonly string[] = VALID_SETTINGS_KEYS;

/**
 * Generate a valid test value for a given settings key.
 *
 * The real POST handler validates certain keys (regex patterns, channel
 * indices, JSON triggers, numeric ranges, etc.), so we need values that
 * pass validation rather than naive `test-value-${key}` strings.
 */
function validTestValue(key: string, suffix = ''): string {
  // Keys with specific validation requirements
  const VALID_VALUES: Record<string, string> = {
    autoAckRegex: 'hello',
    autoAckChannels: '0,1',
    autoAckIgnoredNodes: '!b29fa8d4,!a1b2c3d4',
    autoAckMaxResponses: '3',
    hopEmojiZeroHop: '0️⃣',
    hopEmojiMqtt: '🌐',
    maxNodeAgeHours: '24',
    maxInfraNodeAgeHours: '168',
    securityDeadNodeDays: '14',
    txTargetMaxAgeHoursWhenUnlimited: '48',
    nodeDetailsMaxAgeHours: '72',
    tracerouteEventDrivenEnabled: 'true',
    tracerouteEventDrivenCooldownHours: '6',
    // Clamped to 0-480 server-side (#4959)
    tracerouteDailyCap: '96',
    // A slot, else stored as 'auto' (#6954)
    tracerouteChannel: '2',
    inactiveNodeThresholdHours: '24',
    inactiveNodeCheckIntervalMinutes: '60',
    inactiveNodeCooldownHours: '24',
    lowBatteryCheckIntervalMinutes: '60',
    lowBatteryCooldownHours: '24',
    automationAirtimeCutoffThreshold: '30',
    automationAirtimeCutoffSource: 'neighbors',
    automationAirtimeCutoffNeighborMaxHops: '1',
    automationAirtimeCutoffNeighborMode: 'auto',
    automationAirtimeCutoffNeighborSampleCount: '4',
    automationAirtimeCutoffNeighborNodes: '[1,2,3]',
    autoResponderTriggers: JSON.stringify([
      { id: '1', trigger: 'test', responseType: 'text', response: 'hi' },
    ]),
    timerTriggers: JSON.stringify([
      {
        id: '1',
        name: 'test',
        cronExpression: '0 * * * *',
        responseType: 'text',
        response: 'hi',
        enabled: true,
      },
    ]),
    geofenceTriggers: JSON.stringify([
      {
        id: '1',
        name: 'test',
        shape: { type: 'circle', center: { lat: 40, lng: -74 }, radiusKm: 1 },
        event: 'entry',
        responseType: 'text',
        response: 'entered',
        channel: 0,
        enabled: true,
      },
    ]),
    customTilesets: JSON.stringify([]),
    telemetryFavorites: JSON.stringify(['temperature']),
    telemetryCustomOrder: JSON.stringify(['temperature', 'humidity']),
    dashboardWidgets: JSON.stringify([]),
    dashboardChartYRange: JSON.stringify({ '!abcd1234-voltage': { min: 3, max: 4.2 } }),
    walkaboutSnrBands: '-2,-8,-15',
    autoAnnounceSchedule: JSON.stringify({ start: '08:00', end: '18:00' }),
    autoAnnounceNodeInfoChannels: '0',
    autoDeleteByDistanceIntervalHours: '24',
    autoDeleteByDistanceThresholdKm: '100',
    autoDeleteByDistanceLat: '40.7128',
    autoDeleteByDistanceLon: '-74.006',
    appriseApiServerUrl: 'http://apprise.example.com:8000',
    externalUrl: 'https://mesh.example.com',

    // Strict-boolean keys (settingsRoutes.ts's module-local
    // STRICT_BOOLEAN_SETTINGS_KEYS, #4547 Phase 2 WP2 §4): these reject
    // anything except the exact strings 'true'/'false' — the generic
    // `test-${key}` fallback below 400s for them. Add every future entry in
    // STRICT_BOOLEAN_SETTINGS_KEYS here too, or this round-trip test breaks
    // the same way meshcoreReceiveOnly did.
    meshcoreReceiveOnly: 'true',

    // Auto-Enrichment schedule (#5287): the interval is range-checked (1 hour
    // to 7 days), the type is an enum, and a cron must fire at most hourly.
    autoEnrichmentScheduleType: 'interval',
    autoEnrichmentIntervalMinutes: '360',
    autoEnrichmentCron: '0 */6 * * *',

    // Likely-aircraft detection (#5364/#5365 Phase 1 WP5). The two enable
    // switches are in settingsRoutes.ts's STRICT_BOOLEAN_SETTINGS_KEYS (only
    // literal 'true'/'false' accepted); the thresholds are range-checked
    // (50-20000 / 500-20000 respectively).
    aircraftDetectionEnabled: 'true',
    aircraftAglThresholdMeters: '500',
    aircraftMslThresholdMeters: '5000',
    autoFavoriteExcludeAircraft: 'true',
    // Aircraft age-out (#5364/#5365 Phase 2): strict boolean, hours 6-168,
    // action 'ignore' | 'delete'.
    aircraftAgeOutEnabled: 'true',
    aircraftAgeOutHours: '24',
    aircraftAgeOutAction: 'ignore',
    // ADS-B flight matching (#5374): strict boolean, and the feed must be a
    // known one (INVALID_ADSB_FEED otherwise).
    adsbMatchEnabled: 'true',
    adsbFeed: 'adsb.fi',
    // MeshWars forwarder: the URL must be http(s) (INVALID_MESHWARS_BASE_URL).
    meshwarsBaseUrl: 'https://meshwars.example.org',
    // Ducting overlay (#5734): strict boolean.
    ductingOverlayEnabled: 'true',
    // MQTT root directory refresh (#6337): strict boolean.
    mqttRootDirectoryRefreshEnabled: 'true',
    // #6365: enum validated to classic|workspace.
    defaultLayout: 'workspace',
    offerWorkspaceBanner: 'true', // strict boolean
    // Reliable PKI (#5691): enums, INVALID_RELIABLE_PKI_MODE otherwise.
    reliablePkiMode: 'asNeeded',
    reliablePkiSourceMode: 'off',
    // #7019: must be blank or a zone the server knows.
    scheduleTimezone: 'Europe/London',
    // Node-name anti-spam (#6382): strict booleans, a JSON pattern list that
    // RE2 compiles, and a placeholder of at most 24 bytes.
    nodeNameSanitizeEnabled: 'true',
    nodeNameSanitizeBuiltins: 'false',
    nodeNameSanitizeCustomPatterns: '["spam.example"]',
    nodeNameSanitizePlaceholder: '[x]',
    // Public-instance mode (#5156): booleans stored as '1'/'0'.
    publicInstanceModeEnabled: '1',
    publicInstanceHideLongNames: '0',
    publicInstanceHidePublicKeys: '0',
    publicInstanceRoundTimestamps: '0',
    publicInstanceHideMessageText: '0',
    // Anonymous-send opt-in (#6499)
    allowAnonymousSend: '1',
  };

  if (key in VALID_VALUES) {
    return VALID_VALUES[key];
  }

  // Default: a plain string value that won't trip any validator
  return `test-${key}${suffix}`;
}

// ─── Dynamic source extraction ────────────────────────────────────────────
// Instead of hardcoded arrays, we read the frontend source files at test
// time and regex-extract which settings keys they actually reference.
// This catches desyncs between frontend code and the server allowlist.

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SRC_ROOT = resolve(__dirname, '..');

/**
 * Extract property keys from the `const settings = { ... }` object literal
 * inside SettingsTab.tsx's handleSave function.
 *
 * Matches lines like: `keyName: someValue,`
 */
function extractSettingsTabSends(): string[] {
  const source = readFileSync(
    resolve(SRC_ROOT, 'components/SettingsTab.tsx'),
    'utf-8'
  );

  // Find the `const settings = {` block inside handleSave
  const handleSaveMatch = source.match(
    /const handleSave[\s\S]*?const settings\s*=\s*\{([\s\S]*?)\};/
  );
  if (!handleSaveMatch) {
    throw new Error(
      'Could not find `const settings = { ... }` in SettingsTab.tsx handleSave. ' +
      'Has the save pattern changed? Update this regex.'
    );
  }

  const block = handleSaveMatch[1];
  const keys: string[] = [];
  // Match each `keyName:` property (word chars before the colon)
  for (const match of block.matchAll(/^\s+(\w+)\s*:/gm)) {
    keys.push(match[1]);
  }

  if (keys.length === 0) {
    throw new Error(
      'Extracted 0 keys from SettingsTab.tsx handleSave settings object. ' +
      'The regex may need updating.'
    );
  }

  return keys;
}

/**
 * Extract SettingsTab.tsx's scoped-POST partition — the `nodeDisplayBody` /
 * `globalBody` split added in #4412 Phase 3 (WP4b) — and statically execute
 * the extracted source text against the REAL `NODE_DISPLAY_SETTING_KEYS`
 * import and a synthetic `settings` object built from every key
 * `extractSettingsTabSends()` finds.
 *
 * This runs the production partition code, not a re-implementation of it: a
 * developer who quietly drops a Node Display key from the scoped body (or
 * routes an extra key into it) fails this test even though the untouched
 * `const settings = { ... }` literal still satisfies every other assertion
 * in this file. See §2.2 R6 of PER_SOURCE_NODE_DISPLAY_PHASE3_SPEC.md — this
 * is the single highest-value assertion in that phase.
 */
function extractSettingsTabPartition(): { nodeDisplayBody: Record<string, unknown>; globalBody: Record<string, unknown> } {
  const source = readFileSync(
    resolve(SRC_ROOT, 'components/SettingsTab.tsx'),
    'utf-8'
  );

  const partitionMatch = source.match(
    /const nodeDisplayBody[\s\S]*?(?=\n\s*if \(sourceQuery)/
  );
  if (!partitionMatch) {
    throw new Error(
      'Could not find the nodeDisplayBody/globalBody partition in SettingsTab.tsx handleSave. ' +
      'Has the split-save pattern changed? Update this regex (see #4412 Phase 3 WP4b).'
    );
  }

  const settingsFixture: Record<string, string> = {};
  for (const key of SETTINGS_TAB_SENDS) {
    settingsFixture[key] = `fixture-${key}`;
  }

  // `new Function` runs plain JS, not TypeScript — strip the (fixed, known)
  // type annotations this specific block carries so the extracted text
  // parses. This is textual stripping only; it does not alter the runtime
  // logic (control flow, operators, identifiers) of the extracted code.
  const runnableJs = partitionMatch[0]
    .replace(/:\s*Record<string,\s*unknown>/g, '')
    .replace(/\s+as\s+readonly string\[\]/g, '');

  // Statically executes the ACTUAL extracted production source text (not a
  // re-implementation of it) against the real NODE_DISPLAY_SETTING_KEYS
  // import; see the function doc comment. `no-new-func` isn't enabled for
  // this test file (verified via lint:ci), so no disable directive is needed.
  const runPartition = new Function(
    'settings',
    'SETTINGS_TAB_PER_SOURCE_KEYS',
    `${runnableJs}\nreturn { nodeDisplayBody, globalBody };`
  ) as (settings: Record<string, string>, keys: readonly string[]) => {
    nodeDisplayBody: Record<string, unknown>;
    globalBody: Record<string, unknown>;
  };

  return runPartition(settingsFixture, SETTINGS_TAB_PER_SOURCE_KEYS);
}

/**
 * Extract setting keys from SettingsContext.tsx's loadServerSettings function.
 *
 * Matches `settings.keyName` property accesses between the
 * `loadServerSettings` function declaration and the
 * "Settings loaded from server" log line.
 */
function extractSettingsContextLoads(): string[] {
  const source = readFileSync(
    resolve(SRC_ROOT, 'contexts/SettingsContext.tsx'),
    'utf-8'
  );

  // Extract the loadServerSettings function body up to the completion log
  const fnMatch = source.match(
    /const loadServerSettings[\s\S]*?Settings loaded from server/
  );
  if (!fnMatch) {
    throw new Error(
      'Could not find loadServerSettings function in SettingsContext.tsx. ' +
      'Has the function been renamed or the log message changed?'
    );
  }

  const fnBody = fnMatch[0];
  const keys = new Set<string>();
  // Match `settings.keyName` — word boundary ensures we don't match
  // sub-properties or method calls
  for (const match of fnBody.matchAll(/settings\.(\w+)/g)) {
    keys.add(match[1]);
  }

  if (keys.size === 0) {
    throw new Error(
      'Extracted 0 keys from SettingsContext.tsx loadServerSettings. ' +
      'The regex may need updating.'
    );
  }

  return [...keys];
}

// Extract at module load — test will fail fast if patterns change
const SETTINGS_TAB_SENDS = extractSettingsTabSends();
const SETTINGS_CONTEXT_LOADS = extractSettingsContextLoads();

// ─── Tests ────────────────────────────────────────────────────────────────

describe('Settings Persistence', () => {
  let app: Express;

  beforeEach(async () => {
    vi.clearAllMocks();
    // Clear in-memory store
    Object.keys(settingsStore).forEach((key) => delete settingsStore[key]);

    mockDb.findUserByIdAsync.mockResolvedValue(adminUser);
    mockDb.findUserByUsernameAsync.mockResolvedValue(null);
    mockDb.checkPermissionAsync.mockResolvedValue(true);
    mockDb.getUserPermissionSetAsync.mockResolvedValue({
      resources: {},
      isAdmin: true,
    });

    app = await createApp();
  });

  describe('Round-trip: POST then GET every valid key', () => {
    it('should save and read back every single validKeys entry', async () => {
      // Build a payload with a valid test value for every key
      const payload: Record<string, string> = {};
      for (const key of ALL_VALID_KEYS) {
        payload[key] = validTestValue(key);
      }

      // POST all settings via the REAL route handler
      const postRes = await request(app)
        .post('/api/settings')
        .send(payload)
        .expect(200);

      expect(postRes.body.success).toBe(true);
      expect(Object.keys(postRes.body.settings).length).toBe(ALL_VALID_KEYS.length);

      // GET settings back
      const getRes = await request(app).get('/api/settings').expect(200);

      // Verify every key came back with the value we sent
      for (const key of ALL_VALID_KEYS) {
        expect(getRes.body).toHaveProperty(key, validTestValue(key));
      }
    });

    it('should individually round-trip each key', async () => {
      for (const key of ALL_VALID_KEYS) {
        // Clear store
        Object.keys(settingsStore).forEach((k) => delete settingsStore[k]);

        const value = validTestValue(key);
        await request(app)
          .post('/api/settings')
          .send({ [key]: value })
          .expect(200);

        const getRes = await request(app).get('/api/settings').expect(200);
        expect(getRes.body[key]).toBe(value);
      }
    });
  });

  describe('Event-driven Auto Traceroute cooldown clamp (#6740)', () => {
    it.each([
      ['0', '1'],
      ['100', '24'],
      ['abc', '3'],
      ['12', '12'],
    ])('stores cooldown %s as %s', async (sent, stored) => {
      Object.keys(settingsStore).forEach((k) => delete settingsStore[k]);
      await request(app)
        .post('/api/settings')
        .send({ tracerouteEventDrivenCooldownHours: sent })
        .expect(200);
      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.tracerouteEventDrivenCooldownHours).toBe(stored);
    });

    it('stores anything but "true" as "false" for the toggle', async () => {
      Object.keys(settingsStore).forEach((k) => delete settingsStore[k]);
      await request(app)
        .post('/api/settings')
        .send({ tracerouteEventDrivenEnabled: 'yes' })
        .expect(200);
      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.tracerouteEventDrivenEnabled).toBe('false');
    });
  });

  describe('Allowlist filtering', () => {
    it('should reject keys not in validKeys', async () => {
      const payload = {
        temperatureUnit: 'celsius',
        INVALID_KEY_THAT_SHOULD_BE_FILTERED: 'hacked',
        _secret: 'should-not-persist',
      };

      await request(app).post('/api/settings').send(payload).expect(200);

      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.temperatureUnit).toBe('celsius');
      expect(getRes.body).not.toHaveProperty('INVALID_KEY_THAT_SHOULD_BE_FILTERED');
      expect(getRes.body).not.toHaveProperty('_secret');
    });

    it('should coerce all values to strings', async () => {
      const payload = {
        maxNodeAgeHours: 48,
        solarMonitoringEnabled: true,
        nodeDimmingMinOpacity: 0.3,
      };

      await request(app).post('/api/settings').send(payload).expect(200);

      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.maxNodeAgeHours).toBe('48');
      expect(getRes.body.solarMonitoringEnabled).toBe('true');
      expect(getRes.body.nodeDimmingMinOpacity).toBe('0.3');
    });
  });

  describe('Frontend ↔ Server key alignment (extracted from source)', () => {
    it('extraction should find a reasonable number of keys', () => {
      // Sanity check — if these drop to 0 the regex broke
      expect(SETTINGS_TAB_SENDS.length).toBeGreaterThan(20);
      expect(SETTINGS_CONTEXT_LOADS.length).toBeGreaterThan(20);
    });

    it('every key SettingsTab sends should be in VALID_SETTINGS_KEYS', () => {
      const missing = SETTINGS_TAB_SENDS.filter(
        (key) => !ALL_VALID_KEYS.includes(key)
      );
      expect(missing).toEqual([]);
    });

    it('every key SettingsContext loads should be in VALID_SETTINGS_KEYS (or language)', () => {
      // 'language' is handled separately via its own endpoint
      const missing = SETTINGS_CONTEXT_LOADS.filter(
        (key) => key !== 'language' && !ALL_VALID_KEYS.includes(key)
      );
      expect(missing).toEqual([]);
    });

    it('every key SettingsTab sends should be loaded by SettingsContext or be server-only', () => {
      // Settings the UI sends to the server should either be loaded back
      // by SettingsContext OR be explicitly server-only (read by backend
      // directly, never reflected to frontend state).
      //
      // Server-only settings are those in VALID_SETTINGS_KEYS that the
      // SettingsTab sends but SettingsContext does NOT load. We keep a
      // small allowlist of known server-only keys so we can distinguish
      // "intentionally not loaded" from "accidentally forgotten" (#2048).
      const SERVER_ONLY_SETTINGS = [
        // Packet log settings — backend reads directly
        'packet_log_enabled', 'packet_log_max_count', 'packet_log_max_age_hours',
        // Node visibility — backend reads directly
        'hideIncompleteNodes',
        // Homoglyph detection — backend reads directly
        'homoglyphEnabled',
        // Local stats interval — backend reads directly
        'localStatsIntervalMinutes',
        // TX-target window when maxNodeAgeHours is 0 (#5376) — SettingsTab loads
        // it straight from the settings API; only the TX-selecting jobs read it.
        'txTargetMaxAgeHoursWhenUnlimited',
        // MeshCore CLI console reply-timeout (#4027) — loaded directly by
        // SettingsTab and read server-side by the /cli routes, not via SettingsContext.
        'meshcoreCliTimeoutSeconds',
        // Cross-source hop resolution (#5909) — loaded directly by SettingsTab
        // and read server-side by the MeshCore hop-candidates route only.
        'meshcoreCrossSourceHopResolution',
        // Remote-admin retry attempts (#4487) — same shape: SettingsTab loads it
        // straight from the settings API, and only the admin routes read it when
        // deciding whether to re-send a timed-out command. No frontend state
        // depends on it, so it never reaches SettingsContext.
        'adminRetryAttempts',
        // Analytics — backend injects into HTML, frontend doesn't need them
        'analyticsProvider', 'analyticsConfig',
        // Apprise API server URL (#3012) — loaded directly by SettingsTab,
        // not surfaced via SettingsContext (admin-only field, no global hook).
        'appriseApiServerUrl',
        // External URL (#4437) — loaded directly by SettingsTab, same pattern
        // as appriseApiServerUrl above (admin-only field, no global hook).
        'externalUrl',
        // Elevation/Terrain source settings (#4111 Phase 3 WP-3) — loaded
        // directly by SettingsTab (admin-only field, no global hook), same
        // as appriseApiServerUrl above. `elevationEnabled` is also read
        // publicly via GET /api/settings by useElevationEnabled(), but that's
        // a direct fetch, not SettingsContext.
        'elevationEnabled', 'elevationSourceUrl',
        // ATAK/CoT feed server settings (#3691 Phase 3 WP2) — loaded directly
        // by SettingsTab (admin-only field, no global hook), same pattern as
        // elevationEnabled/elevationSourceUrl above.
        'cotFeedEnabled', 'cotFeedPort',
        // Privacy disclosure links (#5156) — loaded directly by SettingsTab
        // into its own initial* snapshots (admin-only fields, no global hook),
        // same pattern as elevationEnabled/elevationSourceUrl above. Read back
        // at runtime by the public GET /api/privacy/links endpoint rather than
        // through SettingsContext.
        'privacyPolicyUrl', 'termsOfServiceUrl', 'contactUrl',
        // Public-instance mode (#5156 Phase 1) — loaded directly by SettingsTab
        // into its own initial* snapshots (admin-only fields, no global hook).
        // Read server-side by publicInstanceConfig.
        'publicInstanceModeEnabled', 'publicInstanceHideLongNames',
        'publicInstanceHidePublicKeys', 'publicInstanceRoundTimestamps',
        'publicInstanceHideMessageText',
        // Anonymous-send opt-in (#6499) — loaded directly by SettingsTab.
        'allowAnonymousSend',
        // Coverage Report retention window (#5277 P1 WP2) — loaded directly by
        // SettingsTab into its own initial* snapshot (GLOBAL_ONLY_SETTINGS_KEYS,
        // settings:write-gated field, no SettingsContext hook), same pattern as
        // adminRetryAttempts above. Read server-side only by
        // coverageRetentionService via the bare-key getSettingAsync.
        'coverage_retention_days',
        // Direct RF Contacts retention window (#6210) — same pattern as
        // coverage_retention_days above; read server-side only by
        // directRfContactsRetentionService.
        'direct_rf_contacts_retention_days',
        // Likely-aircraft detection (#5364/#5365 Phase 1 WP5) — loaded
        // directly by SettingsTab into its own initial* snapshot (per-source,
        // no SettingsContext hook), same Category C pattern as
        // elevationEnabled/elevationSourceUrl above. Read server-side by
        // aircraftClassificationService and the settings route's validation.
        'aircraftDetectionEnabled', 'aircraftAglThresholdMeters', 'aircraftMslThresholdMeters',
        // Aircraft age-out (#5364/#5365 Phase 2) — same Category C pattern;
        // read server-side by aircraftAgeOutService.
        'aircraftAgeOutEnabled', 'aircraftAgeOutHours', 'aircraftAgeOutAction',
        // #5704 — same pattern; read server-side by aircraftPositionRequestService.
        'aircraftPositionRequestsEnabled',
        // Sign-flipped position correction (#5363) — same Category C pattern;
        // read server-side by signFlipCorrection.ts when node payloads are built.
        'signFlipCorrectionEnabled', 'signFlipCorrectionRangeKm',
        'signFlipReferenceLatitude', 'signFlipReferenceLongitude',
        // ADS-B flight matching (#5374) — same Category C pattern as the
        // elevation pair; read server-side by adsbMatchService. The flag is
        // also read publicly by useAdsbMatchEnabled() via a direct fetch.
        'adsbMatchEnabled', 'adsbFeed', 'adsb_api_token',
        // Ducting overlay (#5734) — same Category C pattern; read
        // server-side by ductingRoutes and publicly by useDuctingEnabled().
        'ductingOverlayEnabled',
        // MQTT root directory refresh (#6337) — same Category C pattern; read
        // server-side by the root finder's directoryProvider.
        'mqttRootDirectoryRefreshEnabled',
        // OpenSky credentials (#5877), same pattern.
        'adsb_opensky_client_id', 'adsb_opensky_client_secret',
        // Open-Meteo solar options (#6523) — same Category C pattern; read
        // server-side by openMeteoSolarService.
        'solarMonitoringGridSize', 'solarMonitoringRefreshHours', 'solar_open_meteo_api_token',
        // Virtual Node message replay (#6160) — loaded directly by SettingsTab
        // into its own initial* snapshot (global, settings:write-gated, no
        // SettingsContext hook), same Category C pattern as ductingOverlayEnabled
        // above. Read server-side only by VirtualNodeServer via getSetting.
        'virtualNodeReplayEnabled', 'virtualNodeReplayExcludeIps',
        // Schedule time zone (#7019) — loaded directly by SettingsTab; read
        // server-side by getScheduleTimezone().
        'scheduleTimezone',
        // Translation settings (global) — loaded directly by SettingsTab into
        // its initial* snapshot; read server-side by translationService.
        'translationEnabled', 'translationProvider', 'translationDefaultLanguage',
        'translationDefaultOutgoingLanguage',
        // Per-provider fields come from the provider descriptors (#5518).
        ...TRANSLATION_PROVIDER_SETTING_KEYS,
      ];

      const keysNotLoaded = SETTINGS_TAB_SENDS.filter(
        (key) =>
          !SETTINGS_CONTEXT_LOADS.includes(key) &&
          !SERVER_ONLY_SETTINGS.includes(key)
      );

      // If this fails, a setting is being sent to the server but never
      // loaded back — exactly the bug from issue #2048
      expect(keysNotLoaded).toEqual([]);
    });
  });

  describe('Scoped-POST partition (#4412 Phase 3 WP4b, R6)', () => {
    // Executes the ACTUAL nodeDisplayBody/globalBody split extracted from
    // SettingsTab.tsx's handleSave (see extractSettingsTabPartition above),
    // not a re-implementation of it. Order of importance per the spec: (1)
    // is the non-negotiable assertion — every SETTINGS_TAB_PER_SOURCE_KEYS
    // entry (the frozen ten Node Display keys, the three likely-aircraft keys
    // from #5364/#5365, and the #5376 TX-target window) lands in the scoped
    // body, by COUNT AND NAME against the constant itself, so this cannot
    // degrade into a subset check or drift from the constant.
    it('(1) every SETTINGS_TAB_PER_SOURCE_KEYS entry — and only those — lands in the scoped nodeDisplayBody', () => {
      const { nodeDisplayBody } = extractSettingsTabPartition();
      expect(Object.keys(nodeDisplayBody).sort()).toEqual([...SETTINGS_TAB_PER_SOURCE_KEYS].sort());
      // Every Node Display key (frozen ten + aircraft three) is there, plus the #5376 TX-target window.
      for (const key of NODE_DISPLAY_SETTING_KEYS) {
        expect(nodeDisplayBody).toHaveProperty(key);
      }
      expect(nodeDisplayBody).toHaveProperty('txTargetMaxAgeHoursWhenUnlimited');
    });

    it('(2) none of the NODE_DISPLAY_SETTING_KEYS entries land in the unscoped globalBody', () => {
      const { globalBody } = extractSettingsTabPartition();
      for (const key of SETTINGS_TAB_PER_SOURCE_KEYS) {
        expect(globalBody).not.toHaveProperty(key);
      }
    });

    it('(3) every other key SettingsTab sends lands in the unscoped globalBody', () => {
      const { globalBody } = extractSettingsTabPartition();
      const nonNodeDisplayKeys = SETTINGS_TAB_SENDS.filter(
        (key) => !(SETTINGS_TAB_PER_SOURCE_KEYS as readonly string[]).includes(key)
      );
      for (const key of nonNodeDisplayKeys) {
        expect(globalBody).toHaveProperty(key);
      }
      // And nothing extra leaked in — globalBody's key count matches exactly.
      expect(Object.keys(globalBody).sort()).toEqual([...nonNodeDisplayKeys].sort());
    });
  });

  describe('Translation provider descriptors (#5518)', () => {
    /**
     * Where each field a provider declares must be registered. Returns one
     * line per gap, so a failure names the key and the list it is missing
     * from. Takes the descriptors as an argument so the last test can prove
     * the guard catches a field nobody registered.
     */
    function findUnregisteredFields(descriptors: readonly TranslationProviderDescriptor[]): string[] {
      const problems: string[] = [];
      for (const descriptor of descriptors) {
        for (const field of descriptor.fields) {
          const key = field.settingKey;
          if (!ALL_VALID_KEYS.includes(key)) problems.push(`${key}: not in VALID_SETTINGS_KEYS`);
          if (!GLOBAL_ONLY_SETTINGS_KEYS.has(key)) problems.push(`${key}: not in GLOBAL_ONLY_SETTINGS_KEYS`);
          if (!SETTINGS_TAB_SENDS.includes(key)) problems.push(`${key}: not in SettingsTab handleSave`);
          if (field.kind === 'secret' && !isSecretSettingKey(key)) problems.push(`${key}: secret but not stripped`);
          if (field.kind !== 'secret' && isSecretSettingKey(key)) problems.push(`${key}: stripped but not a secret`);
        }
      }
      return problems;
    }

    const DESCRIPTORS: readonly TranslationProviderDescriptor[] = Object.values(TRANSLATION_PROVIDER_DESCRIPTORS);

    it('every field a provider declares is saveable, global-only, sent by SettingsTab, and stripped when secret', () => {
      expect(DESCRIPTORS.length).toBeGreaterThan(0);
      expect(TRANSLATION_PROVIDER_SETTING_KEYS.length).toBeGreaterThan(DESCRIPTORS.length);
      expect(findUnregisteredFields(DESCRIPTORS)).toEqual([]);
    });

    it('no settings key is shared by two fields', () => {
      expect(new Set(TRANSLATION_PROVIDER_SETTING_KEYS).size).toBe(TRANSLATION_PROVIDER_SETTING_KEYS.length);
    });

    it('the retired shared translationApiKey is gone from every list', () => {
      expect(ALL_VALID_KEYS).not.toContain('translationApiKey');
      expect(GLOBAL_ONLY_SETTINGS_KEYS.has('translationApiKey')).toBe(false);
      expect(SECRET_SETTINGS_KEYS.has('translationApiKey')).toBe(false);
      expect(SETTINGS_TAB_SENDS).not.toContain('translationApiKey');
    });

    it('the guard fails for a provider that declares a field nobody registered', () => {
      const rogue: TranslationProviderDescriptor = {
        id: 'deepl',
        labelKey: 'settings.translation_provider_deepl',
        fields: [{
          settingKey: 'translationRogueApiKey',
          configKey: 'apiKey',
          kind: 'secret',
          required: true,
          inputId: 'rogue-api-key',
          labelKey: 'settings.translation_deepl_api_key',
        }],
      };
      expect(findUnregisteredFields([...DESCRIPTORS, rogue])).toEqual([
        'translationRogueApiKey: not in VALID_SETTINGS_KEYS',
        'translationRogueApiKey: not in GLOBAL_ONLY_SETTINGS_KEYS',
        'translationRogueApiKey: not in SettingsTab handleSave',
        'translationRogueApiKey: secret but not stripped',
      ]);
    });
  });

  describe('mapClusteringEnabled (issue #5404)', () => {
    it('SettingsTab sends it and SettingsContext loads it', () => {
      expect(SETTINGS_TAB_SENDS).toContain('mapClusteringEnabled');
      expect(SETTINGS_CONTEXT_LOADS).toContain('mapClusteringEnabled');
      expect(ALL_VALID_KEYS).toContain('mapClusteringEnabled');
    });

    it('should persist mapClusteringEnabled=false independently of mapZoomGateThreshold', async () => {
      await request(app)
        .post('/api/settings')
        .send({ mapClusteringEnabled: 'false', mapZoomGateThreshold: '13' })
        .expect(200);

      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.mapClusteringEnabled).toBe('false');
      expect(getRes.body.mapZoomGateThreshold).toBe('13');
    });
  });

  describe('Specific settings from issue #2048', () => {
    it('should persist nodeHopsCalculation through full round-trip', async () => {
      await request(app)
        .post('/api/settings')
        .send({ nodeHopsCalculation: 'messages' })
        .expect(200);

      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.nodeHopsCalculation).toBe('messages');
    });

    it('should persist nodeDimmingEnabled through full round-trip', async () => {
      await request(app)
        .post('/api/settings')
        .send({ nodeDimmingEnabled: '1' })
        .expect(200);

      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.nodeDimmingEnabled).toBe('1');
    });

    it('should persist nodeDimmingStartHours through full round-trip', async () => {
      await request(app)
        .post('/api/settings')
        .send({ nodeDimmingStartHours: '2.5' })
        .expect(200);

      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.nodeDimmingStartHours).toBe('2.5');
    });

    it('should persist nodeDimmingMinOpacity through full round-trip', async () => {
      await request(app)
        .post('/api/settings')
        .send({ nodeDimmingMinOpacity: '0.15' })
        .expect(200);

      const getRes = await request(app).get('/api/settings').expect(200);
      expect(getRes.body.nodeDimmingMinOpacity).toBe('0.15');
    });
  });
});
