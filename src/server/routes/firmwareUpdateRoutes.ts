/**
 * Firmware Update Routes
 *
 * REST API routes for OTA firmware update management.
 * All routes require admin authentication.
 */

import express, { Router, Request, Response } from 'express';
import { requireAdmin } from '../auth/authMiddleware.js';
import { firmwareUpdateService, OtaPreflightError } from '../services/firmwareUpdateService.js';
import { resolveFirmwareDownloadUrl } from '../services/firmwareUrl.js';
import { fallbackManager, type MeshtasticManager } from '../meshtasticManager.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { getPrimaryMeshtasticManager, isMeshtasticManager } from '../sourceManagerTypes.js';
import { getEnvironmentConfig } from '../config/environment.js';
import { logger } from '../../utils/logger.js';
import path from 'path';
import { parseOtaGateway, isIpv6Literal } from '../../utils/otaGateway.js';
import { fail, ok } from '../utils/apiResponse.js';
import { buildFirmwareFleet, countFirmwareGenerations } from '../services/firmwareFleet.js';
import { meshcoreFirmwareReleases } from '../services/meshcoreFirmwareReleases.js';
import { refuseNonMeshtasticSource } from '../utils/requireMeshtasticDeviceSource.js';
import { resolveSourceConnectionConfig } from '../utils/resolveSourceConnectionConfig.js';
import databaseService from '../../services/database.js';
import { extendRequestTimeout } from '../middleware/requestTimeout.js';

/** Config restore: pushes every admin config section back to the node in sequence. */
const RESTORE_TIMEOUT_MS = 200_000;

const router = Router();

// All firmware routes require admin access. OTA replaces a node's firmware and
// frees its TCP slot, so it stays admin-only rather than per-source
// configuration:write (#5424 follow-up keeps the existing gate).
router.use(requireAdmin());

/** The optional `sourceId` a request carries in its JSON body, trimmed. */
function bodySourceId(req: Request): string | undefined {
  const raw = req.body?.sourceId;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * #4943: the source whose release channel / custom URL a request reads or
 * writes: `sourceId` from the query (GET) or body (POST). Absent = the
 * install-wide value, which every source without its own falls back to.
 * An id that names no source is refused (404) so a typo never writes a
 * setting nobody reads.
 */
async function channelSourceId(req: Request, res: Response): Promise<string | null | false> {
  const raw = req.method === 'GET' ? req.query.sourceId : req.body?.sourceId;
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id) return null;
  if (!(await databaseService.sources.getSource(id))) {
    fail(res, 404, 'SOURCE_NOT_FOUND', `Source "${id}" was not found.`);
    return false;
  }
  return id;
}

/** A source's display name for error messages; falls back to the id. */
async function sourceLabel(sourceId: string): Promise<string> {
  try {
    const row = await databaseService.sources.getSource(sourceId);
    return row?.name ? `"${row.name}"` : `"${sourceId}"`;
  } catch (err) {
    logger.debug(`[FirmwareRoutes] Could not look up source ${sourceId} for its name:`, err);
    return `"${sourceId}"`;
  }
}

/**
 * Resolve the Meshtastic manager an OTA run will disconnect, flash and
 * reconnect (#5424 follow-up). Sends the refusal and returns null when the
 * request cannot name a flashable source.
 *
 * - `sourceId` given: it must be a registered, connected Meshtastic TCP source.
 *   MQTT, MeshCore and Reticulum sources are refused (400
 *   SOURCE_NOT_MESHTASTIC), as is a disconnected TCP source (409
 *   SOURCE_NOT_CONNECTED) or an unknown id (404 SOURCE_NOT_FOUND).
 * - No `sourceId`: accepted only on a legacy install with at most one
 *   Meshtastic source, where the primary (or `fallbackManager`) is the only
 *   radio there is. With two or more the caller must say which one: guessing
 *   the primary would free the wrong node's TCP slot (400 SOURCE_ID_REQUIRED).
 */
async function resolveOtaManager(
  res: Response,
  sourceId: string | undefined,
): Promise<MeshtasticManager | null> {
  if (!sourceId) {
    const meshtasticCount = sourceManagerRegistry.getAllManagers().filter(isMeshtasticManager).length;
    if (meshtasticCount > 1) {
      fail(
        res,
        400,
        'SOURCE_ID_REQUIRED',
        'sourceId is required: this install has more than one Meshtastic source, so the ' +
          'OTA update must name the source whose node it flashes.',
      );
      return null;
    }
    return getPrimaryMeshtasticManager(sourceManagerRegistry) ?? fallbackManager;
  }
  if (await refuseNonMeshtasticSource(res, sourceId, 'OTA firmware updates')) return null;
  const manager = sourceManagerRegistry.getManager(sourceId);
  if (!manager || !isMeshtasticManager(manager)) {
    fail(res, 404, 'SOURCE_NOT_FOUND', `Source "${sourceId}" was not found.`);
    return null;
  }
  return manager;
}

/**
 * Refuse a wizard action whose `sourceId` names a different source than the
 * running update. The update state is global (one OTA at a time), so without
 * this a user on source A's page could confirm or cancel source B's update
 * believing it was A's. A request with no sourceId (legacy client) is allowed.
 */
async function refuseOtherSourceAction(req: Request, res: Response): Promise<boolean> {
  const requested = bodySourceId(req);
  const active = firmwareUpdateService.getStatus().sourceId;
  if (!requested || !active || requested === active) return false;
  fail(
    res,
    409,
    'OTA_SOURCE_MISMATCH',
    `The running firmware update belongs to source ${await sourceLabel(active)}, not this one.`,
    { activeSourceId: active },
  );
  return true;
}

/**
 * GET /api/firmware/status
 * Returns current update status, channel, customUrl, and lastChecked timestamp
 */
router.get('/status', async (req: Request, res: Response) => {
  try {
    const sourceId = await channelSourceId(req, res);
    if (sourceId === false) return;
    const status = firmwareUpdateService.getStatus();
    const channel = await firmwareUpdateService.getChannel(sourceId);
    const customUrl = await firmwareUpdateService.getCustomUrl(sourceId);
    const lastChecked = firmwareUpdateService.getLastFetchTime();
    // #5249: lets the UI show "firmware.bin staged (3.9 MB)" after a reload,
    // instead of losing track of an upload the server still holds.
    const stagedUpload = firmwareUpdateService.getStagedUpload();

    return res.json({ success: true, status, channel, customUrl, lastChecked, stagedUpload });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error getting status:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * GET /api/firmware/fleet (#4943)
 * Read-only firmware status for every Meshtastic TCP and MeshCore source's own
 * radio, against each source's own release channel. Cached releases only.
 */
router.get('/fleet', async (_req: Request, res: Response) => {
  try {
    const [rows, generations] = await Promise.all([buildFirmwareFleet(), countFirmwareGenerations()]);
    return ok(res, {
      rows,
      generations,
      checkedAt: {
        meshtastic: firmwareUpdateService.getLastFetchTime(),
        meshcore: meshcoreFirmwareReleases.getLastFetchTime(),
      },
    });
  } catch (error) {
    logger.error('[FirmwareRoutes] Error building firmware fleet:', error);
    return fail(res, 500, 'FIRMWARE_FLEET_FAILED', 'Could not build the firmware status list.');
  }
});

/**
 * POST /api/firmware/fleet/check (#4943)
 * Refresh both release lists (Meshtastic and MeshCore, plus nightly if any
 * source is on it), then return the fleet.
 */
router.post('/fleet/check', async (_req: Request, res: Response) => {
  try {
    await firmwareUpdateService.refreshForActiveChannel();
    const [rows, generations] = await Promise.all([buildFirmwareFleet(), countFirmwareGenerations()]);
    return ok(res, {
      rows,
      generations,
      checkedAt: {
        meshtastic: firmwareUpdateService.getLastFetchTime(),
        meshcore: meshcoreFirmwareReleases.getLastFetchTime(),
      },
    });
  } catch (error) {
    logger.error('[FirmwareRoutes] Error refreshing firmware fleet:', error);
    return fail(res, 500, 'FIRMWARE_FLEET_FAILED', 'Could not refresh the firmware status list.');
  }
});

/**
 * GET /api/firmware/releases
 * Returns cached releases filtered by current channel
 */
router.get('/releases', async (req: Request, res: Response) => {
  try {
    const sourceId = await channelSourceId(req, res);
    if (sourceId === false) return;
    const channel = await firmwareUpdateService.getChannel(sourceId);
    const releases = await firmwareUpdateService.getReleasesForChannel(channel);

    return res.json({ success: true, releases, channel });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error getting releases:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/check
 * Force a release check and return updated releases
 */
router.post('/check', async (req: Request, res: Response) => {
  try {
    const sourceId = await channelSourceId(req, res);
    if (sourceId === false) return;
    await firmwareUpdateService.fetchReleases();
    const channel = await firmwareUpdateService.getChannel(sourceId);
    const releases = await firmwareUpdateService.getReleasesForChannel(channel);

    return res.json({ success: true, releases, channel });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error checking releases:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/channel
 * Set release channel. Body: { channel: 'stable'|'alpha'|'custom'|'nightly'|'local', customUrl?: string }
 */
router.post('/channel', async (req: Request, res: Response) => {
  try {
    const { channel, customUrl } = req.body;
    const sourceId = await channelSourceId(req, res);
    if (sourceId === false) return;
    // #4943: MeshCore publishes stable and prerelease builds only.
    if (sourceId && channel !== 'stable' && channel !== 'alpha') {
      const src = await databaseService.sources.getSource(sourceId);
      if (src?.type === 'meshcore') {
        return fail(res, 400, 'INVALID_CHANNEL', 'A MeshCore source can only use the stable or alpha channel.');
      }
    }

    if (!channel || !['stable', 'alpha', 'custom', 'nightly', 'local'].includes(channel)) {
      return fail(res, 400, 'INVALID_CHANNEL', 'Invalid channel. Must be one of: stable, alpha, custom, nightly, local');
    }

    if (channel === 'custom' && !customUrl) {
      return fail(res, 400, 'CUSTOM_URL_REQUIRED', 'customUrl is required when channel is "custom"');
    }

    // #5011: validate the URL at save time and say what was stored. Saving
    // used to accept anything in silence — including a GitHub page URL that
    // serves HTML — and since nothing ever read the value back, the operator
    // got no signal at any point.
    let storedUrl: string | undefined;
    let rewritten = false;
    if (channel === 'custom' && customUrl) {
      if (typeof customUrl !== 'string') {
        return fail(res, 400, 'INVALID_CUSTOM_URL', 'customUrl must be a string');
      }
      const trimmed = customUrl.trim();
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        return fail(res, 400, 'INVALID_CUSTOM_URL', 'That is not a valid URL. It should start with https:// and point directly at a .bin file.');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return fail(res, 400, 'INVALID_CUSTOM_URL', `Unsupported URL scheme "${parsed.protocol}". Use http:// or https://.`);
      }
      const resolved = resolveFirmwareDownloadUrl(trimmed);
      storedUrl = resolved.url;
      rewritten = resolved.rewritten;
    }

    await firmwareUpdateService.setChannel(channel, sourceId);

    if (storedUrl) {
      await firmwareUpdateService.setCustomUrl(storedUrl, sourceId);
    }

    logger.debug(`[FirmwareRoutes] Channel set to "${channel}"${storedUrl ? ` with URL: ${storedUrl}` : ''}`);
    return res.json({ success: true, channel, customUrl: storedUrl, rewritten });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error setting channel:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/update
 * Start preflight check. Body: { targetVersion, gatewayIp, hwModel, currentVersion }
 */
/**
 * POST /api/firmware/upload
 * Stage a firmware `.bin` uploaded from the user's disk (#5249).
 *
 * Body: the raw file bytes. The filename comes from the `X-Firmware-Filename`
 * header, because a raw body carries no multipart part name. Sending the bytes
 * raw rather than as multipart keeps this consistent with the other upload
 * routes in the app (geojson, map styles, scripts) and avoids adding a
 * multipart dependency for one endpoint.
 */
router.post(
  '/upload',
  express.raw({ type: '*/*', limit: '32mb' }),
  (req: Request, res: Response) => {
    try {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Request body must contain the firmware file bytes',
        });
      }

      // Read the raw header and narrow it explicitly. Express types `req.get`
      // as possibly returning string[] (set-cookie), and CodeQL flags the
      // resulting string operations as type confusion through parameter
      // tampering. Taking only a genuine string closes that at the boundary
      // rather than hoping every downstream call tolerates an array.
      const rawHeader = req.headers['x-firmware-filename'];
      const headerName = typeof rawHeader === 'string' ? rawHeader.trim() : '';
      const originalName = headerName.length > 0 ? headerName : 'firmware.bin';
      if (!originalName.toLowerCase().endsWith('.bin')) {
        return res.status(400).json({
          success: false,
          error: 'Firmware file must be a .bin image',
        });
      }

      const staged = firmwareUpdateService.stageUploadedFirmware(body, originalName);
      logger.info(`[FirmwareRoutes] Staged uploaded firmware ${staged.originalName} (${staged.size} bytes)`);
      return res.json({ success: true, stagedUpload: staged });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('[FirmwareRoutes] Error staging uploaded firmware:', error);
      return res.status(400).json({ success: false, error: message });
    }
  },
);

/**
 * DELETE /api/firmware/upload
 * Discard the staged firmware upload (#5249).
 */
router.delete('/upload', (_req: Request, res: Response) => {
  try {
    firmwareUpdateService.clearStagedUpload();
    return res.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error clearing staged firmware:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

router.post('/update', async (req: Request, res: Response) => {
  try {
    const { targetVersion, gatewayIp, hwModel, currentVersion, useStagedUpload, useCustomUrl } = req.body;
    // Neither a staged upload (#5249) nor a custom URL (#5011) carries a
    // version, so targetVersion is not required on those paths — the other
    // three fields still are.
    const wantsStagedUpload = useStagedUpload === true;
    const wantsCustomUrl = useCustomUrl === true;

    if ((!targetVersion && !wantsStagedUpload && !wantsCustomUrl) || !gatewayIp || hwModel === undefined || !currentVersion) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: targetVersion, gatewayIp, hwModel, currentVersion',
      });
    }

    // One OTA at a time, across all sources: the service holds a single
    // update's state. Say which source is busy instead of a bare 500.
    const current = firmwareUpdateService.getStatus();
    if (current.state !== 'idle') {
      const busy = current.sourceId ? ` on source ${await sourceLabel(current.sourceId)}` : '';
      return fail(
        res,
        409,
        'OTA_IN_PROGRESS',
        `A firmware update is already in progress${busy}. Finish or cancel it first.`,
        current.sourceId ? { activeSourceId: current.sourceId } : undefined,
      );
    }

    // #5424 follow-up: the update disconnects and reconnects THIS source's
    // manager, never the primary's.
    const sourceId = bodySourceId(req);
    const mgr = await resolveOtaManager(res, sourceId);
    if (!mgr) return;

    // Refuse OTA on a bridged node. A serial/BLE-only device fronted by a TCP
    // proxy (meshtasticd, mesh-bridge, …) reports no native WiFi/Ethernet and
    // cannot serve an OTA HTTP endpoint, so the flash would target the proxy,
    // not the radio. The frontend hides the button, but enforce server-side too.
    if (mgr.isLocalNodeBridged()) {
      return res.status(400).json({
        success: false,
        error:
          'OTA firmware update is not available for a bridged node. The connected ' +
          'node reports no native WiFi or Ethernet, meaning it is reached through a ' +
          'serial/BLE-to-TCP bridge and cannot be flashed over the air. Update it ' +
          'directly via USB instead.',
      });
    }

    // Find the target release across the cached GitHub list AND the cached
    // nightly build (nightly never lives in the GitHub cache). A staged upload
    // has no release to find (#5249) — its binary is already on disk.
    let targetRelease = null;
    let resolvedCustomUrl: string | undefined;
    if (wantsCustomUrl) {
      // #4943: a URL saved earlier stays stored after the source moves to
      // another channel; only a source on the custom channel may use it.
      if ((await firmwareUpdateService.getChannel(mgr.sourceId)) !== 'custom') {
        return fail(
          res,
          400,
          'CUSTOM_URL_CHANNEL_REQUIRED',
          'This source is not on the custom channel. Select Custom and save before installing from a URL.',
        );
      }
      // #4943: the URL saved for the source being flashed, never another's.
      const stored = await firmwareUpdateService.getCustomUrl(mgr.sourceId);
      if (!stored || !stored.trim()) {
        return res.status(400).json({
          success: false,
          error: 'No custom firmware URL is saved. Enter one and press Save first.',
        });
      }
      // Resolve a GitHub page URL to the raw-content URL before anything
      // fetches it (#5011), so the status shows what will actually be
      // requested rather than what was typed.
      resolvedCustomUrl = resolveFirmwareDownloadUrl(stored.trim()).url;
    } else if (wantsStagedUpload) {
      if (!firmwareUpdateService.getStagedUpload()) {
        return res.status(400).json({
          success: false,
          error: 'No uploaded firmware is staged. Choose a .bin file first.',
        });
      }
    } else {
      targetRelease = firmwareUpdateService.findReleaseByVersion(targetVersion);

      if (!targetRelease) {
        return res.status(400).json({
          success: false,
          error: `Release version "${targetVersion}" not found in cached releases. Try checking for updates first.`,
        });
      }
    }

    // Issue #2981: refuse to start the wizard when the resolved gateway is the
    // env default *and* MESHTASTIC_NODE_IP was not explicitly provided. This
    // is the fallback that used to silently target 192.168.1.100 for non-TCP
    // or unconfigured sources. We surface it as an explicit error instead.
    const env = getEnvironmentConfig();
    // Compare the host part: the gateway may carry a custom port (#5424).
    const gatewayHost = parseOtaGateway(String(gatewayIp)).host;
    if (!env.meshtasticNodeIpProvided && gatewayHost === env.meshtasticNodeIp) {
      return res.status(400).json({
        success: false,
        error:
          'No node IP configured for this source. OTA firmware update requires ' +
          'a TCP source with a host configured, or MESHTASTIC_NODE_IP explicitly set.',
      });
    }

    // The gateway must be the source's own node. Otherwise the run would free
    // this source's TCP slot and then flash some other host.
    if (sourceId) {
      const conn = await resolveSourceConnectionConfig(sourceId);
      if (!conn.host) {
        return fail(
          res,
          400,
          'OTA_NO_HOST',
          'No node host is configured for this source, so it cannot be flashed over the air.',
        );
      }
      if (conn.host.trim().toLowerCase() !== gatewayHost.trim().toLowerCase()) {
        return fail(
          res,
          400,
          'OTA_GATEWAY_MISMATCH',
          `The gateway ${gatewayHost} is not this source's node (${conn.host}).`,
        );
      }
    }

    // The meshtastic CLI splits `--host` on ':' to find a port, so it cannot
    // connect to an IPv6 literal at all. Fail up front with a clear reason
    // rather than after the node has been disconnected (#5424).
    if (isIpv6Literal(gatewayHost)) {
      return fail(
        res,
        400,
        'OTA_IPV6_UNSUPPORTED',
        'OTA firmware update cannot reach an IPv6 address: the meshtastic CLI only accepts ' +
          'a hostname or IPv4 address. Configure this source with a hostname or IPv4 address.',
      );
    }

    firmwareUpdateService.startPreflight({
      currentVersion,
      // The wizard shows this as "updating to X". An upload has no version of
      // its own, so name the file instead of inventing a version number.
      targetVersion: wantsCustomUrl
        ? (resolvedCustomUrl ?? 'custom URL')
        : wantsStagedUpload
          ? (firmwareUpdateService.getStagedUpload()?.originalName ?? 'uploaded firmware')
          : targetVersion,
      targetRelease,
      gatewayIp,
      hwModel: Number(hwModel),
      useStagedUpload: wantsStagedUpload,
      customUrl: resolvedCustomUrl,
      sourceId,
    });

    const status = firmwareUpdateService.getStatus();
    return res.json({ success: true, status });
  } catch (error) {
    if (error instanceof OtaPreflightError) {
      logger.warn(`[FirmwareRoutes] Preflight refused (${error.code}): ${error.message}`);
      return fail(res, 400, error.code, error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error starting preflight:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/update/confirm
 * Confirm the current wizard step and advance to the next one.
 * Body: { gatewayIp, nodeId }
 */
router.post('/update/confirm', async (req: Request, res: Response) => {
  try {
    const { gatewayIp, nodeId } = req.body;
    if (await refuseOtherSourceAction(req, res)) return;
    const status = firmwareUpdateService.getStatus();

    if (status.state !== 'awaiting-confirm' || !status.step) {
      return res.status(400).json({
        success: false,
        error: 'No update step is awaiting confirmation',
      });
    }

    // Reject double-submits while a step is mid-flight. Without this the user
    // can re-click Confirm during a slow backup and trigger a parallel run.
    if (firmwareUpdateService.isStepRunning()) {
      return res.status(409).json({
        success: false,
        error: 'A firmware update step is already running',
      });
    }

    // Long-running steps are kicked off async and the HTTP response returns
    // immediately. The frontend tracks progress via Socket.IO `firmware:status`
    // events on every updateStatus() call — it never relied on this response
    // body for anything other than current state. Synchronous awaits here
    // routinely tripped reverse-proxy idle timeouts (60–100s) on slow
    // backups, leaving the wizard convinced the step hung while the server
    // kept running.
    switch (status.step) {
      case 'preflight': {
        // Advance to backup step
        if (!gatewayIp || !nodeId) {
          return res.status(400).json({
            success: false,
            error: 'gatewayIp and nodeId are required to confirm preflight',
          });
        }
        // Safety rail 5: refuse OTA on a device flagged half-flashed.
        // Operators must clear the marker (typically after a USB-tethered
        // recovery) before another OTA attempt.
        if (firmwareUpdateService.hasFlashIncompleteMarker(nodeId)) {
          return res.status(409).json({
            success: false,
            error:
              `Node "${nodeId}" is flagged as half-flashed from a previous OTA attempt. ` +
              `Recover via USB, then DELETE /api/firmware/recovery-marker/${encodeURIComponent(nodeId)} to clear the flag.`,
          });
        }
        // Visibly disconnect from node before backup — stays disconnected through entire flash
        void (async () => {
          try {
            await firmwareUpdateService.disconnectFromNode();
            await firmwareUpdateService.executeBackup(gatewayIp, nodeId);
          } catch (err) {
            logger.error('[FirmwareRoutes] Backup step failed:', err);
          }
        })();
        break;
      }

      case 'backup': {
        // Auto-advance through download → extract (non-destructive steps)
        if (!status.downloadUrl) {
          return res.status(400).json({
            success: false,
            error: 'No download URL available. Preflight may not have completed.',
          });
        }
        if (!status.preflightInfo) {
          return res.status(500).json({
            success: false,
            error: 'Preflight info not available.',
          });
        }

        const downloadUrl = status.downloadUrl;
        const preflightInfo = status.preflightInfo;
        void (async () => {
          try {
            await firmwareUpdateService.executeDownload(downloadUrl);
            const tempDir = firmwareUpdateService.getTempDir();
            if (!tempDir) {
              logger.error('[FirmwareRoutes] Temp directory missing after download');
              return;
            }
            const zipPath = path.join(tempDir, 'firmware.zip');
            await firmwareUpdateService.executeExtract(
              zipPath,
              preflightInfo.boardName,
              preflightInfo.targetVersion
            );
          } catch (err) {
            logger.error('[FirmwareRoutes] Download/extract step failed:', err);
          }
        })();
        break;
      }

      case 'extract': {
        // Advance to flash step - firmware path is tempDir/extracted/matchedFile
        const extractTempDir = firmwareUpdateService.getTempDir();
        if (!extractTempDir || !status.matchedFile) {
          return res.status(500).json({
            success: false,
            error: 'Firmware binary path not available. Extract may have failed.',
          });
        }
        if (!status.preflightInfo) {
          return res.status(500).json({
            success: false,
            error: 'Preflight info not available.',
          });
        }
        const firmwarePath = path.join(extractTempDir, 'extracted', status.matchedFile);
        const gatewayForFlash = status.preflightInfo.gatewayIp;
        void (async () => {
          try {
            await firmwareUpdateService.executeFlash(gatewayForFlash, firmwarePath);
          } catch (err) {
            logger.error('[FirmwareRoutes] Flash step failed:', err);
          }
        })();
        break;
      }

      case 'flash': {
        // Read the firmware version the device is actually running now —
        // not the target. Otherwise verifyUpdate is comparing target against
        // target and trivially "succeeds" regardless of what flashed.
        // Wait for MyNodeInfo to arrive after the post-flash reconnect; the
        // TCP connect event fires before the node sends its metadata, and
        // getLocalNodeInfo() can also return the pre-flash cached version
        // until MyNodeInfo is re-emitted.
        const preFlashVersion = status.preflightInfo?.currentVersion ?? '';
        const verifyGatewayIp = status.preflightInfo?.gatewayIp;
        firmwareUpdateService.markVerifyInProgress();
        void (async () => {
          try {
            const actualVersion = await firmwareUpdateService.waitForFirmwareVersion({
              staleVersion: preFlashVersion,
              gatewayIp: verifyGatewayIp,
            });
            firmwareUpdateService.verifyUpdate(
              actualVersion,
              status.targetVersion ?? ''
            );
          } catch (err) {
            logger.error('[FirmwareRoutes] Verify step failed:', err);
          }
        })();
        break;
      }

      default:
        return res.status(400).json({
          success: false,
          error: `Unknown step: ${status.step}`,
        });
    }

    const updatedStatus = firmwareUpdateService.getStatus();
    return res.json({ success: true, status: updatedStatus });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error confirming step:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/update/cancel
 * Cancel an in-progress update
 */
router.post('/update/cancel', async (req: Request, res: Response) => {
  try {
    if (await refuseOtherSourceAction(req, res)) return;
    // Reconnects the update's own source (stored at preflight), not the primary.
    await firmwareUpdateService.cancelUpdate();
    return res.json({ success: true, message: 'Update cancelled' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error cancelling update:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/update/done
 * Complete a successful update: reset state, force full disconnect→reconnect
 * so all node data is re-downloaded with the new firmware version.
 */
router.post('/update/done', async (req: Request, res: Response) => {
  try {
    if (await refuseOtherSourceAction(req, res)) return;
    await firmwareUpdateService.completeUpdate();
    return res.json({ success: true, message: 'Update completed, reconnecting to node' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error completing update:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/update/retry
 * Retry a failed flash step — directly re-executes the flash with existing firmware
 */
router.post('/update/retry', async (req: Request, res: Response) => {
  try {
    if (await refuseOtherSourceAction(req, res)) return;
    firmwareUpdateService.retryFlash();
    const status = firmwareUpdateService.getStatus();

    // Immediately execute the flash (don't wait for another confirm round-trip)
    const tempDir = firmwareUpdateService.getTempDir();
    if (!tempDir || !status.matchedFile || !status.preflightInfo) {
      return res.status(500).json({
        success: false,
        error: 'Firmware files or preflight info not available. Please start a new update.',
      });
    }
    const firmwarePath = path.join(tempDir, 'extracted', status.matchedFile);
    // Fire-and-forget: flash runs async, frontend tracks via Socket.IO status events
    firmwareUpdateService.executeFlash(status.preflightInfo.gatewayIp, firmwarePath).catch((err) => {
      logger.error('[FirmwareRoutes] Retry flash failed:', err);
    });

    return res.json({ success: true, status: firmwareUpdateService.getStatus() });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error retrying flash:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * GET /api/firmware/backups
 * List config backups
 */
router.get('/backups', (_req: Request, res: Response) => {
  try {
    const backups = firmwareUpdateService.listBackups();
    return res.json({ success: true, backups });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error listing backups:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * POST /api/firmware/restore
 * Restore a config backup. Body: { gatewayIp, backupPath }
 */
router.post('/restore', extendRequestTimeout(RESTORE_TIMEOUT_MS), async (req: Request, res: Response) => {
  try {
    const { gatewayIp, backupPath } = req.body;

    if (!gatewayIp || !backupPath) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: gatewayIp, backupPath',
      });
    }

    await firmwareUpdateService.restoreBackup(gatewayIp, backupPath);
    return res.json({ success: true, message: 'Config restored successfully' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error restoring backup:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

/**
 * DELETE /api/firmware/recovery-marker/:nodeId
 * Clear the half-flashed marker for a node. Should only be called after
 * a USB-tethered recovery has been performed.
 */
router.delete('/recovery-marker/:nodeId', (req: Request, res: Response) => {
  try {
    const nodeId = req.params.nodeId;
    if (!nodeId) {
      return res.status(400).json({ success: false, error: 'nodeId is required' });
    }
    const removed = firmwareUpdateService.clearFlashIncompleteMarker(nodeId);
    logger.debug(`[FirmwareRoutes] Cleared ${removed} half-flash marker(s) for node ${nodeId}`);
    return res.json({ success: true, removed });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[FirmwareRoutes] Error clearing recovery marker:', error);
    return res.status(500).json({ success: false, error: message });
  }
});

export default router;
