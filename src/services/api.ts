import { DeviceInfo, Channel } from '../types/device.js';
import { MeshMessage, MessageEvent, MeshtasticHeardByEntry } from '../types/message.js';
import type { ElevationProfile, ElevationTestResult } from '../types/elevation.js';
import type {
  PrivacyLink,
  PrivacyDocumentSlug,
  PrivacyDocumentPayload,
  PrivacyDocumentAdmin,
} from '../types/privacy.js';
import type {
  IdentityChangeReport,
  MergePreview,
  MergeRecord,
  MergeResult,
} from '../types/nodeIdentityChange.js';
import {
  sanitizeTextInput,
  validateChannel,
  validateNodeId,
  validateHours,
  validateIntervalMinutes
} from '../utils/validation.js';
import { logger } from '../utils/logger.js';
import { parseJsonResponse } from '../utils/parseJsonResponse.js';
import type { NodeTransportClass } from '../utils/nodeTransport.js';
import type { ReplaySettings, TrafficReplayResponse } from '../utils/trafficManagementReplay.js';
import type { OutlierPreview, OutlierPurgeResult } from '../utils/telemetryOutliers.js';
import type { FlightMatch } from '../types/flightMatch.js';
import type { PkiExchangeState } from '../types/pkiExchange.js';
import type { TranslationRequest, TranslationResponse, TranslationLanguageOption, StoredTranslation } from '../types/translation.js';

/** Body of the telemetry outlier preview/purge requests (#5333). */
/**
 * Filters for `GET /api/messages/export` (#5517). Omitted lists mean "all
 * readable"; an empty `sources` / `channels` list is sent as-is and exports
 * nothing. Dates are UTC epoch milliseconds.
 */
export interface MessageExportParams {
  sources?: string[];
  channels?: string[];
  type?: 'all' | 'channels' | 'dms';
  include?: string[];
  exclude?: string[];
  start?: number;
  end?: number;
  sender?: string;
  includeReactions?: boolean;
  /** IANA zone for the local_time column. */
  tz?: string;
}

/** Query string for {@link MessageExportParams}; repeated keys for lists. */
export function buildMessageExportQuery(params: MessageExportParams): string {
  const q = new URLSearchParams();
  for (const s of params.sources ?? []) q.append('source', s);
  for (const c of params.channels ?? []) q.append('channel', c);
  for (const t of params.include ?? []) q.append('include', t);
  for (const t of params.exclude ?? []) q.append('exclude', t);
  if (params.type && params.type !== 'all') q.set('type', params.type);
  if (params.start !== undefined) q.set('start', String(params.start));
  if (params.end !== undefined) q.set('end', String(params.end));
  if (params.sender) q.set('sender', params.sender);
  if (params.includeReactions) q.set('includeReactions', 'true');
  if (params.tz) q.set('tz', params.tz);
  return q.toString();
}

export interface TelemetryOutlierRequest {
  sourceId: string;
  telemetryType: string;
  /** Omit to sweep every node on the source. */
  nodeId?: string;
  auto: boolean;
  k: number;
  min: number | null;
  max: number | null;
}

export type SignalTrend = 'improving' | 'stable' | 'degrading' | 'insufficient';

/** Per-metric day-vs-week window stats returned by the signal-trend endpoint (#4110). */
export interface SignalTrendMetric {
  recent: number;
  baseline: number;
  delta: number;
  recentCount: number;
  baselineCount: number;
  unit: string;
}

/** Response of GET /api/telemetry/:nodeId/signal-trend (#4110). */
/** One rename in a node's history (#5862), merged across readable sources. */
export interface NodeNameHistoryEntry {
  oldLongName: string | null;
  newLongName: string | null;
  oldShortName: string | null;
  newShortName: string | null;
  /** ms since epoch */
  changedAt: number;
  sourceIds: string[];
}

/** One anchor behind an estimated position (#4609, #5900). */
export interface PositionEstimateAnchor {
  anchorNodeNum: number;
  anchorNodeId: string;
  anchorLongName: string | null;
  anchorShortName: string | null;
  anchorLat: number;
  anchorLon: number;
  kind: 'traceroute' | 'neighbor';
  snrDb: number | null;
  observedAt: number;
  weight: number;
  distanceKm: number;
}

/** GET /api/nodes/:nodeNum/position-estimate payload (#4609, #5900). */
export interface PositionEstimateRationale {
  nodeNum: number;
  nodeId: string;
  latitude: number;
  longitude: number;
  uncertaintyKm: number | null;
  observationCount: number;
  /** ms epoch of the estimator run that wrote this estimate. */
  updatedAt: number;
  nEff: number | null;
  radiusMethod: 'single_anchor' | 'blended' | 'convergence' | null;
  uniqueAnchors: number;
  uniqueAnchorsIsLowerBound: boolean;
  singleAnchorDefaultKm: number;
  /** Only the anchors the caller may see, strongest first. */
  anchors: PositionEstimateAnchor[];
  anchorsStored: number;
  anchorsTruncated: boolean;
  maxStoredAnchors: number;
}

export interface SignalTrendResult {
  trend: SignalTrend;
  basis: 'rssi' | 'snr' | null;
  rssi: SignalTrendMetric | null;
  snr: SignalTrendMetric | null;
  noiseFloor: SignalTrendMetric | null;
  noiseFloorRising: boolean;
}

/** `GET /api/messages/counts` response body (#5101). `total === byTransport.rf + byTransport.udp + byTransport.mqtt` always. */
export interface MessageCounts {
  sourceId: string;
  total: number;
  byTransport: { rf: number; udp: number; mqtt: number };
}

/** One labelled route-segment record (#5101 WP1 contract; WP4 fills the route). */
export interface RouteSegmentView {
  id: number;
  fromNodeNum: number;
  toNodeNum: number;
  fromNodeId: string;
  toNodeId: string;
  fromNodeName: string;
  toNodeName: string;
  distanceKm: number;
  timestamp: number;
  isRecordHolder: boolean | null;
  /** null = pre-#5101 row (reads as RF via `transport`). */
  transportMechanism: number | null;
  transport: NodeTransportClass;
}

/**
 * `GET /api/route-segments/longest-active` and `.../record-holder` response
 * body (#5101). The top-level fields are the LEGACY shape — the longest of
 * the three `byTransport` entries, unchanged from pre-Phase-2 consumers —
 * with `byTransport` added alongside for the per-transport UI.
 */
export interface RouteSegmentRecords extends RouteSegmentView {
  byTransport: Record<NodeTransportClass, RouteSegmentView | null>;
}

export interface MeshtasticContactUrl {
  url: string;
}

/** One visible satellite in a GNSS sky view (#4729). `azDeg` ∈ [0,360) with
 *  0=North increasing clockwise; `elDeg` ∈ [mask,90] with 90=zenith. */
export interface SkyViewSatellite {
  name: string;
  azDeg: number;
  elDeg: number;
  rangeKm: number;
}

/** Dilution-of-precision factors for a sky view. Null when too few satellites
 *  are visible to solve the geometry (#4729). */
export interface SkyViewDop {
  gdop: number;
  pdop: number;
  hdop: number;
  vdop: number;
}

/** Response payload of POST /api/gnss/skyview (unwrapped from `{success,data}`). */
export interface SkyViewResult {
  satellites: SkyViewSatellite[];
  dop: SkyViewDop | null;
  visibleCount: number;
  observer?: { lat: number; lon: number; altKm: number };
  timeMs?: number;
  elevationMaskDeg?: number;
  constellations?: string[];
}

/** Request parameters for POST /api/gnss/skyview. */
export interface SkyViewParams {
  lat: number;
  lon: number;
  altKm?: number;
  timeMs?: number;
  elevationMaskDeg?: number;
  constellations?: string[];
}

/** One grid cell in a DOP overlay: the observer point and its GDOP (#4729).
 *  `gdop` is null where too few satellites are visible to solve the geometry. */
export interface DopGridPoint {
  lat: number;
  lon: number;
  gdop: number | null;
}

/** Request parameters for POST /api/gnss/dop. `bbox` is the map viewport; the
 *  server coarsens `stepDeg` (reporting `clamped`) if the cell count exceeds its
 *  cap, so pass what you'd like and read back what you got. */
export interface DopGridParams {
  bbox: { minLat: number; minLon: number; maxLat: number; maxLon: number };
  stepDeg: number;
  timeMs?: number;
  elevationMaskDeg?: number;
  constellations?: string[];
}

/** Response payload of POST /api/gnss/dop (unwrapped from `{success,data}`).
 *  `stepDeg` is the step actually used; `requestedStepDeg` is what was asked.
 *  `clamped` is true when the server coarsened the grid to fit its cell cap. */
export interface DopGridResult {
  points: DopGridPoint[];
  cellCount: number;
  stepDeg: number;
  requestedStepDeg: number;
  clamped: boolean;
  timeMs: number;
  elevationMaskDeg: number;
  constellations: string[];
}

/**
 * One traceroute a node took part in — as an endpoint or an intermediate hop.
 * Backs `GET /api/traceroutes/participation/:nodeNum` (epic phase 2 traceroute
 * picker). Structurally satisfies `TracerouteStripInput` — no adapter needed
 * to feed `buildTracerouteStripGraph`.
 *
 * Deliberately omits `routePositions` — the server projection strips it
 * (#3092 hop-position leak surface); the strip renders live positions instead.
 */
export interface TracerouteParticipationEntry {
  id: number;
  timestamp: number;
  fromNodeNum: number;
  toNodeNum: number;
  fromNodeId: string;
  toNodeId: string;
  route: string | null;
  routeBack: string | null;
  snrTowards: string | null;
  snrBack: string | null;
  channel: number | null;
  participation: 'endpoint' | 'hop';
  hopCount: number | null;
}

/**
 * One row from `GET /api/traceroutes/history/:from/:to`. The handler spreads the
 * raw DB row and adds `hopCount` — it is NOT the participation projection, so it
 * carries every stored column. Only the fields consumers actually read are named
 * here; the index signature keeps the extra columns representable without `any`.
 */
export interface TracerouteHistoryEntry {
  id: number;
  timestamp: number;
  fromNodeNum: number;
  toNodeNum: number;
  /**
   * `traceroutes.fromNodeId`/`toNodeId` are `NOT NULL` columns (see
   * `src/db/schema/traceroutes.ts`), so unlike the spec sketch's optional
   * marking these are required — matching `TracerouteParticipationEntry`'s
   * typing of the same underlying columns and what `TracerouteHistoryModal`'s
   * `DbTraceroute`-derived state requires. See discrepancy log below.
   */
  fromNodeId: string;
  toNodeId: string;
  /**
   * The `traceroutes.route`/`routeBack`/`snrTowards`/`snrBack` columns are
   * nullable at the DB level, and the spec sketch typed these `string | null`
   * accordingly. But `TracerouteHistoryModal.tsx` (not owned by WP1, must
   * compile unedited) assigns this type into `TracerouteWithHops`, which
   * extends the pre-existing `DbTraceroute` — itself typed with these fields
   * as non-nullable `string`. Matching that (already-imperfect) contract here
   * is what keeps the modal compiling; `toAggregateRows()` below still
   * defensively normalizes with `?? null` since the runtime value can be
   * `null` regardless of what this static type claims.
   */
  route: string;
  routeBack: string;
  snrTowards: string;
  snrBack: string;
  channel?: number | null;
  hopCount: number;
  /**
   * Real, non-nullable DB column (`traceroutes.createdAt`) — the handler
   * spreads the whole row (§D17), so this is always present on the wire even
   * though the spec sketch's named-field list omitted it. Named explicitly
   * (rather than left to the index signature) because `TracerouteHistoryModal`
   * assigns this type into `TracerouteWithHops` (`DbTraceroute & { hopCount }`),
   * which requires `createdAt: number` — an index-signature `unknown` is not
   * assignable to that. See SR_PHASE2_SPEC.md discrepancy log (§3.2/WP1).
   */
  createdAt: number;
  [key: string]: unknown;
}

/**
 * Error thrown by ApiService.request when the server returns a non-OK response.
 * Callers can distinguish by `status` (e.g. 429 for rate limit) and `code`
 * (machine-readable identifier from the server body) to pick a UX-appropriate
 * message instead of collapsing every failure to a single generic string.
 */
/** Where the key that opened a MeshCore group packet is stored (#5568). */
export type MeshCoreGroupKeyOrigin =
  | { kind: 'source'; sourceName: string; currentSource: boolean }
  | { kind: 'virtual' };

/**
 * Body of `POST /api/sources/:id/meshcore/packets/decode`. Mirrors
 * `GroupPacketPlaintext` in `src/server/utils/meshcorePacketPlaintext.ts`.
 */
export type MeshCoreGroupPacketPlaintext =
  | { decrypted: false; payloadType: number; channelHash: string }
  | {
      decrypted: true;
      payloadType: number;
      channelHash: string;
      channelName: string;
      keyOrigin: MeshCoreGroupKeyOrigin;
      text?: { sender: string | null; timestampSec: number; text: string };
      data?: { dataType: number; dataHex: string };
    };

export class ApiError extends Error {
  status: number;
  code?: string;
  body?: unknown;
  retryAfterSeconds?: number;

  constructor(message: string, status: number, options?: { code?: string; body?: unknown; retryAfterSeconds?: number }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = options?.code;
    this.body = options?.body;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

/** Routing-ACK outcome for an admin command that waited for one (#4482). */
export interface AdminCommandAck {
  acked: boolean;
  timedOut: boolean;
  errorReason: number | null;
  status: string;
}

/** Result payload of a settled admin command. */
export interface AdminCommandResult {
  message?: string;
  ack?: AdminCommandAck;
}

/** First response to POST /api/admin/commands — 200 (local) or 202 (remote). */
interface AdminCommandAccepted extends AdminCommandResult {
  success: boolean;
  /** Present only when the server opened a background operation. */
  operationId?: string;
  /** Present when the save started a verify job (`verify: true`, #4487). */
  verifyJobId?: string;
  status?: string;
}

/** Mirrors VerifyJob in src/server/services/adminVerifyJobService.ts. */
export interface AdminVerifyJob {
  id: string;
  sourceId: string;
  destinationNodeNum: number;
  command: string;
  section: string;
  status: 'waiting' | 'checking' | 'resending' | 'verified' | 'differs' | 'refused' | 'gave_up' | 'cancelled' | 'failed';
  createdAt: number;
  completedAt: number | null;
  deadline: number;
  sends: number;
  maxSends: number;
  checks: number;
  nextCheckAt: number | null;
  lastCheckOutcome: 'no_reply' | 'not_applied' | 'applied' | 'differs' | null;
  pendingFields: string[];
  differingFields: string[];
  error: { code: string; message: string } | null;
}

export const VERIFY_JOB_TERMINAL: ReadonlySet<AdminVerifyJob['status']> = new Set([
  'verified', 'differs', 'refused', 'gave_up', 'cancelled', 'failed',
]);

/** A snapshot of a background admin operation, as returned by the poll endpoint. */
interface AdminOperationSnapshot {
  // Mirrors AdminOperationStatus in src/server/services/adminOperationService.ts.
  // `rejected` (node refused) and `timed_out` (no answer) were split out of
  // `succeeded` in #4492 so a caller can tell the three apart from `status`
  // alone, rather than reaching into `result.ack`.
  status:
    | 'pending'
    | 'awaiting_passkey'
    | 'sending'
    | 'awaiting_ack'
    | 'succeeded'
    | 'rejected'
    | 'timed_out'
    | 'failed';
  result?: AdminCommandResult | null;
  error?: { code?: string; message?: string } | null;
}

/** The poll endpoint wraps its payload in the `{ success, data }` envelope. */
interface AdminOperationEnvelope extends AdminOperationSnapshot {
  data?: AdminOperationSnapshot;
}

class ApiService {
  private baseUrl = '';
  private configFetched = false;
  private configPromise: Promise<void> | null = null;

  // Get CSRF token from sessionStorage
  private getCsrfToken(): string | null {
    return sessionStorage.getItem('csrfToken');
  }

  // Get headers with CSRF token for mutation requests
  private getHeadersWithCsrf(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const csrfToken = this.getCsrfToken();
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    } else {
      logger.warn('[API] No CSRF token available for mutation request');
    }

    return headers;
  }

  // Refresh CSRF token
  private async refreshCsrfToken(): Promise<string> {
    logger.debug('Refreshing CSRF token...');
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/csrf-token`, {
      credentials: 'include',
    });

    if (!response.ok) {
      throw new Error('Failed to refresh CSRF token');
    }

    const data = await response.json();
    const token = data.csrfToken;
    sessionStorage.setItem('csrfToken', token);
    return token;
  }

  // Generic request method with credentials and CSRF token
  async request<T>(
    method: string,
    endpoint: string,
    body?: any,
    retryCount = 0
  ): Promise<T> {
    await this.ensureBaseUrl();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    // Add CSRF token for mutation requests
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method.toUpperCase())) {
      const csrfToken = this.getCsrfToken();

      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      } else {
        logger.warn('[API] No CSRF token available — mutation request will likely fail');
      }
    }

    const options: RequestInit = {
      method,
      headers,
      credentials: 'include', // Include cookies for session management
    };

    if (body) {
      options.body = JSON.stringify(body);
    }

    const response = await fetch(`${this.baseUrl}${endpoint}`, options);

    type ErrorBody = { error?: string; code?: string; retryAfterSeconds?: number };
    // A response body can be read only once: the CSRF check below keeps what
    // it read so the error path reuses it instead of reading it again.
    let errorBody: ErrorBody | undefined;

    // Handle CSRF token errors with retry
    if (response.status === 403 && retryCount < 1) {
      errorBody = await response.json().catch(() => ({ error: 'Request failed' })) as ErrorBody;
      if (typeof errorBody.error === 'string' && errorBody.error.toLowerCase().includes('csrf')) {
        logger.warn('CSRF token invalid, refreshing and retrying...');
        await this.refreshCsrfToken();
        return this.request<T>(method, endpoint, body, retryCount + 1);
      }
    }

    if (!response.ok) {
      const body = errorBody ?? await response.json().catch(() => ({ error: 'Request failed' })) as ErrorBody;
      const message = body.error || `Request failed with status ${response.status}`;
      const retryAfterHeader = response.headers.get('Retry-After');
      const retryAfterSeconds = body.retryAfterSeconds
        ?? (retryAfterHeader ? Number(retryAfterHeader) : undefined);
      throw new ApiError(message, response.status, {
        code: body.code,
        body,
        retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
      });
    }

    /*
     * Guard against the SPA fallback (#5078) and any other non-JSON body. The
     * check itself lives in `parseJsonResponse` so this and the MeshCore admin
     * console hook (#5268) share one implementation rather than two copies that
     * drift apart; `makeError` preserves the ApiError contract callers rely on.
     */
    return parseJsonResponse<T>(response, {
      context: endpoint,
      makeError: (message) => new ApiError(message, response.status),
    });
  }

  // Generic GET method
  async get<T>(endpoint: string): Promise<T> {
    return this.request<T>('GET', endpoint);
  }

  // Generic POST method
  async post<T>(endpoint: string, body?: any): Promise<T> {
    return this.request<T>('POST', endpoint, body);
  }

  // Generic PUT method
  async put<T>(endpoint: string, body?: any): Promise<T> {
    return this.request<T>('PUT', endpoint, body);
  }

  // Generic PATCH method
  async patch<T>(endpoint: string, body?: unknown): Promise<T> {
    return this.request<T>('PATCH', endpoint, body);
  }

  // Generic DELETE method
  async delete<T>(endpoint: string): Promise<T> {
    return this.request<T>('DELETE', endpoint);
  }

  /**
   * Run a free-form Meshtastic remote-admin CLI command against a remote node
   * through the source's Virtual Node (#6154). `args` is the user's raw
   * argument string (everything after `meshtastic --dest !xxxxxxxx`). Throws
   * ApiError on a non-2xx response; the error body carries `code` and `output`.
   */
  async sendMeshtasticCli(
    sourceId: string,
    destNodeId: string,
    args: string,
    opts?: { confirm?: boolean }
  ): Promise<{ output: string; stdout: string; stderr: string; exitCode: number; elapsedMs: number }> {
    const body = await this.post<{
      success: boolean;
      data: { output: string; stdout: string; stderr: string; exitCode: number; elapsedMs: number };
    }>(`/api/sources/${encodeURIComponent(sourceId)}/meshtastic/admin/cli`, {
      destNodeId,
      args,
      ...(opts?.confirm ? { confirm: true } : {}),
    });
    return body.data;
  }

  /**
   * Set the base URL directly, skipping auto-detection
   * Useful when the app already knows the base path from pathname
   */
  public setBaseUrl(url: string) {
    this.baseUrl = url;
    this.configFetched = true; // Skip auto-detection
  }

  private async ensureBaseUrl() {
    // If config is already fetched, return immediately
    if (this.configFetched) {
      return;
    }

    // If a config fetch is already in progress, wait for it
    if (this.configPromise) {
      return this.configPromise;
    }

    // Start the config fetch and store the promise for deduplication
    this.configPromise = this.fetchConfigWithRetry();

    try {
      await this.configPromise;
    } finally {
      // Clear the promise after completion (success or failure)
      this.configPromise = null;
    }
  }

  private async fetchConfigWithRetry(maxRetries = 3): Promise<void> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        // Get the base path from the current location
        const pathname = window.location.pathname;
        const pathParts = pathname.split('/').filter(Boolean);

        // Skip if we're on an API route (like /api/auth/oidc/callback)
        // These should never be used as base paths
        if (pathParts.length > 0 && pathParts[0] === 'api') {
          // We're on an API route, just try root config
          const potentialPaths: string[] = ['/api/config'];

          for (const configPath of potentialPaths) {
            try {
              const response = await fetch(configPath);

              if (response.ok) {
                // Check content type to ensure we got JSON, not HTML
                const contentType = response.headers.get('content-type');
                if (contentType && contentType.includes('application/json')) {
                  const config = await response.json();
                  this.baseUrl = config.baseUrl || '';
                  this.configFetched = true;
                  return; // Success, exit
                }
              }
            } catch {
              // Continue to next path
              continue;
            }
          }

          // Default to no base URL if we're on an API route
          this.baseUrl = '';
          this.configFetched = true;
          return;
        }

        // Build potential base paths from multiple segments
        // For /company/tools/meshmonitor, try:
        // 1. /api/config (root)
        // 2. /company/tools/meshmonitor/api/config
        // 3. /company/tools/api/config
        // 4. /company/api/config
        const potentialPaths: string[] = ['/api/config'];

        // Add paths from most specific to least specific
        for (let i = pathParts.length; i > 0; i--) {
          const basePath = '/' + pathParts.slice(0, i).join('/');
          potentialPaths.push(`${basePath}/api/config`);
        }

        // Try each potential path
        for (const configPath of potentialPaths) {
          try {
            const response = await fetch(configPath);

            if (response.ok) {
              // Check content type to ensure we got JSON, not HTML
              const contentType = response.headers.get('content-type');
              if (contentType && contentType.includes('application/json')) {
                const config = await response.json();
                this.baseUrl = config.baseUrl || '';
                this.configFetched = true;
                return; // Success, exit
              }
            }
          } catch {
            // Continue to next path
            continue;
          }
        }

        // If no config endpoint worked but we have path segments,
        // use the full path as the base URL (most likely scenario)
        if (pathParts.length > 0) {
          // Remove any trailing segments that look like app routes (not part of base path)
          // Keep segments until we hit something that looks like a route
          const appRoutes = ['nodes', 'channels', 'messages', 'settings', 'info', 'dashboard', 'packet-monitor'];
          const baseSegments = [];

          for (const segment of pathParts) {
            if (appRoutes.includes(segment.toLowerCase())) {
              break; // Stop at app routes
            }
            baseSegments.push(segment);
          }

          if (baseSegments.length > 0) {
            this.baseUrl = '/' + baseSegments.join('/');
            this.configFetched = true;
            logger.warn(`Using inferred base URL: ${this.baseUrl}`);
            return;
          }
        }

        // Default to no base URL
        this.baseUrl = '';
        this.configFetched = true;
        return;

      } catch (error) {
        lastError = error as Error;

        // Wait before retrying (exponential backoff)
        if (attempt < maxRetries - 1) {
          await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 1000));
        }
      }
    }

    // All retries failed, use fallback
    logger.warn('Failed to fetch config after retries, using default base URL', lastError);
    this.baseUrl = '';
    this.configFetched = true;
  }

  /**
   * Read `/api/config`. Pass the viewed source's id so the node address and
   * port are that source's, not the env default (#6353).
   */
  async getConfig(sourceId?: string | null) {
    await this.ensureBaseUrl();
    const params = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/config${params}`);
    if (!response.ok) throw new Error('Failed to fetch config');

    // Verify we got JSON, not HTML
    const contentType = response.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) {
      throw new Error('Config endpoint returned non-JSON response');
    }

    return response.json();
  }

  async getDeviceConfig(sourceId?: string | null) {
    await this.ensureBaseUrl();
    const params = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/device-config${params}`);
    if (!response.ok) throw new Error('Failed to fetch device config');
    return response.json();
  }

  async getConnectionStatus(sourceId?: string | null) {
    await this.ensureBaseUrl();
    const params = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/connection${params}`);
    if (!response.ok) throw new Error('Failed to fetch connection status');
    return response.json();
  }

  async getSystemStatus() {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/system/status`);
    if (!response.ok) throw new Error('Failed to fetch system status');
    return response.json();
  }

  async getNodes(sourceId?: string): Promise<DeviceInfo[]> {
    await this.ensureBaseUrl();
    const url = sourceId
      ? `${this.baseUrl}/api/nodes?sourceId=${encodeURIComponent(sourceId)}`
      : `${this.baseUrl}/api/nodes`;
    const response = await fetch(url);
    if (!response.ok) throw new Error('Failed to fetch nodes');
    const data = await response.json();
    return data.nodes || [];
  }

  async refreshNodes(sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/nodes/refresh`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: sourceId ? JSON.stringify({ sourceId }) : undefined,
    });
    if (!response.ok) throw new Error('Failed to refresh nodes');
    return response.json();
  }

  async getChannels(): Promise<Channel[]> {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/channels`);
    if (!response.ok) throw new Error('Failed to fetch channels');
    const data = await response.json();
    return data.channels || [];
  }

  async getAllChannels(sourceId?: string | null): Promise<Channel[]> {
    await this.ensureBaseUrl();
    const url = sourceId ? `${this.baseUrl}/api/channels/all?sourceId=${encodeURIComponent(sourceId)}` : `${this.baseUrl}/api/channels/all`;
    const response = await fetch(url);
    if (!response.ok) throw new Error('Failed to fetch all channels');
    return response.json();
  }

  async updateChannel(channelId: number, channelData: {
    name: string;
    psk?: string;
    role?: number;
    uplinkEnabled?: boolean;
    downlinkEnabled?: boolean;
    positionPrecision?: number;
    /** AES-CCM channel (#5248). Omit to keep the device's current setting. */
    useAead?: boolean;
  }, sourceId?: string | null): Promise<Channel> {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/channels/${channelId}`, {
      method: 'PUT',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...channelData, sourceId } : channelData),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to update channel');
    }

    const result = await response.json();
    return result.channel;
  }

  /**
   * Reorder device channel slots. Accepts the new slot assignment as an array
   * where the index is the new slot and the value is the old slot index.
   * E.g., [0, 2, 1, 3, 4, 5, 6, 7] swaps slots 1 and 2.
   */
  async reorderDeviceChannels(newOrder: number[], sourceId?: string | null): Promise<{ success: boolean; requiresReboot: boolean }> {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/channels/reorder`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { newOrder, sourceId } : { newOrder }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to reorder channels');
    }

    return response.json();
  }

  /**
   * Streams a response body to a browser download (blob + anchor click).
   * Filename resolves from opts.filename, else the response's
   * Content-Disposition header, else opts.defaultName, else a generic
   * fallback. Throws ApiError on non-ok (same as request()) before ever
   * touching the DOM. Mirrors request()'s CSRF/credentials handling for
   * mutating downloads (opts.method other than GET).
   */
  async download(endpoint: string, opts?: {
    method?: string; body?: unknown; filename?: string; defaultName?: string;
  }): Promise<void> {
    await this.ensureBaseUrl();

    const method = opts?.method ?? 'GET';
    const headers: Record<string, string> = {};

    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method.toUpperCase())) {
      Object.assign(headers, this.getHeadersWithCsrf());
    }

    const options: RequestInit = {
      method,
      headers,
      credentials: 'include',
    };

    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(opts.body);
    }

    const response = await fetch(`${this.baseUrl}${endpoint}`, options);

    if (!response.ok) {
      const body = await response.json().catch(() => ({ error: 'Request failed' })) as {
        error?: string;
        code?: string;
      };
      const message = body.error || `Request failed with status ${response.status}`;
      throw new ApiError(message, response.status, { code: body.code, body });
    }

    let filename = opts?.filename;
    if (!filename) {
      const contentDisposition = response.headers.get('Content-Disposition');
      if (contentDisposition) {
        const filenameMatch = contentDisposition.match(/filename="?([^"]+)"?/);
        if (filenameMatch) {
          filename = filenameMatch[1];
        }
      }
    }
    if (!filename) {
      filename = opts?.defaultName ?? `download-${Date.now()}`;
    }

    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }

  /**
   * GET an endpoint that returns text/* (not JSON) — e.g. a YAML backup
   * download whose caller already knows the filename. `request()` always
   * calls response.json(), which would throw on a text body; this bypasses
   * that. Throws ApiError on non-ok, same as request().
   */
  async getText(endpoint: string): Promise<string> {
    await this.ensureBaseUrl();

    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      credentials: 'include',
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({ error: 'Request failed' })) as {
        error?: string;
        code?: string;
      };
      const message = body.error || `Request failed with status ${response.status}`;
      throw new ApiError(message, response.status, { code: body.code, body });
    }

    return response.text();
  }

  /** Download the filtered message export (#5517) as a CSV file. */
  async exportMessagesCsv(params: MessageExportParams): Promise<void> {
    const query = buildMessageExportQuery(params);
    return this.download(`/api/messages/export${query ? `?${query}` : ''}`, {
      defaultName: `meshmonitor-messages-${Date.now()}.csv`,
    });
  }

  async exportChannel(channelId: number, sourceId?: string | null): Promise<void> {
    // The route requires ?sourceId (requireSourceId('query')); without it every export 400s.
    const qs = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    return this.download(`/api/channels/${channelId}/export${qs}`, {
      defaultName: `channel-${channelId}-${Date.now()}.json`,
    });
  }

  async importChannel(slotId: number, channelData: any, sourceId?: string | null): Promise<Channel> {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/channels/${slotId}/import`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { channel: channelData, sourceId } : { channel: channelData }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to import channel');
    }

    const result = await response.json();
    return result.channel;
  }

  /**
   * Decode a Meshtastic or MeshCore channel URL for preview. `sourceId` is
   * optional: for a MeshCore URL it lets the server name the import slot.
   */
  async decodeChannelUrl(url: string, sourceId?: string | null): Promise<any> {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/channels/decode-url`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      body: JSON.stringify({ url, ...(sourceId ? { sourceId } : {}) }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to decode channel URL');
    }

    return response.json();
  }


  async importConfig(url: string, nodeNum?: number, sourceId?: string | null): Promise<{ success: boolean; protocol?: 'meshcore'; slot?: number; alreadyPresent?: boolean; imported: { channels: number; channelDetails: any[]; loraConfig: boolean; failedChannels?: number; failedChannelDetails?: Array<{ index: number; name: string }> }; requiresReboot?: boolean }> {
    await this.ensureBaseUrl();
    // Use admin endpoint if nodeNum is provided (for remote nodes), otherwise use standard endpoint
    const endpoint = nodeNum !== undefined ? '/api/admin/import-config' : '/api/channels/import-config';
    // The remote import is sent through the given source's radio, so it needs
    // the source as much as the local one does (else the server uses the primary).
    const body = { url, ...(nodeNum !== undefined ? { nodeNum } : {}), ...(sourceId ? { sourceId } : {}) };
    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include', // Include cookies for session management
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to import configuration');
    }

    // Importing to a REMOTE node blocks on the passkey and a burst of admin
    // sends, so that endpoint answers 202 + operation id (#4482 follow-up).
    // Budget: up to 45s passkey + ~1s pacing per channel (8 max) + a
    // requestRemoteConfig round-trip, all of which can retransmit. 5 minutes
    // leaves room for that without the client abandoning a live import.
    return this.followAdminOperation(await response.json(), { timeoutMs: 300_000 });
  }

  /**
   * Ensure a session passkey is cached for a remote node.
   *
   * Acquisition costs up to 45s of mesh time, so the endpoint answers 202 +
   * operation id for remote nodes and this follows it to completion (#4482
   * follow-up). Local nodes answer synchronously — they need no passkey.
   */
  async ensureSessionPasskey<T extends { success: boolean }>(
    body: Record<string, unknown>,
  ): Promise<T> {
    const accepted = await this.post<AdminCommandAccepted>('/api/admin/ensure-session-passkey', body);
    return this.followAdminOperation<T>(accepted);
  }

  async encodeChannelUrl(channelIds: number[], includeLoraConfig: boolean, nodeNum?: number, sourceId?: string | null): Promise<string> {
    await this.ensureBaseUrl();
    // Use admin endpoint if nodeNum is provided (for remote nodes), otherwise use standard endpoint
    const endpoint = nodeNum !== undefined ? '/api/admin/export-config' : '/api/channels/encode-url';
    const body = nodeNum !== undefined ? { channelIds, includeLoraConfig, nodeNum } : { channelIds, includeLoraConfig, ...(sourceId ? { sourceId } : {}) };
    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include', // Include cookies for session management
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to encode channel URL');
    }

    const result = await response.json();
    return result.url;
  }

  /**
   * Likely-aircraft flight trails (#5364/#5365 Phase 3). `sourceIds` narrows
   * to those sources; the server intersects it with what the caller may read.
   * Unwraps the `ok()` envelope.
   */
  async getAircraftTrails(
    hours: number,
    sourceIds?: string[] | null,
  ): Promise<Array<{ sourceId: string; nodeNum: number; points: Array<{ lat: number; lon: number; alt: number | null; ts: number }> }>> {
    const params = new URLSearchParams({ hours: String(hours) });
    if (sourceIds && sourceIds.length > 0) params.set('sources', sourceIds.join(','));
    const body = await this.get<{
      success: boolean;
      data?: { trails?: Array<{ sourceId: string; nodeNum: number; points: Array<{ lat: number; lon: number; alt: number | null; ts: number }> }> };
    }>(`/api/aircraft/trails?${params}`);
    return body?.data?.trails ?? [];
  }

  /**
   * ADS-B flight match for a likely-aircraft node on one source (#5374).
   * Unwraps the `ok()` envelope; null when there is nothing to show.
   */
  async getFlightMatch(sourceId: string, nodeNum: number): Promise<FlightMatch | null> {
    const body = await this.get<{ success: boolean; data?: FlightMatch | null }>(
      `/api/sources/${encodeURIComponent(sourceId)}/nodes/${nodeNum >>> 0}/flight-match`,
    );
    return body?.data ?? null;
  }

  /**
   * Reliable PKI exchange state for one node on one source (#5691).
   * Unwraps the `ok()` envelope; null when nothing is recorded.
   */
  async getPkiExchangeState(sourceId: string, nodeNum: number): Promise<PkiExchangeState | null> {
    const body = await this.get<{ success: boolean; data?: PkiExchangeState | null }>(
      `/api/sources/${encodeURIComponent(sourceId)}/nodes/${nodeNum >>> 0}/pki-exchange`,
    );
    return body?.data ?? null;
  }

  async getMessages(limit: number = 100, sourceId?: string | null): Promise<MeshMessage[]> {
    await this.ensureBaseUrl();
    const params = new URLSearchParams({ limit: String(limit) });
    if (sourceId) params.set('sourceId', sourceId);
    const response = await fetch(`${this.baseUrl}/api/messages?${params}`);
    if (!response.ok) throw new Error('Failed to fetch messages');
    const data = await response.json();
    return data.messages || [];
  }

  async getChannelMessages(
    channel: number,
    limit: number = 100,
    offset: number = 0,
    sourceId?: string | null
  ): Promise<{ messages: MeshMessage[]; hasMore: boolean }> {
    await this.ensureBaseUrl();
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (sourceId) params.set('sourceId', sourceId);
    const response = await fetch(
      `${this.baseUrl}/api/messages/channel/${channel}?${params.toString()}`,
      { credentials: 'include' }
    );
    if (!response.ok) throw new Error('Failed to fetch channel messages');
    return response.json();
  }

  async getDirectMessages(
    nodeId1: string,
    nodeId2: string,
    limit: number = 100,
    offset: number = 0,
    sourceId?: string | null
  ): Promise<{ messages: MeshMessage[]; hasMore: boolean }> {
    await this.ensureBaseUrl();
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (sourceId) params.set('sourceId', sourceId);
    const response = await fetch(
      `${this.baseUrl}/api/messages/direct/${nodeId1}/${nodeId2}?${params.toString()}`,
      { credentials: 'include' }
    );
    if (!response.ok) throw new Error('Failed to fetch direct messages');
    return response.json();
  }

  async searchMessages(params: {
    q: string;
    caseSensitive?: boolean;
    scope?: 'all' | 'channels' | 'dms' | 'meshcore';
    channels?: number[];
    fromNodeId?: string;
    /** Epoch milliseconds. */
    startDate?: number;
    /** Epoch milliseconds. */
    endDate?: number;
    limit?: number;
    offset?: number;
    sourceId?: string;
  }): Promise<{
    success: boolean;
    count: number;
    total: number;
    data: Array<{
      id: string;
      text: string;
      fromNodeId?: string;
      fromNodeNum?: number;
      fromPublicKey?: string;
      toNodeId?: string;
      toNodeNum?: number;
      toPublicKey?: string;
      channel?: number;
      timestamp: number;
      rxTime?: number;
      source: 'standard' | 'meshcore';
    }>;
  }> {
    await this.ensureBaseUrl();
    const queryParams = new URLSearchParams();
    queryParams.set('q', params.q);
    if (params.caseSensitive) queryParams.set('caseSensitive', 'true');
    if (params.scope) queryParams.set('scope', params.scope);
    if (params.channels?.length) queryParams.set('channels', params.channels.join(','));
    if (params.fromNodeId) queryParams.set('fromNodeId', params.fromNodeId);
    if (params.startDate) queryParams.set('startDate', String(params.startDate));
    if (params.endDate) queryParams.set('endDate', String(params.endDate));
    if (params.limit) queryParams.set('limit', String(params.limit));
    if (params.offset) queryParams.set('offset', String(params.offset));
    if (params.sourceId) queryParams.set('sourceId', params.sourceId);

    const response = await fetch(
      `${this.baseUrl}/api/messages/search?${queryParams.toString()}`,
      { credentials: 'include' }
    );
    if (!response.ok) throw new Error('Failed to search messages');
    return response.json();
  }

  /**
   * Total message count for one source, split RF/MQTT (#5101), for the Info
   * tab's Total Messages breakdown. The server wraps the payload as
   * `{ success, data }`; ApiService.request does not unwrap, so this reads
   * `res.data` explicitly. `get()` does not check `response.ok` (see
   * parseJsonResponse) — it just parses whatever JSON came back — so a 403 or
   * 400 `fail()` body parses fine but carries no `data`, and this resolves to
   * `null` rather than throwing. A malformed/HTML response still throws out
   * of `get()` itself.
   */
  async getMessageCounts(sourceId: string): Promise<MessageCounts | null> {
    const res = await this.get<{ success: boolean; data?: MessageCounts }>(
      `/api/messages/counts?sourceId=${encodeURIComponent(sourceId)}`,
    );
    return res?.data ?? null;
  }

  async sendMessage(payload: {
    channel?: number;
    text: string;
    destination?: string;
  }): Promise<any> {
    // Validate and sanitize inputs
    const sanitizedPayload = {
      channel: validateChannel(payload.channel),
      text: sanitizeTextInput(payload.text),
      destination: validateNodeId(payload.destination)
    };

    if (!sanitizedPayload.text) {
      throw new Error('Message text cannot be empty');
    }

    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/messages/send`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sanitizedPayload),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to send message');
    }

    return response.json();
  }

  async sendTraceroute(nodeId: string, sourceId?: string) {
    // Validate node ID format
    const validatedNodeId = validateNodeId(nodeId);
    if (!validatedNodeId) {
      throw new Error('Invalid node ID provided for traceroute');
    }

    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/traceroute`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ destination: validatedNodeId, sourceId }),
    });

    if (!response.ok) {
      const error = await response.json();
      // Prefer the specific `message` (e.g. "Not connected to Meshtastic node")
      // over the generic `error` status reason, matching the v1 API error shape.
      throw new Error(error.message || error.error || 'Failed to send traceroute');
    }

    return response.json();
  }

  async requestPosition(nodeId: string, sourceId?: string) {
    // Validate node ID format
    const validatedNodeId = validateNodeId(nodeId);
    if (!validatedNodeId) {
      throw new Error('Invalid node ID provided for position request');
    }

    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/position/request`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ destination: validatedNodeId, sourceId }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.message || error.error || 'Failed to request position');
    }

    return response.json();
  }

  async getRecentTraceroutes() {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/traceroutes/recent`);
    if (!response.ok) throw new Error('Failed to fetch traceroutes');
    return response.json();
  }

  /**
   * Traceroute history between two specific nodes. The endpoint returns a
   * bare array (no `{success,data}` envelope), so `request()`'s pass-through
   * behavior (CLAUDE.md) is exactly what's needed here — no unwrapping.
   */
  async getTracerouteHistory(
    fromNodeNum: number,
    toNodeNum: number,
    limit: number = 50,
    sourceId?: string | null,
  ): Promise<TracerouteHistoryEntry[]> {
    // Scope to the active source so a single-source view (e.g. the radio/TCP
    // source) does not mix in traceroutes recorded by other sources — MQTT
    // broker/bridge sources record many flood-relayed copies of the same reply
    // (see backend traceroute history handler).
    const sourceQuery = sourceId ? `&sourceId=${encodeURIComponent(sourceId)}` : '';
    return this.get<TracerouteHistoryEntry[]>(
      `/api/traceroutes/history/${fromNodeNum}/${toNodeNum}?limit=${limit}${sourceQuery}`,
    );
  }

  async getBaseUrl(): Promise<string> {
    await this.ensureBaseUrl();
    return this.baseUrl;
  }

  async getNodesWithTelemetry(): Promise<string[]> {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/telemetry/available/nodes`);
    if (!response.ok) throw new Error('Failed to fetch telemetry nodes');
    const data = await response.json();
    return data.nodes || [];
  }

  /** `sourceId` scopes the stats to one source; without it the server pools every readable source. */
  async getDirectNeighborStats(hoursBack: number = 24, sourceId?: string): Promise<Record<number, { avgRssi: number; packetCount: number; lastHeard: number }>> {
    await this.ensureBaseUrl();
    const scope = sourceId ? `&sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/direct-neighbors?hours=${hoursBack}${scope}`, {
      credentials: 'include',
    });
    if (!response.ok) {
      throw new Error('Failed to fetch direct neighbor stats');
    }
    const data = await response.json();
    return data.success ? data.data : {};
  }

  /**
   * Fetch the derived signal trend / link-attenuation indicator for a node
   * (issue #4110). `sourceId` is required by the endpoint — callers must only
   * invoke this when a concrete source is selected.
   */
  /**
   * A node's rename history (#5862). `nodeId` is `!aabbccdd`, a decimal
   * nodeNum, or a MeshCore public key. Newest first.
   */
  async getNodeNameHistory(nodeId: string): Promise<NodeNameHistoryEntry[]> {
    const body = await this.get<{ success: boolean; data: { entries: NodeNameHistoryEntry[] } }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/name-history`,
    );
    return body.data?.entries ?? [];
  }

  /**
   * The rationale behind a node's ESTIMATED position (#4609, #5900): how the
   * radius was derived and which anchors fed it. 404s (rejects) for a node with
   * no estimate. The server wraps the payload as `{ success, data }`;
   * `request()` does not unwrap, so read `body.data`.
   */
  async getPositionEstimate(nodeNum: number): Promise<PositionEstimateRationale> {
    const body = await this.get<{ success: boolean; data: PositionEstimateRationale }>(
      `/api/nodes/${encodeURIComponent(String(nodeNum))}/position-estimate`,
    );
    return body.data;
  }

  async getSignalTrend(nodeId: string, sourceId: string): Promise<SignalTrendResult> {
    // Validate the node id up front (throws on a malformed id) for consistency
    // with getTelemetry and the other node-scoped methods.
    const validatedNodeId = validateNodeId(nodeId);
    const qs = `?sourceId=${encodeURIComponent(sourceId)}`;
    // The server wraps the payload as { success, data }; ApiService.request does
    // not unwrap, so read body.data explicitly.
    const body = await this.get<{ success: boolean; data: SignalTrendResult }>(
      `/api/telemetry/${encodeURIComponent(validatedNodeId ?? nodeId)}/signal-trend${qs}`,
    );
    return body.data;
  }

  /**
   * Candidate Meshtastic 2.8 node-number changes on ONE source (issue #5032).
   *
   * 2.8 derives a node's number from its public key instead of its MAC, so an
   * upgraded node arrives as a brand-new node with orphaned history. This
   * reports which new node looks like which old one. Read-only and advisory —
   * nothing is merged on the strength of it.
   *
   * `sourceId` is required by the endpoint; detection never compares across
   * sources. Unwraps the `{success,data}` envelope, which `request()`
   * deliberately does not.
   */
  async getNodeIdentityChanges(sourceId: string): Promise<IdentityChangeReport> {
    const body = await this.get<{ success: boolean; data: IdentityChangeReport }>(
      `/api/nodes/identity-changes?sourceId=${encodeURIComponent(sourceId)}`,
    );
    return body.data;
  }

  /**
   * Dry-run a node identity merge: what would move, what would be dropped,
   * per table. Writes nothing.
   *
   * The server produces this with the same code that performs the merge, so
   * the numbers shown to the operator are the ones that will actually apply.
   * Admin-only.
   */
  async previewNodeIdentityMerge(
    sourceId: string,
    fromNodeNum: number,
    toNodeNum: number,
  ): Promise<MergePreview> {
    const body = await this.post<{ success: boolean; data: MergePreview }>(
      '/api/nodes/identity-changes/merge/preview',
      { sourceId, fromNodeNum, toNodeNum },
    );
    return body.data;
  }

  /**
   * Perform the merge. `confirm` is sent explicitly — the server refuses
   * without it, so a merge cannot happen on a request that never saw a preview.
   *
   * `acknowledgeNoUndo` is only accepted, and only required, when the preview
   * reported `undoable: false`.
   */
  async mergeNodeIdentities(
    sourceId: string,
    fromNodeNum: number,
    toNodeNum: number,
    options: { acknowledgeNoUndo?: boolean } = {},
  ): Promise<MergeResult> {
    const body = await this.post<{ success: boolean; data: MergeResult }>(
      '/api/nodes/identity-changes/merge',
      {
        sourceId,
        fromNodeNum,
        toNodeNum,
        confirm: true,
        acknowledgeNoUndo: options.acknowledgeNoUndo === true,
      },
    );
    return body.data;
  }

  /** Merges recorded on one source, newest first. */
  async getNodeIdentityMerges(sourceId: string): Promise<MergeRecord[]> {
    const body = await this.get<{ success: boolean; data: { merges: MergeRecord[] } }>(
      `/api/nodes/identity-changes/merges?sourceId=${encodeURIComponent(sourceId)}`,
    );
    return body.data.merges;
  }

  /** Reverse a merge. The sourceId is what the server checks the caller's grant against. */
  async undoNodeIdentityMerge(mergeId: string, sourceId: string): Promise<MergeRecord> {
    const body = await this.post<{ success: boolean; data: MergeRecord }>(
      `/api/nodes/identity-changes/merges/${encodeURIComponent(mergeId)}/undo`,
      { sourceId },
    );
    return body.data;
  }

  /**
   * Traceroutes a node took part in (endpoint or intermediate hop) on ONE source.
   * Backs the Node Details traceroute picker. Unwraps the `{success,data}`
   * envelope here because `request()` deliberately does not (CLAUDE.md).
   */
  async getTracerouteParticipation(
    nodeNum: number,
    sourceId: string,
    opts: { hours?: number; limit?: number } = {},
  ): Promise<TracerouteParticipationEntry[]> {
    const params = new URLSearchParams({ sourceId });
    if (opts.hours != null) params.set('hours', String(opts.hours));
    if (opts.limit != null) params.set('limit', String(opts.limit));
    const body = await this.get<{ success: boolean; data: { entries: TracerouteParticipationEntry[] } }>(
      `/api/traceroutes/participation/${nodeNum}?${params.toString()}`,
    );
    return body.data?.entries ?? [];
  }

  /**
   * Delivery event timeline for one message on ONE source (Delivery
   * Diagnostics epic #4816, Phase 3). Backs the Delivery Details modal
   * timeline. Unwraps the `{success,data}` envelope here because `request()`
   * deliberately does not (CLAUDE.md). Returns [] when the message has no
   * recorded events (older messages predating Phase 3 legitimately do).
   */
  async getMessageEvents(sourceId: string, messageId: string): Promise<MessageEvent[]> {
    const body = await this.get<{ success: boolean; data: { events: MessageEvent[] } }>(
      `/api/sources/${sourceId}/messages/${encodeURIComponent(messageId)}/events`,
    );
    return body.data?.events ?? [];
  }

  /**
   * Meshtastic Heard-By list for one message on ONE source (Delivery
   * Diagnostics epic #4816, Phase 4 WP3). Backs the Delivery Details modal
   * Propagation section for Meshtastic channel messages. Candidate
   * resolution (relay byte → node names) happens server-side. Returns []
   * when no re-flood was observed (or the message predates migration 152).
   */
  async getMeshtasticHeardBy(sourceId: string, messageId: string): Promise<MeshtasticHeardByEntry[]> {
    const body = await this.get<{ success: boolean; data: { heardBy: MeshtasticHeardByEntry[] } }>(
      `/api/sources/${sourceId}/messages/${encodeURIComponent(messageId)}/heard-by`,
    );
    return body.data?.heardBy ?? [];
  }

  /** Generate a source-scoped Meshtastic SharedContact URL for a node. */
  async getMeshtasticContactUrl(nodeNum: number, sourceId: string): Promise<string> {
    const body = await this.get<{ success: boolean; data: MeshtasticContactUrl }>(
      `/api/nodes/${nodeNum}/contact-url?sourceId=${encodeURIComponent(sourceId)}`,
    );
    return body.data.url;
  }

  /**
   * Import a Meshtastic contact URL into a source (#5317) — the decode side of
   * `getMeshtasticContactUrl`, which is how a node that has never been heard
   * gets a row to message.
   */
  async importMeshtasticContactUrl(
    url: string,
    sourceId: string,
  ): Promise<{ node: DeviceInfo | null; alreadyKnown: boolean }> {
    const body = await this.post<{
      success: boolean;
      data: { node: DeviceInfo | null; alreadyKnown: boolean };
    }>('/api/nodes/import-contact-url', { url, sourceId });
    return body.data;
  }

  async updateTracerouteInterval(minutes: number) {
    // Validate interval minutes
    const validatedMinutes = validateIntervalMinutes(minutes);

    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/settings/traceroute-interval`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ intervalMinutes: validatedMinutes }),
    });

    if (!response.ok) {
      throw new Error('Failed to update traceroute interval');
    }

    return response.json();
  }

  async purgeNodes(olderThanHours: number, sourceId?: string) {
    // Validate hours parameter
    const validatedHours = validateHours(olderThanHours);

    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/purge/nodes`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { olderThanHours: validatedHours, sourceId } : { olderThanHours: validatedHours }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to purge nodes');
    }

    return response.json();
  }

  async purgeTelemetry(olderThanHours: number, sourceId?: string) {
    // Validate hours parameter
    const validatedHours = validateHours(olderThanHours);

    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/purge/telemetry`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      // sourceId scopes the purge to one source; omitted = every source.
      body: JSON.stringify(sourceId ? { olderThanHours: validatedHours, sourceId } : { olderThanHours: validatedHours }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to purge telemetry');
    }

    return response.json();
  }

  async purgeMessages(olderThanHours: number) {
    // Validate hours parameter
    const validatedHours = validateHours(olderThanHours);

    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/purge/messages`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ olderThanHours: validatedHours }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to purge messages');
    }

    return response.json();
  }

  /** @param sourceId Scope the purge to one source; omit from the global Danger Zone. */
  async purgeTraceroutes(sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/purge/traceroutes`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { sourceId } : {}),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to purge traceroutes');
    }

    return response.json();
  }

  // ── Telemetry outlier purge (#5333) ──
  // request() returns the raw `{ success, data }` body; unwrap `data` here.

  async getTelemetryOutlierTypes(sourceId: string): Promise<string[]> {
    const body = await this.request<{ data: { types: string[] } }>(
      'GET',
      `/api/purge/telemetry/outliers/types?sourceId=${encodeURIComponent(sourceId)}`,
    );
    return body.data.types;
  }

  async previewTelemetryOutliers(req: TelemetryOutlierRequest): Promise<OutlierPreview> {
    const body = await this.request<{ data: OutlierPreview }>('POST', '/api/purge/telemetry/outliers/preview', req);
    return body.data;
  }

  async purgeTelemetryOutliers(
    req: TelemetryOutlierRequest & { cutoffId: number; fingerprint: string },
  ): Promise<OutlierPurgeResult> {
    const body = await this.request<{ data: OutlierPurgeResult }>('POST', '/api/purge/telemetry/outliers', req);
    return body.data;
  }

  async purgeNeighborInfo(nodeId: string, sourceId?: string | null) {
    await this.ensureBaseUrl();
    // The route requires a source (requireSourceId): the rows are per-source.
    const qs = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/nodes/${nodeId}/neighbors${qs}`, {
      method: 'DELETE',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to purge neighbor info');
    }

    return response.json();
  }

  async getLongestActiveRouteSegment(sourceId?: string | null): Promise<RouteSegmentRecords | null> {
    await this.ensureBaseUrl();
    const qs = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/route-segments/longest-active${qs}`);

    if (!response.ok) {
      throw new Error('Failed to fetch longest active route segment');
    }

    return response.json();
  }

  async getRecordHolderRouteSegment(sourceId?: string | null): Promise<RouteSegmentRecords | null> {
    await this.ensureBaseUrl();
    const qs = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/route-segments/record-holder${qs}`);

    if (!response.ok) {
      throw new Error('Failed to fetch record holder route segment');
    }

    return response.json();
  }

  /**
   * Clears a source's record holder (#5101). `transport` omitted clears every
   * class (legacy behaviour); passing one clears only that class, leaving the
   * others intact.
   */
  async clearRecordHolderSegment(sourceId?: string | null, transport?: NodeTransportClass): Promise<unknown> {
    await this.ensureBaseUrl();
    const params = new URLSearchParams();
    if (sourceId) params.set('sourceId', sourceId);
    if (transport) params.set('transport', transport);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const response = await fetch(`${this.baseUrl}/api/route-segments/record-holder${qs}`, {
      method: 'DELETE',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to clear record holder');
    }

    return response.json();
  }

  // Configuration methods
  /**
   * Traffic Management replay (#5670): what position dedup and rate limit
   * would have dropped from this source's packet log with the given values.
   * A read: it sends nothing to the node and saves nothing.
   */
  async getTrafficManagementReplay(
    sourceId: string,
    settings: ReplaySettings,
  ): Promise<TrafficReplayResponse> {
    const params = new URLSearchParams({
      sourceId,
      positionMinIntervalSecs: String(settings.positionMinIntervalSecs),
      rateLimitWindowSecs: String(settings.rateLimitWindowSecs),
      rateLimitMaxPackets: String(settings.rateLimitMaxPackets),
    });
    const body = await this.get<{ success: boolean; data: TrafficReplayResponse }>(
      `/api/packets/traffic-management/replay?${params}`,
    );
    return body.data;
  }

  async getCurrentConfig(sourceId?: string | null) {
    await this.ensureBaseUrl();
    // Add cache-busting parameter to ensure fresh data after device reboot
    const timestamp = Date.now();
    const params = new URLSearchParams({ t: String(timestamp) });
    if (sourceId) params.set('sourceId', sourceId);
    const response = await fetch(`${this.baseUrl}/api/config/current?${params}`);
    if (!response.ok) throw new Error('Failed to fetch current configuration');
    const config = await response.json();
    logger.debug(`[API] Received config - hopLimit: ${config?.deviceConfig?.lora?.hopLimit}`);
    return config;
  }

  async setDeviceConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/device`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set device configuration');
    }

    return response.json();
  }

  async setNetworkConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/network`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set network configuration');
    }

    return response.json();
  }

  async setLoRaConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/lora`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set LoRa configuration');
    }

    return response.json();
  }

  async setPositionConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/position`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set position configuration');
    }

    return response.json();
  }

  async setMQTTConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/mqtt`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      // Keep `code` and the body so the form can localise INVALID_MQTT_ROOT (#6338).
      throw new ApiError(error.error || 'Failed to set MQTT configuration', response.status, {
        code: error.code,
        body: error,
      });
    }

    return response.json();
  }

  async setNeighborInfoConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/neighborinfo`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set NeighborInfo configuration');
    }

    return response.json();
  }

  async setPowerConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/power`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set power configuration');
    }

    return response.json();
  }

  async setDisplayConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/display`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set display configuration');
    }

    return response.json();
  }

  async setTelemetryConfig(config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/module/telemetry`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set telemetry configuration');
    }

    return response.json();
  }

  // Generic method to set any module configuration
  // moduleType should be one of: extnotif, storeforward, rangetest, cannedmsg, audio,
  // remotehardware, detectionsensor, paxcounter, serial, ambientlighting
  async setModuleConfig(moduleType: string, config: any, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/module/${moduleType}`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { ...config, sourceId } : config),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({})) as { error?: string; code?: string };
      // ApiError keeps the machine code so a caller can show its own text (#5745).
      throw new ApiError(error.error || `Failed to set ${moduleType} configuration`, response.status, {
        code: error.code,
        body: error,
      });
    }

    return response.json();
  }

  async setNodeOwner(longName: string, shortName: string, isUnmessagable?: boolean, isLicensed?: boolean, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/owner`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ longName, shortName, isUnmessagable, isLicensed, ...(sourceId ? { sourceId } : {}) }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to set node owner');
    }

    return response.json();
  }

  /**
   * Set the free-text per-node notes annotation (#3921). MeshMonitor-local
   * only — never synced to the mesh. An empty string clears the note.
   */
  async setNodeNotes(nodeId: string, notes: string, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/nodes/${encodeURIComponent(nodeId)}/notes`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ notes, ...(sourceId ? { sourceId } : {}) }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Failed to set node notes');
    }

    return response.json();
  }

  /**
   * Set or clear a node's channel by hand and lock or unlock it (#5923).
   * MeshMonitor-local only. `channel: null` clears it.
   */
  async setNodeChannel(nodeId: string, channel: number | null, locked: boolean, sourceId: string) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/nodes/${encodeURIComponent(nodeId)}/channel`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ channel, locked, sourceId }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Failed to set node channel');
    }

    return response.json();
  }

  async requestConfig(configType: number, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/request`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { configType, sourceId } : { configType }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to request configuration');
    }

    return response.json();
  }

  async requestModuleConfig(configType: number, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/config/module/request`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { configType, sourceId } : { configType }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to request module configuration');
    }

    return response.json();
  }

  async rebootDevice(seconds: number = 5, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/device/reboot`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { seconds, sourceId } : { seconds }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to reboot device');
    }

    return response.json();
  }

  async purgeNodeDb(seconds: number = 0, sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/device/purge-nodedb`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify(sourceId ? { seconds, sourceId } : { seconds }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to purge node database');
    }

    return response.json();
  }

  async restartContainer() {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/system/restart`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include'
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to restart/shutdown');
    }

    return response.json();
  }

  // Connection control methods
  async disconnectFromNode(sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/connection/disconnect`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: sourceId ? JSON.stringify({ sourceId }) : undefined,
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to disconnect');
    }

    return response.json();
  }

  async reconnectToNode(sourceId?: string | null) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/connection/reconnect`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: sourceId ? JSON.stringify({ sourceId }) : undefined,
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to reconnect');
    }

    return response.json();
  }

  async getConnectionInfo(sourceId?: string | null): Promise<{
    connected: boolean;
    nodeResponsive: boolean;
    configuring: boolean;
    nodeIp: string;
    defaultIp: string;
    defaultPort: number;
    isOverridden: boolean;
    tcpPort: number;
    userDisconnected?: boolean;
  }> {
    await this.ensureBaseUrl();
    const url = sourceId
      ? `${this.baseUrl}/api/connection/info?sourceId=${encodeURIComponent(sourceId)}`
      : `${this.baseUrl}/api/connection/info`;
    const response = await fetch(url, {
      credentials: 'include'
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to get connection info');
    }

    return response.json();
  }

  async configureConnection(nodeIp: string): Promise<{ success: boolean; message: string; nodeIp: string }> {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/connection/configure`, {
      method: 'POST',
      headers: this.getHeadersWithCsrf(),
      credentials: 'include',
      body: JSON.stringify({ nodeIp })
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to configure connection');
    }

    return response.json();
  }

  async getVirtualNodeStatus() {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/virtual-node/status`, {
      credentials: 'include'
    });

    if (!response.ok) {
      throw new Error('Failed to fetch virtual node status');
    }

    return response.json();
  }

  async getServerInfo() {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/server-info`, {
      credentials: 'include'
    });

    if (!response.ok) {
      throw new Error('Failed to fetch server info');
    }

    return response.json();
  }

  async getSecurityKeys(sourceId?: string | null): Promise<{ publicKey: string | null; privateKey: string | null }> {
    await this.ensureBaseUrl();
    const qs = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const response = await fetch(`${this.baseUrl}/api/device/security-keys${qs}`, {
      credentials: 'include'
    });

    if (!response.ok) {
      throw new Error('Failed to fetch security keys');
    }

    return response.json();
  }

  /**
   * Send an admin command, transparently following the async operation the
   * server opens for remote nodes (#4482).
   *
   * A remote admin command can take up to 75s of mesh time (session passkey +
   * routing ACK). The server no longer holds the HTTP request open for that —
   * it replies 202 with an operation id, and this polls until the operation
   * settles. Callers keep their plain `await` semantics and the same result
   * shape (`message`, optional `ack`); only the transport underneath changed.
   *
   * A local-node command still returns its result in the first response, so
   * this resolves without any polling at all.
   */
  async sendAdminCommand<T extends { success: boolean; message?: string }>(
    body: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<T> {
    const accepted = await this.post<AdminCommandAccepted>('/api/admin/commands', body);
    return this.followAdminOperation<T>(accepted, options);
  }

  /** Verified-save jobs (#4487): every admin sees every job. */
  async getVerifyJobs(): Promise<AdminVerifyJob[]> {
    const res = await this.get<{ success: boolean; data: AdminVerifyJob[] }>('/api/admin/verify-jobs');
    return res.data ?? [];
  }

  async cancelVerifyJob(id: string): Promise<AdminVerifyJob> {
    const res = await this.post<{ success: boolean; data: AdminVerifyJob }>(`/api/admin/verify-jobs/${encodeURIComponent(id)}/cancel`);
    return res.data;
  }

  /**
   * Follow a background admin operation to completion (#4482).
   *
   * Shared by every endpoint that can answer 202 + operation id — admin
   * commands, session-passkey acquisition, and remote config import all block
   * on the same mesh round-trips and are followed the same way. A response
   * without an operation id is already final and passes straight through.
   */
  private async followAdminOperation<T>(
    accepted: AdminCommandAccepted,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    // Local node (or any server that answered synchronously): already done.
    if (!accepted?.operationId) {
      return accepted as unknown as T;
    }

    const operationId: string = accepted.operationId;
    const startedAt = Date.now();
    // Default sits above a single command's ~75s worst case (45s passkey +
    // 30s ACK). Longer operations pass their own budget — a remote config
    // import adds ~1s of pacing per channel plus a requestRemoteConfig
    // round-trip on top of the passkey leg, which 120s does not cover with
    // any margin on a retransmitting link.
    const overallTimeoutMs = options?.timeoutMs ?? 120_000;
    let delayMs = 500;

    for (;;) {
      if (options?.signal?.aborted) {
        throw new ApiError('Admin command polling aborted', 0, { code: 'ABORTED' });
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      // Ease off quickly at first, then settle into a steady 2s poll.
      delayMs = Math.min(delayMs * 1.5, 2000);

      if (Date.now() - startedAt > overallTimeoutMs) {
        throw new ApiError(
          'Timed out waiting for the admin command to complete',
          504,
          { code: 'OPERATION_POLL_TIMEOUT' },
        );
      }

      let snapshot: AdminOperationEnvelope;
      try {
        snapshot = await this.get<AdminOperationEnvelope>(`/api/admin/operations/${operationId}`);
      } catch (error) {
        // A restarted server drops in-flight operations; surface that plainly
        // rather than spinning until the overall timeout.
        if (error instanceof ApiError && error.status === 404) {
          throw new ApiError(
            'The admin operation is no longer available (the server may have restarted)',
            404,
            { code: 'OPERATION_NOT_FOUND' },
          );
        }
        throw error;
      }

      const operation = snapshot?.data ?? snapshot;
      // `rejected` and `timed_out` are terminal too (#4492). They MUST be
      // handled here — before #4492 both settled as `succeeded`, so omitting
      // them would leave this loop polling a settled operation until the
      // overall timeout.
      //
      // They resolve rather than throw, and carry `result.ack` exactly as
      // before, so the existing ACK branching in the UI keeps working
      // unchanged; `status` is added alongside for callers that want to read
      // the outcome directly instead of destructuring the ack.
      if (
        operation?.status === 'succeeded' ||
        operation?.status === 'rejected' ||
        operation?.status === 'timed_out'
      ) {
        return {
          success: true,
          status: operation.status,
          ...(operation.result ?? {}),
        } as unknown as T;
      }
      if (operation?.status === 'failed') {
        const failure = operation.error ?? {};
        throw new ApiError(
          failure.message || 'Admin command failed',
          502,
          { code: failure.code, body: operation },
        );
      }
      // Still pending / awaiting_passkey / sending / awaiting_ack — keep polling.
    }
  }

  async setSecurityConfig(config: {
    adminKeys: string[];
    isManaged: boolean;
    serialEnabled: boolean;
    debugLogApiEnabled: boolean;
    adminChannelEnabled: boolean;
    // Optional: set a new private key on the LOCAL node (#4632). Omitted for
    // every other security change so the firmware keeps the existing identity.
    privateKey?: string;
    // Optional: sent only when the user changed the policy (#5612). Left out,
    // the server keeps the value it reads from the node.
    packetSignaturePolicy?: number;
  }, sourceId?: string | null): Promise<{ success: boolean }> {
    return this.post('/api/admin/commands', {
      command: 'setSecurityConfig',
      config,
      ...(sourceId ? { sourceId } : {})
    });
  }

  async fetchLinkPreview(url: string) {
    await this.ensureBaseUrl();
    const response = await fetch(`${this.baseUrl}/api/link-preview?url=${encodeURIComponent(url)}`, {
      credentials: 'include'
    });

    if (!response.ok) {
      throw new Error('Failed to fetch link preview');
    }

    return response.json();
  }

  // ===== Channel Database Methods (Session-based API) =====

  /**
   * Get all channel database entries
   */
  async getChannelDatabaseEntries(protocol?: 'meshtastic' | 'meshcore' | 'all'): Promise<{
    success: boolean;
    count: number;
    data: ChannelDatabaseEntry[];
  }> {
    // Meshtastic rows only by default: callers treat an entry as a Meshtastic
    // virtual channel. Pass 'all' to include MeshCore rows (#5552).
    return this.get(protocol ? `/api/channel-database?protocol=${protocol}` : '/api/channel-database');
  }

  /**
   * Ask the server to open one captured GRP_TXT / GRP_DATA frame (#5567,
   * #5568). The server decrypts with a channel key the viewer may read and
   * returns plaintext only; `decrypted: false` covers both "no such key" and
   * "no access to it".
   */
  async decodeMeshCoreGroupPacket(sourceId: string, rawHex: string): Promise<MeshCoreGroupPacketPlaintext> {
    const body = await this.post<{ success: boolean; data: MeshCoreGroupPacketPlaintext }>(
      `/api/sources/${encodeURIComponent(sourceId)}/meshcore/packets/decode`,
      { rawHex },
    );
    return body.data;
  }

  /**
   * Copy one MeshCore source's device channels into the channel database as
   * MeshCore virtual channels (#5552). Secrets stay on the server.
   */
  async importMeshcoreChannels(sourceId: string): Promise<{
    success: boolean;
    data: {
      imported: Array<{ id: number; name: string }>;
      skipped: Array<{ name: string; reason: 'duplicate' | 'no_secret' }>;
    };
  }> {
    return this.post('/api/channel-database/import-meshcore', { sourceId });
  }

  /**
   * Get a specific channel database entry
   */
  async getChannelDatabaseEntry(id: number): Promise<{
    success: boolean;
    data: ChannelDatabaseEntry;
  }> {
    return this.get(`/api/channel-database/${id}`);
  }

  /**
   * Create a new channel database entry
   */
  async createChannelDatabaseEntry(entry: {
    name: string;
    psk: string;
    pskLength?: number;
    description?: string;
    isEnabled?: boolean;
    enforceNameValidation?: boolean;
    useAead?: boolean;
    /** Defaults to 'meshtastic'. A MeshCore `#name` may omit `psk`. */
    protocol?: 'meshtastic' | 'meshcore';
  }): Promise<{
    success: boolean;
    data: ChannelDatabaseEntry;
    message: string;
  }> {
    return this.post('/api/channel-database', entry);
  }

  /**
   * Update a channel database entry
   */
  async updateChannelDatabaseEntry(
    id: number,
    updates: {
      name?: string;
      psk?: string;
      description?: string;
      isEnabled?: boolean;
      enforceNameValidation?: boolean;
      useAead?: boolean;
    }
  ): Promise<{
    success: boolean;
    data: ChannelDatabaseEntry;
    message: string;
  }> {
    return this.put(`/api/channel-database/${id}`, updates);
  }

  /**
   * Delete a channel database entry
   */
  async deleteChannelDatabaseEntry(id: number): Promise<{
    success: boolean;
    message: string;
  }> {
    return this.delete(`/api/channel-database/${id}`);
  }

  /**
   * Reorder channel database entries
   */
  async reorderChannelDatabaseEntries(channels: { id: number; sortOrder: number }[]): Promise<{
    success: boolean;
    message: string;
  }> {
    return this.put('/api/channel-database/reorder', { channels });
  }

  /**
   * Trigger retroactive decryption for a specific channel
   */
  async triggerRetroactiveDecryption(channelId: number): Promise<{
    success: boolean;
    message: string;
    progress: RetroactiveDecryptionProgress | null;
  }> {
    return this.post(`/api/channel-database/${channelId}/retroactive-decrypt`);
  }

  /**
   * Get retroactive decryption progress
   */
  async getRetroactiveDecryptionProgress(): Promise<{
    success: boolean;
    isRunning: boolean;
    progress: RetroactiveDecryptionProgress | null;
  }> {
    return this.get('/api/channel-database/retroactive-decrypt/progress');
  }

  // ==================== News API ====================

  /**
   * Get cached news feed
   */
  // -------------------------------------------------------------------------
  // Privacy disclosure links + operator-hosted documents (#5156)
  //
  // NOTE: these endpoints use the `ok()` envelope, and `request()` does NOT
  // unwrap `data` — hence the explicit `.data` reads below.
  // -------------------------------------------------------------------------

  /**
   * Which privacy/terms/contact links this instance publishes. Unauthenticated
   * — the whole point is that a logged-out visitor can find the policy. Never
   * throws: a footer must not break the page it is rendered in.
   */
  async getPrivacyLinks(): Promise<PrivacyLink[]> {
    try {
      const res = await this.get<{ success: boolean; data: PrivacyLink[] }>('/api/privacy/links');
      return res?.data ?? [];
    } catch {
      return [];
    }
  }

  /** The Markdown source of one operator-hosted document. Unauthenticated. */
  async getPrivacyDocument(slug: PrivacyDocumentSlug): Promise<PrivacyDocumentPayload> {
    const res = await this.get<{ success: boolean; data: PrivacyDocumentPayload }>(
      `/api/privacy/documents/${slug}`,
    );
    return res.data;
  }

  /** Every hosted document, bodies included. Requires settings:read. */
  async getPrivacyDocumentsAdmin(): Promise<PrivacyDocumentAdmin[]> {
    const res = await this.get<{ success: boolean; data: PrivacyDocumentAdmin[] }>(
      '/api/privacy/admin/documents',
    );
    return res?.data ?? [];
  }

  /** Create or replace a hosted document. Requires settings:write. */
  async savePrivacyDocument(
    slug: PrivacyDocumentSlug,
    title: string,
    content: string,
  ): Promise<PrivacyDocumentAdmin> {
    const res = await this.put<{ success: boolean; data: PrivacyDocumentAdmin }>(
      `/api/privacy/admin/documents/${slug}`,
      { title, content },
    );
    return res.data;
  }

  /** Unpublish a hosted document. Requires settings:write. */
  async deletePrivacyDocument(slug: PrivacyDocumentSlug): Promise<void> {
    await this.delete(`/api/privacy/admin/documents/${slug}`);
  }

  async getNewsFeed(): Promise<{
    version: string;
    lastUpdated: string;
    items: Array<{
      id: string;
      title: string;
      content: string;
      date: string;
      category: 'release' | 'security' | 'feature' | 'maintenance';
      priority: 'normal' | 'important';
    }>;
  }> {
    return this.get('/api/news');
  }

  /**
   * Get user's news status (last seen, dismissed items)
   */
  async getUserNewsStatus(): Promise<{
    lastSeenNewsId: string | null;
    dismissedNewsIds: string[];
  }> {
    return this.get('/api/news/user/status');
  }

  /**
   * Update user's news status
   */
  async updateUserNewsStatus(lastSeenNewsId: string | null, dismissedNewsIds: string[]): Promise<{
    success: boolean;
  }> {
    return this.post('/api/news/user/status', {
      lastSeenNewsId,
      dismissedNewsIds,
    });
  }

  /**
   * Dismiss a specific news item
   */
  async dismissNewsItem(newsId: string): Promise<{
    success: boolean;
  }> {
    return this.post(`/api/news/dismiss/${newsId}`);
  }

  /**
   * Get unread news items for the current user
   */
  async getUnreadNews(): Promise<{
    items: Array<{
      id: string;
      title: string;
      content: string;
      date: string;
      category: 'release' | 'security' | 'feature' | 'maintenance';
      priority: 'normal' | 'important';
    }>;
  }> {
    return this.get('/api/news/unread');
  }

  /**
   * Terrain elevation profile between two coordinates (#4111). POST is
   * CSRF-guarded; `post()` attaches the token automatically. Unwraps the
   * `{ success, data }` envelope — `request()` returns the raw body, so
   * `.data` must be read explicitly here (see the MQTT-monitor unwrap
   * gotcha documented in CLAUDE.md).
   */
  async getElevationProfile(
    pointA: { lat: number; lng: number },
    pointB: { lat: number; lng: number },
    samples?: number,
  ): Promise<ElevationProfile> {
    const res = await this.post<{ success: boolean; data: ElevationProfile }>(
      '/api/elevation/profile',
      samples != null ? { pointA, pointB, samples } : { pointA, pointB },
    );
    return res.data;
  }

  /**
   * Probes an elevation source URL via `POST /api/elevation/test` (admin
   * only, `settings:write`) — powers the Settings tab's Test button (#4111
   * P3). Unwraps the `{ success, data }` envelope like `getElevationProfile`
   * above. A `success:false` result is a valid probe outcome (bad URL,
   * unreachable host, etc.), not a thrown error — callers branch on
   * `result.success`.
   */
  async testElevationSource(
    url: string,
    probe?: { lat: number; lng: number },
  ): Promise<ElevationTestResult> {
    const res = await this.post<{ success: boolean; data: ElevationTestResult }>(
      '/api/elevation/test',
      probe ? { url, lat: probe.lat, lng: probe.lng } : { url },
    );
    return res.data;
  }

  /**
   * GNSS sky view for one observer point (#4729). Returns the visible-satellite
   * list + DOP for the given lat/lon (defaults: now, 5° mask, GPS only). POST is
   * CSRF-guarded; `post()` attaches the token. Unwraps the `{ success, data }`
   * envelope — `request()` returns the raw body, so `.data` is read explicitly
   * here (see the MQTT-monitor unwrap gotcha documented in CLAUDE.md).
   */
  async getSkyView(params: SkyViewParams): Promise<SkyViewResult> {
    const res = await this.post<{ success: boolean; data: SkyViewResult }>(
      '/api/gnss/skyview',
      params,
    );
    return res.data;
  }

  /**
   * GNSS DOP grid over a bounding box (#4729), backing the Map Analysis DOP
   * overlay. Returns a grid of `{ lat, lon, gdop }` cells for the given bbox at
   * the given time (defaults: now, 5° mask, GPS only). Server-side compute over
   * cached TLEs — no mesh traffic. Same `{ success, data }` unwrap as
   * `getSkyView` (see the MQTT-monitor unwrap gotcha in CLAUDE.md).
   */
  async getDopGrid(params: DopGridParams): Promise<DopGridResult> {
    const res = await this.post<{ success: boolean; data: DopGridResult }>(
      '/api/gnss/dop',
      params,
    );
    return res.data;
  }

  /**
   * Fire an automation's actions FOR REAL immediately (#4827, "Run Now"),
   * bypassing its trigger schedule. Unlike a dry-run test this dispatches live
   * actions; callers MUST confirm with the user first. Returns the engine's
   * verdict — `ran: false` with a `reason` when the rule was suppressed by its
   * own cooldown / rate-limit guard.
   */
  async runAutomationNow(id: string): Promise<AutomationRunNowResult> {
    const res = await this.post<{ success: boolean; data: AutomationRunNowResult }>(
      `/api/automations/${id}/run-now`,
    );
    return res.data;
  }

  /**
   * MeshCore Analyzer Observer status (#5014 Phase 2 WP1). Unwraps the
   * `{ success, data }` envelope — `get()` returns the raw body, so `.data`
   * is read explicitly here (see the MQTT-monitor unwrap gotcha in
   * CLAUDE.md). Gated server-side on `configuration:read`; an absent
   * `observer` slice elsewhere in the app (e.g. the source-status poll) is
   * not an error and should render nothing (D-6 silence convention) — this
   * method itself always resolves the full envelope or throws via
   * `ApiError`.
   */
  async getObserverStatus(sourceId: string): Promise<ObserverStatusResponse> {
    const body = await this.get<{ success: boolean; data: ObserverStatusResponse }>(
      `/api/sources/${sourceId}/observer/status`,
    );
    return body.data;
  }

  /**
   * Store one broker's static MQTT credential (#5014 Phase 2 WP1). `brokerKey`
   * MUST come from `getObserverStatus()` and the source config MUST already
   * be saved, or the server replies `UNKNOWN_BROKER`. Callers MUST serialize
   * these calls — `meshcoreObserverCredentialStore.storeForBroker` is
   * read-modify-write and explicitly requires it.
   */
  async putObserverCredentials(
    sourceId: string,
    payload: { brokerKey?: string; username: string; password: string },
  ): Promise<void> {
    await this.put(`/api/sources/${sourceId}/observer/credentials`, payload);
  }

  /**
   * Translate a chat message.
   */
  async translateMessage(payload: TranslationRequest): Promise<TranslationResponse> {
    const res = await this.post<{ success: boolean; data: TranslationResponse }>('/api/translate', payload);
    return res.data;
  }

  /**
   * Stored translations (#5520) for messages on one source, in one language.
   * Never triggers a provider call; ids the viewer cannot read are omitted.
   */
  async getStoredTranslations(
    sourceId: string,
    lang: string,
    messageIds: string[],
  ): Promise<Record<string, StoredTranslation>> {
    const params = new URLSearchParams({ sourceId, lang, messageIds: messageIds.join(',') });
    const res = await this.get<{ success: boolean; data: Record<string, StoredTranslation> }>(
      `/api/translate/stored?${params.toString()}`
    );
    return res.data || {};
  }

  /**
   * Test a translation configuration from the settings tab.
   */
  async testTranslationConfig(config: Record<string, unknown>): Promise<TranslationResponse & { sampleSourceText: string }> {
    const res = await this.post<{ success: boolean; data: TranslationResponse & { sampleSourceText: string } }>(
      '/api/translate/test',
      config
    );
    return res.data;
  }

  /**
   * Get standard language list for translation.
   */
  async getTranslationLanguages(): Promise<TranslationLanguageOption[]> {
    const res = await this.get<{ success: boolean; data: TranslationLanguageOption[] }>('/api/translate/languages');
    return res.data;
  }
}

/**
 * One broker's Analyzer Observer status (#5014 Phase 2 WP1). Mirrors
 * `MeshCoreObserverBrokerStatus` in
 * `src/server/services/meshcoreObserverStatus.ts`; re-declared here because
 * the boundary between frontend and backend is plain JSON.
 */
export interface ObserverBrokerStatus {
  key: string;
  url: string;
  label: string | null;
  authMode: 'token' | 'password';
  tokenAudience: string | null;
  configured: boolean;
  keyStored: boolean;
  connected: boolean;
  publishes: number;
  dropped: number;
  /** milliseconds */
  lastPublishAt: number | null;
  lastError: string | null;
  /** unix SECONDS */
  tokenExpiresAt: number | null;
}

/**
 * `GET /api/sources/:id/observer/status` response payload (#5014 Phase 2
 * WP1). Mirrors `{ running: boolean } & MeshCoreObserverStatus` from
 * `src/server/services/meshcoreObserverStatus.ts` / `sourceObserverRoutes.ts`.
 */
export interface ObserverStatusResponse {
  /** false = no publisher running; the rest is a config-derived snapshot. */
  running: boolean;
  configured: boolean;
  authMode: 'token' | 'password';
  keyStored: boolean;
  connected: boolean;
  publishes: number;
  dropped: number;
  lastPublishAt: number | null;
  lastError: string | null;
  tokenExpiresAt: number | null;
  brokers: ObserverBrokerStatus[];
}

/** Verdict returned by {@link ApiService.runAutomationNow} (#4827). */
export interface AutomationRunNowResult {
  ran: boolean;
  reason?: 'not_found' | 'invalid' | 'cooldown' | 'ratelimited';
  detail?: string;
  status?: 'completed' | 'failed';
  actions?: Array<{ nodeId: string; ok: boolean; error?: string }>;
  steps?: Array<{ nodeId: string; type: string; outcome: string; error?: string }>;
}

// Channel Database types
export interface ChannelDatabaseEntry {
  id: number;
  name: string;
  /** 'meshtastic' or 'meshcore' (#5552). */
  protocol?: 'meshtastic' | 'meshcore';
  pskLength: number;
  pskPreview: string;
  psk?: string;
  description: string | null;
  isEnabled: boolean;
  enforceNameValidation: boolean;
  /** AES-CCM channel, firmware 2.8.1+ (#5248). */
  useAead?: boolean;
  sortOrder: number;
  decryptedPacketCount: number;
  lastDecryptedAt: number | null;
  createdBy: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface RetroactiveDecryptionProgress {
  channelDatabaseId: number;
  channelName: string;
  total: number;
  processed: number;
  decrypted: number;
  status: 'pending' | 'running' | 'completed' | 'failed';
  error?: string;
  startedAt?: number;
  completedAt?: number;
}

export default new ApiService();
