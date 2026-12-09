/**
 * Favorites management (#3962 Phase 4.2a PR4 §4c).
 *
 * Extracted from MeshtasticManager: firmware favorites-support detection,
 * sending set/remove-favorite admin commands (fire-and-forget and
 * await-ack), and the auto-favorite check/sweep that (un)favorites 0-hop
 * nodes automatically.
 *
 * Wiring choice — `AdminTransactionService` is injected DIRECTLY (as a
 * second constructor arg), not reached via `this.mgr.sendAdminCommand(...)`:
 * `sendFavoriteNodeAwaitAck` is a pure request/response correlation with the
 * ack service and has no other manager-level side effects, so bouncing
 * through the manager's thin delegate would only add a hop with no
 * behavioral difference (the delegate just forwards to the same service
 * instance). Direct injection also decouples this service's construction
 * from the manager continuing to expose those delegates unchanged — spec §4e
 * (PR5, out of scope here) will add several more `AdminTransactionService`
 * consumers on the manager itself, and this service shouldn't need to change
 * if that surface moves around.
 *
 * Deviation from spec §4c's field list — `favoritesSupportCache` and
 * `autoFavoritingNodes` are NOT physically moved here, unlike
 * `autoFavoriteSweepRunning` (which IS a private field on this service).
 * Both are still poked directly by pinned tests that this PR must leave
 * unchanged (`meshtasticManager.favoritesSupport.test.ts` reads/relies on
 * `(mgr as any).favoritesSupportCache`; `meshtasticManager.passiveMode.test.ts`
 * seeds/asserts the same field across `handleDisconnected()`;
 * `meshtasticManager.autoFavorite.perSource.test.ts` resets
 * `manager.autoFavoritingNodes` directly between cases). Moving the fields
 * would silently desync those tests' direct pokes from the state this
 * service actually reads. Same rationale as `deviceNodeNums` staying on the
 * manager for `nodeDbMaintenanceService` — the fields stay put, bridged via
 * narrow accessors (`getFavoritesSupportCache`/`setFavoritesSupportCache`,
 * `isAutoFavoritingNode`/`addAutoFavoritingNode`/`removeAutoFavoritingNode`).
 * The three call sites that reset `favoritesSupportCache` outside these
 * methods (disconnect x2, firmware-metadata update) are untouched — they
 * still write the manager's own field directly, so no accessor was needed
 * for them.
 *
 * `checkAutoFavorite`/`autoFavoriteSweep` call `this.mgr.supportsFavorites()`
 * / `this.mgr.sendFavoriteNode()` / `this.mgr.sendRemoveFavoriteNode()`
 * (the manager's public delegates) rather than their own sibling methods
 * (`this.supportsFavorites()` etc.) on this service. Before extraction all
 * of these lived on one class, so `meshtasticManager.autoFavorite.perSource
 * .test.ts` monkey-patches `manager.sendFavoriteNode`/
 * `manager.sendRemoveFavoriteNode`/`manager.supportsFavorites` directly and
 * relies on `checkAutoFavorite`/`autoFavoriteSweep` (also on the manager back
 * then) picking up the override via `this.`. Routing through `this.mgr.*`
 * preserves that seam post-extraction; `sendFavoriteNode`/
 * `sendRemoveFavoriteNode`/`sendFavoriteNodeAwaitAck` themselves still call
 * their own `this.supportsFavorites()` since nothing monkey-patches through
 * them.
 *
 * Import-cycle discipline (task42a_spec.md §3): constructor-injected
 * `import type` references, never a static value import. `parseFirmwareVersion`
 * and `localNodeSettingKey` are `private` on MeshtasticManager and shared with
 * unmoved manager code (`firmwareVersionAtLeast`/many other call sites), so
 * — same pattern as `logOutgoingPacket` in `adminTransactionService.ts` and
 * `replaceAnnouncementTokens` in `autoAnnounceService.ts` — they were widened
 * from `private` to (default) public rather than duplicated or narrowly
 * wrapped.
 */
import type { MeshtasticManager } from '../meshtasticManager.js';
import type { AdminTransactionService } from './adminTransactionService.js';
import databaseService from '../../services/database.js';
import protobufService from '../protobufService.js';
import { DeviceRole } from '../../constants/index.js';
import { checkAddContact } from './addContactGuard.js';
import { isAutoFavoriteEligible } from '../constants/autoFavorite.js';
import { logger } from '../../utils/logger.js';
import { normalizeLikelyAircraft } from '../../utils/aircraftClassification.js';
import { BROADCAST_NODE_NUM } from '../../utils/broadcastNode.js';
import {
  parseAircraftStrikes,
  applyAircraftStrike,
  AIRCRAFT_STRIKES_TO_REMOVE,
  type AircraftStrikes,
} from './autoFavoriteAircraftStrikes.js';

export class FavoritesService {
  private autoFavoriteSweepRunning = false;  // Prevent concurrent sweep operations

  constructor(
    private readonly mgr: MeshtasticManager,
    private readonly adminTx: AdminTransactionService,
  ) {}

  /**
   * Check if the local device firmware supports favorites feature (>= 2.7.0)
   * Result is cached to avoid redundant parsing and version comparisons
   */
  supportsFavorites(): boolean {
    const firmwareVersion = this.mgr.getLocalNodeInfo()?.firmwareVersion;

    // Firmware version not known yet (e.g. DeviceMetadata not received). Return
    // false but DO NOT cache it — otherwise the `false` sticks even after the
    // version is populated through a path that doesn't clear the cache.
    if (!firmwareVersion) {
      logger.debug('⚠️ Firmware version unknown, cannot determine favorites support');
      return false;
    }

    // Cache hit only when it was computed from the current firmware version.
    const cache = this.mgr.getFavoritesSupportCache();
    if (cache?.version === firmwareVersion) {
      return cache.result;
    }

    const version = this.mgr.parseFirmwareVersion(firmwareVersion);
    if (!version) {
      logger.debug(`⚠️ Could not parse firmware version: ${firmwareVersion}`);
      this.mgr.setFavoritesSupportCache({ version: firmwareVersion, result: false });
      return false;
    }

    // Favorites feature added in 2.7.0
    const supportsFavorites = version.major > 2 || (version.major === 2 && version.minor >= 7);

    if (!supportsFavorites) {
      logger.debug(`ℹ️ Firmware ${firmwareVersion} does not support favorites (requires >= 2.7.0)`);
    } else {
      logger.debug(`✅ Firmware ${firmwareVersion} supports favorites`);
    }

    this.mgr.setFavoritesSupportCache({ version: firmwareVersion, result: supportsFavorites });
    return supportsFavorites;
  }

  /**
   * Build an AddContact admin message for the favorited node from the user
   * data MeshMonitor already holds (#6153), or null when `checkAddContact`
   * says it is not safe to send (no key, a flagged key mismatch, a missing
   * name, or an unknown role). The caller then sends set_favorite_node alone.
   *
   * add_contact replaces the target's stored user record with this source's
   * copy. For a remote target that copy can be older than the target's own
   * (say the node became a ROUTER and the target heard it first); the check
   * can't see that, so the stored row is trusted once it is complete.
   */
  async buildFavoritedContactMessage(
    nodeNum: number,
    sessionPasskey: Uint8Array,
  ): Promise<Uint8Array | null> {
    const node = await databaseService.nodes.getNode(nodeNum, this.mgr.sourceId);
    if (!node) return null;

    const check = checkAddContact({ ...node, nodeNum });
    if (!check.ok) {
      logger.debug(`📇 No add_contact for ${nodeNum} (!${nodeNum.toString(16).padStart(8, '0')}) before favoriting: ${check.reason}`);
      return null;
    }
    return protobufService.createAddContactMessage(check.contact, sessionPasskey);
  }

  /**
   * Decide whether a set_favorite_node follow-up is needed after add_contact
   * (#6153). Firmware `addFromContact` sets the favorite flag itself for most
   * roles, but deliberately skips it for CLIENT_BASE (NodeDB.cpp:3848-3853).
   * Send the follow-up only when the administered radio's role is CLIENT_BASE,
   * or when MeshMonitor does not know its role (so we cannot assume add_contact
   * set it). For every other known role, add_contact alone sets the favorite —
   * skip the extra admin packet.
   */
  private async needsSetFavoriteFollowup(destNode: number): Promise<boolean> {
    const node = await databaseService.nodes.getNode(destNode, this.mgr.sourceId);
    const role = node?.role;
    return role == null || role === DeviceRole.CLIENT_BASE;
  }

  /**
   * Send admin message to set a node as favorite on the device
   */
  async sendFavoriteNode(nodeNum: number, destinationNodeNum?: number): Promise<void> {
    if (!this.mgr.isTransportReady()) {
      throw new Error('Not connected to Meshtastic node');
    }

    // Check firmware version support
    if (!this.supportsFavorites()) {
      throw new Error('FIRMWARE_NOT_SUPPORTED');
    }

    const localNodeNum = this.mgr.getLocalNodeInfo()?.nodeNum || 0;
    const destNode = destinationNodeNum || localNodeNum;
    const isRemote = destNode !== localNodeNum && destNode !== 0;

    try {
      let sessionPasskey: Uint8Array = new Uint8Array();
      if (isRemote) {
        const cached = this.mgr.getSessionPasskey(destNode);
        if (cached) {
          sessionPasskey = cached;
        } else {
          const requested = await this.mgr.requestRemoteSessionPasskey(destNode);
          if (!requested) throw new Error(`Failed to obtain session passkey for remote node ${destNode}`);
          sessionPasskey = requested;
        }
      }

      // #6153: create the NodeDB entry first so set_favorite_node is not a
      // no-op on a target that doesn't yet hold this node. addFromContact also
      // sets the favorite flag itself for most roles. Never make favorites
      // worse than today — if add_contact fails, warn and still send
      // set_favorite_node.
      let addContactSent = false;
      const contactMsg = await this.buildFavoritedContactMessage(nodeNum, sessionPasskey);
      if (contactMsg) {
        try {
          await this.adminTx.sendAdminCommand(contactMsg, destNode);
          addContactSent = true;
          if (!isRemote) this.mgr.markContactOnRadio(nodeNum);
          logger.debug(`📇 Sent add_contact for ${nodeNum} (!${nodeNum.toString(16).padStart(8, '0')}) to ${isRemote ? 'remote' : 'local'} node ${destNode} before set_favorite_node`);
        } catch (error) {
          logger.warn(`⚠️ add_contact for ${nodeNum} failed; proceeding to set_favorite_node anyway:`, error);
        }
      }

      // Follow up with set_favorite_node only when add_contact didn't run
      // (fallback), or the destination role is CLIENT_BASE / unknown.
      if (!addContactSent || await this.needsSetFavoriteFollowup(destNode)) {
        const setFavoriteMsg = protobufService.createSetFavoriteNodeMessage(nodeNum, sessionPasskey);
        await this.adminTx.sendAdminCommand(setFavoriteMsg, destNode);
        logger.debug(`⭐ Sent set_favorite_node for ${nodeNum} (!${nodeNum.toString(16).padStart(8, '0')}) to ${isRemote ? 'remote' : 'local'} node ${destNode}`);
      } else {
        logger.debug(`⭐ add_contact set the favorite for ${nodeNum} on role-known node ${destNode}; skipped redundant set_favorite_node`);
      }
    } catch (error) {
      logger.error('❌ Error sending favorite node admin message:', error);
      throw error;
    }
  }

  /**
   * Send admin message to remove a node from favorites on the device
   */
  async sendRemoveFavoriteNode(nodeNum: number, destinationNodeNum?: number): Promise<void> {
    if (!this.mgr.isTransportReady()) {
      throw new Error('Not connected to Meshtastic node');
    }

    // Check firmware version support
    if (!this.supportsFavorites()) {
      throw new Error('FIRMWARE_NOT_SUPPORTED');
    }

    const localNodeNum = this.mgr.getLocalNodeInfo()?.nodeNum || 0;
    const destNode = destinationNodeNum || localNodeNum;
    const isRemote = destNode !== localNodeNum && destNode !== 0;

    try {
      let sessionPasskey: Uint8Array = new Uint8Array();
      if (isRemote) {
        const cached = this.mgr.getSessionPasskey(destNode);
        if (cached) {
          sessionPasskey = cached;
        } else {
          const requested = await this.mgr.requestRemoteSessionPasskey(destNode);
          if (!requested) throw new Error(`Failed to obtain session passkey for remote node ${destNode}`);
          sessionPasskey = requested;
        }
      }

      const removeFavoriteMsg = protobufService.createRemoveFavoriteNodeMessage(nodeNum, sessionPasskey);
      await this.adminTx.sendAdminCommand(removeFavoriteMsg, destNode);
      logger.debug(`☆ Sent remove_favorite_node for ${nodeNum} (!${nodeNum.toString(16).padStart(8, '0')}) to ${isRemote ? 'remote' : 'local'} node ${destNode}`);
    } catch (error) {
      logger.error('❌ Error sending remove favorite node admin message:', error);
      throw error;
    }
  }

  /**
   * Send a set_favorite_node admin command and wait for its ACK. Handles the
   * remote session-passkey handshake exactly like sendFavoriteNode.
   */
  async sendFavoriteNodeAwaitAck(
    nodeNum: number,
    destinationNodeNum?: number,
    timeoutMs: number = 30000
  ): Promise<{ acked: boolean; errorReason: number | null; timedOut: boolean }> {
    if (!this.mgr.isTransportReady()) {
      throw new Error('Not connected to Meshtastic node');
    }
    if (!this.supportsFavorites()) {
      throw new Error('FIRMWARE_NOT_SUPPORTED');
    }
    const localNodeNum = this.mgr.getLocalNodeInfo()?.nodeNum || 0;
    const destNode = destinationNodeNum || localNodeNum;
    const isRemote = destNode !== localNodeNum && destNode !== 0;

    let sessionPasskey: Uint8Array = new Uint8Array();
    if (isRemote) {
      const cached = this.mgr.getSessionPasskey(destNode);
      if (cached) {
        sessionPasskey = cached;
      } else {
        const requested = await this.mgr.requestRemoteSessionPasskey(destNode);
        if (!requested) throw new Error(`Failed to obtain session passkey for remote node ${destNode}`);
        sessionPasskey = requested;
      }
    }

    // #6153: send add_contact first and await its ACK, so the favorite isn't a
    // no-op on a target missing this node from its NodeDB. addFromContact sets
    // the favorite itself for most roles. Only an ACKed add_contact counts: a
    // rejected or timed-out one may not have set anything, so
    // set_favorite_node must still go.
    let addContactAcked = false;
    const contactMsg = await this.buildFavoritedContactMessage(nodeNum, sessionPasskey);
    if (contactMsg) {
      try {
        const r = await this.adminTx.sendAdminCommandAwaitAck(contactMsg, destNode, timeoutMs);
        addContactAcked = r.acked;
        if (r.acked && !isRemote) this.mgr.markContactOnRadio(nodeNum);
        logger.debug(`📇 add_contact ${nodeNum} → node ${destNode}: acked=${r.acked} timedOut=${r.timedOut} err=${r.errorReason}`);
      } catch (error) {
        logger.warn(`⚠️ add_contact for ${nodeNum} failed; proceeding to set_favorite_node anyway:`, error);
      }
    }

    // When add_contact was ACKed and the destination role is a known
    // non-CLIENT_BASE role, addFromContact already set the favorite — skip the
    // extra packet and report the add_contact ACK.
    if (addContactAcked && !(await this.needsSetFavoriteFollowup(destNode))) {
      logger.debug(`⭐ add_contact set the favorite for ${nodeNum} on role-known node ${destNode}; skipped redundant set_favorite_node`);
      return { acked: true, errorReason: 0, timedOut: false };
    }

    const setFavoriteMsg = protobufService.createSetFavoriteNodeMessage(nodeNum, sessionPasskey);
    const result = await this.adminTx.sendAdminCommandAwaitAck(setFavoriteMsg, destNode, timeoutMs);
    logger.debug(`⭐ set_favorite_node ${nodeNum} → node ${destNode}: acked=${result.acked} timedOut=${result.timedOut} err=${result.errorReason}`);
    return { acked: result.acked, errorReason: result.errorReason, timedOut: result.timedOut };
  }

  /**
   * Likely-aircraft Auto-Favorite exclusion is active for this source when
   * BOTH `aircraftDetectionEnabled` and `autoFavoriteExcludeAircraft` are on
   * (both default on — #5364/#5365 D14, spec §4.11). `targetNode.likelyAircraft`
   * is already forced null when detection is off (the classifier clears it on
   * disable, D7), but reading both keys here keeps the rule explicit and stops
   * a stale flag from acting in the brief window before `reclassifySource`
   * finishes a settings save.
   */
  private async isAircraftExclusionActive(): Promise<boolean> {
    const [detectionEnabled, excludeAircraft] = await Promise.all([
      databaseService.settings.getSettingForSource(this.mgr.sourceId, 'aircraftDetectionEnabled'),
      databaseService.settings.getSettingForSource(this.mgr.sourceId, 'autoFavoriteExcludeAircraft'),
    ]);
    return detectionEnabled !== 'false' && excludeAircraft !== 'false';
  }

  async checkAutoFavorite(nodeNum: number, nodeId: string): Promise<void> {
    // #6771: never auto-favorite the synthetic Broadcast row (!ffffffff).
    if (nodeNum === BROADCAST_NODE_NUM) return;

    try {
      const autoFavoriteEnabled = await databaseService.settings.getSettingForSource(this.mgr.sourceId, 'autoFavoriteEnabled');
      if (autoFavoriteEnabled !== 'true') {
        return;
      }

      // Routed through the manager's public delegate (not `this.supportsFavorites()`)
      // so that a test double which overrides `manager.supportsFavorites` directly
      // (meshtasticManager.autoFavorite.perSource.test.ts) is honored — see
      // favoritesService.ts's header comment.
      if (!this.mgr.supportsFavorites()) {
        return;
      }

      // Skip local node (read the per-source identity key so named sources don't
      // read another source's local node and short-circuit incorrectly).
      const localNodeNum = await databaseService.settings.getSetting(this.mgr.localNodeSettingKey('localNodeNum'));
      if (localNodeNum && parseInt(localNodeNum) === nodeNum) {
        return;
      }

      // Prevent duplicate concurrent operations
      if (this.mgr.isAutoFavoritingNode(nodeNum)) {
        return;
      }

      // Get local node role (scoped to this source — nodes table has composite PK (nodeNum, sourceId))
      const localNodeNumInt = localNodeNum ? parseInt(localNodeNum) : this.mgr.getLocalNodeInfo()?.nodeNum;
      if (!localNodeNumInt) return;
      const localNode = await databaseService.nodes.getNode(localNodeNumInt, this.mgr.sourceId);
      if (!localNode) return;

      const targetNode = await databaseService.nodes.getNode(nodeNum, this.mgr.sourceId);
      if (!targetNode) return;

      // Skip nodes where favoriteLocked is true — user has manually managed this node
      if (targetNode.favoriteLocked) return;

      // Likely-aircraft exclusion (#5364/#5365 D14): never auto-favorite a node
      // already flagged likely aircraft, when the exclusion is active. There is
      // no instant-removal counterpart — a plane auto-added before its first
      // classified position leaves via the two-strike sweep (see
      // autoFavoriteSweep below).
      if (normalizeLikelyAircraft(targetNode.likelyAircraft) === true && await this.isAircraftExclusionActive()) {
        logger.debug(`⭐ Skipping auto-favorite for ${nodeId}: likely aircraft`);
        return;
      }

      // Check if already in auto-favorite list (backward compat belt-and-suspenders)
      const autoFavoriteNodesJson = await databaseService.settings.getSettingForSource(this.mgr.sourceId, 'autoFavoriteNodes') || '[]';
      const autoFavoriteNodes: number[] = JSON.parse(autoFavoriteNodesJson);
      if (autoFavoriteNodes.includes(nodeNum)) {
        return; // Already auto-managed
      }

      // Check eligibility
      if (!isAutoFavoriteEligible(localNode.role, targetNode)) {
        return;
      }

      this.mgr.addAutoFavoritingNode(nodeNum);
      try {
        // Mark in DB — favoriteLocked=false since this is auto-managed
        await databaseService.nodes.setNodeFavorite(nodeNum, true, this.mgr.sourceId, false);

        // Sync to device — routed through the manager delegate, same rationale
        // as the `this.mgr.supportsFavorites()` call above.
        try {
          await this.mgr.sendFavoriteNode(nodeNum);
          logger.debug(`⭐ Auto-favorited node ${nodeId} (${targetNode.longName || 'Unknown'}) - 0-hop, role=${targetNode.role}`);
        } catch (error) {
          logger.warn(`⚠️ Auto-favorited node ${nodeId} in DB but device sync failed:`, error);
        }

        // Add to auto-favorite tracking list (per-source)
        autoFavoriteNodes.push(nodeNum);
        await databaseService.settings.setSourceSetting(this.mgr.sourceId, 'autoFavoriteNodes', JSON.stringify(autoFavoriteNodes));
      } finally {
        this.mgr.removeAutoFavoritingNode(nodeNum);
      }
    } catch (error) {
      logger.error('❌ Error in auto-favorite check:', error);
    }
  }

  async autoFavoriteSweep(): Promise<void> {
    if (this.autoFavoriteSweepRunning) return;
    this.autoFavoriteSweepRunning = true;
    try {
      const autoFavoriteEnabled = await databaseService.settings.getSettingForSource(this.mgr.sourceId, 'autoFavoriteEnabled');
      const autoFavoriteNodesJson = await databaseService.settings.getSettingForSource(this.mgr.sourceId, 'autoFavoriteNodes') || '[]';
      const autoFavoriteNodes: number[] = JSON.parse(autoFavoriteNodesJson);

      if (autoFavoriteNodes.length === 0) {
        return;
      }

      // If feature was disabled, clean up all auto-favorited nodes (skip locked ones)
      if (autoFavoriteEnabled !== 'true') {
        logger.debug(`🧹 Auto-favorite disabled, cleaning up ${autoFavoriteNodes.length} auto-favorited nodes`);
        for (const nodeNum of autoFavoriteNodes) {
          try {
            const node = await databaseService.nodes.getNode(nodeNum, this.mgr.sourceId);
            if (node?.favoriteLocked) {
              logger.debug(`Skipping locked node ${nodeNum} during auto-favorite cleanup`);
              continue;
            }
            await databaseService.nodes.setNodeFavorite(nodeNum, false, this.mgr.sourceId, false);
            // Routed through the manager's public delegates — same rationale as
            // the `this.mgr.supportsFavorites()` call in checkAutoFavorite above.
            if (this.mgr.supportsFavorites() && this.mgr.isDeviceConnected()) {
              await this.mgr.sendRemoveFavoriteNode(nodeNum);
            }
          } catch (error) {
            logger.warn(`⚠️ Failed to unfavorite node ${nodeNum} during cleanup:`, error);
          }
        }
        await databaseService.settings.setSourceSetting(this.mgr.sourceId, 'autoFavoriteNodes', '[]');
        // Auto-Favorite itself was switched off — the strike streak it was
        // protecting no longer applies (#5364/#5365 D19, spec §4.11 step 4).
        await databaseService.settings.setSourceSetting(this.mgr.sourceId, 'autoFavoriteAircraftStrikes', '{}');
        return;
      }

      if (!this.mgr.supportsFavorites()) return;

      const staleHours = parseInt(await databaseService.settings.getSettingForSource(this.mgr.sourceId, 'autoFavoriteStaleHours') || '72');
      const staleThreshold = Date.now() / 1000 - (staleHours * 3600);

      // Get local node role for re-evaluation (scoped to this source — both the
      // identity key and the node lookup are per-source).
      const localNodeNum = await databaseService.settings.getSetting(this.mgr.localNodeSettingKey('localNodeNum'));
      const localNodeNumInt = localNodeNum ? parseInt(localNodeNum) : this.mgr.getLocalNodeInfo()?.nodeNum;
      const localNode = localNodeNumInt ? await databaseService.nodes.getNode(localNodeNumInt, this.mgr.sourceId) : null;

      // Likely-aircraft two-strike removal (#5364/#5365 D19, spec §4.11). Read
      // the exclusion flag and the persisted strike state ONCE per sweep — the
      // strikes live in the settings table (not an instance field) so a
      // restart or an unrelated settings save cannot reset the streak (mesh
      // impact checklist §3).
      const aircraftExclusionActive = await this.isAircraftExclusionActive();
      const strikes: AircraftStrikes = parseAircraftStrikes(
        await databaseService.settings.getSettingForSource(this.mgr.sourceId, 'autoFavoriteAircraftStrikes'),
      );
      let strikesDirty = false;
      const sweepNow = Date.now();

      const nodesToRemove: number[] = [];

      for (const nodeNum of autoFavoriteNodes) {
        const node = await databaseService.nodes.getNode(nodeNum, this.mgr.sourceId);
        if (!node) {
          nodesToRemove.push(nodeNum);
          continue;
        }

        // Skip nodes where favoriteLocked is true — user has manually managed this node
        if (node.favoriteLocked) {
          continue;
        }

        let shouldRemove = false;
        let reason = '';

        // Likely-aircraft two-strike check — before staleness/hops so the log
        // names the real reason when both would otherwise apply.
        const strikeKey = String(nodeNum);
        const flagged = aircraftExclusionActive && normalizeLikelyAircraft(node.likelyAircraft) === true;
        const { next: nextStrike, remove: strikeRemove } = applyAircraftStrike(strikes[strikeKey], flagged, sweepNow);
        if (nextStrike === null) {
          if (strikes[strikeKey] !== undefined) {
            delete strikes[strikeKey];
            strikesDirty = true;
          }
        } else if (strikes[strikeKey] !== nextStrike) {
          strikes[strikeKey] = nextStrike;
          strikesDirty = true;
        }
        if (strikeRemove) {
          shouldRemove = true;
          const heightSummary = node.aircraftBasis === 'agl' && typeof node.heightAboveGround === 'number'
            ? `${Math.round(node.heightAboveGround)} m above ground`
            : typeof node.altitude === 'number' ? `${Math.round(node.altitude)} m MSL` : 'altitude unknown';
          reason = `likely aircraft at ${AIRCRAFT_STRIKES_TO_REMOVE} consecutive sweeps (${heightSummary})`;
        }

        // Check staleness
        if (!shouldRemove && node.lastHeard && node.lastHeard < staleThreshold) {
          shouldRemove = true;
          reason = `stale (not heard in ${staleHours}+ hours)`;
        }

        // Check hops changed
        if (!shouldRemove && (node.hopsAway == null || node.hopsAway > 0)) {
          shouldRemove = true;
          reason = `no longer 0-hop (hopsAway=${node.hopsAway})`;
        }

        // Check if received via MQTT (not a true RF neighbor)
        if (!shouldRemove && node.viaMqtt === true) {
          shouldRemove = true;
          reason = 'received via MQTT';
        }

        // Check role eligibility changed (for ROUTER/ROUTER_LATE local)
        if (!shouldRemove && localNode) {
          if (!isAutoFavoriteEligible(localNode.role, { ...node, isFavorite: false })) {
            shouldRemove = true;
            reason = 'no longer eligible (role changed)';
          }
        }

        if (shouldRemove) {
          nodesToRemove.push(nodeNum);
          try {
            await databaseService.nodes.setNodeFavorite(nodeNum, false, this.mgr.sourceId, false);
            if (this.mgr.isDeviceConnected()) {
              await this.mgr.sendRemoveFavoriteNode(nodeNum);
            }
            const nodeId = node.nodeId || `!${nodeNum.toString(16).padStart(8, '0')}`;
            logger.debug(`☆ Auto-unfavorited node ${nodeId} (${node.longName || 'Unknown'}) - ${reason}`);
          } catch (error) {
            logger.warn(`⚠️ Failed to auto-unfavorite node ${nodeNum}:`, error);
          }
        }
      }

      // Update the tracking list (per-source)
      let remaining = autoFavoriteNodes;
      if (nodesToRemove.length > 0) {
        const removeSet = new Set(nodesToRemove);
        remaining = autoFavoriteNodes.filter(n => !removeSet.has(n));
        await databaseService.settings.setSourceSetting(this.mgr.sourceId, 'autoFavoriteNodes', JSON.stringify(remaining));
        logger.debug(`🧹 Auto-favorite sweep: removed ${nodesToRemove.length}, remaining ${remaining.length}`);
      }

      // Prune strike entries for nodes that left the provenance list (removed
      // this sweep, or already gone for any other reason) — never let a stale
      // key linger for a nodeNum that isn't tracked any more.
      const remainingSet = new Set(remaining);
      for (const key of Object.keys(strikes)) {
        if (!remainingSet.has(Number(key))) {
          delete strikes[key];
          strikesDirty = true;
        }
      }

      if (strikesDirty) {
        await databaseService.settings.setSourceSetting(this.mgr.sourceId, 'autoFavoriteAircraftStrikes', JSON.stringify(strikes));
      }
    } catch (error) {
      logger.error('❌ Error in auto-favorite sweep:', error);
    } finally {
      this.autoFavoriteSweepRunning = false;
    }
  }
}
