/**
 * Rate Limiting Middleware
 *
 * Provides rate limiting for API endpoints to prevent abuse
 * Configurable via environment variables with sensible defaults
 * Logs all rate limit events for visibility
 */

import type { Request, RequestHandler } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { getEnvironmentConfig } from '../config/environment.js';
import { logger } from '../../utils/logger.js';

const env = getEnvironmentConfig();

const IPV4_MAPPED_PREFIX = '::ffff:';

/**
 * Custom rate limit key generator that normalizes IPv4-mapped IPv6 addresses.
 *
 * When Node.js listens on dual-stack (default), IPv4 clients arrive as
 * ::ffff:x.x.x.x. The default ipKeyGenerator applies a /56 subnet mask
 * which zeroes out the IPv4 data, causing ALL IPv4 clients to share one bucket.
 *
 * Fix: Strip the ::ffff: prefix so ipKeyGenerator treats it as plain IPv4.
 */
export function normalizeRateLimitKey(req: { ip?: string }): string {
  const ip = req.ip ?? '';
  const normalized = ip.startsWith(IPV4_MAPPED_PREFIX)
    ? ip.slice(IPV4_MAPPED_PREFIX.length)
    : ip;
  return ipKeyGenerator(normalized);
}

/**
 * Rate limit key generator that keys by authenticated user ID ('user:<id>'),
 * falling back to normalized IP address if unauthenticated.
 */
export function userOrIpKeyGenerator(req: { ip?: string; user?: { id?: number | string } }): string {
  const userId = req.user?.id;
  if (userId) {
    return `user:${userId}`;
  }
  return normalizeRateLimitKey(req);
}

// RFC 1918 private network ranges and loopback — never routable from the public
// internet, so rate limiting them provides no security benefit for local deployments.
const PRIVATE_IP_PATTERNS = [
  /^127\./,                             // IPv4 loopback (127.0.0.0/8)
  /^10\./,                              // 10.0.0.0/8
  /^192\.168\./,                        // 192.168.0.0/16
  /^172\.(1[6-9]|2[0-9]|3[01])\./,     // 172.16.0.0/12
  /^::1$/,                              // IPv6 loopback
  /^f[cd]/i,                            // IPv6 ULA (fc00::/7)
];

export function isPrivateNetworkIp(ip: string): boolean {
  const normalized = ip.startsWith(IPV4_MAPPED_PREFIX) ? ip.slice(IPV4_MAPPED_PREFIX.length) : ip;
  return PRIVATE_IP_PATTERNS.some(pattern => pattern.test(normalized));
}

// When TRUST_PROXY is set, we need to skip express-rate-limit's validation
// We're relying on Express's trust proxy configuration which is set at the app level
const rateLimitConfig = {
  // Skip all validations - we trust Express's trust proxy handling
  validate: false,

  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: normalizeRateLimitKey,
};

// Log rate limit configuration at startup
logger.info('⏱️  Rate limit configuration:');
logger.info(`   - API: ${env.rateLimitApi === 0 ? 'unlimited (disabled)' : `${env.rateLimitApi} requests per 15 minutes`}${env.rateLimitApiProvided ? ' (custom)' : ' (default)'}`);
logger.info('   - API private/local network addresses: always exempt (RFC 1918 + loopback)');
logger.info(`   - Auth: ${env.rateLimitAuth === 0 ? 'unlimited (disabled)' : `${env.rateLimitAuth} attempts per 15 minutes`}${env.rateLimitAuthProvided ? ' (custom)' : ' (default)'}`);
logger.info(`   - Messages: ${env.rateLimitMessages === 0 ? 'unlimited (disabled)' : `${env.rateLimitMessages} messages per minute`}${env.rateLimitMessagesProvided ? ' (custom)' : ' (default)'}`);
logger.info(`   - Translate: ${env.rateLimitTranslate === 0 ? 'unlimited (disabled)' : `${env.rateLimitTranslate} requests per minute`}${env.rateLimitTranslateProvided ? ' (custom)' : ' (default)'}`);
logger.info(`   - MeshCore device: ${env.rateLimitMeshcoreDevice} operations per minute${env.rateLimitMeshcoreDeviceProvided ? ' (custom)' : ' (default)'}`);

// Log reverse proxy configuration warnings
if (!env.trustProxyProvided && env.isProduction) {
  logger.warn('⚠️  TRUST_PROXY not set — rate limiting keys on the direct socket IP (secure default).');
  logger.warn('   If behind a reverse proxy, set TRUST_PROXY=1 so per-client limits use the real client IP.');
  logger.warn('   See: https://expressjs.com/en/guide/behind-proxies.html');
}
// General API rate limiting
// Configurable via RATE_LIMIT_API environment variable
// Default: 1000 requests per 15 minutes (~1 req/sec) in production, 10000 in development
// Private network IPs (RFC 1918 + loopback) are always exempt — a single active
// MeshMonitor browser session generates ~900+ API requests per 15 minutes via its
// polling hooks, and local-network deployments have no security need for rate limiting.
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: env.rateLimitApi,
  message: 'Too many requests from this IP, please try again later',
  skip: (req) => env.rateLimitApi === 0 || isPrivateNetworkIp(req.ip ?? ''),
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for API - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      error: 'Too many requests from this IP, please try again later',
      retryAfter: '15 minutes'
    });
  },
  ...rateLimitConfig,
});

// Strict rate limiting for authentication endpoints
// Configurable via RATE_LIMIT_AUTH environment variable
// Default: 5 attempts per 15 minutes in production, 100 in development
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_WINDOW_SECONDS = Math.floor(AUTH_WINDOW_MS / 1000);

export const authLimiter = rateLimit({
  windowMs: AUTH_WINDOW_MS,
  max: env.rateLimitAuth,
  skipSuccessfulRequests: true, // Don't count successful auth attempts
  message: 'Too many login attempts, please try again later',
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    const username = req.body?.username || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for AUTH - IP: ${ip}, Username: ${username}`);
    // Prefer the RateLimit-Reset header (seconds remaining) set by express-rate-limit
    // so the UI can show an accurate retry window rather than the full windowMs.
    const resetHeader = res.getHeader('RateLimit-Reset');
    const retryAfterSeconds = typeof resetHeader === 'string' || typeof resetHeader === 'number'
      ? Number(resetHeader) || AUTH_WINDOW_SECONDS
      : AUTH_WINDOW_SECONDS;
    res.setHeader('Retry-After', retryAfterSeconds);
    res.status(429).json({
      error: 'Too many login attempts, please try again later',
      code: 'AUTH_RATE_LIMITED',
      retryAfter: '15 minutes',
      retryAfterSeconds
    });
  },
  ...rateLimitConfig,
  ...(env.rateLimitAuth === 0 ? { skip: () => true } : {}),
});

// Moderate rate limiting for message sending
// Configurable via RATE_LIMIT_MESSAGES environment variable
// Default: 30 messages per minute in production, 100 in development
export const messageLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.rateLimitMessages,
  message: 'Too many messages sent, please slow down',
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for MESSAGES - IP: ${ip}`);
    const resetHeader = res.getHeader('RateLimit-Reset');
    const retryAfterSeconds = typeof resetHeader === 'string' || typeof resetHeader === 'number'
      ? Number(resetHeader) || 60
      : 60;
    res.setHeader('Retry-After', retryAfterSeconds);
    res.status(429).json({
      error: 'Too many messages sent, please slow down',
      code: 'RATE_LIMITED',
      retryAfter: '1 minute',
      retryAfterSeconds
    });
  },
  ...rateLimitConfig,
  ...(env.rateLimitMessages === 0 ? { skip: () => true } : {}),
});

// Rate limiting for the MCP server (/mcp, ENABLE_MCP_SERVER)
// Its own limiter rather than apiLimiter, which is tuned for browser bursts.
// Configurable via RATE_LIMIT_MCP. Default: 120 requests per minute in production.
export const mcpLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: env.rateLimitMcp,
  handler: (req, res) => {
    logger.warn(`🚫 Rate limit exceeded for MCP - IP: ${req.ip || 'unknown'}`);
    res.setHeader('Retry-After', 60);
    res.status(429).json({ error: 'Too many MCP requests, please slow down', code: 'RATE_LIMITED', retryAfterSeconds: 60 });
  },
  ...rateLimitConfig,
  ...(env.rateLimitMcp === 0 ? { skip: () => true } : {}),
});

// Rate limiting for MeshCore device operations (remote console, ping, telemetry,
// login, config changes). Many of these transmit over RF, so this cap is also
// the airtime limit for console commands and pings.
// Configurable via RATE_LIMIT_MESHCORE_DEVICE (never unlimited).
// Default: 10 operations per minute in production, 60 otherwise.
export const meshcoreDeviceLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.rateLimitMeshcoreDevice,
  message: 'Too many device operations, please slow down',
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for MESHCORE DEVICE - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      error: 'Too many device operations, please slow down',
      retryAfter: '1 minute'
    });
  },
  ...rateLimitConfig,
});

/**
 * Protocol-aware limiter for v1 routes that serve more than one protocol
 * (#6263). Mount it AFTER `attachSource`: it reads `req.source.type` and runs
 * the limiter registered for that protocol, or passes through when none is.
 * Pass the SAME limiter instances the UI routes use (`meshcoreDeviceLimiter`),
 * so the v1 API and the UI draw from one bucket.
 */
export const protocolLimiter = (
  limiters: { meshtastic?: RequestHandler; meshcore?: RequestHandler },
): RequestHandler => (req, res, next) => {
  const type = (req as Request & { source?: { type?: string } }).source?.type ?? '';
  const limiter = type.startsWith('meshcore') ? limiters.meshcore : limiters.meshtastic;
  if (limiter) return limiter(req, res, next);
  next();
};

// Rate limiting for Meshtastic device operations (the remote-admin CLI console,
// #6154). Each call spawns the `meshtastic` CLI and relays over RF, so it is
// capped like the MeshCore device limiter rather than general API.
// Default: 10 operations per minute in production, 60 in development.
export const meshtasticDeviceLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.isProduction ? 10 : 60,
  message: 'Too many device operations, please slow down',
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for MESHTASTIC DEVICE - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      error: 'Too many device operations, please slow down',
      retryAfter: '1 minute'
    });
  },
  ...rateLimitConfig,
});

// Elevation profile/test — each call fans out to N outbound tile fetches, so
// this is stricter than general API. Private network IPs (RFC 1918 + loopback)
// are exempt via rateLimitConfig's keyGenerator/skip behavior below.
// Default: 20/min production, 120/min development.
export const elevationLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.isProduction ? 20 : 120,
  message: 'Too many elevation requests, please slow down',
  skip: (req) => isPrivateNetworkIp(req.ip ?? ''),
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for ELEVATION - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      error: 'Too many elevation requests, please slow down',
      retryAfter: '1 minute'
    });
  },
  ...rateLimitConfig,
});

// Predictive RF coverage sweep (#4727) — one call fans out to thousands of
// terrain samples across many tiles (bounded at 180 azimuths x 256 samples).
// That is an order of magnitude heavier than a single elevation profile, so it
// gets its own, much stricter budget rather than borrowing `elevationLimiter`.
// Default: 6/min production, 60/min development.
export const rfCoverageLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.isProduction ? 6 : 60,
  message: 'Too many coverage prediction requests, please slow down',
  skip: (req) => isPrivateNetworkIp(req.ip ?? ''),
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for RF_COVERAGE - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      error: 'Too many coverage prediction requests, please slow down',
      retryAfter: '1 minute'
    });
  },
  ...rateLimitConfig,
});

// GNSS sky-view / DOP-grid compute (#4729) — each call is CPU-bound SGP4
// propagation over a GNSS constellation (~32 GPS sats), and the DOP-grid
// endpoint fans that out across a bounded grid of observer cells. Outbound
// CelesTrak traffic is already throttled by the 24h TLE cache, so this limiter
// protects server CPU rather than the network. Sized like `elevationLimiter`.
// Default: 20/min production, 120/min development.
export const gnssLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.isProduction ? 20 : 120,
  message: 'Too many GNSS requests, please slow down',
  skip: (req) => isPrivateNetworkIp(req.ip ?? ''),
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for GNSS - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      error: 'Too many GNSS requests, please slow down',
      retryAfter: '1 minute'
    });
  },
  ...rateLimitConfig,
});

// Message CSV export (#5517) — one call can stream up to 100k rows and keeps a
// DB connection busy for the whole download, so it gets its own small budget.
// Default: 6/min production, 60/min development.
export const messageExportLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.isProduction ? 6 : 60,
  message: 'Too many message exports, please slow down',
  skip: (req) => isPrivateNetworkIp(req.ip ?? ''),
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for MESSAGE_EXPORT - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      success: false,
      error: 'Too many message exports, please wait a minute and try again',
      code: 'RATE_LIMITED',
      retryAfterSeconds: 60,
    });
  },
  ...rateLimitConfig,
});

// DEM terrain tile proxy (#3826 Phase 2 WP-A) — one call per tile, and a
// fresh 3D view legitimately fetches dozens on load/pan/zoom, so this is far
// more generous than `elevationLimiter` (one heavy fan-out per call). Abuse
// is bounded by the raw-tile LRU + SSRF guard + immutable browser caching +
// the z/x/y validation cap, not this limiter alone.
// Default: 600/min (10/s) production, 3000/min development.
export const elevationTileLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.isProduction ? 600 : 3000,
  message: 'Too many elevation tile requests, please slow down',
  skip: (req) => isPrivateNetworkIp(req.ip ?? ''),
  handler: (req, res) => {
    const ip = req.ip || 'unknown';
    logger.warn(`🚫 Rate limit exceeded for ELEVATION_TILES - IP: ${ip}, Path: ${req.path}`);
    res.status(429).json({
      error: 'Too many elevation tile requests, please slow down',
      retryAfter: '1 minute'
    });
  },
  ...rateLimitConfig,
});

// Rate limiting for message translation (POST /api/translate, POST /api/v1/translate)
// Protects provider API quota from automated / excessive translation requests.
// Keyed per authenticated user ID (falls back to client IP).
// Private IPs are NOT exempt since translation expends external API quota.
// Default: 30 requests per minute in production, 120 in development.
export const translateLimiter = rateLimit({
  ...rateLimitConfig,
  windowMs: 1 * 60 * 1000, // 1 minute
  max: env.rateLimitTranslate,
  message: 'Too many translation requests, please slow down',
  keyGenerator: (req) => userOrIpKeyGenerator(req as { ip?: string; user?: { id?: number | string } }),
  skip: () => env.rateLimitTranslate === 0,
  handler: (req, res) => {
    const key = userOrIpKeyGenerator(req as { ip?: string; user?: { id?: number | string } });
    logger.warn(`🚫 Rate limit exceeded for TRANSLATE - Key: ${key}`);
    res.status(429).json({
      error: 'Too many translation requests, please slow down',
      retryAfter: '1 minute'
    });
  },
  ...(env.rateLimitTranslate === 0 ? { skip: () => true } : {}),
});

// MQTT root-topic finder (#6287) — each start opens a ~60 s subscribe-only
// connection to a third-party broker, so this limiter protects THAT broker,
// not our CPU. Unlike the limiters above it does NOT skip private-network IPs
// (a reverse proxy puts every client on one). Keyed per user, then IP.
// The in-service caps (1 per user / endpoint, 2 total, 2 min cooldown) are the
// real control; this is the outer layer. 5 starts per 10 minutes.
export const mqttRootFinderLimiter = rateLimit({
  ...rateLimitConfig,
  windowMs: 10 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => userOrIpKeyGenerator(req as { ip?: string; user?: { id?: number | string } }),
  handler: (req, res) => {
    const key = userOrIpKeyGenerator(req as { ip?: string; user?: { id?: number | string } });
    logger.warn(`🚫 Rate limit exceeded for MQTT_ROOT_FINDER - Key: ${key}`);
    res.status(429).json({
      success: false,
      error: 'Too many topic searches, please wait before starting another',
      code: 'ROOT_FINDER_BUSY',
      retryAfterSeconds: 600,
    });
  },
});
