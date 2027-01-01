import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { respondOnSocketTimeout, DEFAULT_REQUEST_TIMEOUT_MS } from './middleware/requestTimeout.js';
import fs from 'fs';
// Side-effect only: patches JSON.stringify to handle BigInt. Must run before
// anything else in the app can serialize a value that might contain one.
import './utils/jsonBigIntReplacer.js';
import databaseService from '../services/database.js';
import { fallbackManager } from './meshtasticManager.js';
import { MeshtasticManager } from './meshtasticManager.js';
import { sourceManagerRegistry } from './sourceManagerRegistry.js';
import { getPrimaryMeshtasticManager } from './sourceManagerTypes.js';
import { reapplyKeyRepairSettings, reapplyRemoteAdminScannerInterval } from './applyManagerSettings.js';
import { createRequire } from 'module';
import { logger } from '../utils/logger.js';
import { restartDistanceDeleteAfterSave, stopDistanceDeleteAfterSave } from './utils/distanceDeleteSaveCallbacks.js';
import { setDiscardInvalidPositions, parseDiscardInvalidPositions } from '../utils/positionIngestConfig.js';
import { setNoIndexEnabled, parseNoIndexEnabled } from '../utils/robotsConfig.js';
import { startTelemetryPurgeSchedule } from './services/telemetryPurgeSchedule.js';
import { reloadPublicInstanceConfig } from './services/publicInstanceConfig.js';
import { robotsTagMiddleware } from './middleware/robotsTag.js';
import { getSessionMiddleware } from './auth/sessionConfig.js';
import { initializeWebSocket } from './services/webSocketService.js';
import { initializeOIDC } from './auth/oidcAuth.js';
import { apiLimiter, mcpLimiter } from './middleware/rateLimiters.js';
import { requireAPIToken } from './auth/authMiddleware.js';
import mcpRouter from './routes/mcpRoutes.js';
import { setupAccessLogger } from './middleware/accessLogger.js';
import { getEnvironmentConfig, resetEnvironmentConfig } from './config/environment.js';
import { pushNotificationService } from './services/pushNotificationService.js';
import { appriseNotificationService } from './services/appriseNotificationService.js';
import { backupSchedulerService } from './services/backupSchedulerService.js';
import { databaseMaintenanceService } from './services/databaseMaintenanceService.js';
import { positionEstimationScheduler } from './services/positionEstimationScheduler.js';
import { autoEnrichmentScheduler } from './services/autoEnrichmentScheduler.js';
import { meshIssuesScheduler } from './services/meshIssuesScheduler.js';
import { autoFavoriteManagementScheduler } from './services/autoFavoriteManagementService.js';
import { aircraftClassificationService, BACKFILL_DELAY_MS as AIRCRAFT_BACKFILL_DELAY_MS } from './services/aircraftClassificationService.js';
import { aircraftAgeOutScheduler } from './services/aircraftAgeOutScheduler.js';
import { lookupOnlyRetentionScheduler } from './services/lookupOnlyRetentionScheduler.js';
import { systemRestoreService } from './services/systemRestoreService.js';
import { duplicateKeySchedulerService } from './services/duplicateKeySchedulerService.js';
import { waypointRebroadcastSchedulerService } from './services/waypointRebroadcastSchedulerService.js';
import { securityDigestService } from './services/securityDigestService.js';
import { openMeteoSolarService } from './services/openMeteoSolarService.js';
import { newsService } from './services/newsService.js';
import { inactiveNodeNotificationService } from './services/inactiveNodeNotificationService.js';
import { lowBatteryNotificationService } from './services/lowBatteryNotificationService.js';
import { cotFeedService } from './services/cotFeedService.js';
import { mdnsAnnouncer } from './services/mdnsAnnouncer.js';
import { serverEventNotificationService } from './services/serverEventNotificationService.js';
import { versionCheckService } from './services/versionCheckService.js';
import { coverageRetentionService } from './services/coverageRetentionService.js';
import { walkaboutService } from './services/walkaboutService.js';
import { sweepIncompleteCoverageImports } from './services/coverageImportService.js';
import { directRfContactsRetentionService } from './services/directRfContactsRetentionService.js';
import { flushDirectRfContacts } from './services/directRfContactRecorder.js';
import { notificationHold } from './services/notificationDedup.js';
import { translationCacheService } from './services/translation/translationCacheService.js';
import { dynamicCspMiddleware, refreshTileHostnameCache } from './middleware/dynamicCsp.js';
import { setSettingsCallbacks } from './routes/settingsRoutes.js';
import { installNodeNameLocalResolver, reloadNodeNameSanitizer } from './services/nodeNameSanitizerService.js';
import { bootstrapSources } from './bootstrapSources.js';
import { transportTrafficService } from './services/transportTrafficService.js';
import { migrateAutoResponderTriggers } from './services/autoResponderTriggerMigration.js';
import { httpCompression } from './middleware/httpCompression.js';
import { configureStaticServing, invalidateHtmlCache } from './staticServing.js';
// Re-exported for backward compatibility — server.ts used to define
// invalidateHtmlCache locally and `export function` it. No current importer
// reaches through server.ts for it (verified via grep as part of #3502 PR3),
// but the re-export is a free safety net against a hidden/dynamic import.
export { invalidateHtmlCache };
import { installProcessSafetyNet } from './processSafetyNet.js';

const require = createRequire(import.meta.url);
const packageJson = require('../../package.json');

// Load .env file in development mode
// dotenv/config automatically loads .env from project root
// This must run before getEnvironmentConfig() is called
if (process.env.NODE_ENV !== 'production') {
   
  require('dotenv/config');
  // Reset cached environment config to ensure .env values are loaded
  resetEnvironmentConfig();
  logger.debug('📄 Loaded .env file from project root (if present)');
}

// Load environment configuration (after .env is loaded)
const env = getEnvironmentConfig();

const app = express();
const PORT = env.port;
const BASE_URL = env.baseUrl;

// Trust proxy configuration for reverse proxy deployments
// When behind a reverse proxy (nginx, Traefik, etc.), this allows Express to:
// - Read X-Forwarded-* headers to determine the actual client protocol/IP
// - Set secure cookies correctly when the proxy terminates HTTPS
if (env.trustProxyProvided) {
  app.set('trust proxy', env.trustProxy);
  logger.debug(`✅ Trust proxy configured: ${env.trustProxy}`);
} else {
  // Secure default: do NOT trust proxy headers unless TRUST_PROXY is explicitly set.
  // Trusting them by default lets a direct-connected client spoof X-Forwarded-For to
  // rotate req.ip past the auth brute-force limiter and poison audit attribution.
  app.set('trust proxy', false);
  if (env.isProduction) {
    logger.warn('⚠️  TRUST_PROXY not set — using the direct socket IP for rate limiting and audit logs.');
    logger.warn('   If MeshMonitor is behind a reverse proxy (nginx, Traefik, Caddy, Cloudflare), set TRUST_PROXY=1 (or the hop count / subnet) so client IPs resolve correctly.');
    logger.warn('   See: https://expressjs.com/en/guide/behind-proxies.html');
  }
}

// Security: Helmet.js for HTTP security headers
// Use relaxed settings in development to avoid HTTPS enforcement
// For Quick Start: default to HTTP-friendly (no HSTS) even in production
// Only enable HSTS when COOKIE_SECURE explicitly set to 'true'
// CSP is handled dynamically by dynamicCspMiddleware to support custom tile servers
// frameguard (X-Frame-Options) is disabled when IFRAME_ALLOWED_ORIGINS is set;
// iframe embedding policy is then enforced via CSP frame-ancestors instead.
const iframeEmbeddingEnabled = env.iframeAllowedOrigins.length > 0;
const frameguardConfig = iframeEmbeddingEnabled
  ? false as const
  : { action: 'deny' as const };

const helmetConfig =
  env.isProduction && env.cookieSecure
    ? {
        contentSecurityPolicy: false, // Handled by dynamicCspMiddleware
        hsts: {
          maxAge: 31536000, // 1 year
          includeSubDomains: true,
          preload: true,
        },
        frameguard: frameguardConfig,
        noSniff: true,
        xssFilter: true,
        // Send origin as Referer for cross-origin requests (e.g. map tile fetches).
        // Helmet defaults to no-referrer which violates OSM tile usage policy.
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' as const },
      }
    : {
        // Development or HTTP-only: no HSTS
        contentSecurityPolicy: false, // Handled by dynamicCspMiddleware
        hsts: false, // Disable HSTS when not using secure cookies or in development
        crossOriginOpenerPolicy: false, // Disable COOP for HTTP - browser ignores it on non-HTTPS anyway
        frameguard: frameguardConfig,
        noSniff: true,
        xssFilter: true,
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' as const },
      };

app.use(helmet(helmetConfig));

// Compress responses (API JSON, HTML, JS/CSS). Mounted before anything that
// writes a body. Downloads and event streams are skipped; see httpCompression.ts.
app.use(httpCompression());

// Dynamic CSP middleware - adds custom tile server hostnames from database,
// and sets frame-ancestors from IFRAME_ALLOWED_ORIGINS when configured.
app.use(dynamicCspMiddleware(env.isProduction, env.cookieSecure, env.iframeAllowedOrigins));

// Optional "discourage indexing" header (issue #4202). When the global
// `noIndexEnabled` setting is on, tag every response with
// `X-Robots-Tag: noindex, nofollow`. No-op otherwise.
app.use(robotsTagMiddleware);

// Security: CORS configuration with allowed origins
const getAllowedOrigins = () => {
  const origins = [...env.allowedOrigins];
  // Always allow localhost in development
  if (env.isDevelopment) {
    origins.push('http://localhost:3000', 'http://localhost:5173', 'http://localhost:8080');
  }
  return origins.length > 0 ? origins : ['http://localhost:3000'];
};

// Embed origin cache (refreshes every 60 seconds)
let embedOriginsCache: string[] = [];
let embedOriginsCacheTime = 0;
const EMBED_ORIGINS_CACHE_TTL = 60000;

function refreshEmbedOriginsCache(): void {
  databaseService.embedProfiles.getAllAsync().then(profiles => {
    embedOriginsCache = [...new Set(
      profiles.filter(p => p.enabled).flatMap(p => p.allowedOrigins)
    )];
    embedOriginsCacheTime = Date.now();
  }).catch(() => {
    // On error, keep stale cache
  });
}

function getEmbedAllowedOrigins(): string[] {
  if (Date.now() - embedOriginsCacheTime < EMBED_ORIGINS_CACHE_TTL) {
    return embedOriginsCache;
  }
  // Fire async lookup, use stale cache until it resolves
  refreshEmbedOriginsCache();
  return embedOriginsCache;
}

app.use(
  cors({
    origin: (origin, callback) => {
      const allowedOrigins = getAllowedOrigins();

      // Allow requests with no origin (mobile apps, Postman, same-origin)
      if (!origin) return callback(null, true);

      if (allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
        return callback(null, true);
      }

      // Check embed profile origins
      const embedOrigins = getEmbedAllowedOrigins();
      if (embedOrigins.includes(origin) || embedOrigins.includes('*')) {
        return callback(null, true);
      }

      logger.warn(`CORS request blocked from origin: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    optionsSuccessStatus: 200,
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Authorization'],
  })
);

// Access logging for fail2ban (optional, configured via ACCESS_LOG_ENABLED)
const accessLogger = setupAccessLogger();
if (accessLogger) {
  app.use(accessLogger);
}

// Security: Request body size limits
// Answer 504 instead of dropping the socket when a request outlives its
// timeout, so browsers don't silently resend (and re-run) it.
app.use(respondOnSocketTimeout());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true, parameterLimit: 1000 }));

// Session middleware (shared with WebSocket for authentication)
const sessionMiddleware = getSessionMiddleware();
// Static files get no session: their late responses would replace a newer one (#7010)
app.use(skipStaticFiles(sessionMiddleware, BASE_URL));

// Security: CSRF protection middleware
import { csrfTokenMiddleware, csrfProtection } from './middleware/csrf.js';
import { skipStaticFiles } from './middleware/skipStaticFiles.js';
app.use(skipStaticFiles(csrfTokenMiddleware, BASE_URL)); // Generate and attach tokens to all requests with a session
// csrfProtection applied to API routes below (after CSRF token endpoint)

// Initialize OIDC if configured
initializeOIDC()
  .then(enabled => {
    if (enabled) {
      logger.debug('✅ OIDC authentication enabled');
    } else {
      logger.debug('ℹ️  OIDC authentication disabled (not configured)');
    }
  })
  .catch(error => {
    logger.error('Failed to initialize OIDC:', error);
  });

// ========== Bootstrap Restore Logic ==========
// Check for RESTORE_FROM_BACKUP environment variable and restore if set
// This MUST happen before services start (per ARCHITECTURE_LESSONS.md)
// IMPORTANT: We mark restore as started immediately to prevent race conditions
// with createAdminIfNeeded() in database.ts
systemRestoreService.markRestoreStarted();
void (async () => {
  try {
    const restoreFromBackup = systemRestoreService.shouldRestore();

    if (restoreFromBackup) {
      logger.debug('🔄 RESTORE_FROM_BACKUP environment variable detected');
      logger.debug(`📦 Attempting to restore from: ${restoreFromBackup}`);

      // Validate restore can proceed
      const validation = await systemRestoreService.canRestore(restoreFromBackup);
      if (!validation.can) {
        logger.error(`❌ Cannot restore from backup: ${validation.reason}`);
        logger.error('⚠️  Container will start normally without restore');
        systemRestoreService.markRestoreComplete();
        return;
      }

      logger.info('✅ Backup validation passed, starting restore...');

      // Restore the system (this happens BEFORE services start)
      const result = await systemRestoreService.restoreFromBackup(restoreFromBackup);

      if (result.success) {
        logger.info('✅ System restore completed successfully!');
        logger.info(`📊 Restored ${result.tablesRestored} tables with ${result.rowsRestored} rows`);

        if (result.migrationRequired) {
          logger.info('⚠️  Schema migration was required and completed');
        }

        // Audit log to mark restore completion point (after migrations)
        void databaseService.auditLogAsync(
          null, // System action during bootstrap
          'system_restore_bootstrap_complete',
          'system_backup',
          JSON.stringify({
            dirname: restoreFromBackup,
            tablesRestored: result.tablesRestored,
            rowsRestored: result.rowsRestored,
            migrationRequired: result.migrationRequired || false,
          }),
          null // No IP address during startup
        );

        logger.info('🚀 Continuing with normal startup...');
      } else {
        logger.error('❌ System restore failed:', result.message);
        if (result.errors) {
          result.errors.forEach(err => logger.error(`  - ${err}`));
        }
        logger.error('⚠️  Container will start normally with existing database');
      }
    }
  } catch (error) {
    logger.error('❌ Fatal error during bootstrap restore:', error);
    logger.error('⚠️  Container will start normally with existing database');
  } finally {
    // CRITICAL: Always mark restore as complete, regardless of outcome
    // This allows createAdminIfNeeded() to proceed
    systemRestoreService.markRestoreComplete();
  }
})();

// Initialize Meshtastic connection
setTimeout(async () => {
  try {
    // Wait for database initialization (critical for PostgreSQL/MySQL where repos are async)
    await databaseService.waitForReady();

    // Script Secrets: decrypt into the in-memory snapshot before any source can
    // fire a script. reloadCache() never throws; the guard is belt and braces.
    try {
      await getScriptSecretStore().reloadCache();
    } catch (error) {
      logger.error('Failed to load script secrets (continuing boot):', (error as Error).message);
    }

    // #5101 P3 WP3: restore/recover the transport-traffic writer's checkpoints
    // BEFORE any source manager can receive a packet (R10 — a later refactor
    // moving this past bootstrapSources would undercount the recovered bin's
    // nodes). Never blocks boot: log and continue on failure.
    try {
      await transportTrafficService.start();
    } catch (error) {
      logger.error('Failed to start transportTrafficService (continuing boot):', error);
    }

    // Node-name anti-spam (#6382, default OFF): compile the rules once and
    // teach the runtime to skip each source's own node. Loaded before any
    // source can ingest a packet; reloaded on save.
    installNodeNameLocalResolver(sourceManagerRegistry);
    await reloadNodeNameSanitizer().catch((err) => logger.warn('Failed to load node-name sanitizer settings:', err));

    // MQTT-native send (#4305): learn our generated node ids before any source
    // ingests a packet, so the self-origin guard knows them from the start.
    await primeMqttNativeIdentityCache();

    // Bootstrap all enabled sources (auto-creating a Default source from env
    // only when none exist AND MESHTASTIC_NODE_IP was explicitly set).
    // Extracted into bootstrapSources() for testability — see WP1 of issue
    // #3962 Phase 2 and src/server/bootstrapSources.ts.
    // NOTE: Per-source scheduler settings are applied inside bootstrapSources
    // via applyManagerSettings(). Globally-scoped schedulers self-bootstrap
    // inside their own start*Scheduler methods.
    // #5237: bootstrapSources no longer takes a fallbackManager — nothing
    // connects to MESHTASTIC_NODE_IP unless a source row says to.
    await bootstrapSources({
      db: databaseService,
      env: {
        meshtasticNodeIp: env.meshtasticNodeIp,
        meshtasticNodeIpProvided: env.meshtasticNodeIpProvided,
        meshtasticTcpPort: env.meshtasticTcpPort,
        virtualNodeEnabled: env.virtualNodeEnabled,
        virtualNodePort: env.virtualNodePort,
        meshcoreDefault: env.meshcoreDefault,
      },
      registry: sourceManagerRegistry,
      makeMeshtastic: (id, cfg) => new MeshtasticManager(id, cfg),
    });

    // Initialize backup scheduler. Per-source: it walks the stored sources
    // (Meshtastic TCP and MeshCore) and asks the registry for each live manager.
    backupSchedulerService.initialize(sourceManagerRegistry);
    logger.debug('Backup scheduler initialized');

    // Initialize duplicate key scanner
    duplicateKeySchedulerService.start();
    logger.debug('Duplicate key scanner initialized');

    waypointRebroadcastSchedulerService.start();

    // Initialize security digest scheduler
    securityDigestService.initialize(databaseService);
    logger.debug('Security digest service initialized');

    // Initialize Open-Meteo solar service (#6523)
    openMeteoSolarService.initialize();
    logger.debug('Solar monitoring service initialized');

    // Initialize news service (fetches news from meshmonitor.org)
    newsService.initialize();
    logger.debug('News service initialized');

    // Initialize database maintenance service
    databaseMaintenanceService.initialize();
    logger.debug('Database maintenance service initialized');

    // MQTT-native send (#4305): arm the NodeInfo cadence. The scheduler's first check runs
    // a full minute after start and is due-based on the persisted last-sent
    // time, so a restart is never a trigger.
    startMqttNativeNodeInfoScheduler();

    // Initialize position estimation scheduler (global, batch — issue #3271)
    positionEstimationScheduler.initialize();
    logger.debug('Position estimation scheduler initialized');

    // Initialize mesh issues analysis scheduler (global, batch, passive — issue #4964)
    meshIssuesScheduler.initialize();
    logger.debug('Mesh issues scheduler initialized');

    // Initialize auto-enrichment scheduler (global, opt-in — issue #5287). Arms a
    // once-a-minute check only; a run fires only when enabled AND due against
    // the persisted last-run time, so a restart never triggers one.
    autoEnrichmentScheduler.initialize();
    logger.debug('Auto-enrichment scheduler initialized');

    // Initialize automated remote favorites management scheduler (issue #2608)
    autoFavoriteManagementScheduler.initialize();
    logger.debug('Auto-favorite management scheduler initialized');

    // One-time silent likely-aircraft backfill (#5364/#5365 D11): classifies
    // every already-stored position that predates this feature, ~2 minutes
    // after boot so it doesn't compete with startup traffic. Silent — no
    // automation event fires for a backfill job.
    setTimeout(() => {
      void aircraftClassificationService.backfillAll().catch((e) =>
        logger.warn('Aircraft backfill failed:', e));
    }, AIRCRAFT_BACKFILL_DELAY_MS).unref?.();

    // Aircraft age-out + reclassify-as-fixed sweep (#5364/#5365 Phase 2):
    // hourly, first tick 5 min after boot. The per-source last run is
    // persisted, so a restart never counts as (or forces) a run.
    aircraftAgeOutScheduler.initialize();

    // Lookup-only MQTT source retention (#6800): hourly, first tick 10 min
    // after boot, each source swept at most every 6 h. The last run is
    // persisted per source, so a restart or a save never triggers a sweep.
    lookupOnlyRetentionScheduler.initialize();

    // Start the Automation Engine (#3653) — loads enabled automations and
    // subscribes to the event bus so they fire on live mesh traffic.
    await startAutomationEngine();

    // Persist received MeshBeacon offers (#4723). A separate subscriber to the
    // same event, so offers are recorded for the invitation card even when no
    // automation references beacons.
    startMeshBeaconOfferIngestion();

    // MeshWars forwarder: posts MeshCore heard-repeater results to MeshWars.
    // Does nothing unless meshwarsEnabled is on; sends nothing over the air.
    meshwarsForwarder.start();

    // ADS-B flight matching for likely aircraft (#5374). Subscribes to the
    // Phase 1 transition event; does nothing unless adsbMatchEnabled is on.
    startAdsbFlightMatching();

    // #5704: ask a newly flagged aircraft for its position. Subscribes to the
    // same transition event; sends nothing unless a source opts in.
    startAircraftPositionRequests();

    // MeshCore message and mention alerts (one ordered subscriber per source):
    // mentions first, then the new-message alert. Sends nothing on air.
    startMeshCoreMessageNotifications();

    // Once per process: which MeshCore reaction wire format this build speaks.
    logger.info(`[MeshCore] reaction wire format version ${MC_REACTION_FORMAT_VERSION} (MC1 >= 1.4.1; reads meshcore-open v3/v1)`);

    // Seed the global "discard invalid GPS positions" ingest gate from settings
    // (default ON = discard, the historical behavior). Refreshed live on save via
    // the setDiscardInvalidPositions callback registered below.
    setDiscardInvalidPositions(
      parseDiscardInvalidPositions(await databaseService.settings.getSetting('discardInvalidPositions')),
    );

    // Seed the global "discourage indexing" gate from settings (default OFF).
    // Refreshed live on save via the setNoIndexEnabled callback registered below.
    setNoIndexEnabled(
      parseNoIndexEnabled(await databaseService.settings.getSetting('noIndexEnabled')),
    );

    // Start the inactive node notification service. #4412 Phase 2: threshold/
    // check-interval/cooldown are per-source settings now, so there is
    // nothing global to read or validate here — the single scheduler tick
    // resolves each source's own config (via getInactiveNodeConfig(), which
    // performs the same 1..720 / 1..1440 / 1..720 clamping this block used
    // to do inline) on every pass.
    inactiveNodeNotificationService.start();
    logger.info('✅ Inactive node notification service started (per-source config, resolved per tick)');

    // Start low battery notification service with validation.
    // Per-user threshold is read from notification preferences at check time;
    // only the check interval and cooldown are global admin settings here.
    const lowBatteryCheckIntervalMinutesRaw = parseInt(
      await databaseService.settings.getSetting('lowBatteryCheckIntervalMinutes') || '60',
      10
    );
    const lowBatteryCooldownHoursRaw = parseInt(await databaseService.settings.getSetting('lowBatteryCooldownHours') || '24', 10);

    const lowBatteryCheckIntervalMinutes =
      !isNaN(lowBatteryCheckIntervalMinutesRaw) &&
      lowBatteryCheckIntervalMinutesRaw >= 1 &&
      lowBatteryCheckIntervalMinutesRaw <= 1440
        ? lowBatteryCheckIntervalMinutesRaw
        : 60;
    const lowBatteryCooldownHours =
      !isNaN(lowBatteryCooldownHoursRaw) && lowBatteryCooldownHoursRaw >= 1 && lowBatteryCooldownHoursRaw <= 720
        ? lowBatteryCooldownHoursRaw
        : 24;

    if (
      lowBatteryCheckIntervalMinutes !== lowBatteryCheckIntervalMinutesRaw ||
      lowBatteryCooldownHours !== lowBatteryCooldownHoursRaw
    ) {
      logger.warn(
        `⚠️  Invalid low battery notification settings found in database, using defaults (check: ${lowBatteryCheckIntervalMinutes}min, cooldown: ${lowBatteryCooldownHours}h)`
      );
    }

    lowBatteryNotificationService.start(lowBatteryCheckIntervalMinutes, lowBatteryCooldownHours);
    logger.info('✅ Low battery notification service started');

    // Start the ATAK/CoT feed server (issue #3691 Phase 3), reading
    // cotFeedEnabled/cotFeedPort from settings. Own try/catch: a bind
    // failure or settings-read error here must never abort the rest of
    // boot (the feed is opt-in and off by default).
    try {
      await cotFeedService.startFromSettings();
    } catch (error) {
      logger.error('Failed to start CoT feed server on startup:', error);
    }

    // Auto-delete-by-distance scheduler is now started per-source inside
    // MeshtasticManager.startDistanceDeleteScheduler() as part of the normal
    // scheduler stagger after configComplete.

    // Note: Virtual node server initialization has been moved to a callback
    // that triggers when config capture completes (see registerConfigCaptureCompleteCallback above)
  } catch (error) {
    logger.error('Failed to connect to Meshtastic node on startup:', error);
    // Virtual node server will still initialize on successful reconnection
    // via the registered callback
  }
}, 1000);

// Telemetry retention purge: once 5s after boot, then hourly. The startup run
// is skipped on a boot that restored a backup (#6354).
startTelemetryPurgeSchedule(databaseService);

// Coverage Report retention sweep (#5277 Phase 1 WP2): hourly purge of RF
// receptions older than the configured coverage_retention_days. The service
// does not auto-start in its constructor (so importing it in a test never
// spins up a live timer) — start() must be called explicitly, here, once,
// after the DB is ready. It schedules its own first sweep 30s after start,
// then hourly (see coverageRetentionService.ts).
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    coverageRetentionService.start();
  } catch (error) {
    logger.error('Error starting Coverage Report retention sweep:', error);
  }
  // Direct RF Contacts (#6210): same shape, own setting (default 30 days).
  try {
    directRfContactsRetentionService.start();
  } catch (error) {
    logger.error('Error starting Direct RF Contacts retention sweep:', error);
  }
  // Walkabout Coverage (#5891): load open sessions; end any past its 2 h cap at
  // startedAt + cap. A restart never starts or re-arms a session.
  try {
    await walkaboutService.init();
  } catch (error) {
    logger.error('Error initialising Walkabout sessions:', error);
  }
  // Coverage import (#5891): drop batches a crash left in `importing`, with their rows.
  try {
    await sweepIncompleteCoverageImports();
  } catch (error) {
    logger.error('Error sweeping incomplete coverage imports:', error);
  }
}, 5000);

// Translation cache (#5520): installs the DB-backed text cache once the DB is
// ready, then prunes it 30s later and hourly (TTL from last use + LRU cap;
// entries referenced by a stored message are never pruned). DB-only.
void (async () => {
  try {
    await databaseService.waitForReady();
    translationCacheService.start();
  } catch (error) {
    logger.error('Error starting translation cache:', error);
  }
})();

// ==========================================
// MeshCore local-node telemetry poller
// ==========================================
// Sample every connected MeshCore COMPANION manager every
// MESHCORE_TELEMETRY_INTERVAL_MS (default 5 minutes). All commands hit the
// locally-attached node only — no RF — so the poller is safe to run on a
// fixed cadence regardless of mesh topology. Exposed back to the request
// handlers as `meshcoreTelemetryPoller` so the Info endpoint can serve the
// last cached snapshot without forcing a synchronous bridge round-trip.
export const meshcoreTelemetryPoller = new MeshCoreTelemetryPoller({
  registry: sourceManagerRegistry,
  database: databaseService,
});
setMeshCoreTelemetryPoller(meshcoreTelemetryPoller);
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    meshcoreTelemetryPoller.start();
    // Run one immediately so the Info page has data without waiting a
    // full interval after first connect.
    meshcoreTelemetryPoller.pollOnce().catch((err) =>
      logger.warn('[MeshCorePoller] Initial poll failed:', err),
    );
  } catch (error) {
    logger.error('Failed to start MeshCore telemetry poller:', error);
  }
}, 7000); // Slightly after the initial telemetry purge so the DB is settled.

// ==========================================
// MeshCore remote-telemetry scheduler
// ==========================================
// Periodically issues `req_telemetry_sync` against each opt-in remote
// node. Unlike the local-node poller above, this DOES transmit on the
// air, so it honours a per-source 60s minimum via the shared
// `MeshCoreManager.lastMeshTxAt` primitive and only fires when a node's
// own `telemetryIntervalMinutes` cadence has elapsed.
export const meshcoreRemoteTelemetryScheduler = new MeshCoreRemoteTelemetryScheduler({
  registry: sourceManagerRegistry,
  database: databaseService,
});
setMeshCoreRemoteTelemetryScheduler(meshcoreRemoteTelemetryScheduler);
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    meshcoreRemoteTelemetryScheduler.start();
  } catch (error) {
    logger.error('Failed to start MeshCore remote-telemetry scheduler:', error);
  }
}, 8000); // After local poller so we never race the first per-manager TX.

// MeshCore v1.19 telemetry subscriptions (#6695): renews push subscriptions
// through the same 60 s mesh-TX floor and stores the pushes as telemetry.
const meshcoreTelemetrySubscriptionService = new MeshCoreTelemetrySubscriptionService({
  registry: sourceManagerRegistry,
  database: databaseService,
});
setMeshCoreTelemetrySubscriptionService(meshcoreTelemetrySubscriptionService);
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    meshcoreTelemetrySubscriptionService.start();
  } catch (error) {
    logger.error('Failed to start MeshCore telemetry subscription service:', error);
  }
}, 9000);

// MeshCore Room Sync Scheduler — periodically re-logins to room servers
// with saved credentials to trigger post push-sync.
const meshcoreRoomSyncScheduler = new MeshCoreRoomSyncScheduler({
  registry: sourceManagerRegistry,
  credentialStore: getMeshCoreCredentialStore(),
});
setMeshCoreRoomSyncScheduler(meshcoreRoomSyncScheduler);
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    meshcoreRoomSyncScheduler.start();
  } catch (error) {
    logger.error('Failed to start MeshCore room-sync scheduler:', error);
  }
}, 10000); // After telemetry scheduler.

// MeshCore Neighbours Scheduler (#4618) — periodically requests each opt-in
// node's neighbour table over RF and fills it into Node Details. Like the
// remote-telemetry scheduler it transmits, so it honours the same per-source
// 60s minimum via the shared `MeshCoreManager.lastMeshTxAt` primitive; its
// per-node cadence lives in a SEPARATE column set (`lastNeighborsRequestAt`)
// so telemetry and neighbours polls never reset each other's timers.
export const meshcoreNeighboursScheduler = new MeshCoreNeighboursScheduler({
  registry: sourceManagerRegistry,
  database: databaseService,
});
setMeshCoreNeighboursScheduler(meshcoreNeighboursScheduler);
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    meshcoreNeighboursScheduler.start();
  } catch (error) {
    logger.error('Failed to start MeshCore neighbours scheduler:', error);
  }
}, 9000); // After telemetry scheduler, before room-sync.

// MeshCore Time-Sync Scheduler (#4916) — periodically pushes the server's wall
// clock to each opt-in remote repeater's RTC via the absolute `time <epoch>`
// verb. The most expensive of the MeshCore schedulers: one sync is 2 packets
// (CLI command + reply) on a remembered admin session (#5785), 4 when a login
// must go first, and at worst 1 + 4 when the remembered session is stale (one
// fresh login, one retry, never more). It therefore honours the
// same per-source 60s minimum through the shared `MeshCoreManager.lastMeshTxAt`
// primitive, and its per-node cadence defaults to 12h with a 1h floor. That
// cadence lives in a THIRD separate column set (`lastTimeSyncAt`, migration
// 156) so time-sync, telemetry, and neighbours never reset one another.
const meshcoreTimeSyncScheduler = new MeshCoreTimeSyncScheduler({
  registry: sourceManagerRegistry,
  database: databaseService,
});
setMeshCoreTimeSyncScheduler(meshcoreTimeSyncScheduler);
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    meshcoreTimeSyncScheduler.start();
  } catch (error) {
    logger.error('Failed to start MeshCore time-sync scheduler:', error);
  }
}, 11000); // Last of the MeshCore schedulers — after room-sync.

// ==========================================
// Version Check (detection / notification only)
// ==========================================
// A single server-side poller checks GitHub for new releases every 6 hours
// (first check ~60s after boot), caches the result for the /version/check
// endpoint, and fires the `upgrade-available` automation event headlessly.
// In-app upgrade *execution* was retired in v4.13 — this never triggers an
// upgrade. Skipped entirely when VERSION_CHECK_DISABLED is set.
setTimeout(async () => {
  try {
    await databaseService.waitForReady();
    versionCheckService.start();
  } catch (error) {
    logger.error('Error starting version-check service:', error);
  }
}, 10 * 1000);

// Create router for API routes
// Import route handlers
import { MC_REACTION_FORMAT_VERSION } from '../utils/meshcoreReactions.js';
import { startMeshCoreMessageNotifications } from './services/meshcoreMessageNotifier.js';
import { startAutomationEngine, reloadAutomations } from './services/automation/automationEngineSingleton.js';
import { startMeshBeaconOfferIngestion } from './services/meshBeaconOfferService.js';
import { meshwarsForwarder } from './services/meshwarsForwarder.js';
import { startAdsbFlightMatching } from './services/adsbMatchService.js';
import { startAircraftPositionRequests } from './services/aircraftPositionRequestService.js';
import { meshcoreMessageFilter } from './services/meshcoreMessageFilter.js';
import { primeMqttNativeIdentityCache } from './services/mqttNative/mqttNativeIdentity.js';
import { startMqttNativeNodeInfoScheduler, stopMqttNativeNodeInfoScheduler } from './services/mqttNative/mqttNativeNodeInfoScheduler.js';
// meshcoreConfigFromSource / ensureMeshCoreManagerStarted moved to bootstrapSources.ts
import { isMeshtasticManager, isMeshCoreManager } from './sourceManagerTypes.js';
import { MeshCoreTelemetryPoller, setMeshCoreTelemetryPoller } from './services/meshcoreTelemetryPoller.js';
import {
  MeshCoreRemoteTelemetryScheduler,
  setMeshCoreRemoteTelemetryScheduler,
} from './services/meshcoreRemoteTelemetryScheduler.js';
import {
  MeshCoreTelemetrySubscriptionService,
  setMeshCoreTelemetrySubscriptionService,
} from './services/meshcoreTelemetrySubscriptionService.js';
import {
  MeshCoreRoomSyncScheduler,
  setMeshCoreRoomSyncScheduler,
} from './services/meshcoreRoomSyncScheduler.js';
import {
  MeshCoreNeighboursScheduler,
  setMeshCoreNeighboursScheduler,
} from './services/meshcoreNeighboursScheduler.js';
import {
  MeshCoreTimeSyncScheduler,
  setMeshCoreTimeSyncScheduler,
} from './services/meshcoreTimeSyncScheduler.js';
import { getMeshCoreCredentialStore } from './services/meshcoreCredentialStore.js';
import embedPublicRoutes from './routes/embedPublicRoutes.js';
import { privacyPublicRouter } from './routes/privacyRoutes.js';
import { firmwareUpdateService } from './services/firmwareUpdateService.js';
import { createApiRouter } from './routes/apiRouter.js';
import { dataPath } from './config/dataDir.js';
import { createGeoJsonRouter } from './routes/geojsonRoutes.js';
import { GeoJsonService } from './services/geojsonService.js';
import { MapStyleService } from './services/mapStyleService.js';
import { createMapStyleRouter } from './routes/mapStyleRoutes.js';
import { scriptsEndpoint, getScriptsDirectory } from './routes/scriptRoutes.js';
import { getScriptSecretStore } from './services/scriptSecretStore.js';
import { describeJsonParseError } from './utils/jsonParseErrorLog.js';
import { setSystemCallbacks } from './routes/systemRoutes.js';
import { publicInstanceRedaction } from './middleware/publicInstanceRedaction.js';

const geojsonDataDir = dataPath('geojson');
const geojsonService = new GeoJsonService(geojsonDataDir);
const geojsonRouter = createGeoJsonRouter(geojsonService);
const mapStyleDataDir = dataPath('styles');
const mapStyleService = new MapStyleService(mapStyleDataDir);
const mapStyleRouter = createMapStyleRouter(mapStyleService);

const apiRouter = createApiRouter({
  geojsonRouter,
  mapStyleRouter,
  includeDebugRoutes: !env.isProduction,
});

// Wire up side-effect callbacks for settingsRoutes
setSettingsCallbacks({
  refreshTileHostnameCache,
  setTracerouteInterval: (interval) =>
    (getPrimaryMeshtasticManager(sourceManagerRegistry) ?? fallbackManager).setTracerouteInterval(interval),
  // Own radio only: the scanner transmits admin probes, so a non-Meshtastic
  // source must never re-arm the primary's scanner (#5375). Each manager
  // reads only its own row, never the global one (#6365).
  applyRemoteAdminScannerInterval: (sourceId) =>
    reapplyRemoteAdminScannerInterval(sourceManagerRegistry, databaseService, sourceId),
  setLocalStatsInterval: (interval, sourceId) => {
    const mgr = sourceId
      ? sourceManagerRegistry.getManager(sourceId)
      : (getPrimaryMeshtasticManager(sourceManagerRegistry) ?? fallbackManager);
    if (mgr && isMeshtasticManager(mgr)) mgr.setLocalStatsInterval(interval);
  },
  applyKeyRepairSettings: (sourceId) =>
    reapplyKeyRepairSettings(sourceManagerRegistry, databaseService, sourceId),
  rescheduleInactiveNodeService: (sourceId) =>
    inactiveNodeNotificationService.reschedule(sourceId),
  stopInactiveNodeService: () => inactiveNodeNotificationService.stop(),
  restartLowBatteryService: (check, cooldown) =>
    lowBatteryNotificationService.start(check, cooldown),
  stopLowBatteryService: () => lowBatteryNotificationService.stop(),
  restartAnnounceScheduler: (sourceId?: string | null) => {
    if (sourceId) {
      const base = sourceManagerRegistry.getManager(sourceId);
      if (base && isMeshtasticManager(base)) base.restartAnnounceScheduler();
    } else {
      for (const mgr of sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager)) {
        mgr.restartAnnounceScheduler();
      }
    }
  },
  restartTimerScheduler: (sourceId?: string | null) => {
    if (sourceId) {
      const base = sourceManagerRegistry.getManager(sourceId);
      if (base && isMeshtasticManager(base)) base.restartTimerScheduler();
    } else {
      for (const mgr of sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager)) {
        mgr.restartTimerScheduler();
      }
    }
  },
  applyScheduleTimezone: () => {
    for (const mgr of sourceManagerRegistry.getAllManagers()) {
      if (isMeshtasticManager(mgr)) {
        mgr.restartAnnounceScheduler();
        mgr.restartTimerScheduler();
      } else if (isMeshCoreManager(mgr)) {
        mgr.applyScheduleTimezone().catch((err: Error) =>
          logger.warn(`Could not apply the schedule time zone to source ${mgr.sourceId}: ${err.message}`));
      }
    }
    reloadAutomations().catch((err: Error) =>
      logger.warn(`Could not apply the schedule time zone to automations: ${err.message}`));
  },
  restartGeofenceEngine: (sourceId?: string | null) => {
    if (sourceId) {
      const base = sourceManagerRegistry.getManager(sourceId);
      if (base && isMeshtasticManager(base)) base.restartGeofenceEngine();
    } else {
      for (const mgr of sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager)) {
        mgr.restartGeofenceEngine();
      }
    }
  },
  setAutomationAirtimeCutoffThreshold: (threshold: number, sourceId?: string | null) => {
    if (sourceId) {
      const base = sourceManagerRegistry.getManager(sourceId);
      if (base && isMeshtasticManager(base)) base.setAutomationAirtimeCutoffThreshold(threshold);
    } else {
      for (const mgr of sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager)) {
        mgr.setAutomationAirtimeCutoffThreshold(threshold);
      }
    }
  },
  setAutomationAirtimeCutoffSource: (source: string, sourceId?: string | null) => {
    if (sourceId) {
      const base = sourceManagerRegistry.getManager(sourceId);
      if (base && isMeshtasticManager(base)) base.setAutomationAirtimeCutoffSource(source);
    } else {
      for (const mgr of sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager)) {
        mgr.setAutomationAirtimeCutoffSource(source);
      }
    }
  },
  setAutomationAirtimeCutoffNeighborMaxHops: (hops: number, sourceId?: string | null) => {
    if (sourceId) {
      const base = sourceManagerRegistry.getManager(sourceId);
      if (base && isMeshtasticManager(base)) base.setAutomationAirtimeCutoffNeighborMaxHops(hops);
    } else {
      for (const mgr of sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager)) {
        mgr.setAutomationAirtimeCutoffNeighborMaxHops(hops);
      }
    }
  },
  setAutomationAirtimeCutoffNeighborSelection: (selection: { mode?: string; sampleCount?: number | string; nodes?: unknown }, sourceId?: string | null) => {
    if (sourceId) {
      const base = sourceManagerRegistry.getManager(sourceId);
      if (base && isMeshtasticManager(base)) base.setAutomationAirtimeCutoffNeighborSelection(selection);
    } else {
      for (const mgr of sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager)) {
        mgr.setAutomationAirtimeCutoffNeighborSelection(selection);
      }
    }
  },
  handleAutoWelcomeEnabled: () => { databaseService.handleAutoWelcomeEnabledAsync().catch(() => {}); return 0; },
  invalidateHtmlCache,
  setDiscardInvalidPositions: (enabled) => setDiscardInvalidPositions(enabled),
  setNoIndexEnabled: (enabled) => setNoIndexEnabled(enabled),
  // Auto-delete-by-distance is per-source (#3901): route the restart/stop to
  // the owning source manager so each source schedules against its own settings.
  // There is no global singleton — a null sourceId is a no-op. A save re-arms
  // from the persisted last run; it never triggers a run (#6365).
  restartAutoDeleteByDistanceService: (sourceId?: string | null) =>
    restartDistanceDeleteAfterSave(sourceManagerRegistry, sourceId),
  stopAutoDeleteByDistanceService: (sourceId?: string | null) =>
    stopDistanceDeleteAfterSave(sourceManagerRegistry, sourceId),
  // MeshCore receive-only (#4547): push the freshly-saved flag into the
  // manager's sync cache immediately, rather than waiting for a reconnect.
  refreshMeshcoreReceiveOnly: (sourceId: string) => {
    const mgr = sourceManagerRegistry.getManager(sourceId);
    if (mgr && isMeshCoreManager(mgr)) void mgr.refreshReceiveOnly();
  },
  // Event-driven Auto Traceroute (#6740): the manager caches the setting so
  // its RX path does no DB read. A global save (null) refreshes every
  // Meshtastic source, since unset per-source values fall back to it.
  refreshTracerouteEventDriven: (sourceId?: string | null) => {
    const managers = sourceId
      ? [sourceManagerRegistry.getManager(sourceId)]
      : sourceManagerRegistry.getAllManagers();
    for (const mgr of managers) {
      if (mgr && isMeshtasticManager(mgr)) {
        mgr.refreshTracerouteEventDrivenSettings().catch((err) =>
          logger.warn('Failed to refresh event-driven traceroute settings:', err));
      }
    }
  },
  // ATAK/CoT Phase 3 (issue #3691): global singleton, not per-source.
  restartCotFeed: () => { void cotFeedService.startFromSettings(); },
  stopCotFeed: () => { void cotFeedService.stop(); },
});

// Wire up side-effect callbacks for systemRoutes (server-lifecycle shutdown).
// gracefulShutdown is a hoisted function declaration defined later in this file.
setSystemCallbacks({
  gracefulShutdown,
});

// Note: GET/POST/DELETE/etc /nodes routes (incl. /auto-favorite/status and
// /auto-ping/stop/:nodeNum) are in routes/nodesRoutes.ts

// Note: GET/POST/DELETE /settings routes are in routes/settingsRoutes.ts

// Public endpoint to list available scripts (no CSRF or auth required).
// Implementation lives in ./routes/scriptRoutes.ts (imported as scriptsEndpoint)
// and is mounted directly on the app below to bypass the apiRouter's CSRF guard.
if (BASE_URL) {
  app.get(`${BASE_URL}/api/scripts`, apiLimiter, scriptsEndpoint);
}
app.get('/api/scripts', apiLimiter, scriptsEndpoint);


// Public privacy disclosure API (#5156) — must come BEFORE apiRouter so an
// anonymous visitor (and the tokenless embed bundle) can fetch the policy
// links and document bodies without auth or a CSRF token. The router declares
// only /links and /documents/:slug, so /api/privacy/admin/* falls through to
// the authenticated router mounted above.
if (BASE_URL) {
  app.use(`${BASE_URL}/api/privacy`, privacyPublicRouter);
}
app.use('/api/privacy', privacyPublicRouter);

// Public embed config API (must come BEFORE apiRouter to avoid rate limiter and CSRF)
// CSP middleware is applied per-route inside the router (needs req.params.profileId)
if (BASE_URL) {
  app.use(`${BASE_URL}/api/embed`, publicInstanceRedaction({ forceAnonymous: true }), embedPublicRoutes);
}
app.use('/api/embed', publicInstanceRedaction({ forceAnonymous: true }), embedPublicRoutes);

// MCP server (ENABLE_MCP_SERVER, off by default). Top-level rather than under
// apiRouter: its own limiter instead of apiLimiter, and Bearer-only auth (no
// session, no CSRF). Must come before static file serving.
if (env.mcpServerEnabled) {
  app.use(`${BASE_URL}/mcp`, mcpLimiter, requireAPIToken(), mcpRouter);
  logger.info(`🤖 MCP server enabled at ${BASE_URL}/mcp (read-only tools, API token auth)`);
}

// Mount API router - this must come before static file serving
// Apply rate limiting and CSRF protection to all API routes (except csrf-token endpoint)
if (BASE_URL) {
  app.use(`${BASE_URL}/api`, apiLimiter, csrfProtection, apiRouter);
} else {
  app.use('/api', apiLimiter, csrfProtection, apiRouter);
}

// Static asset + SPA-catch-all serving (implementation moved to
// staticServing.ts as part of #3502 PR3 composition-root teardown).
// Must come after the API router mount above.
configureStaticServing(app);

// Error handling middleware
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Handle JSON parsing errors with a helpful message
  if (err instanceof SyntaxError && 'body' in err) {
    // Not err.message: it can quote the body (see describeJsonParseError).
    logger.warn(describeJsonParseError(err));
    return res.status(400).json({
      error: 'Bad Request',
      message: 'Invalid JSON in request body. Please check your JSON syntax.',
    });
  }

  logger.error('Unhandled error:', err);
  res.status(500).json({
    error: 'Internal server error',
    message: env.isDevelopment ? err.message : 'Something went wrong',
  });
});

// Graceful shutdown
process.on('SIGINT', () => {
  gracefulShutdown('SIGINT received');
});

// Graceful shutdown function
let isShuttingDown = false;
function gracefulShutdown(reason: string, exitCode = 0): void {
  if (isShuttingDown) {
    logger.warn(`🛑 Shutdown already in progress — ignoring duplicate request: ${reason}`);
    return;
  }
  isShuttingDown = true;
  logger.info(`🛑 Initiating graceful shutdown: ${reason} (exit ${exitCode})`);

  // #5101 P3 WP3: start the transport-traffic writer's stop() right away,
  // while the DB is still open. Do NOT wait for server.close() first — it
  // waits for every open client connection (R11), which could starve the
  // writer's final checkpoint of its 3s budget below.
  const trafficStopped = transportTrafficService.stop();

  const shutdownDependencies = async (): Promise<void> => {
    // Stop the ATAK/CoT feed server (issue #3691 Phase 3): closes the TCP
    // listener and destroys connected client sockets. Fire-and-forget —
    // stop() is async (waits on server.close()'s callback) but shutdown must
    // not block on it; process.exit() below tears down any open sockets
    // regardless, this just gives it a clean chance to do so first.
    try {
      void cotFeedService.stop();
    } catch (error) {
      logger.error('Error stopping CoT feed server:', error);
    }

    aircraftAgeOutScheduler.shutdown();
    lookupOnlyRetentionScheduler.shutdown();
    translationCacheService.stop();
    stopMqttNativeNodeInfoScheduler();

    // Disconnect from Meshtastic
    try {
      (getPrimaryMeshtasticManager(sourceManagerRegistry) ?? fallbackManager).disconnect();
      logger.debug('✅ Meshtastic connection closed');
    } catch (error) {
      logger.error('Error disconnecting from Meshtastic:', error);
    }

    // #6010: tell the LAN the Virtual Nodes are going away, so apps drop them
    // from their device lists now and not when the records expire. Bounded.
    try {
      await Promise.race([
        mdnsAnnouncer.withdrawAll(),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } catch (error) {
      logger.warn('Error withdrawing mDNS announcements:', error);
    }

    // #5408: write pending MeshCore Ignore / Block hit counts before the DB
    // closes. Bounded; a few lost counts are acceptable.
    try {
      await Promise.race([
        meshcoreMessageFilter.flushAsync(),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } catch (error) {
      logger.warn('Error flushing MeshCore filter hit counts:', error);
    }

    // #6210: write coalesced Direct RF Contacts counts before the DB closes.
    try {
      await Promise.race([
        flushDirectRfContacts(),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } catch (error) {
      logger.warn('Error flushing Direct RF Contacts:', error);
    }

    // #5729: send Apprise / desktop notifications still inside their 5 s
    // collect hold, so a clean restart loses none. Bounded like the flushes above.
    try {
      await Promise.race([
        notificationHold.flushAll(),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } catch (error) {
      logger.warn('Error flushing held notifications:', error);
    }

    // #5101 P3 WP3: give the transport-traffic writer's final checkpoint up
    // to 3s to land before the DB closes. The outer 10s forced-exit timer
    // below still bounds the whole shutdown sequence regardless.
    await Promise.race([trafficStopped, new Promise((resolve) => setTimeout(resolve, 3000))]);

    // Close database connections
    try {
      databaseService.close();
      logger.debug('✅ Database connections closed');
    } catch (error) {
      logger.error('Error closing database:', error);
    }

    logger.info('✅ Graceful shutdown complete');
    process.exit(exitCode);
  };

  // SIGTERM can arrive during startup (e.g. while long migrations run on a
  // big MySQL telemetry table) before app.listen() has assigned `server`.
  // Don't crash on undefined here — just close the rest and exit.
  if (server) {
    server.close(() => {
      logger.debug('✅ HTTP server closed');
      void shutdownDependencies();
    });
  } else {
    logger.info('HTTP server not yet started — skipping server.close()');
    void shutdownDependencies();
  }

  // Force shutdown after 10 seconds if graceful shutdown hangs
  setTimeout(() => {
    logger.warn('⚠️ Graceful shutdown timeout - forcing exit');
    process.exit(1);
  }, 10000);
}

process.on('SIGTERM', () => {
  gracefulShutdown('SIGTERM received');
});

// Last-resort handlers: log full context and route through gracefulShutdown (exit 1).
installProcessSafetyNet({ shutdown: gracefulShutdown });

// Run the auto-responder-trigger channel-backfill migration on startup
// (implementation moved to services/autoResponderTriggerMigration.ts).
void migrateAutoResponderTriggers();

// Module-level server variable for graceful shutdown
let server: ReturnType<typeof app.listen>;

// Wrap server startup in async IIFE to wait for database before accepting requests
void (async () => {
  try {
    // Wait for database initialization to complete BEFORE starting server
    // This is critical for PostgreSQL/MySQL where Drizzle repositories are initialized async
    await databaseService.waitForReady();
    logger.info('✅ Database ready, starting HTTP server...');
  } catch (error) {
    logger.error('❌ Database initialization failed:', error);
    process.exit(1);
  }

  // Eagerly load Meshtastic protobuf definitions so source-independent routes
  // (e.g. /api/channels/decode-url) work even before any source manager has started.
  try {
    const { loadProtobufDefinitions } = await import('./protobufLoader.js');
    await loadProtobufDefinitions();
    logger.info('✅ Protobuf definitions loaded');
  } catch (error) {
    logger.error('❌ Failed to load protobuf definitions:', error);
  }

  // Eagerly populate embed origins cache so first CORS check works
  refreshEmbedOriginsCache();

  // Load the public-instance config before listening so no request can be
  // served unredacted while the cache is still empty (#5156).
  await reloadPublicInstanceConfig();

  // host undefined -> net.Server binds every interface, as before
  server = app.listen({ port: PORT, host: env.bindAddress }, () => {
    logger.debug(`MeshMonitor server running on ${env.bindAddress ?? '*'}:${PORT}`);
    logger.debug(`Environment: ${env.nodeEnv}`);

    // Initialize WebSocket server for real-time updates
    initializeWebSocket(server, sessionMiddleware);

    // Start firmware release polling (periodic GitHub checks)
    firmwareUpdateService.startPolling();

    // Send server start notification
    void (async () => {
      try {
        const enabledFeatures: string[] = ['WebSocket']; // WebSocket is always enabled
      if (env.oidcEnabled) enabledFeatures.push('OIDC');
      if (env.accessLogEnabled) enabledFeatures.push('Access Logging');
      if (pushNotificationService.isAvailable()) enabledFeatures.push('Web Push');
      if (appriseNotificationService.isAvailable()) enabledFeatures.push('Apprise');

      // Phase C: dispatch server-start per source so per-source subscribers/permissions apply
      const enabledSources = await databaseService.sources.getEnabledSources();
      if (enabledSources.length === 0) {
        logger.debug('No enabled sources — skipping server-start notification');
      }
      for (const src of enabledSources) {
        await serverEventNotificationService.notifyServerStart(
          { version: packageJson.version, features: enabledFeatures },
          src.id,
          src.name
        );
      }
    } catch (error) {
      logger.error('Failed to send server start notification:', error);
    }
  })();

  // Log environment variable sources in development
  if (env.isDevelopment) {
    logger.debug(
      `🔧 Meshtastic Node IP: ${env.meshtasticNodeIp} ${
        env.meshtasticNodeIpProvided ? '📄 (from .env)' : '⚙️ (default)'
      }`
    );
    logger.debug(
      `🔧 Meshtastic TCP Port: ${env.meshtasticTcpPort} ${
        env.meshtasticTcpPortProvided ? '📄 (from .env)' : '⚙️ (default)'
      }`
    );

    // Log scripts directory location in development
    const scriptsDir = getScriptsDirectory();
    logger.debug(`📜 Auto-responder scripts directory: ${scriptsDir}`);

    // Check if directory has any scripts
    try {
      const files = fs.readdirSync(scriptsDir);
      const scriptFiles = files.filter(file => {
        const ext = path.extname(file).toLowerCase();
        return ['.js', '.mjs', '.py', '.sh'].includes(ext);
      });

      if (scriptFiles.length > 0) {
        logger.debug(`   Found ${scriptFiles.length} script(s): ${scriptFiles.join(', ')}`);
      } else {
        logger.debug(`   No scripts found. Place your test scripts (.js, .mjs, .py, .sh) in this directory`);
      }
    } catch (error) {
      logger.warn(`   Could not read scripts directory: ${error}`);
    }
  }
  });

  // Configure server timeouts to prevent hanging requests
  // Requests still running at this point get a 504 from respondOnSocketTimeout()
  // rather than a dropped socket; slow radio routes raise it with extendRequestTimeout().
  server.setTimeout(DEFAULT_REQUEST_TIMEOUT_MS);
  server.keepAliveTimeout = 65000; // 65 seconds (must be > setTimeout)
  server.headersTimeout = 66000; // 66 seconds (must be > keepAliveTimeout)
})();
