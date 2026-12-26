/**
 * NodeDB maintenance operations (#3962 Phase 4.2a PR2 §4f).
 *
 * Extracted from MeshtasticManager: purging/refreshing the connected radio's
 * on-device NodeDB, removing a single node from it, and mapping DB node rows
 * into the API-facing `DeviceInfo` shape.
 *
 * Import-cycle discipline (task42a_spec.md §3): this file takes the owning
 * manager as a constructor-injected `import type` reference — never a static
 * value import of MeshtasticManager. `purgeNodeDb`/`sendRemoveNode`/
 * `refreshNodeDatabase` need a few pieces of manager state
 * (`isConnected`/`transport`/`localNodeInfo`/`deviceNodeNums`) that are
 * `private` on MeshtasticManager; three narrow public accessors were added
 * to the manager to bridge that (`isDeviceConnected`, `isTransportReady`,
 * `sendLocalAdminPacket`, `removeDeviceNodeNum`) rather than widening the
 * fields themselves or touching the protobuf-dispatch code that also writes
 * `deviceNodeNums` (out of scope per spec §10).
 *
 * `isNodeInDeviceDb`/`getDeviceNodeNums` were NOT moved here (they stay on
 * MeshtasticManager) — see the PR2 report for why: `deviceNodeNums` is
 * written by several protobuf-dispatch methods
 * (`handleConnected`/`processNodeInfoMessageProtobuf`/
 * `processNodeInfoProtobuf`/`pushContactToRadio`), which are explicitly
 * out-of-scope for this PR, so the Set stays manager-owned; only the single
 * `.delete()` call from `sendRemoveNode` was bridged via a narrow accessor.
 */
import type { MeshtasticManager, DeviceInfo } from '../meshtasticManager.js';
import databaseService from '../../services/database.js';
import { ALL_SOURCES } from '../../db/repositories/index.js';
import type { DbNode } from '../../db/types.js';
import { mergeNodesAcrossSources } from '../utils/mergeNodesAcrossSources.js';
import protobufService from '../protobufService.js';
import { logger } from '../../utils/logger.js';
import { firmwareFields } from '../utils/dbNodeMapper.js';

/**
 * The unified node list for a caller who may see only some rows.
 *
 * `getAllNodesAsync()` with no source reads every source and merges the rows
 * per node. For a caller who is not an admin that merge must be built only
 * from rows they may see, or one source's name, position or flags reach them
 * through the merged row. So: read the listed sources, pass each row through
 * `keep` (which drops it or returns the row to use, with anything the caller
 * may not see removed), and only then merge. Telemetry is read from the
 * sources of the rows kept.
 */
export async function loadVisibleNodesAcrossSources(
  sources: typeof ALL_SOURCES | readonly string[],
  keep: (row: DbNode) => DbNode | null,
): Promise<DeviceInfo[]> {
  const rows = await databaseService.nodes.getAllNodes(sources);
  const kept: DbNode[] = [];
  for (const row of rows) {
    const visible = keep(row);
    if (visible) kept.push(visible);
  }
  if (kept.length === 0) return [];
  const keptSources = [...new Set(kept.map((row) => (row as { sourceId?: string | null }).sourceId).filter((id): id is string => !!id))];
  const [uptimeSamples, noiseFloorMap] = await Promise.all([
    databaseService.telemetry.getLatestTelemetrySampleForAllNodes('uptimeSeconds', keptSources),
    databaseService.telemetry.getLatestTelemetryValueForAllNodes('noiseFloor', keptSources),
  ]);
  return mergeNodesAcrossSources(kept).map((node) => {
    const uptime = uptimeSamples.get(node.nodeId);
    return mapDbNodeToDeviceInfo(node, uptime?.value, noiseFloorMap.get(node.nodeId), uptime?.timestamp);
  });
}

/**
 * Convert a raw DB node row into the `DeviceInfo` shape used throughout the
 * API/frontend. Pure — no manager state is referenced.
 *
 * BIGINT rule (CLAUDE.md multi-DB): `node.nodeNum` arrives here already
 * coerced to a plain JS `number` — `NodesRepository.getAllNodes()` runs
 * every row through `normalizeBigInts()` before this function ever sees it,
 * so no `Number(...)` coercion belongs in this function itself. Preserved
 * verbatim from the pre-extraction `MeshtasticManager.mapDbNodeToDeviceInfo`.
 */
export function mapDbNodeToDeviceInfo(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- relocated verbatim; `node` is an untyped Drizzle row shape, same as the pre-extraction manager method
  node: any,
  uptimeSeconds?: number,
  noiseFloor?: number,
  /** Epoch ms of the latest device-metrics telemetry sample (#5033). */
  telemetryTimestamp?: number,
): DeviceInfo {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- relocated verbatim; the function assigns fields (isFavorite, keyIsLowEntropy, etc.) beyond the DeviceInfo interface, same as the pre-extraction manager method
  const deviceInfo: any = {
    nodeNum: node.nodeNum,
    user: {
      id: node.nodeId,
      longName: node.longName || '',
      shortName: node.shortName || '',
      hwModel: node.hwModel,
      publicKey: node.publicKey,
      macaddr: node.macaddr ?? undefined,
    },
    deviceMetrics: {
      batteryLevel: node.batteryLevel,
      voltage: node.voltage,
      channelUtilization: node.channelUtilization,
      airUtilTx: node.airUtilTx,
      // #6675: the newest telemetry sample, else the row's copy, which
      // outlives the 7-day telemetry purge.
      uptimeSeconds: uptimeSeconds ?? node.uptimeSeconds ?? undefined,
      noiseFloor
    },
    lastHeard: node.lastHeard,
    // #5390: Unix seconds, like lastHeard. Absent = never stamped (unknown).
    // Keep in lock-step with the twin in utils/dbNodeMapper.ts.
    firstHeard: node.firstHeard != null ? Number(node.firstHeard) : undefined,
    snr: node.snr,
    rssi: node.rssi
  };

  Object.assign(deviceInfo, firmwareFields(node)); // #6950

  // #5033: how long the node's telemetry module has been quiet. Only set when
  // the node has ever reported device metrics — "never sent any" must stay
  // distinguishable from "sent some, then stopped".
  if (telemetryTimestamp !== null && telemetryTimestamp !== undefined) {
    deviceInfo.telemetryTimestamp = telemetryTimestamp;
  }

  // Add role if it exists
  if (node.role !== null && node.role !== undefined) {
    deviceInfo.user.role = node.role.toString();
  }

  // Add hopsAway if it exists
  if (node.hopsAway !== null && node.hopsAway !== undefined) {
    deviceInfo.hopsAway = node.hopsAway;
  }

  // Status Message (#4818): the node's self-broadcast status (NODE_STATUS_APP).
  // null when the node cleared it — omit rather than send null so the client's
  // "has a status?" check is a simple truthiness test.
  if (node.nodeStatus) {
    deviceInfo.nodeStatus = node.nodeStatus;
    deviceInfo.nodeStatusUpdatedAt = node.nodeStatusUpdatedAt ?? undefined;
  }

  // Add lastMessageHops if it exists (for "All messages" hop calculation mode)
  if (node.lastMessageHops !== null && node.lastMessageHops !== undefined) {
    deviceInfo.lastMessageHops = node.lastMessageHops;
  }

  // Add viaMqtt if it exists
  if (node.viaMqtt !== null && node.viaMqtt !== undefined) {
    deviceInfo.viaMqtt = Boolean(node.viaMqtt);
  }

  // Add isStoreForwardServer if it exists
  if (node.isStoreForwardServer !== null && node.isStoreForwardServer !== undefined) {
    deviceInfo.isStoreForwardServer = Boolean(node.isStoreForwardServer);
  }

  // Add isFavorite if it exists
  if (node.isFavorite !== null && node.isFavorite !== undefined) {
    deviceInfo.isFavorite = Boolean(node.isFavorite);
  }

  // Add favoriteLocked if it exists
  if (node.favoriteLocked !== null && node.favoriteLocked !== undefined) {
    deviceInfo.favoriteLocked = Boolean(node.favoriteLocked);
  }

  // #5923: admin-pinned channel
  if (node.channelLocked !== null && node.channelLocked !== undefined) {
    deviceInfo.channelLocked = Boolean(node.channelLocked);
  }

  // #3549 / #5952: per-node "Hide from Map". The server already drops a hidden
  // node's marker, but without this line the client never learned the flag:
  // the Messages tab's Show on Map / Hide from Map button showed the wrong
  // state after a reload, and the Nodes list could not filter hidden nodes.
  if (node.hideFromMap !== null && node.hideFromMap !== undefined) {
    deviceInfo.hideFromMap = Boolean(node.hideFromMap);
  }

  // #3921: free-text per-node notes. The twin in utils/dbNodeMapper.ts already
  // carries this, but this copy (which serves /api/poll and /api/nodes for
  // Meshtastic sources) did not. The note saved fine, yet no other browser or
  // reload ever received it: they showed an empty box, and the next Save from
  // there overwrote the stored note with whatever was typed into it.
  if (node.notes !== null && node.notes !== undefined) {
    deviceInfo.notes = node.notes;
  }

  // Add isIgnored if it exists
  if (node.isIgnored !== null && node.isIgnored !== undefined) {
    deviceInfo.isIgnored = Boolean(node.isIgnored);
  }

  // Add isUnmessagable / isLicensed if they exist (#3684). Without these
  // the client never learns a remote node is unmessagable, so the DM UI
  // (NodesTab DM button, MessagesTab compose) fails open for them (#3755).
  if (node.isUnmessagable !== null && node.isUnmessagable !== undefined) {
    deviceInfo.isUnmessagable = Boolean(node.isUnmessagable);
  }
  if (node.isLicensed !== null && node.isLicensed !== undefined) {
    deviceInfo.isLicensed = Boolean(node.isLicensed);
  }

  // #5317: imported from a contact URL and not yet heard. Carried through so
  // the node list can badge it — an imported row is otherwise identical to a
  // node that has simply gone quiet.
  if (node.importedAt !== null && node.importedAt !== undefined) {
    deviceInfo.importedAt = Number(node.importedAt);
  }

  // Add channel if it exists
  if (node.channel !== null && node.channel !== undefined) {
    deviceInfo.channel = node.channel;
  }

  // Add mobile flag if it exists (pre-computed during packet processing)
  if (node.mobile !== null && node.mobile !== undefined) {
    deviceInfo.mobile = node.mobile;
  }

  // Add security fields for low-entropy and duplicate key detection
  if (node.keyIsLowEntropy !== null && node.keyIsLowEntropy !== undefined) {
    deviceInfo.keyIsLowEntropy = Boolean(node.keyIsLowEntropy);
  }
  if (node.duplicateKeyDetected !== null && node.duplicateKeyDetected !== undefined) {
    deviceInfo.duplicateKeyDetected = Boolean(node.duplicateKeyDetected);
  }
  if (node.keySecurityIssueDetails) {
    deviceInfo.keySecurityIssueDetails = node.keySecurityIssueDetails;
  }

  // Add position if coordinates exist
  if (node.latitude && node.longitude) {
    deviceInfo.position = {
      latitude: node.latitude,
      longitude: node.longitude,
      altitude: node.altitude
    };
  }

  // Add position precision fields for accuracy circles
  if (node.positionPrecisionBits !== null && node.positionPrecisionBits !== undefined) {
    deviceInfo.positionPrecisionBits = node.positionPrecisionBits;
  }
  // Server rx time of the last position update, in ms (#4662).
  if (node.positionTimestamp !== null && node.positionTimestamp !== undefined) {
    deviceInfo.positionTimestamp = node.positionTimestamp;
  }
  if (node.positionGpsAccuracy !== null && node.positionGpsAccuracy !== undefined) {
    deviceInfo.positionGpsAccuracy = node.positionGpsAccuracy;
  }
  if (node.positionLocationSource !== null && node.positionLocationSource !== undefined) {
    deviceInfo.positionLocationSource = node.positionLocationSource;
  }

  // Add position override fields
  if (node.positionOverrideEnabled !== null && node.positionOverrideEnabled !== undefined) {
    deviceInfo.positionOverrideEnabled = Boolean(node.positionOverrideEnabled);
  }
  if (node.latitudeOverride !== null && node.latitudeOverride !== undefined) {
    deviceInfo.latitudeOverride = node.latitudeOverride;
  }
  if (node.longitudeOverride !== null && node.longitudeOverride !== undefined) {
    deviceInfo.longitudeOverride = node.longitudeOverride;
  }
  if (node.altitudeOverride !== null && node.altitudeOverride !== undefined) {
    deviceInfo.altitudeOverride = node.altitudeOverride;
  }
  if (node.positionOverrideIsPrivate !== null && node.positionOverrideIsPrivate !== undefined) {
    deviceInfo.positionOverrideIsPrivate = Boolean(node.positionOverrideIsPrivate);
  }

  // Add remote admin fields
  if (node.hasRemoteAdmin !== null && node.hasRemoteAdmin !== undefined) {
    deviceInfo.hasRemoteAdmin = Boolean(node.hasRemoteAdmin);
    logger.debug(`🔍 Node ${node.nodeNum} hasRemoteAdmin: ${node.hasRemoteAdmin}`);
  }
  if (node.lastRemoteAdminCheck !== null && node.lastRemoteAdminCheck !== undefined) {
    deviceInfo.lastRemoteAdminCheck = node.lastRemoteAdminCheck;
  }
  if (node.remoteAdminMetadata) {
    deviceInfo.remoteAdminMetadata = node.remoteAdminMetadata;
    logger.debug(`🔍 Node ${node.nodeNum} has remoteAdminMetadata`);
  }

  // #5101 / #4240: the client's transport classifier reads these. Without
  // them the per-source views fell back to viaMqtt alone (no UDP, no decay).
  // Number() because PG may return BIGINT strings for these columns.
  for (const key of ['transportMechanism', 'transportLastRf', 'transportLastMqtt', 'transportLastUdp'] as const) {
    if (node[key] !== null && node[key] !== undefined) deviceInfo[key] = Number(node[key]);
  }

  // #5364/#5365: likely-aircraft classification. Absent = never classified /
  // unknown / detection off for this source.
  if (node.likelyAircraft !== null && node.likelyAircraft !== undefined) {
    deviceInfo.likelyAircraft = Boolean(node.likelyAircraft);
  }
  if (node.aircraftBasis !== null && node.aircraftBasis !== undefined) {
    deviceInfo.aircraftBasis = node.aircraftBasis;
  }
  if (node.groundElevation !== null && node.groundElevation !== undefined) {
    deviceInfo.groundElevation = node.groundElevation;
  }
  if (node.heightAboveGround !== null && node.heightAboveGround !== undefined) {
    deviceInfo.heightAboveGround = node.heightAboveGround;
  }
  // #5364/#5365 Phase 2: aged-out and "confirmed fixed" marks. Absent = not set.
  if (node.aircraftAgedOutAt !== null && node.aircraftAgedOutAt !== undefined) {
    deviceInfo.aircraftAgedOutAt = Number(node.aircraftAgedOutAt);
  }
  if (node.aircraftFixedAt !== null && node.aircraftFixedAt !== undefined) {
    deviceInfo.aircraftFixedAt = Number(node.aircraftFixedAt);
  }
  // #5715: manual aircraft mark.
  if (node.aircraftManualMark === 'not_aircraft' || node.aircraftManualMark === 'aircraft') {
    deviceInfo.aircraftManualMark = node.aircraftManualMark;
    if (node.aircraftManualMarkAt !== null && node.aircraftManualMarkAt !== undefined) {
      deviceInfo.aircraftManualMarkAt = Number(node.aircraftManualMarkAt);
    }
    if (node.aircraftManualMarkBy !== null && node.aircraftManualMarkBy !== undefined) {
      deviceInfo.aircraftManualMarkBy = Number(node.aircraftManualMarkBy);
    }
  }

  return deviceInfo;
}

export class NodeDbMaintenanceService {
  constructor(private readonly mgr: MeshtasticManager) {}

  /**
   * Cross-source-aware node listing. Moved verbatim from
   * `MeshtasticManager.getAllNodesAsync` — no manager-state coupling beyond
   * the (now module-level) `mapDbNodeToDeviceInfo`.
   */
  async getAllNodesAsync(sourceId?: string): Promise<DeviceInfo[]> {
    // The uptime query now returns the sample's timestamp alongside its value
    // (#5033), so telemetry-recency costs no extra round trip.
    const [uptimeSamples, noiseFloorMap] = await Promise.all([
      databaseService.telemetry.getLatestTelemetrySampleForAllNodes('uptimeSeconds', sourceId),
      databaseService.telemetry.getLatestTelemetryValueForAllNodes('noiseFloor', sourceId),
    ]);
    // intentional cross-source when sourceId omitted: caller wants unified view across all sources
    const dbNodes = await databaseService.nodes.getAllNodes(sourceId ?? ALL_SOURCES);
    // Without a sourceId the caller wants the unified view, so collapse the
    // per-source rows into one entry per nodeNum. Issue #3135.
    const effective = sourceId ? dbNodes : mergeNodesAcrossSources(dbNodes);
    return effective.map(node => {
      const uptime = uptimeSamples.get(node.nodeId);
      return mapDbNodeToDeviceInfo(
        node,
        uptime?.value,
        noiseFloorMap.get(node.nodeId),
        uptime?.timestamp,
      );
    });
  }

  /**
   * Ask the connected radio to purge its on-device NodeDB. Local TCP
   * connections don't require a session passkey (only remote/mesh admin
   * operations do).
   */
  async purgeNodeDb(seconds: number = 0): Promise<void> {
    if (!this.mgr.isTransportReady()) {
      throw new Error('Not connected to Meshtastic node');
    }

    try {
      logger.debug(`⚙️ Sending purge node database command: will purge in ${seconds} seconds`);
      // NOTE: Session passkeys are only required for REMOTE admin operations (admin messages sent to other nodes via mesh).
      // For local TCP connections to the device itself, no session passkey is needed.
      const localNodeNum = this.mgr.getLocalNodeInfo()?.nodeNum;
      const purgeMsg = protobufService.createPurgeNodeDbMessage(seconds);
      const adminPacket = protobufService.createAdminPacket(purgeMsg, localNodeNum || 0, localNodeNum);

      await this.mgr.sendLocalAdminPacket(adminPacket);
      logger.debug('⚙️ Sent purge node database admin message (local operation, no session passkey required)');
    } catch (error) {
      logger.error('❌ Error sending purge node database command:', error);
      throw error;
    }
  }

  /**
   * Remove a single node from the connected radio's on-device NodeDB via an
   * admin `remove_by_nodenum` command, and drop it from the manager's
   * in-memory `deviceNodeNums` tracking so the UI's "not in device DB"
   * warning appears immediately (before the radio re-reports its DB).
   */
  async sendRemoveNode(nodeNum: number): Promise<void> {
    if (!this.mgr.isTransportReady()) {
      throw new Error('Not connected to Meshtastic node');
    }

    const localNodeInfo = this.mgr.getLocalNodeInfo();
    if (!localNodeInfo) {
      throw new Error('Local node information not available');
    }

    try {
      // For local TCP connections, try sending without session passkey first
      // (there's a known bug where session keys don't work properly over TCP)
      logger.debug(`🗑️ Attempting to remove node ${nodeNum} (!${nodeNum.toString(16).padStart(8, '0')}) from device NodeDB`);
      const removeNodeMsg = protobufService.createRemoveNodeMessage(nodeNum, new Uint8Array()); // empty passkey
      const adminPacket = protobufService.createAdminPacket(removeNodeMsg, localNodeInfo.nodeNum, localNodeInfo.nodeNum); // send to local node

      await this.mgr.sendLocalAdminPacket(adminPacket);
      logger.debug(`✅ Sent remove_by_nodenum admin command for node ${nodeNum} (!${nodeNum.toString(16).padStart(8, '0')})`);

      // Remove from device node tracking so the UI shows the "not in device DB" warning
      this.mgr.removeDeviceNodeNum(nodeNum);
    } catch (error) {
      logger.error('❌ Error sending remove node admin message:', error);
      throw error;
    }
  }

  /**
   * Manually refresh the node database: (re)connect if needed, clear the
   * `localNodeInfo` lock so fresh MyNodeInfo/NodeInfo can update it, then
   * request want_config_id + (1s later) all module configs.
   */
  async refreshNodeDatabase(): Promise<void> {
    logger.debug('🔄 Manually refreshing node database...');

    if (!this.mgr.isDeviceConnected()) {
      logger.debug('⚠️ Not connected, attempting to reconnect...');
      await this.mgr.connect();
    }

    // Clear isLocked so processMyNodeInfo can run (updates hwModel, rebootCount, etc.)
    // and processNodeInfoProtobuf can update localNodeInfo with fresh names.
    // The whole point of a manual refresh is to get fresh data from the device.
    const localNodeInfo = this.mgr.getLocalNodeInfo();
    if (localNodeInfo) {
      localNodeInfo.isLocked = false;
      logger.debug('🔓 Cleared localNodeInfo lock for config refresh');
    }

    // Send want_config_id to trigger node to send updated info
    await this.mgr.sendWantConfigId();

    // Also request all module configs to get fresh telemetry, mqtt, etc.
    setTimeout(async () => {
      try {
        logger.debug('📦 Requesting fresh module configs...');
        await this.mgr.requestAllModuleConfigs();
      } catch (error) {
        logger.error('❌ Failed to request module configs during refresh:', error);
      }
    }, 1000);
  }
}
