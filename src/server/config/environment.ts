/**
 * Centralized Environment Configuration
 *
 * Single source of truth for all environment variables and their defaults.
 * Parses environment variables once at startup, validates them, and provides
 * type-safe access with provenance tracking (whether explicitly set or defaulted).
 *
 * Benefits:
 * - Prevents inconsistent default handling across files
 * - Makes it obvious what can be configured
 * - Tracks whether values were explicitly provided or defaulted
 * - Centralizes validation and warnings
 */

import crypto from 'crypto';
import path from 'path';
import { logger } from '../../utils/logger.js';
import { getDataDir, getDefaultDatabasePath, getDefaultAccessLogPath } from './dataDir.js';
import { parseVirtualNodeEnv } from './virtualNodeEnv.js';
import { parseMdnsEnv } from './mdnsEnv.js';
import { parseMeshCoreDefaultEnv, type MeshCoreDefaultEnv } from './meshcoreEnv.js';

/**
 * Parse boolean environment variable
 * - undefined → defaultValue
 * - 'true' (case-insensitive) → true
 * - 'false' (case-insensitive) → false
 * - anything else → defaultValue with warning
 */
function parseBoolean(
  name: string,
  envValue: string | undefined,
  defaultValue: boolean
): { value: boolean; wasProvided: boolean } {
  if (envValue === undefined) {
    return { value: defaultValue, wasProvided: false };
  }

  const normalized = envValue.trim().toLowerCase();

  if (normalized === 'true') {
    return { value: true, wasProvided: true };
  }

  if (normalized === 'false') {
    return { value: false, wasProvided: true };
  }

  logger.warn(`⚠️  Invalid ${name} value: "${envValue}". Expected 'true' or 'false'. Using default: ${defaultValue}`);
  return { value: defaultValue, wasProvided: false };
}

/**
 * Parse integer environment variable
 */
function parseInt32(
  name: string,
  envValue: string | undefined,
  defaultValue: number
): { value: number; wasProvided: boolean } {
  if (envValue === undefined) {
    return { value: defaultValue, wasProvided: false };
  }

  const parsed = parseInt(envValue, 10);
  if (isNaN(parsed)) {
    logger.warn(`⚠️  Invalid ${name} value: "${envValue}". Expected integer. Using default: ${defaultValue}`);
    return { value: defaultValue, wasProvided: false };
  }

  return { value: parsed, wasProvided: true };
}

/**
 * Parse a positive integer environment variable.
 */
function parsePositiveInt(
  name: string,
  envValue: string | undefined,
  defaultValue: number
): { value: number; wasProvided: boolean } {
  const parsed = parseInt32(name, envValue, defaultValue);
  if (parsed.value < 1) {
    logger.warn(`⚠️  Invalid ${name} value: "${envValue}". Expected positive integer. Using default: ${defaultValue}`);
    return { value: defaultValue, wasProvided: false };
  }
  return parsed;
}

/**
 * Parse a rate limit environment variable.
 * Accepts positive integers (normal limit), or special values to disable:
 *   "unlimited" (case-insensitive), "0", "-1" → returns 0 (sentinel for disabled)
 * In express-rate-limit v7+, max:0 blocks all requests, so callers must
 * use `skip: () => true` when the value is 0.
 */
function parseRateLimit(
  name: string,
  envValue: string | undefined,
  defaultValue: number
): { value: number; wasProvided: boolean } {
  if (envValue === undefined) {
    return { value: defaultValue, wasProvided: false };
  }

  const trimmed = envValue.trim();

  // Special "unlimited" keyword (case-insensitive)
  if (trimmed.toLowerCase() === 'unlimited') {
    logger.info(`ℹ️  ${name} set to "unlimited" — rate limiting disabled for this category`);
    return { value: 0, wasProvided: true };
  }

  const parsed = parseInt(trimmed, 10);
  if (isNaN(parsed)) {
    logger.warn(`⚠️  Invalid ${name} value: "${envValue}". Expected integer or "unlimited". Using default: ${defaultValue}`);
    return { value: defaultValue, wasProvided: false };
  }

  // 0 or negative → treat as "disable"
  if (parsed <= 0) {
    logger.info(`ℹ️  ${name} set to ${parsed} — rate limiting disabled for this category`);
    return { value: 0, wasProvided: true };
  }

  return { value: parsed, wasProvided: true };
}

/**
 * Parse trust proxy setting
 * Supports: 'true', 'false' (case-insensitive), numbers (1, 2, etc.), or IP/CIDR strings
 * See: https://expressjs.com/en/guide/behind-proxies.html
 */
function parseTrustProxy(
  _name: string,
  envValue: string | undefined,
  defaultValue: boolean | number | string
): { value: boolean | number | string; wasProvided: boolean } {
  if (envValue === undefined) {
    return { value: defaultValue, wasProvided: false };
  }

  const trimmed = envValue.trim();

  // Handle boolean values (case-insensitive: TRUE, False, etc.)
  if (trimmed.toLowerCase() === 'true') {
    return { value: true, wasProvided: true };
  }
  if (trimmed.toLowerCase() === 'false') {
    return { value: false, wasProvided: true };
  }

  // Handle numeric values (1, 2, etc.) — whole-string match only, so IP
  // addresses like "10.0.0.0/8" aren't truncated to their leading digits
  if (/^\d+$/.test(trimmed)) {
    return { value: parseInt(trimmed, 10), wasProvided: true };
  }

  // Otherwise treat as string (IP address or CIDR notation)
  return { value: trimmed, wasProvided: true };
}

/** Header families proxy auth can read (#6652). */
export const PROXY_AUTH_PROVIDERS = ['auto', 'cloudflare', 'oauth2-proxy', 'generic'] as const;
export type ProxyAuthProvider = typeof PROXY_AUTH_PROVIDERS[number];

/**
 * Parse string with allowed values
 */
function parseEnum<T extends string>(
  name: string,
  envValue: string | undefined,
  allowedValues: readonly T[],
  defaultValue: T
): { value: T; wasProvided: boolean } {
  if (envValue === undefined) {
    return { value: defaultValue, wasProvided: false };
  }

  if (allowedValues.includes(envValue as T)) {
    return { value: envValue as T, wasProvided: true };
  }

  logger.warn(`⚠️  Invalid ${name} value: "${envValue}". Allowed values: ${allowedValues.join(', ')}. Using default: ${defaultValue}`);
  return { value: defaultValue, wasProvided: false };
}

// ENABLE_VIRTUAL_NODE / VIRTUAL_NODE_PORT parsing lives in its own module so
// the migrations can use it without importing (or mocking) this file.
export {
  DEFAULT_MESHTASTIC_VIRTUAL_NODE_PORT,
  parseVirtualNodeEnv,
  type VirtualNodeEnvConfig,
} from './virtualNodeEnv.js';

/** Shortest password MeshMonitor accepts anywhere (see auth/localAuth.ts). */
export const MIN_ADMIN_PASSWORD_LENGTH = 8;

/**
 * Parse ADMIN_PASSWORD (#5874): the first admin's password, used only when
 * that admin is seeded. Empty or too-short values fall back to the default
 * with a warning. The value is never logged.
 */
export function parseAdminPassword(
  envValue: string | undefined,
  warn: (msg: string) => void = () => {}
): { value: string | undefined; wasProvided: boolean } {
  if (envValue === undefined) return { value: undefined, wasProvided: false };
  if (envValue.trim().length === 0) {
    warn('⚠️  ADMIN_PASSWORD is set but empty. Ignoring it; the first admin gets the default password.');
    return { value: undefined, wasProvided: false };
  }
  if (envValue.length < MIN_ADMIN_PASSWORD_LENGTH) {
    warn(`⚠️  ADMIN_PASSWORD is shorter than ${MIN_ADMIN_PASSWORD_LENGTH} characters. Ignoring it; the first admin gets the default password.`);
    return { value: undefined, wasProvided: false };
  }
  return { value: envValue, wasProvided: true };
}

/**
 * Environment configuration interface
 */
export interface EnvironmentConfig {
  // Node environment
  nodeEnv: 'production' | 'development';
  nodeEnvProvided: boolean;
  isDevelopment: boolean;
  isProduction: boolean;

  // Server
  port: number;
  portProvided: boolean;
  bindAddress: string | undefined;
  baseUrl: string;
  baseUrlProvided: boolean;
  allowedOrigins: string[];
  allowedOriginsProvided: boolean;
  iframeAllowedOrigins: string[];
  iframeAllowedOriginsProvided: boolean;
  trustProxy: boolean | number | string;
  trustProxyProvided: boolean;
  versionCheckDisabled: boolean;

  // Session/Security
  sessionSecret: string;
  sessionSecretProvided: boolean;
  sessionCookieName: string;
  sessionCookieNameProvided: boolean;
  sessionMaxAge: number;
  sessionMaxAgeProvided: boolean;
  sessionRolling: boolean;
  sessionRollingProvided: boolean;
  cookieSecure: boolean;
  cookieSecureProvided: boolean;
  cookieSameSite: 'strict' | 'lax' | 'none';
  cookieSameSiteProvided: boolean;

  // Database
  databasePath: string;
  databasePathProvided: boolean;
  databaseUrl: string | undefined;
  databaseUrlProvided: boolean;
  databaseType: 'sqlite' | 'postgres' | 'mysql';
  tracerouteHistoryLimit: number;
  tracerouteHistoryLimitProvided: boolean;

  // Meshtastic
  meshtasticNodeIp: string;
  meshtasticNodeIpProvided: boolean;
  meshtasticTcpPort: number;
  meshtasticTcpPortProvided: boolean;
  meshtasticStaleConnectionTimeout: number;
  meshtasticStaleConnectionTimeoutProvided: boolean;
  meshtasticConnectTimeoutMs: number;
  meshtasticConnectTimeoutMsProvided: boolean;
  meshtasticReconnectInitialDelayMs: number;
  meshtasticReconnectInitialDelayMsProvided: boolean;
  meshtasticReconnectMaxDelayMs: number;
  meshtasticReconnectMaxDelayMsProvided: boolean;
  meshtasticModuleConfigDelayMs: number;
  meshtasticModuleConfigDelayMsProvided: boolean;
  // First-boot Virtual Node for the Default source (#5874)
  virtualNodeEnabled: boolean;
  virtualNodeEnabledProvided: boolean;
  virtualNodePort: number;
  virtualNodePortProvided: boolean;
  /** First-boot MeshCore default source from MESHCORE_* (#5874). */
  meshcoreDefault: MeshCoreDefaultEnv;
  timezone: string;
  timezoneProvided: boolean;

  // OIDC
  oidcIssuer: string | undefined;
  oidcIssuerProvided: boolean;
  oidcClientId: string | undefined;
  oidcClientIdProvided: boolean;
  oidcClientSecret: string | undefined;
  oidcClientSecretProvided: boolean;
  oidcRedirectUri: string | undefined;
  oidcRedirectUriProvided: boolean;
  oidcScopes: string;
  oidcScopesProvided: boolean;
  oidcAutoCreateUsers: boolean;
  oidcAutoCreateUsersProvided: boolean;
  oidcAllowHttp: boolean;
  oidcAllowHttpProvided: boolean;
  oidcEnabled: boolean;
  // Native OIDC group → role mapping (no proxy required)
  oidcGroupsClaim: string;
  oidcGroupsClaimProvided: boolean;
  oidcAdminGroups: string[];
  oidcAllowedGroups: string[];

  // Authentication
  disableLocalAuth: boolean;
  disableLocalAuthProvided: boolean;
  disableAnonymous: boolean;
  disableAnonymousProvided: boolean;
  adminUsername: string;
  adminUsernameProvided: boolean;
  /** First-admin password from ADMIN_PASSWORD (#5874). Never log this. */
  adminPassword: string | undefined;
  adminPasswordProvided: boolean;

  // Passkeys / WebAuthn (#5841). Both optional: when unset the RP ID and
  // origin come from each request (req.hostname / req.protocol).
  webauthnRpId: string | undefined;
  webauthnRpIdProvided: boolean;
  webauthnOrigins: string[];
  webauthnOriginsProvided: boolean;

  // Proxy Authentication
  proxyAuthEnabled: boolean;
  proxyAuthEnabledProvided: boolean;
  proxyAuthAutoProvision: boolean;
  proxyAuthAutoProvisionProvided: boolean;
  proxyAuthAdminGroups: string[];
  proxyAuthAdminEmails: string[];
  proxyAuthNormalUserGroups: string[];
  proxyAuthJwtGroupsClaim: string;
  proxyAuthHeaderEmail: string | undefined;
  proxyAuthHeaderGroups: string | undefined;
  /** Which header family proxy auth reads (#6652). 'auto' tries all three in priority order. */
  proxyAuthProvider: ProxyAuthProvider;
  proxyAuthProviderProvided: boolean;
  proxyAuthLogoutUrl: string | undefined;
  proxyAuthAuditLogging: boolean;
  proxyAuthAuditLoggingProvided: boolean;

  // Rate Limiting
  rateLimitApi: number;
  rateLimitApiProvided: boolean;
  rateLimitAuth: number;
  rateLimitAuthProvided: boolean;
  rateLimitMessages: number;
  /** ENABLE_MCP_SERVER: mount the read-only MCP server at /mcp (default off). */
  mcpServerEnabled: boolean;
  /** RATE_LIMIT_MCP: MCP requests per minute per IP (0 = unlimited). */
  rateLimitMcp: number;
  rateLimitMessagesProvided: boolean;
  rateLimitTranslate: number;
  rateLimitTranslateProvided: boolean;
  /**
   * RATE_LIMIT_MESHCORE_DEVICE: MeshCore device operations (remote console,
   * ping, telemetry, login, ...) per minute per client. Always > 0: these
   * routes transmit over RF, so "unlimited" is refused.
   */
  rateLimitMeshcoreDevice: number;
  rateLimitMeshcoreDeviceProvided: boolean;

  // Push Notifications (VAPID)
  vapidPublicKey: string | undefined;
  vapidPublicKeyProvided: boolean;
  vapidPrivateKey: string | undefined;
  vapidPrivateKeyProvided: boolean;
  vapidSubject: string | undefined;
  vapidSubjectProvided: boolean;
  pushNotificationTtl: number;
  pushNotificationTtlProvided: boolean;

  // Access Logging (for fail2ban)
  accessLogEnabled: boolean;
  accessLogEnabledProvided: boolean;
  accessLogPath: string;
  accessLogPathProvided: boolean;
  accessLogFormat: 'combined' | 'common' | 'tiny';
  accessLogFormatProvided: boolean;

  // Logging
  logLevel: 'trace' | 'debug' | 'info' | 'warn' | 'error';
  logLevelProvided: boolean;

  // Branding (login page customization)
  customTitle: string | undefined;
  customTitleProvided: boolean;
  customLogoUrl: string | undefined;
  customLogoUrlProvided: boolean;
}

/**
 * Parse and validate all environment variables
 */
export function loadEnvironmentConfig(): EnvironmentConfig {
  // Node environment
  const nodeEnv = parseEnum('NODE_ENV', process.env.NODE_ENV, ['production', 'development'] as const, 'development');

  // Server
  const port = parseInt32('PORT', process.env.PORT, 3001);
  // BIND_ADDRESS: unset = every interface (unchanged default; Docker port mapping
  // needs it). 127.0.0.1 keeps a bare-metal install behind its proxy only. Not
  // named HOST: zsh and some containers export HOST as the hostname.
  const bindAddress = process.env.BIND_ADDRESS?.trim() || undefined;

  // BASE_URL validation and normalization
  const baseUrlRaw = process.env.BASE_URL;
  let baseUrl = baseUrlRaw || '';
  let baseUrlProvided = baseUrlRaw !== undefined;

  // Ensure BASE_URL starts with /
  if (baseUrl && !baseUrl.startsWith('/')) {
    logger.warn(`BASE_URL should start with '/'. Fixing: ${baseUrl} -> /${baseUrl}`);
    baseUrl = `/${baseUrl}`;
  }

  // Validate against path traversal attempts
  if (baseUrl.includes('../') || baseUrl.includes('..\\') || baseUrl.includes('/..')) {
    logger.error(`Invalid BASE_URL: path traversal detected in '${baseUrl}'. Using default.`);
    baseUrl = '';
    baseUrlProvided = false;
  }

  // Remove all trailing slashes (`/foo//` -> `/foo`, `//` -> '')
  baseUrl = baseUrl.replace(/\/+$/, '');

  // Validate URL path segments
  if (baseUrl) {
    const segments = baseUrl.split('/').filter(Boolean);
    const validSegment = /^[a-zA-Z0-9-_]+$/;

    // Check each segment for invalid characters. A `..` segment cannot reach
    // this point: baseUrl starts with '/' by now, so every `..` segment is
    // preceded by '/' and the `/..` traversal check above already rejected it.
    for (const segment of segments) {
      if (!validSegment.test(segment)) {
        logger.warn(`BASE_URL contains invalid characters in segment: ${segment}. Only alphanumeric, hyphens, and underscores are allowed.`);
      }
    }

    // Log multi-segment paths for visibility
    if (baseUrl && segments.length > 1) {
      logger.debug(`Using multi-segment BASE_URL: ${baseUrl} (${segments.length} segments)`);
    }
  }

  const allowedOriginsRaw = process.env.ALLOWED_ORIGINS;
  const allowedOrigins = {
    value: allowedOriginsRaw
      ? allowedOriginsRaw.split(',').map(o => o.trim()).filter(o => o.length > 0)
      : ['http://localhost:8080', 'http://localhost:3001'],
    wasProvided: allowedOriginsRaw !== undefined
  };
  const iframeAllowedOriginsRaw = process.env.IFRAME_ALLOWED_ORIGINS;
  const iframeAllowedOrigins = {
    value: iframeAllowedOriginsRaw
      ? iframeAllowedOriginsRaw.split(',').map(o => o.trim()).filter(o => o.length > 0)
      : [],
    wasProvided: iframeAllowedOriginsRaw !== undefined
  };
  const trustProxy = parseTrustProxy('TRUST_PROXY', process.env.TRUST_PROXY, false);

  // Session/Security
  const sessionSecretRaw = process.env.SESSION_SECRET;
  let sessionSecret: string;
  let sessionSecretProvided: boolean;

  if (sessionSecretRaw) {
    sessionSecret = sessionSecretRaw;
    sessionSecretProvided = true;
  } else {
    // Auto-generate SESSION_SECRET with warning in production
    sessionSecret = crypto.randomBytes(32).toString('hex');
    sessionSecretProvided = false;

    if (nodeEnv.value === 'production') {
      logger.warn('');
      logger.warn('═══════════════════════════════════════════════════════════');
      logger.warn('⚠️  SESSION_SECRET NOT SET - USING AUTO-GENERATED SECRET');
      logger.warn('═══════════════════════════════════════════════════════════');
      logger.warn('   For basic/home use, this is OK. Sessions will work.');
      logger.warn('   ');
      logger.warn('   For production deployments with HTTPS, set SESSION_SECRET:');
      logger.warn('   SESSION_SECRET=$(openssl rand -hex 32)');
      logger.warn('   ');
      logger.warn('   ⚠️  Sessions will be reset on each container restart!');
      logger.warn('═══════════════════════════════════════════════════════════');
      logger.warn('');
    }
  }

  const sessionCookieName = {
    value: process.env.SESSION_COOKIE_NAME || 'meshmonitor.sid',
    wasProvided: process.env.SESSION_COOKIE_NAME !== undefined
  };
  const sessionMaxAge = parseInt32('SESSION_MAX_AGE', process.env.SESSION_MAX_AGE, 86400000); // 24 hours
  const sessionRolling = parseBoolean('SESSION_ROLLING', process.env.SESSION_ROLLING, true); // Reset session expiry on activity
  const cookieSecure = parseBoolean('COOKIE_SECURE', process.env.COOKIE_SECURE, false);
  const cookieSameSite = parseEnum('COOKIE_SAMESITE', process.env.COOKIE_SAMESITE, ['strict', 'lax', 'none'] as const, 'lax');

  // Warn about COOKIE_SECURE defaults
  if (!cookieSecure.wasProvided && nodeEnv.value === 'production') {
    logger.warn('⚠️  COOKIE_SECURE not set - defaulting to false for HTTP compatibility');
    logger.warn('   If using HTTPS, set COOKIE_SECURE=true for better security');
  }

  // Warn about potential secure cookie issues
  if (cookieSecure.value && nodeEnv.value !== 'production') {
    logger.warn('');
    logger.warn('═══════════════════════════════════════════════════════════');
    logger.warn('⚠️  COOKIE CONFIGURATION WARNING');
    logger.warn('═══════════════════════════════════════════════════════════');
    logger.warn('   Secure cookies are enabled but NODE_ENV is not "production".');
    logger.warn('   ');
    logger.warn('   If you\'re accessing via HTTP (not HTTPS), session cookies');
    logger.warn('   will NOT be sent by the browser, causing authentication to fail.');
    logger.warn('   ');
    logger.warn('   Solutions:');
    logger.warn('   1. Access the application via HTTPS');
    logger.warn('   2. Set COOKIE_SECURE=false for HTTP access (less secure)');
    logger.warn('   3. Set NODE_ENV=production only if using HTTPS');
    logger.warn('═══════════════════════════════════════════════════════════');
    logger.warn('');
  }

  // Database
  const databasePath = {
    value: process.env.DATABASE_PATH || getDefaultDatabasePath(),
    wasProvided: process.env.DATABASE_PATH !== undefined
  };

  // DATABASE_URL for PostgreSQL support
  const databaseUrl = {
    value: process.env.DATABASE_URL,
    wasProvided: process.env.DATABASE_URL !== undefined
  };

  // Determine database type from DATABASE_URL
  let databaseType: 'sqlite' | 'postgres' | 'mysql' = 'sqlite';
  if (databaseUrl.value) {
    const url = databaseUrl.value.toLowerCase();
    if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
      databaseType = 'postgres';
      logger.info('📦 Database: PostgreSQL (configured via DATABASE_URL)');
    } else if (url.startsWith('mysql://') || url.startsWith('mariadb://')) {
      databaseType = 'mysql';
      logger.info('📦 Database: MySQL/MariaDB (configured via DATABASE_URL)');
    } else {
      logger.warn(`⚠️  DATABASE_URL provided but not recognized as PostgreSQL or MySQL. Using SQLite.`);
      logger.warn(`   Supported URL prefixes: postgres://, postgresql://, mysql://, mariadb://`);
    }
  } else {
    logger.debug('📦 Database: SQLite (default)');
  }

  const tracerouteHistoryLimit = parsePositiveInt(
    'TRACEROUTE_HISTORY_LIMIT',
    process.env.TRACEROUTE_HISTORY_LIMIT,
    50
  );

  const versionCheckDisabled = parseBoolean(
    'VERSION_CHECK_DISABLED',
    process.env.VERSION_CHECK_DISABLED,
    false
  );

  // Meshtastic
  // `wasProvided` means "the operator named a host", which is stricter than
  // "the variable exists". `MESHTASTIC_NODE_IP=` with nothing after it is a
  // common docker-compose shape, and `value` has already collapsed it to the
  // placeholder — so a bare `!== undefined` check would report the placeholder
  // as user-supplied. Both consumers treat that as permission to dial
  // 192.168.1.100: the fresh-install source auto-create (#5237) and the OTA
  // wizard's #2981 guard. Match `_legacyDefaultSource.ts`: non-empty or nothing.
  const meshtasticNodeIpRaw = process.env.MESHTASTIC_NODE_IP?.trim() ?? '';
  const meshtasticNodeIp = {
    value: meshtasticNodeIpRaw || '192.168.1.100',
    wasProvided: meshtasticNodeIpRaw.length > 0
  };
  // Accept MESHTASTIC_NODE_PORT (used by the online configurator and docker-compose examples)
  // as a synonym for MESHTASTIC_TCP_PORT, giving it priority.
  const meshtasticTcpPort = parseInt32(
    'MESHTASTIC_NODE_PORT / MESHTASTIC_TCP_PORT',
    process.env.MESHTASTIC_NODE_PORT ?? process.env.MESHTASTIC_TCP_PORT,
    4403
  );
  const meshtasticStaleConnectionTimeout = parseInt32(
    'MESHTASTIC_STALE_CONNECTION_TIMEOUT',
    process.env.MESHTASTIC_STALE_CONNECTION_TIMEOUT,
    300000 // 5 minutes default (in milliseconds)
  );
  const meshtasticConnectTimeoutMs = parseInt32(
    'MESHTASTIC_CONNECT_TIMEOUT_MS',
    process.env.MESHTASTIC_CONNECT_TIMEOUT_MS,
    60000 // 60 seconds default
  );
  const meshtasticReconnectInitialDelayMs = parseInt32(
    'MESHTASTIC_RECONNECT_INITIAL_DELAY_MS',
    process.env.MESHTASTIC_RECONNECT_INITIAL_DELAY_MS,
    60000 // 60 seconds default
  );
  const meshtasticReconnectMaxDelayMs = parseInt32(
    'MESHTASTIC_RECONNECT_MAX_DELAY_MS',
    process.env.MESHTASTIC_RECONNECT_MAX_DELAY_MS,
    60000 // 60 seconds default
  );
  const meshtasticModuleConfigDelayMs = parseInt32(
    'MESHTASTIC_MODULE_CONFIG_DELAY_MS',
    process.env.MESHTASTIC_MODULE_CONFIG_DELAY_MS,
    1000 // 1 second default
  );
  const virtualNodeEnv = parseVirtualNodeEnv(process.env, (msg) => logger.warn(msg));
  // mDNS announcing of Virtual Nodes (#6010). Parsed here for the warning and
  // the startup log line; the announcer reads the same parser on first use.
  const mdnsEnv = parseMdnsEnv(process.env, (msg) => logger.warn(msg));
  const meshcoreDefault = parseMeshCoreDefaultEnv(process.env, (msg) => logger.warn(msg));
  const timezoneRaw = process.env.TZ || 'UTC';
  let timezone = { value: timezoneRaw, wasProvided: process.env.TZ !== undefined };

  // Validate timezone is supported by Intl
  if (timezone.wasProvided) {
    try {
      // Test if timezone is valid by attempting to format a date with it
      new Date().toLocaleString('en-US', { timeZone: timezone.value });
    } catch (error) {
      logger.warn(`⚠️  Invalid timezone '${timezone.value}' provided in TZ environment variable.`);
      logger.warn(`   Falling back to UTC. Use standard IANA timezone names (e.g., 'Europe/London', 'America/New_York').`);
      timezone = { value: 'UTC', wasProvided: false };
    }
  }

  // Virtual Node

  // OIDC
  const oidcIssuer = {
    value: process.env.OIDC_ISSUER,
    wasProvided: process.env.OIDC_ISSUER !== undefined
  };
  const oidcClientId = {
    value: process.env.OIDC_CLIENT_ID,
    wasProvided: process.env.OIDC_CLIENT_ID !== undefined
  };
  const oidcClientSecret = {
    value: process.env.OIDC_CLIENT_SECRET,
    wasProvided: process.env.OIDC_CLIENT_SECRET !== undefined
  };
  const oidcRedirectUri = {
    value: process.env.OIDC_REDIRECT_URI,
    wasProvided: process.env.OIDC_REDIRECT_URI !== undefined
  };
  const oidcScopes = {
    value: process.env.OIDC_SCOPES || 'openid profile email',
    wasProvided: process.env.OIDC_SCOPES !== undefined
  };
  const oidcAutoCreateUsers = parseBoolean('OIDC_AUTO_CREATE_USERS', process.env.OIDC_AUTO_CREATE_USERS, true);
  const oidcAllowHttp = parseBoolean('OIDC_ALLOW_HTTP', process.env.OIDC_ALLOW_HTTP, false);

  // Native OIDC group → role mapping. Same comma-separated / dot-notation
  // conventions as the PROXY_AUTH_* group vars so the two paths behave alike.
  const oidcGroupsClaim = {
    value: process.env.OIDC_GROUPS_CLAIM || 'groups',
    wasProvided: process.env.OIDC_GROUPS_CLAIM !== undefined
  };
  const oidcAdminGroups = (process.env.OIDC_ADMIN_GROUPS || '')
    .split(',')
    .map(g => g.trim())
    .filter(Boolean);
  const oidcAllowedGroups = (process.env.OIDC_ALLOWED_GROUPS || '')
    .split(',')
    .map(g => g.trim())
    .filter(Boolean);

  const oidcEnabled = !!(oidcIssuer.value && oidcClientId.value && oidcClientSecret.value);

  if (oidcIssuer.wasProvided || oidcClientId.wasProvided || oidcClientSecret.wasProvided) {
    if (!oidcEnabled) {
      logger.warn('⚠️  Partial OIDC configuration detected. All three are required: OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET');
    }
  }

  if (oidcAllowHttp.value && oidcIssuer.value) {
    logger.warn('');
    logger.warn('═══════════════════════════════════════════════════════════');
    logger.warn('⚠️  SECURITY WARNING: OIDC_ALLOW_HTTP is enabled');
    logger.warn('═══════════════════════════════════════════════════════════');
    logger.warn('   HTTP OIDC issuers are allowed. This is INSECURE!');
    logger.warn('   Only use this for testing with mock OIDC providers.');
    logger.warn('   NEVER use this in production.');
    logger.warn('═══════════════════════════════════════════════════════════');
    logger.warn('');
  }

  // Authentication
  const disableLocalAuth = parseBoolean('DISABLE_LOCAL_AUTH', process.env.DISABLE_LOCAL_AUTH, false);
  const disableAnonymous = parseBoolean('DISABLE_ANONYMOUS', process.env.DISABLE_ANONYMOUS, false);
  const adminUsername = {
    value: process.env.ADMIN_USERNAME || 'admin',
    wasProvided: process.env.ADMIN_USERNAME !== undefined
  };
  const adminPassword = parseAdminPassword(process.env.ADMIN_PASSWORD, (msg) => logger.warn(msg));

  // ============ PASSKEYS / WEBAUTHN (#5841) ============
  // A passkey is bound to one hostname (the RP ID). Behind a reverse proxy the
  // request-derived value is right only when TRUST_PROXY is right, so say so.
  const webauthnRpIdRaw = process.env.WEBAUTHN_RP_ID?.trim();
  const webauthnRpId = {
    value: webauthnRpIdRaw ? webauthnRpIdRaw.toLowerCase() : undefined,
    wasProvided: !!webauthnRpIdRaw,
  };
  const webauthnOriginList = (process.env.WEBAUTHN_ORIGINS || '')
    .split(',')
    .map(o => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const webauthnOrigins = {
    value: webauthnOriginList,
    wasProvided: webauthnOriginList.length > 0,
  };
  if (!webauthnRpId.wasProvided || !webauthnOrigins.wasProvided) {
    logger.warn(
      '⚠️  WEBAUTHN_RP_ID / WEBAUTHN_ORIGINS not set: passkeys take the hostname and origin from each request. ' +
      'Behind a reverse proxy, set TRUST_PROXY or these two variables.'
    );
  }

  // ============ PROXY AUTHENTICATION ============
  const proxyAuthEnabled = parseBoolean('PROXY_AUTH_ENABLED', process.env.PROXY_AUTH_ENABLED, false);
  const proxyAuthAutoProvision = parseBoolean('PROXY_AUTH_AUTO_PROVISION', process.env.PROXY_AUTH_AUTO_PROVISION, false);
  const proxyAuthAuditLogging = parseBoolean('PROXY_AUTH_AUDIT_LOGGING', process.env.PROXY_AUTH_AUDIT_LOGGING, true);

  // Parse comma-separated lists
  const proxyAuthAdminGroups = (process.env.PROXY_AUTH_ADMIN_GROUPS || '')
    .split(',')
    .map(g => g.trim())
    .filter(Boolean);

  const proxyAuthAdminEmails = (process.env.PROXY_AUTH_ADMIN_EMAILS || '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);

  const proxyAuthNormalUserGroups = (process.env.PROXY_AUTH_NORMAL_USER_GROUPS || '')
    .split(',')
    .map(g => g.trim())
    .filter(Boolean);

  const proxyAuthJwtGroupsClaim = process.env.PROXY_AUTH_JWT_GROUPS_CLAIM || 'groups';
  const proxyAuthHeaderEmail = process.env.PROXY_AUTH_HEADER_EMAIL || undefined;
  const proxyAuthHeaderGroups = process.env.PROXY_AUTH_HEADER_GROUPS || undefined;
  const proxyAuthLogoutUrl = process.env.PROXY_AUTH_LOGOUT_URL || undefined;
  const proxyAuthProvider = parseEnum(
    'PROXY_AUTH_PROVIDER',
    process.env.PROXY_AUTH_PROVIDER?.trim().toLowerCase() || undefined,
    PROXY_AUTH_PROVIDERS,
    'auto'
  );

  // 'auto' trusts every header family, so a client can send a header the real
  // proxy never sets or strips (e.g. Cf-Access-Jwt-Assertion behind
  // oauth2-proxy) and it wins on priority (#6652). Kept as the default so
  // existing deployments keep working; pinning a provider closes the gap.
  if (proxyAuthEnabled.value && proxyAuthProvider.value === 'auto') {
    logger.warn('⚠️  PROXY_AUTH_PROVIDER is "auto": MeshMonitor trusts Cloudflare Access, oauth2-proxy AND generic identity headers.');
    logger.warn('   Unless your proxy strips the headers it does not set, a client can forge one of the others.');
    logger.warn('   Set PROXY_AUTH_PROVIDER to cloudflare, oauth2-proxy or generic to trust only your proxy\'s headers.');
  }

  // Warning if enabled without TRUST_PROXY (warn in all environments)
  if (proxyAuthEnabled.value && !trustProxy.wasProvided) {
    logger.warn('⚠️  PROXY_AUTH_ENABLED is true but TRUST_PROXY is not configured!');
    logger.warn('   Proxy authentication requires TRUST_PROXY to prevent header spoofing.');
    logger.warn('   Set TRUST_PROXY=true or TRUST_PROXY=1 to trust the reverse proxy.');
  }

  // Rate Limiting
  // Defaults: API=1000/15min (~1req/sec), Auth=5/15min, Messages=30/min, Translate=30/min
  const rateLimitApi = parseRateLimit('RATE_LIMIT_API', process.env.RATE_LIMIT_API, nodeEnv.value === 'development' ? 10000 : 1000);
  const rateLimitAuth = parseRateLimit('RATE_LIMIT_AUTH', process.env.RATE_LIMIT_AUTH, nodeEnv.value === 'development' ? 100 : 5);
  const mcpServerEnabled = parseBoolean('ENABLE_MCP_SERVER', process.env.ENABLE_MCP_SERVER, false);
  const rateLimitMcp = parseRateLimit('RATE_LIMIT_MCP', process.env.RATE_LIMIT_MCP, nodeEnv.value === 'development' ? 600 : 120);
  const rateLimitMessages = parseRateLimit('RATE_LIMIT_MESSAGES', process.env.RATE_LIMIT_MESSAGES, nodeEnv.value === 'development' ? 100 : 30);
  const rateLimitTranslate = parseRateLimit('RATE_LIMIT_TRANSLATE', process.env.RATE_LIMIT_TRANSLATE, nodeEnv.value === 'development' ? 120 : 30);
  const meshcoreDeviceDefault = nodeEnv.value === 'production' ? 10 : 60;
  let rateLimitMeshcoreDevice = parseRateLimit('RATE_LIMIT_MESHCORE_DEVICE', process.env.RATE_LIMIT_MESHCORE_DEVICE, meshcoreDeviceDefault);
  if (rateLimitMeshcoreDevice.value <= 0) {
    // These routes put packets on the air; the HTTP cap is the only limit on
    // console and ping traffic, so it can be raised but never switched off.
    logger.warn(`⚠️  RATE_LIMIT_MESHCORE_DEVICE cannot be unlimited or 0 (it caps RF transmissions). Using default: ${meshcoreDeviceDefault}`);
    rateLimitMeshcoreDevice = { value: meshcoreDeviceDefault, wasProvided: false };
  }

  // Push Notifications (VAPID) - optional, can be stored in database instead
  const vapidPublicKey = {
    value: process.env.VAPID_PUBLIC_KEY,
    wasProvided: process.env.VAPID_PUBLIC_KEY !== undefined
  };
  const vapidPrivateKey = {
    value: process.env.VAPID_PRIVATE_KEY,
    wasProvided: process.env.VAPID_PRIVATE_KEY !== undefined
  };
  const vapidSubject = {
    value: process.env.VAPID_SUBJECT,
    wasProvided: process.env.VAPID_SUBJECT !== undefined
  };
  // TTL (Time To Live) for push notifications in seconds
  // Default: 3600 seconds (1 hour) - prevents old notifications from flooding when device comes online
  const pushNotificationTtl = parseInt32('PUSH_NOTIFICATION_TTL', process.env.PUSH_NOTIFICATION_TTL, 3600);

  // Validate TTL is in recommended range (5 minutes to 24 hours)
  if (pushNotificationTtl.value < 300 || pushNotificationTtl.value > 86400) {
    logger.warn(`⚠️  PUSH_NOTIFICATION_TTL out of recommended range (300-86400 seconds). Using default: 3600`);
    pushNotificationTtl.value = 3600;
    pushNotificationTtl.wasProvided = false;
  }

  // Access Logging (for fail2ban)
  const accessLogEnabled = parseBoolean('ACCESS_LOG_ENABLED', process.env.ACCESS_LOG_ENABLED, false);
  const accessLogPath = {
    value: process.env.ACCESS_LOG_PATH || getDefaultAccessLogPath(),
    wasProvided: process.env.ACCESS_LOG_PATH !== undefined
  };

  // Validate ACCESS_LOG_PATH for security
  if (accessLogPath.value.includes('../') || !path.isAbsolute(accessLogPath.value)) {
    logger.warn(`Invalid ACCESS_LOG_PATH: ${accessLogPath.value}. Must be absolute path without path traversal.`);
    accessLogPath.value = getDefaultAccessLogPath();
    accessLogPath.wasProvided = false;
  }

  const accessLogFormat = parseEnum('ACCESS_LOG_FORMAT', process.env.ACCESS_LOG_FORMAT, ['combined', 'common', 'tiny'] as const, 'combined');

  // Logging
  const logLevelDefault: 'trace' | 'debug' | 'info' | 'warn' | 'error' = nodeEnv.value === 'development' ? 'debug' : 'info';
  const logLevel = parseEnum('LOG_LEVEL', process.env.LOG_LEVEL?.toLowerCase(), ['trace', 'debug', 'info', 'warn', 'error'] as const, logLevelDefault);

  // Branding (login page customization)
  // CUSTOM_TITLE overrides the "MeshMonitor" heading on the login page.
  // CUSTOM_LOGO_URL overrides the inline SVG logo with an external/relative image.
  const customTitleRaw = process.env.CUSTOM_TITLE?.trim();
  const customTitle = {
    value: customTitleRaw || undefined,
    wasProvided: !!customTitleRaw
  };

  const customLogoUrlRaw = process.env.CUSTOM_LOGO_URL?.trim();
  let customLogoUrl = { value: customLogoUrlRaw || undefined, wasProvided: !!customLogoUrlRaw };
  // Only allow safe URL schemes for the logo image. http(s), protocol-relative,
  // same-origin relative paths, and raster data:image URIs are accepted.
  // data:image/svg+xml is intentionally rejected — SVG can embed <script>, and
  // anything else (e.g. javascript:) is rejected to avoid surfacing a hostile
  // URL in markup.
  if (customLogoUrl.value) {
    const v = customLogoUrl.value;
    const safe =
      /^https?:\/\//i.test(v) ||
      /^\/\//.test(v) ||
      /^data:image\/(png|jpe?g|gif|webp|avif)[;,]/i.test(v) ||
      v.startsWith('/');
    if (!safe) {
      logger.warn(`⚠️  Invalid CUSTOM_LOGO_URL value: "${v}". Expected an http(s), raster data:image (png/jpeg/gif/webp/avif — not svg), or relative URL. Ignoring.`);
      customLogoUrl = { value: undefined, wasProvided: false };
    }
  }

  // Log effective environment configuration at startup
  const src = (provided: boolean) => provided ? 'env' : 'default';
  logger.info('📋 Environment configuration:');
  logger.info(`   NODE_ENV: ${nodeEnv.value} (${src(nodeEnv.wasProvided)})`);
  logger.info(`   PORT: ${port.value} (${src(port.wasProvided)})`);
  logger.info(`   BIND_ADDRESS: ${bindAddress ?? 'all interfaces'} (${src(bindAddress !== undefined)})`);
  logger.info(`   MDNS_ANNOUNCE: ${mdnsEnv.mode === 'on' ? 'true' : mdnsEnv.mode === 'off' ? 'false' : 'auto'} (${src(mdnsEnv.modeProvided)})`);
  logger.info(`   BASE_URL: ${baseUrl || '/'} (${src(baseUrlProvided)})`);
  logger.info(`   LOG_LEVEL: ${logLevel.value} (${src(logLevel.wasProvided)})`);
  logger.info(`   TZ: ${timezone.value} (${src(timezone.wasProvided)})`);
  logger.debug(`   ALLOWED_ORIGINS: ${allowedOrigins.value || '*'} (${src(allowedOrigins.wasProvided)})`);
  logger.debug(`   IFRAME_ALLOWED_ORIGINS: ${iframeAllowedOrigins.value.length > 0 ? iframeAllowedOrigins.value.join(',') : '(not set - iframe embedding blocked)'} (${src(iframeAllowedOrigins.wasProvided)})`);
  logger.debug(`   TRUST_PROXY: ${trustProxy.value} (${src(trustProxy.wasProvided)})`);
  logger.info(`   VERSION_CHECK_DISABLED: ${versionCheckDisabled.value} (${src(versionCheckDisabled.wasProvided)})`);
  logger.debug('   --- Session/Security ---');
  logger.debug(`   SESSION_SECRET: ${sessionSecretProvided ? '***provided***' : '(auto-generated)'}`);
  logger.debug(`   SESSION_COOKIE_NAME: ${sessionCookieName.value} (${src(sessionCookieName.wasProvided)})`);
  logger.debug(`   SESSION_MAX_AGE: ${sessionMaxAge.value}ms (${src(sessionMaxAge.wasProvided)})`);
  logger.debug(`   SESSION_ROLLING: ${sessionRolling.value} (${src(sessionRolling.wasProvided)})`);
  logger.debug(`   COOKIE_SECURE: ${cookieSecure.value} (${src(cookieSecure.wasProvided)})`);
  logger.debug(`   COOKIE_SAMESITE: ${cookieSameSite.value} (${src(cookieSameSite.wasProvided)})`);
  logger.debug('   --- Database ---');
  logger.info(`   DATA_DIR: ${getDataDir()} (${src(process.env.DATA_DIR !== undefined)})`);
  logger.info(`   DATABASE_TYPE: ${databaseType}`);
  if (databaseUrl.wasProvided) {
    logger.info(`   DATABASE_URL: ***provided*** (${databaseType})`);
  } else {
    logger.info(`   DATABASE_PATH: ${databasePath.value} (${src(databasePath.wasProvided)})`);
  }
  logger.debug(`   TRACEROUTE_HISTORY_LIMIT: ${tracerouteHistoryLimit.value} (${src(tracerouteHistoryLimit.wasProvided)})`);
  logger.debug('   --- Meshtastic ---');
  logger.info(`   MESHTASTIC_NODE_IP: ${meshtasticNodeIp.value} (${src(meshtasticNodeIp.wasProvided)})`);
  logger.info(`   MESHTASTIC_NODE_PORT / MESHTASTIC_TCP_PORT: ${meshtasticTcpPort.value} (${src(meshtasticTcpPort.wasProvided)})`);
  logger.debug(`   MESHTASTIC_STALE_CONNECTION_TIMEOUT: ${meshtasticStaleConnectionTimeout.value}ms (${src(meshtasticStaleConnectionTimeout.wasProvided)})`);
  logger.debug(`   MESHTASTIC_CONNECT_TIMEOUT_MS: ${meshtasticConnectTimeoutMs.value}ms (${src(meshtasticConnectTimeoutMs.wasProvided)})`);
  logger.debug(`   MESHTASTIC_RECONNECT_INITIAL_DELAY_MS: ${meshtasticReconnectInitialDelayMs.value}ms (${src(meshtasticReconnectInitialDelayMs.wasProvided)})`);
  logger.debug(`   MESHTASTIC_RECONNECT_MAX_DELAY_MS: ${meshtasticReconnectMaxDelayMs.value}ms (${src(meshtasticReconnectMaxDelayMs.wasProvided)})`);
  logger.debug(`   MESHTASTIC_MODULE_CONFIG_DELAY_MS: ${meshtasticModuleConfigDelayMs.value}ms (${src(meshtasticModuleConfigDelayMs.wasProvided)})`);
  if (virtualNodeEnv.enabledProvided || virtualNodeEnv.portProvided) {
    logger.info(`   ENABLE_VIRTUAL_NODE: ${virtualNodeEnv.enabled} (${src(virtualNodeEnv.enabledProvided)}; first boot only)`);
    logger.info(`   VIRTUAL_NODE_PORT: ${virtualNodeEnv.port} (${src(virtualNodeEnv.portProvided)}; first boot only)`);
  }
  if (meshcoreDefault.transport) {
    logger.debug('   --- MeshCore default source (first boot only) ---');
    if (meshcoreDefault.transport === 'tcp') {
      logger.info(`   MESHCORE_TCP_HOST: ${meshcoreDefault.tcpHost} (env; first boot only)`);
      logger.info(`   MESHCORE_TCP_PORT: ${meshcoreDefault.tcpPort} (${src(meshcoreDefault.tcpPortProvided)}; first boot only)`);
    } else {
      logger.info(`   MESHCORE_SERIAL_PORT: ${meshcoreDefault.serialPort} (env; first boot only)`);
      logger.info(`   MESHCORE_BAUD_RATE: ${meshcoreDefault.baudRate} (${src(meshcoreDefault.baudRateProvided)}; first boot only)`);
    }
    logger.info(`   MESHCORE_DEVICE_TYPE: ${meshcoreDefault.deviceType} (${src(meshcoreDefault.deviceTypeProvided)}; first boot only)`);
    if (meshcoreDefault.virtualNode.enabledProvided || meshcoreDefault.virtualNode.portProvided) {
      logger.info(`   MESHCORE_ENABLE_VIRTUAL_NODE: ${meshcoreDefault.virtualNode.enabled} (${src(meshcoreDefault.virtualNode.enabledProvided)}; first boot only)`);
      logger.info(`   MESHCORE_VIRTUAL_NODE_PORT: ${meshcoreDefault.virtualNode.port} (${src(meshcoreDefault.virtualNode.portProvided)}; first boot only)`);
    }
  }
  if (oidcEnabled) {
    logger.debug('   --- OIDC ---');
    logger.debug(`   OIDC_ISSUER: ${oidcIssuer.value ? '***provided***' : 'not set'}`);
    logger.debug(`   OIDC_CLIENT_ID: ${oidcClientId.value ? '***provided***' : 'not set'}`);
    logger.debug(`   OIDC_AUTO_CREATE_USERS: ${oidcAutoCreateUsers.value} (${src(oidcAutoCreateUsers.wasProvided)})`);
    logger.debug(`   OIDC_GROUPS_CLAIM: ${oidcGroupsClaim.value} (${src(oidcGroupsClaim.wasProvided)})`);
    logger.debug(`   OIDC_ADMIN_GROUPS: ${oidcAdminGroups.length > 0 ? oidcAdminGroups.join(', ') : 'not set (group→admin mapping disabled; first-login bootstrap applies)'}`);
    logger.debug(`   OIDC_ALLOWED_GROUPS: ${oidcAllowedGroups.length > 0 ? oidcAllowedGroups.join(', ') : 'not set (all OIDC users allowed)'}`);
  }
  logger.debug('   --- Authentication ---');
  logger.debug(`   DISABLE_ANONYMOUS: ${disableAnonymous.value} (${src(disableAnonymous.wasProvided)})`);
  logger.debug(`   DISABLE_LOCAL_AUTH: ${disableLocalAuth.value} (${src(disableLocalAuth.wasProvided)})`);
  if (adminUsername.wasProvided) {
    logger.debug(`   ADMIN_USERNAME: ${adminUsername.value} (env)`);
  }
  if (adminPassword.wasProvided) {
    logger.debug('   ADMIN_PASSWORD: ***provided*** (first admin only)');
  }
  if (proxyAuthEnabled.value) {
    logger.debug('   --- Proxy Authentication ---');
    logger.debug(`   PROXY_AUTH_ENABLED: ${proxyAuthEnabled.value}`);
    logger.debug(`   PROXY_AUTH_AUTO_PROVISION: ${proxyAuthAutoProvision.value}`);
    logger.debug(`   PROXY_AUTH_ADMIN_GROUPS: ${proxyAuthAdminGroups.length > 0 ? proxyAuthAdminGroups.join(', ') : 'not set'}`);
    logger.debug(`   PROXY_AUTH_ADMIN_EMAILS: ${proxyAuthAdminEmails.length > 0 ? '***configured***' : 'not set'}`);
    logger.debug(`   PROXY_AUTH_NORMAL_USER_GROUPS: ${proxyAuthNormalUserGroups.length > 0 ? proxyAuthNormalUserGroups.join(', ') : 'not set (all proxy users allowed)'}`);
    logger.debug(`   PROXY_AUTH_JWT_GROUPS_CLAIM: ${proxyAuthJwtGroupsClaim}`);
    logger.debug(`   PROXY_AUTH_AUDIT_LOGGING: ${proxyAuthAuditLogging.value}`);
    logger.debug(`   PROXY_AUTH_PROVIDER: ${proxyAuthProvider.value} (${src(proxyAuthProvider.wasProvided)})`);
    if (proxyAuthLogoutUrl) {
      logger.debug(`   PROXY_AUTH_LOGOUT_URL: ${proxyAuthLogoutUrl}`);
    }
  }
  logger.debug('   --- Rate Limiting ---');
  logger.debug(`   RATE_LIMIT_API: ${rateLimitApi.value} req/min (${src(rateLimitApi.wasProvided)})`);
  logger.debug(`   RATE_LIMIT_AUTH: ${rateLimitAuth.value} req/min (${src(rateLimitAuth.wasProvided)})`);
  logger.debug(`   RATE_LIMIT_MESSAGES: ${rateLimitMessages.value} req/min (${src(rateLimitMessages.wasProvided)})`);
  logger.debug(`   RATE_LIMIT_TRANSLATE: ${rateLimitTranslate.value} req/min (${src(rateLimitTranslate.wasProvided)})`);
  logger.debug(`   RATE_LIMIT_MESHCORE_DEVICE: ${rateLimitMeshcoreDevice.value} req/min (${src(rateLimitMeshcoreDevice.wasProvided)})`);
  if (vapidPublicKey.wasProvided) {
    logger.debug('   --- Push Notifications ---');
    logger.debug(`   VAPID keys: ***provided***`);
    logger.debug(`   PUSH_NOTIFICATION_TTL: ${pushNotificationTtl.value}s (${src(pushNotificationTtl.wasProvided)})`);
  }
  if (accessLogEnabled.value) {
    logger.debug('   --- Access Logging ---');
    logger.debug(`   ACCESS_LOG_PATH: ${accessLogPath.value} (${src(accessLogPath.wasProvided)})`);
    logger.debug(`   ACCESS_LOG_FORMAT: ${accessLogFormat.value} (${src(accessLogFormat.wasProvided)})`);
  }
  if (customTitle.wasProvided || customLogoUrl.wasProvided) {
    logger.debug('   --- Branding ---');
    if (customTitle.wasProvided) logger.debug(`   CUSTOM_TITLE: ${customTitle.value}`);
    if (customLogoUrl.wasProvided) logger.debug(`   CUSTOM_LOGO_URL: ${customLogoUrl.value}`);
  }

  return {
    // Node environment
    nodeEnv: nodeEnv.value,
    nodeEnvProvided: nodeEnv.wasProvided,
    isDevelopment: nodeEnv.value !== 'production',
    isProduction: nodeEnv.value === 'production',

    // Server
    port: port.value,
    portProvided: port.wasProvided,
    bindAddress,
    baseUrl,
    baseUrlProvided,
    allowedOrigins: allowedOrigins.value,
    allowedOriginsProvided: allowedOrigins.wasProvided,
    iframeAllowedOrigins: iframeAllowedOrigins.value,
    iframeAllowedOriginsProvided: iframeAllowedOrigins.wasProvided,
    trustProxy: trustProxy.value,
    trustProxyProvided: trustProxy.wasProvided,
    versionCheckDisabled: versionCheckDisabled.value,

    // Session/Security
    sessionSecret,
    sessionSecretProvided,
    sessionCookieName: sessionCookieName.value,
    sessionCookieNameProvided: sessionCookieName.wasProvided,
    sessionMaxAge: sessionMaxAge.value,
    sessionMaxAgeProvided: sessionMaxAge.wasProvided,
    sessionRolling: sessionRolling.value,
    sessionRollingProvided: sessionRolling.wasProvided,
    cookieSecure: cookieSecure.value,
    cookieSecureProvided: cookieSecure.wasProvided,
    cookieSameSite: cookieSameSite.value,
    cookieSameSiteProvided: cookieSameSite.wasProvided,

    // Database
    databasePath: databasePath.value,
    databasePathProvided: databasePath.wasProvided,
    databaseUrl: databaseUrl.value,
    databaseUrlProvided: databaseUrl.wasProvided,
    databaseType,
    tracerouteHistoryLimit: tracerouteHistoryLimit.value,
    tracerouteHistoryLimitProvided: tracerouteHistoryLimit.wasProvided,

    // Meshtastic
    meshtasticNodeIp: meshtasticNodeIp.value,
    meshtasticNodeIpProvided: meshtasticNodeIp.wasProvided,
    meshtasticTcpPort: meshtasticTcpPort.value,
    meshtasticTcpPortProvided: meshtasticTcpPort.wasProvided,
    meshtasticStaleConnectionTimeout: meshtasticStaleConnectionTimeout.value,
    meshtasticStaleConnectionTimeoutProvided: meshtasticStaleConnectionTimeout.wasProvided,
    meshtasticConnectTimeoutMs: meshtasticConnectTimeoutMs.value,
    meshtasticConnectTimeoutMsProvided: meshtasticConnectTimeoutMs.wasProvided,
    meshtasticReconnectInitialDelayMs: meshtasticReconnectInitialDelayMs.value,
    meshtasticReconnectInitialDelayMsProvided: meshtasticReconnectInitialDelayMs.wasProvided,
    meshtasticReconnectMaxDelayMs: meshtasticReconnectMaxDelayMs.value,
    meshtasticReconnectMaxDelayMsProvided: meshtasticReconnectMaxDelayMs.wasProvided,
    meshtasticModuleConfigDelayMs: meshtasticModuleConfigDelayMs.value,
    meshtasticModuleConfigDelayMsProvided: meshtasticModuleConfigDelayMs.wasProvided,
    virtualNodeEnabled: virtualNodeEnv.enabled,
    virtualNodeEnabledProvided: virtualNodeEnv.enabledProvided,
    virtualNodePort: virtualNodeEnv.port,
    virtualNodePortProvided: virtualNodeEnv.portProvided,
    meshcoreDefault,
    timezone: timezone.value,
    timezoneProvided: timezone.wasProvided,

    // OIDC
    oidcIssuer: oidcIssuer.value,
    oidcIssuerProvided: oidcIssuer.wasProvided,
    oidcClientId: oidcClientId.value,
    oidcClientIdProvided: oidcClientId.wasProvided,
    oidcClientSecret: oidcClientSecret.value,
    oidcClientSecretProvided: oidcClientSecret.wasProvided,
    oidcRedirectUri: oidcRedirectUri.value,
    oidcRedirectUriProvided: oidcRedirectUri.wasProvided,
    oidcScopes: oidcScopes.value,
    oidcScopesProvided: oidcScopes.wasProvided,
    oidcAutoCreateUsers: oidcAutoCreateUsers.value,
    oidcAutoCreateUsersProvided: oidcAutoCreateUsers.wasProvided,
    oidcAllowHttp: oidcAllowHttp.value,
    oidcAllowHttpProvided: oidcAllowHttp.wasProvided,
    oidcEnabled,
    oidcGroupsClaim: oidcGroupsClaim.value,
    oidcGroupsClaimProvided: oidcGroupsClaim.wasProvided,
    oidcAdminGroups,
    oidcAllowedGroups,

    // Authentication
    disableLocalAuth: disableLocalAuth.value,
    disableLocalAuthProvided: disableLocalAuth.wasProvided,
    disableAnonymous: disableAnonymous.value,
    disableAnonymousProvided: disableAnonymous.wasProvided,
    adminUsername: adminUsername.value,
    adminUsernameProvided: adminUsername.wasProvided,
    adminPassword: adminPassword.value,
    adminPasswordProvided: adminPassword.wasProvided,

    // Passkeys / WebAuthn
    webauthnRpId: webauthnRpId.value,
    webauthnRpIdProvided: webauthnRpId.wasProvided,
    webauthnOrigins: webauthnOrigins.value,
    webauthnOriginsProvided: webauthnOrigins.wasProvided,

    // Proxy Authentication
    proxyAuthEnabled: proxyAuthEnabled.value,
    proxyAuthEnabledProvided: proxyAuthEnabled.wasProvided,
    proxyAuthAutoProvision: proxyAuthAutoProvision.value,
    proxyAuthAutoProvisionProvided: proxyAuthAutoProvision.wasProvided,
    proxyAuthAdminGroups,
    proxyAuthAdminEmails,
    proxyAuthNormalUserGroups,
    proxyAuthJwtGroupsClaim,
    proxyAuthHeaderEmail,
    proxyAuthHeaderGroups,
    proxyAuthProvider: proxyAuthProvider.value,
    proxyAuthProviderProvided: proxyAuthProvider.wasProvided,
    proxyAuthLogoutUrl,
    proxyAuthAuditLogging: proxyAuthAuditLogging.value,
    proxyAuthAuditLoggingProvided: proxyAuthAuditLogging.wasProvided,

    // Rate Limiting
    rateLimitApi: rateLimitApi.value,
    rateLimitApiProvided: rateLimitApi.wasProvided,
    rateLimitAuth: rateLimitAuth.value,
    rateLimitAuthProvided: rateLimitAuth.wasProvided,
    rateLimitMessages: rateLimitMessages.value,
    mcpServerEnabled: mcpServerEnabled.value,
    rateLimitMcp: rateLimitMcp.value,
    rateLimitMessagesProvided: rateLimitMessages.wasProvided,
    rateLimitTranslate: rateLimitTranslate.value,
    rateLimitTranslateProvided: rateLimitTranslate.wasProvided,
    rateLimitMeshcoreDevice: rateLimitMeshcoreDevice.value,
    rateLimitMeshcoreDeviceProvided: rateLimitMeshcoreDevice.wasProvided,

    // Push Notifications (VAPID)
    vapidPublicKey: vapidPublicKey.value,
    vapidPublicKeyProvided: vapidPublicKey.wasProvided,
    vapidPrivateKey: vapidPrivateKey.value,
    vapidPrivateKeyProvided: vapidPrivateKey.wasProvided,
    vapidSubject: vapidSubject.value,
    vapidSubjectProvided: vapidSubject.wasProvided,
    pushNotificationTtl: pushNotificationTtl.value,
    pushNotificationTtlProvided: pushNotificationTtl.wasProvided,

    // Access Logging (for fail2ban)
    accessLogEnabled: accessLogEnabled.value,
    accessLogEnabledProvided: accessLogEnabled.wasProvided,
    accessLogPath: accessLogPath.value,
    accessLogPathProvided: accessLogPath.wasProvided,
    accessLogFormat: accessLogFormat.value,
    accessLogFormatProvided: accessLogFormat.wasProvided,

    // Logging
    logLevel: logLevel.value,
    logLevelProvided: logLevel.wasProvided,

    // Branding (login page customization)
    customTitle: customTitle.value,
    customTitleProvided: customTitle.wasProvided,
    customLogoUrl: customLogoUrl.value,
    customLogoUrlProvided: customLogoUrl.wasProvided
  };
}

// Singleton instance - loaded once at startup
let environmentConfig: EnvironmentConfig | null = null;

/**
 * Get environment configuration (loads once, then caches)
 */
export function getEnvironmentConfig(): EnvironmentConfig {
  if (!environmentConfig) {
    environmentConfig = loadEnvironmentConfig();
  }
  return environmentConfig;
}

/**
 * Reset environment configuration (for testing only)
 */
export function resetEnvironmentConfig(): void {
  environmentConfig = null;
}
