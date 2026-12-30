/**
 * Channel Routes
 *
 * GET    /channels/all          — all channels (per-row filtered, for export/config)
 * GET    /channels              — configured channels for display
 * GET    /channels/:id/export   — export a single channel config as JSON
 * PUT    /channels/:id          — update a channel (Meshtastic + MeshCore)
 * DELETE /channels/:id          — delete a channel + its messages
 * POST   /channels/:slotId/import — import a channel config into a slot
 * POST   /channels/reorder      — reorder device channel slots
 * POST   /channels/decode-url   — decode a Meshtastic channel URL for preview
 * POST   /channels/encode-url   — encode current config to a Meshtastic URL
 * POST   /channels/import-config — import config (channels + LoRa) from a URL
 * POST   /channels/refresh      — manual channel-database refresh
 *
 * Mounted in server.ts via `apiRouter.use('/channels', channelRoutes)`, so the
 * handler paths here are relative to the `/channels` prefix.
 *
 * Extracted verbatim from server.ts. The channel-move helpers
 * (detectChannelMoves / snapshotChannelsBeforeChange /
 * migrateMessagesIfChannelsMoved) were server.ts-local and only used by these
 * handlers, so they moved here too.
 */

import { Router, Request, Response } from 'express';
import databaseService from '../../services/database.js';
import { ALL_SOURCES, type SourceScope } from '../../db/repositories/index.js';
import { logger } from '../../utils/logger.js';
import { optionalAuth, requireAuth, requirePermission, hasPermission } from '../auth/authMiddleware.js';
import { transformChannel } from '../utils/channelView.js';
import { detectChannelCollisions } from '../utils/channelCollision.js';
import { resolveSourceManager, resolveOwnMeshtasticManager } from '../utils/resolveSourceManager.js';
import { requireMeshtasticDeviceSource } from '../utils/requireMeshtasticDeviceSource.js';
import { migrateAutomationChannels } from '../utils/automationChannelMigration.js';
import { migrateTracerouteChannelForMoves } from '../utils/resolveDestinationChannel.js';
import { detectChannelMoves, snapshotFromDecodedChannels, type ChannelSnapshot } from '../utils/channelMoveDetection.js';
import { modemPresetChannelName, CHANNEL_DB_OFFSET } from '../constants/meshtastic.js';
import { getEncryptionStatus, getRoleName } from '../utils/channelView.js';
import { NO_ENCRYPTION_PSK } from '../utils/channelPsk.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { isMeshCoreManager } from '../sourceManagerTypes.js';
import { fail } from '../utils/apiResponse.js';
import { listKeyedChannelsForViewer } from '../utils/meshcoreKeyedChannels.js';
import { isKeyedChannelIndex } from '../services/meshcoreFrameIngest.js';
import { requireSourceId } from '../utils/requireSourceId.js';
import { requireDeviceSourcePermission, getDeviceSourceTarget, getConfigCapableTarget } from '../utils/deviceSourcePermission.js';
import {
  isMeshcoreChannelUrl,
  decodeMeshcoreChannelUrl,
  encodeMeshcoreChannelUrl,
  planMeshcoreChannelImport,
  type MeshcoreChannelShare,
  type MeshcoreImportPlan,
  type MeshcoreSlotInfo,
} from '../../utils/meshcoreChannelUrl.js';
import type { MeshCoreManager } from '../meshcoreManager.js';
import { safeJson } from '../utils/redactSecrets.js';
import { isMeshCoreMqttFedSourceType } from '../../utils/meshcoreSourceTypes.js';

const router: Router = Router();

/**
 * Build the Channels-tab channel list for an MQTT source (mqtt_bridge /
 * mqtt_broker). MQTT sources don't sync device channel slots, so their
 * per-source `channels` table is empty; instead every message is filed under a
 * channel_database-backed virtual channel (`CHANNEL_DB_OFFSET + id`) or, for
 * legacy stragglers, a raw hash slot (`< CHANNEL_DB_OFFSET`).
 *
 * We enumerate the distinct `messages.channel` values that actually carry
 * traffic for the source and project each into the same shape `transformChannel`
 * emits (id, name, displayName, role, roleName, pskSet, encryptionStatus, …),
 * so the existing frontend Channels tab renders them without changes. Virtual
 * channels resolve their name/PSK/enabled state from the channel_database row;
 * raw stragglers get a best-effort label. Per-channel read permission is
 * enforced (channel_database permissions for virtual ids, channel_${id} for raw
 * ids); admins see all. Sorted most-active first.
 */
async function buildMqttSourceChannels(
  req: Request,
  sourceId: string,
  isAdmin: boolean,
): Promise<unknown[]> {
  const distinct = await databaseService.messages.getDistinctChannelsForSource(sourceId);
  if (distinct.length === 0) return [];

  // Virtual-channel read permissions (channel_database) for the caller.
  const virtualPerms = (!isAdmin && req.user)
    ? await databaseService.getChannelDatabasePermissionsForUserAsSetAsync(req.user.id)
    : {};

  const out: unknown[] = [];
  for (const { channel } of distinct) {
    if (channel >= CHANNEL_DB_OFFSET) {
      const dbId = channel - CHANNEL_DB_OFFSET;
      // Permission gate for virtual channels.
      if (!isAdmin && !(virtualPerms[dbId]?.read === true)) continue;

      const row = await databaseService.channelDatabase.getByIdAsync(dbId);
      const name = (row?.name ?? '').trim() || `Channel ${channel}`;
      const psk = row?.psk ?? '';
      out.push({
        id: channel,
        name,
        // Virtual channels carry the channel number in their display name so
        // the tab disambiguates same-name channels (e.g. "MediumFast #101").
        displayName: `${name} #${channel}`,
        role: null,
        roleName: getRoleName(undefined),
        uplinkEnabled: false,
        downlinkEnabled: false,
        positionPrecision: undefined,
        scope: null,
        pskSet: !!psk,
        encryptionStatus: getEncryptionStatus(psk),
      });
    } else {
      // Raw hash straggler (< OFFSET). Gate on channel_${id} read.
      if (!isAdmin) {
        const channelResource = `channel_${channel}` as import('../../types/permission.js').ResourceType;
        const ok = req.user ? await hasPermission(req.user, channelResource, 'read', sourceId) : false;
        if (!ok) continue;
      }
      out.push({
        id: channel,
        name: `Channel ${channel}`,
        displayName: `Channel ${channel}`,
        role: null,
        roleName: getRoleName(undefined),
        uplinkEnabled: false,
        downlinkEnabled: false,
        positionPrecision: undefined,
        scope: null,
        pskSet: false,
        encryptionStatus: getEncryptionStatus(''),
      });
    }
  }
  return out;
}

// Get all channels (unfiltered, for export/config purposes)
// MM-SEC-2: Per-row permission gate + transformChannel projection so the
// raw `psk` column never appears in any HTTP response. Anonymous callers
// only see channels they have `channel_${id}:read` for; admins see all.
router.get('/all', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const allChannelsSourceId = req.query.sourceId as string | undefined;
    // intentional cross-source: omitting sourceId on this route returns channels from all sources
    const allChannels = await databaseService.channels.getAllChannels(allChannelsSourceId ?? ALL_SOURCES);
    const isAdmin = req.user?.isAdmin === true;

    const accessible: typeof allChannels = [];
    for (const channel of allChannels) {
      if (isAdmin) {
        accessible.push(channel);
        continue;
      }
      const channelResource = `channel_${channel.id}` as import('../../types/permission.js').ResourceType;
      // Per-source permission: check it on the source this row belongs to.
      if (req.user && await hasPermission(req.user, channelResource, 'read', allChannelsSourceId ?? channel.sourceId ?? undefined)) {
        accessible.push(channel);
      }
    }

    // MM-SEC-2 follow-up: include the raw `psk` only for callers with write
    // permission to the specific channel (or admins). Without this, the
    // channel-config edit dialog and Info popup can't display the existing
    // key for the operator who is allowed to change it. See issue #2951.
    const projected = await Promise.all(accessible.map(async (channel) => {
      const channelResource = `channel_${channel.id}` as import('../../types/permission.js').ResourceType;
      const includePsk = isAdmin || (req.user
        ? await hasPermission(req.user, channelResource, 'write', allChannelsSourceId ?? channel.sourceId ?? undefined)
        : false);
      return transformChannel(channel, { includePsk });
    }));

    // #5551: a MeshCore source that decrypts with OTHER sources' keys (a
    // logging repeater) has messages on channels it holds no slot for. List
    // the ones this viewer may read — name only, never the key — so the
    // channel view can open them. Read-only: there is no slot to send on.
    const listed: Array<Record<string, unknown>> = [...projected];
    if (allChannelsSourceId) {
      try {
        const source = await databaseService.sources.getSource(allChannelsSourceId);
        if (source?.type === 'meshcore' || isMeshCoreMqttFedSourceType(source?.type)) {
          const keyed = await listKeyedChannelsForViewer(req.user, allChannelsSourceId);
          const slotIds = new Set(projected.map((c) => Number(c.id)));
          for (const k of keyed) {
            if (slotIds.has(k.id)) continue;
            // An unresolved legacy MQTT slot (#6308) has no keyed index; listing it
            // here would make the UsersTab grant editor show a phantom channel_N row.
            if (!isKeyedChannelIndex(k.id)) continue;
            listed.push({
              ...transformChannel({ id: k.id, name: k.name, role: 2, psk: null }, { includePsk: false }),
              pskSet: true,
              encryptionStatus: 'secure',
              keyed: true,
              readOnly: true,
              // #6159: a virtual channel (channel_database) vs another source's
              // device slot. The Channels view marks virtual ones `(Virtual)`
              // and hides the send bar for them.
              virtual: k.virtual,
              // #7004: a channel this source no longer has in a slot.
              removed: k.removed,
            });
          }
        }
      } catch (err) {
        logger.warn(`Failed to list keyed MeshCore channels for source ${allChannelsSourceId}:`, err);
      }
    }

    logger.debug(`📡 Serving ${accessible.length} channels (per-row filtered, of ${allChannels.length} total)`);
    res.json(listed);
  } catch (error) {
    logger.error('Error fetching all channels:', error);
    res.status(500).json({ error: 'Failed to fetch channels' });
  }
});

router.get('/', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const channelsSourceId = req.query.sourceId as string | undefined;
    const isAdmin = req.user?.isAdmin === true;

    // MQTT sources (mqtt_bridge / mqtt_broker) don't sync device channel slots;
    // migration 103 emptied their `channels` table and ingestion files messages
    // under channel_database-backed virtual channels (`CHANNEL_DB_OFFSET + id`).
    // For those sources enumerate the virtual channels that actually carry
    // traffic so the Channels tab isn't empty. TCP/device sources keep the
    // existing slot-based code path below.
    if (channelsSourceId) {
      try {
        const source = await databaseService.sources.getSource(channelsSourceId);
        if (source && (source.type === 'mqtt_bridge' || source.type === 'mqtt_broker')) {
          const mqttChannels = await buildMqttSourceChannels(req, channelsSourceId, isAdmin);
          logger.debug(`📡 Serving ${mqttChannels.length} MQTT virtual channels for source ${channelsSourceId}`);
          res.json(mqttChannels);
          return;
        }
      } catch (err) {
        logger.warn(`Failed to build MQTT channel list for source ${channelsSourceId}:`, err);
        // Fall through to the slot-based path (returns [] for MQTT, but never 500s).
      }
    }

    // intentional cross-source: omitting sourceId on this route returns channels from all sources
    const allChannels = await databaseService.channels.getAllChannels(channelsSourceId ?? ALL_SOURCES);

    // Resolve the source's persisted modem preset (if scoped to one source)
    // so empty-name slot 0 displays as "MediumFast"/"LongFast"/etc. via
    // transformChannel's `displayName` field. Matches the unified picker
    // and the firmware-derived label MQTT gateways publish under.
    let channelsPresetName: string | null = null;
    if (channelsSourceId) {
      try {
        const raw = await databaseService.settings.getSetting(`lora.preset.${channelsSourceId}`);
        const n = raw != null ? Number(raw) : NaN;
        if (Number.isFinite(n)) channelsPresetName = modemPresetChannelName(n);
      } catch (err) {
        logger.debug(`Failed to load preset for source ${channelsSourceId}:`, err);
      }
    }

    // Per-row permission gate (MM-SEC-2). Build the authorized set first.
    const accessible: typeof allChannels = [];
    for (const channel of allChannels) {
      if (isAdmin) {
        accessible.push(channel);
        continue;
      }
      const channelResource = `channel_${channel.id}` as import('../../types/permission.js').ResourceType;
      // Per-source permission: check it on the source this row belongs to.
      if (req.user && await hasPermission(req.user, channelResource, 'read', channelsSourceId ?? channel.sourceId ?? undefined)) {
        accessible.push(channel);
      }
    }

    // Channel 0 will be created automatically when device config syncs
    // It should have an empty name as per Meshtastic protocol

    // Filter accessible channels to only show configured ones
    // Meshtastic supports channels 0-7 (8 total)
    const filteredChannels = accessible.filter(channel => {
      // Exclude disabled channels (role === 0)
      if (channel.role === 0) {
        return false;
      }

      // Always show channel 0 (Primary channel)
      if (channel.id === 0) {
        return true;
      }

      // Show channels 1-7 if they have a PSK configured (indicating they're in use)
      if (channel.id >= 1 && channel.id <= 7 && channel.psk) {
        return true;
      }

      // Show channels with a role defined (PRIMARY, SECONDARY)
      if (channel.role !== null && channel.role !== undefined) {
        return true;
      }

      return false;
    });

    // Ensure Primary channel (ID 0) is first in the list
    const primaryIndex = filteredChannels.findIndex(ch => ch.id === 0);
    if (primaryIndex > 0) {
      const primary = filteredChannels.splice(primaryIndex, 1)[0];
      filteredChannels.unshift(primary);
    }

    // MM-SEC-2 follow-up: include the raw `psk` only for callers with write
    // permission to the specific channel (or admins). Without this, the
    // channel-config edit dialog can't display the existing key for the
    // operator who is allowed to change it. See issue #2951.
    const projected = await Promise.all(filteredChannels.map(async (channel) => {
      const channelResource = `channel_${channel.id}` as import('../../types/permission.js').ResourceType;
      const includePsk = isAdmin || (req.user
        ? await hasPermission(req.user, channelResource, 'write', channelsSourceId ?? channel.sourceId ?? undefined)
        : false);
      return transformChannel(channel, { includePsk, presetName: channelsPresetName });
    }));

    logger.debug(`📡 Serving ${filteredChannels.length} filtered channels (from ${allChannels.length} total)`);
    res.json(projected);
  } catch (error) {
    logger.error('Error fetching channels:', error);
    res.status(500).json({ error: 'Failed to fetch channels' });
  }
});

// GET /collisions — device channels whose PSK matches a channel_database
// (server-decryption) entry under a DIFFERENT name (#3644). Such a channel's
// messages get filed under the other name's tab, leaving the device channel's
// own tab empty. PSKs are compared server-side (readers don't receive raw PSKs)
// and only names/ids are returned. Registered before `/:id` so it isn't
// swallowed by the id param route.
router.get('/collisions', optionalAuth(), async (req: Request, res: Response) => {
  try {
    const sourceId = req.query.sourceId as string | undefined;
    // intentional cross-source: omitting sourceId on the collisions route returns channels from all sources
    const allChannels = await databaseService.channels.getAllChannels(sourceId ?? ALL_SOURCES);
    const isAdmin = req.user?.isAdmin === true;

    // Per-row permission gate (MM-SEC-2), mirroring GET /. Only consider
    // channels the caller may read so collision detection can't leak the names
    // of restricted channels to unauthorized callers.
    const accessible: typeof allChannels = [];
    for (const channel of allChannels) {
      if (isAdmin) {
        accessible.push(channel);
        continue;
      }
      const channelResource = `channel_${channel.id}` as import('../../types/permission.js').ResourceType;
      // Per-source permission: check it on the source this row belongs to.
      if (req.user && await hasPermission(req.user, channelResource, 'read', sourceId ?? channel.sourceId ?? undefined)) {
        accessible.push(channel);
      }
    }

    const dbEntries = await databaseService.channelDatabase.getAllAsync();
    const collisions = detectChannelCollisions(
      accessible.map(c => ({ id: c.id, name: c.name, psk: c.psk })),
      dbEntries
        .filter((d): d is typeof d & { id: number } => typeof d.id === 'number')
        .map(d => ({ id: d.id, name: d.name, psk: d.psk })),
    );
    res.json({ collisions });
  } catch (error) {
    logger.error('Error detecting channel collisions:', error);
    res.status(500).json({ error: 'Failed to detect channel collisions' });
  }
});

// Export a specific channel configuration
router.get('/:id/export', requireAuth(), requireSourceId('query'), async (req: Request, res: Response) => {
  try {
    const channelId = parseInt(req.params.id);
    if (isNaN(channelId)) {
      return res.status(400).json({ error: 'Invalid channel ID' });
    }

    // MM-SEC-4 + MM-SEC (MISC-03 / #6059): gate per-channel. The export body
    // includes the raw AES PSK — key material that decrypts all traffic on the
    // channel and lets the holder inject authenticated packets. A read-only
    // caller sees only `pskSet` in the channel listing, so exporting the raw key
    // is a privileged action and requires WRITE permission for the SPECIFIC
    // channel being exported, not just `:read` (and not just channel_0).
    // Presence is validated by requireSourceId('query'). The permission is
    // per-source, so it is checked on the source being exported from.
    const exportSourceId = req.query.sourceId as string;
    const channelResource = `channel_${channelId}` as import('../../types/permission.js').ResourceType;
    if (!req.user?.isAdmin && !(req.user && await hasPermission(req.user, channelResource, 'write', exportSourceId))) {
      return res.status(403).json({
        error: 'Insufficient permissions',
        code: 'FORBIDDEN',
        required: { resource: channelResource, action: 'write' },
      });
    }

    // Scope to the required source (#3712) so a multi-source install can't
    // export the PSK from a different source's channel that shares this slot.
    const channel = await databaseService.channels.getChannelById(channelId, exportSourceId);
    if (!channel) {
      return res.status(404).json({ error: 'Channel not found' });
    }

    logger.debug(`📤 Exporting channel ${channelId} (${channel.name}):`, {
      role: channel.role,
      positionPrecision: channel.positionPrecision,
      uplinkEnabled: channel.uplinkEnabled,
      downlinkEnabled: channel.downlinkEnabled,
    });

    // Create export data with metadata
    // Normalize boolean values to ensure consistent export format (handle any numeric 0/1 values)
    const normalizeBoolean = (value: any): boolean => {
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') return value !== 0;
      if (typeof value === 'string') return value.toLowerCase() === 'true' || value === '1';
      return !!value;
    };

    const exportData = {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      channel: {
        id: channel.id,
        name: channel.name,
        psk: channel.psk,
        role: channel.role,
        uplinkEnabled: normalizeBoolean(channel.uplinkEnabled),
        downlinkEnabled: normalizeBoolean(channel.downlinkEnabled),
        positionPrecision: channel.positionPrecision,
        useAead: normalizeBoolean(channel.useAead),
      },
    };

    // Set filename header
    const filename = `meshmonitor-channel-${channel.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}-${Date.now()}.json`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/json');
    // Use pretty-printed JSON for consistency with other exports
    res.send(JSON.stringify(exportData, null, 2));
  } catch (error) {
    logger.error('Error exporting channel:', error);
    res.status(500).json({ error: 'Failed to export channel' });
  }
});

/**
 * Snapshot channel slots and migrate messages after a channel configuration change.
 * Call snapshotBefore() before applying changes, then migrateIfNeeded() after.
 *
 * Snapshots carry the channel NAME as well as the PSK, and moves are detected
 * with the shared `detectChannelMoves` (#5183). This file used to keep its own
 * PSK-only copy, which the shared helper had long since fixed (#3452): two
 * channels on the same key — Channel 0 and a secondary both on the default
 * `AQ==` — matched each other, so editing or adding ANY channel "moved" the
 * secondary's whole message history into Channel 0, permanently.
 */
async function snapshotChannelsBeforeChange(sourceId?: SourceScope): Promise<ChannelSnapshot[]> {
  return (await databaseService.channels.getAllChannels(sourceId ?? ALL_SOURCES))
    .map(ch => ({ id: ch.id, psk: ch.psk, name: ch.name }));
}

async function migrateMessagesIfChannelsMoved(
  beforeSnapshot: ChannelSnapshot[],
  sourceId?: SourceScope,
) {
  try {
    const afterSnapshot = await snapshotChannelsBeforeChange(sourceId);
    const moves = detectChannelMoves(beforeSnapshot, afterSnapshot);
    if (moves.length > 0) {
      logger.debug(`📦 Detected channel move(s): ${moves.map(m => `${m.from}→${m.to}`).join(', ')}`);
      await databaseService.messages.migrateMessagesForChannelMoves(moves, typeof sourceId === 'string' ? sourceId : undefined);
      await migrateAutomationChannels(
        moves,
        (key) => databaseService.settings.getSetting(key),
        (key, value) => databaseService.settings.setSetting(key, value)
      );
      await migrateTracerouteChannelForMoves(moves, typeof sourceId === 'string' ? sourceId : undefined, databaseService);
    }
  } catch (error) {
    logger.error('📦 Failed to migrate messages after channel change:', error);
    // Don't fail the channel operation — message migration is best-effort
  }
}

/**
 * Refuse a channel write on a `meshcore_mqtt` ingest source (#5826). It
 * listens to an analyzer broker, has no radio, and holds no channel slots.
 */
function refuseIngestSourceChannelWrite(res: Response, sourceId: string) {
  return fail(res, 400, 'SOURCE_HAS_NO_DEVICE',
    `Source ${sourceId} is a MeshCore MQTT ingest source and has no device; its channels cannot be edited or deleted.`);
}

// Update a channel configuration
router.put('/:id', requireAuth(), requireSourceId('body'), async (req: Request, res: Response) => {
  try {
    const channelId = parseInt(req.params.id);
    if (isNaN(channelId) || channelId < 0) {
      return res.status(400).json({ error: 'Invalid channel ID' });
    }

    // The 0-7 slot cap is a Meshtastic-only convention; MeshCore devices
    // expose a device-dependent number of channels (see phase-1 plan).
    // Resolve the source type early so we can gate the cap accordingly.
    const { sourceId: chanSourceId } = req.body;
    const sourceRowForType = (typeof chanSourceId === 'string' && chanSourceId.length > 0)
      ? await databaseService.sources.getSource(chanSourceId)
      : null;
    const sourceType = sourceRowForType?.type ?? 'meshtastic_tcp';

    if (sourceType !== 'meshcore' && channelId > 7) {
      return res.status(400).json({ error: 'Invalid channel ID. Must be between 0-7' });
    }

    // Slot 0 on a MeshCore device is the implicit "Public" broadcast channel
    // — firmware has no concept of "set channel 0", and letting a write land
    // there displaces the synthetic Public row `syncChannelsFromDevice`
    // maintains for it (issue #4733). Reject outright rather than silently
    // overwriting; the client's "Add channel" flow never proposes slot 0.
    if (sourceType === 'meshcore' && channelId === 0) {
      return fail(res, 400, 'MESHCORE_CHANNEL_ZERO_RESERVED',
        'Channel 0 is reserved for the MeshCore Public channel and cannot be written to. ' +
        'If a channel was previously misconfigured onto slot 0, delete it (DELETE is still allowed ' +
        'for slot 0) to restore Public, then add your channel to slot 1 or higher.');
    }

    // MM-SEC-4: per-channel write gate — caller needs write permission for
    // the SPECIFIC channel they're modifying, not just channel_0, on the
    // source being written (requireSourceId('body') validated it).
    const channelResource = `channel_${channelId}` as import('../../types/permission.js').ResourceType;
    if (!req.user?.isAdmin && !(req.user && await hasPermission(req.user, channelResource, 'write', chanSourceId))) {
      return res.status(403).json({
        error: 'Insufficient permissions',
        code: 'FORBIDDEN',
        required: { resource: channelResource, action: 'write' },
      });
    }

    // A MeshCore MQTT ingest source has no radio and no channel slots of its
    // own. Without this it fell through to the Meshtastic branch (#5826).
    // Checked after the permission gate so a caller without write access gets
    // 403 and learns nothing about the source's type.
    if (isMeshCoreMqttFedSourceType(sourceType)) {
      return refuseIngestSourceChannelWrite(res, chanSourceId);
    }

    const { name, psk, role, uplinkEnabled, downlinkEnabled, positionPrecision, scope, useAead } = req.body;

    // Validate MeshCore region/scope if provided (#3667). Plain region name —
    // alphanumeric + hyphen, optional leading '#' which we strip. Empty string
    // clears the scope. Meaningful only for MeshCore; ignored for Meshtastic.
    let normalizedScope: string | null | undefined;
    if (scope !== undefined) {
      if (scope === null || scope === '') {
        normalizedScope = null;
      } else if (typeof scope !== 'string') {
        return res.status(400).json({ error: 'Scope must be a string' });
      } else {
        const stripped = scope.trim().replace(/^#/, '');
        // An all-whitespace or bare '#' value strips to '' and clears the scope
        // (same as sending null/'') — the regex check only applies to a real name.
        if (stripped !== '' && !/^[A-Za-z0-9-]{1,63}$/.test(stripped)) {
          return res.status(400).json({ error: 'Scope must be 1-63 chars: letters, digits, hyphen' });
        }
        normalizedScope = stripped || null;
      }
    }

    // Validate name if provided (allow empty names for unnamed channels).
    // Meshtastic caps channel names at 11 chars; MeshCore allows up to 31.
    if (name !== undefined && name !== null) {
      if (typeof name !== 'string') {
        return res.status(400).json({ error: 'Channel name must be a string' });
      }
      const maxLen = sourceType === 'meshcore' ? 31 : 11;
      if (name.length > maxLen) {
        return res.status(400).json({ error: `Channel name must be ${maxLen} characters or less` });
      }
    }

    // Validate PSK if provided
    if (psk !== undefined && psk !== null && typeof psk !== 'string') {
      return res.status(400).json({ error: 'Invalid PSK format' });
    }

    // Validate role if provided
    if (role !== undefined && role !== null && (typeof role !== 'number' || role < 0 || role > 2)) {
      return res.status(400).json({ error: 'Invalid role. Must be 0 (Disabled), 1 (Primary), or 2 (Secondary)' });
    }

    // Validate positionPrecision if provided
    if (
      positionPrecision !== undefined &&
      positionPrecision !== null &&
      (typeof positionPrecision !== 'number' || positionPrecision < 0 || positionPrecision > 32)
    ) {
      return res.status(400).json({ error: 'Invalid position precision. Must be between 0-32' });
    }

    // MeshCore channels are created on-device (setChannel + syncChannelsFromDevice),
    // so there is no pre-existing DB row when adding a new slot. Skip the
    // existence check for MeshCore; enforce 404 only for Meshtastic, which
    // always pre-creates 8 slots.
    const scopedSourceId = typeof chanSourceId === 'string' && chanSourceId.length > 0
      ? chanSourceId
      : undefined;
    const existingChannel = sourceType !== 'meshcore'
      ? await databaseService.channels.getChannelById(channelId, scopedSourceId)
      : null;
    if (sourceType !== 'meshcore' && !existingChannel) {
      return res.status(404).json({ error: 'Channel not found' });
    }

    // Snapshot channels before change for message migration (per-source — #3712)
    const beforeSnapshot = await snapshotChannelsBeforeChange(scopedSourceId);

    // PSK contract (#5826): absent or null keeps the stored key; an explicit
    // '' is a user clearing the field, which on Meshtastic means "no
    // encryption". That is stored and sent as the 1-byte 0x00 key, not as an
    // empty key: the firmware gives a SECONDARY channel with an empty key the
    // primary's key (Channels::getKey), so an empty key would stay encrypted.
    let effectivePsk: string | null;
    if (psk === undefined || psk === null) {
      effectivePsk = existingChannel?.psk ?? null;
    } else if (psk === '' && sourceType !== 'meshcore') {
      effectivePsk = NO_ENCRYPTION_PSK;
    } else {
      effectivePsk = psk;
    }

    // Prepare the updated channel data
    const updatedChannelData = {
      id: channelId,
      name: name !== undefined && name !== null ? name : (existingChannel?.name ?? ''),
      psk: effectivePsk,
      role: role !== undefined && role !== null ? role : (existingChannel?.role ?? null),
      uplinkEnabled: uplinkEnabled !== undefined ? uplinkEnabled : (existingChannel?.uplinkEnabled ?? null),
      downlinkEnabled: downlinkEnabled !== undefined ? downlinkEnabled : (existingChannel?.downlinkEnabled ?? null),
      positionPrecision:
        positionPrecision !== undefined && positionPrecision !== null
          ? positionPrecision
          : (existingChannel?.positionPrecision ?? null),
      // set_channel replaces the whole ChannelSettings, so an absent flag
      // keeps the stored one rather than turning AEAD off (#5248).
      useAead: typeof useAead === 'boolean' ? useAead : (existingChannel?.useAead ?? false),
    };

    // Turning AEAD on (#5248 Phase 2b) needs firmware that knows the field
    // and a real key: firmware clears use_aead on a keyless channel, and an
    // older build drops it, so either would look saved and stay plain.
    if (sourceType !== 'meshcore' && updatedChannelData.useAead && !existingChannel?.useAead) {
      const aeadManager = resolveOwnMeshtasticManager(chanSourceId);
      if (!aeadManager || !aeadManager.supportsAeadChannels()) {
        return fail(res, 400, 'AEAD_UNSUPPORTED', 'AEAD channels need firmware 2.8.1 or later on this node.');
      }
      if (!effectivePsk || effectivePsk === NO_ENCRYPTION_PSK) {
        return fail(res, 400, 'AEAD_NEEDS_KEY', 'An AEAD channel needs an encryption key.');
      }
    }

    if (sourceType === 'meshcore') {
      // MeshCore write path: push the channel to the device first, then
      // re-sync the DB from the device (the manager's setChannel handles
      // both — including base64↔hex secret conversion).
      //
      // resolveSourceManager only knows about Meshtastic managers; look up the
      // MeshCore manager via the unified sourceManagerRegistry and narrow it.
      const _rawCh = sourceManagerRegistry.getManager(chanSourceId);
      const mcManager = _rawCh && isMeshCoreManager(_rawCh) ? _rawCh : null;
      if (!mcManager || typeof mcManager.setChannel !== 'function') {
        return fail(res, 503, 'SOURCE_NOT_CONNECTED', `No active MeshCore manager for source ${chanSourceId}. Connect the source and retry.`);
      }

      // Convert the base64 PSK to hex for the meshcore.js wire format.
      // Reject anything that doesn't decode to exactly 16 bytes (AES-128).
      const incomingPskBase64 = updatedChannelData.psk;
      let secretHex: string;
      try {
        const bytes = Buffer.from(incomingPskBase64 ?? '', 'base64');
        if (bytes.length !== 16) {
          return res.status(400).json({
            error: `MeshCore channel secret must decode to exactly 16 bytes (got ${bytes.length})`,
          });
        }
        secretHex = bytes.toString('hex');
      } catch {
        return res.status(400).json({ error: 'Invalid MeshCore channel secret (expected base64 of 16 bytes)' });
      }

      try {
        await mcManager.setChannel(channelId, updatedChannelData.name, secretHex, normalizedScope);
        logger.debug(`✅ MeshCore: pushed channel ${channelId} to device + re-synced DB`);
      } catch (deviceError) {
        logger.error(`⚠️ MeshCore: failed to push channel ${channelId} to device:`, deviceError);
        return res.status(502).json({
          error: 'Failed to write channel to MeshCore device',
          message: deviceError instanceof Error ? deviceError.message : String(deviceError),
        });
      }

      const updatedChannel = await databaseService.channels.getChannelById(channelId, chanSourceId);
      return res.json({ success: true, channel: updatedChannel });
    }

    // Meshtastic write path.
    // Update channel in database. Scope to the requesting source so each
    // source's channel row is independent. `allowBlankName: true` lets the
    // user clear a stored channel name — without it, the ingest-protection
    // coalesce in upsertChannel silently keeps the old name (#1567 backfire).
    await databaseService.channels.upsertChannel(
      updatedChannelData,
      scopedSourceId,
      { allowBlankName: true },
    );

    // Send channel configuration to THIS source's own Meshtastic device. An
    // MQTT broker/bridge source has none: the row above is saved, and the push
    // is skipped rather than landing on the primary TCP radio (#5375).
    const chanUpdateManager = resolveOwnMeshtasticManager(chanSourceId);
    if (chanUpdateManager) {
      try {
        await chanUpdateManager.setChannelConfig(channelId, {
          name: updatedChannelData.name,
          // A cleared key is NO_ENCRYPTION_PSK here, never ''. A row with no
          // stored key (null) sends none, as '' always did.
          psk: updatedChannelData.psk || undefined,
          role: updatedChannelData.role,
          uplinkEnabled: updatedChannelData.uplinkEnabled,
          downlinkEnabled: updatedChannelData.downlinkEnabled,
          positionPrecision: updatedChannelData.positionPrecision,
          useAead: updatedChannelData.useAead,
        });
        logger.debug(`✅ Sent channel ${channelId} configuration to device`);
      } catch (deviceError) {
        logger.error(`⚠️ Failed to send channel ${channelId} config to device:`, deviceError);
        // Continue even if device update fails - database is updated
      }
    } else {
      logger.debug(`ℹ️ Channel ${channelId} saved for source ${chanSourceId}; no local Meshtastic device, push skipped`);
    }

    // Migrate messages if channel PSK moved to a different slot (per-source — #3712)
    await migrateMessagesIfChannelsMoved(beforeSnapshot, scopedSourceId);

    const updatedChannel = await databaseService.channels.getChannelById(channelId, scopedSourceId);
    logger.debug(`✅ Updated channel ${channelId}: ${name}`);
    res.json({ success: true, channel: updatedChannel });
  } catch (error) {
    logger.error('Error updating channel:', error);
    res.status(500).json({ error: 'Failed to update channel' });
  }
});

// Delete a channel's messages and database record
router.delete('/:id', requireAuth(), async (req: Request, res: Response) => {
  try {
    const channelId = parseInt(req.params.id);
    if (isNaN(channelId) || channelId < 0) {
      return res.status(400).json({ error: 'Invalid channel ID' });
    }

    // sourceId is required so the channel and its messages are removed from a single source
    const rawSourceId = (req.body && req.body.sourceId) ?? (req.query && req.query.sourceId);
    if (rawSourceId === undefined || rawSourceId === null || rawSourceId === '' || typeof rawSourceId !== 'string') {
      return res.status(400).json({ error: 'sourceId is required' });
    }
    const deleteChannelSourceId: string = rawSourceId;

    // Same 0-7 cap softening as the PUT route — MeshCore allows higher idx.
    const sourceRowForType = await databaseService.sources.getSource(deleteChannelSourceId);
    const sourceType = sourceRowForType?.type ?? 'meshtastic_tcp';
    if (sourceType !== 'meshcore' && channelId > 7) {
      return res.status(400).json({ error: 'Invalid channel ID (0-7)' });
    }
    if (sourceType !== 'meshcore' && channelId === 0) {
      return res.status(400).json({ error: 'Cannot delete primary channel' });
    }

    // MM-SEC-4: per-channel write gate, on the source being deleted from.
    const channelResource = `channel_${channelId}` as import('../../types/permission.js').ResourceType;
    if (!req.user?.isAdmin && !(req.user && await hasPermission(req.user, channelResource, 'write', deleteChannelSourceId))) {
      return res.status(403).json({
        error: 'Insufficient permissions',
        code: 'FORBIDDEN',
        required: { resource: channelResource, action: 'write' },
      });
    }

    // Same as PUT, and after the permission gate for the same reason: an
    // ingest source has no slots to delete, and the Meshtastic branch below
    // would purge its messages (#5826).
    if (isMeshCoreMqttFedSourceType(sourceType)) {
      return refuseIngestSourceChannelWrite(res, deleteChannelSourceId);
    }

    if (sourceType === 'meshcore') {
      // MeshCore: push delete to the device first, then re-sync the DB.
      const _rawDel = sourceManagerRegistry.getManager(deleteChannelSourceId);
      const mcManager = _rawDel && isMeshCoreManager(_rawDel) ? _rawDel : null;
      if (!mcManager || typeof mcManager.deleteChannel !== 'function') {
        return fail(res, 503, 'SOURCE_NOT_CONNECTED', `No active MeshCore manager for source ${deleteChannelSourceId}. Connect the source and retry.`);
      }
      try {
        await mcManager.deleteChannel(channelId);
      } catch (deviceError) {
        logger.error(`⚠️ MeshCore: failed to delete channel ${channelId} on device:`, deviceError);
        return res.status(502).json({
          error: 'Failed to delete channel on MeshCore device',
          message: deviceError instanceof Error ? deviceError.message : String(deviceError),
        });
      }
      logger.debug(`🗑️ MeshCore: deleted channel ${channelId} on device + re-synced DB (source=${deleteChannelSourceId})`);
      return res.json({ success: true, message: `Channel ${channelId} deleted`, sourceId: deleteChannelSourceId });
    }

    // Meshtastic path.
    // Purge messages for this channel (scoped to the chosen source)
    const deletedCount = await databaseService.messages.purgeChannelMessages(channelId, deleteChannelSourceId);
    // Delete the channel record (scoped to the chosen source)
    await databaseService.channels.deleteChannel(channelId, deleteChannelSourceId);

    logger.debug(`🗑️ Deleted channel ${channelId} (source=${deleteChannelSourceId}): ${deletedCount} messages purged`);
    res.json({ success: true, message: `Channel ${channelId} deleted`, sourceId: deleteChannelSourceId, messagesDeleted: deletedCount });
  } catch (error) {
    logger.error('Error deleting channel:', error);
    res.status(500).json({ error: 'Failed to delete channel' });
  }
});

// Import a channel configuration to a specific slot
router.post('/:slotId/import', requireAuth(), requireSourceId('body'), async (req: Request, res: Response) => {
  try {
    const slotId = parseInt(req.params.slotId);
    if (isNaN(slotId) || slotId < 0 || slotId > 7) {
      return res.status(400).json({ error: 'Invalid slot ID. Must be between 0-7' });
    }

    // MM-SEC-4: per-channel write gate. Importing a channel into slot N
    // overwrites slot N — caller needs write permission for that slot on the
    // source being written (requireSourceId('body') validated it).
    const slotResource = `channel_${slotId}` as import('../../types/permission.js').ResourceType;
    if (!req.user?.isAdmin && !(req.user && await hasPermission(req.user, slotResource, 'write', req.body.sourceId as string))) {
      return res.status(403).json({
        error: 'Insufficient permissions',
        code: 'FORBIDDEN',
        required: { resource: slotResource, action: 'write' },
      });
    }

    const { channel, sourceId: importSourceId } = req.body;

    if (!channel || typeof channel !== 'object') {
      return res.status(400).json({ error: 'Invalid import data. Expected channel object' });
    }

    const { name, psk, role, uplinkEnabled, downlinkEnabled, positionPrecision, useAead } = channel;

    // Validate name type/length but allow empty string (parity with PUT /channels/:id;
    // Meshtastic protocol allows blank slot-0 names — display falls back to "Primary").
    if (typeof name !== 'string') {
      return res.status(400).json({ error: 'Channel name must be a string' });
    }

    if (name.length > 11) {
      return res.status(400).json({ error: 'Channel name must be 11 characters or less' });
    }

    // Validate role if provided (handle both null and undefined as "not provided")
    if (role !== null && role !== undefined) {
      if (typeof role !== 'number' || role < 0 || role > 2) {
        return res.status(400).json({ error: 'Channel role must be 0 (Disabled), 1 (Primary), or 2 (Secondary)' });
      }
    }

    // Validate positionPrecision if provided (handle both null and undefined as "not provided")
    if (positionPrecision !== null && positionPrecision !== undefined) {
      if (typeof positionPrecision !== 'number' || positionPrecision < 0 || positionPrecision > 32) {
        return res.status(400).json({ error: 'Position precision must be between 0-32 bits' });
      }
    }

    // Prepare the imported channel data
    // Normalize boolean values - handle both boolean (true/false) and numeric (1/0) formats
    const normalizeBoolean = (value: any, defaultValue: boolean = true): boolean => {
      if (value === undefined || value === null) {
        return defaultValue;
      }
      // Handle boolean values
      if (typeof value === 'boolean') {
        return value;
      }
      // Handle numeric values (0/1)
      if (typeof value === 'number') {
        return value !== 0;
      }
      // Handle string values ("true"/"false", "1"/"0")
      if (typeof value === 'string') {
        return value.toLowerCase() === 'true' || value === '1';
      }
      // Default to truthy check
      return !!value;
    };

    // Snapshot channels before change for message migration (per-source — #3712)
    const importScopedSourceId = typeof importSourceId === 'string' && importSourceId.length > 0
      ? importSourceId
      : undefined;
    const beforeSnapshot = await snapshotChannelsBeforeChange(importScopedSourceId);

    const importedChannelData = {
      id: slotId,
      name,
      psk: psk || undefined,
      role: role !== null && role !== undefined ? role : undefined,
      uplinkEnabled: normalizeBoolean(uplinkEnabled, true),
      downlinkEnabled: normalizeBoolean(downlinkEnabled, true),
      positionPrecision: positionPrecision !== null && positionPrecision !== undefined ? positionPrecision : undefined,
      // #5248: an export carries useAead; an older file without it keeps the
      // slot's stored flag (undefined = preserve in upsertChannel and in
      // setChannelConfig's read-modify-write).
      useAead: useAead !== null && useAead !== undefined ? normalizeBoolean(useAead, false) : undefined,
    };

    // Import channel to the specified slot in database (scoped to source — #3712)
    await databaseService.channels.upsertChannel(importedChannelData, importScopedSourceId);

    // Send channel configuration to THIS source's own Meshtastic device; skip
    // the push (row still saved) when the source has none (#5375).
    const importManager = resolveOwnMeshtasticManager(importSourceId);
    if (importManager) {
      try {
        await importManager.setChannelConfig(slotId, {
          name: importedChannelData.name,
          psk: importedChannelData.psk,
          role: importedChannelData.role,
          uplinkEnabled: importedChannelData.uplinkEnabled,
          downlinkEnabled: importedChannelData.downlinkEnabled,
          positionPrecision: importedChannelData.positionPrecision,
          useAead: importedChannelData.useAead,
        });
        logger.debug(`✅ Sent imported channel ${slotId} configuration to device`);
      } catch (deviceError) {
        logger.error(`⚠️ Failed to send imported channel ${slotId} config to device:`, deviceError);
        // Continue even if device update fails - database is updated
      }
    } else {
      logger.debug(`ℹ️ Channel ${slotId} imported for source ${importSourceId}; no local Meshtastic device, push skipped`);
    }

    // Migrate messages if channel PSK moved to a different slot (per-source — #3712)
    await migrateMessagesIfChannelsMoved(beforeSnapshot, importScopedSourceId);

    const importedChannel = await databaseService.channels.getChannelById(slotId, importScopedSourceId);
    logger.debug(`✅ Imported channel to slot ${slotId}: ${name}`);
    res.json({ success: true, channel: importedChannel });
  } catch (error) {
    logger.error('Error importing channel:', error);
    res.status(500).json({ error: 'Failed to import channel' });
  }
});

// Reorder device channel slots (drag-and-drop)
router.post('/reorder', requireAuth(), requireSourceId('body'), requireMeshtasticDeviceSource('body'), async (req: Request, res: Response) => {
  try {
    const { newOrder, sourceId: reorderSourceId } = req.body;

    // Validate: newOrder must be an array of 8 slot indices [0-7], each used exactly once
    if (!Array.isArray(newOrder) || newOrder.length !== 8) {
      return res.status(400).json({ error: 'newOrder must be an array of 8 slot indices' });
    }
    const sorted = [...newOrder].sort();
    if (sorted.some((v, i) => v !== i)) {
      return res.status(400).json({ error: 'newOrder must contain each slot index 0-7 exactly once' });
    }

    // Check if anything actually changed
    const isIdentity = newOrder.every((v: number, i: number) => v === i);
    if (isIdentity) {
      return res.json({ success: true, requiresReboot: false });
    }

    // MM-SEC-4: per-channel write gate. Reorder rewrites every slot whose
    // contents change; for each one, the caller must have write permission.
    // (Affected set is symmetric for permutations, so checking the destination
    // slots covers the source slots too.)
    if (!req.user?.isAdmin) {
      const affectedSlots = new Set<number>();
      for (let i = 0; i < newOrder.length; i++) {
        if (newOrder[i] !== i) {
          affectedSlots.add(i);
          affectedSlots.add(newOrder[i] as number);
        }
      }
      for (const slot of affectedSlots) {
        const slotResource = `channel_${slot}` as import('../../types/permission.js').ResourceType;
        if (!(req.user && await hasPermission(req.user, slotResource, 'write', reorderSourceId))) {
          return res.status(403).json({
            error: 'Insufficient permissions',
            code: 'FORBIDDEN',
            required: { resource: slotResource, action: 'write' },
            message: `Reorder requires write permission for every affected channel slot (missing: channel_${slot})`,
          });
        }
      }
    }

    // Resolve the target source manager first so the channel lookup below can
    // be scoped to THIS source. MeshCore and Meshtastic channels share the
    // `channels` table and both use slot ids 0-7, so an unscoped
    // getAllChannels() returns rows from every source; the slot-keyed Map then
    // collapses same-id rows and a MeshCore channel can win the slot being
    // reordered — silently overwriting a Meshtastic channel with a MeshCore
    // one (and vice-versa). Scoping to reorderManager.sourceId keeps the
    // reorder confined to the source the user is actually editing.
    const reorderManager = (resolveSourceManager(reorderSourceId));
    const reorderSourceScope = reorderManager.sourceId;

    const allChannels = await databaseService.channels.getAllChannels(reorderSourceScope);

    // Build the new channel configs based on the reorder mapping
    // newOrder[newSlot] = oldSlot — means "new slot i gets the channel from old slot newOrder[i]"
    const channelsBySlot = new Map(allChannels.map(ch => [ch.id, ch]));

    // Begin edit settings transaction
    logger.debug(`🔄 Beginning channel reorder: ${newOrder.join(',')}`);
    await reorderManager.beginEditSettings();
    // Pacing: device firmware silently drops admin packets that arrive too soon
    // after BeginEditSettings on TCP PhoneAPI. See /channels/import-config for details.
    await new Promise((resolve) => setTimeout(resolve, 2000));

    for (let newSlot = 0; newSlot < 8; newSlot++) {
      const oldSlot = newOrder[newSlot];
      if (oldSlot === newSlot) continue; // No change for this slot

      const sourceChannel = channelsBySlot.get(oldSlot);
      // Slot 0 is always primary, others secondary
      const role = newSlot === 0 ? 1 : (sourceChannel?.role === 1 ? 2 : (sourceChannel?.role ?? 0));

      if (sourceChannel && sourceChannel.role !== 0) {
        await reorderManager.setChannelConfig(newSlot, {
          name: sourceChannel.name || '',
          psk: sourceChannel.psk || undefined,
          role,
          uplinkEnabled: sourceChannel.uplinkEnabled ?? true,
          downlinkEnabled: sourceChannel.downlinkEnabled ?? true,
          positionPrecision: sourceChannel.positionPrecision ?? undefined,
          // The moved channel's own flag, NOT the target slot's (#5248).
          useAead: !!sourceChannel.useAead,
        });

        // Update database (scoped to this source; reorder is an authoritative
        // user write, so allow blank names to overwrite)
        await databaseService.channels.upsertChannel({
          id: newSlot,
          name: sourceChannel.name || '',
          psk: sourceChannel.psk,
          role,
          uplinkEnabled: sourceChannel.uplinkEnabled,
          downlinkEnabled: sourceChannel.downlinkEnabled,
          positionPrecision: sourceChannel.positionPrecision,
          useAead: !!sourceChannel.useAead,
        }, reorderSourceScope, { allowBlankName: true });
      } else {
        // Empty/disabled slot
        await reorderManager.setChannelConfig(newSlot, {
          name: '',
          psk: undefined,
          role: 0,
          useAead: false, // empty slot: don't inherit the old occupant's flag
        });
        await databaseService.channels.upsertChannel({
          id: newSlot,
          name: '',
          psk: null,
          role: 0,
          useAead: false,
        }, reorderSourceScope, { allowBlankName: true });
      }

      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    // Pacing: leave time for the last SetChannel to be processed before commit.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    // Commit to device
    await reorderManager.commitEditSettings();
    logger.debug(`✅ Channel reorder committed`);

    // Migrate messages — derive moves directly from newOrder mapping
    // newOrder[newSlot] = oldSlot, so messages on oldSlot should move to newSlot
    const moves: { from: number; to: number }[] = [];
    for (let newSlot = 0; newSlot < 8; newSlot++) {
      const oldSlot = newOrder[newSlot];
      if (oldSlot !== newSlot) {
        moves.push({ from: oldSlot, to: newSlot });
      }
    }
    if (moves.length > 0) {
      logger.debug(`📦 Channel reorder message migration: ${moves.map(m => `${m.from}→${m.to}`).join(', ')}`);
      try {
        await databaseService.messages.migrateMessagesForChannelMoves(moves, reorderSourceScope);
      } catch (error) {
        logger.error('📦 Failed to migrate messages after channel reorder:', error);
      }
      try {
        await databaseService.auth.migratePermissionsForChannelMoves(moves, reorderSourceScope);
        logger.debug(`🔑 Permission migration complete for channel reorder`);
      } catch (error) {
        logger.error('🔑 Failed to migrate permissions after channel reorder:', error);
      }
    }

    res.json({ success: true, requiresReboot: true });
  } catch (error) {
    logger.error('Error reordering channels:', error);
    res.status(500).json({ error: 'Failed to reorder channels' });
  }
});


// ---------------------------------------------------------------------------
// MeshCore channel share / import (#6257 P8a). One URL = one channel.
// ---------------------------------------------------------------------------

/** Base64 PSK -> 32 lowercase hex chars, or '' when it is not exactly 16 bytes. */
function pskToSecretHex(psk: string | null | undefined): string {
  if (!psk) return '';
  const bytes = Buffer.from(psk, 'base64');
  return bytes.length === 16 ? bytes.toString('hex') : '';
}

/** The source's stored slots plus the device's slot capacity. */
async function loadMeshcoreSlotView(
  sourceId: string,
  manager: MeshCoreManager,
): Promise<{ slots: MeshcoreSlotInfo[]; maxChannels: number | null }> {
  const rows = await databaseService.channels.getAllChannels(sourceId);
  const slots = rows.map((r) => ({ id: Number(r.id), name: r.name, secretHex: pskToSecretHex(r.psk) }));
  const max = manager.getLocalNode()?.maxChannels;
  return { slots, maxChannels: typeof max === 'number' && max > 0 ? max : null };
}

/** Serializes imports per source so two requests never pick the same free slot. */
const meshcoreImportLocks = new Map<string, Promise<unknown>>();
async function withMeshcoreImportLock<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
  const prev = meshcoreImportLocks.get(sourceId) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  meshcoreImportLocks.set(sourceId, run);
  try {
    return await run;
  } finally {
    if (meshcoreImportLocks.get(sourceId) === run) meshcoreImportLocks.delete(sourceId);
  }
}

function describeImportPlan(plan: MeshcoreImportPlan) {
  return plan.kind === 'full'
    ? { kind: plan.kind, maxChannels: plan.maxChannels }
    : { kind: plan.kind, slot: plan.slot };
}

// Decode Meshtastic or MeshCore channel URL for preview
router.post('/decode-url', requirePermission('configuration', 'read'), async (req: Request, res: Response) => {
  try {
    const { url } = req.body;

    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'URL is required' });
    }

    if (isMeshcoreChannelUrl(url)) {
      const result = await decodeMeshcoreChannelUrl(url);
      if (!result.ok) return fail(res, 400, `MESHCORE_URL_${result.code}`, result.message);
      const body: Record<string, unknown> = {
        protocol: 'meshcore',
        channels: [{ ...result.channel, derived: result.derived }],
      };
      // Optional target-slot preview. Slot occupancy is device detail, so it is
      // only computed for a caller who may write this source's configuration.
      const previewSourceId = (req.body as { sourceId?: unknown }).sourceId;
      if (typeof previewSourceId === 'string' && previewSourceId.length > 0) {
        const mgr = sourceManagerRegistry.getManager(previewSourceId);
        const allowed = req.user?.isAdmin || (req.user && await hasPermission(req.user, 'configuration', 'write', previewSourceId));
        if (allowed && mgr && isMeshCoreManager(mgr)) {
          const view = await loadMeshcoreSlotView(previewSourceId, mgr);
          body.target = describeImportPlan(planMeshcoreChannelImport(result.channel.secretHex, view.slots, view.maxChannels));
        }
      }
      return res.json(body);
    }

    const channelUrlService = (await import('../services/channelUrlService.js')).default;
    const decoded = channelUrlService.decodeUrl(url);

    if (!decoded) {
      return res.status(400).json({ error: 'Invalid or malformed Meshtastic URL' });
    }

    res.json(decoded);
  } catch (error) {
    logger.error('Error decoding channel URL:', error);
    res.status(500).json({ error: 'Failed to decode channel URL' });
  }
});

// Encode current configuration to Meshtastic URL
// MM-SEC (MISC-02 / #6058): the encoded URL embeds each channel's full AES PSK in
// its protobuf payload — key material that decrypts all traffic on the channel and
// lets the holder inject authenticated packets. Exporting it is a privileged action,
// so it requires `configuration:write`, not merely `:read`. The channel-listing
// endpoint masks PSKs for read-only callers; this endpoint must not hand them the
// raw key by a side door.
router.post('/encode-url', requireSourceId('body'), requireDeviceSourcePermission('configuration', 'write', 'body', 'channel sharing', { accept: 'config-capable' }), async (req: Request, res: Response) => {
  try {
    const { channelIds, includeLoraConfig } = req.body;
    const target = getConfigCapableTarget(req);

    if (!Array.isArray(channelIds)) {
      return res.status(400).json({ error: 'channelIds must be an array' });
    }

    if (target.protocol === 'meshcore') {
      // MeshCore shares ONE channel per URL. The URL reveals the secret, which
      // is why the gate above is configuration:write on THIS source (decision 6).
      if (channelIds.length !== 1 || !Number.isInteger(channelIds[0]) || channelIds[0] < 0) {
        return fail(res, 400, 'MESHCORE_SINGLE_CHANNEL', 'A MeshCore share URL holds exactly one channel; send one channel id.');
      }
      const row = await databaseService.channels.getChannelById(channelIds[0], target.sourceId);
      const secretHex = pskToSecretHex(row?.psk);
      if (!row || !secretHex) {
        return fail(res, 404, 'CHANNEL_NOT_FOUND', 'Channel not found, or it has no 16-byte secret to share.');
      }
      const encoded = encodeMeshcoreChannelUrl({
        name: row.name,
        secretHex,
        regionScope: (row as { scope?: string | null }).scope ?? null,
      });
      if (!encoded.ok) return fail(res, 400, `MESHCORE_URL_${encoded.code}`, encoded.message);
      return res.json({ url: encoded.url, protocol: 'meshcore' });
    }

    const { manager: encodeUrlManager, sourceId: encodeUrlSourceScope } = target;

    const channelUrlService = (await import('../services/channelUrlService.js')).default;

    // Get selected channels from database, scoped to this source. MeshCore and
    // Meshtastic channels share the `channels` table with the same slot ids, so
    // an unscoped getChannelById can return another source's row for the slot.
    const channelResults = await Promise.all(
      channelIds.map((id: number) => databaseService.channels.getChannelById(id, encodeUrlSourceScope))
    );
    const channels = channelResults
      .filter((ch): ch is NonNullable<typeof ch> => ch !== null)
      .map(ch => {
        logger.debug(`📡 Channel ${ch.id} from DB - name: "${ch.name}" (length: ${ch.name.length})`);
        return {
          psk: ch.psk ? ch.psk : 'none',
          name: ch.name, // Use the actual name from database (preserved from device)
          uplinkEnabled: ch.uplinkEnabled,
          downlinkEnabled: ch.downlinkEnabled,
          positionPrecision: ch.positionPrecision,
          useAead: !!ch.useAead,
        };
      });

    if (channels.length === 0) {
      return res.status(400).json({ error: 'No valid channels selected' });
    }

    // Get LoRa config if requested
    let loraConfig = undefined;
    if (includeLoraConfig) {
      logger.debug('📡 includeLoraConfig is TRUE, fetching device config...');
      const deviceConfig = await encodeUrlManager.getDeviceConfig();
      logger.debug('📡 Device config lora:', safeJson(deviceConfig?.lora, 2));
      if (deviceConfig?.lora) {
        loraConfig = {
          usePreset: deviceConfig.lora.usePreset,
          modemPreset: deviceConfig.lora.modemPreset,
          bandwidth: deviceConfig.lora.bandwidth,
          spreadFactor: deviceConfig.lora.spreadFactor,
          codingRate: deviceConfig.lora.codingRate,
          frequencyOffset: deviceConfig.lora.frequencyOffset,
          region: deviceConfig.lora.region,
          hopLimit: deviceConfig.lora.hopLimit,
          // Emit the device's actual txEnabled (issue #4294) — exports should
          // reflect the real radio state, not force TX on.
          txEnabled: deviceConfig.lora.txEnabled,
          txPower: deviceConfig.lora.txPower,
          channelNum: deviceConfig.lora.channelNum,
          sx126xRxBoostedGain: deviceConfig.lora.sx126xRxBoostedGain,
          configOkToMqtt: deviceConfig.lora.configOkToMqtt,
        };
        logger.debug('📡 LoRa config to encode:', safeJson(loraConfig, 2));
      } else {
        logger.warn('⚠️ Device config or lora config is missing');
      }
    } else {
      logger.debug('📡 includeLoraConfig is FALSE, skipping LoRa config');
    }

    const url = channelUrlService.encodeUrl(channels, loraConfig);

    if (!url) {
      return res.status(500).json({ error: 'Failed to encode URL' });
    }

    res.json({ url });
  } catch (error) {
    logger.error('Error encoding channel URL:', error);
    res.status(500).json({ error: 'Failed to encode channel URL' });
  }
});

/** Import one MeshCore channel from a share URL into the lowest free slot. */
async function importMeshcoreChannel(
  req: Request,
  res: Response,
  sourceId: string,
  manager: MeshCoreManager,
  url: string,
): Promise<Response> {
  const decoded = await decodeMeshcoreChannelUrl(url);
  if (!decoded.ok) return fail(res, 400, `MESHCORE_URL_${decoded.code}`, decoded.message);
  const share: MeshcoreChannelShare = decoded.channel;

  return withMeshcoreImportLock(sourceId, async () => {
    const view = await loadMeshcoreSlotView(sourceId, manager);
    const plan = planMeshcoreChannelImport(share.secretHex, view.slots, view.maxChannels);

    if (plan.kind === 'existing') {
      // Same secret already on the device: nothing to write.
      return res.json({
        success: true,
        protocol: 'meshcore',
        alreadyPresent: true,
        slot: plan.slot,
        imported: { channels: 0, channelDetails: [], loraConfig: false },
        requiresReboot: false,
      });
    }
    if (plan.kind === 'full') {
      return fail(res, 409, 'NO_FREE_CHANNEL_SLOT',
        `No free channel slot: slots 1-${plan.maxChannels - 1} are all in use. Delete a channel first.`);
    }

    // The same per-slot write gate PUT /channels/:id applies (MM-SEC-4).
    const slotResource = `channel_${plan.slot}` as import('../../types/permission.js').ResourceType;
    if (!req.user?.isAdmin && !(req.user && await hasPermission(req.user, slotResource, 'write', sourceId))) {
      return res.status(403).json({
        error: 'Insufficient permissions',
        code: 'FORBIDDEN',
        required: { resource: slotResource, action: 'write' },
      });
    }

    try {
      await manager.setChannel(plan.slot, share.name, share.secretHex, share.regionScope);
    } catch (deviceError) {
      logger.error(`MeshCore: failed to import channel into slot ${plan.slot}:`, deviceError);
      return fail(res, 502, 'DEVICE_WRITE_FAILED', 'Failed to write channel to MeshCore device', {
        message: deviceError instanceof Error ? deviceError.message : String(deviceError),
      });
    }
    return res.json({
      success: true,
      protocol: 'meshcore',
      alreadyPresent: false,
      slot: plan.slot,
      imported: { channels: 1, channelDetails: [{ index: plan.slot, name: share.name }], loraConfig: false },
      requiresReboot: false,
    });
  });
}

// Import configuration from URL
router.post('/import-config', requireSourceId('body'), requireDeviceSourcePermission('configuration', 'write', 'body', 'channel import', { accept: 'config-capable' }), async (req: Request, res: Response) => {
  try {
    const { url: configUrl } = req.body;
    const importTarget = getConfigCapableTarget(req);

    if (!configUrl || typeof configUrl !== 'string') {
      return res.status(400).json({ error: 'URL is required' });
    }

    const urlIsMeshcore = isMeshcoreChannelUrl(configUrl);
    if (importTarget.protocol === 'meshcore' || urlIsMeshcore) {
      if (importTarget.protocol !== 'meshcore') {
        return fail(res, 400, 'PROTOCOL_MISMATCH', 'This is a MeshCore channel URL; the target source is a Meshtastic device.');
      }
      if (!urlIsMeshcore) {
        return fail(res, 400, 'PROTOCOL_MISMATCH', 'The target source is MeshCore; import needs a meshcore://channel/add URL.');
      }
      return await importMeshcoreChannel(req, res, importTarget.sourceId, importTarget.manager, configUrl);
    }
    const { manager: configImportManager, sourceId: configSourceId } = importTarget;

    logger.info(`📥 Importing configuration from URL: ${configUrl}`);

    // Dynamically import channelUrlService
    const channelUrlService = (await import('../services/channelUrlService.js')).default;

    // Decode the URL to get channels and lora config
    const decoded = channelUrlService.decodeUrl(configUrl);

    if (!decoded || (!decoded.channels && !decoded.loraConfig)) {
      return res.status(400).json({ error: 'Invalid or empty configuration URL' });
    }

    logger.debug(`📥 Decoded ${decoded.channels?.length || 0} channels, LoRa config: ${!!decoded.loraConfig}`);

    // Begin edit settings transaction to batch all changes
    try {
      logger.debug(`🔄 Beginning edit settings transaction for import`);
      await configImportManager.beginEditSettings();
      // Allow device time to enter edit mode and ack back before sending config messages.
      // Empirically: 500ms is too short — device firmware silently drops the first
      // SetChannel that follows BeginEditSettings on TCP PhoneAPI under contention.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      logger.debug(`✅ Edit settings transaction started`);
    } catch (error) {
      logger.error(`❌ Failed to begin edit settings transaction:`, error);
      const errMsg = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to start configuration transaction: ${errMsg}`, { cause: error });
    }

    // Snapshot channels before change for message migration (per-source — #3712)
    const configScopedSourceId = typeof configSourceId === 'string' && configSourceId.length > 0
      ? configSourceId
      : undefined;
    const beforeSnapshot = await snapshotChannelsBeforeChange(configScopedSourceId);

    // Import channels FIRST (before LoRa config to avoid premature reboot)
    const importedChannels = [];
    if (decoded.channels && decoded.channels.length > 0) {
      for (let i = 0; i < decoded.channels.length; i++) {
        const channel = decoded.channels[i];
        try {
          logger.debug(`📥 Importing channel ${i}: ${channel.name || '(unnamed)'}`);

          // Determine role: if not specified, channel 0 is PRIMARY (1), others are SECONDARY (2)
          let role = channel.role;
          if (role === undefined) {
            role = i === 0 ? 1 : 2; // PRIMARY for channel 0, SECONDARY for others
          }

          // Write channel to device via Meshtastic manager
          await configImportManager.setChannelConfig(i, {
            name: channel.name || '',
            psk: channel.psk === 'none' ? undefined : channel.psk,
            role: role,
            uplinkEnabled: channel.uplinkEnabled,
            downlinkEnabled: channel.downlinkEnabled,
            positionPrecision: channel.positionPrecision,
            // The URL's ChannelSet replaces the channel, so its use_aead wins
            // (#5248); decodeUrl always sets it (proto3 default false).
            useAead: channel.useAead,
          });

          // Allow device time to process channel config before sending the next message
          await new Promise((resolve) => setTimeout(resolve, 1000));
          importedChannels.push({ index: i, name: channel.name || '(unnamed)' });
          logger.debug(`✅ Imported channel ${i}`);
        } catch (error) {
          logger.error(`❌ Failed to import channel ${i}:`, error);
          // Continue with other channels even if one fails
        }
      }
    }

    // Import LoRa config (part of transaction, won't trigger reboot yet)
    let loraImported = false;
    let requiresReboot = false;
    if (decoded.loraConfig) {
      try {
        logger.debug(`📥 Importing LoRa config:`, safeJson(decoded.loraConfig, 2));

        // Preserve the device's current txEnabled rather than importing the
        // URL's value (issue #4294) — this is a local-node import.
        //
        // setLoRaConfig sends the ENTIRE LoRaConfig struct to the device (whole
        // message replace, not a patch), and proto3 decodes an omitted bool as
        // false. So we can't just strip the key — that would silently reach the
        // radio as txEnabled=false and kill TX (the exact #1328 mechanism that
        // motivated the original, overly-broad force-true). Explicitly backfill
        // with the device's actual current value instead.
        const loraConfigToImport = {
          ...decoded.loraConfig,
          txEnabled: configImportManager.isTxEnabled(),
        };

        logger.debug(`📥 LoRa config import: txEnabled preserved from device = ${loraConfigToImport.txEnabled}`);
        await configImportManager.setLoRaConfig(loraConfigToImport);
        // LoRa config triggers heavier processing (frequency calculations, radio reconfiguration)
        // so allow extra time before committing
        await new Promise((resolve) => setTimeout(resolve, 1500));
        loraImported = true;
        requiresReboot = true; // LoRa config requires reboot when committed
        logger.debug(`✅ Imported LoRa config`);
      } catch (error) {
        logger.error(`❌ Failed to import LoRa config:`, error);
      }
    }

    // Migrate messages before device reboots — build "after" from decoded config
    // since the DB won't be updated until device reconnects
    if (decoded.channels && decoded.channels.length > 0) {
      const afterSnapshot = snapshotFromDecodedChannels(decoded.channels);
      const moves = detectChannelMoves(beforeSnapshot, afterSnapshot);
      if (moves.length > 0) {
        logger.debug(`📦 Detected channel move(s) from config import: ${moves.map(m => `${m.from}→${m.to}`).join(', ')}`);
        try {
          await databaseService.messages.migrateMessagesForChannelMoves(moves, configScopedSourceId);
          await migrateAutomationChannels(
            moves,
            (key) => databaseService.settings.getSetting(key),
            (key, value) => databaseService.settings.setSetting(key, value)
          );
          await migrateTracerouteChannelForMoves(moves, configScopedSourceId, databaseService);
        } catch (error) {
          logger.error('📦 Failed to migrate messages after config import:', error);
        }
      }
    }

    // Commit all changes (channels + LoRa config) as a single transaction
    // This will save everything to flash and trigger device reboot if needed
    try {
      logger.debug(
        `💾 Committing all configuration changes (${importedChannels.length} channels${
          loraImported ? ' + LoRa config' : ''
        })...`
      );
      await configImportManager.commitEditSettings();
      logger.info(`✅ Configuration changes committed successfully`);
    } catch (error) {
      logger.error(`❌ Failed to commit configuration changes:`, error);
    }

    res.json({
      success: true,
      imported: {
        channels: importedChannels.length,
        channelDetails: importedChannels,
        loraConfig: loraImported,
      },
      requiresReboot,
    });
  } catch (error) {
    logger.error('Error importing configuration:', error);
    const errMsg = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: `Failed to import configuration: ${errMsg}` });
  }
});

// Manual channel-database refresh. Refreshes ONE source's device: the
// `sourceId` in the body, or the primary Meshtastic source when it is omitted.
// The permission is checked on that source, and the count returned is that
// source's (it used to span every source when none was named, whatever the
// caller could read).
router.post('/refresh', requireDeviceSourcePermission('messages', 'write', 'body'), async (req: Request, res: Response) => {
  try {
    logger.debug('🔄 Manual channel refresh requested...');

    const { manager: chanRefreshManager, sourceId: chanRefreshSourceId } = getDeviceSourceTarget(req);
    // Trigger full node database refresh (includes channels)
    await chanRefreshManager.refreshNodeDatabase();

    const channelCount = await databaseService.channels.getChannelCount(chanRefreshSourceId);

    logger.debug(`✅ Channel refresh complete: ${channelCount} channels`);

    res.json({
      success: true,
      channelCount,
      message: `Refreshed ${channelCount} channels`,
    });
  } catch (error) {
    logger.error('❌ Failed to refresh channels:', error);
    fail(res, 500, 'INTERNAL_ERROR', 'Failed to refresh channel database', {
      details: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

export default router;
