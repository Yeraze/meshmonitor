/**
 * MeshCore API Routes — admin group
 *
 * Remote-admin login (+ saved-credential variants), remote/local CLI (the
 * danger-guard enforcement points), credentials capability/forget, and
 * remote node status. Extracted verbatim from the former monolithic
 * `meshcoreRoutes.ts` (epic #3962 Task 4.3).
 *
 * Governed by docs/internal/dev-notes/MESHCORE_REMOTE_ADMIN.md — the
 * danger-guard checks in /admin/cli and /cli are the two enforcement
 * points for DANGER_COMMAND_PATTERN and must stay verbatim.
 */

import { Router, Request, Response } from 'express';
import { logger } from '../../utils/logger.js';
import databaseService from '../../services/database.js';
import { requireAuth, requirePermission } from '../auth/authMiddleware.js';
import { meshcoreDeviceLimiter } from '../middleware/rateLimiters.js';
import { getMeshCoreCredentialStore } from '../services/meshcoreCredentialStore.js';
import {
  managerFor,
  isValidPublicKey,
  auditMeshcoreEvent,
  enhanceNeighborsReply,
  DANGER_COMMAND_PATTERN,
  ADMIN_ONLY_CLI_PATTERN,
  hasCliControlChars,
  resolveCliTimeoutMs,
  requireMeshcoreTx,
  rejectIfReceiveOnly,
  failIfTxDisabled,
  failContactNotOnDevice,
  startTrackedLogin,
  respondLoginCancelled,
} from './meshcoreRouteShared.js';
import type { MeshCoreLoginRetryOutcome } from '../meshcoreManager.js';
import { getMeshCoreLoginProgressRegistry, isValidLoginRequestId } from '../services/meshcoreLoginProgress.js';
import { ok, fail } from '../utils/apiResponse.js';
import { firmwareUpdateService } from '../services/firmwareUpdateService.js';
import {
  latestMeshCoreRelease,
  meshcoreChannel,
  meshcoreFirmwareReleases,
  type MeshCoreFirmwareRole,
} from '../services/meshcoreFirmwareReleases.js';
import { MeshCoreContactNotOnDeviceError } from '../meshcoreDeviceContactErrors.js';
import { isTransmittingLocalCliVerb } from '../constants/meshcoreTx.js';
import { extendRequestTimeout } from '../middleware/requestTimeout.js';
import { recordMeshcoreCliHistory, cliRequester, cliErrorOutcome } from '../services/meshcoreCliHistoryService.js';
import type { MeshCoreManager } from '../meshcoreManager.js';
import { isMeshcoreNonAdminRole, meshcoreLoginRole } from '../../utils/meshcoreLoginRole.js';

/** Contact name for a history row; best effort, never throws. */
function contactNameOf(manager: MeshCoreManager | undefined, publicKey: string): string | null {
  try {
    const contact = manager?.getContact(publicKey);
    return contact?.advName ?? contact?.name ?? null;
  } catch {
    return null;
  }
}

/** Local node name for a history row; best effort, never throws. */
function localNameOf(manager: MeshCoreManager | undefined): string | null {
  try {
    return manager?.getLocalNode()?.name ?? null;
  } catch {
    return null;
  }
}

// Radio round trips on these routes legitimately run past the 30s default
// socket timeout; extend it per-route so the caller gets the real result
// instead of a dropped-socket 504.
/** Remote login retry: multiple attempts over RF, each up to ~35s. */
const LOGIN_TIMEOUT_MS = 120_000;
/** Remote CLI command: up to a 60s configurable reply-timeout (resolveCliTimeoutMs). */
const REMOTE_CLI_TIMEOUT_MS = 75_000;
/** Local serial CLI command: same 60s configurable reply-timeout ceiling. */
const LOCAL_CLI_TIMEOUT_MS = 75_000;

const router = Router({ mergeParams: true });

/**
 * POST /api/meshcore/admin/login
 * Log into a remote node for admin access.
 *
 * Body: { publicKey: string, password: string, rememberPassword?: boolean, requestId?: string }
 *   - `password` may be empty for guest login.
 *   - `requestId` (optional, client-chosen) enables live progress via
 *     GET /admin/login-progress/:requestId and cancel via POST
 *     /admin/login-cancel (#5400).
 *   - `rememberPassword: true` persists the password (AES-256-GCM, see
 *     MeshCoreCredentialStore). Rejected with 400 when SESSION_SECRET was
 *     auto-generated — check GET /admin/credentials-capability first.
 *
 * The response carries `role` ('admin' | 'read_only' | 'read_write' |
 * 'guest') when the node's reply holds the ACL byte (#6682).
 *
 * Retries up to MESHCORE_LOGIN_MAX_ATTEMPTS times, but only when nothing came
 * back; a refusal or a contact missing from the radio stops at once (#5400).
 * A cancelled login answers 409 LOGIN_CANCELLED and saves nothing.
 *
 * Gated on `remote_admin:write` per-source. (Pre-4.7 versions used
 * `configuration:write`; remote_admin was split out so operators can grant
 * one without the other.)
 */
router.post('/admin/login', extendRequestTimeout(LOGIN_TIMEOUT_MS), meshcoreDeviceLimiter, requireAuth(), requirePermission('remote_admin', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { publicKey, password, rememberPassword } = req.body as {
      publicKey?: string;
      password?: string;
      rememberPassword?: boolean;
    };

    if (typeof publicKey !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ success: false, error: 'publicKey and password (string) required; password may be empty for guest login' });
    }

    if (!isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
    }

    const sourceId = req.params.id!;
    const store = getMeshCoreCredentialStore();

    if (rememberPassword && !store.capability.canRemember) {
      return res.status(400).json({
        success: false,
        error: 'Saving credentials is disabled',
        reason: store.capability.reason,
        code: 'CREDENTIAL_PERSISTENCE_DISABLED',
      });
    }

    const tracked = startTrackedLogin(req, res);
    if (!tracked) return;
    const manager = managerFor(req, res);
    let finalOutcome: MeshCoreLoginRetryOutcome = 'no_reply';
    let loginResult;
    try {
      loginResult = await manager.loginToNodeWithRetry(publicKey, password, tracked.opts);
      finalOutcome = loginResult.outcome;
    } finally {
      tracked.finish(finalOutcome);
    }
    const { result: success, outcome, attempts } = loginResult;
    // The role the node granted (#6682): admin, or less (guest, the 1.19
    // read-only password, a room's read-write). Absent on legacy firmware.
    const role = meshcoreLoginRole(success);
    const roleField = role ? { role } : {};
    // Remember the session so the console can resume it later (#5785); a
    // refusal means any remembered one is no good either.
    if (success) await manager.recordAdminSession(publicKey, success, { guest: password === '' });
    else if (outcome === 'rejected') await manager.clearAdminSession(publicKey);
    if (outcome === 'cancelled') {
      auditMeshcoreEvent(req, 'meshcore_remote_login_cancelled', 'remote_admin', { sourceId, publicKey, attempts });
      return respondLoginCancelled(res);
    }
    if (!success) {
      auditMeshcoreEvent(req, 'meshcore_remote_login_failed', 'remote_admin', {
        sourceId,
        publicKey,
        reason: outcome,
        attempts,
      });
      if (outcome === 'not_on_device') return failContactNotOnDevice(res);
      return res.status(401).json({ success: false, error: 'Login failed', reason: outcome, attempts });
    }

    if (rememberPassword) {
      try {
        await store.store(sourceId, publicKey, password);
      } catch (err) {
        logger.warn('[API] Login succeeded but credential persistence failed:', err);
        auditMeshcoreEvent(req, 'meshcore_remote_login', 'remote_admin', {
          sourceId,
          publicKey,
          persisted: false,
          persistenceError: err instanceof Error ? err.message : String(err),
        });
        return res.json({
          success: true,
          message: 'Login successful, but saving the password failed',
          persisted: false,
          ...roleField,
        });
      }
      auditMeshcoreEvent(req, 'meshcore_remote_login', 'remote_admin', {
        sourceId,
        publicKey,
        persisted: true,
        role,
      });
      return res.json({ success: true, message: 'Login successful', persisted: true, ...roleField });
    }

    auditMeshcoreEvent(req, 'meshcore_remote_login', 'remote_admin', {
      sourceId,
      publicKey,
      persisted: false,
      role,
    });
    res.json({ success: true, message: 'Login successful', persisted: false, ...roleField });
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Error logging in:', error);
    res.status(500).json({ success: false, error: 'Login error' });
  }
});

/**
 * POST /api/meshcore/admin/cli
 * Send a CLI command to a remote MeshCore node and await its single-packet
 * reply. Body: { publicKey: string, command: string, timeoutMs?: number }.
 *
 * Returns 504 on timeout (no reply within the window — may indicate stale
 * path, ACL eviction, or the remote being offline). Returns 502 when the
 * underlying bridge rejected the send. Verbs in `ADMIN_ONLY_CLI_PATTERN`
 * also need a site admin, and a command holding a control character is
 * refused (#6649).
 */
router.post('/admin/cli', extendRequestTimeout(REMOTE_CLI_TIMEOUT_MS), meshcoreDeviceLimiter, requireAuth(), requirePermission('remote_admin', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { publicKey, command, timeoutMs, confirm } = req.body as {
      publicKey?: string;
      command?: string;
      timeoutMs?: number;
      confirm?: boolean;
    };

    if (typeof publicKey !== 'string' || !isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
    }
    if (typeof command !== 'string' || command.trim().length === 0) {
      return res.status(400).json({ success: false, error: 'command must be a non-empty string' });
    }
    if (command.length > 230) {
      // LoRa packet MTU ceiling — anything larger will be truncated by the
      // firmware. Reject up front so the user gets a clear error.
      return res.status(400).json({ success: false, error: 'command too long (max 230 bytes)' });
    }
    // One command per request, like the local console (#6649).
    if (hasCliControlChars(command)) {
      return fail(res, 400, 'CLI_COMMAND_INVALID', 'command must not contain control characters (one command per request)');
    }
    // The node runs CLI text only from an admin and drops the rest with no
    // reply (#6682). When our last login to it granted less (guest, or the
    // 1.19 read-only password), say so now instead of sending a command that
    // can only time out.
    const loginRole = (res.locals.meshcoreManager as MeshCoreManager | undefined)?.getLoginRole?.(publicKey) ?? null;
    if (isMeshcoreNonAdminRole(loginRole)) {
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'remote',
        targetPublicKey: publicKey,
        targetName: contactNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined, publicKey),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'blocked',
        error: 'REMOTE_SESSION_NOT_ADMIN',
      });
      return fail(res, 403, 'REMOTE_SESSION_NOT_ADMIN',
        'This node granted a non-admin login and ignores CLI commands from it. Log in again with the admin password.',
        { role: loginRole });
    }
    // Power-off, factory reset, erase, private-key import/export and OTA are
    // admin-only on the local console and its dedicated routes; the remote
    // console must not reach them with only remote_admin:write (#6649).
    if (ADMIN_ONLY_CLI_PATTERN.test(command) && !req.user?.isAdmin) {
      auditMeshcoreEvent(req, 'meshcore_remote_cli_blocked', 'remote_admin', {
        sourceId: req.params.id,
        publicKey,
        command,
        reason: 'FORBIDDEN_ADMIN',
      });
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'remote',
        targetPublicKey: publicKey,
        targetName: contactNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined, publicKey),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'blocked',
        error: 'FORBIDDEN_ADMIN',
      });
      return fail(res, 403, 'FORBIDDEN_ADMIN', 'Admin access required for this command');
    }
    // Defense-in-depth danger guard. The frontend opens a typed-name
    // confirmation modal for these commands, but server-side enforcement
    // means scripts and direct API calls cannot bypass the prompt by
    // simply not rendering it. Keep the pattern in sync with the
    // client-side DANGER_COMMAND_PATTERN in CliConsoleBody.tsx.
    if (DANGER_COMMAND_PATTERN.test(command) && confirm !== true) {
      auditMeshcoreEvent(req, 'meshcore_remote_cli_blocked', 'remote_admin', {
        sourceId: req.params.id,
        publicKey,
        command,
        reason: 'DANGER_CONFIRM_REQUIRED',
      });
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'remote',
        targetPublicKey: publicKey,
        targetName: contactNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined, publicKey),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'blocked',
        error: 'DANGER_CONFIRM_REQUIRED',
      });
      return res.status(400).json({
        success: false,
        error: 'Destructive command requires confirm:true in the request body',
        code: 'DANGER_CONFIRM_REQUIRED',
      });
    }
    const effectiveTimeout = await resolveCliTimeoutMs(timeoutMs);

    try {
      const manager = managerFor(req, res);
      const result = await manager.sendCliCommand(publicKey, command, {
        timeoutMs: effectiveTimeout,
      });
      if (/^neighbors$/i.test(command.trim())) {
        result.reply = enhanceNeighborsReply(result.reply, manager);
      }
      auditMeshcoreEvent(req, 'meshcore_remote_cli', 'remote_admin', {
        sourceId: req.params.id,
        publicKey,
        command,
        confirm: confirm === true,
        replyChars: result.reply?.length ?? 0,
        elapsedMs: result.elapsedMs,
      });
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'remote',
        targetPublicKey: publicKey,
        targetName: contactNameOf(manager, publicKey),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'ok',
        reply: result.reply ?? null,
        elapsedMs: result.elapsedMs ?? null,
      });
      res.json({ success: true, data: result });
    } catch (err) {
      const errMsg = err instanceof MeshCoreContactNotOnDeviceError
        ? 'CONTACT_NOT_ON_DEVICE'
        : err instanceof Error ? err.message : String(err);
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'remote',
        targetPublicKey: publicKey,
        targetName: contactNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined, publicKey),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: cliErrorOutcome(errMsg),
        error: errMsg,
      });
      if (failIfTxDisabled(res, err)) return;
      if (err instanceof MeshCoreContactNotOnDeviceError) {
        auditMeshcoreEvent(req, 'meshcore_remote_cli_failed', 'remote_admin', {
          sourceId: req.params.id,
          publicKey,
          command,
          error: 'CONTACT_NOT_ON_DEVICE',
        });
        return failContactNotOnDevice(res);
      }
      const msg = err instanceof Error ? err.message : String(err);
      auditMeshcoreEvent(req, 'meshcore_remote_cli_failed', 'remote_admin', {
        sourceId: req.params.id,
        publicKey,
        command,
        error: msg,
      });
      if (/timed out/i.test(msg)) {
        return res.status(504).json({ success: false, error: msg, code: 'CLI_TIMEOUT' });
      }
      if (/Companion firmware|not connected|Contact not found/i.test(msg)) {
        return res.status(400).json({ success: false, error: msg });
      }
      logger.error('[API] CLI command failed:', err);
      res.status(502).json({ success: false, error: msg });
    }
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Unexpected error in /admin/cli:', error);
    res.status(500).json({ success: false, error: 'CLI error' });
  }
});

/**
 * POST /api/meshcore/cli
 *
 * Send a CLI command to the LOCALLY connected MeshCore node. Returns the
 * device's response text.
 *
 * Body: { command: string, confirm?: boolean, timeoutMs?: number }
 *
 * Dispatch depends on the local firmware (see
 * `MeshCoreManager.sendLocalCliCommand`):
 *   - Repeater / Room Server: forwarded to the device's native text CLI
 *     over serial.
 *   - Companion fw 1.18.0+: the firmware's own text CLI (#5866), with
 *     stats / clock / advert / help still answered by the shim.
 *   - Older Companion: a small synthetic-CLI interpreter that covers
 *     ver / stats / clock / advert / help. Unknown commands return a
 *     usage hint.
 *
 * Reuses the same `DANGER_COMMAND_PATTERN` guard as the remote /admin/cli
 * route — destructive verbs (reboot / erase / clkreboot / factory)
 * require `confirm: true`.
 *
 * Gated on `configuration:write` per-source — matches the existing
 * local-device config routes (`/config/name`, `/config/radio`, etc.).
 * Verbs in `ADMIN_ONLY_CLI_PATTERN` (factory, poweroff, erase,
 * get/set prv.key, start ota) additionally need a site admin (#6649), and a
 * command holding a control character is refused.
 */
router.post('/cli', extendRequestTimeout(LOCAL_CLI_TIMEOUT_MS), meshcoreDeviceLimiter, requireAuth(), requirePermission('configuration', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const { command, confirm, timeoutMs } = req.body as {
      command?: string;
      confirm?: boolean;
      timeoutMs?: number;
    };

    if (typeof command !== 'string' || command.trim().length === 0) {
      return res.status(400).json({ success: false, error: 'command must be a non-empty string' });
    }
    if (command.length > 230) {
      return res.status(400).json({ success: false, error: 'command too long (max 230 bytes)' });
    }
    // One command per request (#6649): a CR/LF would send several serial
    // lines, and the checks below only look at the first verb.
    if (hasCliControlChars(command)) {
      return fail(res, 400, 'CLI_COMMAND_INVALID', 'command must not contain control characters (one command per request)');
    }
    // Power-off, factory reset, erase, private-key import/export and OTA are
    // admin-only (their dedicated routes are too), confirm or not.
    if (ADMIN_ONLY_CLI_PATTERN.test(command) && !req.user?.isAdmin) {
      auditMeshcoreEvent(req, 'meshcore_local_cli_blocked', 'configuration', {
        sourceId: req.params.id,
        command,
        reason: 'FORBIDDEN_ADMIN',
      });
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'local',
        targetName: localNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'blocked',
        error: 'FORBIDDEN_ADMIN',
      });
      return fail(res, 403, 'FORBIDDEN_ADMIN', 'Admin access required for this command');
    }
    if (DANGER_COMMAND_PATTERN.test(command) && confirm !== true) {
      auditMeshcoreEvent(req, 'meshcore_local_cli_blocked', 'configuration', {
        sourceId: req.params.id,
        command,
        reason: 'DANGER_CONFIRM_REQUIRED',
      });
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'local',
        targetName: localNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'blocked',
        error: 'DANGER_CONFIRM_REQUIRED',
      });
      return res.status(400).json({
        success: false,
        error: 'Destructive command requires confirm:true in the request body',
        code: 'DANGER_CONFIRM_REQUIRED',
      });
    }
    // Receive-only (#4547): /cli carries BOTH transmitting verbs (advert) and
    // purely local/serial verbs (ver, stats, clock, help, get/set config).
    // Gate only the transmitting ones so the console stays usable.
    if (isTransmittingLocalCliVerb(command) && rejectIfReceiveOnly(req, res)) {
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'local',
        targetName: localNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'blocked',
        error: 'TX_DISABLED',
      });
      return;
    }
    const effectiveTimeout = await resolveCliTimeoutMs(timeoutMs);

    try {
      const manager = managerFor(req, res);
      const result = await manager.sendLocalCliCommand(command, {
        timeoutMs: effectiveTimeout,
      });
      if (/^neighbors$/i.test(command.trim())) {
        result.reply = enhanceNeighborsReply(result.reply, manager);
      }
      auditMeshcoreEvent(req, 'meshcore_local_cli', 'configuration', {
        sourceId: req.params.id,
        command,
        confirm: confirm === true,
        replyChars: result.reply?.length ?? 0,
        elapsedMs: result.elapsedMs,
      });
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'local',
        targetName: localNameOf(manager),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: 'ok',
        reply: result.reply ?? null,
        elapsedMs: result.elapsedMs ?? null,
      });
      res.json({ success: true, data: result });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      void recordMeshcoreCliHistory({
        sourceId: req.params.id!,
        targetKind: 'local',
        targetName: localNameOf(res.locals.meshcoreManager as MeshCoreManager | undefined),
        origin: 'user',
        ...cliRequester(req),
        command,
        outcome: cliErrorOutcome(errMsg),
        error: errMsg,
      });
      if (failIfTxDisabled(res, err)) return;
      const msg = errMsg;
      auditMeshcoreEvent(req, 'meshcore_local_cli_failed', 'configuration', {
        sourceId: req.params.id,
        command,
        error: msg,
      });
      if (/timed out/i.test(msg)) {
        return res.status(504).json({ success: false, error: msg, code: 'CLI_TIMEOUT' });
      }
      if (/not connected|not available for this device type|Serial port not open/i.test(msg)) {
        return res.status(400).json({ success: false, error: msg });
      }
      logger.error('[API] Local CLI command failed:', err);
      res.status(502).json({ success: false, error: msg });
    }
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Unexpected error in /cli:', error);
    res.status(500).json({ success: false, error: 'CLI error' });
  }
});

/**
 * GET /admin/firmware/latest?role=repeater|room-server (#4943 Phase 2)
 *
 * The newest MeshCore release for a repeater / room-server role on this
 * source's own channel, for the remote-admin "Firmware update" section. Reads
 * the release cache only (filled by the firmware service's 6-hour check), so
 * `latest` is null until the first check. Gated like the rest of remote admin.
 */
router.get('/admin/firmware/latest', requireAuth(), requirePermission('remote_admin', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const role = req.query.role;
    if (role !== 'repeater' && role !== 'room-server') {
      return fail(res, 400, 'INVALID_ROLE', 'role must be repeater or room-server');
    }
    const channel = meshcoreChannel(await firmwareUpdateService.getChannel(req.params.id));
    const release = latestMeshCoreRelease(meshcoreFirmwareReleases.getCached(), role as MeshCoreFirmwareRole, channel);
    return ok(res, {
      role,
      channel,
      latest: release ? { version: release.version, tagName: release.tagName, htmlUrl: release.htmlUrl } : null,
    });
  } catch (error) {
    logger.error('[API] Error reading MeshCore firmware release:', error);
    return fail(res, 500, 'FIRMWARE_RELEASE_FAILED', 'Could not read the MeshCore firmware release.');
  }
});

/**
 * GET /api/meshcore/admin/credentials-capability
 *
 * Reports whether the server can persist MeshCore admin passwords. The
 * answer is determined by whether SESSION_SECRET was explicitly configured
 * (vs auto-generated on boot). When `canRemember=false`, the UI hides the
 * "Remember password" checkbox.
 *
 * Also returns the subset of stored credentials for THIS source whose
 * envelope `kid` no longer matches the current SESSION_SECRET — used to
 * surface a "N saved passwords need to be re-entered" banner.
 */
router.get('/admin/credentials-capability', requireAuth(), requirePermission('remote_admin', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const sourceId = req.params.id!;
    const store = getMeshCoreCredentialStore();
    const [rotatedAll, storedAll] = await Promise.all([store.listRotated(), store.listStored()]);
    const rotated = rotatedAll.filter((r) => r.sourceId === sourceId);
    const stored = storedAll.filter((s) => s.sourceId === sourceId);
    res.json({
      success: true,
      data: {
        canRemember: store.capability.canRemember,
        reason: store.capability.reason,
        rotatedCount: rotated.length,
        rotated: rotated.map((r) => ({ publicKey: r.publicKey, name: r.name })),
        stored: stored.map((s) => ({ publicKey: s.publicKey, name: s.name })),
      },
    });
  } catch (error) {
    logger.error('[API] Error reading credentials capability:', error);
    res.status(500).json({ success: false, error: 'Capability lookup failed' });
  }
});

/**
 * POST /api/meshcore/admin/login-with-saved
 *
 * Auto-login using a previously-saved admin credential. The console
 * triggers this on mount when the capability endpoint reports a non-
 * rotated stored credential for the target contact, so the user doesn't
 * have to re-enter the password every session.
 *
 * SECURITY INVARIANT — the saved plaintext password NEVER leaves this
 * process. The flow is:
 *     1. Client sends only { publicKey }. No password.
 *     2. Server reads the encrypted envelope from the DB and decrypts
 *        it server-side via MeshCoreCredentialStore.
 *     3. Server passes the plaintext to MeshCoreManager.loginToNode
 *        IN-PROCESS — it is used to derive the per-contact shared
 *        secret and discarded.
 *     4. Server returns only { success, usedStored, code } — never
 *        the plaintext, never the envelope, never the key fingerprint
 *        (the fingerprint is opaque metadata, but still kept off the
 *        client because exposing it would let a hostile script enumerate
 *        SESSION_SECRET rotations).
 *
 * Response codes:
 *   404 NO_STORED_CREDENTIAL — nothing saved for this (source, pubkey).
 *   410 CREDENTIAL_KEY_ROTATED — SESSION_SECRET changed since the
 *       password was saved; client should clear and prompt fresh.
 *   401 STORED_CREDENTIAL_REJECTED — credential decrypted but the remote
 *       rejected the login (remote's admin password probably changed).
 */
router.post('/admin/login-with-saved', extendRequestTimeout(LOGIN_TIMEOUT_MS), meshcoreDeviceLimiter, requireAuth(), requirePermission('remote_admin', 'write', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { publicKey } = req.body as { publicKey?: string };
    if (typeof publicKey !== 'string' || !isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
    }
    const sourceId = req.params.id!;
    const store = getMeshCoreCredentialStore();
    const result = await store.load(sourceId, publicKey);
    if (result.kind === 'none') {
      auditMeshcoreEvent(req, 'meshcore_remote_login_saved_failed', 'remote_admin', {
        sourceId, publicKey, code: 'NO_STORED_CREDENTIAL',
      });
      return res.status(404).json({ success: false, error: 'No saved credential for this node', code: 'NO_STORED_CREDENTIAL' });
    }
    if (result.kind === 'key_rotated') {
      auditMeshcoreEvent(req, 'meshcore_remote_login_saved_failed', 'remote_admin', {
        sourceId, publicKey, code: 'CREDENTIAL_KEY_ROTATED',
      });
      return res.status(410).json({
        success: false,
        error: 'Saved credential was encrypted with a previous SESSION_SECRET',
        code: 'CREDENTIAL_KEY_ROTATED',
        // Deliberately NOT echoing result.storedKid back to the client —
        // an attacker shouldn't be able to enumerate prior fingerprints.
      });
    }
    // result.password is intentionally consumed in-process only; do not
    // log it, do not echo it, do not include it in any response field.
    const tracked = startTrackedLogin(req, res);
    if (!tracked) return;
    const manager = managerFor(req, res);
    let finalOutcome: MeshCoreLoginRetryOutcome = 'no_reply';
    let loginResult;
    try {
      loginResult = await manager.loginToNodeWithRetry(publicKey, result.password, tracked.opts);
      finalOutcome = loginResult.outcome;
    } finally {
      tracked.finish(finalOutcome);
    }
    const { result: loggedIn, outcome, attempts } = loginResult;
    // Remember / forget the session (#5785), as in /admin/login.
    if (loggedIn) await manager.recordAdminSession(publicKey, loggedIn);
    else if (outcome === 'rejected') await manager.clearAdminSession(publicKey);
    if (outcome === 'cancelled') {
      auditMeshcoreEvent(req, 'meshcore_remote_login_saved_cancelled', 'remote_admin', { sourceId, publicKey, attempts });
      return respondLoginCancelled(res);
    }
    if (!loggedIn && outcome === 'not_on_device') {
      auditMeshcoreEvent(req, 'meshcore_remote_login_saved_failed', 'remote_admin', {
        sourceId, publicKey, code: 'CONTACT_NOT_ON_DEVICE',
      });
      return failContactNotOnDevice(res);
    }
    if (!loggedIn && outcome === 'no_reply') {
      // Silence after every attempt says nothing about the saved password,
      // so do not call it rejected (#5400).
      auditMeshcoreEvent(req, 'meshcore_remote_login_saved_failed', 'remote_admin', {
        sourceId, publicKey, code: 'REMOTE_LOGIN_NO_REPLY', attempts,
      });
      return res.status(401).json({
        success: false,
        error: `No reply from the node after ${attempts} attempts`,
        code: 'REMOTE_LOGIN_NO_REPLY',
        reason: 'no_reply',
        attempts,
      });
    }
    if (!loggedIn) {
      auditMeshcoreEvent(req, 'meshcore_remote_login_saved_failed', 'remote_admin', {
        sourceId, publicKey, code: 'STORED_CREDENTIAL_REJECTED',
      });
      return res.status(401).json({ success: false, error: 'Saved credential rejected by the remote', code: 'STORED_CREDENTIAL_REJECTED', reason: 'rejected' });
    }
    const savedRole = meshcoreLoginRole(loggedIn);
    auditMeshcoreEvent(req, 'meshcore_remote_login_saved', 'remote_admin', {
      sourceId, publicKey, role: savedRole,
    });
    res.json({ success: true, usedStored: true, ...(savedRole ? { role: savedRole } : {}) });
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Error in login-with-saved:', error);
    res.status(500).json({ success: false, error: 'Login error' });
  }
});

/**
 * GET /api/meshcore/admin/login-progress/:requestId
 * Live progress of a login POST that carried this `requestId` (#5400):
 * phase, attempt n of N, and time left in the current wait. Only the user
 * who started the login, on the same source, can read it; anyone else gets
 * 404 so ids cannot be probed. Not rate-limited as a device op: it never
 * touches the radio.
 *
 * Deliberately requireAuth() only, no requirePermission: the login POST
 * already checked remote_admin:write (or messages:write for rooms, which
 * share these endpoints), and the registry matches the session user AND
 * the source, so a caller can only ever see or cancel their own login.
 */
router.get('/admin/login-progress/:requestId', requireAuth(), (req: Request, res: Response) => {
  const { requestId } = req.params;
  const userId = req.session?.userId;
  if (!isValidLoginRequestId(requestId) || typeof userId !== 'number') {
    return fail(res, 404, 'LOGIN_NOT_FOUND', 'No such login in progress');
  }
  const snapshot = getMeshCoreLoginProgressRegistry().get(requestId, userId, req.params.id!);
  if (!snapshot) return fail(res, 404, 'LOGIN_NOT_FOUND', 'No such login in progress');
  return ok(res, snapshot);
});

/**
 * POST /api/meshcore/admin/login-cancel
 * Body: { requestId: string }
 * Stop a tracked login (#5400): no further attempts are sent, and a reply
 * that arrives afterwards is ignored. A packet already on the air cannot be
 * recalled. The login POST itself then answers 409 LOGIN_CANCELLED. Owner
 * and source scoped like the progress endpoint.
 */
router.post('/admin/login-cancel', requireAuth(), (req: Request, res: Response) => {
  const requestId = (req.body as { requestId?: unknown } | undefined)?.requestId;
  const userId = req.session?.userId;
  if (!isValidLoginRequestId(requestId) || typeof userId !== 'number') {
    return fail(res, 404, 'LOGIN_NOT_FOUND', 'No such login in progress');
  }
  if (!getMeshCoreLoginProgressRegistry().cancel(requestId, userId, req.params.id!)) {
    return fail(res, 404, 'LOGIN_NOT_FOUND', 'No such login in progress');
  }
  return ok(res);
});

/**
 * DELETE /api/meshcore/admin/credentials/:publicKey
 * Forget a previously-saved admin password and the password-free admin login
 * (#6939). No-op if there is neither.
 */
router.delete('/admin/credentials/:publicKey', requireAuth(), requirePermission('remote_admin', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const sourceId = req.params.id!;
    const publicKey = req.params.publicKey;
    if (!isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
    }
    await getMeshCoreCredentialStore().clear(sourceId, publicKey);
    // And the password-free admin login (#6939), for the same reason.
    await databaseService.meshcore.setAclLoginSelfKey(sourceId, publicKey, null);
    // Forgetting the password also forgets the remembered session (#5785):
    // the user is saying "stop acting as admin on this node".
    await managerFor(req, res).clearAdminSession(publicKey);
    auditMeshcoreEvent(req, 'meshcore_credential_forget', 'remote_admin', {
      sourceId, publicKey,
    });
    res.json({ success: true });
  } catch (error) {
    logger.error('[API] Error clearing credential:', error);
    res.status(500).json({ success: false, error: 'Clear failed' });
  }
});

/**
 * GET /api/sources/:id/meshcore/admin/session/:publicKey
 * Is there a remembered login to this node that the console can resume
 * (#5785)? Database only — NO radio traffic, so the console calls it on
 * every mount. `active` is true only while the connected companion still
 * has the key the login was made with; `reason` says why not otherwise
 * (`none` | `other_radio` | `not_connected`). `aclLogin` is true when a
 * blank-password login by this companion was confirmed as admin (#6939).
 */
router.get('/admin/session/:publicKey', requireAuth(), requirePermission('remote_admin', 'read', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const { publicKey } = req.params;
    if (!isValidPublicKey(publicKey)) {
      return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
    }
    const manager = managerFor(req, res);
    const session = await manager.getAdminSession(publicKey);
    return ok(res, { ...session, aclLogin: await manager.hasAclLogin(publicKey) });
  } catch (error) {
    logger.error('[API] Error reading admin session:', error);
    return fail(res, 500, 'ADMIN_SESSION_LOOKUP_FAILED', 'Session lookup failed');
  }
});

/**
 * DELETE /api/sources/:id/meshcore/admin/session/:publicKey
 * "Log out" (#5785): forget the remembered session. Sends nothing to the
 * node — the firmware has no logout verb, and our key stays in its ACL until
 * it is evicted or removed with `setperm`. The next use logs in again. The
 * saved password, if any, is kept.
 */
router.delete('/admin/session/:publicKey', requireAuth(), requirePermission('remote_admin', 'write', { sourceIdFrom: 'params.id' }), async (req: Request, res: Response) => {
  try {
    const { publicKey } = req.params;
    if (!isValidPublicKey(publicKey)) {
      return fail(res, 400, 'INVALID_PUBLIC_KEY', 'Invalid public key format (expected 64-character hex string)');
    }
    // Straight to the repository so a DB failure reaches the user.
    await databaseService.meshcoreAdminSessions.clear(req.params.id!, publicKey);
    (res.locals.meshcoreManager as MeshCoreManager | undefined)?.forgetLoginRole?.(publicKey);
    auditMeshcoreEvent(req, 'meshcore_remote_logout', 'remote_admin', { sourceId: req.params.id, publicKey });
    return ok(res);
  } catch (error) {
    logger.error('[API] Error clearing admin session:', error);
    return fail(res, 500, 'ADMIN_SESSION_CLEAR_FAILED', 'Log out failed');
  }
});

/**
 * GET /api/meshcore/admin/status/:publicKey
 * Get status from a remote node (requires prior login)
 * Requires authentication - queries remote node
 */
router.get('/admin/status/:publicKey', requireAuth(), requirePermission('remote_admin', 'read', { sourceIdFrom: 'params.id' }), requireMeshcoreTx(), async (req: Request, res: Response) => {
  try {
    const { publicKey } = req.params;

    // Validate public key format
    if (!isValidPublicKey(publicKey)) {
      return res.status(400).json({ success: false, error: 'Invalid public key format (expected 64-character hex string)' });
    }

    const { status, notOnDevice } = await managerFor(req, res).requestNodeStatusDetailed(publicKey);

    if (!status && notOnDevice) return failContactNotOnDevice(res);
    if (status) {
      res.json({ success: true, data: status });
    } else {
      res.status(404).json({ success: false, error: 'No status received' });
    }
  } catch (error) {
    if (failIfTxDisabled(res, error)) return;
    logger.error('[API] Error getting node status:', error);
    res.status(500).json({ success: false, error: 'Status error' });
  }
});

export default router;
