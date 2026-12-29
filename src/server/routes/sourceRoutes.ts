import { Router, Request, Response } from 'express';
import { isLookupOnlySource, isValidLookupRetentionDays, LOOKUP_RETENTION_MIN_DAYS, LOOKUP_RETENTION_MAX_DAYS, LOOKUP_ONLY_ACTIVE_WINDOW_HOURS } from '../../utils/lookupOnlySource.js';
import { v4 as uuidv4 } from 'uuid';
import databaseService from '../../services/database.js';
import { walkaboutService } from '../services/walkaboutService.js';
import { forgetMqttNativeIdentity } from '../services/mqttNative/mqttNativeState.js';
import { requirePermission, optionalAuth } from '../auth/authMiddleware.js';
import { MeshCoreMqttManager, type MeshCoreMqttSourceConfig } from '../meshcoreMqttManager.js';
import { logger } from '../../utils/logger.js';
import { sourceManagerRegistry, type ISourceManager } from '../sourceManagerRegistry.js';
import { MeshtasticManager } from '../meshtasticManager.js';
import { applyManagerSettings } from '../applyManagerSettings.js';
import { meshcoreConfigFromSource, ensureMeshCoreManagerStarted } from '../meshcoreConfig.js';
import { MeshCoreManager } from '../meshcoreManager.js';
import { reticulumConfigFromSource, ensureReticulumManagerStarted, preserveReticulumManagedConfig } from '../reticulumConfig.js';
import { isMeshCoreManager, isMeshCoreMqttBrokerManager, isMeshCoreMqttManager, isMeshtasticManager, isMqttBridgeManager, isReticulumManager } from '../sourceManagerTypes.js';
import {
  findBrokerPortConflict,
  restartMeshCoreMqttBrokerManager,
  startMeshCoreMqttBrokerManager,
} from '../meshcoreMqttBrokerSource.js';
import { validateMeshCoreBrokerConfig } from '../services/meshcoreMqttBrokerConfig.js';
import { loRaCenterFrequencyMhz, REGION_SHORT_NAME } from '../../utils/loraFrequency.js';
import { isMqttProxyLinkMisconfigured } from '../../utils/mqttProxyLink.js';
import { MqttBrokerManager, MAX_HOP_LIMIT, type MqttBrokerSourceConfig } from '../mqttBrokerManager.js';
import { MAX_RAISE_TARGET, RAISEABLE_PORTNUMS } from '../mqttHopLimitPolicy.js';
import { MAX_TOPIC_REWRITE_RULES } from '../constants/mqttBridge.js';
import { stripTrailingSlashes } from '../utils/stripTrailingSlashes.js';
import { MqttBridgeManager, normalizeBridgeClientId, type MqttBridgeSourceConfig } from '../mqttBridgeManager.js';
import { lookupOnlyBrokerId, MAX_ADDITIONAL_UPSTREAMS } from '../lookupOnlyMultiBroker.js';
import waypointRoutes from './waypoints.js';
import observerRoutes from './sourceObserverRoutes.js';
import meshcoreBrokerRoutes from './meshcoreBrokerRoutes.js';
import aircraftFlightMatchRoutes from './aircraftFlightMatchRoutes.js';
import pkiExchangeStateRoutes from './pkiExchangeStateRoutes.js';
import mapMarkerRoutes from './mapMarkerRoutes.js';
import { PortNum } from '../constants/meshtastic.js';
import {
  buildSourceNodes,
  buildSourceChannels,
  buildSourceTraceroutes,
  buildSourceNeighborInfo,
  buildSourceDashboard,
  applyDashboardAgeWindow,
  resolveDashboardAgeWindow,
  localNodeNums,
  dashboardNodePrefilter,
} from '../services/sourceDashboardData.js';
import { getSourcePkiKeyStore, isPkiDmDecryptionGloballyEnabled } from '../services/sourcePkiKeyStore.js';
import { mqttGeoSweepService, type GeoSweepStatsSink } from '../services/mqttGeoSweepService.js';
import type { MqttFilterConfig } from '../mqttPacketFilter.js';
import { ok, fail } from '../utils/apiResponse.js';
import { checkMqttRootSave, failInvalidMqttRoot } from '../utils/mqttRootGuard.js';
import { DEFAULT_MESHTASTIC_SOURCE_SETTING, applyDefaultMeshtasticSource, readConfiguredDefaultMeshtasticSourceId } from '../utils/defaultMeshtasticSource.js';
import { normalizeBrokerUrl } from '../transports/mqttBrokerClient.js';
import { observerBrokerKey, isValidObserverTokenTtl } from '../meshcoreConfig.js';
import { getForwardingSummary } from '../services/forwardingStateService.js';
import { getMeshCoreObserverCredentialStore } from '../services/meshcoreObserverCredentialStore.js';
import { detachBridgePresetId, fillBridgeConfigFromPreset } from '../services/mqttBrokerPresetFill.js';
import { findDuplicateTcpEndpoints, describeDuplicateTcpEndpoint } from '../utils/tcpEndpointDuplicates.js';
import {
  mayViewSourceEndpoint,
  maskSourceConfigForEditor,
  mergeSourceConfigOnSave,
  projectSourceConfig,
  sameUrlEndpoint,
  resolveSourceConfigAudience,
  type SourceConfigAudience,
} from '../utils/sourceConfigRedaction.js';
import { loadMqttConsentHiddenSet, dropMessagesNamingHiddenNodes } from '../utils/mqttConsentVisibility.js';
import { deleteCoverageImportsForSource } from '../services/coverageImportService.js';
import { reticulumBlocklist } from '../services/reticulumBlocklist.js';
import { meshcorePathLinkRecorder } from '../services/meshcorePathLinks.js';
import { discardRouteEvidence } from '../services/meshcoreRouteEvidence.js';
import { discardPathHashCollisionSource } from '../services/meshcorePathHashCollisionWatch.js';
import { relayByteOf } from '../../utils/relayByte.js';


/**
 * A `meshcore_mqtt` source's optional own-node observer (#6532): blank, or a
 * 64-character hex public key. The broker source checks its own copy in
 * `validateMeshCoreBrokerConfig`, against its allowlist.
 */
function localObserverKeyError(config: unknown): string | null {
  const key = (config as { localObserverKey?: unknown } | null | undefined)?.localObserverKey;
  if (key === undefined || key === null || key === '') return null;
  if (typeof key !== 'string' || !/^[0-9a-fA-F]{64}$/.test(key.trim())) {
    return 'localObserverKey must be a 64-character hex public key';
  }
  return null;
}
const router = Router();

/**
 * Apply the source's scheduler settings (Auto Key Management, traceroute and
 * LocalStats intervals) to a Meshtastic manager started at runtime, as
 * bootstrapSources does at startup (#6365). Without it a source created,
 * enabled or connected here ran on class defaults until the next restart.
 * Sends nothing, and a failure is logged rather than blocking the start.
 */
async function applySchedulerSettings(manager: MeshtasticManager, sourceId: string): Promise<void> {
  try {
    await applyManagerSettings(manager, sourceId, databaseService);
  } catch (err) {
    logger.warn(`Could not apply scheduler settings for source ${sourceId}:`, err);
  }
}


// Validate virtualNode config nested inside a source config blob.
// Returns null on success, or { status, error } on failure.
// Exported for unit testing the source-type gate (#3535).
export async function validateVirtualNodeConfig(
  type: string,
  config: any,
  excludeSourceId?: string
): Promise<{ status: number; error: string } | null> {
  const vn = config?.virtualNode;
  if (vn === undefined || vn === null) return null;
  if (type !== 'meshtastic_tcp' && type !== 'meshcore') {
    return { status: 400, error: 'virtualNode config is only supported on meshtastic_tcp and meshcore sources' };
  }
  // mDNS announcing (#6010). Checked before the `enabled` early return so a
  // bad value is refused even while the Virtual Node is off.
  if (vn.announce !== undefined) {
    if (typeof vn.announce !== 'boolean') {
      return { status: 400, error: 'virtualNode.announce must be true or false' };
    }
    if (type !== 'meshtastic_tcp') {
      return { status: 400, error: 'virtualNode.announce is only supported on meshtastic_tcp sources' };
    }
  }
  if (vn.enabled !== true) return null;
  const port = vn.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { status: 400, error: 'virtualNode.port must be an integer between 1 and 65535' };
  }
  const all = await databaseService.sources.getAllSources();
  for (const s of all) {
    if (s.id === excludeSourceId) continue;
    const otherVn = (s.config as any)?.virtualNode;
    if (otherVn?.enabled === true && otherVn.port === port) {
      return { status: 409, error: `virtualNode.port ${port} is already in use by source "${s.name}"` };
    }
  }
  return null;
}

// Own-property names that must never appear inside an `observer` config block.
// The signing key lives encrypted in `meshcore_observer_keys` (#4457 Phase 1);
// it must never be client-writable through the general config path.
// Best-effort blocklist, not a comprehensive one — the real guard is that the
// key lives in its own table and nothing ever reads key material out of
// `sources.config`. This check just gives a clear error for the obvious names.
// `password` is on the list for the same reason (#4595): the static-credential
// auth mode's password belongs in `meshcore_observer_credentials`, never in
// `sources.config` where it would round-trip through the source-edit form and
// sit in the clear in the DB.
const OBSERVER_KEY_MATERIAL_FIELDS = [
  'privateKey',
  'privateKeyHex',
  'signingKey',
  'key',
  'secret',
  'password',
] as const;

function observerConfigContainsKeyMaterial(observer: Record<string, unknown>): boolean {
  return OBSERVER_KEY_MATERIAL_FIELDS.some((f) => Object.prototype.hasOwnProperty.call(observer, f));
}

// Multi-broker limits (#5014 Phase 1). Chosen together — see the budget
// arithmetic in MESHMAPPER_OBSERVER_PHASE1_SPEC.md §2.5: a fully-populated
// 8-broker block sits comfortably under the byte cap, and neither constant
// should be raised without re-checking the other.
export const MAX_OBSERVER_BROKERS = 8;

/**
 * Serialized-byte ceiling for the `observer` block alone.
 *
 * `sources.config` is `varchar(4096)` on MySQL (TEXT on SQLite/PostgreSQL), so
 * the blob as a whole has a hard limit on ONE backend. We deliberately do not
 * police the whole blob (that would reject pre-existing oversized configs on
 * the backends where they are legal — e.g. a big `mqtt_bridge` block with many
 * subscriptions/filters/rewrites — making that source uneditable after
 * upgrade), only the part #5014 adds. 1536 bytes is ~37% of the MySQL column,
 * which keeps a fully-populated 8-broker observer comfortably clear of
 * transport + virtualNode config in the same blob.
 */
export const MAX_OBSERVER_CONFIG_BYTES = 1536;

// Broker-URL shape check, shared by the legacy `observer.brokerUrl` field and
// every `observer.brokers[i].url` entry (#5014 Phase 1). `field` names the
// JSON path in the error message (e.g. 'observer.brokerUrl' or
// 'observer.brokers[2].url'). Handles the "not even a string" case too, so
// every call site can just forward the raw value.
function validateBrokerUrlValue(
  value: unknown,
  field: string,
): { status: number; error: string; code: string } | null {
  if (typeof value !== 'string' || value.length === 0) {
    return { status: 400, error: `${field} must be a non-empty string`, code: 'INVALID_PARAMETER' };
  }
  // Reject an explicit disallowed scheme BEFORE normalization. normalizeBrokerUrl
  // (shared with the Phase 2 MQTT client — must not be modified here) only
  // recognizes mqtt/mqtts/ws/wss/tcp/tls as an explicit passthrough scheme; any
  // other explicit scheme (http://, https://, ftp://, ...) falls through its
  // "bare host" branch and gets silently prefixed with mqtt://, laundering a bad
  // scheme into an apparently-valid URL (e.g. "http://broker.example" would
  // otherwise normalize to a parseable "mqtt://http://broker.example" whose
  // hostname is "http"). Catch it here on the raw input instead.
  const schemeSepIdx = value.indexOf('://');
  if (schemeSepIdx !== -1) {
    const scheme = value.slice(0, schemeSepIdx).toLowerCase();
    if (!['ws', 'wss', 'mqtt', 'mqtts'].includes(scheme)) {
      return { status: 400, error: `${field} must be a ws/wss/mqtt/mqtts URL`, code: 'INVALID_BROKER_URL' };
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(normalizeBrokerUrl(value));
  } catch {
    return { status: 400, error: `${field} must be a ws/wss/mqtt/mqtts URL`, code: 'INVALID_BROKER_URL' };
  }
  if (!['ws:', 'wss:', 'mqtt:', 'mqtts:'].includes(parsed.protocol) || parsed.hostname.length === 0) {
    return { status: 400, error: `${field} must be a ws/wss/mqtt/mqtts URL`, code: 'INVALID_BROKER_URL' };
  }
  return null;
}

// Validate the `observer` (Analyzer Observer, #4457) config block nested
// inside a source config blob. Returns null on success/absent, or
// { status, error, code } on failure. Synchronous — unlike
// validateVirtualNodeConfig, there is no cross-source uniqueness constraint
// on observer config, so no DB round-trip is needed.
// Exported for unit testing (see sourceRoutes.observerValidation.test.ts).
export function validateObserverConfig(
  type: string,
  config: Record<string, unknown> | null | undefined,
): { status: number; error: string; code: string } | null {
  const observer = config?.observer;
  if (observer === undefined || observer === null) return null;
  if (typeof observer !== 'object' || Array.isArray(observer)) {
    return { status: 400, error: 'observer must be an object', code: 'INVALID_PARAMETER_TYPE' };
  }
  const observerObj = observer as Record<string, unknown>;
  // Key-material rejection runs regardless of `enabled` or source `type` — a
  // hostile/careless client must never be able to smuggle a signing key into
  // `sources.config` via either an unrelated source type or a disabled block.
  if (observerConfigContainsKeyMaterial(observerObj)) {
    return {
      status: 400,
      error:
        'observer config must not contain key material or a broker password; use ' +
        'PUT /api/sources/:id/observer/key or PUT /api/sources/:id/observer/credentials',
      code: 'OBSERVER_KEY_IN_CONFIG',
    };
  }

  // brokers[] structural shape + per-entry key-material scan (#5014 Phase 1).
  // Regardless of `enabled`/`type`, mirroring the block-level key-material
  // check above — a hostile client must not be able to smuggle a password
  // into a brokers[] entry via a disabled block or an unrelated source type
  // either. Full per-broker semantic validation (URL shape, auth mode,
  // audience, label, dedupe) happens later, only once `enabled === true` on a
  // meshcore source — see the `hasBrokersList` branch below.
  const brokersRaw = observerObj.brokers;
  let brokersArr: Record<string, unknown>[] | undefined;
  if (brokersRaw !== undefined) {
    if (!Array.isArray(brokersRaw)) {
      return { status: 400, error: 'observer.brokers must be an array', code: 'INVALID_PARAMETER_TYPE' };
    }
    if (brokersRaw.length > MAX_OBSERVER_BROKERS) {
      return {
        status: 400,
        error: `observer.brokers must contain at most ${MAX_OBSERVER_BROKERS} entries`,
        code: 'TOO_MANY_BROKERS',
      };
    }
    for (let i = 0; i < brokersRaw.length; i++) {
      const entry = brokersRaw[i];
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return { status: 400, error: `observer.brokers[${i}] must be an object`, code: 'INVALID_PARAMETER_TYPE' };
      }
      if (observerConfigContainsKeyMaterial(entry as Record<string, unknown>)) {
        return {
          status: 400,
          error:
            'observer config must not contain key material or a broker password; use ' +
            'PUT /api/sources/:id/observer/key or PUT /api/sources/:id/observer/credentials',
          code: 'OBSERVER_KEY_IN_CONFIG',
        };
      }
    }
    brokersArr = brokersRaw as Record<string, unknown>[];
  }

  if (type !== 'meshcore') {
    return { status: 400, error: 'observer config is only supported on meshcore sources', code: 'INVALID_PARAMETER' };
  }
  // Auth mode (#4595). Absent === 'token', preserving every pre-4595 config.
  const authModeRaw = observerObj.authMode;
  if (authModeRaw !== undefined && authModeRaw !== 'token' && authModeRaw !== 'password') {
    return {
      status: 400,
      error: "observer.authMode must be 'token' or 'password'",
      code: 'INVALID_OBSERVER_AUTH_MODE',
    };
  }
  const authMode: 'token' | 'password' = authModeRaw === 'password' ? 'password' : 'token';

  // Observer block size guard (#5014 Phase 1 §2.5), regardless of `enabled`
  // (a disabled-but-huge block would still be persisted). Deliberately scoped
  // to the observer block alone — see MAX_OBSERVER_CONFIG_BYTES above. There
  // is NO whole-config guard, and no non-observer source type gains a
  // rejection path from this check.
  const observerBytes = Buffer.byteLength(JSON.stringify(observerObj), 'utf8');
  if (observerBytes > MAX_OBSERVER_CONFIG_BYTES) {
    return {
      status: 400,
      error: `observer config must not exceed ${MAX_OBSERVER_CONFIG_BYTES} serialized bytes`,
      code: 'OBSERVER_CONFIG_TOO_LARGE',
    };
  }

  if (observerObj.enabled !== true) return null;
  // Companion-only in BOTH modes. In password mode the reason is no longer
  // "a repeater can't export a signing key" but the harder one: the
  // repeater/serial backend never emits `ota_packet`, so a publisher there
  // would sit idle forever (see MeshCoreManager.startObserver's nativeBackend
  // guard). Lifting this needs an OTA feed for repeaters first (#4595).
  if (config?.deviceType === 'repeater') {
    return {
      status: 400,
      error: 'the Analyzer Observer requires a Companion device; repeaters cannot export a signing key',
      code: 'OBSERVER_REQUIRES_COMPANION',
    };
  }

  // Broker requirement + validation (#5014 Phase 1). `brokers[]`, when a
  // non-empty array, is authoritative: it is validated in full here and the
  // legacy `brokerUrl` — if also present — is still shape-checked (existing
  // rule preserved) but not required. When `brokers[]` is absent entirely,
  // this is the EXACT pre-#5014 code path (brokerUrl required), so an
  // existing config's error codes/messages are unchanged. Only when `brokers`
  // was explicitly given but has no usable entry, and there is no legacy
  // brokerUrl either, is the relaxed MISSING_BROKER case reached.
  const hasBrokersList = brokersArr !== undefined && brokersArr.length > 0;
  const legacyBrokerUrlRaw = observerObj.brokerUrl;
  const legacyBrokerUrlProvided = legacyBrokerUrlRaw !== undefined;

  if (!hasBrokersList) {
    if (brokersArr !== undefined && !legacyBrokerUrlProvided) {
      return {
        status: 400,
        error: 'observer requires either brokerUrl or a non-empty brokers array',
        code: 'MISSING_BROKER',
      };
    }
    const urlErr = validateBrokerUrlValue(legacyBrokerUrlRaw, 'observer.brokerUrl');
    if (urlErr) return urlErr;
  } else {
    if (legacyBrokerUrlProvided) {
      const urlErr = validateBrokerUrlValue(legacyBrokerUrlRaw, 'observer.brokerUrl');
      if (urlErr) return urlErr;
    }
    const seenKeys = new Set<string>();
    for (let i = 0; i < brokersArr!.length; i++) {
      const entry = brokersArr![i];
      const urlErr = validateBrokerUrlValue(entry.url, `observer.brokers[${i}].url`);
      if (urlErr) return urlErr;

      const entryAuthModeRaw = entry.authMode;
      if (entryAuthModeRaw !== undefined && entryAuthModeRaw !== 'token' && entryAuthModeRaw !== 'password') {
        return {
          status: 400,
          error: `observer.brokers[${i}].authMode must be 'token' or 'password'`,
          code: 'INVALID_OBSERVER_AUTH_MODE',
        };
      }
      // Defaults to the block-level authMode, matching normalizeObserverBrokers.
      const entryAuthMode: 'token' | 'password' =
        entryAuthModeRaw === 'password' ? 'password' : entryAuthModeRaw === 'token' ? 'token' : authMode;

      if (entryAuthMode === 'token') {
        const aud = entry.tokenAudience;
        const isValidAud =
          typeof aud === 'string' && aud.length > 0 && aud.length <= 255 && !/\s/.test(aud);
        if (!isValidAud) {
          return {
            status: 400,
            error: `observer.brokers[${i}].tokenAudience must be a non-empty string with no whitespace`,
            code: 'INVALID_PARAMETER',
          };
        }
      }

      const label = entry.label;
      if (label !== undefined && (typeof label !== 'string' || label.length > 64)) {
        return {
          status: 400,
          error: `observer.brokers[${i}].label must be a string of at most 64 characters`,
          code: 'INVALID_PARAMETER',
        };
      }

      const rejectUnauthorized = entry.rejectUnauthorized;
      if (rejectUnauthorized !== undefined && typeof rejectUnauthorized !== 'boolean') {
        return {
          status: 400,
          error: `observer.brokers[${i}].rejectUnauthorized must be a boolean`,
          code: 'INVALID_PARAMETER',
        };
      }

      if (entry.tokenTtlSeconds !== undefined && !isValidObserverTokenTtl(entry.tokenTtlSeconds)) {
        return {
          status: 400,
          error: `observer.brokers[${i}].tokenTtlSeconds must be an integer from 300 to 86400`,
          code: 'INVALID_PARAMETER',
        };
      }

      // validateBrokerUrlValue above already proved entry.url normalizes, so
      // this cannot throw in practice; the catch is defence-in-depth only.
      let key: string;
      try {
        key = observerBrokerKey(entry.url as string);
      } catch {
        return {
          status: 400,
          error: `observer.brokers[${i}].url must be a ws/wss/mqtt/mqtts URL`,
          code: 'INVALID_BROKER_URL',
        };
      }
      if (seenKeys.has(key)) {
        return {
          status: 400,
          error: `observer.brokers[${i}].url duplicates another broker's normalized URL`,
          code: 'DUPLICATE_BROKER_URL',
        };
      }
      seenKeys.add(key);
    }
  }

  const iataCode = observerObj.iataCode;
  const isValidIata = typeof iataCode === 'string' && (/^[A-Za-z]{3}$/.test(iataCode) || iataCode.toLowerCase() === 'test');
  if (!isValidIata) {
    return {
      status: 400,
      error: "observer.iataCode must be a 3-letter IATA code or 'test'",
      code: 'INVALID_IATA_CODE',
    };
  }

  // Legacy tokenAudience requirement — meaningful only for the single/legacy
  // broker path. When brokers[] is authoritative each entry validates its own
  // audience above (with no block-level fallback, by design); the top-level
  // field becomes a vestigial mirror once brokers[] wins, and must not be
  // require-checked here (#5014).
  if (!hasBrokersList) {
    const tokenAudience = observerObj.tokenAudience;
    // Password mode signs nothing, so the broker has no audience to match.
    // An empty/absent audience is fine there; a present one is still shape-
    // checked so a later switch back to token mode can't inherit garbage.
    if (
      authMode === 'password' &&
      (tokenAudience === undefined || tokenAudience === null || tokenAudience === '')
    ) {
      return null;
    }
    const isValidAudience =
      typeof tokenAudience === 'string' &&
      tokenAudience.length > 0 &&
      tokenAudience.length <= 255 &&
      !/\s/.test(tokenAudience);
    if (!isValidAudience) {
      return {
        status: 400,
        error: 'observer.tokenAudience must be a non-empty string with no whitespace',
        code: 'INVALID_PARAMETER',
      };
    }
  }
  return null;
}

// Shallow-clone-and-strip comparison used by the MeshCore config-change branch
// (#4457 Phase 2, WP6) to tell an Analyzer-Observer-only edit apart from any
// other config change. Compares JSON.stringify of both objects with the named
// keys deleted from shallow clones — cheap and order-stable for the plain JSON
// config blobs stored on a Source row. FAIL-SAFE: if stringification throws
// (should not happen for a parsed JSON config, but the caller must never rely
// on that), this returns false — "not equal" — so the caller takes the always-
// correct full-restart branch rather than risking a wrong hot-swap.
function deepEqualIgnoring(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined,
  ignoreKeys: string[],
): boolean {
  const strip = (v: Record<string, unknown> | null | undefined): Record<string, unknown> => {
    const clone = { ...(v ?? {}) };
    for (const key of ignoreKeys) delete clone[key];
    return clone;
  };
  try {
    return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
  } catch {
    return false;
  }
}

// Build the right ISourceManager for a stored Source row. Used by both the
// HTTP create path and the startup wiring in server.ts.
export function buildMqttManagerForSource(
  id: string,
  name: string,
  type: 'mqtt_broker' | 'mqtt_bridge',
  config: Record<string, unknown>,
) {
  if (type === 'mqtt_broker') {
    return new MqttBrokerManager(id, name, config as unknown as MqttBrokerSourceConfig);
  }
  return new MqttBridgeManager(id, name, config as unknown as MqttBridgeSourceConfig);
}

/**
 * Validate the optional downlink/uplink topic-rewrite fields on an
 * mqtt_bridge config (#3166).
 *
 * Rules:
 * - Each rule (if present) must be an object with non-empty string
 *   `from` and `to` fields. Trailing whitespace and slashes are
 *   meaningful here only when both fields end up empty post-trim (the
 *   runtime helper normalizes trailing slashes itself).
 * - MQTT wildcards `+` and `#` are rejected — the rule is a literal
 *   prefix replacement.
 * - `from === to` is rejected (no-op config).
 * - Rewrites only apply when the bridge is attached to a parent broker
 *   (downlink republish has nowhere to go without one, and uplink fires
 *   off the parent broker's `local-packet` event). When the bridge is
 *   standalone (no `brokerSourceId`), rewrite fields are rejected so
 *   the user doesn't ship a setting that will silently do nothing.
 *
 * Returns an error message string if invalid, or null if OK.
 */
const MQTT_BRIDGE_MODES = ['bidirectional', 'publish_only', 'subscribe_only'] as const;
const MQTT_BRIDGE_FORWARDING_MODES = ['per_gateway', 'single'] as const;

/**
 * Validate the optional `mode` field on an mqtt_bridge config. Absent
 * (undefined) is allowed and the manager defaults to `bidirectional`.
 */
function validateMqttBridgeMode(config: Record<string, any>): string | null {
  const mode = config?.mode;
  if (mode === undefined || mode === null) return null;
  if (!MQTT_BRIDGE_MODES.includes(mode)) {
    return `mqtt_bridge mode must be one of ${MQTT_BRIDGE_MODES.join(', ')}`;
  }
  return null;
}

/**
 * Validate the optional `forwardingMode` field on an mqtt_bridge config.
 * Absent (undefined) defaults to `per_gateway`.
 */
function validateMqttBridgeForwardingMode(config: Record<string, any>): string | null {
  const value = config?.forwardingMode;
  if (value === undefined || value === null) return null;
  if (!MQTT_BRIDGE_FORWARDING_MODES.includes(value)) {
    return `mqtt_bridge forwardingMode must be one of ${MQTT_BRIDGE_FORWARDING_MODES.join(', ')}`;
  }
  return null;
}

/**
 * Validate and normalise the optional single-mode Client ID (#5893),
 * `upstream.clientId`. Accepts `!xxxxxxxx` or `xxxxxxxx` (8 hex digits, any
 * case) and stores lowercase `!xxxxxxxx`; a blank value is removed. Mutates
 * `config.upstream` (a fresh object, never the caller's nested one).
 */
function validateMqttBridgeClientId(config: Record<string, any>): string | null {
  const upstream = config?.upstream;
  if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) return null;
  if (!Object.prototype.hasOwnProperty.call(upstream, 'clientId')) return null;
  const normalized = normalizeBridgeClientId(upstream.clientId);
  if (normalized === null) {
    return 'mqtt_bridge upstream.clientId must be 8 hex digits, optionally starting with ! (for example !a1b2c3d4)';
  }
  const next = { ...upstream };
  if (normalized === undefined) delete next.clientId;
  else next.clientId = normalized;
  config.upstream = next;
  return null;
}

/**
 * Validate the optional boolean uplink overrides on an mqtt_bridge config:
 * `ignoreOkToMqtt` (absent ⇒ honor the bit) and `dropAutomationUplinks`
 * (#5414, absent ⇒ uplink automation sends as before).
 */
function validateMqttBridgeIgnoreOkToMqtt(config: Record<string, any>): string | null {
  for (const key of ['ignoreOkToMqtt', 'dropAutomationUplinks', 'skipRaise', 'relayOtherBridges', 'uplinkRewriteFanOut'] as const) {
    const value = config?.[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'boolean') {
      return `mqtt_bridge ${key} must be a boolean`;
    }
  }
  return null;
}

/**
 * Validate the lookup-only fields on an mqtt_bridge config (#6800):
 * `lookupOnly` is a boolean, `lookupRetentionDays` an integer from 1 to 30,
 * and a lookup-only bridge is standalone (no `brokerSourceId`), since it never
 * republishes or uplinks.
 */
function validateMqttBridgeLookupOnly(config: Record<string, unknown>): string | null {
  const lookupOnly = config?.lookupOnly;
  if (lookupOnly !== undefined && lookupOnly !== null && typeof lookupOnly !== 'boolean') {
    return 'mqtt_bridge lookupOnly must be a boolean';
  }
  const days = config?.lookupRetentionDays;
  if (days !== undefined && days !== null && !isValidLookupRetentionDays(days)) {
    return `mqtt_bridge lookupRetentionDays must be an integer from ${LOOKUP_RETENTION_MIN_DAYS} to ${LOOKUP_RETENTION_MAX_DAYS}`;
  }
  if (lookupOnly === true && config?.brokerSourceId) {
    return 'A lookup-only mqtt_bridge must be standalone: remove brokerSourceId';
  }
  return null;
}

/**
 * Validate and normalise `additionalUpstreams` on an mqtt_bridge config
 * (#6800 Phase 2B): a list of at most {@link MAX_ADDITIONAL_UPSTREAMS} broker
 * logins, each with an mqtt(s)/ws(s) URL, optional string username/password,
 * and an optional Client ID in the `upstream.clientId` format. No two brokers
 * (the primary included) may be the same endpoint: the per-broker key table
 * and the stored-password merge both key on it. Only a lookup-only bridge
 * uses the list; on any other bridge it is checked and ignored. Mutates
 * `config.additionalUpstreams` (fresh objects, never the caller's).
 */
export function validateMqttBridgeAdditionalUpstreams(
  config: Record<string, unknown>,
): { code: string; message: string } | null {
  const raw = config?.additionalUpstreams;
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    return { code: 'INVALID_PARAMETER', message: 'mqtt_bridge additionalUpstreams must be a list' };
  }
  if (raw.length > MAX_ADDITIONAL_UPSTREAMS) {
    return {
      code: 'TOO_MANY_UPSTREAMS',
      message: `A lookup-only bridge can add at most ${MAX_ADDITIONAL_UPSTREAMS} brokers to its main upstream`,
    };
  }
  const primaryUrl = (config.upstream as { url?: unknown } | undefined)?.url;
  const seen = new Set<string>();
  if (typeof primaryUrl === 'string' && primaryUrl.trim() !== '') seen.add(lookupOnlyBrokerId(primaryUrl));
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    const field = `additionalUpstreams[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { code: 'INVALID_PARAMETER', message: `mqtt_bridge ${field} must be an object` };
    }
    const e = entry as Record<string, unknown>;
    const url = typeof e.url === 'string' ? e.url.trim() : e.url;
    const urlErr = validateBrokerUrlValue(url, `${field}.url`);
    if (urlErr) return { code: urlErr.code, message: urlErr.error };
    for (const key of ['username', 'password'] as const) {
      if (e[key] !== undefined && e[key] !== null && typeof e[key] !== 'string') {
        return { code: 'INVALID_PARAMETER', message: `mqtt_bridge ${field}.${key} must be a string` };
      }
    }
    const brokerId = lookupOnlyBrokerId(url as string);
    if (seen.has(brokerId)) {
      return { code: 'DUPLICATE_UPSTREAM', message: `mqtt_bridge ${field}.url names a broker this bridge already uses` };
    }
    seen.add(brokerId);
    const next: Record<string, unknown> = { url };
    if (typeof e.username === 'string' && e.username !== '') next.username = e.username;
    if (typeof e.password === 'string' && e.password !== '') next.password = e.password;
    const clientId = normalizeBridgeClientId(e.clientId);
    if (clientId === null) {
      return {
        code: 'INVALID_CLIENT_ID',
        message: `mqtt_bridge ${field}.clientId must be 8 hex digits, optionally starting with ! (for example !a1b2c3d4)`,
      };
    }
    if (clientId !== undefined) next.clientId = clientId;
    out.push(next);
  }
  if (out.length === 0) delete config.additionalUpstreams;
  else config.additionalUpstreams = out;
  return null;
}

/**
 * Validate the fields an mqtt_broker cannot start without: `listener.port`,
 * `auth.username` / `auth.password`, and the synthetic `gateway` identity.
 * The dashboard form always sends them; an API caller that left one out got
 * a saved row whose manager threw on start (reading `gateway.nodeNum` of
 * undefined), taking its bridges down with it.
 *
 * Returns an error message string if invalid, or null if OK.
 */
function validateMqttBrokerCore(config: Record<string, any>): string | null {
  const port = config.listener?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'mqtt_broker listener.port must be an integer between 1 and 65535';
  }
  const auth = config.auth;
  if (!auth || typeof auth !== 'object' || typeof auth.username !== 'string' || !auth.username.trim()) {
    return 'mqtt_broker auth.username is required';
  }
  if (typeof auth.password !== 'string' || !auth.password) {
    return 'mqtt_broker auth.password is required';
  }
  const gw = config.gateway;
  if (!gw || typeof gw !== 'object') {
    return 'mqtt_broker gateway is required';
  }
  if (!Number.isInteger(gw.nodeNum) || gw.nodeNum < 0 || gw.nodeNum > 0xffffffff) {
    return 'mqtt_broker gateway.nodeNum must be an unsigned 32-bit integer';
  }
  if (typeof gw.nodeId !== 'string' || !/^![0-9a-f]{8}$/i.test(gw.nodeId)) {
    return 'mqtt_broker gateway.nodeId must look like !0123abcd';
  }
  return null;
}

/**
 * Validate the optional `downlinkHopLimitOverride` on an mqtt_broker config
 * (#4081). Absent (undefined/null) means "pass hop_limit through unchanged",
 * which is also what the legacy `zeroHopInjection: false` meant. When
 * present it must be an integer 0–7 — `hop_limit` is a 3-bit protobuf field,
 * so anything larger cannot be encoded.
 */
function validateMqttBrokerHopLimitOverride(config: Record<string, unknown>): string | null {
  const value = config?.downlinkHopLimitOverride;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_HOP_LIMIT) {
    return `mqtt_broker downlinkHopLimitOverride must be an integer between 0 and ${MAX_HOP_LIMIT}`;
  }
  return null;
}

/**
 * Validate the optional `hopLimitPolicy` on an mqtt_broker config
 * (#5188 raise, #5190 clamp). Absent means "forward `hop_limit` unchanged".
 *
 * The raise half is the bypass: it is capped at MAX_RAISE_TARGET and may only
 * name the four portnums firmware hop scaling operates on, so an operator
 * cannot turn it into a general flood amplifier. The clamp half can only ever
 * lower a hop limit, so it accepts the full 0–MAX_HOP_LIMIT range and any
 * portnum in its exemption list.
 */
function validateMqttBrokerHopLimitPolicy(config: Record<string, unknown>): string | null {
  const policy = config?.hopLimitPolicy;
  if (policy === undefined || policy === null) return null;
  if (typeof policy !== 'object' || Array.isArray(policy)) {
    return 'mqtt_broker hopLimitPolicy must be an object';
  }
  const { raise, clamp } = policy as { raise?: unknown; clamp?: unknown };

  if (raise !== undefined && raise !== null) {
    if (typeof raise !== 'object' || Array.isArray(raise)) {
      return 'mqtt_broker hopLimitPolicy.raise must be an object';
    }
    const r = raise as { enabled?: unknown; target?: unknown; portnums?: unknown };
    if (r.enabled !== undefined && typeof r.enabled !== 'boolean') {
      return 'mqtt_broker hopLimitPolicy.raise.enabled must be a boolean';
    }
    if (r.enabled === true) {
      if (
        typeof r.target !== 'number' ||
        !Number.isInteger(r.target) ||
        r.target < 1 ||
        r.target > MAX_RAISE_TARGET
      ) {
        return `mqtt_broker hopLimitPolicy.raise.target must be an integer between 1 and ${MAX_RAISE_TARGET}`;
      }
      if (!Array.isArray(r.portnums) || r.portnums.length === 0) {
        return 'mqtt_broker hopLimitPolicy.raise.portnums must be a non-empty array when the raise is enabled';
      }
      for (const p of r.portnums) {
        if (!RAISEABLE_PORTNUMS.includes(p as number)) {
          return `mqtt_broker hopLimitPolicy.raise.portnums may only contain ${RAISEABLE_PORTNUMS.join(', ')}`;
        }
      }
    }
  }

  if (clamp !== undefined && clamp !== null) {
    if (typeof clamp !== 'object' || Array.isArray(clamp)) {
      return 'mqtt_broker hopLimitPolicy.clamp must be an object';
    }
    const c = clamp as { enabled?: unknown; max?: unknown; exemptPortnums?: unknown };
    if (c.enabled !== undefined && typeof c.enabled !== 'boolean') {
      return 'mqtt_broker hopLimitPolicy.clamp.enabled must be a boolean';
    }
    if (c.enabled === true) {
      if (
        typeof c.max !== 'number' ||
        !Number.isInteger(c.max) ||
        c.max < 0 ||
        c.max > MAX_HOP_LIMIT
      ) {
        return `mqtt_broker hopLimitPolicy.clamp.max must be an integer between 0 and ${MAX_HOP_LIMIT}`;
      }
    }
    if (c.exemptPortnums !== undefined && c.exemptPortnums !== null) {
      if (!Array.isArray(c.exemptPortnums)) {
        return 'mqtt_broker hopLimitPolicy.clamp.exemptPortnums must be an array of portnum numbers';
      }
      for (const p of c.exemptPortnums) {
        if (typeof p !== 'number' || !Number.isInteger(p) || p < 0 || p > PortNum.MAX) {
          return `mqtt_broker hopLimitPolicy.clamp.exemptPortnums must be an array of portnum numbers between 0 and ${PortNum.MAX}`;
        }
      }
    }
  }

  return null;
}

function validateMqttBridgeRewrites(config: Record<string, any>): string | null {
  const isAttached =
    typeof config.brokerSourceId === 'string' && config.brokerSourceId.trim() !== '';
  const checkOne = (label: string, rule: unknown): string | null => {
    if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) {
      return `${label} must be an object with from and to string fields`;
    }
    const r = rule as { from?: unknown; to?: unknown };
    if (typeof r.from !== 'string' || typeof r.to !== 'string') {
      return `${label}.from and ${label}.to must be strings`;
    }
    const from = stripTrailingSlashes(r.from.trim());
    const to = stripTrailingSlashes(r.to.trim());
    if (!from || !to) {
      return `${label}.from and ${label}.to must be non-empty`;
    }
    if (/[+#]/.test(from) || /[+#]/.test(to)) {
      return `${label} must not contain MQTT wildcards (+, #) — rewrites are literal prefix replacement`;
    }
    if (from === to) {
      return `${label}.from and ${label}.to must differ`;
    }
    return null;
  };
  // #6516: a direction holds one rule (legacy object) or a list of them.
  const checkDirection = (key: string, value: unknown, uniqueFrom: boolean): string | null => {
    if (value === undefined || value === null) return null;
    const isList = Array.isArray(value);
    const rules: unknown[] = isList ? value : [value];
    if (rules.length === 0) return null;
    if (!isAttached) {
      return `${key} requires a parent broker — standalone bridges cannot rewrite topics`;
    }
    if (rules.length > MAX_TOPIC_REWRITE_RULES) {
      return `${key} allows at most ${MAX_TOPIC_REWRITE_RULES} rules`;
    }
    const seen = new Set<string>();
    for (let i = 0; i < rules.length; i++) {
      const label = isList ? `${key}[${i}]` : key;
      const err = checkOne(label, rules[i]);
      if (err) return err;
      const r = rules[i] as { from: string; to: string };
      const from = stripTrailingSlashes(r.from.trim());
      const id = uniqueFrom ? from : `${from}\n${stripTrailingSlashes(r.to.trim())}`;
      if (seen.has(id)) {
        return uniqueFrom
          ? `${label}.from repeats an earlier rule — each downlink prefix may appear once`
          : `${label} repeats an earlier rule`;
      }
      seen.add(id);
    }
    return null;
  };
  return (
    checkDirection('downlinkTopicRewrite', config.downlinkTopicRewrite, true) ??
    // Uplink may repeat a `from`: that is how one local prefix reaches
    // several upstream branches (primary first, or all with fan-out).
    checkDirection('uplinkTopicRewrite', config.uplinkTopicRewrite, false)
  );
}

// Restore credentials the edit UI intentionally omitted from the save
// payload. The source-edit form never seeds a password or token field and
// drops it from the PUT body when the user did not type a new one, expecting
// the server to keep the stored value. Without this merge, editing an
// unrelated field writes back a config with no password and wipes the saved
// credential.
//
// This is the ADMIN form of the merge: a missing or blank credential keeps the
// stored one, `null` clears it. Which fields are credentials comes from the
// typed spec in utils/sourceConfigRedaction.ts, so a new one is covered as soon
// as it is classified. A non-admin editor goes through the stricter
// `mergeSourceConfigOnSave(..., 'editor')` in the PUT handler below.
//
// Exported for direct unit testing: a missing branch here silently WIPES a
// stored credential on the next save, which is invisible in a route-level test
// unless you assert on the persisted config. See sourceRoutes.credentials.test.ts.
export function preserveSourceCredentials(
  type: string,
  existingConfig: Record<string, unknown> | undefined,
  incomingConfig: Record<string, unknown>,
): Record<string, unknown> {
  return mergeSourceConfigOnSave(type, existingConfig, incomingConfig, 'admin');
}

// Shared by stripObserverKeyMaterial for both the block itself and every
// brokers[] entry (#5014 Phase 1) — same field list as
// observerConfigContainsKeyMaterial above.
function stripKeyMaterialFields(obj: Record<string, unknown>): Record<string, unknown> {
  const result = { ...obj };
  for (const field of OBSERVER_KEY_MATERIAL_FIELDS) delete result[field];
  return result;
}

// Analyzer Observer (#4457) defence-in-depth: the observer block itself
// carries no secrets by design (brokerUrl/iataCode/tokenAudience are all
// public-by-nature, and the signing key is never in `config` because
// validateObserverConfig's OBSERVER_KEY_IN_CONFIG check rejects it). This
// strip exists only to cover a pre-existing row written before that
// validation shipped. Runs for admins too — key material must never leave
// the process, ever, regardless of who is asking.
function stripObserverKeyMaterial<T extends Record<string, unknown>>(cfg: T): T {
  const obs = cfg?.observer;
  if (!obs || typeof obs !== 'object' || Array.isArray(obs)) return cfg;
  const observerObj = obs as Record<string, unknown>;
  const safeObserver = stripKeyMaterialFields(observerObj);
  // #5014 Phase 1: the same key-material fields (in particular the #4595
  // static-credential `password`) must never survive inside a brokers[]
  // entry either.
  if (Array.isArray(observerObj.brokers)) {
    safeObserver.brokers = observerObj.brokers.map((entry) =>
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? stripKeyMaterialFields(entry as Record<string, unknown>)
        : entry,
    );
  }
  return { ...cfg, observer: safeObserver } as T;
}

// What a source record looks like when it leaves the HTTP boundary, per caller.
//
//   admin   the full config, so the source-edit form round-trips it. Observer
//           key material is still removed: it never leaves the process.
//   editor  a signed-in non-admin holding `sources:write`. They save the whole
//           config back through PUT, so they get every classified field, with
//           each credential masked: passwords and tokens are left out, URLs
//           lose their credentials, query string and fragment. The paths of
//           the masked fields go out as `maskedConfigFields`, so the form can
//           say a value is stored. The PUT handler keeps the stored value for
//           a masked field the editor did not touch.
//   viewer  a signed-in non-admin holding `sources:read`: the allowlist in
//           utils/sourceConfigRedaction.ts, connection endpoints included.
//   public  everyone else, signed in or not: the allowlist without endpoints.
//
// `endpointHidden` tells the UI the address was withheld, so it can say so
// rather than fall back to another value.
function redactSourceForCaller<T extends { type?: unknown; config?: unknown } | null | undefined>(
  source: T,
  audience: SourceConfigAudience,
): T {
  if (!source) return source;
  if (audience === 'viewer' || audience === 'public') {
    return {
      ...source,
      config: projectSourceConfig(String(source.type ?? ''), source.config, audience),
      ...(audience === 'public' ? { endpointHidden: true } : {}),
    };
  }
  const baseCfg = stripObserverKeyMaterial((source.config as Record<string, unknown> | null | undefined) ?? {});
  if (audience === 'admin') return { ...source, config: baseCfg };
  const { config, masked } = maskSourceConfigForEditor(String(source.type ?? ''), baseCfg);
  return { ...source, config, maskedConfigFields: masked };
}

// Public, non-secret per-source radio summary attached to GET /api/sources
// below (#4111 P3 WP-1). Center frequency / region is inherently public RF
// information — it is broadcast over the air and printed on every node's
// config screen — so exposing it on the already-public sources list carries
// no secret. This is the ONE additive backend field for the Terrain Link
// Profile tool's per-source frequency auto-detection; see
// docs/internal/dev-notes/LINK_PROFILE_POLISH_SPEC.md §0.1 for the full
// rationale (rejected alternative: gated per-endpoint fetches).
interface SourceRadioSummary {
  frequencyMhz: number | null;
  /** Meshtastic only. */
  regionName?: string;
  /** Meshtastic only — drives RX-sensitivity auto-seed. */
  modemPreset?: number;
  /** Meshtastic only. Fail-open true (matches firmware default) when the field is unset. */
  txEnabled?: boolean;
  /** Meshtastic only. `network.enabledProtocols & UDP_BROADCAST` — a LAN peer relays our sends (#4394). */
  udpRelayEnabled?: boolean;
  /**
   * Meshtastic only. Whether sends from this source have any path onto the mesh:
   * `txEnabled || udpRelayEnabled`. Consumers gating "can this source send?" must
   * read THIS, not `txEnabled` (#4394).
   */
  canTransmit?: boolean;
  /** MeshCore only (#4547). True when the source is configured strictly receive-only. */
  receiveOnly?: boolean;
}

// Wrapped in try/catch so a manager that throws from getCurrentConfig()/
// localNode access can never break the sources list (returns null instead).
function computeSourceRadioSummary(sourceId: string): SourceRadioSummary | null {
  try {
    const mgr = sourceManagerRegistry.getManager(sourceId);
    if (!mgr) return null;
    if (isMeshtasticManager(mgr)) {
      const lora = mgr.getCurrentConfig()?.deviceConfig?.lora;
      if (!lora) return null;
      const region = Number(lora.region ?? 0);
      const frequencyMhz = loRaCenterFrequencyMhz(
        region,
        Number(lora.channelNum ?? 0),
        Number(lora.overrideFrequency ?? 0),
        Number(lora.frequencyOffset ?? 0),
        Number(lora.bandwidth ?? 0),
        undefined,
        Number(lora.modemPreset ?? 0),
        // On a preset the stored bandwidth is stale and firmware ignores it.
        lora.usePreset === true,
      );
      const txEnabled = lora.txEnabled ?? true;
      const udpRelayEnabled = typeof mgr.isUdpBroadcastRelayEnabled === 'function'
        ? mgr.isUdpBroadcastRelayEnabled()
        : false;
      return {
        frequencyMhz,
        regionName: REGION_SHORT_NAME[region],
        modemPreset: Number(lora.modemPreset ?? 0),
        txEnabled,
        udpRelayEnabled,
        canTransmit: txEnabled || udpRelayEnabled,
      };
    }
    if (isMeshCoreManager(mgr)) {
      // localNode is a private field on MeshCoreManager — use the public
      // accessor rather than reaching into it directly.
      const freq = mgr.getLocalNode()?.radioFreq;
      return {
        frequencyMhz: typeof freq === 'number' && Number.isFinite(freq) ? freq : null,
        receiveOnly: mgr.isReceiveOnly(),
        canTransmit: mgr.canTransmit(),
      };
    }
    return null; // MQTT / bridge sources have no local radio.
  } catch (error) {
    logger.debug(`Error computing radio summary for source ${sourceId}:`, error);
    return null;
  }
}

// List all sources — public so the landing page can redirect unauthenticated users
// to the single-source view (or show the login button on the source list page).
// Sensitive config fields are not exposed.
router.get('/', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const sources = await databaseService.sources.getAllSources();
    const audience = await resolveSourceConfigAudience(req);
    // Project to list metadata, then redact `config` for this caller — see
    // redactSourceForCaller.
    const projected = sources.map(s => redactSourceForCaller({
      id: s.id,
      name: s.name,
      type: s.type,
      enabled: s.enabled,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      config: s.config,
      radio: computeSourceRadioSummary(s.id),
      // #6800: set outside `config`, which a viewer may not receive, so every
      // client can keep a lookup-only source out of its views.
      lookupOnly: isLookupOnlySource(s),
    }, audience));
    res.json(projected);
  } catch (error) {
    logger.error('Error listing sources:', error);
    res.status(500).json({ error: 'Failed to list sources' });
  }
});

// Reorder the source list (issue #3338).
//
// Admin-gated (`sources:write`): the order is global, shared by every viewer,
// so it sits alongside Add/Edit/Delete in the same permission tier. Body is
// `{ order: string[] }` — a complete permutation of all current source IDs.
// Declared before `/:id` so the literal path is not captured as an id param.
router.post('/reorder', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const { order } = req.body;
    if (!Array.isArray(order) || !order.every((id) => typeof id === 'string')) {
      return res.status(400).json({ error: 'order must be an array of source IDs' });
    }
    const sources = await databaseService.sources.reorderSources(order);
    const audience = await resolveSourceConfigAudience(req);
    const projected = sources.map(s => redactSourceForCaller({
      id: s.id,
      name: s.name,
      type: s.type,
      enabled: s.enabled,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      config: s.config,
    }, audience));
    res.json(projected);
  } catch (error: any) {
    // reorderSources throws on a non-permutation payload — surface as 400.
    logger.error('Error reordering sources:', error);
    res.status(400).json({ error: error?.message ?? 'Failed to reorder sources' });
  }
});

// Get single source
//
// MM-SEC-8: the row goes through the same `redactSourceForCaller` helper as
// the list endpoint above. `sources:read` covers source metadata and the
// connection endpoints; credentials embedded in the `config` blob never
// leave for a non-admin, matching the MM-SEC-1 pattern for `GET /api/settings`.
router.get('/:id', requirePermission('sources', 'read'), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) {
      return res.status(404).json({ error: 'Source not found' });
    }
    res.json(redactSourceForCaller(source, await resolveSourceConfigAudience(req)));
  } catch (error) {
    logger.error('Error fetching source:', error);
    res.status(500).json({ error: 'Failed to fetch source' });
  }
});

// Create source
/**
 * Log a warning when a saved, enabled Meshtastic TCP source shares its node
 * with another enabled one (#5974). The exact-match 409 below misses
 * case/whitespace/port-type variants and rows that predate it; the node only
 * serves one TCP client, so such a pair disconnects each other forever.
 * Diagnostic only: never fails the request.
 */
async function warnIfSourceSharesTcpEndpoint(source: { id: string; type: string; enabled?: unknown }): Promise<void> {
  if (source.type !== 'meshtastic_tcp' || !source.enabled) return;
  try {
    const all = await databaseService.sources.getAllSources();
    for (const group of findDuplicateTcpEndpoints(all)) {
      if (group.sources.some((s) => s.id === source.id)) {
        logger.warn(describeDuplicateTcpEndpoint(group));
      }
    }
  } catch (err) {
    logger.debug(`Duplicate TCP endpoint check failed for source ${source.id}:`, err);
  }
}

router.post('/', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const { name, type, config, enabled } = req.body;

    if (!name || typeof name !== 'string') {
      return res.status(400).json({ error: 'name is required and must be a string' });
    }
    if (!['meshtastic_tcp', 'mqtt_broker', 'mqtt_bridge', 'meshcore', 'meshcore_mqtt', 'meshcore_mqtt_broker', 'reticulum'].includes(type)) {
      return res.status(400).json({ error: 'type must be meshtastic_tcp, mqtt_broker, mqtt_bridge, meshcore, meshcore_mqtt, meshcore_mqtt_broker, or reticulum' });
    }

    // Embedded MeshCore MQTT broker (#6197): listener, auth and limits are all
    // structural, so a bad config is refused before anything is stored.
    if (type === 'meshcore_mqtt_broker') {
      const brokerErr = await validateMeshCoreBrokerSave(config, undefined);
      if (brokerErr) return fail(res, brokerErr.status, brokerErr.code, brokerErr.message);
    }

    // meshcore_mqtt (#5040) ingests from an Analyzer Observer broker and has no
    // radio. Both fields are structural — the topic filter is built from the
    // region, so a source without one would subscribe to nothing.
    if (type === 'meshcore_mqtt') {
      if (typeof config?.brokerUrl !== 'string' || config.brokerUrl.trim() === '') {
        return res.status(400).json({ error: 'brokerUrl is required for a meshcore_mqtt source' });
      }
      if (typeof config?.region !== 'string' || config.region.trim() === '') {
        return res.status(400).json({ error: 'region is required for a meshcore_mqtt source' });
      }
      const localKeyErr = localObserverKeyError(config);
      if (localKeyErr) return fail(res, 400, 'INVALID_LOCAL_OBSERVER_KEY', localKeyErr);
    }

    // mqtt_bridge may optionally attach to a parent mqtt_broker. When
    // brokerSourceId is omitted (or empty), the bridge runs standalone:
    // an upstream-only MQTT client suitable for monitoring a remote
    // broker or for serving as a client-proxy target via a
    // meshtastic_tcp source's `mqttLink` (issue #3134). When provided,
    // it must reference a real mqtt_broker so downlink republish and
    // uplink listening can wire up.
    if (type === 'mqtt_bridge') {
      const parentId = config?.brokerSourceId;
      if (parentId !== undefined && parentId !== null && parentId !== '') {
        if (typeof parentId !== 'string') {
          return res.status(400).json({ error: 'mqtt_bridge config.brokerSourceId must be a string when provided' });
        }
        const parent = await databaseService.sources.getSource(parentId);
        if (!parent || parent.type !== 'mqtt_broker') {
          return res.status(400).json({ error: `mqtt_bridge brokerSourceId ${parentId} does not reference an mqtt_broker source` });
        }
      }
      const rewriteError = validateMqttBridgeRewrites(config ?? {});
      if (rewriteError) {
        return res.status(400).json({ error: rewriteError });
      }
      const modeError = validateMqttBridgeMode(config ?? {});
      if (modeError) {
        return res.status(400).json({ error: modeError });
      }
      const forwardingModeError = validateMqttBridgeForwardingMode(config ?? {});
      if (forwardingModeError) {
        return res.status(400).json({ error: forwardingModeError });
      }
      const ignoreOkErr = validateMqttBridgeIgnoreOkToMqtt(config ?? {});
      if (ignoreOkErr) {
        return res.status(400).json({ error: ignoreOkErr });
      }
      const clientIdErr = validateMqttBridgeClientId(config ?? {});
      if (clientIdErr) {
        return fail(res, 400, 'INVALID_CLIENT_ID', clientIdErr);
      }
      const lookupErr = validateMqttBridgeLookupOnly(config ?? {});
      if (lookupErr) {
        return fail(res, 400, 'INVALID_LOOKUP_ONLY_CONFIG', lookupErr);
      }
      const upstreamsErr = validateMqttBridgeAdditionalUpstreams(config ?? {});
      if (upstreamsErr) {
        return fail(res, 400, upstreamsErr.code, upstreamsErr.message);
      }
    }
    if (!config || typeof config !== 'object') {
      return res.status(400).json({ error: 'config is required and must be an object' });
    }

    // Deliberately placed AFTER the config-object guard (unlike the
    // mqtt_bridge validators above, which predate it and take `config ?? {}`):
    // the validator then never has to reason about a null config, so adding a
    // field read to it later can't turn into a TypeError.
    if (type === 'mqtt_broker') {
      const coreErr = validateMqttBrokerCore(config);
      if (coreErr) return fail(res, 400, 'INVALID_BROKER_CONFIG', coreErr);
      const hopErr =
        validateMqttBrokerHopLimitOverride(config) ?? validateMqttBrokerHopLimitPolicy(config);
      if (hopErr) {
        return res.status(400).json({ error: hopErr });
      }
      // The broker's topic prefix (#6338). Unset (or null) means `msh`; `''` would make
      // the prefix `/`, so it is refused here.
      const rootErr = checkMqttRootSave(config.rootTopic ?? undefined, undefined, { allowEmpty: false });
      if (rootErr) return failInvalidMqttRoot(res, rootErr, 'rootTopic');
    }

    const vnErr = await validateVirtualNodeConfig(type, config);
    if (vnErr) {
      return res.status(vnErr.status).json({ error: vnErr.error });
    }

    // A saved broker preset's login, for a caller who was not shown it (#5794).
    if (type === 'mqtt_bridge') {
      const presetErr = await fillBridgeConfigFromPreset(config);
      if (presetErr) return fail(res, presetErr.status, presetErr.code, presetErr.message);
    }

    // Analyzer Observer config gate (#4457 Phase 1).
    const observerErr = validateObserverConfig(type, config);
    if (observerErr) {
      return fail(res, observerErr.status, observerErr.code, observerErr.error);
    }

    // Prevent duplicate host:port combinations
    if (type === 'meshtastic_tcp' && config.host && config.port) {
      const existing = await databaseService.sources.getAllSources();
      const duplicate = existing.find((s) => {
        const cfg = s.config as any;
        return cfg?.host === config.host && cfg?.port === config.port;
      });
      if (duplicate) {
        return res.status(409).json({
          error: `A source already exists with host ${config.host}:${config.port} ("${duplicate.name}")`,
        });
      }
    }

    // Same guard as host:port above, for the analyzer feed (#5040). Two sources
    // on the same brokerUrl+region would ingest every packet twice, and the
    // per-observer dedup is scoped per source, so nothing downstream would
    // collapse them — the duplicate would silently double every count.
    if (type === 'meshcore_mqtt' && config.brokerUrl && config.region) {
      const region = String(config.region).trim().toUpperCase();
      const existing = await databaseService.sources.getAllSources();
      const duplicate = existing.find((s) => {
        if (s.type !== 'meshcore_mqtt') return false;
        const cfg = s.config as { brokerUrl?: unknown; region?: unknown };
        return (
          cfg?.brokerUrl === config.brokerUrl &&
          String(cfg?.region ?? '').trim().toUpperCase() === region
        );
      });
      if (duplicate) {
        return res.status(409).json({
          error: `A source already reads ${config.brokerUrl} for region ${region} ("${duplicate.name}")`,
        });
      }
    }

    const source = await databaseService.sources.createSource({
      id: uuidv4(),
      name: name.trim(),
      type,
      config,
      enabled: enabled !== false,
      createdBy: req.user?.id,
    });

    // MySQL diagnostic only (#5014 Phase 1 §2.5) — never rejects, never
    // changes the status code. `sources.config` is varchar(4096) on MySQL
    // (unbounded TEXT on SQLite/PostgreSQL); this just names the cause when a
    // write silently fails or truncates on that one backend.
    if (databaseService.drizzleDbType === 'mysql' && Buffer.byteLength(JSON.stringify(config), 'utf8') > 4096) {
      logger.warn(`Source ${source.id} config exceeds the MySQL varchar(4096) column width; the write may fail or truncate`);
    }

    await warnIfSourceSharesTcpEndpoint(source);

    // Start manager if source is enabled and autoConnect is not explicitly false.
    // autoConnect=false means the source is registered but won't start monitoring
    // until a user explicitly clicks Connect (issue #2773).
    const cfgForStart = source.config as any;
    if (source.enabled && source.type === 'meshtastic_tcp' && cfgForStart?.autoConnect !== false) {
      try {
        const manager = new MeshtasticManager(source.id, {
          host: cfgForStart.host,
          port: cfgForStart.port,
          heartbeatIntervalSeconds: cfgForStart.heartbeatIntervalSeconds,
          virtualNode: cfgForStart.virtualNode,
          mqttLink: cfgForStart.mqttLink,
          passiveMode: cfgForStart.passiveMode === true,
          passiveResyncStaleMs: typeof cfgForStart.passiveResyncStaleMs === 'number' ? cfgForStart.passiveResyncStaleMs : null,
        });
        await applySchedulerSettings(manager, source.id);
        await sourceManagerRegistry.addManager(manager);
      } catch (err) {
        logger.warn(`Could not start manager for new source ${source.id}:`, err);
      }
    } else if (source.enabled && source.type === 'meshcore' && cfgForStart?.autoConnect !== false) {
      try {
        const mcConfig = meshcoreConfigFromSource(source);
        if (mcConfig) {
          await ensureMeshCoreManagerStarted(source, mcConfig);
        } else {
          logger.warn(`MeshCore source ${source.id} created with incomplete config`);
        }
      } catch (err) {
        logger.warn(`Could not start MeshCore manager for new source ${source.id}:`, err);
      }
    } else if (source.enabled && source.type === 'reticulum' && cfgForStart?.autoConnect !== false) {
      try {
        const rtConfig = reticulumConfigFromSource(source);
        if (rtConfig) {
          await ensureReticulumManagerStarted(source, rtConfig);
        } else {
          logger.warn(`Reticulum source ${source.id} created with incomplete config`);
        }
      } catch (err) {
        logger.warn(`Could not start Reticulum manager for new source ${source.id}:`, err);
      }
    } else if (source.enabled && source.type === 'meshcore_mqtt' && cfgForStart?.autoConnect !== false) {
      // Without this the source is persisted but never started until the next
      // restart — the dashboard would report success and then simply do nothing.
      try {
        if (cfgForStart?.brokerUrl && cfgForStart?.region) {
          const manager = new MeshCoreMqttManager(source.id, source.name, cfgForStart as MeshCoreMqttSourceConfig);
          await sourceManagerRegistry.addManager(manager);
          await manager.start();
        } else {
          logger.warn(`MeshCore MQTT source ${source.id} created with incomplete config`);
        }
      } catch (err) {
        logger.warn(`Could not start MeshCore MQTT manager for new source ${source.id}:`, err);
      }
    } else if (source.enabled && source.type === 'meshcore_mqtt_broker' && cfgForStart?.autoConnect !== false) {
      try {
        await startMeshCoreMqttBrokerManager(source);
      } catch (err) {
        logger.warn(`Could not start MeshCore MQTT broker for new source ${source.id}:`, err);
      }
    } else if (source.enabled && (source.type === 'mqtt_broker' || source.type === 'mqtt_bridge')) {
      try {
        const manager = buildMqttManagerForSource(
          source.id,
          source.name,
          source.type,
          source.config,
        );
        await sourceManagerRegistry.addManager(manager);
      } catch (err) {
        logger.warn(`Could not start MQTT manager for new source ${source.id}:`, err);
      }
    }

    // The caller holds `sources:write`, which is not the same as admin: the
    // stored row goes back through the same redaction as a read.
    res.status(201).json(redactSourceForCaller(source, await resolveSourceConfigAudience(req)));
  } catch (error) {
    logger.error('Error creating source:', error);
    res.status(500).json({ error: 'Failed to create source' });
  }
});

// Update source
/** Stable JSON: object keys sorted, so key order never reads as a change. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** True when two stored source configs hold the same settings. */
function sameStoredConfig(a: unknown, b: unknown): boolean {
  return stableJson(a ?? {}) === stableJson(b ?? {});
}

/**
 * (Re)start the ingest manager for a `meshcore_mqtt` source from its stored
 * config (#5596).
 *
 * Always builds a NEW manager: the broker URL, region and credentials are baked
 * in at construction, and a new manager is also what clears an auth stop (five
 * rejected logins in a row). Returns false when the config is incomplete.
 */
/**
 * Validate a `meshcore_mqtt_broker` config on create or save (#6197): shape and
 * limits, a free listener port, and (MySQL only) the varchar(4096) config
 * column, which a long observer allowlist can outgrow. Refusing beats the
 * silent truncation the column would otherwise apply.
 */
async function validateMeshCoreBrokerSave(
  config: unknown,
  sourceId: string | undefined,
): Promise<{ status: number; code: string; message: string } | null> {
  const err = validateMeshCoreBrokerConfig(config);
  if (err) return { status: 400, code: 'INVALID_BROKER_CONFIG', message: err };
  const port = (config as { listener: { port: number } }).listener.port;
  const conflict = await findBrokerPortConflict(port, sourceId);
  if (conflict) {
    return {
      status: 409,
      code: 'PORT_IN_USE',
      message: `Port ${port} is already used by the broker source "${conflict.name}"`,
    };
  }
  if (databaseService.drizzleDbType === 'mysql' && Buffer.byteLength(JSON.stringify(config), 'utf8') > 4096) {
    return {
      status: 400,
      code: 'CONFIG_TOO_LARGE',
      message: 'This broker config is too large to store on MySQL (4096 bytes). Shorten the observer allowlists or remove a forwarding target.',
    };
  }
  return null;
}

async function restartMeshCoreMqttManager(
  source: { id: string; name: string; config: unknown },
): Promise<boolean> {
  const cfg = (source.config ?? {}) as Partial<MeshCoreMqttSourceConfig>;
  await sourceManagerRegistry.removeManager(source.id);
  if (!cfg.brokerUrl || !cfg.region) return false;
  const manager = new MeshCoreMqttManager(source.id, source.name, cfg as MeshCoreMqttSourceConfig);
  // addManager() calls start(); a start failure is logged there, not thrown.
  await sourceManagerRegistry.addManager(manager);
  return true;
}

router.put('/:id', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const existing = await databaseService.sources.getSource(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Source not found' });
    }

    const { name, enabled } = req.body;
    const incomingConfig = req.body.config;
    if (incomingConfig !== undefined && (!incomingConfig || typeof incomingConfig !== 'object' || Array.isArray(incomingConfig))) {
      return res.status(400).json({ error: 'config must be an object' });
    }

    // What gets stored: the saved config with every credential the caller was
    // not shown, or left blank, put back from the stored one. An admin was
    // shown everything; anyone else saved the masked config. Everything below
    // validates and compares THIS config — it is what the row will hold.
    const audience = await resolveSourceConfigAudience(req);
    // A saved broker preset (#5794) is resolved after the merge, so the merge
    // never sees its id and a stored password still wins over the preset's.
    const brokerPresetId =
      incomingConfig !== undefined && existing.type === 'mqtt_bridge'
        ? detachBridgePresetId(incomingConfig)
        : undefined;
    const mergedConfig: Record<string, any> | undefined =
      incomingConfig === undefined
        ? undefined
        : mergeSourceConfigOnSave(
            existing.type,
            // Observer key material in a row written before validation rejected
            // it is never carried forward.
            stripObserverKeyMaterial((existing.config as Record<string, unknown> | null | undefined) ?? {}),
            incomingConfig,
            audience === 'admin' ? 'admin' : 'editor',
          );
    // The Reticulum display name and announce interval live on the
    // Configuration page, not the source form, so a form save keeps them (#6011).
    const config: Record<string, any> | undefined =
      mergedConfig !== undefined && existing.type === 'reticulum'
        ? preserveReticulumManagedConfig(existing.config as Record<string, unknown> | null | undefined, mergedConfig)
        : mergedConfig;
    if (config !== undefined && brokerPresetId !== undefined) {
      const upstream = config.upstream;
      if (upstream && typeof upstream === 'object' && !Array.isArray(upstream)) {
        config.upstream = { ...upstream, brokerPresetId };
        const presetErr = await fillBridgeConfigFromPreset(config);
        if (presetErr) return fail(res, presetErr.status, presetErr.code, presetErr.message);
      }
    }

    // The Observer's stored broker login (the single, pre-#5014 one) is used
    // for whichever broker `observer.brokerUrl` names. A non-admin may not
    // point that field at another endpoint while one is stored: the login
    // would follow it there.
    if (config !== undefined && audience !== 'admin' && existing.type === 'meshcore') {
      const urlOf = (cfg: unknown): string => {
        const u = (cfg as { observer?: { brokerUrl?: unknown } } | null | undefined)?.observer?.brokerUrl;
        return typeof u === 'string' ? u : '';
      };
      if (!sameUrlEndpoint(urlOf(existing.config), urlOf(config))) {
        const legacyLogin = await getMeshCoreObserverCredentialStore().load(existing.id);
        if (legacyLogin.kind !== 'none') {
          return fail(
            res,
            409,
            'OBSERVER_CREDENTIALS_STORED',
            'A broker login is stored for the Observer broker this source uses now. Clear it under Observer credentials, or ask an administrator, before changing that broker.',
          );
        }
      }
    }

    const updates: any = {};
    if (name !== undefined) updates.name = name.trim();
    if (config !== undefined) updates.config = config;
    if (enabled !== undefined) updates.enabled = enabled;

    // Validate VN config if config is being updated
    if (config !== undefined) {
      const vnErr = await validateVirtualNodeConfig(existing.type, config, existing.id);
      if (vnErr) {
        return res.status(vnErr.status).json({ error: vnErr.error });
      }

      // Analyzer Observer config gate (#4457 Phase 1).
      const observerErr = validateObserverConfig(existing.type, config);
      if (observerErr) {
        return fail(res, observerErr.status, observerErr.code, observerErr.error);
      }

      if (existing.type === 'meshcore_mqtt_broker') {
        const brokerErr = await validateMeshCoreBrokerSave(config, existing.id);
        if (brokerErr) return fail(res, brokerErr.status, brokerErr.code, brokerErr.message);
      }
      if (existing.type === 'meshcore_mqtt') {
        const localKeyErr = localObserverKeyError(config);
        if (localKeyErr) return fail(res, 400, 'INVALID_LOCAL_OBSERVER_KEY', localKeyErr);
      }

      // Validate mqtt_bridge topic rewrites (#3166) against the post-save
      // config.
      if (existing.type === 'mqtt_bridge') {
        const rewriteError = validateMqttBridgeRewrites(config);
        if (rewriteError) {
          return res.status(400).json({ error: rewriteError });
        }
        const modeError = validateMqttBridgeMode(config);
        if (modeError) {
          return res.status(400).json({ error: modeError });
        }
        const forwardingModeError = validateMqttBridgeForwardingMode(config);
        if (forwardingModeError) {
          return res.status(400).json({ error: forwardingModeError });
        }
        const ignoreOkErr = validateMqttBridgeIgnoreOkToMqtt(config);
        if (ignoreOkErr) {
          return res.status(400).json({ error: ignoreOkErr });
        }
        const clientIdErr = validateMqttBridgeClientId(config ?? {});
        if (clientIdErr) {
          return fail(res, 400, 'INVALID_CLIENT_ID', clientIdErr);
        }
        // `config` is the merged config this save will store (stored row +
        // body, via mergeSourceConfigOnSave), so any `brokerSourceId` the row
        // keeps is checked against `lookupOnly` here.
        const lookupErr = validateMqttBridgeLookupOnly(config ?? {});
        if (lookupErr) {
          return fail(res, 400, 'INVALID_LOOKUP_ONLY_CONFIG', lookupErr);
        }
        const upstreamsErr = validateMqttBridgeAdditionalUpstreams(config);
        if (upstreamsErr) {
          return fail(res, 400, upstreamsErr.code, upstreamsErr.message);
        }
      }

      // Validate the mqtt_broker downlink hop-limit override (#4081).
      if (existing.type === 'mqtt_broker') {
        const coreErr = validateMqttBrokerCore(config);
        if (coreErr) return fail(res, 400, 'INVALID_BROKER_CONFIG', coreErr);
        const hopErr =
        validateMqttBrokerHopLimitOverride(config) ?? validateMqttBrokerHopLimitPolicy(config);
        if (hopErr) {
          return res.status(400).json({ error: hopErr });
        }
        // The broker's topic prefix (#6338), checked only when it changes.
        const prevRootTopic = (existing.config as Record<string, unknown> | null | undefined)?.rootTopic;
        const rootErr = checkMqttRootSave(config.rootTopic ?? undefined, prevRootTopic, { allowEmpty: false });
        if (rootErr) return failInvalidMqttRoot(res, rootErr, 'rootTopic');
      }

      // Prevent duplicate host:port combinations (exclude self)
      if (existing.type === 'meshtastic_tcp' && config.host && config.port) {
        const allSources = await databaseService.sources.getAllSources();
        const duplicate = allSources.find((s) => {
          if (s.id === req.params.id) return false;
          const cfg = s.config as any;
          return cfg?.host === config.host && cfg?.port === config.port;
        });
        if (duplicate) {
          return res.status(409).json({
            error: `A source already exists with host ${config.host}:${config.port} ("${duplicate.name}")`,
          });
        }
      }
    }

    const source = await databaseService.sources.updateSource(req.params.id, updates);
    if (!source) {
      return res.status(404).json({ error: 'Source not found' });
    }

    // MySQL diagnostic only (#5014 Phase 1 §2.5) — never rejects, never
    // changes the status code. `sources.config` is varchar(4096) on MySQL
    // (unbounded TEXT on SQLite/PostgreSQL); this just names the cause when a
    // write silently fails or truncates on that one backend.
    if (
      updates.config !== undefined &&
      databaseService.drizzleDbType === 'mysql' &&
      Buffer.byteLength(JSON.stringify(updates.config), 'utf8') > 4096
    ) {
      logger.warn(`Source ${source.id} config exceeds the MySQL varchar(4096) column width; the write may fail or truncate`);
    }

    await warnIfSourceSharesTcpEndpoint(source);

    // Propagate name change to the live MeshCore/Reticulum manager so
    // getStatus() stays fresh without requiring a restart (#3962 WP3b — open
    // question 5; extended to Reticulum in WP5).
    if (name !== undefined) {
      const liveMgr = sourceManagerRegistry.getManager(source.id);
      if (liveMgr && (isMeshCoreManager(liveMgr) || isReticulumManager(liveMgr))) {
        liveMgr.setSourceName(source.name);
      } else if (liveMgr && isMeshtasticManager(liveMgr)) {
        // Re-announces the Virtual Node under the new name (#6010).
        liveMgr.setSourceName(source.name);
      }
    }

    // Handle enable/disable transitions
    const wasEnabled = existing.enabled;
    const isNowEnabled = source.enabled;
    const oldAutoConnect = (existing.config as any)?.autoConnect !== false;
    const newAutoConnect = (source.config as any)?.autoConnect !== false;

    if (!wasEnabled && isNowEnabled && source.type === 'meshtastic_tcp' && newAutoConnect) {
      // Newly enabled and autoConnect on: start manager if not already running.
      // When autoConnect is false, the source stays enabled but idle until the
      // user explicitly clicks Connect (issue #2773).
      if (!sourceManagerRegistry.getManager(source.id)) {
        try {
          const cfg = source.config as any;
          const manager = new MeshtasticManager(source.id, {
            host: cfg.host,
            port: cfg.port,
            heartbeatIntervalSeconds: cfg.heartbeatIntervalSeconds,
            virtualNode: cfg.virtualNode,
            mqttLink: cfg.mqttLink,
            passiveMode: cfg.passiveMode === true,
            passiveResyncStaleMs: typeof cfg.passiveResyncStaleMs === 'number' ? cfg.passiveResyncStaleMs : null,
          });
          await applySchedulerSettings(manager, source.id);
          await sourceManagerRegistry.addManager(manager);
        } catch (err) {
          logger.warn(`Could not start manager for source ${source.id}:`, err);
        }
      }
    } else if (!wasEnabled && isNowEnabled && source.type === 'meshcore' && newAutoConnect) {
      // Newly enabled MeshCore source with autoConnect on — register in the
      // unified sourceManagerRegistry via the create-or-connect recipe.
      try {
        const mcConfig = meshcoreConfigFromSource(source);
        if (mcConfig) {
          await ensureMeshCoreManagerStarted(source, mcConfig);
        } else {
          logger.warn(`MeshCore source ${source.id} enabled with incomplete config`);
        }
      } catch (err) {
        logger.warn(`Could not start MeshCore manager for source ${source.id}:`, err);
      }
    } else if (!wasEnabled && isNowEnabled && source.type === 'reticulum' && newAutoConnect) {
      // Newly enabled Reticulum source with autoConnect on — create-or-connect
      // via the shared recipe (mirrors the meshcore branch above).
      try {
        const rtConfig = reticulumConfigFromSource(source);
        if (rtConfig) {
          await ensureReticulumManagerStarted(source, rtConfig);
        } else {
          logger.warn(`Reticulum source ${source.id} enabled with incomplete config`);
        }
      } catch (err) {
        logger.warn(`Could not start Reticulum manager for source ${source.id}:`, err);
      }
    } else if (wasEnabled && !isNowEnabled) {
      // Newly disabled: stop manager in the unified registry (no-op when not registered).
      await sourceManagerRegistry.removeManager(source.id);
    } else if (isNowEnabled && source.type === 'meshcore_mqtt_broker' && (!wasEnabled || config !== undefined)) {
      // Embedded MeshCore MQTT broker (#6197). A save rebuilds the listener;
      // nothing here is a safety timer (it never transmits), so a restart
      // re-arms nothing.
      try {
        if (!newAutoConnect) {
          await sourceManagerRegistry.removeManager(source.id);
        } else if (!(await restartMeshCoreMqttBrokerManager(source))) {
          logger.warn(`MeshCore MQTT broker ${source.id} saved with an unusable config; not listening`);
        }
      } catch (err) {
        logger.warn(`Could not restart MeshCore MQTT broker ${source.id}:`, err);
      }
    } else if (isNowEnabled && source.type === 'meshcore_mqtt' && (!wasEnabled || config !== undefined)) {
      // MeshCore MQTT ingest (#5596): newly enabled, or config saved while
      // enabled. Before this branch a save changed the stored config and left
      // the running manager on the old one until a process restart — so a
      // corrected password did nothing. The broker URL, region and credentials
      // are baked in at construction, so any save is a full restart, and that
      // restart is what clears an auth stop. With autoConnect off the manager
      // is removed and the source waits for a manual connect.
      try {
        if (!newAutoConnect) {
          await sourceManagerRegistry.removeManager(source.id);
        } else if (!(await restartMeshCoreMqttManager(source))) {
          logger.warn(`MeshCore MQTT source ${source.id} saved with incomplete config; not connecting`);
        }
      } catch (err) {
        logger.warn(`Could not restart MeshCore MQTT manager for source ${source.id}:`, err);
      }
    } else if (wasEnabled && isNowEnabled && source.type === 'meshtastic_tcp' && oldAutoConnect && !newAutoConnect) {
      // autoConnect just turned off — stop the running manager. The source
      // stays enabled so the user can manually reconnect.
      await sourceManagerRegistry.removeManager(source.id);
    } else if (wasEnabled && isNowEnabled && source.type === 'meshcore' && oldAutoConnect && !newAutoConnect) {
      // MeshCore autoConnect just turned off — remove the manager. The
      // source stays enabled so the user can manually reconnect.
      await sourceManagerRegistry.removeManager(source.id);
    } else if (wasEnabled && isNowEnabled && source.type === 'reticulum' && oldAutoConnect && !newAutoConnect) {
      // Reticulum autoConnect just turned off — remove the manager. Unlike
      // MeshCore's keep-registered semantics, Reticulum always removes on
      // disconnect/autoConnect-off (build spec §7 risk 2). The source stays
      // enabled so the user can manually reconnect.
      await sourceManagerRegistry.removeManager(source.id);
    } else if (wasEnabled && isNowEnabled && source.type === 'meshtastic_tcp' && !oldAutoConnect && newAutoConnect) {
      // autoConnect just turned on — start the manager if not already running.
      if (!sourceManagerRegistry.getManager(source.id)) {
        try {
          const cfg = source.config as any;
          const manager = new MeshtasticManager(source.id, {
            host: cfg.host,
            port: cfg.port,
            heartbeatIntervalSeconds: cfg.heartbeatIntervalSeconds,
            virtualNode: cfg.virtualNode,
            mqttLink: cfg.mqttLink,
            passiveMode: cfg.passiveMode === true,
            passiveResyncStaleMs: typeof cfg.passiveResyncStaleMs === 'number' ? cfg.passiveResyncStaleMs : null,
          });
          await applySchedulerSettings(manager, source.id);
          await sourceManagerRegistry.addManager(manager);
        } catch (err) {
          logger.warn(`Could not start manager for source ${source.id}:`, err);
        }
      }
    } else if (wasEnabled && isNowEnabled && source.type === 'meshcore' && !oldAutoConnect && newAutoConnect) {
      // MeshCore autoConnect just turned on — create-or-connect.
      try {
        const mcConfig = meshcoreConfigFromSource(source);
        if (mcConfig) {
          await ensureMeshCoreManagerStarted(source, mcConfig);
        } else {
          logger.warn(`MeshCore source ${source.id} has incomplete config; not auto-connecting`);
        }
      } catch (err) {
        logger.warn(`Could not start MeshCore manager for source ${source.id}:`, err);
      }
    } else if (wasEnabled && isNowEnabled && source.type === 'reticulum' && !oldAutoConnect && newAutoConnect) {
      // Reticulum autoConnect just turned on — create-or-connect.
      try {
        const rtConfig = reticulumConfigFromSource(source);
        if (rtConfig) {
          await ensureReticulumManagerStarted(source, rtConfig);
        } else {
          logger.warn(`Reticulum source ${source.id} has incomplete config; not auto-connecting`);
        }
      } catch (err) {
        logger.warn(`Could not start Reticulum manager for source ${source.id}:`, err);
      }
    } else if (wasEnabled && isNowEnabled && source.type === 'meshtastic_tcp' && config !== undefined) {
      // Still enabled, config possibly changed. Detect what changed and act.
      const oldCfg = (existing.config as any) || {};
      const newCfg = (source.config as any) || {};
      const transportChanged =
        oldCfg.host !== newCfg.host ||
        oldCfg.port !== newCfg.port ||
        // Heartbeat changes require a restart because the interval is baked
        // into the transport at construct-time (issue 2609).
        (oldCfg.heartbeatIntervalSeconds ?? 0) !== (newCfg.heartbeatIntervalSeconds ?? 0) ||
        // Passive Mode (#3122) toggles reconnect/disconnect behavior baked into
        // the running manager. Restart so the new policy takes effect cleanly.
        (oldCfg.passiveMode === true) !== (newCfg.passiveMode === true) ||
        // Passive resync staleness window is read at construction time (and
        // by configureSource) — change it → bounce the manager so the next
        // reconnect uses the new threshold.
        (typeof oldCfg.passiveResyncStaleMs === 'number' ? oldCfg.passiveResyncStaleMs : null) !==
          (typeof newCfg.passiveResyncStaleMs === 'number' ? newCfg.passiveResyncStaleMs : null);
      const oldVn = JSON.stringify(oldCfg.virtualNode ?? null);
      const newVn = JSON.stringify(newCfg.virtualNode ?? null);
      const vnChanged = oldVn !== newVn;
      const oldLink = JSON.stringify(oldCfg.mqttLink ?? null);
      const newLink = JSON.stringify(newCfg.mqttLink ?? null);
      const linkChanged = oldLink !== newLink;

      if (transportChanged) {
        // Full restart — upstream TCP target or heartbeat config changed.
        try {
          await sourceManagerRegistry.removeManager(source.id);
          const manager = new MeshtasticManager(source.id, {
            host: newCfg.host,
            port: newCfg.port,
            heartbeatIntervalSeconds: newCfg.heartbeatIntervalSeconds,
            virtualNode: newCfg.virtualNode,
            mqttLink: newCfg.mqttLink,
            passiveMode: newCfg.passiveMode === true,
            passiveResyncStaleMs: typeof newCfg.passiveResyncStaleMs === 'number' ? newCfg.passiveResyncStaleMs : null,
          });
          await applySchedulerSettings(manager, source.id);
          await sourceManagerRegistry.addManager(manager);
        } catch (err) {
          logger.warn(`Could not restart manager for source ${source.id}:`, err);
        }
      } else if (vnChanged) {
        // Hot-swap only the virtual node sub-feature.
        try {
          await sourceManagerRegistry.reconfigureVirtualNode(source.id, newCfg.virtualNode);
        } catch (err) {
          logger.warn(`Could not hot-swap virtual node for source ${source.id}:`, err);
        }
      } else if (linkChanged) {
        // Hot-swap only the MQTT proxy link (issue #3003 follow-up). The
        // upstream transport stays up; the manager rebinds its broker
        // listener without dropping the device connection.
        const mgr = sourceManagerRegistry.getManager(source.id) as MeshtasticManager | undefined;
        if (mgr && typeof mgr.reconfigureMqttLink === 'function') {
          try {
            await mgr.reconfigureMqttLink(newCfg.mqttLink);
          } catch (err) {
            logger.warn(`Could not hot-swap MQTT link for source ${source.id}:`, err);
          }
        }
      }
    } else if (!wasEnabled && isNowEnabled && (source.type === 'mqtt_broker' || source.type === 'mqtt_bridge')) {
      // Newly enabled MQTT source — register and start the manager.
      if (!sourceManagerRegistry.getManager(source.id)) {
        try {
          const manager = buildMqttManagerForSource(source.id, source.name, source.type, source.config);
          await sourceManagerRegistry.addManager(manager);
        } catch (err) {
          logger.warn(`Could not start MQTT manager for source ${source.id}:`, err);
        }
      }
    } else if (
      wasEnabled && isNowEnabled && source.type === 'mqtt_bridge' && config !== undefined &&
      sameStoredConfig(existing.config, source.config)
    ) {
      // The edit form sends the whole config with every save, so a rename
      // arrives here with a config that changes nothing. Leave the running
      // bridge alone: a restart would drop a healthy upstream session, and it
      // would hand a bridge that stopped after rejected logins a fresh set of
      // attempts without anything having been fixed. To retry an unchanged
      // config, use POST /:id/connect.
      logger.debug(`MQTT bridge ${source.id} saved with an unchanged config; not restarting`);
    } else if (wasEnabled && isNowEnabled && (source.type === 'mqtt_broker' || source.type === 'mqtt_bridge') && config !== undefined) {
      // MQTT source config changed while enabled — full restart, since the
      // listener port / upstream URL / filter set are all baked in at start.
      // For a bridge the new manager is also what clears an auth stop: every
      // upstream client starts again with a fresh count of rejected logins.
      try {
        await sourceManagerRegistry.removeManager(source.id);
        const manager = buildMqttManagerForSource(source.id, source.name, source.type, source.config);
        await sourceManagerRegistry.addManager(manager);
      } catch (err) {
        logger.warn(`Could not restart MQTT manager for source ${source.id}:`, err);
      }

      // Config-change geo sweep (MQTT Geo-Ignore epic, Phase 3, WP3).
      // The bridge's own start() sweep above (buildMqttManagerForSource →
      // addManager) always runs with lift:false — it has no old bbox to diff
      // against. When the geo bbox itself changed, run an explicit LIFT+ADD
      // sweep here so nodes the new bbox no longer excludes reappear
      // immediately instead of waiting for their next POSITION packet.
      if (source.type === 'mqtt_bridge') {
        const oldGeo =
          (existing.config as { downlinkFilters?: MqttFilterConfig }).downlinkFilters?.geo ?? null;
        const newGeo =
          (source.config as { downlinkFilters?: MqttFilterConfig }).downlinkFilters?.geo ?? null;
        // Field-by-field comparison — immune to JSON key-order differences
        // between the stored config and the request body (a false "changed"
        // would only cost a no-op sweep, but there's no reason to pay it).
        const bboxField = (g: MqttFilterConfig['geo'] | null, k: 'minLat' | 'maxLat' | 'minLng' | 'maxLng') =>
          typeof g?.[k] === 'number' ? g[k] : null;
        const geoChanged = (['minLat', 'maxLat', 'minLng', 'maxLng'] as const).some(
          (k) => bboxField(oldGeo, k) !== bboxField(newGeo, k),
        );
        if (geoChanged) {
          const mgr = sourceManagerRegistry.getManager(source.id);
          const sink: GeoSweepStatsSink | undefined =
            mgr && 'recordGeoSweepStats' in mgr ? (mgr as unknown as GeoSweepStatsSink) : undefined;
          // Connect-independent DB convergence with lift:true — the ONLY path
          // allowed to lift geo-ignores (it alone knows the bbox changed). Bbox
          // removal/any change readmits geo-ignored nodes; still-outside ones
          // self-correct on their next POSITION via the realtime path. The
          // restarted manager's own start() sweep (lift:false) is an idempotent
          // add-pass repeat, serialized by the service's per-source guard.
          try {
            await mqttGeoSweepService.runSweep(source.id, newGeo ?? undefined, { lift: true, sink });
          } catch (err) {
            logger.warn(`Geo sweep after config change failed for source ${source.id}:`, err);
          }
        }
      }
    } else if (wasEnabled && isNowEnabled && source.type === 'meshcore' && newAutoConnect && config !== undefined) {
      // MeshCore source config changed while enabled and autoConnect on.
      //
      // Analyzer Observer (#4457 Phase 2, WP6): an edit that touches ONLY the
      // `observer` sub-block hot-swaps the publisher in place via
      // reconfigureObserver, mirroring the `vnChanged` branch above — the
      // companion device connection stays up. Any other change (or a change
      // that ALSO touches `observer`, or a comparison deepEqualIgnoring
      // cannot decide) takes the existing full restart: remove the old
      // manager and register a fresh one with the updated config. The
      // restart branch is the always-correct status quo; the hot-swap
      // branch is strictly an optimization on top of it.
      const oldCfg = (existing.config as Record<string, unknown>) || {};
      const newCfg = (source.config as Record<string, unknown>) || {};
      const oldObs = JSON.stringify(oldCfg.observer ?? null);
      const newObs = JSON.stringify(newCfg.observer ?? null);
      const observerChanged = oldObs !== newObs;
      const restOfConfigChanged = !deepEqualIgnoring(oldCfg, newCfg, ['observer']);

      if (observerChanged && !restOfConfigChanged) {
        // Hot-swap only the Analyzer Observer sub-feature.
        try {
          await sourceManagerRegistry.reconfigureObserver(
            source.id,
            newCfg.observer as Record<string, unknown> | undefined,
          );
        } catch (err) {
          logger.warn(`Could not hot-swap Analyzer Observer for source ${source.id}:`, err);
        }
      } else {
        try {
          const mcConfig = meshcoreConfigFromSource(source);
          if (mcConfig) {
            await sourceManagerRegistry.removeManager(source.id);
            await ensureMeshCoreManagerStarted(source, mcConfig);
          } else {
            logger.warn(`MeshCore source ${source.id} updated to incomplete config`);
          }
        } catch (err) {
          logger.warn(`Could not restart MeshCore manager for source ${source.id}:`, err);
        }
      }
    } else if (wasEnabled && isNowEnabled && source.type === 'reticulum' && newAutoConnect && config !== undefined) {
      // Reticulum source config changed while enabled and autoConnect on. No
      // observer-style hot-swap sub-feature exists in Phase 1a, so always do
      // a full restart: remove the old manager and create-or-connect a fresh
      // one with the updated config via the shared recipe.
      try {
        const rtConfig = reticulumConfigFromSource(source);
        if (rtConfig) {
          await sourceManagerRegistry.removeManager(source.id);
          await ensureReticulumManagerStarted(source, rtConfig);
        } else {
          logger.warn(`Reticulum source ${source.id} updated to incomplete config`);
        }
      } catch (err) {
        logger.warn(`Could not restart Reticulum manager for source ${source.id}:`, err);
      }
    }

    res.json(redactSourceForCaller(source, await resolveSourceConfigAudience(req)));
  } catch (error) {
    logger.error('Error updating source:', error);
    res.status(500).json({ error: 'Failed to update source' });
  }
});

// Delete source
router.delete('/:id', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const target = await databaseService.sources.getSource(req.params.id);
    if (target?.type === 'mqtt_broker') {
      // Detach dependent mqtt_bridge sources rather than blocking deletion
      // (issue #3134). Standalone bridges are valid: they ingest upstream
      // traffic and can still serve as proxy targets for a meshtastic_tcp
      // source's `mqttLink`.
      const all = await databaseService.sources.getAllSources();
      const dependents = all.filter(
        (s) => s.type === 'mqtt_bridge' && (s.config as any)?.brokerSourceId === req.params.id,
      );
      for (const dep of dependents) {
        const newCfg = { ...(dep.config as Record<string, unknown>) };
        delete newCfg.brokerSourceId;
        await databaseService.sources.updateSource(dep.id, { config: newCfg });
        if (dep.enabled) {
          try {
            await sourceManagerRegistry.removeManager(dep.id);
            const manager = buildMqttManagerForSource(dep.id, dep.name, dep.type as 'mqtt_bridge', newCfg);
            await sourceManagerRegistry.addManager(manager);
          } catch (err) {
            logger.warn(`Could not restart bridge ${dep.id} after detaching from deleted broker ${req.params.id}:`, err);
          }
        }
      }
    }

    // Stop the manager before deleting. All source types are in the unified
    // sourceManagerRegistry, and removeManager is a no-op when not registered.
    await sourceManagerRegistry.removeManager(req.params.id);

    const deleted = await databaseService.sources.deleteSource(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Source not found' });
    }

    // #4137: deleteSource only removes the `sources` row — it does not cascade
    // to `nodes` (or messages/telemetry/etc). Left behind, those orphaned node
    // rows keep contributing a stale hideFromMap (and other flags) to the
    // unified merge forever, with no UI path left to clean them up since the
    // owning source no longer exists. Best-effort: don't fail the delete
    // request if this cleanup has a problem.
    try {
      await databaseService.purgeAllNodesAsync(req.params.id);
    } catch (purgeError) {
      logger.warn(`Failed to purge nodes for deleted source ${req.params.id}:`, purgeError);
    }

    // #4412: deleteSource only removes the `sources` row. Every
    // `source:{id}:{key}` settings row would otherwise be orphaned forever with
    // no UI path left to reach it — and a namespace whose values could be
    // resurrected by a future source that reused the id. Best-effort, matching
    // the node purge above: a cleanup failure must not fail the delete.
    try {
      await databaseService.deleteSourceSettingsAsync(req.params.id);
    } catch (settingsError) {
      logger.warn(`Failed to purge settings for deleted source ${req.params.id}:`, settingsError);
    }

    // #5891: walkabout sessions, samples and receptions belong to the source.
    // Source delete removes them (purge nodes does not). Best-effort.
    try {
      await databaseService.coverageWalkabout.deleteForSource(req.params.id);
      walkaboutService.forgetSource(req.params.id);
    } catch (walkaboutError) {
      logger.warn(`Failed to purge walkabout data for deleted source ${req.params.id}:`, walkaboutError);
    }

    // #5891 P3: imported coverage rows survive the node purge above (imports are
    // user data); a deleted source has no retention sweep, so remove them here.
    try {
      await deleteCoverageImportsForSource(req.params.id);
    } catch (importError) {
      logger.warn(`Failed to purge coverage imports for deleted source ${req.params.id}:`, importError);
    }

    // #5245: a deleted source can no longer be the default Meshtastic source.
    // The registry already falls back to Automatic (its manager is gone);
    // clearing the stored id keeps Settings from showing a source that no
    // longer exists. Best-effort, like the purges around it.
    try {
      const configuredDefault = await readConfiguredDefaultMeshtasticSourceId(databaseService);
      if (configuredDefault === req.params.id) {
        await databaseService.settings.setSetting(DEFAULT_MESHTASTIC_SOURCE_SETTING, '');
        applyDefaultMeshtasticSource(sourceManagerRegistry, null);
      }
    } catch (defaultError) {
      logger.warn(`Failed to clear the default Meshtastic source for deleted source ${req.params.id}:`, defaultError);
    }

    // #5596: per-source secrets live in their own tables, keyed by source id,
    // and nothing removed them — a deleted source left its Analyzer Observer
    // signing key, its Observer broker passwords, and its PKI DM private key
    // behind for good. Deliberately NOT inside purgeAllNodesAsync: that helper
    // also backs the "purge nodes" action on a live source, which must not
    // throw away the source's keys. Each one is best-effort and independent,
    // so one failure neither fails the delete nor skips the others.
    const secretPurges: Array<[string, () => Promise<unknown>]> = [
      ['Analyzer Observer key', () => databaseService.meshcoreObserverKeys.deleteBySourceId(req.params.id)],
      ['Analyzer Observer credentials', () => databaseService.meshcoreObserverCredentials.deleteBySourceId(req.params.id)],
      ['PKI DM key', () => databaseService.sourcePkiKeys.deleteBySourceId(req.params.id)],
      // #4305: the MQTT-native send identity (sealed private key + send state).
      ['MQTT-native identity', async () => {
        await databaseService.mqttNativeIdentities.deleteBySourceId(req.params.id);
        forgetMqttNativeIdentity(req.params.id);
      }],
      // #6195: the auto-captured MeshCore Companion device identity key.
      ['MeshCore device key', () => databaseService.meshcoreSourcePkiKeys.deleteBySourceId(req.params.id)],
      // The source's channel slots hold their PSKs in the clear
      // (BACKUP_SECRET_TABLES). At most a few hundred rows per source.
      ['channel keys', async () => {
        const slots = await databaseService.channels.getAllChannels(req.params.id);
        for (const slot of slots) {
          await databaseService.channels.deleteChannel(slot.id, req.params.id);
        }
      }],
    ];
    for (const [label, purge] of secretPurges) {
      try {
        await purge();
      } catch (secretError) {
        logger.warn(`Failed to purge ${label} for deleted source ${req.params.id}:`, secretError);
      }
    }

    // #5691: Reliable PKI exchange state. Deliberately NOT inside
    // purgeAllNodesAsync either: purging a live source's nodes must not reset
    // the hourly priming timer that protects the mesh. Only deleting the
    // source itself removes it. Best-effort, like the purges above.
    try {
      await databaseService.pkiExchangeState.deleteBySourceId(req.params.id);
    } catch (pkiStateError) {
      logger.warn(`Failed to purge Reliable PKI state for deleted source ${req.params.id}:`, pkiStateError);
    }

    // #5686: local map markers belong to their source. Like the PKI state,
    // only deleting the source removes them; a node purge does not.
    try {
      await databaseService.mapMarkers.deleteBySourceId(req.params.id);
    } catch (markerError) {
      logger.warn(`Failed to purge map markers for deleted source ${req.params.id}:`, markerError);
    }

    // #5722: MeshCore per-hop trace SNR history is the source's own reception.
    try {
      await databaseService.meshcoreHopSnr.deleteBySourceId(req.params.id);
    } catch (hopSnrError) {
      logger.warn(`Failed to purge MeshCore hop SNR history for deleted source ${req.params.id}:`, hopSnrError);
    }

    // #6948: SNR history of the source's repeater neighbours.
    try {
      await databaseService.meshcoreNeighborSnr.deleteBySourceId(req.params.id);
    } catch (neighborSnrError) {
      logger.warn(`Failed to purge MeshCore neighbor SNR history for deleted source ${req.params.id}:`, neighborSnrError);
    }

    // #6800 Phase 2B: a lookup-only source's per-broker node keys.
    try {
      await databaseService.lookupOnlyNodeKeys.deleteBySourceId(req.params.id);
    } catch (keysError) {
      logger.warn(`Failed to purge lookup-only node keys for deleted source ${req.params.id}:`, keysError);
    }

    // #6276: the source's MeshCore trace attempt log.
    try {
      await databaseService.meshcoreTraceRuns.deleteBySourceId(req.params.id);
    } catch (traceRunsError) {
      logger.warn(`Failed to purge MeshCore trace runs for deleted source ${req.params.id}:`, traceRunsError);
    }

    // #6695: the source's MeshCore telemetry subscriptions.
    try {
      await databaseService.meshcoreTelemetrySubscriptions.deleteBySourceId(req.params.id);
    } catch (subsError) {
      logger.warn(`Failed to purge MeshCore telemetry subscriptions for deleted source ${req.params.id}:`, subsError);
    }

    // #6748: the source's Auto-Pathfinding miss counters.
    try {
      await databaseService.meshcorePathfindingState.deleteBySourceId(req.params.id);
    } catch (pfStateError) {
      logger.warn(`Failed to purge MeshCore pathfinding state for deleted source ${req.params.id}:`, pfStateError);
    }

    // The source's MeshCore path links (passive relay-path learning). Drop
    // anything still pending in memory first so a later flush can't re-add rows.
    try {
      meshcorePathLinkRecorder.discardSource(req.params.id);
      discardRouteEvidence(req.params.id);
      await databaseService.meshcorePathLinks.deleteBySourceId(req.params.id);
    } catch (pathLinksError) {
      logger.warn(`Failed to purge MeshCore path links for deleted source ${req.params.id}:`, pathLinksError);
    }

    // #6634: the source's MeshCore DM path-attempt log (path suggester learning).
    try {
      await databaseService.meshcoreDmPathAttempts.deleteBySourceId(req.params.id);
    } catch (dmPathError) {
      logger.warn(`Failed to purge MeshCore DM path attempts for deleted source ${req.params.id}:`, dmPathError);
    }

    // #6274: the source's MeshCore neighbour-watch ledger. Deleting the source
    // re-baselines for good; a node purge clears it through the repository.
    try {
      await databaseService.meshcore.deleteNeighborWatchForSource(req.params.id);
    } catch (neighborWatchError) {
      logger.warn(`Failed to purge MeshCore neighbour watch for deleted source ${req.params.id}:`, neighborWatchError);
    }

    // #6803: the source's path-hash collision seen-state. Cancel a pending
    // check first so it cannot re-baseline the deleted source.
    try {
      discardPathHashCollisionSource(req.params.id);
      await databaseService.meshcore.deletePathHashCollisionsForSource(req.params.id);
    } catch (collisionError) {
      logger.warn(`Failed to purge MeshCore path-hash collisions for deleted source ${req.params.id}:`, collisionError);
    }

    // #5862: node rename history is what this source heard.
    try {
      await databaseService.nodeNameHistory.deleteBySourceId(req.params.id);
    } catch (nameHistoryError) {
      logger.warn(`Failed to purge node name history for deleted source ${req.params.id}:`, nameHistoryError);
    }

    // #5892: MeshCore CLI command history was issued through this source.
    try {
      await databaseService.meshcoreCliHistory.deleteBySourceId(req.params.id);
    } catch (cliHistoryError) {
      logger.warn(`Failed to purge MeshCore CLI history for deleted source ${req.params.id}:`, cliHistoryError);
    }

    // #5785: remembered MeshCore remote-admin logins belong to the source.
    try {
      await databaseService.meshcoreAdminSessions.deleteBySourceId(req.params.id);
    } catch (adminSessionError) {
      logger.warn(`Failed to purge MeshCore admin sessions for deleted source ${req.params.id}:`, adminSessionError);
    }

    // Reticulum messages, destinations, interfaces, paths, hidden
    // conversations (#6741) and blocked destinations (#6743) belong to the source. Before, only the hidden
    // markers were removed, so a deleted Reticulum source left its whole LXMF
    // history behind. Best-effort, like the purges above.
    try {
      await databaseService.reticulum.deleteAllForSource(req.params.id);
      reticulumBlocklist.forget(req.params.id);
    } catch (reticulumError) {
      logger.warn(`Failed to purge Reticulum data for deleted source ${req.params.id}:`, reticulumError);
    }

    // NOTE: `mesh_beacon_offers` (#4723) is cleaned up inside
    // purgeAllNodesAsync above, alongside ATAK contacts (#3691) and Coverage
    // Report RF receptions (#5277) — all three are per-source received state.
    // Do not add a second call here.

    res.json({ success: true });
  } catch (error) {
    logger.error('Error deleting source:', error);
    res.status(500).json({ error: 'Failed to delete source' });
  }
});

// Get source status (connection state from registry)
//
// Includes a `nodeCount` field so the dashboard sidebar can show how many nodes
// each source has heard without having to fetch every source's full node list
// (the sidebar polls /status for every source on a 15s interval, but the
// expensive /nodes endpoint is only fetched for the *selected* source).
// `optionalAuth` (not requirePermission) so anonymous viewers see live
// connection state — same approach as /api/unified/sources-status. The
// sidebar badge is operational signal, not user-scoped data, and gating it
// caused anonymous users to see "Connecting"/"Idle" forever (issue #2883).
// Node counts remain permission-scoped: only included when the caller has
// `nodes:read` for this source, mirroring the unified endpoint.
/** Shape of `forwarding` on GET /:id/status (#5537). */
interface ForwardingStatus {
  enabled: boolean;
  ruleCount: number;
  activeRuleCount: number;
  /** Caller may flip the master switch (per-source `automation` write). */
  canWrite: boolean;
}

async function forwardingStatusFor(
  user: { id: number } | undefined,
  isAdmin: boolean,
  source: { id: string; type: string },
): Promise<ForwardingStatus | null> {
  // MQTT sources carry no forwarding rules.
  if (String(source.type).startsWith('mqtt')) return null;
  try {
    if (!isAdmin && !user) return null;
    // Rules first: most sources have none, and then no permission lookup is
    // needed on this 15-second poll. Nothing is returned before the check.
    const summary = await getForwardingSummary(source.id);
    if (summary.ruleCount === 0) return null;
    const canRead = isAdmin || (user
      ? await databaseService.checkPermissionAsync(user.id, 'automation', 'read', source.id)
      : false);
    if (!canRead) return null;
    const canWrite = isAdmin || (user
      ? await databaseService.checkPermissionAsync(user.id, 'automation', 'write', source.id)
      : false);
    return { ...summary, canWrite };
  } catch (error) {
    logger.debug(`[Sources] forwarding status for ${source.id} failed: ${(error as Error).message}`);
    return null;
  }
}

/**
 * True when this node is in MQTT client-proxy mode and nothing carries its
 * MQTT traffic (#5013) — the rule is isMqttProxyLinkMisconfigured, the same one
 * Device → MQTT applies to its form.
 *
 * The flag is device configuration, so it needs what GET /api/config/current
 * needs: `configuration` read on this source. Anyone else gets nothing.
 */
async function mqttProxyUnlinkedFor(
  user: { id: number } | undefined,
  isAdmin: boolean,
  source: { id: string; type: string },
  manager: ISourceManager | null | undefined,
): Promise<boolean> {
  if (source.type !== 'meshtastic_tcp' || !manager || !isMeshtasticManager(manager)) return false;
  try {
    if (!isAdmin && !user) return false;
    // Device state first: most nodes are not in proxy mode, and then this
    // 15-second poll needs no permission lookup and no source list. Nothing is
    // returned before the check.
    const proxy = manager.getMqttClientProxyState();
    if (!proxy?.mqttEnabled || !proxy.proxyToClientEnabled) return false;
    const canRead = isAdmin || (user
      ? await databaseService.checkPermissionAsync(user.id, 'configuration', 'read', source.id)
      : false);
    if (!canRead) return false;
    const sources = await databaseService.sources.getAllSources();
    return isMqttProxyLinkMisconfigured({ ...proxy, sourceId: source.id, sources });
  } catch (error) {
    logger.debug(`[Sources] MQTT proxy link check for ${source.id} failed: ${(error as Error).message}`);
    return false;
  }
}

/**
 * A status payload for a caller who may not see where the source connects to.
 *
 * Connection state and counters stay. What goes is anything that can name a
 * host: the free-text `lastError` (socket errors quote the address), the same
 * field on each per-gateway publisher, and the Observer brokers' URLs. The
 * shape is kept — fields are blanked, not dropped — so the UI reads the same
 * object either way.
 *
 * One `lastError` survives: that of a source or gateway that stopped itself
 * after rejected logins (`authStopped`) or repeated evictions (`evictionStopped`, #5893). The manager sets a fixed sentence
 * there, with no host in it, and the UI shows it as the reason (#5596, #5610).
 * A `meshcore_mqtt` source only ever sets that sentence.
 */
function withoutEndpointDetail(status: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...status };
  if (
    'lastError' in out &&
    out.sourceType !== 'meshcore_mqtt' &&
    out.authStopped !== true &&
    out.evictionStopped !== true
  ) {
    out.lastError = null;
  }
  if (out.publishers && typeof out.publishers === 'object') {
    out.publishers = Object.fromEntries(
      Object.entries(out.publishers as Record<string, Record<string, unknown>>).map(
        ([clientId, entry]) => [
          clientId,
          { ...entry, lastError: entry.authStopped || entry.evictionStopped ? entry.lastError : null },
        ],
      ),
    );
  }
  if (out.observer && typeof out.observer === 'object') {
    const observer = out.observer as Record<string, unknown>;
    out.observer = {
      ...observer,
      lastError: null,
      ...(Array.isArray(observer.brokers)
        ? {
            brokers: observer.brokers.map((b: Record<string, unknown>, i: number) => ({
              ...b,
              // The real key is the broker URL; the UI only needs it unique.
              key: `broker-${i}`,
              url: '',
              label: null,
              tokenAudience: null,
              lastError: null,
            })),
          }
        : {}),
    };
  }
  return out;
}

/**
 * Bridge status for a caller who may not read this source's nodes.
 *
 * A per-gateway publisher's id is a node id (`!<8-hex>`). Such a caller still
 * gets how many gateways there are, which are connected, and how many stopped
 * after rejected logins or (#5893) evictions — but not which nodes they are, and not the broker's
 * error text for each (it can name the broker host).
 */
function redactBridgeGatewayIds(status: Record<string, unknown>): Record<string, unknown> {
  const { authStoppedGateways: _ids, evictionStoppedGateways: _evictedIds, ...rest } = status;
  const publishers = rest.publishers;
  if (!publishers || typeof publishers !== 'object') return rest;
  const anonymous: Record<string, unknown> = {};
  // The labels follow the pool's insertion order. They are a count, not an
  // identity: nothing may rely on "gateway 2" meaning the same node twice.
  Object.values(publishers as Record<string, Record<string, unknown>>).forEach((entry, i) => {
    const label = `gateway ${i + 1}`;
    anonymous[label] = {
      ...entry,
      clientId: label,
      // A stopped gateway's lastError is the pool's fixed text
      // (GATEWAY_AUTH_STOPPED_MESSAGE), safe for anyone. Any other value is
      // the broker's or the socket's own words, so it is withheld. Do not
      // "simplify" this to always-null or always-passthrough.
      // GATEWAY_EVICTION_STOPPED_MESSAGE (#5893) is fixed text too.
      lastError: entry.authStopped || entry.evictionStopped ? entry.lastError : null,
    };
  });
  return { ...rest, publishers: anonymous };
}

router.get('/:id/status', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) {
      return res.status(404).json({ error: 'Source not found' });
    }
    const manager = sourceManagerRegistry.getManager(req.params.id);
    let status: any;
    if (manager) {
      if (isMeshCoreManager(manager)) {
        // Pass the live source name so the status reflects any renames without
        // requiring a manager restart.
        status = manager.getStatus(source.name);
      } else {
        status = manager.getStatus();
      }
    } else {
      status = {
        sourceId: source.id,
        sourceName: source.name,
        sourceType: source.type,
        connected: false,
      };
    }

    const user = (req as any).user;
    const isAdmin = user?.isAdmin ?? false;
    const canReadNodes = isAdmin || (user
      ? await databaseService.checkPermissionAsync(user.id, 'nodes', 'read', source.id)
      : false);

    // Message Forwarding summary for the sidebar FWD pill (#5537), riding on
    // this poll instead of one more request per source. Only for callers who
    // may read the source's forwarding (per-source `automation` read), and
    // only when the source has rules — otherwise the pill has nothing to show.
    const forwarding = await forwardingStatusFor(user, isAdmin, source);
    if (forwarding) status = { ...status, forwarding };

    // Client proxy with nothing to carry it (#5013), for the source card's
    // warning. Rides this poll rather than one config read per card.
    if (await mqttProxyUnlinkedFor(user, isAdmin, source, manager)) {
      status = { ...status, mqttProxyUnlinked: true };
    }

    // Free-text errors and the Observer broker list name the hosts a source
    // connects to. Only a caller who may see the endpoint gets them.
    if (!isAdmin && !(await mayViewSourceEndpoint(req))) {
      status = withoutEndpointDetail(status as Record<string, unknown>);
    }

    if (!canReadNodes && source.type === 'mqtt_bridge') {
      status = redactBridgeGatewayIds(status as Record<string, unknown>);
    }

    if (!canReadNodes) {
      // Analyzer Observer status (#4457 Phase 2, D-10) can leak the broker
      // hostname via lastError — strip it for anonymous / non-nodes:read
      // callers. Every other field on `status` is unaffected. See
      // MESHCORE_OBSERVER_PHASE2_SPEC.md §4.1 — this route intentionally
      // stays a bare `res.json(...)`, not the ok()/fail() envelope.
      const { observer: _observer, ...publicStatus } = status as Record<string, unknown>;
      return res.json(publicStatus);
    }

    // Cheap COUNT(*) queries — never throw on empty source.
    // `activeNodeCount` is the count of nodes heard in the last 2h, used by
    // the sidebar's node-activity badge (issue #2883). Kept parallel with
    // the total count so source status fans out in a single round-trip.
    // MeshCore contacts live in the per-source MeshCoreManager, not the
    // shared `nodes` table, so count from getAllNodes() instead.
    let nodeCount: number;
    let activeNodeCount: number;
    if (source.type === 'meshcore') {
      // MeshCore contacts live in the manager's in-memory store, not the shared
      // `nodes` table, so count from getAllNodes() on the narrowed manager.
      const mcManager = manager && isMeshCoreManager(manager) ? manager : undefined;
      if (mcManager) {
        const all = await mcManager.getAllNodes();
        nodeCount = all.length;
        const cutoffMs = Date.now() - 7_200_000;
        const localHasLastHeard = mcManager.getLocalNode()?.lastHeard != null;
        activeNodeCount = all.filter((n, i) => {
          // localNode (index 0 when present) has no lastHeard at creation but
          // is "active" while the manager is connected.
          if (i === 0 && mcManager.getLocalNode() && !localHasLastHeard) return true;
          return typeof n.lastHeard === 'number' && n.lastHeard >= cutoffMs;
        }).length;
      } else {
        nodeCount = 0;
        activeNodeCount = 0;
      }
    } else {
      // #6842: a lookup-only source hears only NodeInfo (about every 3 h), so
      // its active count uses a 24 h window. Every other source keeps the 2 h
      // default.
      const activeWindowSeconds = isLookupOnlySource(source) ? LOOKUP_ONLY_ACTIVE_WINDOW_HOURS * 3600 : undefined;
      [nodeCount, activeNodeCount] = await Promise.all([
        databaseService.nodes.getNodeCount(source.id).catch(() => 0),
        databaseService.nodes.getActiveNodeCount(source.id, activeWindowSeconds).catch(() => 0),
      ]);
      // The /:id/nodes endpoint injects the manager's local node into the
      // returned list whenever it isn't persisted for this source — most
      // visibly the MQTT broker's synthetic gateway node, which never lands
      // in the `nodes` table. getNodeCount() (a plain COUNT(*)) doesn't see
      // that injected node, so the sidebar badge would read one lower than
      // the node list the user sees when the source is selected. Worse, the
      // dashboard uses the live list length for the *selected* source but
      // this polled count for the rest, so the badge flickered (e.g. 11↔12)
      // purely on selection state (issue #3354). Mirror the injection here so
      // the count matches the list and stays stable regardless of selection.
      const localNodeInfo = manager?.getLocalNodeInfo?.();
      if (localNodeInfo?.nodeNum) {
        const inSource = await databaseService.nodes
          .getNode(localNodeInfo.nodeNum, source.id)
          .catch(() => null);
        if (!inSource) {
          nodeCount += 1;
          // /nodes synthesizes the injected local node with lastHeard=now, so
          // it counts as "active" whenever the source link is up.
          if (status?.connected) activeNodeCount += 1;
        }
      }
    }
    res.json({ ...status, nodeCount, activeNodeCount });
  } catch (error) {
    logger.error('Error fetching source status:', error);
    res.status(500).json({ error: 'Failed to fetch source status' });
  }
});

// ============ PER-SOURCE DATA ENDPOINTS ============
// These scope all queries to the given source, forming the backend for Phase 4 frontend.

// ---- PKI direct-message decryption (issue #3441) ----
// Per-source opt-in: when enabled, MeshMonitor stores the source's local-node
// X25519 private key (encrypted) and decrypts PKI DMs addressed to that node —
// including ones relayed still-encrypted via MQTT — so they surface in the
// unified view. Gated by per-source `configuration` permission.

// GET /api/sources/:id/pki-dm/status
router.get('/:id/pki-dm/status', requirePermission('configuration', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    const enabled = (await databaseService.settings.getSettingForSource(source.id, 'pkiDmDecryptionEnabled')) === 'true';
    const globallyEnabled = await isPkiDmDecryptionGloballyEnabled();
    const store = getSourcePkiKeyStore();
    const keyStored = await store.hasStored(source.id);
    res.json({ enabled, globallyEnabled, keyStored, canStore: store.capability.canStore, reason: store.capability.reason ?? null });
  } catch (error) {
    logger.error('[API] PKI DM status error:', error);
    res.status(500).json({ error: 'Failed to get PKI DM decryption status' });
  }
});

// POST /api/sources/:id/pki-dm  body: { enabled: boolean }
router.post('/:id/pki-dm', requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    if (source.type === 'meshcore') {
      return res.status(400).json({ error: 'PKI DM decryption applies to Meshtastic sources only' });
    }
    const enabled = req.body?.enabled === true;
    const store = getSourcePkiKeyStore();
    if (enabled && !(await isPkiDmDecryptionGloballyEnabled())) {
      return res.status(400).json({ error: 'PKI DM decryption is disabled globally — enable it in Settings first' });
    }
    if (enabled && !store.capability.canStore) {
      return res.status(400).json({ error: store.capability.reason || 'Cannot store PKI keys: SESSION_SECRET is not configured' });
    }
    await databaseService.settings.setSourceSetting(source.id, 'pkiDmDecryptionEnabled', enabled ? 'true' : 'false');
    if (enabled) {
      // Extract the key now if the source is connected; otherwise it happens on
      // the next configComplete.
      const mgr = sourceManagerRegistry.getManager(source.id);
      if (mgr instanceof MeshtasticManager) {
        await mgr.maybeExtractAndStorePkiKey();
      }
    } else {
      // Forget the stored key so decryption stops immediately.
      await store.clear(source.id);
    }
    const keyStored = await store.hasStored(source.id);
    res.json({ success: true, enabled, keyStored });
  } catch (error) {
    logger.error('[API] PKI DM toggle error:', error);
    res.status(500).json({ error: 'Failed to update PKI DM decryption' });
  }
});

// GET /api/sources/:id/nodes — all nodes for a source
// Uses nodes:read permission (not sources:read) so anonymous users with channel viewOnMap
// permissions can access node data for map display, filtered by their channel permissions.
router.get('/:id/nodes', requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });

    const user = (req as any).user ?? null;
    const withOverride = await buildSourceNodes(source, user);
    res.json(withOverride);
  } catch (error) {
    logger.error('Error fetching nodes for source:', error);
    res.status(500).json({ error: 'Failed to fetch nodes' });
  }
});

// GET /api/sources/:id/messages?limit=100&offset=0 — messages for a source
router.get('/:id/messages', requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });

    const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
    const offset = parseInt(req.query.offset as string) || 0;
    // Exclude traceroute responses from the per-source UI feed. The client
    // filters them out anyway (they render from the `traceroutes` table);
    // letting them occupy slots in the capped window evicts real DMs
    // (issue #2741).
    // #5156: an anonymous caller loses messages from/to consent-hidden nodes.
    const messages = dropMessagesNamingHiddenNodes(
      await databaseService.messages.getMessages(limit, offset, source.id, [PortNum.TRACEROUTE_APP]),
      await loadMqttConsentHiddenSet(req.user, [source.id]),
      source.id,
    );
    res.json(messages);
  } catch (error) {
    logger.error('Error fetching messages for source:', error);
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

// GET /api/sources/:id/messages/:messageId/events — delivery event timeline
// for one message (Delivery Diagnostics epic #4816, Phase 3). Protocol-neutral:
// the message_events table is keyed by (sourceId, messageId) regardless of
// protocol, so this one route serves both Meshtastic and MeshCore modals.
// Fetched only on modal open — does not touch list payloads.
router.get('/:id/messages/:messageId/events', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const events = await databaseService.messageEvents.getEventsForMessage(req.params.id, req.params.messageId);
    return ok(res, { events });
  } catch (error) {
    logger.error('Error fetching message events for source:', error);
    return fail(res, 500, 'MESSAGE_EVENTS_FETCH_FAILED', 'Failed to fetch message events');
  }
});

// GET /api/sources/:id/messages/:messageId/heard-by — Meshtastic Heard-By
// list for one message (Delivery Diagnostics epic #4816, Phase 4 WP3). Reads
// the persisted `meshtastic_heard_repeaters` rows (WP1/WP2 — re-floods of our
// own outgoing channel packet, overheard back) and resolves each relay byte
// (last byte of the relayer's nodeNum, inherently ambiguous) to every
// candidate node on this source whose `nodeNum & 0xFF` matches — mirrors the
// RelayNodeModal byte-match rule, computed server-side so the frontend stays
// dumb. Fetched only on modal open — does not touch list payloads.
router.get('/:id/messages/:messageId/heard-by', optionalAuth(), requirePermission('messages', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const sourceId = req.params.id;
    const [rows, nodes, hidden] = await Promise.all([
      databaseService.meshtasticHeardRepeaters.getHeardRepeatersForMessage(req.params.messageId, sourceId),
      databaseService.nodes.getAllNodes(sourceId),
      // #5156: an anonymous caller gets no consent-hidden node as a candidate.
      loadMqttConsentHiddenSet(req.user, [sourceId]),
    ]);

    const heardBy = rows.map((row) => {
      const candidates = nodes
        .filter((node) => relayByteOf(Number(node.nodeNum)) === row.relayByte)
        .filter((node) => !hidden.hides(sourceId, node.nodeNum))
        .map((node) => ({
          nodeNum: Number(node.nodeNum),
          longName: node.longName ?? undefined,
          shortName: node.shortName ?? undefined,
        }));
      return {
        relayByte: row.relayByte,
        relayByteHex: `0x${row.relayByte.toString(16).padStart(2, '0').toUpperCase()}`,
        snr: row.snr ?? null,
        heardAt: row.heardAt,
        candidates,
      };
    });

    return ok(res, { heardBy });
  } catch (error) {
    logger.error('Error fetching Meshtastic heard-by for source:', error);
    return fail(res, 500, 'MESHTASTIC_HEARD_BY_FETCH_FAILED', 'Failed to fetch Meshtastic heard-by data');
  }
});

// GET /api/sources/:id/channels — channels for a source
//
// MM-SEC-7: same root cause as MM-SEC-2 — `getAllChannels(sourceId)` returns
// the raw `psk` column for every slot, and the gate `messages:read` is
// unrelated to channel cryptographic material. Apply the MM-SEC-2 pattern:
// optionalAuth + per-row `channel_${id}:read` gate scoped to this source +
// `transformChannel` projection so the raw PSK never reaches the response.
router.get('/:id/channels', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });

    const user = (req as any).user ?? null;
    const projected = await buildSourceChannels(source, user);
    res.json(projected);
  } catch (error) {
    logger.error('Error fetching channels for source:', error);
    res.status(500).json({ error: 'Failed to fetch channels' });
  }
});

// GET /api/sources/:id/traceroutes?limit=50 — traceroutes for a source
router.get('/:id/traceroutes', requirePermission('traceroute', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });

    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const user = (req as any).user ?? null;
    const masked = await buildSourceTraceroutes(source, user, limit);
    res.json(masked);
  } catch (error) {
    logger.error('Error fetching traceroutes for source:', error);
    res.status(500).json({ error: 'Failed to fetch traceroutes' });
  }
});

// GET /api/sources/:id/neighbor-info — enriched neighbor info scoped to a source
router.get('/:id/neighbor-info', requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });

    const neighborUser = (req as any).user ?? null;
    const enrichedNeighborInfo = await buildSourceNeighborInfo(source, neighborUser);
    res.json(enrichedNeighborInfo);
  } catch (error) {
    logger.error('Error fetching neighbor info for source:', error);
    res.status(500).json({ error: 'Failed to fetch neighbor info' });
  }
});

// GET /api/sources/:id/dashboard — bundled read of a source's nodes,
// traceroutes, neighbor-info and channels in ONE response.
//
// The dashboard used to fire these as four separate GETs per source on every
// 15s poll (4×N requests for N sources), exhausting the API rate limiter on
// multi-source setups and hammering low-powered / heavily-utilized servers
// (#3735). Bundling collapses that to one request per source. optionalAuth +
// the per-dataset permission gating inside buildSourceDashboard mirror the
// individual endpoints' access rules (a dataset the caller can't read comes
// back as [] rather than 403-ing the whole bundle).
router.get('/:id/dashboard', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    const user = (req as any).user ?? null;
    // `ageWindow=settings`: same opt-in age cut as GET /api/unified/dashboard.
    const ageCut = req.query.ageWindow === 'settings'
      ? { window: await resolveDashboardAgeWindow(), keep: localNodeNums() }
      : null;
    const payload = await buildSourceDashboard(source, user, {
      nodePrefilter: ageCut ? await dashboardNodePrefilter([source.id], ageCut.window, ageCut.keep) : undefined,
    });
    if (ageCut) {
      applyDashboardAgeWindow([payload], ageCut.window, ageCut.keep);
    }
    res.json(payload);
  } catch (error) {
    logger.error('Error fetching dashboard data for source:', error);
    res.status(500).json({ error: 'Failed to fetch dashboard data' });
  }
});

// POST /api/sources/:id/connect — manually start the manager for a source.
// Used when autoConnect is disabled (issue #2773) so a user can bring the
// source online on demand without changing persisted config.
router.post('/:id/connect', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    if (!source.enabled) {
      return res.status(409).json({ error: 'Source is disabled; enable it first' });
    }
    if (
      source.type !== 'meshtastic_tcp' &&
      source.type !== 'meshcore' &&
      source.type !== 'reticulum' &&
      source.type !== 'meshcore_mqtt' &&
      source.type !== 'meshcore_mqtt_broker' &&
      source.type !== 'mqtt_bridge'
    ) {
      return fail(
        res,
        400,
        'CONNECT_NOT_SUPPORTED',
        'Manual connect is only supported for meshtastic_tcp, meshcore, meshcore_mqtt, meshcore_mqtt_broker, mqtt_bridge, and reticulum sources',
      );
    }
    if (source.type === 'mqtt_bridge') {
      // Reconnecting by hand is one of the two ways to clear an auth stop (the
      // other is saving a changed config). Only the upstream clients that
      // stopped after rejected logins are rebuilt; a connected or still-
      // retrying client is left alone, so a repeated click cannot churn a
      // healthy session or add login attempts.
      const existingMgr = sourceManagerRegistry.getManager(source.id);
      if (existingMgr && isMqttBridgeManager(existingMgr)) {
        if (!existingMgr.hasAuthStop()) {
          return res.json({ success: true, alreadyRunning: true });
        }
        const restarted = await existingMgr.reconnectAuthStopped();
        return res.json({ success: true, restarted });
      }
      if (existingMgr) {
        return res.json({ success: true, alreadyRunning: true });
      }
      const bridge = buildMqttManagerForSource(source.id, source.name, 'mqtt_bridge', source.config);
      await sourceManagerRegistry.addManager(bridge);
      return res.json({ success: true });
    }
    if (source.type === 'meshcore_mqtt_broker') {
      // Embedded MeshCore MQTT broker (#6197): a listening broker is left alone.
      const existingMgr = sourceManagerRegistry.getManager(source.id);
      if (existingMgr && isMeshCoreMqttBrokerManager(existingMgr) && existingMgr.isConnected()) {
        return res.json({ success: true, alreadyRunning: true });
      }
      if (!(await restartMeshCoreMqttBrokerManager(source))) {
        return fail(res, 400, 'INCOMPLETE_CONFIG', 'MeshCore MQTT broker source has an unusable config');
      }
      return res.json({ success: true });
    }
    if (source.type === 'meshcore_mqtt') {
      // MeshCore MQTT ingest (#5596). Reconnecting by hand is one of the two
      // ways to clear an auth stop (the other is saving the config). A source
      // that is already connected is left alone, so a repeated click cannot
      // churn a healthy broker session.
      const existingMgr = sourceManagerRegistry.getManager(source.id);
      if (existingMgr && isMeshCoreMqttManager(existingMgr) && existingMgr.isConnected()) {
        return res.json({ success: true, alreadyRunning: true });
      }
      if (!(await restartMeshCoreMqttManager(source))) {
        return fail(res, 400, 'INCOMPLETE_CONFIG', 'MeshCore MQTT source has incomplete config');
      }
      return res.json({ success: true });
    }
    if (source.type === 'meshcore') {
      const existingMgr = sourceManagerRegistry.getManager(source.id);
      const existingMc = existingMgr && isMeshCoreManager(existingMgr) ? existingMgr : undefined;
      if (existingMc?.isConnected()) {
        return res.json({ success: true, alreadyRunning: true });
      }
      const mcConfig = meshcoreConfigFromSource(source);
      if (!mcConfig) {
        return res.status(400).json({ error: 'MeshCore source has incomplete config' });
      }
      if (!existingMc) {
        // No manager yet — create and register (addManager calls start() → connect).
        const mc = new MeshCoreManager(source.id, source.name);
        mc.configure(mcConfig);
        await sourceManagerRegistry.addManager(mc);
      } else {
        // Manager exists but is disconnected — reconnect with fresh config.
        await existingMc.connect(mcConfig);
      }
      return res.json({ success: true });
    }
    if (source.type === 'reticulum') {
      const existingMgr = sourceManagerRegistry.getManager(source.id);
      const existingRt = existingMgr && isReticulumManager(existingMgr) ? existingMgr : undefined;
      if (existingRt?.isConnected()) {
        return res.json({ success: true, alreadyRunning: true });
      }
      const rtConfig = reticulumConfigFromSource(source);
      if (!rtConfig) {
        return res.status(400).json({ error: 'Reticulum source has incomplete config' });
      }
      // Shared create-or-reconnect recipe (build spec §3.5): creates+registers
      // when no manager exists, reconnects in place when disconnected, no-ops
      // when already connected.
      await ensureReticulumManagerStarted(source, rtConfig);
      return res.json({ success: true });
    }
    if (sourceManagerRegistry.getManager(source.id)) {
      return res.json({ success: true, alreadyRunning: true });
    }
    const cfg = source.config as any;
    const manager = new MeshtasticManager(source.id, {
      host: cfg.host,
      port: cfg.port,
      heartbeatIntervalSeconds: cfg.heartbeatIntervalSeconds,
      virtualNode: cfg.virtualNode,
      mqttLink: cfg.mqttLink,
      passiveMode: cfg.passiveMode === true,
      passiveResyncStaleMs: typeof cfg.passiveResyncStaleMs === 'number' ? cfg.passiveResyncStaleMs : null,
    });
    await applySchedulerSettings(manager, source.id);
    await sourceManagerRegistry.addManager(manager);
    res.json({ success: true });
  } catch (err) {
    logger.error('Error connecting source:', err);
    res.status(500).json({ error: 'Failed to connect source' });
  }
});

// POST /api/sources/:id/disconnect — manually stop the manager without disabling
// the source. Paired with /connect for autoConnect=false workflows.
router.post('/:id/disconnect', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    if (source.type === 'meshcore') {
      const existingMgr = sourceManagerRegistry.getManager(source.id);
      const existingMc = existingMgr && isMeshCoreManager(existingMgr) ? existingMgr : undefined;
      if (!existingMc?.isConnected()) {
        return res.json({ success: true, alreadyStopped: true });
      }
      // Tear down the device link but KEEP the manager registered. Removing it
      // from the registry leaves the source unaddressable: every /meshcore/*
      // route is behind a guard that 404s ("No MeshCore manager for source")
      // when the manager is absent, so the page's status/read polling errors
      // out and the source can't be driven again without a restart. A plain
      // disconnect() stops the link, VN server, heartbeat and schedulers while
      // leaving the manager in place for a clean reconnect via /connect.
      await existingMc.disconnect();
      return res.json({ success: true });
    }
    if (source.type === 'reticulum') {
      // Unlike MeshCore's keep-registered semantics, a Reticulum source is
      // REMOVED from the registry on disconnect (build spec §3.6/§7 risk 2):
      // read routes (`/reticulum/*`) serve from the DB and tolerate an absent
      // manager, so there is no "unaddressable source" concern here.
      const existingRtMgr = sourceManagerRegistry.getManager(source.id);
      if (!existingRtMgr) {
        return res.json({ success: true, alreadyStopped: true });
      }
      // The user chose this, so a connected bridge alerts at once (no grace).
      // Edits, autoConnect off and shutdown go through removeManager alone: silent.
      if (isReticulumManager(existingRtMgr)) {
        await existingRtMgr.disconnect({ userInitiated: true });
      }
      await sourceManagerRegistry.removeManager(source.id);
      return res.json({ success: true });
    }
    if (!sourceManagerRegistry.getManager(source.id)) {
      return res.json({ success: true, alreadyStopped: true });
    }
    await sourceManagerRegistry.removeManager(source.id);
    res.json({ success: true });
  } catch (err) {
    logger.error('Error disconnecting source:', err);
    res.status(500).json({ error: 'Failed to disconnect source' });
  }
});

// POST /api/sources/:id/resync — operator-initiated full config refresh
// (#3122 follow-up). Forces a single want_config_id even when Passive Mode
// would otherwise skip it for cache-freshness. Returns the manual-resync
// state (inFlight + cooldownExpiresAt) so the UI button renders correctly.
//
// Status codes:
//   200 — resync started, inFlight=true, cooldownExpiresAt populated
//   404 — source not found
//   400 — source type doesn't support resync (only meshtastic_tcp)
//   409 — another resync is in flight OR cooldown still active OR not connected
//
// Errors carry the same JSON shape as a success so the UI can keep its
// disabled/cooldown timer state in sync with the server's reality without
// special-casing the response shape.
router.post('/:id/resync', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    if (source.type !== 'meshtastic_tcp') {
      return res.status(400).json({ error: 'Manual resync is only supported on meshtastic_tcp sources' });
    }
    const mgr = sourceManagerRegistry.getManager(source.id) as MeshtasticManager | undefined;
    if (!mgr || typeof mgr.requestManualResync !== 'function') {
      return res.status(409).json({ error: 'Source manager is not running', reason: 'not-connected' });
    }
    const result = await mgr.requestManualResync();
    const status = result.started ? 200 : 409;
    return res.status(status).json(result);
  } catch (err) {
    logger.error('Error triggering manual resync:', err);
    res.status(500).json({ error: 'Failed to trigger manual resync' });
  }
});

// GET /api/sources/:id/resync — query the current manual-resync state
// (inFlight + cooldownExpiresAt). Used by the UI to poll while a resync
// is running so the button enables/disables in real time.
router.get('/:id/resync', requirePermission('sources', 'read'), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    if (source.type !== 'meshtastic_tcp') {
      return res.json({ inFlight: false, cooldownExpiresAt: 0 });
    }
    const mgr = sourceManagerRegistry.getManager(source.id) as MeshtasticManager | undefined;
    if (!mgr || typeof mgr.getManualResyncState !== 'function') {
      return res.json({ inFlight: false, cooldownExpiresAt: 0 });
    }
    res.json(mgr.getManualResyncState());
  } catch (err) {
    logger.error('Error fetching manual resync state:', err);
    res.status(500).json({ error: 'Failed to fetch manual resync state' });
  }
});

// POST /api/sources/:id/prune-outside-roi — surgical cleanup of node rows
// whose last-known position is outside the bridge's geo bbox. Only valid for
// mqtt_bridge sources that have downlinkFilters.geo configured. Forward-only
// ingestion is already gated by MqttPacketFilter.postFilterPosition, so this
// endpoint exists to clean up rows that were ingested *before* the current
// bbox was set (or with a wider previous bbox).
//
// The bridge republishes downlink packets into its parent mqtt_broker source,
// so the same out-of-ROI nodes typically exist under both sourceIds. Prune
// the broker too — otherwise users see the "cleaned" nodes reappear the
// moment they switch the sidebar to the broker.
router.post('/:id/prune-outside-roi', requirePermission('sources', 'write'), async (req: Request, res: Response) => {
  try {
    const source = await databaseService.sources.getSource(req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });
    if (source.type !== 'mqtt_bridge') {
      return res.status(400).json({ error: 'Prune outside ROI is only supported on mqtt_bridge sources' });
    }
    const bridgeConfig = source.config as any;
    const geo = bridgeConfig?.downlinkFilters?.geo;
    const bounds = {
      minLat: typeof geo?.minLat === 'number' ? geo.minLat : undefined,
      maxLat: typeof geo?.maxLat === 'number' ? geo.maxLat : undefined,
      minLng: typeof geo?.minLng === 'number' ? geo.minLng : undefined,
      maxLng: typeof geo?.maxLng === 'number' ? geo.maxLng : undefined,
    };
    if (
      bounds.minLat === undefined &&
      bounds.maxLat === undefined &&
      bounds.minLng === undefined &&
      bounds.maxLng === undefined
    ) {
      return res.status(400).json({ error: 'This bridge has no geo bounding box configured' });
    }
    const bridgeCount = await databaseService.pruneNodesOutsideBboxAsync(source.id, bounds);
    logger.info(`Pruned ${bridgeCount} node(s) outside ROI for source ${source.id} (${source.name})`);

    let brokerCount = 0;
    let prunedBrokerSourceId: string | null = null;
    const brokerSourceId = typeof bridgeConfig?.brokerSourceId === 'string' ? bridgeConfig.brokerSourceId : null;
    if (brokerSourceId && brokerSourceId !== source.id) {
      const broker = await databaseService.sources.getSource(brokerSourceId);
      if (broker && broker.type === 'mqtt_broker') {
        brokerCount = await databaseService.pruneNodesOutsideBboxAsync(broker.id, bounds);
        prunedBrokerSourceId = broker.id;
        logger.info(`Pruned ${brokerCount} node(s) outside ROI for parent broker ${broker.id} (${broker.name})`);
      } else if (!broker) {
        logger.warn(`Bridge ${source.id} references missing brokerSourceId=${brokerSourceId}; skipping parent prune`);
      }
    }

    res.json({
      success: true,
      count: bridgeCount + brokerCount,
      sourceId: source.id,
      bridgeCount,
      brokerCount,
      brokerSourceId: prunedBrokerSourceId,
    });
  } catch (err) {
    logger.error('Error pruning nodes outside ROI:', err);
    res.status(500).json({ error: 'Failed to prune nodes' });
  }
});

// Waypoints sub-router. Each handler runs `requirePermission('waypoints', …)`
// scoped to the path's `:id` parameter.
router.use('/:id/waypoints', waypointRoutes);
router.use('/:id/nodes/:nodeNum/flight-match', aircraftFlightMatchRoutes);
router.use('/:id/nodes/:nodeNum/pki-exchange', pkiExchangeStateRoutes);
// #5686: local map markers (planning notes; never transmitted).
router.use('/:id/markers', mapMarkerRoutes);
router.use('/:id/observer', observerRoutes);
router.use('/:id/meshcore-broker', meshcoreBrokerRoutes);

export default router;
