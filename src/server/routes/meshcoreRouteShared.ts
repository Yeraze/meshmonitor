/**
 * MeshCore API Routes — shared plumbing
 *
 * Cross-cutting helpers, validation, and the router-level guard used by
 * every MeshCore route sub-router (device/contacts/config/messaging/
 * admin/automation/packets). Extracted verbatim from the former
 * monolithic `meshcoreRoutes.ts` (epic #3962 Task 4.3) so each sub-router
 * can import exactly the symbols it needs.
 *
 * Authentication:
 * - Read-only endpoints use optionalAuth() (status, nodes, contacts, messages)
 * - Write operations require authentication (connect, disconnect, send, config)
 */

import { Request, Response, NextFunction } from 'express';
import {
  MeshCoreManager,
  type MeshCoreLoginOptions,
  type MeshCoreLoginRetryOutcome,
} from '../meshcoreManager.js';
import { MESHCORE_LOGIN_MAX_ATTEMPTS } from '../constants/meshcoreLogin.js';
import { getMeshCoreLoginProgressRegistry, isValidLoginRequestId } from '../services/meshcoreLoginProgress.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { isMeshCoreManager, isMeshCoreMqttManager, isAnyMeshCoreManager } from '../sourceManagerTypes.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { redactCliCommand } from '../utils/meshcoreCliRedact.js';
import { fail } from '../utils/apiResponse.js';
import { SOURCE_NOT_CONNECTED_CODE } from '../../utils/sourceNotConnected.js';
import { TX_DISABLED_CODE, isTxDisabledError } from '../errors/txDisabledError.js';
import { MESHCORE_RECEIVE_ONLY_MESSAGE } from '../constants/meshcoreTx.js';
import {
  MESHCORE_MAX_MESSAGE_BYTES_DM,
} from '../constants/meshcoreMessageLimits.js';
import { CONTACT_NOT_ON_DEVICE_MESSAGE } from '../meshcoreDeviceContactErrors.js';
import type { ManualMeshTxRef } from '../services/meshcoreManualTxQueue.js';
import { MESH_TX_FLOOR_MS } from '../services/meshcoreNeighboursPaging.js';

/**
 * Resolve the manager for a request. Mounted only under
 * `/api/sources/:id/meshcore/*`, so `req.params.id` is always present —
 * the legacy un-nested mount and its registry fallback were removed in
 * slice 3 along with the global `meshcore` permission resource.
 *
 * Presence + existence of the manager is enforced by the router-level
 * guard below, so the assertion here is safe.
 */
export function managerFor(_req: Request, res: Response): MeshCoreManager {
  // Return the manager cached in res.locals by the router-level guard.
  // This eliminates the TOCTOU window of a second getManager() call after the
  // guard has already verified existence + type.
  return res.locals.meshcoreManager as MeshCoreManager;
}

/**
 * Router-level guard: every request must carry an `:id` and that source
 * must have a registered manager. This lets every handler call
 * `managerFor` without null-checking at each call-site.
 */
/** 404 SOURCE_NOT_CONNECTED: no manager is registered for this source (#4173 N5). */
function notConnected(res: Response, sourceId: string) {
  return fail(res, 404, SOURCE_NOT_CONNECTED_CODE, `No MeshCore manager for source ${sourceId}`);
}

export function meshcoreRouteGuard(req: Request, res: Response, next: NextFunction) {
  const sourceId = (req.params as { id?: string }).id;
  if (!sourceId) {
    return res.status(404).json({
      success: false,
      error: 'MeshCore routes must be mounted under /api/sources/:id/meshcore',
    });
  }
  const _guardMgr = sourceManagerRegistry.getManager(sourceId);
  if (!_guardMgr) {
    // No running manager: the source is not connected (enabled with
    // autoConnect off, or never started). The client shows a "not connected"
    // empty state off the code (#4173 review N5). Same 404 and message as
    // before; this guard runs ahead of the permission checks, so it does not
    // look the source up to tell "not connected" from "no such source".
    return notConnected(res, sourceId);
  }
  if (!isMeshCoreManager(_guardMgr)) {
    // A `meshcore_mqtt` source (#5040) IS MeshCore, but has no device — it
    // ingests from an analyzer broker. `isMeshCoreManager` excludes it by
    // construction, which is what we want for this whole router (it is all
    // device lifecycle, local-node status and advert). Say so specifically
    // rather than claiming no MeshCore manager exists, which would send an
    // operator hunting for a registration bug that isn't there.
    const isMqttIngest = isMeshCoreMqttManager(_guardMgr);
    return res.status(404).json({
      success: false,
      error: isMqttIngest
        ? `Source ${sourceId} is a MeshCore MQTT ingest source and has no device — these routes require a Companion or Repeater`
        : `No MeshCore manager for source ${sourceId}`,
    });
  }
  // Cache the narrowed manager so managerFor() can avoid a second registry lookup.
  res.locals.meshcoreManager = _guardMgr as MeshCoreManager;
  next();
}

/**
 * Router-level guard for MeshCore **data** routes — accepts a device-backed
 * source AND a `meshcore_mqtt` ingest source (#5096).
 *
 * The device guard below refuses ingest sources on purpose, because everything
 * it protects is device surface. That was over-applied: the barrel mounted the
 * packet routes behind it too, and packets are DATA, not device surface — an
 * ingest source has a `meshcore_packet_log` full of them. The result was a
 * packet monitor built for ingest sources in #5040 Phase 2b that no request
 * could ever reach, including an `isMeshCoreIngestSource()` helper inside the
 * packet routes that could never execute.
 *
 * Mount this BEFORE `meshcoreRouteGuard`, with the data routers between them.
 * Everything mounted after the device guard stays device-only.
 *
 * Deliberately does NOT populate `res.locals.meshcoreManager`: that field is
 * typed as the device manager and `managerFor()` asserts it. A data route must
 * not reach for a device manager, so it gets `meshcoreAnyManager` instead.
 */
export function anyMeshCoreRouteGuard(req: Request, res: Response, next: NextFunction) {
  const sourceId = (req.params as { id?: string }).id;
  if (!sourceId) {
    return res.status(404).json({
      success: false,
      error: 'MeshCore routes must be mounted under /api/sources/:id/meshcore',
    });
  }
  const mgr = sourceManagerRegistry.getManager(sourceId);
  if (!mgr) return notConnected(res, sourceId);
  if (!isAnyMeshCoreManager(mgr)) {
    return res.status(404).json({
      success: false,
      error: `No MeshCore manager for source ${sourceId}`,
    });
  }
  res.locals.meshcoreAnyManager = mgr;
  next();
}

const TX_GATE = Symbol.for('meshmonitor.meshcoreTxGate');

/** True when `handler` was built by `requireMeshcoreTx()`: the route transmits.
 *  Read by the route guard test, which requires every such route to sit
 *  behind `requireAuth()`. */
export function isMeshcoreTxGate(handler: unknown): boolean {
  return (handler as { [TX_GATE]?: boolean } | null | undefined)?.[TX_GATE] === true;
}

/**
 * Router middleware: reject a request on a receive-only MeshCore source with
 * 409 TX_DISABLED (#4547). MUST be placed AFTER requirePermission(...) so a
 * 403 still wins over a 409 for an unauthorized caller, and after
 * meshcoreRouteGuard so res.locals.meshcoreManager is populated.
 *
 * Fails CLOSED: if `res.locals.meshcoreManager` is missing — meaning
 * meshcoreRouteGuard was skipped, or ran against a source whose manager
 * vanished between the guard and here — this cannot verify the source is
 * safe to transmit on, so it refuses the request rather than letting it
 * through. Mirrors meshcoreRouteGuard's own "no manager for source" 404
 * shape so callers see one consistent error for an unresolvable manager.
 */
export function requireMeshcoreTx() {
  const middleware = (req: Request, res: Response, next: NextFunction) => {
    const mgr = res.locals.meshcoreManager as MeshCoreManager | undefined;
    if (!mgr) {
      const sourceId = (req.params as { id?: string }).id;
      return res.status(404).json({
        success: false,
        error: `No MeshCore manager for source ${sourceId}`,
      });
    }
    if (mgr.isReceiveOnly()) {
      return fail(res, 409, TX_DISABLED_CODE, MESHCORE_RECEIVE_ONLY_MESSAGE);
    }
    next();
  };
  (middleware as unknown as { [TX_GATE]: boolean })[TX_GATE] = true;
  return middleware;
}

/**
 * Inline guard for handlers that transmit only on some inputs (e.g. POST /cli
 * with the `advert` verb). Returns true when it has already sent the 409.
 */
export function rejectIfReceiveOnly(req: Request, res: Response): boolean {
  if (managerFor(req, res).isReceiveOnly()) {
    fail(res, 409, TX_DISABLED_CODE, MESHCORE_RECEIVE_ONLY_MESSAGE);
    return true;
  }
  return false;
}

/**
 * Catch-block mapping: converts a TxDisabledError raised mid-request (the
 * flag flipped between the pre-check and the send) into 409 instead of 500.
 * Returns true when it has already sent the response.
 */
export function failIfTxDisabled(res: Response, error: unknown): boolean {
  if (isTxDisabledError(error)) {
    fail(res, 409, TX_DISABLED_CODE, MESHCORE_RECEIVE_ONLY_MESSAGE);
    return true;
  }
  return false;
}

/** The caller's user id: session login or API token (both set `req.user`). */
export function requestUserId(req: Request): number | null {
  const id = (req.user as { id?: unknown } | undefined)?.id ?? req.session?.userId;
  return typeof id === 'number' ? id : null;
}

/** Queue owner key for a request: one slot per user (session and API token alike). */
export function manualTxOwnerKey(req: Request): string {
  return `user:${requestUserId(req) ?? 'anonymous'}`;
}

/** How a manual mesh-TX slot request ended (#6493). */
export type ManualSlotOutcome =
  | { kind: 'granted'; grantedAt: number; waitedSecs: number }
  | { kind: 'superseded'; by: ManualMeshTxRef }
  | { kind: 'aborted' }
  | { kind: 'unavailable'; receiveOnly: boolean }
  | { kind: 'invalid_request_id' }
  | { kind: 'timeout' | 'full' | 'rate_limited'; retryAfterSecs: number };

/**
 * Take the next mesh-TX slot for a manual action (#6493).
 *
 * `wait: true` queues behind other manual requests and answers once the
 * 60 s floor allows a send; `wait: false` claims at once or answers
 * `rate_limited`. A grant ALREADY stamps the floor, so the caller must not
 * call `recordMeshTx` again. Nothing is claimed after the client went away
 * (response closed or socket timed out), so no path sends for a dropped
 * request. The client may pass `requestId` in the body to read its queue
 * position from GET `/tx-queue/:requestId`.
 */
export async function awaitManualMeshTxSlot(
  req: Request,
  res: Response,
  manager: MeshCoreManager,
  opts: { action: string; publicKey?: string; wait: boolean },
): Promise<ManualSlotOutcome> {
  const rawId = (req.body as { requestId?: unknown } | undefined)?.requestId;
  if (rawId !== undefined && rawId !== null && !isValidLoginRequestId(rawId)) {
    return { kind: 'invalid_request_id' };
  }
  const requestId = typeof rawId === 'string' ? rawId : undefined;

  const ac = new AbortController();
  const abort = () => ac.abort();
  res.on('close', () => {
    if (!res.writableFinished) abort();
  });
  res.on('timeout', abort);

  const canSend = () =>
    !ac.signal.aborted && !res.headersSent && manager.isConnected() && !manager.isReceiveOnly();

  if (!opts.wait) {
    if (!canSend()) return ac.signal.aborted || res.headersSent ? { kind: 'aborted' } : { kind: 'unavailable', receiveOnly: manager.isReceiveOnly() };
    if (manager.tryClaimMeshTxSlot()) return { kind: 'granted', grantedAt: Date.now(), waitedSecs: 0 };
    const last = manager.getLastMeshTxAt();
    const left = last > 0 ? MESH_TX_FLOOR_MS - (Date.now() - last) : 0;
    return { kind: 'rate_limited', retryAfterSecs: Math.max(1, Math.ceil(left / 1000)) };
  }

  const r = await manager.waitForManualMeshTxSlot({
    ownerKey: manualTxOwnerKey(req),
    requestId,
    action: opts.action,
    publicKey: opts.publicKey,
    signal: ac.signal,
    beforeClaim: canSend,
  });
  if (r.kind === 'granted') {
    return { kind: 'granted', grantedAt: r.grantedAt, waitedSecs: Math.round(r.waitedMs / 1000) };
  }
  if (r.kind === 'aborted') {
    logger.debug(`[API] Manual mesh TX request ${opts.action} aborted before a slot (client gone)`);
  }
  if (r.kind === 'unavailable') return { kind: 'unavailable', receiveOnly: manager.isReceiveOnly() };
  return r;
}

/**
 * Answer a non-granted slot outcome. Returns true when it sent a response
 * (false for `granted` and for `aborted`, where the client is gone and there
 * is nobody to answer). `v1` adds the v1 field names and status codes.
 */
export function respondManualSlotFailure(
  res: Response,
  outcome: ManualSlotOutcome,
  opts: { v1?: boolean } = {},
): boolean {
  switch (outcome.kind) {
    case 'granted':
    case 'aborted':
      return false;
    case 'invalid_request_id':
      fail(res, 400, 'INVALID_REQUEST_ID', 'requestId must be 8-64 characters of A-Z, a-z, 0-9, _ or -');
      return true;
    case 'superseded':
      fail(res, 409, 'MESH_TX_SUPERSEDED', 'Replaced by your newer request', {
        supersededBy: { action: outcome.by.action, publicKey: outcome.by.publicKey ?? null },
      });
      return true;
    case 'unavailable': {
      if (outcome.receiveOnly) {
        fail(res, 409, TX_DISABLED_CODE, MESHCORE_RECEIVE_ONLY_MESSAGE);
      } else if (opts.v1) {
        fail(res, 503, SOURCE_NOT_CONNECTED_CODE, 'MeshCore source is not connected');
      } else {
        fail(res, 409, SOURCE_NOT_CONNECTED_CODE, 'MeshCore source is not connected');
      }
      return true;
    }
    default: {
      const secs = outcome.retryAfterSecs;
      const code =
        outcome.kind === 'timeout' ? 'MESH_TX_QUEUE_TIMEOUT'
          : outcome.kind === 'full' ? 'MESH_TX_QUEUE_FULL'
            : 'RATE_LIMITED';
      res.set('Retry-After', String(secs));
      fail(res, 429, code, `Too soon since last mesh transmission; retry in ${secs}s`, {
        retryAfterSecs: secs,
        retryAfterSeconds: secs,
        ...(opts.v1 ? { retryAfter: secs } : {}),
      });
      return true;
    }
  }
}

/** Machine code for "the radio doesn't hold this contact" (#5349). */
export const CONTACT_NOT_ON_DEVICE_CODE = 'CONTACT_NOT_ON_DEVICE';

/**
 * 409 CONTACT_NOT_ON_DEVICE: the companion resolves login / status / CLI
 * targets from its own contact table and does not hold this one, so nothing
 * was (or could be) sent (#5349).
 */
export function failContactNotOnDevice(res: Response): void {
  fail(res, 409, CONTACT_NOT_ON_DEVICE_CODE, CONTACT_NOT_ON_DEVICE_MESSAGE);
}

/**
 * Input Validation Constants
 */
export const VALIDATION = {
  /** MeshCore public keys are 64-character hex strings (32 bytes) */
  PUBLIC_KEY_LENGTH: 64,
  /**
   * DM byte limit (UTF-8 bytes, not chars). A channel limit depends on the
   * source's node name: use `meshcoreMessageByteCap` (#6303).
   */
  MAX_MESSAGE_BYTES_DM: MESHCORE_MAX_MESSAGE_BYTES_DM,
  /** Legacy fallback — keep for safety ceiling in shared validation path */
  MAX_MESSAGE_LENGTH: MESHCORE_MAX_MESSAGE_BYTES_DM,
  /** Maximum device name length */
  MAX_NAME_LENGTH: 32,
  /** Maximum message history limit */
  MAX_MESSAGE_LIMIT: 1000,
  /** Maximum pagination offset for message history (mirrors the Meshtastic
   *  /api/messages/channel offset cap) */
  MAX_MESSAGE_OFFSET: 50000,
  /** Radio frequency range (MHz) */
  FREQ_MIN: 137.0,
  FREQ_MAX: 1020.0,
  /** Bandwidth values (kHz) */
  VALID_BANDWIDTHS: [7.8, 10.4, 15.6, 20.8, 31.25, 41.7, 62.5, 125, 250, 500],
  /** Spreading factor range */
  SF_MIN: 5,
  SF_MAX: 12,
  /** Coding rate range (represents 4/5 through 4/8) */
  CR_MIN: 5,
  CR_MAX: 8,
  /** Valid baud rates */
  VALID_BAUD_RATES: [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600],
  /** TCP port range */
  PORT_MIN: 1,
  PORT_MAX: 65535,
} as const;

/**
 * Destructive MeshCore CLI commands. Requests targeting any matching
 * command must carry `confirm: true` in the body or the /admin/cli route
 * rejects with DANGER_CONFIRM_REQUIRED. Keep in sync with the matching
 * pattern in CliConsoleBody.tsx so the client knows which commands to
 * route through its typed-name confirmation modal.
 *
 * The trailing `(?!\.)` excludes danger words used as the prefix of a
 * dotted config key (e.g. `get reboot.interval`, `set clkreboot.retries 3`)
 * — those are read/write config-path operations, not the standalone verb.
 * `set prv.key <hex>` replaces the radio's identity (#6255); `get prv.key` is a read.
 * `start ota` works over remote admin and opens update mode (#4943): an open,
 * unauthenticated "MeshCore-OTA" WiFi AP with a firmware upload page on
 * ESP32, BLE DFU on nRF52. The node keeps meshing; until it reboots, anyone
 * in WiFi/BLE range can flash it.
 */
export const DANGER_COMMAND_PATTERN = /\b(reboot|erase|clkreboot|factory|poweroff|shutdown)\b(?!\.)|\bset\s+prv\.key\b|\bstart\s+ota\b/i;

/**
 * CLI verbs that only a site admin may run (#6649). The power-off,
 * factory-reset and private-key import/export routes are admin-only, so
 * neither the `configuration:write` local console (/cli) nor the
 * `remote_admin:write` remote console (/admin/cli) may reach the same actions,
 * with or without `confirm`. `reboot` / `clkreboot` stay open to writers (the
 * `/config/reboot` route is `configuration:write` too); they still need
 * `confirm` through DANGER_COMMAND_PATTERN.
 *   - `erase` wipes the device filesystem (same effect class as factory reset).
 *   - `get prv.key` prints the private key (export is admin-only).
 *   - `start ota` opens an unauthenticated update mode (see above).
 */
export const ADMIN_ONLY_CLI_PATTERN = /\b(erase|factory|poweroff|shutdown)\b(?!\.)|\b(?:get|set)\s+prv\.key\b|\bstart\s+ota\b/i;

/**
 * True when `command` holds a control character (CR, LF, NUL, …). The serial
 * CLI is line-based, so an embedded newline sends several commands in one
 * request, and every per-verb check here only sees the first (#6649).
 */
export function hasCliControlChars(command: string): boolean {
  for (let i = 0; i < command.length; i++) {
    const code = command.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Resolve the effective CLI reply-timeout (ms) for a MeshCore console command
 * (issue #4027).
 *
 * Priority:
 *  1. An explicit, in-range `timeoutMs` from the request body — a per-call
 *     override (1ms..60s), unchanged from the original behavior.
 *  2. The global `meshcoreCliTimeoutSeconds` setting, clamped to 1..60s, so an
 *     operator with a directly-reachable repeater can shorten the default wait
 *     and re-fire a command sooner instead of being blocked the full 15s.
 *  3. `undefined` — the manager then applies its built-in 15s default. Returning
 *     `undefined` (rather than a hard 15000) keeps the "no setting" path byte-for-
 *     byte identical to the pre-#4027 behavior.
 */
export async function resolveCliTimeoutMs(timeoutMs?: number): Promise<number | undefined> {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 60_000) {
    return timeoutMs;
  }
  const raw = await databaseService.settings.getSetting('meshcoreCliTimeoutSeconds');
  const seconds = raw == null ? NaN : parseInt(raw, 10);
  if (Number.isFinite(seconds) && seconds >= 1 && seconds <= 60) {
    return seconds * 1000;
  }
  return undefined;
}

/**
 * Validation helper functions
 */
// Moved to a leaf module so the WebSocket gate can strip positions without
// importing the route layer.
export { stripPositions } from '../utils/meshcorePositions.js';

// Moved to a leaf util (WP1 of #6263) so the v1 API and metrics share it.
export { maskContactPositionsForViewOnMap } from '../utils/meshcoreViewOnMapMask.js';

export function isValidPublicKey(key: string | undefined): boolean {
  if (!key || typeof key !== 'string') return false;
  return /^[0-9a-fA-F]{64}$/.test(key);
}

/**
 * Fire-and-forget audit log helper for MeshCore admin / CLI routes.
 *
 * Matches the project's existing auditLogAsync usage: userId may be null
 * for anonymous, `action` is a verb naming the operation, `resource` is
 * one of the permission resources, and `details` is a JSON-serialized
 * object with whatever's relevant.
 *
 * **NEVER pass a password (or any decrypted credential) in `details`.**
 * The login routes call this only after stripping `password`,
 * `rememberPassword`, and the decrypted plaintext from the body.
 *
 * Errors from the audit write itself are swallowed — losing a single
 * audit row is preferable to failing the request the user cares about.
 */
export function auditMeshcoreEvent(
  req: Request,
  action: string,
  resource: 'remote_admin' | 'configuration' | 'messages' | 'automation' | 'settings',
  details: Record<string, unknown>,
): void {
  // API-token callers have no session; fall back to the authenticated user.
  const userId = req.session?.userId ?? (req as Request & { user?: { id?: number } }).user?.id ?? null;
  const ip = req.ip || req.socket?.remoteAddress || null;
  // #5892: a CLI line can carry a password or key (`password <new>`,
  // `set guest.password ...`, `set prv.key ...`). Never store it in clear.
  const safeDetails = typeof details.command === 'string'
    ? { ...details, command: redactCliCommand(details.command) }
    : details;
  databaseService
    .auditLogAsync(userId, action, resource, JSON.stringify(safeDetails), ip)
    .catch((err) => logger.error('[API] audit write failed:', err));
}

/**
 * Enhance a raw `neighbors` CLI reply with resolved node names.
 * Replaces each `{8-char-prefix}:{secs}:{snr*4}` line with a
 * human-readable version showing the contact name, SNR in dB,
 * and last-heard time.
 */
export function enhanceNeighborsReply(reply: string, manager: ReturnType<typeof managerFor>): string {
  const trimmed = reply.trim();
  if (!trimmed || trimmed === '-none-' || /not supported/i.test(trimmed)) return reply;

  const lines = trimmed.split('\n');
  const enhanced: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(':');
    if (parts.length < 3) { enhanced.push(line); continue; }

    const prefix = parts[0].toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(prefix)) { enhanced.push(line); continue; }

    const secs = parseInt(parts[1], 10);
    const snrRaw = parseInt(parts[2], 10);
    if (Number.isNaN(secs) || Number.isNaN(snrRaw)) { enhanced.push(line); continue; }

    const contact = manager.resolveContactByPrefix(prefix);
    const name = contact?.advName ?? contact?.name ?? prefix;
    const snrDb = (snrRaw / 4).toFixed(1);
    const ago = secs < 60 ? `${secs}s` : secs < 3600 ? `${Math.floor(secs / 60)}m` : `${Math.floor(secs / 3600)}h${Math.floor((secs % 3600) / 60)}m`;
    enhanced.push(`${name}  SNR: ${snrDb} dB  heard: ${ago} ago`);
  }
  return enhanced.join('\n');
}

/**
 * Parse a comma-separated hex chain into a flat Uint8Array of hop bytes.
 *
 * Each token is exactly `hashBytes` bytes wide (`hashBytes * 2` hex chars):
 * "a3,7f,02" for the default 1-byte width, "a3f2,7f01" for 2-byte, etc.
 * Empty string parses to a zero-length array (zero-hop direct path).
 * Returns null on any malformed/wrong-width token so the route can 400.
 */
export function parseHexPathChain(input: string, hashBytes: 1 | 2 | 3 = 1): Uint8Array | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return new Uint8Array(0);
  const parts = trimmed.split(',');
  const out = new Uint8Array(parts.length * hashBytes);
  const tokenRe = new RegExp(`^[0-9a-fA-F]{${hashBytes * 2}}$`);
  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i].trim();
    if (!tokenRe.test(tok)) return null;
    for (let j = 0; j < hashBytes; j++) {
      const n = parseInt(tok.slice(j * 2, j * 2 + 2), 16);
      if (!Number.isFinite(n) || n < 0 || n > 0xff) return null;
      out[i * hashBytes + j] = n;
    }
  }
  return out;
}

export function isValidMessage(text: string | undefined, maxBytes?: number): { valid: boolean; error?: string } {
  if (!text || typeof text !== 'string') {
    return { valid: false, error: 'Message text required' };
  }
  const limit = maxBytes ?? VALIDATION.MAX_MESSAGE_LENGTH;
  const byteLen = Buffer.byteLength(text, 'utf8');
  if (byteLen > limit) {
    return { valid: false, error: `Message exceeds maximum size of ${limit} bytes (${byteLen} bytes encoded)` };
  }
  return { valid: true };
}

export function isValidName(name: string | undefined): { valid: boolean; error?: string } {
  if (!name || typeof name !== 'string') {
    return { valid: false, error: 'Name required' };
  }
  if (name.length > VALIDATION.MAX_NAME_LENGTH) {
    return { valid: false, error: `Name exceeds maximum length of ${VALIDATION.MAX_NAME_LENGTH} characters` };
  }
  if (name.trim().length === 0) {
    return { valid: false, error: 'Name cannot be empty or whitespace only' };
  }
  return { valid: true };
}

export function isValidRadioParams(freq: number, bw: number, sf: number, cr: number): { valid: boolean; error?: string } {
  if (freq < VALIDATION.FREQ_MIN || freq > VALIDATION.FREQ_MAX) {
    return { valid: false, error: `Frequency must be between ${VALIDATION.FREQ_MIN} and ${VALIDATION.FREQ_MAX} MHz` };
  }
  if (!(VALIDATION.VALID_BANDWIDTHS as readonly number[]).includes(bw)) {
    return { valid: false, error: `Bandwidth must be one of: ${VALIDATION.VALID_BANDWIDTHS.join(', ')} kHz` };
  }
  if (sf < VALIDATION.SF_MIN || sf > VALIDATION.SF_MAX || !Number.isInteger(sf)) {
    return { valid: false, error: `Spreading factor must be an integer between ${VALIDATION.SF_MIN} and ${VALIDATION.SF_MAX}` };
  }
  if (cr < VALIDATION.CR_MIN || cr > VALIDATION.CR_MAX || !Number.isInteger(cr)) {
    return { valid: false, error: `Coding rate must be an integer between ${VALIDATION.CR_MIN} and ${VALIDATION.CR_MAX}` };
  }
  return { valid: true };
}

export function isValidConnectionParams(params: {
  connectionType?: string;
  tcpPort?: number;
  baudRate?: number;
}): { valid: boolean; error?: string } {
  const { connectionType, tcpPort, baudRate } = params;

  if (connectionType && !['serial', 'tcp'].includes(connectionType)) {
    return { valid: false, error: 'Connection type must be "serial" or "tcp"' };
  }
  if (tcpPort !== undefined) {
    if (!Number.isInteger(tcpPort) || tcpPort < VALIDATION.PORT_MIN || tcpPort > VALIDATION.PORT_MAX) {
      return { valid: false, error: `TCP port must be between ${VALIDATION.PORT_MIN} and ${VALIDATION.PORT_MAX}` };
    }
  }
  if (baudRate !== undefined && !(VALIDATION.VALID_BAUD_RATES as readonly number[]).includes(baudRate)) {
    return { valid: false, error: `Baud rate must be one of: ${VALIDATION.VALID_BAUD_RATES.join(', ')}` };
  }
  return { valid: true };
}

/**
 * Per-channel permission support for MeshCore channels (#4491 follow-up).
 *
 * MeshCore's channel routes originally gated on the global `messages`
 * resource, while the channel *list* (`/api/channels/all`) gates on
 * `channel_${idx}` like Meshtastic does. Granting a user "Public: Read" on a
 * MeshCore source therefore made the channel appear with no messages in it —
 * the list check passed and the message check did not.
 *
 * These helpers let the message routes honour `channel_${idx}` the way
 * Meshtastic's `/api/messages/channel/:channel` does.
 */

/** The highest channel slot that has its own `channel_N` resource. */
export const MESHCORE_CHANNEL_RESOURCE_MAX = 7;

/**
 * RBAC resource for a channel slot, or null when the index has none.
 * Only slots 0-7 exist as resources; MeshCore can carry higher indices, and
 * those stay on the `messages` resource because there is nothing finer to
 * check them against.
 */
export function channelResourceFor(idx: number): import('../../types/permission.js').ResourceType | null {
  return Number.isInteger(idx) && idx >= 0 && idx <= MESHCORE_CHANNEL_RESOURCE_MAX
    ? (`channel_${idx}` as import('../../types/permission.js').ResourceType)
    : null;
}

/**
 * True when `userId` may read/write MeshCore channel `idx` on `sourceId`.
 *
 * The check is deliberately a UNION of the per-channel resource and the legacy
 * `messages` resource. Requiring `channel_${idx}` alone would be the tidier
 * model, but it would silently revoke access from every existing install where
 * a user has `messages` and no per-channel grant. Additive means the reported
 * bug is fixed without anyone losing access they have today.
 */
export async function canAccessMeshcoreChannel(
  userId: number,
  idx: number,
  action: 'read' | 'write',
  sourceId?: string,
): Promise<boolean> {
  const resource = channelResourceFor(idx);
  if (resource && await databaseService.checkPermissionAsync(userId, resource, action, sourceId)) {
    return true;
  }
  return databaseService.checkPermissionAsync(userId, 'messages', action, sourceId);
}

const CHANNEL_GATE = Symbol.for('meshmonitor.meshcoreChannelGate');

/** The action a `requireMeshcoreChannelAccess()` middleware checks, or
 *  undefined for any other handler. Read by the route guard test. */
export function getMeshcoreChannelGate(handler: unknown): 'read' | 'write' | undefined {
  return (handler as { [CHANNEL_GATE]?: 'read' | 'write' } | null | undefined)?.[CHANNEL_GATE];
}

/**
 * Gate a `/messages/channel/:idx` route on that channel's permission.
 *
 * Must be mounted AFTER `optionalAuth()` (reads) or `requireAuth()` (writes) —
 * both attach `req.user`, with `optionalAuth` falling back to the anonymous
 * user, which is the case this whole helper exists to make work.
 */
export function requireMeshcoreChannelAccess(action: 'read' | 'write') {
  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    const idx = parseInt(req.params.idx, 10);
    if (!Number.isInteger(idx) || idx < 0) {
      return res.status(400).json({ success: false, error: 'idx must be a non-negative integer' });
    }

    const user = (req as Request & { user?: { id: number; isAdmin?: boolean } }).user;
    if (!user) {
      return res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
    }
    if (user.isAdmin) return next();

    const sourceId = typeof req.params.id === 'string' && req.params.id.length > 0
      ? req.params.id
      : undefined;

    if (await canAccessMeshcoreChannel(user.id, idx, action, sourceId)) {
      return next();
    }

    return res.status(403).json({
      error: 'Insufficient permissions',
      code: 'FORBIDDEN',
      // Name the per-channel resource when one exists — that is the grant the
      // operator actually needs to make, and reporting `messages` here is what
      // made this confusing to debug in the first place.
      required: { resource: channelResourceFor(idx) ?? 'messages', action },
    });
  };
  (middleware as unknown as { [CHANNEL_GATE]: 'read' | 'write' })[CHANNEL_GATE] = action;
  return middleware;
}

/**
 * Tracking for one interactive login (#5400). `opts` goes straight to
 * `loginToNodeWithRetry` / `loginToRoomWithOutcome`; `finish` records the
 * final outcome for the progress endpoint and must run once on every path.
 */
export interface TrackedLogin {
  opts: MeshCoreLoginOptions;
  finish: (outcome: MeshCoreLoginRetryOutcome) => void;
}

/**
 * Start progress tracking for a login POST that carries a client-chosen
 * `requestId` (#5400). Without one the login runs untracked, exactly as
 * before, so API clients need no change. Returns null after answering 400
 * (malformed id) or 409 (id in use, or too many live logins).
 */
export function startTrackedLogin(req: Request, res: Response): TrackedLogin | null {
  const requestId = (req.body as { requestId?: unknown } | undefined)?.requestId;
  if (requestId === undefined || requestId === null) {
    return { opts: {}, finish: () => {} };
  }
  if (!isValidLoginRequestId(requestId)) {
    fail(res, 400, 'INVALID_REQUEST_ID', 'requestId must be 8-64 characters of A-Z, a-z, 0-9, _ or -');
    return null;
  }
  const userId = req.session?.userId;
  if (typeof userId !== 'number') {
    // requireAuth() already passed, so this is a token request with no
    // session to bind progress to. Run it untracked rather than refuse it.
    return { opts: {}, finish: () => {} };
  }
  const registry = getMeshCoreLoginProgressRegistry();
  if (registry.has(requestId)) {
    fail(res, 409, 'LOGIN_REQUEST_ID_IN_USE', 'A login with this requestId is already tracked');
    return null;
  }
  const handle = registry.start(requestId, userId, req.params.id!, MESHCORE_LOGIN_MAX_ATTEMPTS);
  if (!handle) {
    fail(res, 409, 'TOO_MANY_LOGINS', 'Too many logins in progress; try again shortly');
    return null;
  }
  return { opts: { signal: handle.signal, onProgress: handle.onProgress }, finish: handle.finish };
}

/** Answer a login the user cancelled (#5400). Not a failure: nothing to fix. */
export function respondLoginCancelled(res: Response): Response {
  return fail(res, 409, 'LOGIN_CANCELLED', 'Login cancelled', { cancelled: true });
}
